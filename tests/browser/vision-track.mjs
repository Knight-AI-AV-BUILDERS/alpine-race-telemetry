// Speed at a passage from the shipped tracker's output (accuracy lab).
// At closest approach the racer moves across the view: speed = H * (motion relative to the snow, px/s)
// / (box height, px). Focal length and camera distance cancel; H (racer height in a tuck, with skis)
// only scales every speed alike, which the point placement absorbs.
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';

export function loadTrackVision(trackDir, surveyDir, { H = 1.284, offset = 37, half = 0.15, minFrames = 4 } = {}) {
  const cache = {};
  const load = (code, pos) => {
    const key = `${code}:${pos}`;
    if (key in cache) return cache[key];
    const base = (n) => `${code}_251203_BEAVERCREEK_DH_GJNKJ2_POS${pos}.json`;
    const tf = path.join(trackDir, base()), sf = path.join(surveyDir, base());
    cache[key] = existsSync(tf) && existsSync(sf) ? { track: JSON.parse(readFileSync(tf, 'utf8')), clock: JSON.parse(readFileSync(sf, 'utf8')) } : null;
    return cache[key];
  };
  return (code, pos, { u } = {}) => {
    const d = load(code, pos);
    if (!d || !Number.isFinite(u)) return NaN;
    const t = (u + offset - d.clock.intercept) / d.clock.slope;
    const fr = d.track.frames, rates = [];
    for (let i = 1; i < fr.length; i++) {
      const a = fr[i - 1], b = fr[i];
      if (Math.abs(b.t - t) > half || !a.box || !b.box || a.src === 'coast' || b.src === 'coast' || !b.M) continue;
      const ca = [a.box[0] + a.box[2] / 2, a.box[1] + a.box[3] / 2], cb = [b.box[0] + b.box[2] / 2, b.box[1] + b.box[3] / 2];
      const M = b.M, snow = [M[0] * ca[0] + M[1] * ca[1] + M[2], M[3] * ca[0] + M[4] * ca[1] + M[5]];
      const dt = b.t - a.t, h = (a.box[3] + b.box[3]) / 2;
      if (dt > 0 && h > 0) rates.push(Math.hypot(cb[0] - snow[0], cb[1] - snow[1]) / dt / h);
    }
    if (rates.length < minFrames) return NaN;
    rates.sort((x, y) => x - y);
    return H * rates[rates.length >> 1];
  };
}
