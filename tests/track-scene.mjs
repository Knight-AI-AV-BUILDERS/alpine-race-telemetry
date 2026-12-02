// Synthetic scene for tracker tests: a textured slope, a panning camera, a figure, a post.
import { pyramid } from '../site/lib/flow.js';
export function seeded(s) { return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
export function texture(w, h, rnd, blobs = 260, base = 200) {
  const d = new Float32Array(w * h).fill(base);
  for (let k = 0; k < blobs; k++) {
    const cx = rnd() * w, cy = rnd() * h, r = 2 + rnd() * 9, a = (rnd() - 0.6) * 160;
    for (let y = Math.max(0, cy - 3 * r | 0); y < Math.min(h, cy + 3 * r); y++)
      for (let x = Math.max(0, cx - 3 * r | 0); x < Math.min(w, cx + 3 * r); x++)
        d[y * w + x] += a * Math.exp(-((x - cx) ** 2 + (y - cy) ** 2) / (2 * r * r));
  }
  return { data: d, w, h };
}
// a dark, articulated-looking figure (body, head, two skis) on a transparent sprite
export function sprite(w, h, rnd) {
  const d = new Float32Array(w * h).fill(NaN);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const body = Math.abs(x - w / 2) < w * 0.22 && y > h * 0.2 && y < h * 0.8;
    const head = Math.hypot(x - w / 2, y - h * 0.12) < w * 0.14;
    const skis = y > h * 0.85 && y < h * 0.93;
    if (body || head || skis) d[y * w + x] = 40 + 50 * rnd() + (body && y < h * 0.5 ? 60 : 0);
  }
  return { data: d, w, h };
}
// background shifted by (ox, oy) with the figure pasted at (fx, fy); an optional post at column px
export function frame(bg, W, H, ox, oy, fig, fx, fy, post = null) {
  const o = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const sx = x + ox, sy = y + oy, x0 = Math.floor(sx), y0 = Math.floor(sy), ax = sx - x0, ay = sy - y0, i = y0 * bg.w + x0, b = bg.data;
    o[y * W + x] = (1 - ay) * ((1 - ax) * b[i] + ax * b[i + 1]) + ay * ((1 - ax) * b[i + bg.w] + ax * b[i + bg.w + 1]);
  }
  for (let y = 0; y < fig.h; y++) for (let x = 0; x < fig.w; x++) {
    const v = fig.data[y * fig.w + x], X = Math.round(fx) + x, Y = Math.round(fy) + y;
    if (Number.isFinite(v) && X >= 0 && Y >= 0 && X < W && Y < H) o[Y * W + X] = v;
  }
  if (post !== null) for (let y = 0; y < H; y++) for (let x = Math.round(post); x < Math.round(post) + 6 && x < W; x++) if (x >= 0) o[y * W + x] = 25;
  return { data: o, w: W, h: H };
}

export const W = 320, H = 180;
export const bg = texture(900, 400, seeded(3));
export const fig = sprite(18, 26, seeded(5));
// the camera pans right 6 px/frame following the figure, which drifts slowly across the frame
export const scenePos = (k) => ({ ox: 40 + 6 * k, oy: 60 + 0.5 * k, fx: 140 + 0.6 * k, fy: 70 + 0.25 * k });

