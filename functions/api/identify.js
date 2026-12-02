// POST /api/identify: Claude finds the moving athlete in a few keyframes of one clip.
// The page sends small JPEG keyframes; the API key stays here (Pages secret ANTHROPIC_API_KEY).
//
// Spending guard, in two layers:
//  1. Hard: the key belongs to the Anthropic workspace "Kineticus", which has a 50 USD monthly
//     spend limit enforced by Anthropic. Nothing here can spend past it.
//  2. Soft, and never in the way. Per-connection and per-minute ceilings live in this isolate's
//     memory, so they cost no storage operations. The month's spend lives in Workers KV, read
//     through a 60-second cache and written at most once per 0.50 USD or 5 minutes per isolate.
//     Every KV call is optional: when KV is slow, out of daily operations or unbound, the AI call
//     still runs and layer 1 still caps spend. (The first version wrote KV 4 times per call and
//     used up the free tier's 1,000 daily writes on 2026-12-02.)
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';

const MODEL = 'claude-opus-5-5';
const MAX_TOKENS = 4000;
// USD per token: [input, output, cache write, cache read]
const PRICES = {
  'claude-opus-5-5': [4e-6, 20e-6, 5e-6, 0.2e-6],
  'claude-opus-4-8': [5e-6, 25e-6, 6.25e-6, 0.5e-6],
  'claude-opus-5': [5e-6, 25e-6, 6.25e-6, 0.5e-6],
};
const MAX_IMAGES = 8, MAX_IMAGE_BYTES = 400_000;
const WORST_CASE_USD = 0.16;            // 8 images + prompt in, MAX_TOKENS out, priced as Opus
const PER_IP_PER_DAY = 400, PER_MINUTE_ALL = 60, MAX_TRACKED_CLIENTS = 10_000;
const FLUSH_USD = 0.5, FLUSH_MS = 5 * 60_000, READ_CACHE_MS = 60_000, KV_BACKOFF_MS = 15 * 60_000;
const SPEND_TTL_S = 60 * 60 * 24 * 40;

const Result = z.object({
  subject: z.string().describe('Short description of the moving target, e.g. "skier in a red suit"'),
  frames: z.array(z.object({
    index: z.number().int().describe('Index of the image in the order given'),
    found: z.boolean(),
    x: z.number().describe('Left edge of the subject box, as a fraction of image width (0-1)'),
    y: z.number().describe('Top edge, fraction of image height (0-1)'),
    w: z.number().describe('Box width, fraction of image width'),
    h: z.number().describe('Box height, fraction of image height'),
    confidence: z.number().describe('0-1'),
  })),
});

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const now = () => new Date().toISOString();
const thisMonth = () => now().slice(0, 7);

// ---------- the soft guard: one per isolate ----------
// Cloudflare reuses an isolate for many requests and may recycle it at any time. Losing one loses
// at most FLUSH_USD of unwritten spend, which the Anthropic workspace limit still covers.
export function createGuard({ clock = () => Date.now() } = {}) {
  const s = {
    day: '', perClient: new Map(), minute: '', minuteCalls: 0,
    pending: 0, pendingMonth: '', inflight: 0, seen: null,
    lastFlush: clock(), readDownUntil: 0, writeDownUntil: 0, flushing: null,
  };

  // Real costs wait in `pending` until a flush writes them. Worst-case reservations for calls still
  // running stay in `inflight`, in memory only, so KV never keeps a reservation that a recycled
  // isolate can no longer settle.
  function addSpend(usd) {
    const m = thisMonth();
    if (s.pendingMonth !== m) { s.pendingMonth = m; s.pending = 0; }
    s.pending += usd;
  }
  const reserve = (usd) => { s.inflight += usd; };
  const release = (usd) => { s.inflight = Math.max(0, s.inflight - usd); };
  const unwritten = () => (s.pendingMonth === thisMonth() ? s.pending : 0) + s.inflight;

  // The month's recorded spend, from KV at most once a minute; the last known value if KV fails.
  async function recorded(kv) {
    const m = thisMonth(), t = clock();
    if (s.seen && s.seen.month === m && t - s.seen.at < READ_CACHE_MS) return s.seen.usd;
    if (kv && t >= s.readDownUntil) {
      try { s.seen = { month: m, usd: Number(await kv.get(`spend:${m}`)) || 0, at: t }; }
      catch { s.readDownUntil = t + KV_BACKOFF_MS; }
    }
    return s.seen && s.seen.month === m ? s.seen.usd : 0;
  }

  // Ceilings that need no storage. Returns a reason when the call should use the built-in tracker.
  function admit(client) {
    const t = now(), d = t.slice(0, 10), m = t.slice(0, 16);
    if (s.day !== d || s.perClient.size > MAX_TRACKED_CLIENTS) { s.day = d; s.perClient.clear(); }
    if (s.minute !== m) { s.minute = m; s.minuteCalls = 0; }
    const calls = s.perClient.get(client) || 0;
    if (calls >= PER_IP_PER_DAY) return 'Daily AI limit for this connection reached';
    if (s.minuteCalls >= PER_MINUTE_ALL) return 'AI is busy, using the built-in tracker';
    s.perClient.set(client, calls + 1);
    s.minuteCalls += 1;
    return null;
  }

  // Write the unwritten spend to KV when it is worth a write; keep it for later if KV refuses.
  async function flush(kv, { force = false } = {}) {
    const t = clock();
    if (!kv || s.flushing || s.pending === 0 || t < s.writeDownUntil) return s.flushing;
    if (!force && Math.abs(s.pending) < FLUSH_USD && t - s.lastFlush < FLUSH_MS) return null;
    const m = s.pendingMonth, add = s.pending;
    s.pending = 0;
    const write = async () => {
      try {
        const key = `spend:${m}`;
        const next = Math.max(0, (Number(await kv.get(key)) || 0) + add);
        await kv.put(key, String(next), { expirationTtl: SPEND_TTL_S });
        s.seen = { month: m, usd: next, at: clock() };
        s.lastFlush = clock();
      } catch {
        if (s.pendingMonth === m) s.pending += add;   // not lost: the next flush tries again
        s.writeDownUntil = clock() + KV_BACKOFF_MS;
      }
    };
    // .finally runs after this assignment even if KV throws at once, so the lock always clears
    s.flushing = write().finally(() => { s.flushing = null; });
    return s.flushing;
  }

  return { addSpend, reserve, release, unwritten, recorded, admit, flush, state: s };
}

const guard = createGuard();
export const _guard = guard;   // for tests

// Run work after the response when the platform allows it; never let it fail the request.
function later(context, promise) {
  if (!promise) return;
  const safe = promise.catch(() => {});
  try { context.waitUntil(safe); } catch { /* not available: the promise still settles on its own */ }
}

// IPv6 addresses are bucketed by /64 so one network cannot rotate addresses to dodge the limit.
function clientBucket(request) {
  const ip = request.headers.get('cf-connecting-ip');
  if (!ip) return null;
  return ip.includes(':') ? ip.split(':').slice(0, 4).join(':') + '::/64' : ip;
}

function sameSite(request) {
  const origin = request.headers.get('origin');
  if (!origin) return false;
  try {
    const o = new URL(origin).hostname, here = new URL(request.url).hostname;
    return o === here || o === 'alpine-race-telemetry.pages.dev' || o.endsWith('.alpine-race-telemetry.pages.dev') || o === 'localhost' || o === '127.0.0.1';
  } catch { return false; }
}

function costOf(model, usage) {
  const p = PRICES[model];
  if (!p || !usage) return null;
  return (usage.input_tokens || 0) * p[0] + (usage.output_tokens || 0) * p[1]
    + (usage.cache_creation_input_tokens || 0) * p[2] + (usage.cache_read_input_tokens || 0) * p[3];
}

export async function onRequestPost(context) {
  const { request, env } = context;
  if (!env.ANTHROPIC_API_KEY) return json({ fallback: true, reason: 'AI tracking is not configured' }, 503);
  if (!sameSite(request)) return json({ error: 'This endpoint serves the Kineticus page only' }, 403);
  if (!(request.headers.get('content-type') || '').startsWith('application/json')) return json({ error: 'Send JSON' }, 415);
  const bucket = clientBucket(request);
  if (!bucket) return json({ error: 'Unknown client' }, 400);

  let body;
  try { body = await request.json(); } catch { return json({ error: 'Send JSON' }, 400); }
  const images = Array.isArray(body.images) ? body.images.slice(0, MAX_IMAGES) : [];
  if (!images.length || images.some((im) => typeof im !== 'string' || im.length * 0.75 > MAX_IMAGE_BYTES)) return json({ error: 'Send 1 to 8 JPEG keyframes, base64, each under 400 KB' }, 400);
  const hint = typeof body.hint === 'string' ? body.hint.slice(0, 200) : 'a fast-moving athlete';

  const kv = env.BUDGET || null;
  const cap = Number(env.CAP_USD || 50);
  if ((await guard.recorded(kv)) + guard.unwritten() + WORST_CASE_USD > cap) return json({ fallback: true, reason: 'Monthly AI budget reached' }, 429);
  const limited = guard.admit(bucket);
  if (limited) return json({ fallback: true, reason: limited }, 429);

  // reserve the worst case in memory first, so parallel calls in this isolate see it at once
  guard.reserve(WORST_CASE_USD);
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
  try {
    const response = await client.beta.messages.parse({
      model: MODEL,
      max_tokens: MAX_TOKENS,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'low', format: betaZodOutputFormat(Result) },
      system: 'You find the one moving subject a coach is filming. The camera follows that subject, so it is usually near the centre and in sharp motion. Ignore spectators, officials, gates, flags, fences, trees and other skiers standing still. Return one box per image, tight around the whole subject including skis or equipment; set found to false if the subject is not visible.',
      messages: [{ role: 'user', content: [
        ...images.flatMap((data, i) => [{ type: 'text', text: `Image ${i}` }, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } }]),
        { type: 'text', text: `The subject is ${hint}. Find it in each image.` },
      ] }],
    });
    const cost = costOf(response.model, response.usage);
    guard.release(WORST_CASE_USD);
    guard.addSpend(cost === null ? WORST_CASE_USD : cost);   // unknown model: count the worst case
    later(context, guard.flush(kv));
    if (response.stop_reason === 'refusal' || !response.parsed_output) return json({ fallback: true, reason: 'AI could not identify the subject' });
    return json({ ...response.parsed_output, model: response.model, costUsd: cost === null ? null : Number(cost.toFixed(5)) });
  } catch (err) {
    // an API error reply is not billed; anything else (timeout, dropped connection) might be
    guard.release(WORST_CASE_USD);
    if (!(err instanceof Anthropic.APIError) || err instanceof Anthropic.APIConnectionError) guard.addSpend(WORST_CASE_USD);
    later(context, guard.flush(kv));
    if (err instanceof Anthropic.RateLimitError) return json({ fallback: true, reason: 'AI is busy, using the built-in tracker' }, 429);
    if (err instanceof Anthropic.AuthenticationError) return json({ fallback: true, reason: 'AI tracking is not configured' }, 503);
    if (err instanceof Anthropic.APIError) return json({ fallback: true, reason: `AI error ${err.status}` }, 502);
    return json({ fallback: true, reason: 'AI request failed' }, 502);
  }
}

export async function onRequestGet({ env }) {
  const cap = Number(env.CAP_USD || 50);
  const spent = (await guard.recorded(env.BUDGET || null)) + guard.unwritten();
  return json({ ai: Boolean(env.ANTHROPIC_API_KEY), model: MODEL, month: thisMonth(), budgetLeftUsd: Math.max(0, Number((cap - spent).toFixed(2))) });
}
