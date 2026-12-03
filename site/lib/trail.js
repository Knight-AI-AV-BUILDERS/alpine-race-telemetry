// The athlete's path drawn over the video. World-anchored: every past position is kept in the
// coordinates of the clip's first frame and mapped into the current frame through the camera
// motion, so the line stays painted on the snow while the camera pans. Smoothed in time, drawn
// as a ribbon that is wider where the athlete is closer to the camera, and interpolated between
// video frames so it moves at the display's refresh rate (120 Hz on a fast screen).
import { invAffine, applyM } from './track-core.js';
import { MAX_PICTURE_STEP_S } from './coverage.js';

const I = [1, 0, 0, 0, 1, 0];
// A then B: (B ∘ A)
const after = (B, A) => [
  B[0] * A[0] + B[1] * A[3], B[0] * A[1] + B[1] * A[4], B[0] * A[2] + B[1] * A[5] + B[2],
  B[3] * A[0] + B[4] * A[3], B[3] * A[1] + B[4] * A[4], B[3] * A[2] + B[4] * A[5] + B[5],
];
const lerp = (a, b, f) => a + (b - a) * f;
const lerpM = (A, B, f) => A.map((v, i) => lerp(v, B[i], f));

// Gaussian smoothing over consecutive valid samples (never across a gap).
function smoothRuns(vals, sigma) {
  const out = vals.map(() => null), r = Math.ceil(3 * sigma);
  for (let i = 0; i < vals.length; i++) {
    if (!vals[i]) continue;
    const acc = vals[i].map(() => 0);
    let sw = 0;
    for (const dir of [-1, 1]) for (let k = dir < 0 ? 0 : 1; k <= r; k++) {
      const v = vals[i + dir * k];
      if (!v) break;
      const w = Math.exp(-(k * k) / (2 * sigma * sigma));
      for (let j = 0; j < acc.length; j++) acc[j] += w * v[j];
      sw += w;
    }
    out[i] = acc.map((a) => a / sw);
  }
  return out;
}

// A brief occlusion can keep a faint path between two observations. Longer gaps
// stay empty. At each end the short fade applies to the ribbon alone.
export function bridgeGaps(raw, t, { maxGap = MAX_PICTURE_STEP_S, ext = 0.12 } = {}) {
  const n = raw.length, out = raw.map((v) => (v ? [...v, 1] : null)), idx = [];
  raw.forEach((v, i) => { if (v) idx.push(i); });
  if (idx.length < 2) return out;
  const vel = (k) => {
    const i = idx[k], a = idx[Math.max(0, k - 3)], b = idx[Math.min(idx.length - 1, k + 3)], dt = t[b] - t[a];
    return raw[i].map((_, j) => (dt > 0 ? (raw[b][j] - raw[a][j]) / dt : 0));
  };
  for (let k = 0; k + 1 < idx.length; k++) {
    const a = idx[k], b = idx[k + 1], h = t[b] - t[a];
    if (b - a <= 1 || !(h > 0) || h > maxGap) continue;
    const va = vel(k), vb = vel(k + 1);
    for (let i = a + 1; i < b; i++) {
      const s = (t[i] - t[a]) / h, s2 = s * s, s3 = s2 * s;
      const h00 = 2 * s3 - 3 * s2 + 1, h10 = s3 - 2 * s2 + s, h01 = -2 * s3 + 3 * s2, h11 = s3 - s2;
      out[i] = [...raw[a].map((pa, j) => h00 * pa + h10 * h * va[j] + h01 * raw[b][j] + h11 * h * vb[j]), 0.32];
    }
  }
  for (const [k, dir] of [[0, -1], [idx.length - 1, 1]]) {
    const i0 = idx[k], v0 = vel(k);
    for (let i = i0 + dir; i >= 0 && i < n && Math.abs(t[i] - t[i0]) <= ext; i += dir) {
      if (out[i]) break;
      const dt = t[i] - t[i0];
      out[i] = [...raw[i0].map((pa, j) => (j < 2 ? pa + v0[j] * dt : pa)), 0.32 * (1 - Math.abs(dt) / ext)];
    }
  }
  return out;
}

// From a track (trackClip result) to what drawing needs: times, frame-to-world transforms, and the
// athlete's smoothed foot point and box size in world coordinates.
export function prepareTrail(track, { sigma = 3.5 } = {}) {
  const fr = track.frames, n = fr.length, W = new Array(n), starts = new Array(n), boundaries = [0];
  const anchorRanges = new Map();
  const t = fr.map((f) => f.t);
  for (let i = 0; i < n; i++) {
    if (i > 0 && t[i] - t[i - 1] > MAX_PICTURE_STEP_S) boundaries.push(i);
    starts[i] = boundaries.at(-1);
    W[i] = i === starts[i] ? I : after(W[i - 1], fr[i].M ? invAffine(fr[i].M) : I);
    if (fr[i].anchor && fr[i].src === 'ai' && fr[i].box) {
      const range = anchorRanges.get(starts[i]);
      anchorRanges.set(starts[i], [range?.[0] ?? t[i], t[i]]);
    }
  }
  // W[i] maps frame i into the first frame of its uninterrupted section.
  const raw = fr.map((f, i) => {
    if (!f.box || f.src === 'coast') return null;
    const [x, y, w, h] = f.box, [fx, fy] = applyM(W[i], x + w / 2, y + 0.94 * h);
    return [fx, fy, w * Math.hypot(W[i][0], W[i][3]), h * Math.hypot(W[i][0], W[i][3]), f.c];
  });
  const sources = fr.map((f, i) => raw[i] ? f.src : null);
  const S = boundaries.flatMap((start, i) => {
    const end = boundaries[i + 1] ?? n;
    return smoothRuns(bridgeGaps(raw.slice(start, end), t.slice(start, end)), sigma);
  });
  return { t, W, S, starts, sources, anchorRanges, aspect: track.aspect || 9 / 16 };
}

// Colour helpers: '#rrggbb' or 'rgb(...)' with an alpha.
function withAlpha(col, a) {
  if (col.startsWith('#')) {
    const h = col.length === 4 ? col.slice(1).split('').map((c) => c + c).join('') : col.slice(1, 7);
    return `rgba(${parseInt(h.slice(0, 2), 16)},${parseInt(h.slice(2, 4), 16)},${parseInt(h.slice(4, 6), 16)},${a})`;
  }
  const m = col.match(/[\d.]+/g) || [0, 0, 0];
  return `rgba(${m[0]},${m[1]},${m[2]},${a})`;
}
function withAlphaGradient(g, a, b) {
  const gr = g.createLinearGradient(a[0], a[1], b[0], b[1]);
  gr.addColorStop(0, 'rgba(255,255,255,0)'); gr.addColorStop(0.5, 'rgba(255,255,255,0.25)'); gr.addColorStop(1, 'rgba(255,255,255,0.8)');
  return gr;
}

// Catmull-Rom: three extra points between samples, so 25 fps clips draw as smoothly as 50 fps.
function subdivide(pts) {
  if (pts.length < 3) return pts;
  const out = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
    for (let k = 0; k < 4; k++) {
      const t = k / 4, t2 = t * t, t3 = t2 * t;
      const cr = (a, b, c, d) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push({ xy: [cr(p0.xy[0], p1.xy[0], p2.xy[0], p3.xy[0]), cr(p0.xy[1], p1.xy[1], p2.xy[1], p3.xy[1])],
        age: p1.age + (p2.age - p1.age) * t, size: p1.size + (p2.size - p1.size) * t });
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

// Outline of a variable-width line as one closed path (left edge forward, right edge back).
function ribbon(g, seq, half, dy = 0) {
  const L = [], R = [];
  for (let i = 0; i < seq.length; i++) {
    const a = seq[Math.max(0, i - 1)].xy, b = seq[Math.min(seq.length - 1, i + 1)].xy;
    let nx = -(b[1] - a[1]), ny = b[0] - a[0];
    const len = Math.hypot(nx, ny) || 1; nx /= len; ny /= len;
    const w = half(seq[i]), [x, y] = seq[i].xy;
    L.push([x + nx * w, y + ny * w + dy]); R.push([x - nx * w, y - ny * w + dy]);
  }
  g.beginPath();
  g.moveTo(L[0][0], L[0][1]);
  for (let i = 1; i < L.length; i++) g.lineTo(L[i][0], L[i][1]);
  // round head cap
  const h = seq[seq.length - 1], hw = half(h);
  g.arc(h.xy[0], h.xy[1] + dy, hw, Math.atan2(L.at(-1)[1] - h.xy[1] - dy, L.at(-1)[0] - h.xy[0]), Math.atan2(R.at(-1)[1] - h.xy[1] - dy, R.at(-1)[0] - h.xy[0]), true);
  for (let i = R.length - 1; i >= 0; i--) g.lineTo(R[i][0], R[i][1]);
  g.closePath();
}

function locate(ts, t) {
  if (!ts.length || t < ts[0] - 0.03 || t > ts[ts.length - 1] + 0.03) return null;
  let lo = 0, hi = ts.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (ts[m] <= t) lo = m; else hi = m; }
  const f = ts[hi] > ts[lo] ? Math.min(1, Math.max(0, (t - ts[lo]) / (ts[hi] - ts[lo]))) : 0;
  return { i: lo, j: hi, f };
}

// Where the video's picture sits inside its element (object-fit: contain).
export function contentRect(video, cw, ch) {
  const vw = video.videoWidth || 16, vh = video.videoHeight || 9, s = Math.min(cw / vw, ch / vh);
  return { x: (cw - vw * s) / 2, y: (ch - vh * s) / 2, w: vw * s, h: vh * s };
}

// Media time of the frame on screen, advanced smoothly between frames while playing.
export function videoClock(video) {
  let last = null;
  if ('requestVideoFrameCallback' in HTMLVideoElement.prototype) {
    const onFrame = (now, meta) => { last = { media: meta.mediaTime, at: now }; video.requestVideoFrameCallback(onFrame); };
    video.requestVideoFrameCallback(onFrame);
  }
  return () => {
    if (video.paused || !last || Math.abs(last.media - video.currentTime) > 0.25) return video.currentTime;
    return last.media + Math.min(0.05, ((performance.now() - last.at) / 1000) * video.playbackRate);
  };
}

// Draw the path at media time t. g: 2D context sized in device pixels; rect: the picture's
// rectangle in those pixels. Returns the athlete's head and feet on screen, or null.
export function drawTrail(g, rect, trail, t, { color = '#d3263a', tail = 1.6, scale = 1, label = null, glow = true } = {}) {
  let at = locate(trail.t, t);
  if (!at) return null;
  if (trail.starts[at.i] !== trail.starts[at.j]) {
    if (t > trail.t[at.i] && t < trail.t[at.j]) return null;
    const edge = t <= trail.t[at.i] ? at.i : at.j;
    at = { i: edge, j: edge, f: 0 };
  }
  const Wt = lerpM(trail.W[at.i], trail.W[at.j], at.f), V = invAffine(Wt);
  const toScreen = (p) => { const [u, v] = applyM(V, p[0], p[1]); return [rect.x + u * rect.w, rect.y + v * rect.w]; };
  const zoom = Math.hypot(V[0], V[3]);

  // newest first: the interpolated present, then past samples until the tail or a long gap
  const pts = [];
  const a = trail.S[at.i], b = trail.S[at.j];
  const head = a && b ? a.map((v, k) => lerp(v, b[k], at.f)) : a && at.f < 0.5 ? a : b && at.f >= 0.5 ? b : null;
  if (!head) return null;
  pts.push({ p: head, age: 0 });
  for (let k = at.i; k >= trail.starts[at.i] && t - trail.t[k] <= tail; k--) {
    const s = trail.S[k];
    if (!s) break;
    if (k === at.i && head === a) continue;
    pts.push({ p: s, age: Math.max(0, t - trail.t[k]) });
  }
  const srcA = trail.sources[at.i], srcB = trail.sources[at.j];
  const source = at.f <= 1e-4 ? srcA : at.f >= 1 - 1e-4 ? srcB : srcA === srcB ? srcA : null;
  // A propagated box outside directly observed AI keyframes is only a tentative path.
  const anchorRange = trail.anchorRanges.get(trail.starts[at.i]);
  const anchored = source === 'ai' && anchorRange && t >= anchorRange[0] - 1e-4 && t <= anchorRange[1] + 1e-4;
  // Smoothing also touches the alpha, so clamp the faded interval separately.
  const ha = Math.max(0, Math.min(anchored ? 1 : source ? 0.55 : 0.32, head[5]));
  if (ha <= 0.01) return null;
  const sp = pts.map((q) => ({ ...q, xy: toScreen(q.p), size: q.p[3] * zoom * rect.w }));

  // ribbon, oldest to newest: Catmull-Rom subdivided, then filled as one polygon per pass so the
  // glow has no seams; a gradient along the path fades the tail
  const seq = subdivide(sp.slice().reverse());
  if (seq.length >= 2) {
    const halfW = (q) => 0.5 * Math.min(9 * scale, Math.max(1.8 * scale, 0.075 * q.size)) * (0.3 + 0.7 * (1 - q.age / tail));
    const tailEnd = seq[0].xy, headEnd = seq[seq.length - 1].xy;
    const fade = (a0) => {
      const gr = g.createLinearGradient(tailEnd[0], tailEnd[1], headEnd[0], headEnd[1]);
      gr.addColorStop(0, withAlpha(color, 0));
      gr.addColorStop(0.35, withAlpha(color, 0.35 * a0));
      gr.addColorStop(1, withAlpha(color, a0));
      return gr;
    };
    g.save();
    g.globalAlpha = ha;
    if (glow) {
      g.fillStyle = 'rgba(8,16,26,0.16)'; ribbon(g, seq, (q) => 1.1 * halfW(q), 2 * scale); g.fill();
      g.shadowColor = withAlpha(color, 0.5); g.shadowBlur = 10 * scale;
      g.fillStyle = fade(0.22); ribbon(g, seq, (q) => 2.2 * halfW(q)); g.fill();
      g.shadowBlur = 0;
    }
    g.fillStyle = fade(0.95); ribbon(g, seq, halfW); g.fill();
    if (glow) { g.fillStyle = withAlphaGradient(g, tailEnd, headEnd); ribbon(g, seq, (q) => 0.28 * halfW(q)); g.fill(); }
    g.restore();
  }

  if (!source || t < trail.t[0] || t > trail.t.at(-1)) return null;
  const [hx, hy] = toScreen(head), bw = head[2] * zoom * rect.w, bh = head[3] * zoom * rect.w;
  const hit = { head: [hx, hy - bh], feet: [hx, hy] };
  if (!anchored) return hit;
  // a ring on the snow under the skis: an ellipse reads as lying on the ground
  g.save();
  g.globalAlpha = 0.85 * ha;
  g.strokeStyle = color; g.lineWidth = 1.6 * scale;
  const rx = Math.max(8 * scale, 0.6 * Math.min(bw, 1.1 * bh));
  g.beginPath(); g.ellipse(hx, hy, rx, Math.max(3 * scale, 0.34 * rx), 0, 0, 2 * Math.PI); g.stroke();
  g.globalAlpha = 0.12 * ha; g.fillStyle = color; g.fill();
  g.restore();
  if (label) {
    const font = label.font || `600 ${12 * scale}px sans-serif`;
    g.save();
    g.globalAlpha = ha;
    g.font = font;
    const tw = g.measureText(label.text).width, pad = 7 * scale, cy = hy - bh - 14 * scale;
    const x0 = Math.min(rect.x + rect.w - tw - 2 * pad - 4 * scale, Math.max(rect.x + 4 * scale, hx - tw / 2 - pad)), y0 = Math.max(rect.y + 4 * scale, cy - 22 * scale);
    g.fillStyle = 'rgba(12,22,34,0.62)';
    g.beginPath(); g.roundRect(x0, y0, tw + 2 * pad, 22 * scale, 11 * scale); g.fill();
    g.fillStyle = color; g.beginPath(); g.arc(x0 + 11 * scale, y0 + 11 * scale, 3.5 * scale, 0, 2 * Math.PI); g.fill();
    g.fillStyle = '#fff'; g.textBaseline = 'middle'; g.fillText(label.text, x0 + pad + 9 * scale, y0 + 11.5 * scale);
    g.restore();
  }
  return hit;
}
