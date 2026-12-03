import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pyramid, cameraMotion } from '../site/lib/flow.js';
import { makeTracker, motionSeed, medianFlow, iou, centre } from '../site/lib/track-core.js';
import { bridgeGaps, drawTrail, prepareTrail } from '../site/lib/trail.js';

import { seeded, frame, bg, fig, W, H, scenePos } from './track-scene.mjs';

test('median flow follows a figure while the camera pans', () => {
  const p0 = scenePos(0), p1 = scenePos(1);
  const A = pyramid(frame(bg, W, H, p0.ox, p0.oy, fig, p0.fx, p0.fy)), B = pyramid(frame(bg, W, H, p1.ox, p1.oy, fig, p1.fx, p1.fy));
  const r = medianFlow(A, B, { x: p0.fx, y: p0.fy, w: 18, h: 26 });
  assert.ok(r, 'tracked');
  const [cx, cy] = centre(r.box);
  assert.ok(Math.hypot(cx - (p1.fx + 9), cy - (p1.fy + 13)) < 1.2, `centre error ${cx - p1.fx - 9}, ${cy - p1.fy - 13}`);
});

test('tracker keeps the figure through a post crossing in front of it', () => {
  const tr = makeTracker();
  let prev = null, worst = 0, lostAt = -1;
  for (let k = 0; k < 40; k++) {
    const p = scenePos(k);
    // a fixed course post (moves with the background) passes in front of the figure around k = 20
    const post = 160 + 12 * 6 - 6 * k;
    const cur = pyramid(frame(bg, W, H, p.ox, p.oy, fig, p.fx, p.fy, post));
    if (k === 0) tr.seed(cur[0], { x: p.fx - 2, y: p.fy + 1, w: 21, h: 25 }, 0.9, 'ai');
    else {
      const r = tr.step(prev, cur, [1, 0, -6, 0, 1, -0.5]);
      if (!r || !r.box) { lostAt = k; break; }
      const [cx, cy] = centre(r.box);
      worst = Math.max(worst, Math.hypot(cx - (p.fx + 9), cy - (p.fy + 13)));
    }
    prev = cur;
  }
  assert.equal(lostAt, -1, `lost at frame ${lostAt}`);
  assert.ok(worst < 4, `worst centre error ${worst.toFixed(2)} px`);
});

test('a reseed far from the current box replaces it, a close one is blended', () => {
  const p = scenePos(0), img = frame(bg, W, H, p.ox, p.oy, fig, p.fx, p.fy);
  const tr = makeTracker();
  tr.seed(img, { x: 10, y: 10, w: 20, h: 20 }, 0.9, 'ai');
  tr.seed(img, { x: 200, y: 100, w: 20, h: 20 }, 0.8, 'ai');
  assert.deepEqual(tr.box, { x: 200, y: 100, w: 20, h: 20 });
  tr.seed(img, { x: 204, y: 100, w: 20, h: 20 }, 0.8, 'ai');
  assert.equal(tr.box.x, 202);
  assert.ok(iou(tr.box, { x: 200, y: 100, w: 20, h: 20 }) > 0.8);
});

test('without AI the moving figure is found from motion alone', () => {
  const p0 = scenePos(5), p1 = scenePos(6);
  const A = pyramid(frame(bg, W, H, p0.ox, p0.oy, fig, p0.fx, p0.fy)), B = pyramid(frame(bg, W, H, p1.ox, p1.oy, fig, p1.fx, p1.fy));
  const cam = cameraMotion(A, B, { rng: seeded(2) });
  assert.ok(cam, 'camera motion');
  const s = motionSeed(A, B, cam.M);
  assert.ok(s, 'seed found');
  const [cx, cy] = centre(s);
  assert.ok(Math.hypot(cx - (p1.fx + 9), cy - (p1.fy + 13)) < 10, `seed centre off by ${Math.hypot(cx - (p1.fx + 9), cy - (p1.fy + 13)).toFixed(1)} px`);
});

test('gaps in the path are bridged smoothly and the ends fade instead of popping', () => {
  const t = Array.from({ length: 60 }, (_, i) => i * 0.02);
  // a racer moving at constant speed, hidden for frames 20-34 and seen only from frame 5 to 50
  const raw = t.map((tt, i) => (i < 5 || i > 50 || (i >= 20 && i < 35) ? null : [tt * 10, 2 + tt * 3, 0.05, 0.08, 0.9]));
  const out = bridgeGaps(raw, t);
  for (let i = 20; i < 35; i++) {
    assert.ok(out[i], `frame ${i} bridged`);
    assert.ok(Math.abs(out[i][0] - t[i] * 10) < 1e-6 && Math.abs(out[i][1] - (2 + t[i] * 3)) < 1e-6, `frame ${i} on the line`);
  }
  assert.ok(out[51] && out[51][5] < 1 && out[51][5] > 0, 'fades after the last sighting');
  assert.ok(out[4] && out[4][5] < 1, 'fades in before the first sighting');
  assert.ok(out[30][5] < 0.5, 'interpolated trail stays faint');
});

test('long occlusions leave a gap and motion estimates never draw a skier marker', () => {
  const t = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9];
  const track = (src) => prepareTrail({ frames: t.map((v, i) => ({
    t: v, box: [0.1 + v * 0.4, 0.2, 0.03, 0.05], c: 0.8, src: i < 3 || i > 7 ? src : 'coast', anchor: i === 0 || i === 2,
  })) });
  const rect = { x: 0, y: 0, w: 800, h: 450 };
  const calls = [];
  const methods = ['beginPath', 'moveTo', 'lineTo', 'arc', 'closePath', 'save', 'restore', 'stroke', 'fill', 'ellipse', 'roundRect', 'fillText'];
  const g = Object.fromEntries(methods.map((key) => [key, () => { calls.push(key); }]));
  g.createLinearGradient = () => ({ addColorStop() {} });
  g.measureText = () => ({ width: 60 });
  const label = { text: 'Skier' };
  const ai = track('ai');
  assert.equal(ai.S[5], null);
  assert.equal(drawTrail(g, rect, ai, 0.5, { label }), null);
  assert.equal(calls.length, 0);
  assert.ok(drawTrail(g, rect, track('motion'), 0.1, { label }));
  assert.ok(calls.includes('fill'));
  assert.ok(!calls.includes('ellipse') && !calls.includes('fillText'));
  calls.length = 0;
  assert.ok(drawTrail(g, rect, ai, 0.1, { label }));
  assert.ok(calls.includes('ellipse') && calls.includes('fillText'));
});

test('AI markers stay between direct keyframes within the same uninterrupted footage', () => {
  const frames = [0, 0.02, 0.04, 0.06, 0.08, 1.02, 1.04, 1.06].map((t, i) => ({
    t, box: [0.2 + t * 0.25, 0.3, 0.04, 0.05], c: 0.9, src: 'ai', anchor: i === 1 || i === 3 || i === 6,
  }));
  const trail = prepareTrail({ frames });
  const rect = { x: 0, y: 0, w: 640, h: 360 };
  const markers = [];
  const canvas = new Proxy({}, { get(_, key) {
    if (key === 'createLinearGradient') return () => ({ addColorStop() {} });
    if (key === 'measureText') return () => ({ width: 60 });
    return () => { if (key === 'ellipse') markers.push(key); };
  } });
  for (const t of [0, 0.07, 0.08, 1.02, 1.06]) {
    assert.ok(drawTrail(canvas, rect, trail, t, { label: { text: 'Skier' } }));
    assert.equal(markers.length, 0, `no identity marker at ${t}`);
  }
  for (const t of [0.02, 0.05, 0.06, 1.04]) {
    assert.ok(drawTrail(canvas, rect, trail, t, { label: { text: 'Skier' } }));
  }
  assert.equal(markers.length, 4);
});

test('a hole between pictures breaks smoothing, trail drawing and camera transforms', () => {
  const frames = [0, 0.02, 0.04, 1.12, 1.14, 1.16].map((t, i) => ({
    t, box: [i < 3 ? 0.2 : 0.6, 0.3, 0.04, 0.05], c: 0.9, src: 'ai',
    M: i === 3 ? [1, 0, -0.3, 0, 1, 0] : null,
  }));
  const trail = prepareTrail({ frames });
  assert.deepEqual(trail.starts, [0, 0, 0, 3, 3, 3]);
  assert.deepEqual(trail.W[3], [1, 0, 0, 0, 1, 0]);
  assert.ok(Math.abs(trail.S[2][0] - 0.22) < 1e-10);
  assert.ok(Math.abs(trail.S[3][0] - 0.62) < 1e-10);
  const canvas = new Proxy({}, { get() { throw new Error('No drawing inside the picture gap'); } });
  assert.equal(drawTrail(canvas, { x: 0, y: 0, w: 640, h: 360 }, trail, 0.5), null);
});
