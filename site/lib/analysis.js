// From surveyed clips to per-athlete distance/speed curves (browser port of lab/pipeline.py).
// Inputs only what judges provide: timecoded clips (athlete + POS), course length, start and
// finish altitude. Calibration constants come from the Beaver Creek training athletes.
import { placePoints, athleteCurve, priorCurve } from './engine.js';
import { surveySpans } from './coverage.js';

export const CAL = {
  clockOffsetS: 37.0,          // video timecode minus GPS clock (TAI-UTC) on the organizer data
  startAfterPanOnset: 0.92,    // run start = first camera starts panning (push-off) + this
  panOnsetThreshold: 60,       // px/s above the still-camera baseline
  startBeforePos1Pass: 3.15,   // fallback when the first camera is not still before the start
  startAgreement: 0.6,         // max disagreement (s) between the two start estimates before falling back
  finishAfterLastClipEnd: -0.55, // finish = end of the lowest camera's clip + this
  startSpeed: 12.3,            // m/s at the timing start (GPS zero is a rolling start)
  slopeResistance: 0.78,       // resistance as a fraction of the average slope in the gravity/drag prior;
                               // shapes how fast speed builds (fitted on Beaver Creek training runs)
  tauTolerance: 0.03,
  visionWeight: 0,             // blend of detector speed and the physics prior at a passage (log space)
};

const G = 9.81;
const SPARSE_FRAME_GAP_S = 0.12;
const PAN_WINDOW_RADIUS_S = 0.26;
// passage cluster choice: most athletes, then tightest agreement in run fraction, then stronger pan
let TIE = 1, ORDER = (p1, p2) => (p1.spread - p2.spread) || (p2.strength - p1.strength);
export const _debug = { clusters: [] };   // for lab scripts
let TWO = null, ALLPTS = null, FRAC = 0, SHAPE = null;   // FRAC 0.75 tested 12-02: stable but did not generalise (lab only)
export function _setShape(o) { SHAPE = o || null; }
export function _setFrac(f) { FRAC = f === undefined ? 0.75 : Number(f) || 0; }
export function _setAllPoints(support, spread, gap) { ALLPTS = support ? { support, spread, gap } : null; }
export function _setTwo(support, spread, gap) { TWO = support ? { support, spread, gap } : null; }
export function _setRule(tie, order) { TIE = tie; ORDER = order === 'spread' ? (p1, p2) => (p1.spread - p2.spread) || (p2.strength - p1.strength) : (p1, p2) => p2.strength - p1.strength; }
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
  return { t: s.map((r) => r.t), pan: out, radius: w >> 1 };
}

function peaks(ps, n = 3, minGapS = 1) {
  const idx = ps.pan.map((_, i) => i).sort((a, b) => ps.pan[b] - ps.pan[a]), out = [];
  for (const i of idx) {
    if (out.every((j) => Math.abs(ps.t[i] - ps.t[j]) > minGapS)) out.push(i);
    if (out.length === n) break;
  }
  return out.map((i) => ({ t: REFINE ? refinePeak(ps, i) : ps.t[i], pan: ps.pan[i] }));
}

// Sub-sample peak time: a parabola through the peak sample and its neighbours.
let REFINE = false;
export function _setRefine(on) { REFINE = Boolean(on); }
function refinePeak(ps, i) {
  if (i <= 0 || i >= ps.pan.length - 1) return ps.t[i];
  const y0 = ps.pan[i - 1], y1 = ps.pan[i], y2 = ps.pan[i + 1], den = y0 - 2 * y1 + y2;
  if (!(den < 0)) return ps.t[i];
  const d = Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / den));
  return d >= 0 ? ps.t[i] + d * (ps.t[i + 1] - ps.t[i]) : ps.t[i] + d * (ps.t[i] - ps.t[i - 1]);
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
  const fromPassage = ci.cands[0].u - cal.startBeforePos1Pass;
  if (Number.isFinite(base) && base < cal.panOnsetThreshold) {
    for (let i = still; i < pan.length; i++) {
      if (pan[i] > base + cal.panOnsetThreshold) {
        const fromOnset = ci.utc(t[i]) + cal.startAfterPanOnset;
        // an operator who moves before the push-off gives an early onset; trust the passage then
        return Math.abs(fromOnset - fromPassage) <= cal.startAgreement ? fromOnset : fromPassage;
      }
    }
  }
  return fromPassage;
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
    const frameGaps = ps.t.flatMap((t, i) => {
      if (i === 0 || t - ps.t[i - 1] <= SPARSE_FRAME_GAP_S) return [];
      // Each gap can affect the smoothed pan anywhere its sample enters the window.
      return [[utc(ps.t[Math.max(0, i - ps.radius)]), utc(ps.t[Math.min(ps.t.length - 1, i + ps.radius)])]];
    });
    clipInfo[`${c}:${k.pos}`] = { ...k, ps, utc, u1: utc(k.survey.series[k.survey.series.length - 1].t),
      cands: peaks(ps).map((p) => ({ ...p, u: utc(p.t) })), frameGaps };
  }
  // run start and finish from the highest and lowest cameras
  const first = positions[0], last = positions[positions.length - 1], start = {}, finish = {};
  for (const c of codes) {
    const a = clipInfo[`${c}:${first}`], b = clipInfo[`${c}:${last}`];
    start[c] = a ? startFromClip(a, cal) : NaN;
    finish[c] = b ? b.u1 + cal.finishAfterLastClipEnd : NaN;
  }
  // athletes without the highest or lowest camera: borrow the field's median offset from a top pan peak
  for (const [store, order] of [[start, positions], [finish, [...positions].reverse()]]) {
    codes.forEach((c) => {
      if (Number.isFinite(store[c])) return;
      for (const pos of order) {
        const mine = clipInfo[`${c}:${pos}`];
        if (!mine) continue;
        const offs = codes.map((o) => { const ci = clipInfo[`${o}:${pos}`]; return Number.isFinite(store[o]) && ci ? store[o] - ci.cands[0].u : NaN; });
        const m = median(offs);
        if (Number.isFinite(m)) { store[c] = mine.cands[0].u + m; break; }
      }
    });
  }
  // shared course points: every cluster of pan peaks that agrees across athletes (a camera can give two)
  const tau = (c, u) => (u - start[c]) / (finish[c] - start[c]);
  const minSupport = Math.max(1, Math.min(2, codes.length), Math.ceil(codes.length / 2));
  const cols = [], pointPos = [], allClusters = [], ambiguous = [];
  let lastMid = -Infinity;
  for (const pos of positions) {
    const cand = [];
    codes.forEach((c, i) => { const ci = clipInfo[`${c}:${pos}`]; if (ci) ci.cands.forEach((p) => cand.push({ i, p, x: tau(c, p.u) })); });
    const pool = cand.filter((q) => Number.isFinite(q.x));
    const used = new Set(), clusters = [];
    while (clusters.length < 3) {
      let best = null;
      for (const q of pool) {
        if (used.has(q)) continue;
        const near = pool.filter((r) => !used.has(r) && Math.abs(r.x - q.x) <= cal.tauTolerance / 2);
        const support = new Set(near.map((r) => r.i)).size;
        if (!best || support > best.support) best = { support, near };
      }
      if (!best || best.support < minSupport) break;
      const mid = median(best.near.map((r) => r.x));
      const strength = median(best.near.map((r) => r.p.pan));
      const spread = median(best.near.map((r) => Math.abs(r.x - mid)));
      const col = new Array(codes.length).fill(NaN);
      codes.forEach((c, i) => {
        const mine = pool.filter((r) => r.i === i && !used.has(r) && Math.abs(r.x - mid) <= cal.tauTolerance)
          .sort((p1, p2) => Math.abs(p1.x - mid) - Math.abs(p2.x - mid));
        if (mine.length) { col[i] = mine[0].p.u; used.add(mine[0]); }
      });
      best.near.forEach((r) => used.add(r));
      clusters.push({ mid, col, support: best.support, strength, spread });
    }
    _debug.clusters.push({ pos, codes, clusters: clusters.map((cl) => ({ mid: +cl.mid.toFixed(4), support: cl.support, spread: +cl.spread.toFixed(4), strength: Math.round(cl.strength), col: cl.col })) });
    // one point per camera, after the previous camera's point: the cluster most athletes share,
    // then the tightest agreement (the true passage is one spot), then the stronger pan
    const ok = clusters.filter((cl) => cl.mid > lastMid);
    if (ok.length) {
      const top = Math.max(...ok.map((cl) => cl.support));
      const floor = FRAC ? Math.max(minSupport, Math.ceil(FRAC * codes.length)) : top - TIE;
      const pick = (ok.filter((cl) => cl.support >= floor).length ? ok.filter((cl) => cl.support >= floor) : ok.filter((cl) => cl.support === top)).sort(ORDER)[0];
      if (ok.some((cl) => cl !== pick && cl.support >= Math.max(minSupport, pick.support - 1)
          && Math.abs(cl.mid - pick.mid) > cal.tauTolerance)) ambiguous.push(pos);
      let picks = [pick];
      // a camera that sees the racers pass twice (a long view down the course) gives two points,
      // when the second passage is also shared by most racers and just as tight
      if (TWO) {
        const second = ok.filter((cl) => cl !== pick && cl.support >= Math.max(minSupport, Math.ceil(TWO.support * codes.length))
          && cl.spread <= TWO.spread * Math.max(pick.spread, 0.002) && Math.abs(cl.mid - pick.mid) > (TWO.gap || cal.tauTolerance)).sort(ORDER)[0];
        if (second) picks = [pick, second].sort((p1, p2) => p1.mid - p2.mid);
      }
      for (const pk of picks) { cols.push(pk.col); pointPos.push(pos); pk.picked = true; }
      lastMid = picks[picks.length - 1].mid;
    }
    for (const cl of clusters) allClusters.push({ ...cl, pos });
  }
  // every tight passage as a shared point: a cluster whose racers agree closely in run fraction is a
  // precise spot on the course, whichever camera saw it (several per camera are fine)
  if (ALLPTS) {
    const keep = allClusters.filter((cl) => cl.picked || (cl.support >= Math.max(minSupport, Math.ceil(ALLPTS.support * codes.length)) && cl.spread <= ALLPTS.spread))
      .sort((p1, p2) => p1.mid - p2.mid);
    const chosen = [];
    for (const cl of keep) {
      const prev = chosen[chosen.length - 1];
      if (prev && cl.mid - prev.mid < ALLPTS.gap) { if (cl.spread < prev.spread) chosen[chosen.length - 1] = cl; continue; }
      chosen.push(cl);
    }
    cols.length = 0; pointPos.length = 0;
    for (const cl of chosen) { cols.push(cl.col); pointPos.push(cl.pos); }
  }
  const K = cols.length + 2;
  const t = codes.map((c, i) => [start[c], ...cols.map((col) => col[i]), finish[c]]);
  const v = codes.map(() => new Array(K).fill(NaN));
  codes.forEach((c, i) => {
    let lastT = t[i][0];
    for (let k = 1; k < K - 1; k++) {
      if (!Number.isFinite(t[i][k])) continue;
      if (!(t[i][k] > lastT) || !(t[i][k] < t[i][K - 1])) { t[i][k] = NaN; continue; }   // passages must run forward in time
      lastT = t[i][k];
    }
  });
  // speeds at passages: physics prior (optionally blended with vision); robust across athletes
  const models = codes.map((c) => physicsModel(L, drop, finish[c] - start[c], cal.startSpeed, cal.slopeResistance));
  const meanSpeed = codes.map((c) => L / (finish[c] - start[c]));
  const vn = codes.map(() => new Array(K).fill(NaN));
  codes.forEach((c, i) => {
    for (let k = 1; k < K - 1; k++) {
      if (!Number.isFinite(t[i][k])) continue;
      const vision = speedAt ? speedAt(c, pointPos[k - 1], { u: t[i][k] }) : NaN;
      const prior = models[i].speed(t[i][k] - start[c]);
      const w = cal.visionWeight;
      const sp = Number.isFinite(vision) && vision > 0 ? Math.exp(w * Math.log(vision) + (1 - w) * Math.log(prior)) : prior;
      vn[i][k] = sp / meanSpeed[i];
    }
  });
  for (let k = 1; k < K - 1; k++) {
    const m = median(vn.map((r) => r[k]));
    codes.forEach((c, i) => { if (Number.isFinite(t[i][k])) v[i][k] = m * meanSpeed[i]; });
  }
  const { x } = placePoints(t, v, L);
  // camera distances the coach knows (metres from the start) replace the estimated placement
  const known = course.cameraDistances || {};
  for (let k = 1; k < K - 1; k++) { const d = Number(known[pointPos[k - 1]]); if (Number.isFinite(d) && d > 0 && d < L) x[k] = d; }
  for (let k = 1; k < K; k++) x[k] = Math.max(x[k], x[k - 1]);
  const cueCameras = [first, ...pointPos, last];
  const sparse = new Set();
  const result = { points: x, positions, pointPos, start, finish, ambiguous, athletes: {} };
  codes.forEach((c, i) => {
    const curve = SHAPE ? priorCurve(t[i], x, (u) => models[i].speed(u - start[c]), SHAPE) : athleteCurve(t[i], x);
    const spans = Object.values(clipInfo).filter((ci) => ci.pos !== undefined && clipInfo[`${c}:${ci.pos}`] === ci)
      .flatMap((ci) => surveySpans(ci.survey).map(([a, b]) => [Math.max(ci.utc(a), start[c]), Math.min(ci.utc(b), finish[c])]))
      .filter(([a, b]) => b > a).sort((p, q) => p[0] - q[0]);
    const merged = [];
    for (const s of spans) { if (merged.length && s[0] <= merged[merged.length - 1][1]) merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], s[1]); else merged.push([...s]); }
    const passTimes = t[i].filter(Number.isFinite);
    const uncertain = pointPos.flatMap((pos, k) => ambiguous.includes(pos) && Number.isFinite(t[i][k + 1]) ? [t[i][k + 1]] : []);
    t[i].forEach((u, k) => {
      const pos = cueCameras[k];
      // Include the video cue as well as the estimated endpoint it supports.
      const from = u - PAN_WINDOW_RADIUS_S - (k === 0 ? cal.startAfterPanOnset : 0);
      const to = u + PAN_WINDOW_RADIUS_S - (k === K - 1 ? cal.finishAfterLastClipEnd : 0);
      const gaps = clipInfo[`${c}:${pos}`]?.frameGaps;
      if (gaps?.some(([a, b]) => a < to && b > from)) {
        sparse.add(pos);
        uncertain.push(u);
      }
    });
    result.athletes[c] = { start: start[c], finish: finish[c], passages: t[i], spans: merged, distance: curve.value, speed: curve.slope,
      confidence: (u) => Math.min(uncertain.some((p) => Math.abs(u - p) <= 4) ? 0.45 : 1,
        Math.max(0.2, 0.9 - 0.04 * Math.min(...passTimes.map((p) => Math.abs(u - p))))) };
  });
  result.sparse = [...sparse].sort((a, b) => a - b);
  return result;
}
