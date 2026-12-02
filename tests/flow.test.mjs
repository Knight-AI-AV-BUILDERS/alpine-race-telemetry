import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pyramid, cameraMotion } from '../site/lib/flow.js';

function seeded(s) { return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
function scene(w, h, rnd) {
  // smooth random texture: sum of blurred blobs, like trees and fences on snow
  const d = new Float32Array(w * h).fill(200);
  for (let k = 0; k < 220; k++) {
    const cx = rnd() * w, cy = rnd() * h, r = 2 + rnd() * 9, a = (rnd() - 0.6) * 160;
    for (let y = Math.max(0, cy - 3 * r | 0); y < Math.min(h, cy + 3 * r); y++)
      for (let x = Math.max(0, cx - 3 * r | 0); x < Math.min(w, cx + 3 * r); x++)
        d[y * w + x] += a * Math.exp(-((x - cx) ** 2 + (y - cy) ** 2) / (2 * r * r));
  }
  return { data: d, w, h };
}
function warp(img, M) {
  // output(x', y') = input(inverse(M)(x', y'))
  const [a, mb, tx, b, , ty] = M, det = a * a + b * b, o = new Float32Array(img.w * img.h);
  for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) {
    const u = x - tx, v = y - ty, sx = (a * u + b * v) / det, sy = (-b * u + a * v) / det;
    const x0 = Math.floor(sx), y0 = Math.floor(sy);
    if (x0 < 0 || y0 < 0 || x0 >= img.w - 1 || y0 >= img.h - 1) { o[y * img.w + x] = 200; continue; }
    const fx = sx - x0, fy = sy - y0, i = y0 * img.w + x0, d = img.data;
    o[y * img.w + x] = (1 - fy) * ((1 - fx) * d[i] + fx * d[i + 1]) + fy * ((1 - fx) * d[i + img.w] + fx * d[i + img.w + 1]);
  }
  return { data: o, w: img.w, h: img.h };
}

test('recovers a known pan, zoom and roll', () => {
  const A = scene(480, 270, seeded(7));
  const s = 1.02, th = 0.5 * Math.PI / 180, a = s * Math.cos(th), b = s * Math.sin(th);
  const M = [a, -b, 7.3, b, a, -4.1];
  const B = warp(A, M);
  const r = cameraMotion(pyramid(A), pyramid(B), { rng: seeded(1) });
  assert.ok(r && r.inliers > 50, `inliers ${r && r.inliers}`);
  const zoom = Math.hypot(r.M[0], r.M[3]);
  assert.ok(Math.abs(zoom - s) < 0.003, `zoom ${zoom}`);
  // displacement of the image centre
  const c = [240, 135], tc = [M[0] * c[0] + M[1] * c[1] + M[2], M[3] * c[0] + M[4] * c[1] + M[5]];
  const ec = [r.M[0] * c[0] + r.M[1] * c[1] + r.M[2], r.M[3] * c[0] + r.M[4] * c[1] + r.M[5]];
  assert.ok(Math.hypot(tc[0] - ec[0], tc[1] - ec[1]) < 0.2, `centre error ${Math.hypot(tc[0] - ec[0], tc[1] - ec[1])}`);
});
