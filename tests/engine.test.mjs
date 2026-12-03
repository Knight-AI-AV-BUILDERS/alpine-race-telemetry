import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { placePoints, anchorCameraDistances, athleteCurve } from '../site/lib/engine.js';
import { analyse } from '../site/lib/analysis.js';
import { resultsCsv } from '../site/lib/results.js';
import { joinPictureGaps, watchFrozenPictures } from '../site/lib/coverage.js';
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

test('a compatible camera distance re-spaces neighbouring estimates and preserves their order', () => {
  const estimated = [0, 490, 500, 510, 1000];
  assert.equal(anchorCameraDistances(estimated, [2, 3, 4], {}).points, estimated);
  const anchored = anchorCameraDistances(estimated, [2, 3, 4], { 3: 519 });
  assert.deepEqual(anchored.applied, [3]);
  assert.deepEqual(anchored.skipped, []);
  assert.equal(anchored.points[2], 519);
  assert.ok(anchored.points.every((point, i) => i === 0 || point > anchored.points[i - 1]));
  assert.deepEqual(estimated, [0, 490, 500, 510, 1000]);
});

test('a conflicting distance or a camera without a unique passage leaves the video placement in use', () => {
  const estimated = [0, 300, 450, 600, 1000];
  const anchored = anchorCameraDistances(estimated, [2, 3, 3], { 2: 590, 3: 460, 5: 800 });
  assert.equal(anchored.points, estimated);
  assert.deepEqual(anchored.applied, []);
  assert.deepEqual([...anchored.skipped].sort((a, b) => a - b), [2, 3, 5]);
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

test('a long repeated picture with small compression changes has missing coverage', () => {
  const detector = watchFrozenPictures();
  const still = new Uint8ClampedArray(40 * 30 * 4).fill(145);
  assert.equal(detector.observe(1, still, 40), null);
  for (let i = 1; i <= 10; i++) {
    const picture = still.slice();
    picture[i * 4] += 3;
    assert.equal(detector.observe(1 + i * 0.06, picture, 40), null);
  }
  assert.deepEqual(detector.observe(1.66, still.map(value => value + 50), 40), [1, 1.66]);
  assert.equal(detector.finish(), null);
  assert.deepEqual(joinPictureGaps([[1.66, 2.4], [1, 1.66], [3, 4]]), [[1, 2.4], [3, 4]]);
});

test('local movement and gradual scene changes do not look like repeated pictures', () => {
  for (const movement of ['small subject', 'slow change']) {
    const detector = watchFrozenPictures();
    for (let i = 0; i < 16; i++) {
      const picture = new Uint8ClampedArray(80 * 60 * 4).fill(145);
      if (movement === 'small subject') picture.fill(158, (i * 4 + 80) * 4, (i * 4 + 84) * 4);
      else picture.fill(145 + i);
      assert.equal(detector.observe(i * 0.06, picture, 80), null);
    }
    assert.equal(detector.finish(), null);
  }
});

test('a brief repeated frame run does not create a coverage gap', () => {
  const detector = watchFrozenPictures();
  const picture = new Uint8ClampedArray(20 * 20 * 4).fill(170);
  detector.observe(0, picture, 20);
  detector.observe(0.12, picture, 20);
  detector.observe(0.24, picture, 20);
  assert.equal(detector.observe(0.32, picture.map(value => value - 50), 20), null);
  assert.equal(detector.finish(), null);
});
