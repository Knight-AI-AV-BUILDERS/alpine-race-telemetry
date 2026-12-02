// POST /api/identify: Claude finds the moving athlete in a few keyframes of one clip.
// The page sends small JPEG keyframes; the API key stays here (Pages secret ANTHROPIC_API_KEY).
//
// Spending guard, in two layers:
//  1. Hard: the key belongs to the Anthropic workspace "Kineticus", which has a 50 USD monthly
//     spend limit enforced by Anthropic. Nothing here can spend past it.
//  2. Soft: a KV counter reserves the worst-case cost of each call before it is made and settles
//     the real cost afterwards (errors keep the reservation), plus per-connection and per-minute
//     ceilings. KV is eventually consistent, so this layer can overshoot slightly under bursts;
//     layer 1 is the real cap. Over the soft cap the page falls back to its own tracker.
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
const MAX_IMAGES = 4, MAX_IMAGE_BYTES = 400_000;
const WORST_CASE_USD = 0.12;            // 4 images + prompt in, MAX_TOKENS out, priced as Opus
const PER_IP_PER_DAY = 400, PER_MINUTE_ALL = 60;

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
const num = async (kv, key) => Number(await kv.get(key)) || 0;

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

export async function onRequestPost({ request, env }) {
  if (!env.ANTHROPIC_API_KEY || !env.BUDGET) return json({ fallback: true, reason: 'AI tracking is not configured' }, 503);
  if (!sameSite(request)) return json({ error: 'This endpoint serves the Kineticus page only' }, 403);
  if (!(request.headers.get('content-type') || '').startsWith('application/json')) return json({ error: 'Send JSON' }, 415);
  const bucket = clientBucket(request);
  if (!bucket) return json({ error: 'Unknown client' }, 400);

  let body;
  try { body = await request.json(); } catch { return json({ error: 'Send JSON' }, 400); }
  const images = Array.isArray(body.images) ? body.images.slice(0, MAX_IMAGES) : [];
  if (!images.length || images.some((im) => typeof im !== 'string' || im.length * 0.75 > MAX_IMAGE_BYTES)) return json({ error: 'Send 1 to 4 JPEG keyframes, base64, each under 400 KB' }, 400);
  const hint = typeof body.hint === 'string' ? body.hint.slice(0, 200) : 'a fast-moving athlete';

  const cap = Number(env.CAP_USD || 50);
  const spentKey = `spend:${now().slice(0, 7)}`, ipKey = `ip:${now().slice(0, 10)}:${bucket}`, minuteKey = `min:${now().slice(0, 16)}`;
  const [spent, calls, minute] = await Promise.all([num(env.BUDGET, spentKey), num(env.BUDGET, ipKey), num(env.BUDGET, minuteKey)]);
  if (spent + WORST_CASE_USD > cap) return json({ fallback: true, reason: 'Monthly AI budget reached' }, 429);
  if (calls >= PER_IP_PER_DAY) return json({ fallback: true, reason: 'Daily AI limit for this connection reached' }, 429);
  if (minute >= PER_MINUTE_ALL) return json({ fallback: true, reason: 'AI is busy, using the built-in tracker' }, 429);

  // reserve before calling, so failures and parallel calls are still counted
  await Promise.all([
    env.BUDGET.put(spentKey, String(spent + WORST_CASE_USD), { expirationTtl: 60 * 60 * 24 * 40 }),
    env.BUDGET.put(ipKey, String(calls + 1), { expirationTtl: 60 * 60 * 26 }),
    env.BUDGET.put(minuteKey, String(minute + 1), { expirationTtl: 120 }),
  ]);
  const settle = async (actual) => {
    if (actual === null || !(actual < WORST_CASE_USD)) return;            // unknown model or pricier: keep the reservation
    const current = await num(env.BUDGET, spentKey);
    await env.BUDGET.put(spentKey, String(Math.max(0, current - WORST_CASE_USD + actual)), { expirationTtl: 60 * 60 * 24 * 40 });
  };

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
    await settle(cost);
    if (response.stop_reason === 'refusal' || !response.parsed_output) return json({ fallback: true, reason: 'AI could not identify the subject' });
    return json({ ...response.parsed_output, model: response.model, costUsd: cost === null ? null : Number(cost.toFixed(5)) });
  } catch (err) {
    // the reservation stays recorded: an error that may have been billed still counts
    if (err instanceof Anthropic.RateLimitError) return json({ fallback: true, reason: 'AI is busy, using the built-in tracker' }, 429);
    if (err instanceof Anthropic.AuthenticationError) return json({ fallback: true, reason: 'AI tracking is not configured' }, 503);
    if (err instanceof Anthropic.APIError) return json({ fallback: true, reason: `AI error ${err.status}` }, 502);
    return json({ fallback: true, reason: 'AI request failed' }, 502);
  }
}

export async function onRequestGet({ env }) {
  const cap = Number(env.CAP_USD || 50);
  const spent = env.BUDGET ? await num(env.BUDGET, `spend:${now().slice(0, 7)}`) : 0;
  return json({ ai: Boolean(env.ANTHROPIC_API_KEY && env.BUDGET), model: MODEL, month: now().slice(0, 7), budgetLeftUsd: Math.max(0, Number((cap - spent).toFixed(2))) });
}
