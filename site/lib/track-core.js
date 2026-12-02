// Following one subject (the athlete) through a clip, frame by frame.
// Seeded by boxes from Claude, or from motion when AI is off. Between seeds a median-flow box
// tracker carries the box: a grid of points tracked forward and back (pyramidal Lucas-Kanade),
// the median shift and scale of the points that agree, checked against a slowly updated
// appearance template. Through short occlusions (a gate, a net post) the box coasts on its own
// recent motion and is re-found by template search. Boxes are { x, y, w, h } in pixels.
import { at, trackLK, corners } from './flow.js';

const T = 24;                       // template side, in samples
const median = (a) => {
  const s = a.filter(Number.isFinite).sort((x, y) => x - y);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN;
};

export const applyM = (M, x, y) => [M[0] * x + M[1] * y + M[2], M[3] * x + M[4] * y + M[5]];
export const centre = (b) => [b.x + b.w / 2, b.y + b.h / 2];

// Inverse of a 2x3 affine transform [a, b, c, d, e, f] (x' = a x + b y + c, y' = d x + e y + f).
export function invAffine(M) {
  const [a, b, c, d, e, f] = M, det = a * e - b * d || 1e-12;
  return [e / det, -b / det, (b * f - c * e) / det, -d / det, a / det, (c * d - a * f) / det];
}

export function iou(a, b) {
  const x0 = Math.max(a.x, b.x), y0 = Math.max(a.y, b.y), x1 = Math.min(a.x + a.w, b.x + b.w), y1 = Math.min(a.y + a.h, b.y + b.h);
  const i = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  return i / (a.w * a.h + b.w * b.h - i || 1);
}

function clamped(img, x, y) {
  return at(img, Math.min(img.w - 1.001, Math.max(0, x)), Math.min(img.h - 1.001, Math.max(0, y)));
}

export function sampleBox(img, box, n = T) {
  const out = new Float32Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++)
    out[j * n + i] = clamped(img, box.x + ((i + 0.5) * box.w) / n, box.y + ((j + 0.5) * box.h) / n);
  return out;
}

export function ncc(a, b) {
  let ma = 0, mb = 0;
  for (let i = 0; i < a.length; i++) { ma += a[i]; mb += b[i]; }
  ma /= a.length; mb /= b.length;
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < a.length; i++) { const x = a[i] - ma, y = b[i] - mb; sab += x * y; saa += x * x; sbb += y * y; }
  return saa < 1e-6 || sbb < 1e-6 ? 0 : sab / Math.sqrt(saa * sbb);
}

// One median-flow step: where did the box go between two frames? null when the points disagree.
export function medianFlow(prevPyr, curPyr, box, { n = 10 } = {}) {
  const pts = [];
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) pts.push({ x: box.x + ((i + 0.5) * box.w) / n, y: box.y + ((j + 0.5) * box.h) / n });
  const half = box.w < 30 ? 3 : 4;
  const fwd = trackLK(prevPyr, curPyr, pts, { half, keep: true });
  const back = trackLK(curPyr, prevPyr, fwd.map((p) => (p ? { x: p.x2, y: p.y2 } : { x: -1e4, y: -1e4 })), { half, keep: true });
  const good = [];
  for (let k = 0; k < pts.length; k++) {
    const f = fwd[k], b = back[k];
    if (f && b) good.push({ ...f, fb: Math.hypot(b.x2 - pts[k].x, b.y2 - pts[k].y) });
  }
  if (good.length < Math.max(6, 0.15 * pts.length)) return null;
  const fbMed = median(good.map((g) => g.fb));
  if (fbMed > 3) return null;
  const kept = good.filter((g) => g.fb <= Math.max(fbMed, 0.5));
  if (kept.length < 5) return null;
  const dx = median(kept.map((g) => g.x2 - g.x)), dy = median(kept.map((g) => g.y2 - g.y));
  const ratios = [], step = Math.max(1, kept.length >> 4);
  for (let a = 0; a < kept.length; a++) for (let b = a + 1; b < kept.length; b += step) {
    const d0 = Math.hypot(kept[a].x - kept[b].x, kept[a].y - kept[b].y);
    if (d0 > 2) ratios.push(Math.hypot(kept[a].x2 - kept[b].x2, kept[a].y2 - kept[b].y2) / d0);
  }
  const s = Math.min(1.08, Math.max(0.92, median(ratios) || 1));
  const [cx, cy] = centre(box), w = box.w * s, h = box.h * s;
  return { box: { x: cx + dx - w / 2, y: cy + dy - h / 2, w, h }, fb: fbMed, n: kept.length };
}

// Best template match around a point (coarse grid, then a one-pixel refine). Scored by the weaker
// of two templates: the running one and the one taken at the last seed, so a patch of background
// that happens to resemble a recently drifted template does not win.
export function searchTemplate(img, tmpls, size, cx, cy, radius) {
  let best = { score: -1, x: cx, y: cy };
  const scan = (x0, x1, y0, y1, step) => {
    for (let y = y0; y <= y1; y += step) for (let x = x0; x <= x1; x += step) {
      const patch = sampleBox(img, { x: x - size.w / 2, y: y - size.h / 2, w: size.w, h: size.h });
      const s = Math.min(...tmpls.map((t) => ncc(t, patch)));
      if (s > best.score) best = { score: s, x, y };
    }
  };
  const st = Math.max(2, Math.round(size.w / 8));
  scan(cx - radius, cx + radius, cy - radius, cy + radius, st);
  scan(best.x - st, best.x + st, best.y - st, best.y + st, 1);
  return best;
}

// Without AI: at a moment the camera is following the athlete, the athlete is the patch that does
// NOT move with the background. Points near the centre whose motion disagrees with the camera's.
export function motionSeed(prevPyr, curPyr, M) {
  const img = prevPyr[0], W = img.w, H = img.h;
  const pts = corners(img, { cell: 8, max: 400, mask: (x, y) => x < 0.2 * W || x > 0.8 * W || y < 0.15 * H || y > 0.85 * H });
  const m = trackLK(prevPyr, curPyr, pts, { half: 4 });
  if (m.length < 8) return null;
  const res = m.map((p) => { const [x, y] = applyM(M, p.x, p.y); return { ...p, r: Math.hypot(x - p.x2, y - p.y2) }; });
  const thr = Math.max(1.5, 3 * median(res.map((p) => p.r)));
  const odd = res.filter((p) => p.r > thr);
  if (odd.length < 3) return null;
  const mx = median(odd.map((p) => p.x2)), my = median(odd.map((p) => p.y2));
  const near = odd.filter((p) => Math.hypot(p.x2 - mx, p.y2 - my) < 0.12 * W);
  if (near.length < 3) return null;
  const sx = median(near.map((p) => Math.abs(p.x2 - mx))), sy = median(near.map((p) => Math.abs(p.y2 - my)));
  const w = Math.min(0.25 * W, Math.max(0.04 * W, 4 * sx)), h = Math.min(0.35 * H, Math.max(0.05 * W, 4 * sy));
  return { x: mx - w / 2, y: my - h / 2, w, h };
}

function invM(M, u, v) {
  const [a, , tx, b, , ty] = M, det = a * a + b * b || 1, x = u - tx, y = v - ty;
  return [(a * x + b * y) / det, (-b * x + a * y) / det];
}

// Does the patch at c move like the subject (by vel) or like the background (by the camera)?
// False only when the two motions differ clearly and the background explains the patch better:
// that is how a gate pole or a fence post that resembles the athlete gets rejected.
export function movesLikeSubject(prevImg, img, size, c, vel, M) {
  if (!M) return true;
  const [bx, by] = invM(M, c[0], c[1]), sx = c[0] - vel[0], sy = c[1] - vel[1];
  if (Math.hypot(bx - sx, by - sy) < 2) return true;
  const patch = sampleBox(img, { x: c[0] - size.w / 2, y: c[1] - size.h / 2, w: size.w, h: size.h });
  const asSubject = ncc(patch, sampleBox(prevImg, { x: sx - size.w / 2, y: sy - size.h / 2, w: size.w, h: size.h }));
  const asBackground = ncc(patch, sampleBox(prevImg, { x: bx - size.w / 2, y: by - size.h / 2, w: size.w, h: size.h }));
  return asSubject >= asBackground;
}

// The tracker. seed() starts or corrects it; step() moves it one frame. Each step returns
// { box, c, source } (c: 0-1 confidence); while coasting also why ('flow', 'look', 'anchor',
// 'background', 'size'); { box: null, why } on the frame it is lost; null after that.
export function makeTracker({ coastFrames = 25 } = {}) {
  let box = null, tmpl = null, anchor = null, seedC = 0, source = null, vel = [0, 0], coast = 0, bgLock = 0;
  const sane = (b, img) => b.w > 3 && b.h > 3 && b.w < 0.6 * img.w && b.h < 0.8 * img.h
    && b.x + b.w > 0 && b.y + b.h > 0 && b.x < img.w && b.y < img.h;
  return {
    get box() { return box; },
    seed(img, b, c, src) {
      if (box && iou(box, b) > 0.25) {
        // agree: pull toward the seed rather than jump
        const [ax, ay] = centre(box), [bx, by] = centre(b), w = (box.w + b.w) / 2, h = (box.h + b.h) / 2;
        box = { x: (ax + bx) / 2 - w / 2, y: (ay + by) / 2 - h / 2, w, h };
      } else { box = { ...b }; vel = [0, 0]; }
      tmpl = sampleBox(img, box); anchor = tmpl.slice(); seedC = c; source = src; coast = 0; bgLock = 0;
      return { box: { ...box }, c, source };
    },
    // M: camera motion from the previous frame to this one (pixels), when known
    step(prevPyr, curPyr, M = null) {
      if (!box) return null;
      const img = curPyr[0], prevC = centre(box);
      const r = medianFlow(prevPyr, curPyr, box);
      let app = -1, why = r ? 'size' : 'flow', flowBox = null;
      if (r && sane(r.box, img)) {
        const patch = sampleBox(img, r.box);
        app = ncc(tmpl, patch);
        const c = centre(r.box), d = [c[0] - prevC[0], c[1] - prevC[1]];
        // a box that suddenly moves exactly with the background has slid onto it
        let suspicious = false;
        if (M) {
          const cam = applyM(M, prevC[0], prevC[1]), cd = [cam[0] - prevC[0], cam[1] - prevC[1]];
          suspicious = Math.hypot(vel[0] - cd[0], vel[1] - cd[1]) > 2 && Math.hypot(d[0] - cd[0], d[1] - cd[1]) < 1 && Math.hypot(d[0] - vel[0], d[1] - vel[1]) > 2;
        }
        bgLock = suspicious ? bgLock + 1 : 0;
        const anc = ncc(anchor, patch);
        // points that agree closely are evidence enough: an athlete's pose changes faster than
        // any template, and a white suit on snow has little texture to compare
        const flowGood = r.fb < 1 && r.n >= 25;
        why = bgLock >= 3 ? 'background' : app > 0.35 && anc > 0.2 ? '' : flowGood && anc > 0 ? '' : app <= 0.35 ? 'look' : 'anchor';
        if (!why) {
          box = r.box; coast = 0;
          if (!suspicious) vel = [0.7 * vel[0] + 0.3 * d[0], 0.7 * vel[1] + 0.3 * d[1]];
          const rate = app > 0.6 ? 0.1 : 0.3, cur = sampleBox(img, box);
          for (let i = 0; i < tmpl.length; i++) tmpl[i] = (1 - rate) * tmpl[i] + rate * cur[i];
          return { box: { ...box }, c: Math.min(seedC, 0.45 + 0.55 * Math.max(app, flowGood ? 0.6 : 0)), source };
        }
        flowBox = bgLock >= 3 ? null : r.box;
      }
      // occluded or drifting: coast on recent motion, try to find it again by appearance
      if (++coast > coastFrames) { box = null; return { box: null, why: 'lost' }; }
      // follow the points if they still agree with each other, else the recent motion
      const fc = flowBox ? centre(flowBox) : null;
      const px = fc ? fc[0] : prevC[0] + vel[0], py = fc ? fc[1] : prevC[1] + vel[1];
      const hit = searchTemplate(img, [tmpl, anchor], box, px, py, Math.max(6, Math.round(0.6 * box.w)));
      if (hit.score > 0.7 && movesLikeSubject(prevPyr[0], img, box, [hit.x, hit.y], vel, M)) {
        box = { ...box, x: hit.x - box.w / 2, y: hit.y - box.h / 2 }; coast = 0;
        return { box: { ...box }, c: Math.min(seedC, 0.4 + 0.6 * hit.score), source };
      }
      box = { ...box, x: px - box.w / 2, y: py - box.h / 2 };
      if (!sane(box, img)) { box = null; return { box: null, why: 'left frame' }; }
      return { box: { ...box }, c: Math.min(seedC, 0.5) * (1 - coast / (coastFrames + 1)), source: 'coast', why };
    },
  };
}
