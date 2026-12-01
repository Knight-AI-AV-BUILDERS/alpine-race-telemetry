import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pyramid, cameraMotion } from '../site/lib/flow.js';
import { makeTracker, motionSeed, medianFlow, iou, centre } from '../site/lib/track-core.js';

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
