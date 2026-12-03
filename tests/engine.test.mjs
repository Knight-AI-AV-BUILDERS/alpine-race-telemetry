import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { placePoints, athleteCurve } from '../site/lib/engine.js';
import { analyse } from '../site/lib/analysis.js';
import { resultsCsv } from '../site/lib/results.js';
const fx = JSON.parse(readFileSync(new URL('./engine-fixture.json', import.meta.url)));
test('placePoints matches the Python engine on synthetic data', () => {
  const { x, scale } = placePoints(fx.t, fx.v, fx.L);
  x.forEach((v, k) => assert.ok(Math.abs(v - fx.x[k]) < 0.05, `point ${k}: ${v} vs ${fx.x[k]}`));
  assert.ok(Math.abs(scale - fx.s) < 1e-4);
});
test('athleteCurve matches scipy PCHIP value and slope', () => {
  const { x } = placePoints(fx.t, fx.v, fx.L);
  const c = athleteCurve(fx.t[0], x);
  fx.probe.forEach((p, i) => {
    assert.ok(Math.abs(c.value(p) - fx.d[i]) < 0.05, `d ${c.value(p)} vs ${fx.d[i]}`);
    assert.ok(Math.abs(c.slope(p) - fx.sp[i]) < 0.01, `v ${c.slope(p)} vs ${fx.sp[i]}`);
  });
});

test('frame gaps near a pan cue reduce export confidence without changing the audio clock', () => {
  const makeClip = (pos, intercept, gapNear) => {
    const series = [];
    for (let n = 0; n <= 300; n++) {
      const t = n / 25;
      if (t > gapNear && t < gapNear + 0.16) continue;
      const dt = t - (series.at(-1)?.t ?? t);
      const pan = 280 * Math.max(0, 1 - Math.abs(t - 6) / 1.5);
      series.push({ t, M: [1, 0, dt * pan / 2, 0, 1, 0] });
    }
    return { pos, clock: { slope: 1, intercept }, survey: { width: 480, series } };
  };
  const course = { length: 1470, startAltitude: 1600, finishAltitude: 1280 };
  const run = (gapNear) => analyse({ A: [makeClip(1, 1000), makeClip(2, 1058, gapNear)] }, course);
  const regular = run();
  const sparse = run(5.84);
  const before = regular.athletes.A, after = sparse.athletes.A;
  assert.deepEqual(regular.sparse, []);
  assert.deepEqual(run(1).sparse, []);
  assert.deepEqual(sparse.sparse, [2]);
  assert.deepEqual(after.spans, before.spans);
  const passage = after.passages[2];
  assert.ok(Number.isFinite(passage));
  assert.equal(after.confidence(passage), 0.45);
  assert.ok(before.confidence(passage) > after.confidence(passage));
  assert.equal(after.confidence(after.start), before.confidence(after.start));
  const csv = (a) => resultsCsv('A', a).trim().split('\n').slice(1).map(row => row.split(','));
  assert.deepEqual(csv(after).map(row => row[1]), csv(before).map(row => row[1]));
  assert.ok(csv(after).some((row, i) => row[5] === '0.45' && csv(before)[i][5] > row[5]));
});

test('exports leave out a video hole and retain times covered by another camera', () => {
  const timecoded = (pos, t0, t1, pictureGaps) => ({ pos, clock: { intercept: 37 + t0, slope: 1 }, survey: {
    width: 480, pictureGaps, series: [{ t: 0, M: null }, { t: t1 - t0, M: null }],
  } });
  const first = timecoded(1, 0, 20, [[4, 8], [14, 18]]);
  const backup = timecoded(2, 5, 7, []);
  const last = timecoded(3, 40, 55, []);
  const course = { length: 1100, startAltitude: 1500, finishAltitude: 1275 };
  const run = analyse({ A: [first, backup, last] }, course).athletes.A;
  assert.deepEqual(run.spans, [[0, 4], [5, 7], [8, 14], [18, 20], [40, 54.45]]);
  const csv = resultsCsv('A', run);
  assert.doesNotMatch(csv, /^A,00:00:16\.000,/m);
  assert.match(csv, /^A,00:00:06\.000,/m);
});
