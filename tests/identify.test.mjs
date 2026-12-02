// /api/identify must never fail because of Workers KV, and must write KV rarely.
// The Anthropic API is stubbed through fetch; KV is a fake that counts operations.
import test from 'node:test';
import assert from 'node:assert/strict';

const ORIGIN = 'https://alpine-race-telemetry.pages.dev';
let fresh = 0;
const load = () => import(new URL(`../functions/api/identify.js?case=${++fresh}`, import.meta.url));

// A model reply that parses into the endpoint's schema. Usage prices at 0.05 USD a call.
const reply = {
  id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'end_turn', stop_sequence: null,
  content: [{ type: 'text', text: JSON.stringify({ subject: 'skier', frames: [{ index: 0, found: true, x: 0.4, y: 0.3, w: 0.1, h: 0.2, confidence: 0.9 }] }) }],
  usage: { input_tokens: 10_000, output_tokens: 500 },
};
globalThis.fetch = async () => new Response(JSON.stringify(reply), { status: 200, headers: { 'content-type': 'application/json', 'request-id': 'req_test' } });

function fakeKV({ failPut = false, failGet = false, start = 0 } = {}) {
  const data = new Map([[`spend:${new Date().toISOString().slice(0, 7)}`, String(start)]]);
  const kv = {
    gets: 0, puts: 0,
    async get(k) { kv.gets++; if (failGet) throw new Error('KV get() limit exceeded for the day.'); return data.get(k) ?? null; },
    async put(k, v) { kv.puts++; if (failPut) throw new Error('KV put() limit exceeded for the day.'); data.set(k, v); },
    value: () => Number(data.get(`spend:${new Date().toISOString().slice(0, 7)}`)),
  };
  return kv;
}

const post = (mod, env, ip = '203.0.113.7') => {
  const waits = [];
  const request = new Request(`${ORIGIN}/api/identify`, {
    method: 'POST',
    headers: { origin: ORIGIN, 'content-type': 'application/json', 'cf-connecting-ip': ip },
    body: JSON.stringify({ images: ['/9j/AAAA'], hint: 'a skier' }),
  });
  return mod.onRequestPost({ request, env, waitUntil: (p) => waits.push(p) }).then(async (res) => { await Promise.all(waits); return res; });
};
const env = (kv) => ({ ANTHROPIC_API_KEY: 'test-key', CAP_USD: '50', ...(kv ? { BUDGET: kv } : {}) });

test('50 calls write KV about once per 0.50 USD, not 4 times a call', async () => {
  const mod = await load(), kv = fakeKV();
  for (let i = 0; i < 50; i++) {
    const res = await post(mod, env(kv));
    assert.equal(res.status, 200);
    assert.equal((await res.json()).frames.length, 1);
  }
  assert.ok(kv.puts <= 6, `puts ${kv.puts}`);
  assert.ok(kv.gets <= 12, `gets ${kv.gets}`);
  const recorded = kv.value() + mod._guard.unwritten();
  assert.ok(Math.abs(recorded - 2.5) < 1e-6, `recorded ${recorded}`);
});

test('KV refusing every write never blocks a call, and is not retried every call', async () => {
  const mod = await load(), kv = fakeKV({ failPut: true });
  for (let i = 0; i < 50; i++) assert.equal((await post(mod, env(kv))).status, 200);
  assert.equal(kv.puts, 1);
  assert.ok(Math.abs(mod._guard.unwritten() - 2.5) < 1e-6, 'spend kept in memory for a later write');
});

test('KV failing reads, or no KV at all, still serves the AI', async () => {
  const a = await load(), kv = fakeKV({ failGet: true, failPut: true });
  for (let i = 0; i < 5; i++) assert.equal((await post(a, env(kv))).status, 200);
  const b = await load();
  for (let i = 0; i < 5; i++) assert.equal((await post(b, env(null))).status, 200);
  const res = await b.onRequestGet({ env: env(null) });
  assert.deepEqual(Object.keys(await res.json()).sort(), ['ai', 'budgetLeftUsd', 'model', 'month']);
});

test('parallel calls reserve the worst case at once, and the soft cap still holds', async () => {
  const mod = await load(), kv = fakeKV();
  const results = await Promise.all(Array.from({ length: 8 }, () => post(mod, env(kv))));
  assert.ok(results.every((r) => r.status === 200));
  assert.ok(kv.puts <= 3, `puts ${kv.puts}`);
  const full = await load();
  const res = await post(full, env(fakeKV({ start: 49.9 })));
  assert.equal(res.status, 429);
  assert.equal((await res.json()).reason, 'Monthly AI budget reached');
});

test('per-connection ceiling needs no storage', async () => {
  const mod = await load(), kv = fakeKV();
  mod._guard.state.day = new Date().toISOString().slice(0, 10);
  mod._guard.state.perClient.set('198.51.100.9', 400);
  const res = await post(mod, env(kv), '198.51.100.9');
  assert.equal(res.status, 429);
  assert.equal(kv.puts, 0);
});

test('KV holds only real costs, never reservations for calls still running', async () => {
  const mod = await load(), kv = fakeKV();
  const realFetch = globalThis.fetch;
  let open = [];
  globalThis.fetch = (...a) => new Promise((resolve) => open.push(() => resolve(realFetch(...a))));
  try {
    const calls = Array.from({ length: 8 }, () => post(mod, env(kv)));
    while (open.length < 8) await new Promise((r) => setTimeout(r, 5));
    await mod._guard.flush(kv, { force: true });          // an isolate recycled now must not leave 8 x 0.16 behind
    assert.equal(kv.puts, 0);
    assert.ok(mod._guard.unwritten() >= 8 * 0.16 - 1e-9, 'in-flight calls still count against the cap');
    open.forEach((go) => go()); open = [];
    assert.ok((await Promise.all(calls)).every((r) => r.status === 200));
    await mod._guard.flush(kv, { force: true });
    assert.ok(Math.abs(kv.value() - 0.4) < 1e-9, `KV ${kv.value()}`);
    assert.ok(Math.abs(mod._guard.unwritten()) < 1e-9);
  } finally { globalThis.fetch = realFetch; }
});

test('an API error reply costs nothing; a dropped connection counts the worst case', async () => {
  const realFetch = globalThis.fetch;
  try {
    const a = await load();
    globalThis.fetch = async () => new Response(JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'busy' } }), { status: 529, headers: { 'content-type': 'application/json' } });
    const r = await post(a, env(fakeKV()));
    assert.equal((await r.json()).fallback, true);
    assert.equal(a._guard.unwritten(), 0);
    const b = await load();
    globalThis.fetch = async () => { throw new TypeError('network down'); };
    await post(b, env(fakeKV()));
    assert.ok(Math.abs(b._guard.unwritten() - 0.16) < 1e-9);
  } finally { globalThis.fetch = realFetch; }
});
