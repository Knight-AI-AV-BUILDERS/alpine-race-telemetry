// Stats on a run whose answers are known by hand: speed 10 + u m/s from u = 0 to 60 s,
// so distance 10u + u²/2, a 2,400 m course, cameras 2 and 5 at 400 m and 1,200 m.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runStats, clipStats, sections, splits } from '../site/lib/stats.js';

const a = {
  start: 0, finish: 60, passages: [0, 20, 40, 60], spans: [[10, 30]],
  speed: (u) => 10 + u, distance: (u) => 10 * u + (u * u) / 2,
};
const course = { length: 2400, drop: 600, points: [0, 400, 1200, 2400], pointPos: [2, 5] };
const get = (list, label) => { const s = list.find((x) => x.label === label); assert.ok(s, `missing ${label}`); return s; };

test('whole-run stats', () => {
  const s = runStats(a, course);
  assert.ok(s.length >= 12);
  assert.equal(get(s, 'Run time').value, '60.00 s');
  assert.equal(get(s, 'Average speed').value, '144 km/h');
  assert.equal(get(s, 'Top speed').value, '252 km/h');
  assert.match(get(s, 'Top speed').sub, /^at 2,400 m, 60\.0 s in$/);
  assert.equal(get(s, 'Speed at the finish').value, '252 km/h');
  assert.equal(get(s, 'Strongest acceleration').value, '0.10 g');
  assert.equal(get(s, 'Hardest braking').value, '-');
  assert.equal(get(s, 'Vertical speed').value, '10.0 m/s');
  assert.equal(get(s, 'Fastest section').value, '216 km/h');
  assert.equal(get(s, 'Fastest section').sub, 'Camera 5 to finish');
  assert.equal(get(s, 'Slowest section').sub, 'Start to camera 2');
  assert.equal(get(s, 'Time above 100 km/h').value, '42.2 s');
  assert.equal(get(s, 'Seen on video').value, '33%');
});

test('head-to-head stats appear when there is a second racer', () => {
  const rows = [{ d: 100, gap: -0.1 }, { d: 1300, gap: 0.42 }, { d: 2390, gap: 0.3 }];
  const s = runStats(a, { ...course, rows, other: 'RYACOC' });
  assert.equal(get(s, 'Gap to RYACOC at the last shared point').value, '+0.30 s');
  assert.equal(get(s, 'Biggest lead over RYACOC').value, '0.42 s');
  assert.equal(get(s, 'Biggest lead over RYACOC').sub, 'at 1,300 m');
});

test('sections and splits', () => {
  assert.deepEqual(sections(a, course.points, course.pointPos).map((x) => Math.round(x.v * 3.6)), [72, 144, 216]);
  assert.deepEqual(splits(a, course.points, course.pointPos).map((r) => [r.name, r.t]), [['Camera 2', 20], ['Camera 5', 40], ['Finish', 60]]);
});

test('clip stats, before and after tracking', () => {
  const series = Array.from({ length: 501 }, (_, i) => ({ t: i / 50, inliers: 100 }));
  const clip = { pos: 5, survey: { series } };
  const opts = { utcOf: (m) => m + 35, points: course.points, pointPos: course.pointPos };
  let s = clipStats(a, clip, opts);
  assert.ok(s.length >= 10);
  assert.equal(get(s, 'Camera').sub, 'at 1,200 m on the course');
  assert.equal(get(s, 'Passes the camera').value, '40.00 s');
  assert.equal(get(s, 'Speed at the camera').value, '180 km/h');
  assert.equal(get(s, 'Racer in view').value, '10.0 s');
  assert.equal(get(s, 'Course covered in view').value, '500 m');
  assert.equal(get(s, 'Average speed in view').value, '180 km/h');
  assert.equal(get(s, 'Speed change in view').value, '+36 km/h');
  assert.equal(get(s, 'Frame rate').value, '-');
  assert.equal(get(s, 'Footage').value, 'Steady');
  assert.equal(get(s, 'Clip starts at').value, '00:00:35.00');
  const frames = Array.from({ length: 10 }, (_, i) => (i < 8 ? { t: 2 + i / 50, box: [0, 0, 1, 1], c: 0.9, src: 'flow' } : { t: 2 + i / 50, box: null, c: 0 }));
  clip.track = { frames, window: { t0: 2, t1: 6 }, ai: { used: true, found: 7, asked: 8, costUsd: 0.021 } };
  s = clipStats(a, clip, opts);
  assert.ok(s.length >= 14);
  assert.equal(get(s, 'Racer in view').value, '0.1 s');
  assert.equal(get(s, 'Frame rate').value, '50 fps');
  assert.equal(get(s, 'Frames followed').value, '80%');
  assert.equal(get(s, 'Tracking confidence').value, '90%');
  assert.equal(get(s, 'AI sightings').value, '7 of 8');
  assert.equal(get(s, 'AI cost for this clip').value, '$0.021');
});
