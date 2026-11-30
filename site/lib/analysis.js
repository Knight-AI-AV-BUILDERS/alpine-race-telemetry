// From surveyed clips to per-athlete distance/speed curves (browser port of lab/pipeline.py).
// Inputs only what judges provide: timecoded clips (athlete + POS), course length, start and
// finish altitude. Calibration constants come from the Beaver Creek training athletes.
import { placePoints, athleteCurve } from './engine.js';

export const CAL = {
  clockOffsetS: 37.0,          // video timecode minus GPS clock (TAI-UTC) on the organizer data
  startAfterPanOnset: 0.92,    // run start = first camera starts panning (push-off) + this
  panOnsetThreshold: 60,       // px/s above the still-camera baseline
  startBeforePos1Pass: 3.15,   // fallback when the first camera is not still before the start
  finishAfterLastClipEnd: -0.55, // finish = end of the lowest camera's clip + this
  startSpeed: 12.3,            // m/s at the timing start (GPS zero is a rolling start)
  slopeResistance: 0.78,       // resistance as a fraction of the average slope in the gravity/drag prior;
                               // shapes how fast speed builds (fitted on Beaver Creek training runs)
  tauTolerance: 0.03,
  visionWeight: 0,             // blend of detector speed and the physics prior at a passage (log space)
};

const G = 9.81;
const median = (a) => { const s = a.filter(Number.isFinite).sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN; };

// Camera pan speed in px/s at 960 px width, smoothed over half a second.
export function panSeries(survey) {
  const s = survey.series, k = 960 / survey.width, c = [survey.width / 2, (survey.width * 9) / 32];
  const raw = s.map((r, i) => {
    if (!r.M || i === 0) return 0;
    const M = r.M, dt = r.t - s[i - 1].t;
    const dx = M[0] * c[0] + M[1] * c[1] + M[2] - c[0], dy = M[3] * c[0] + M[4] * c[1] + M[5] - c[1];
    return dt > 0 ? (Math.hypot(dx, dy) * k) / dt : 0;
  });
  const dtm = median(s.slice(1).map((r, i) => r.t - s[i].t)) || 0.04;
  const w = Math.max(1, Math.round(0.5 / dtm)), out = new Array(raw.length).fill(0);
  for (let i = 0; i < raw.length; i++) {
    let sum = 0, n = 0;
    for (let j = Math.max(0, i - (w >> 1)); j <= Math.min(raw.length - 1, i + (w >> 1)); j++) { sum += raw[j]; n++; }
    out[i] = sum / n;
  }
  return { t: s.map((r) => r.t), pan: out };
}

function peaks(ps, n = 3, minGapS = 1) {
  const idx = ps.pan.map((_, i) => i).sort((a, b) => ps.pan[b] - ps.pan[a]), out = [];
  for (const i of idx) {
    if (out.every((j) => Math.abs(ps.t[i] - ps.t[j]) > minGapS)) out.push(i);
    if (out.length === n) break;
  }
  return out.map((i) => ({ t: ps.t[i], pan: ps.pan[i] }));
}

// Constant-slope gravity/drag model fitted to a run time: speed(t) from the start.
export function physicsModel(L, drop, T, v0, alpha = 0.74) {
  const sin = Math.min(0.9, drop / L), cos = Math.sqrt(1 - sin * sin), mu = Math.min(0.95, alpha) * (sin / cos);
  const sim = (k) => {
    let t = 0, x = 0, v = v0; const ts = [0], vs = [v0], xs = [0];
    while (x < L && t < 1000) { v += (G * (sin - mu * cos) - k * v * v) * 0.02; x += v * 0.02; t += 0.02; ts.push(t); vs.push(v); xs.push(x); }
    return { ts, vs, xs, T: t };
  };
  let lo = 1e-5, hi = 0.05;
  for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (sim(mid).T < T) lo = mid; else hi = mid; }
  const r = sim((lo + hi) / 2);
  const at = (arr) => (t) => { const i = Math.min(arr.length - 1, Math.max(0, Math.round(t / 0.02))); return arr[i]; };
  return { speed: at(r.vs), distance: at(r.xs) };
}

// Run start from the highest camera: the operator holds still on the start, then pans as the
// skier pushes off. Falls back to a fixed lag before that camera's passage.
function startFromClip(ci, cal) {
  const { t, pan } = ci.ps;
  const dt = median(t.slice(1).map((x, i) => x - t[i])) || 0.04;
  const still = Math.max(3, Math.round(1.0 / dt));
  const base = median(pan.slice(0, still));
  if (Number.isFinite(base) && base < cal.panOnsetThreshold) {
    for (let i = still; i < pan.length; i++) if (pan[i] > base + cal.panOnsetThreshold) return ci.utc(t[i]) + cal.startAfterPanOnset;
  }
  return ci.cands[0].u - cal.startBeforePos1Pass;
}

/**
 * athletes: { CODE: [{ pos, clock:{slope, intercept}, survey }] }
 * course: { length, startAltitude, finishAltitude }
 * speedAt(code, pos, passage) -> m/s or NaN (vision speed; optional)
 */
export function analyse(athletes, course, { cal = CAL, speedAt = null } = {}) {
  const L = course.length, drop = course.startAltitude - course.finishAltitude, off = cal.clockOffsetS;
  const codes = Object.keys(athletes);
  const positions = [...new Set(codes.flatMap((c) => athletes[c].map((k) => k.pos)))].sort((a, b) => a - b);
  const clipInfo = {};
  for (const c of codes) for (const k of athletes[c]) {
    const ps = panSeries(k.survey), utc = (t) => k.clock.intercept + k.clock.slope * t - off;
    clipInfo[`${c}:${k.pos}`] = { ...k, ps, utc, u0: utc(k.survey.series[0].t), u1: utc(k.survey.series[k.survey.series.length - 1].t),
      cands: peaks(ps).map((p) => ({ ...p, u: utc(p.t) })) };
  }
  // run start and finish from the highest and lowest cameras
  const first = positions[0], last = positions[positions.length - 1], start = {}, finish = {};
  for (const c of codes) {
    const a = clipInfo[`${c}:${first}`], b = clipInfo[`${c}:${last}`];
    start[c] = a ? startFromClip(a, cal) : NaN;
    finish[c] = b ? b.u1 + cal.finishAfterLastClipEnd : NaN;
  }
  const K = positions.length + 2, t = codes.map(() => new Array(K).fill(NaN)), v = codes.map(() => new Array(K).fill(NaN));
  // choose, per camera, the candidate peak whose run fraction agrees across athletes
  const select = () => positions.forEach((pos, pi) => {
    const tau = (c, u) => (Number.isFinite(start[c]) && Number.isFinite(finish[c]) ? (u - start[c]) / (finish[c] - start[c]) : NaN);
    const top = codes.map((c) => clipInfo[`${c}:${pos}`]).map((ci, i) => (ci ? tau(codes[i], ci.cands[0].u) : NaN));
    const mid = median(top);
    codes.forEach((c, i) => {
      const ci = clipInfo[`${c}:${pos}`];
      t[i][pi + 1] = NaN;
      if (!ci) return;
      const scored = ci.cands.map((p) => ({ p, d: Math.abs(tau(c, p.u) - mid) }));
      const best = scored.every((x) => !Number.isFinite(x.d)) ? { p: ci.cands[0], d: 0 } : scored.sort((x, y) => x.d - y.d)[0];
      if (best.d <= cal.tauTolerance) { t[i][pi + 1] = best.p.u; ci.passage = best.p; }
    });
  });
  select();
  // athletes without the highest or lowest camera: borrow the field's median offset from a shared passage
  for (const [store, edge] of [[start, 0], [finish, K - 1]]) {
    codes.forEach((c, i) => {
      if (Number.isFinite(store[c])) return;
      const ks = edge === 0 ? [...Array(K - 2).keys()].map((q) => q + 1) : [...Array(K - 2).keys()].map((q) => K - 2 - q);
      for (const k of ks) {
        if (!Number.isFinite(t[i][k])) continue;
        const offs = codes.map((o, j) => (Number.isFinite(store[o]) && Number.isFinite(t[j][k]) ? store[o] - t[j][k] : NaN));
        const m = median(offs);
        if (Number.isFinite(m)) { store[c] = t[i][k] + m; break; }
      }
    });
  }
  select();   // again, now that every athlete has a start and finish to check run fractions against
  codes.forEach((c, i) => {
    t[i][0] = start[c]; t[i][K - 1] = finish[c];
    let last = t[i][0];
    for (let k = 1; k < K - 1; k++) {
      if (!Number.isFinite(t[i][k])) continue;
      if (!(t[i][k] > last) || !(t[i][k] < t[i][K - 1])) { t[i][k] = NaN; continue; }   // passages must run forward in time
      last = t[i][k];
    }
  });
  // speeds at passages: vision where available, physics prior otherwise; robust across athletes
  const models = codes.map((c) => physicsModel(L, drop, finish[c] - start[c], cal.startSpeed, cal.slopeResistance));
  const meanSpeed = codes.map((c) => L / (finish[c] - start[c]));
  const vn = codes.map(() => new Array(K).fill(NaN));
  codes.forEach((c, i) => positions.forEach((pos, pi) => {
    const ci = clipInfo[`${c}:${pos}`];
    if (!ci || !ci.passage) return;
    const vision = speedAt ? speedAt(c, pos, ci.passage) : NaN;
    const prior = models[i].speed(t[i][pi + 1] - start[c]);
    const w = cal.visionWeight;
    const sp = Number.isFinite(vision) && vision > 0 ? Math.exp(w * Math.log(vision) + (1 - w) * Math.log(prior)) : prior;
    vn[i][pi + 1] = sp / meanSpeed[i];
  }));
  for (let k = 1; k < K - 1; k++) {
    const m = median(vn.map((r) => r[k]));
    codes.forEach((c, i) => { if (Number.isFinite(t[i][k])) v[i][k] = m * meanSpeed[i]; });
  }
  const { x } = placePoints(t, v, L);
  const result = { points: x, positions, start, finish, athletes: {} };
  codes.forEach((c, i) => {
    const curve = athleteCurve(t[i], x);
    const spans = Object.values(clipInfo).filter((ci) => ci.pos !== undefined && clipInfo[`${c}:${ci.pos}`] === ci)
      .map((ci) => [Math.max(ci.u0, start[c]), Math.min(ci.u1, finish[c])]).filter(([a, b]) => b > a).sort((p, q) => p[0] - q[0]);
    const merged = [];
    for (const s of spans) { if (merged.length && s[0] <= merged[merged.length - 1][1]) merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], s[1]); else merged.push([...s]); }
    const passTimes = t[i].filter(Number.isFinite);
    result.athletes[c] = { start: start[c], finish: finish[c], passages: t[i], spans: merged, distance: curve.value, speed: curve.slope,
      confidence: (u) => Math.max(0.2, 0.9 - 0.04 * Math.min(...passTimes.map((p) => Math.abs(u - p)))) };
  });
  return result;
}
