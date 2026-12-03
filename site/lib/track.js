// Kineticus subject tracking for one clip, from the page: pick the stretch of the clip where the
// camera is following someone, grab four keyframes there, ask Claude (via /api/identify) where
// the athlete is, then follow them frame by frame in a worker. Without AI (budget reached,
// offline, or switched off) the subject is found from motion instead, and the result says so.
import { demux } from './media.js';
import { panSeries } from './analysis.js';

// eight keyframes across the window: the racer is re-found within about half a second of any occlusion
const SEED_FRACTIONS = [0.03, 0.16, 0.29, 0.42, 0.55, 0.68, 0.81, 0.94];
export const MIN_AI_CONFIDENCE = 0.6;

// Where in the clip the camera follows the subject: around the fastest pan, while the pan stays
// above a quarter of its peak, plus a second either side. A still camera: the whole clip.
export function visibleWindow(survey) {
  const ps = panSeries(survey), n = ps.t.length;
  if (!n) return { t0: 0, t1: 0, peak: 0 };
  let peak = 0;
  for (let i = 1; i < n; i++) if (ps.pan[i] > ps.pan[peak]) peak = i;
  if (ps.pan[peak] < 60) return { t0: ps.t[0], t1: ps.t[n - 1], peak: null };
  const thr = Math.max(60, 0.25 * ps.pan[peak]);
  let a = peak, b = peak;
  while (a > 0 && ps.pan[a - 1] > thr) a--;
  while (b < n - 1 && ps.pan[b + 1] > thr) b++;
  return { t0: Math.max(ps.t[0], ps.t[a] - 1.5), t1: Math.min(ps.t[n - 1], ps.t[b] + 1.5), peak: ps.t[peak] };
}

async function toBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// Claude's answer, or { fallback: true, reason } in plain words when AI can't help this time.
export async function identify(jpegs, hint, { endpoint = '/api/identify' } = {}) {
  try {
    const images = await Promise.all(jpegs.map(toBase64));
    const r = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ images, hint }) });
    const j = await r.json().catch(() => null);
    if (!j) return { fallback: true, reason: 'AI is unavailable right now' };
    if (j.error) return { fallback: true, reason: j.error };
    return j;
  } catch {
    return { fallback: true, reason: 'AI is unavailable right now' };
  }
}

export function seedsFrom(answer, times) {
  if (!answer || !Array.isArray(answer.frames)) return [];
  return answer.frames
    .filter((f) => f.found && f.confidence >= MIN_AI_CONFIDENCE && Number.isInteger(f.index) && f.index >= 0 && f.index < times.length
      && f.w > 0.004 && f.h > 0.004 && f.w < 0.6 && f.h < 0.8 && f.x > -0.1 && f.y > -0.1 && f.x < 1 && f.y < 1)
    .map((f) => ({ t: times[f.index], box: [f.x, f.y, f.w, f.h], c: Math.min(1, f.confidence), src: 'ai' }));
}

// Times inside the stretches where the racer was not held (after the first sighting), longest
// stretches first: one near each stretch's start, then one every half second.
export function gapTimes(frames, { minGap = 0.3, every = 0.5, max = 8 } = {}) {
  const held = frames.map((f) => Boolean(f.box) && f.src !== 'coast');
  const first = held.indexOf(true);
  if (first < 0) return [];
  const runs = [];
  for (let i = first; i < frames.length; i++) {
    if (held[i]) continue;
    let j = i; while (j + 1 < frames.length && !held[j + 1]) j++;
    const d = frames[j].t - frames[i].t;
    if (d >= minGap) runs.push({ a: frames[i].t, b: frames[j].t, d });
    i = j;
  }
  runs.sort((p, q) => q.d - p.d);
  const out = [];
  for (const r of runs) for (let t = r.a + 0.15; t <= r.b && out.length < max; t += every) out.push(+t.toFixed(3));
  return out.sort((p, q) => p - q);
}

function rpc(worker) {
  let next = 1;
  const waiting = new Map();
  worker.onmessage = (e) => {
    const w = waiting.get(e.data.id);
    if (!w) return;
    if (e.data.progress !== undefined) { if (w.progress) w.progress(e.data.progress); return; }
    waiting.delete(e.data.id);
    if (e.data.error) w.reject(new Error(e.data.error)); else w.resolve(e.data);
  };
  worker.onerror = (e) => { for (const w of waiting.values()) w.reject(new Error(e.message || 'tracking worker failed')); waiting.clear(); };
  return (msg, transfer = [], progress = null) => new Promise((resolve, reject) => {
    const id = next++;
    waiting.set(id, { resolve, reject, progress });
    worker.postMessage({ ...msg, id }, transfer);
  });
}

// Track the subject in one clip. survey: that clip's camera survey (from surveyClip).
// onStatus(stage): 'keyframes' | 'ai' | 'tracking' | 'done', for the page's status line.
export async function trackClip(file, survey, { useAi = true, hint = 'a downhill ski racer', endpoint, onStatus, onProgress } = {}) {
  const status = (s) => onStatus && onStatus(s);
  const win = visibleWindow(survey);
  const times = SEED_FRACTIONS.map((f) => win.t0 + f * (win.t1 - win.t0));
  const d = await demux(file);
  const worker = new Worker(new URL('./track-worker.js', import.meta.url), { type: 'module' });
  const call = rpc(worker);
  try {
    await call({ cmd: 'load', demuxed: d, pictureGaps: survey.pictureGaps }, d.chunks.map((c) => c.data));
    let seeds = [], ai = { used: false, reason: 'AI tracking is off' };
    if (useAi) {
      status('keyframes');
      const { shots } = await call({ cmd: 'grab', times, width: 640 });
      if (shots.length) {
        status('ai');
        const answer = await identify(shots.map((s) => s.jpeg), hint, { endpoint });
        seeds = seedsFrom(answer, shots.map((s) => s.t));
        ai = answer.fallback
          ? { used: false, reason: answer.reason }
          : { used: true, subject: answer.subject, model: answer.model, costUsd: answer.costUsd, found: seeds.length, asked: shots.length };
      } else ai = { used: false, reason: 'No usable keyframes for AI tracking' };
    }
    status('tracking');
    let { track } = await call({ cmd: 'track', t0: win.t0, t1: win.t1, seeds, fallbackT: win.peak, width: 640 }, [], onProgress);
    // second look: wherever the racer was not held for a third of a second or more, ask again about
    // frames inside that stretch, then follow again with the extra anchors. Where the racer is
    // really hidden (trees, nets) the answer is "not visible" and the drawn path is bridged instead.
    if (useAi && ai.used) {
      const times = gapTimes(track.frames, { minGap: 0.3, every: 0.5, max: 8 });
      if (times.length) {
        const { shots } = await call({ cmd: 'grab', times, width: 640 });
        if (shots.length) {
          status('ai');
          const answer = await identify(shots.map((x) => x.jpeg), hint, { endpoint });
          const more = seedsFrom(answer, shots.map((x) => x.t));
          if (!answer.fallback) { ai.asked += shots.length; ai.found += more.length; ai.costUsd = (ai.costUsd || 0) + (answer.costUsd || 0); }
          if (more.length) {
            seeds = [...seeds, ...more].sort((p, q) => p.t - q.t);
            status('tracking');
            ({ track } = await call({ cmd: 'track', t0: win.t0, t1: win.t1, seeds, fallbackT: win.peak, width: 640 }, [], onProgress));
          }
        }
      }
    }
    status('done');
    return { ...track, window: win, seeds, ai };
  } finally { worker.terminate(); }
}
