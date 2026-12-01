// POST /api/identify: Claude finds the moving athlete in a few keyframes of one clip.
// The page sends small JPEG keyframes; the API key stays here (Pages secret ANTHROPIC_API_KEY).
// A hard monthly budget (env CAP_USD, default 50) is kept in KV; past it the page uses its
// built-in tracker instead and says so.
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';

const MODEL = 'claude-opus-5-5';
const PRICE_IN = 4 / 1e6, PRICE_OUT = 20 / 1e6;   // USD per token for claude-opus-5-5
const MAX_IMAGES = 4, MAX_IMAGE_BYTES = 400_000, PER_IP_PER_DAY = 400;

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
const month = () => new Date().toISOString().slice(0, 7);
const day = () => new Date().toISOString().slice(0, 10);

export async function onRequestPost({ request, env }) {
  if (!env.ANTHROPIC_API_KEY || !env.BUDGET) return json({ fallback: true, reason: 'AI tracking is not configured' }, 503);
  const cap = Number(env.CAP_USD || 50);
  const spentKey = `spend:${month()}`;
  const spent = Number(await env.BUDGET.get(spentKey)) || 0;
  if (spent >= cap) return json({ fallback: true, reason: 'Monthly AI budget reached' }, 429);
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  const ipKey = `ip:${day()}:${ip}`;
  const calls = Number(await env.BUDGET.get(ipKey)) || 0;
  if (calls >= PER_IP_PER_DAY) return json({ fallback: true, reason: 'Daily AI limit for this connection reached' }, 429);

  let body;
  try { body = await request.json(); } catch { return json({ error: 'Send JSON' }, 400); }
  const images = Array.isArray(body.images) ? body.images.slice(0, MAX_IMAGES) : [];
  if (!images.length || images.some((im) => typeof im !== 'string' || im.length * 0.75 > MAX_IMAGE_BYTES)) return json({ error: 'Send 1 to 4 JPEG keyframes, base64, each under 400 KB' }, 400);
  const hint = typeof body.hint === 'string' ? body.hint.slice(0, 200) : 'a fast-moving athlete';

  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
  try {
    const response = await client.beta.messages.parse({
      model: MODEL,
      max_tokens: 4000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'low', format: betaZodOutputFormat(Result) },
      system: 'You find the one moving subject a coach is filming. The camera follows that subject, so it is usually near the centre and in sharp motion. Ignore spectators, officials, gates, flags, fences, trees and other skiers standing still. Return one box per image, tight around the whole subject including skis or equipment; set found to false if the subject is not visible.',
      messages: [{ role: 'user', content: [
        ...images.flatMap((data, i) => [{ type: 'text', text: `Image ${i}` }, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } }]),
        { type: 'text', text: `The subject is ${hint}. Find it in each image.` },
      ] }],
    });
    const u = response.usage || {};
    const cost = (u.input_tokens || 0) * PRICE_IN + (u.cache_read_input_tokens || 0) * PRICE_IN * 0.1 + (u.output_tokens || 0) * PRICE_OUT;
    await env.BUDGET.put(spentKey, String(spent + cost), { expirationTtl: 60 * 60 * 24 * 40 });
    await env.BUDGET.put(ipKey, String(calls + 1), { expirationTtl: 60 * 60 * 26 });
    if (response.stop_reason === 'refusal' || !response.parsed_output) return json({ fallback: true, reason: 'AI could not identify the subject' }, 200);
    return json({ ...response.parsed_output, model: response.model, costUsd: Number(cost.toFixed(5)) });
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError) return json({ fallback: true, reason: 'AI is busy, using the built-in tracker' }, 429);
    if (err instanceof Anthropic.AuthenticationError) return json({ fallback: true, reason: 'AI tracking is not configured' }, 503);
    if (err instanceof Anthropic.APIError) return json({ fallback: true, reason: `AI error ${err.status}` }, 502);
    return json({ fallback: true, reason: 'AI request failed' }, 502);
  }
}

export async function onRequestGet({ env }) {
  const cap = Number(env.CAP_USD || 50);
  const spent = env.BUDGET ? Number(await env.BUDGET.get(`spend:${month()}`)) || 0 : 0;
  return json({ ai: Boolean(env.ANTHROPIC_API_KEY && env.BUDGET), model: MODEL, month: month(), budgetLeftUsd: Math.max(0, cap - spent) });
}
