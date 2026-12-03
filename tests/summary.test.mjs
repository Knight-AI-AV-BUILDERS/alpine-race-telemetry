import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compare, coachingSummary, timeAtDistance } from '../site/lib/summary.js';
// two synthetic athletes: B is 1 m/s slower between 900 and 1200 m, otherwise identical
const mk = (slowFrom, slowTo) => {
  const ts = [0], xs = [0]; let t = 0, x = 0;
  while (x < 2000) { const v = x > slowFrom && x < slowTo ? 24 : 25; t += 0.01; x += v * 0.01; ts.push(t); xs.push(x); }
  const interp = (arr, brr) => (u) => { if (u < arr[0] || u > arr[arr.length - 1]) return NaN; let i = Math.min(arr.length - 2, Math.floor(u / 0.01)); return brr[i] + (brr[i + 1] - brr[i]) * (u - arr[i]) / 0.01; };
  return { start: 0, finish: t, spans: [[0, t]], passages: [0, t], distance: interp(ts, xs), speed: (u) => (interp(ts, xs)(u) > slowFrom && interp(ts, xs)(u) < slowTo ? 24 : 25), confidence: () => 0.8 };
};
test('time at distance inverts the curve', () => {
  const a = mk(0, 0); assert.ok(Math.abs(timeAtDistance(a, 1000) - 40) < 0.02);
});
test('summary names the section where time was lost', () => {
  const a = mk(0, 0), b = mk(900, 1200);
  const rows = compare(a, b, 2000);
  const lines = coachingSummary('Athlete A', 'Athlete B', rows, [0, 500, 900, 1200, 1600, 2000]);
  assert.match(lines[0], /Athlete A is estimated to lead by 0\.5\d s at the last shared point/);
  assert.ok(lines.some((l) => /Athlete A gained 0\.5\d s on Athlete B between 900 m and 1,200 m/.test(l)), lines.join('\n'));
});

test('a gap in shared video does not imply a coaching conclusion about that section', () => {
  const a = mk(0, 0), b = mk(900, 1200);
  b.spans = [[0, 24], [54, b.finish]];
  const lines = coachingSummary('A', 'B', compare(a, b, 2000), [0, 900, 1200, 2000]);
  assert.ok(!lines.some((line) => line.startsWith('A gained')));
  assert.ok(lines.some((line) => line.startsWith('Limited evidence')));
});
