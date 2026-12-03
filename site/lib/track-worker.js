// Module worker: decodes one clip's window and follows the subject in it, off the main thread.
// Messages: load { demuxed } -> keep the encoded frames; grab { times, width } -> JPEG keyframes
// for Claude; track { t0, t1, seeds, fallbackT, width } -> per-frame track and camera motion.
import { grayFromRGBA, pyramid, cameraMotion, seededRng } from './flow.js';
import { makeTracker, motionSeed, invAffine } from './track-core.js';
import { MAX_PICTURE_STEP_S } from './coverage.js';

let demuxed = null;
let pictureGaps = [];

// Decode frames with presentation time in [t0, t1], starting from the last key frame before t0.
async function decodeWindow(d, t0, t1, onFrame) {
  let start = 0;
  for (let i = 0; i < d.chunks.length; i++) if (d.chunks[i].key && d.chunks[i].ts <= t0 * 1e6) start = i;
  let err = null, gapIndex = 0;
  const decoder = new VideoDecoder({
    output: (f) => {
      const t = f.timestamp / 1e6;
      if (t < t0 - 1e-4 || t > t1 + 1e-4 || err) { f.close(); return; }
      while (gapIndex < pictureGaps.length && t >= pictureGaps[gapIndex][1]) gapIndex++;
      if (gapIndex < pictureGaps.length && t > pictureGaps[gapIndex][0]) { f.close(); return; }
      try { onFrame(f, t); } catch (e) { err = e; } finally { f.close(); }
    },
    error: (e) => { err = e; },
  });
  decoder.configure({ ...d.config, optimizeForLatency: false });
  for (let i = start; i < d.chunks.length; i++) {
    const c = d.chunks[i];
    if (c.ts > (t1 + 0.5) * 1e6 && c.key) break;
    while (decoder.decodeQueueSize > 30) await new Promise((r) => setTimeout(r, 1));
    decoder.decode(new EncodedVideoChunk({ type: c.key ? 'key' : 'delta', timestamp: c.ts, duration: c.dur, data: c.data }));
    if (err) break;
  }
  await decoder.flush().catch((e) => { err = err || e; });
  decoder.close();
  if (err) throw err;
}

function canvasFor(width, f) {
  const h = Math.round((f.displayHeight * width) / f.displayWidth);
  const canvas = new OffscreenCanvas(width, h);
  return { canvas, ctx: canvas.getContext('2d', { willReadFrequently: true }), h };
}

async function grab({ times, width = 640 }) {
  const want = [...times].sort((a, b) => a - b), shots = [];
  let k = 0, cv = null;
  await decodeWindow(demuxed, want[0], want[want.length - 1] + 0.1, (f, t) => {
    let useFrame = false;
    while (k < want.length && t >= want[k] - 1e-4) {
      if (t - want[k] <= MAX_PICTURE_STEP_S) useFrame = true;
      k++;
    }
    if (!useFrame) return;
    cv = cv || canvasFor(width, f);
    cv.ctx.drawImage(f, 0, 0, width, cv.h);
    shots.push({ t, bitmap: cv.canvas.transferToImageBitmap() });
  });
  const out = [];
  for (const s of shots) {
    const c = new OffscreenCanvas(s.bitmap.width, s.bitmap.height);
    c.getContext('2d').drawImage(s.bitmap, 0, 0);
    s.bitmap.close();
    out.push({ t: s.t, jpeg: await c.convertToBlob({ type: 'image/jpeg', quality: 0.82 }) });
  }
  return out;
}

// Positions are stored in units of the frame width (x / W, y / W) so one similarity transform
// serves both axes; M maps the previous frame to this one in the same units.
// When a seed arrives after a stretch with no confident box (the subject not yet found, or lost
// behind trees), the stretch is filled by tracking backward from the seed, so the path starts
// where the athlete first appears rather than at the first keyframe Claude saw.
const MAX_GAP = 150;

function toU8(img) { const u = new Uint8ClampedArray(img.data.length); u.set(img.data); return { u, w: img.w, h: img.h }; }
function fromU8(g) { return { data: Float32Array.from(g.u), w: g.w, h: g.h }; }

async function track({ t0, t1, seeds = [], fallbackT = null, width = 640 }, progress) {
  const frames = [], gap = [];
  let tracker = makeTracker();
  const pending = [...seeds].sort((a, b) => a.t - b.t);
  let prev = null, cv = null, n = 0, usedFallback = false;
  const k = 1 / width;
  const norm = (b) => [b.x * k, b.y * k, b.w * k, b.h * k];

  const backfill = (curPyr, Mk, seeded) => {
    if (!gap.length || !seeded || !seeded.box) { gap.length = 0; return; }
    const bt = makeTracker();
    bt.seed(curPyr[0], seeded.box, seeded.c, seeded.source);
    let later = curPyr, Mlater = Mk;
    for (let g = gap.length - 1; g >= 0; g--) {
      const e = gap[g], pyr = pyramid(fromU8(e.gray));
      const r = bt.step(later, pyr, Mlater ? invAffine(Mlater) : null);
      if (!r || !r.box || r.source === 'coast') break;
      frames[e.i] = { ...frames[e.i], box: norm(r.box), c: Number(r.c.toFixed(3)), src: seeded.source, why: undefined, back: true };
      later = pyr; Mlater = e.M;
    }
    gap.length = 0;
  };

  await decodeWindow(demuxed, t0, t1, (f, t) => {
    if (frames.length && t - frames.at(-1).t > MAX_PICTURE_STEP_S) {
      tracker = makeTracker();
      prev = null;
      usedFallback = false;
      gap.length = 0;
    }
    cv = cv || canvasFor(width, f);
    cv.ctx.drawImage(f, 0, 0, width, cv.h);
    const gray = grayFromRGBA(cv.ctx.getImageData(0, 0, width, cv.h).data, width, cv.h);
    const cur = pyramid(gray);
    let M = null, rec = null, seeded = null;
    if (prev) {
      const b = tracker.box, pad = b ? 0.5 * b.w : 0;
      const mask = b ? (x, y) => x > b.x - pad && x < b.x + b.w + pad && y > b.y - pad && y < b.y + b.h + pad : null;
      const cam = cameraMotion(prev, cur, { mask, rng: seededRng(n + 1) });
      M = cam ? cam.M : null;
      rec = tracker.step(prev, cur, M);
      // no AI seed at all: whenever the camera is clearly following someone and nothing is
      // tracked, look for the patch that does not move with the background
      if (!seeds.length && M && !tracker.box && n % 8 === 0) {
        const c = [width / 2, cv.h / 2], [mx, my] = [M[0] * c[0] + M[1] * c[1] + M[2], M[3] * c[0] + M[4] * c[1] + M[5]];
        if (Math.hypot(mx - c[0], my - c[1]) > 2.5 || (fallbackT !== null && !usedFallback && t >= fallbackT)) {
          usedFallback = usedFallback || (fallbackT !== null && t >= fallbackT);
          const s = motionSeed(prev, cur, M);
          if (s) rec = seeded = tracker.seed(cur[0], s, 0.5, 'motion');
        }
      }
    }
    while (pending.length && t >= pending[0].t - 1e-3) {
      const s = pending.shift();
      if (Math.abs(t - s.t) < 0.05) {
        const [x, y, w, h] = s.box;
        rec = seeded = tracker.seed(cur[0], { x: x * width, y: y * cv.h, w: w * width, h: h * cv.h }, s.c, s.src || 'ai');
      }
    }
    if (seeded) backfill(cur, M, seeded);
    const has = rec && rec.box;
    frames.push({
      t,
      M: M ? [M[0], M[1], M[2] * k, M[3], M[4], M[5] * k] : null,
      box: has ? norm(rec.box) : null,
      c: has ? Number(rec.c.toFixed(3)) : 0,
      src: has ? rec.source : null,
      ...(seeded?.source === 'ai' ? { anchor: true } : {}),
      ...(rec && rec.why ? { why: rec.why } : {}),
    });
    if (!has || rec.source === 'coast') {
      gap.push({ i: frames.length - 1, gray: toU8(gray), M });
      if (gap.length > MAX_GAP) gap.shift();
    } else gap.length = 0;
    prev = cur;
    n++;
    if (progress && n % 25 === 0) progress(t);
  });
  return { width, height: cv ? cv.h : 0, aspect: cv ? cv.h / width : 9 / 16, frames };
}

self.onmessage = async (e) => {
  const { cmd, id } = e.data;
  try {
    if (cmd === 'load') {
      demuxed = e.data.demuxed;
      pictureGaps = e.data.pictureGaps ?? [];
      self.postMessage({ id, ok: true });
    }
    else if (cmd === 'grab') self.postMessage({ id, shots: await grab(e.data) });
    else if (cmd === 'track') self.postMessage({ id, track: await track(e.data, (t) => self.postMessage({ id, progress: t })) });
    else throw new Error(`unknown command ${cmd}`);
  } catch (err) {
    self.postMessage({ id, error: String((err && err.message) || err) });
  }
};
