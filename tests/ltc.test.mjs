import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { decodeSamples, clipClock, fmtUtc, SYNC } from '../site/lib/ltc.js';

function encode(labels, sr = 48000, fps = 25) {
  const cell = sr / (80 * fps); const out = []; let level = 1, pos = 0;
  for (const [h, m, s, f] of labels) {
    const bits = new Array(80).fill(0);
    const put = (v, st, c) => { for (let j = 0; j < c; j++) bits[st + j] = (v >> j) & 1; };
    put(f % 10, 0, 4); put(Math.floor(f / 10), 8, 2); put(s % 10, 16, 4); put(Math.floor(s / 10), 24, 3);
    put(m % 10, 32, 4); put(Math.floor(m / 10), 40, 3); put(h % 10, 48, 4); put(Math.floor(h / 10), 56, 2);
    SYNC.forEach((b, i) => { bits[64 + i] = b; });
    for (const b of bits) {
      level = -level; const a = Math.round(pos), mid = Math.round(pos + cell / 2), end = Math.round(pos + cell);
      if (b) { for (let i = a; i < mid; i++) out.push(level); level = -level; for (let i = mid; i < end; i++) out.push(level); }
      else for (let i = a; i < end; i++) out.push(level);
      pos += cell;
    }
  }
  return Float32Array.from(out, (v) => 0.5 * v);
}
const labels = []; for (let f = 17, s = 5, i = 0; i < 60; i++) { labels.push([18, 24, s, f]); f++; if (f === 25) { f = 0; s++; } }

test('synthetic round trip', () => {
  const w = decodeSamples(encode(labels), 48000);
  assert.ok(w.length >= 58);
  assert.deepEqual([w[0].hours, w[0].minutes], [18, 24]);
});

test('a clock crossing midnight remains continuous and formats time of day', () => {
  const crosses = Array.from({ length: 60 }, (_, i) => {
    const f = i + 86399 * 25;
    return f < 86400 * 25 ? [23, 59, 59, f % 25] : [0, 0, Math.floor(f / 25) - 86400, f % 25];
  });
  const clock = clipClock(encode(crosses), 48000);
  assert.ok(Math.abs(clock.slope - 1) < 0.0001);
  assert.equal(fmtUtc(clock.utc(1.2)), '00:00:00.200');
  assert.equal(fmtUtc(-0.001), '23:59:59.999');
  assert.throws(() => clipClock(encode(crosses.map(() => [0, 0, 0, 0])), 48000), /continuous/);
});

const real = 'Z:/alpine-data/lab-out/adrsej-pos2-left.f32';
test('real clip matches the starter pack example', { skip: !existsSync(real) }, () => {
  const buf = readFileSync(real);
  const x = new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4);
  const c = clipClock(x, 48000, 0);
  assert.equal(c.first, '18:24:05:17');
  assert.equal(c.last, '18:24:33:22');
  assert.ok(c.residualMs < 1);
});
