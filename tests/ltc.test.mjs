import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { decodeSamples, clipClock, fmtUtc } from '../site/lib/ltc.js';
import { encodeLtc as encode } from './ltc-fixture.mjs';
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

test('bridges brief LTC loss but rejects a long gap inside a fitted clock', () => {
  const rate = 48000;
  const withGap = (frames) => {
    const samples = encode(Array.from({ length: 200 }, (_, i) => [18, 24, Math.floor(i / 25), i % 25]));
    samples.fill(0, 65 * rate / 25, (65 + frames) * rate / 25);
    return clipClock(samples, rate);
  };
  assert.ok(withGap(4).residualMs < 1);
  assert.throws(() => withGap(30), /Audio timecode drops out/);
});

test('distinguishes an isolated bad label from a short alternate clock', () => {
  const withStep = (frames, offset) => {
    const samples = encode(Array.from({ length: 200 }, (_, i) => {
      const frame = i + (i >= 65 && i < 65 + frames ? offset : 0);
      return [18, 24, Math.floor(frame / 25), frame % 25];
    }));
    return clipClock(samples, 48000);
  };
  assert.ok(withStep(1, 80).residualMs < 1);
  assert.throws(() => withStep(7, 80), /Audio timecode jumps/);
  assert.throws(() => withStep(7, 1), /Audio timecode jumps/);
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
