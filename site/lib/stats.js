// Stats for one racer's whole run, and for one camera clip of that run.
// Pure functions: an athlete from analyse() (start, finish, passages, spans, distance(u), speed(u) in m/s),
// the course, and for a clip its survey, clock and track. Each stat is { label, value, sub }.
import { surveySpans } from './coverage.js';

const G = 9.81;
const kmh = (ms) => ms * 3.6;
const fmtM = (m) => `${Math.round(m).toLocaleString('en-US')} m`;
const fmtS = (s, d = 2) => `${s.toFixed(d)} s`;
const fmtV = (ms) => `${Math.round(kmh(ms))} km/h`;
const sign = (x, d = 0) => `${x >= 0 ? '+' : '-'}${Math.abs(x).toFixed(d)}`;
const dash = '-';

// the run sampled every dt seconds: time from start, distance, speed, and acceleration (central difference)
export function sampleRun(a, dt = 0.05) {
  const out = [];
  for (let u = a.start; u <= a.finish + 1e-9; u += dt) {
    const v = a.speed(u), d = a.distance(u);
    if (Number.isFinite(v) && Number.isFinite(d)) out.push({ u, t: u - a.start, d, v });
  }
  const h = Math.max(1, Math.round(0.25 / dt));   // 0.5 s window: steadier than the curve's raw slope
  for (let i = 0; i < out.length; i++) {
    const p = out[Math.max(0, i - h)], q = out[Math.min(out.length - 1, i + h)];
    out[i].acc = q.u > p.u ? (q.v - p.v) / (q.u - p.u) : 0;
  }
  return out;
}

// Average speed between consecutive course points (start, cameras, finish).
export function sections(a, points, pointPos) {
  const t = a.passages, out = [];
  const name = (k) => (k === 0 ? 'Start' : k === points.length - 1 ? 'finish' : `camera ${pointPos[k - 1]}`);
  for (let k = 0; k + 1 < points.length; k++) {
    if (!Number.isFinite(t[k]) || !Number.isFinite(t[k + 1]) || !(t[k + 1] > t[k])) continue;
    const from = name(k), to = name(k + 1);
    out.push({ from: points[k], to: points[k + 1], v: (points[k + 1] - points[k]) / (t[k + 1] - t[k]),
      name: `${from.charAt(0).toUpperCase()}${from.slice(1)} to ${to}` });
  }
  return out;
}

// Time and speed at each camera, then the finish.
export function splits(a, points, pointPos) {
  const rows = [];
  for (let k = 1; k < points.length; k++) {
    const u = a.passages[k];
    if (!Number.isFinite(u)) continue;
    const last = k === points.length - 1;
    rows.push({ name: last ? 'Finish' : `Camera ${pointPos[k - 1]}`, d: points[k], t: u - a.start, v: a.speed(last ? a.finish : u) });
  }
  return rows;
}

// rows: compare() output for this racer against the other one, gap positive when this racer is ahead
export function runStats(a, { length: L, drop, points, pointPos, rows = null, other = '' }) {
  const s = sampleRun(a), T = a.finish - a.start;
  if (!s.length || !(T > 0)) return [];
  const at = (p) => `at ${fmtM(p.d)}, ${p.t.toFixed(1)} s in`;
  const top = s.reduce((m, p) => (p.v > m.v ? p : m));
  const late = s.filter((p) => p.d >= 0.1 * L);
  const low = (late.length ? late : s).reduce((m, p) => (p.v < m.v ? p : m));
  const push = s.reduce((m, p) => (p.acc > m.acc ? p : m));
  const brake = s.reduce((m, p) => (p.acc < m.acc ? p : m));
  let fast = 0;   // time above 100 km/h, summed over sample intervals
  for (let i = 1; i < s.length; i++) if (kmh((s[i].v + s[i - 1].v) / 2) > 100) fast += s[i].u - s[i - 1].u;
  const seen = a.spans.reduce((x, [p, q]) => x + Math.max(0, Math.min(q, a.finish) - Math.max(p, a.start)), 0);
  const secs = sections(a, points, pointPos);
  const best = secs.length ? secs.reduce((m, x) => (x.v > m.v ? x : m)) : null;
  const worst = secs.length ? secs.reduce((m, x) => (x.v < m.v ? x : m)) : null;
  const out = [
    { label: 'Run time', value: fmtS(T), sub: 'start gate to finish line' },
    { label: 'Average speed', value: fmtV(L / T), sub: `over ${fmtM(L)}` },
    { label: 'Estimated peak speed', value: fmtV(top.v), sub: at(top) },
    { label: 'Lowest speed after the start', value: fmtV(low.v), sub: at(low) },
    { label: 'Speed at the finish', value: fmtV(a.speed(a.finish)), sub: 'crossing the line' },
    { label: 'Strongest acceleration', value: `${(push.acc / G).toFixed(2)} g`, sub: at(push) },
    { label: 'Hardest braking', value: brake.acc < 0 ? `${(-brake.acc / G).toFixed(2)} g` : dash, sub: brake.acc < 0 ? at(brake) : 'never slowed down' },
    { label: 'Vertical speed', value: `${(drop / T).toFixed(1)} m/s`, sub: `${fmtM(drop)} of drop` },
    { label: 'Fastest section', value: best ? fmtV(best.v) : dash, sub: best ? best.name : 'needs two cameras' },
    { label: 'Slowest section', value: worst ? fmtV(worst.v) : dash, sub: worst ? worst.name : 'needs two cameras' },
    { label: 'Time above 100 km/h', value: fmtS(fast, 1), sub: `${Math.round((100 * fast) / T)}% of the run` },
    { label: 'Seen on video', value: `${Math.round((100 * seen) / T)}%`, sub: 'of the run; the rest is modelled' },
  ];
  if (rows && rows.length && other) {
    const fin = rows[rows.length - 1];
    const lead = rows.reduce((m, r) => (r.gap > m.gap ? r : m));
    out.push({ label: `Gap to ${other} at the last shared point`, value: `${sign(fin.gap, 2)} s`, sub: `${fin.gap >= 0 ? 'ahead' : 'behind'} at ${fmtM(fin.d)}` });
    out.push({ label: `Biggest lead over ${other}`, value: lead.gap > 0 ? fmtS(lead.gap) : dash, sub: lead.gap > 0 ? `at ${fmtM(lead.d)}` : 'never ahead' });
  }
  return out;
}

const fmtClock = (sec) => {
  const s = ((sec % 86400) + 86400) % 86400, h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s - 3600 * h - 60 * m;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${r.toFixed(2).padStart(5, '0')}`;
};

// clip: { pos, survey: { series: [{ t, inliers }] }, track?: { frames, window, ai } }
// utcOf(media seconds) -> race clock seconds; point: this camera's place on the course (metres) and passage index
export function clipStats(a, clip, { utcOf, utcKnown = true, points, pointPos, tracking = false }) {
  const series = clip.survey.series, n = series.length;
  const m0 = series[0].t, m1 = series[n - 1].t;
  const k = pointPos.indexOf(clip.pos);
  const place = k >= 0 ? points[k + 1] : NaN, pass = k >= 0 ? a.passages[k + 1] : NaN;
  const spans = surveySpans(clip.survey).map(([from, to]) => [Math.max(a.start, utcOf(from)), Math.min(a.finish, utcOf(to))])
    .filter(([from, to]) => to > from);
  const v0 = spans[0]?.[0], v1 = spans.at(-1)?.[1];
  const duration = spans.reduce((sum, [from, to]) => sum + (to - from), 0);
  const covered = spans.length ? spans.reduce((sum, [from, to]) => sum + (a.distance(to) - a.distance(from)), 0) : NaN;
  const steady = [...series.map((r) => r.inliers)].sort((x, y) => x - y)[n >> 1];
  const out = [
    { label: 'Camera', value: `${clip.pos}`, sub: Number.isFinite(place) ? `at ${fmtM(place)} on the course` : 'place not measured' },
    { label: 'Passes the camera', value: Number.isFinite(pass) ? fmtS(pass - a.start) : dash, sub: 'after the start' },
    { label: 'Speed at the camera', value: Number.isFinite(pass) ? fmtV(a.speed(pass)) : dash, sub: 'closest to the lens' },
    { label: 'Video time in run', value: duration > 0 ? fmtS(duration, 1) : dash, sub: 'clip overlap with the estimated run' },
    { label: 'Course covered by video', value: Number.isFinite(covered) ? fmtM(covered) : dash, sub: spans.length > 1
      ? `${spans.length} separate video sections` : Number.isFinite(covered) ? `${fmtM(a.distance(v0))} to ${fmtM(a.distance(v1))}` : '' },
    { label: 'Average speed over video', value: covered > 0 ? fmtV(covered / duration) : dash, sub: 'estimated distance over clip duration' },
    { label: 'Speed change over video', value: duration > 0 ? `${sign(kmh(a.speed(v1) - a.speed(v0)))} km/h` : dash, sub: duration > 0 ? (a.speed(v1) >= a.speed(v0) ? 'gaining speed' : 'losing speed') : '' },
  ];
  const tr = clip.track;
  // frame rate from the tracker, which reads every frame (the camera survey samples fewer)
  const tf = tr && tr.frames && tr.frames.length > 1 ? tr.frames : null;
  const fr = tf ? (tf.length - 1) / (tf[tf.length - 1].t - tf[0].t) : NaN;
  if (tr && tr.frames && tr.frames.length) {
    const held = tr.frames.filter((f) => f.box && f.src !== 'coast');
    const score = held.length ? held.reduce((sum, f) => sum + f.c, 0) / held.length : NaN;
    out.push({ label: 'Frames with a path estimate', value: `${Math.round((100 * held.length) / tr.frames.length)}%`, sub: `${held.length.toLocaleString('en-US')} of ${tr.frames.length.toLocaleString('en-US')} analysed frames` });
    out.push({ label: 'Tracker match score', value: Number.isFinite(score) ? `${Math.round(100 * score)} / 100` : dash, sub: 'average tracker score on estimated frames' });
    const ai = tr.ai || {};
    out.push(ai.used
      ? { label: 'AI keyframes', value: `${ai.found} of ${ai.asked}`, sub: 'frames with a usable AI box' }
      : { label: 'AI keyframes', value: dash, sub: ai.reason || 'AI tracking is off' });
    if (ai.used && Number.isFinite(ai.costUsd)) out.push({ label: 'AI cost for this clip', value: `$${ai.costUsd.toFixed(3)}`, sub: 'recorded inference cost' });
  } else {
    out.push({ label: 'Frames with a path estimate', value: dash, sub: tracking ? 'estimating path' : 'path unavailable' });
  }
  out.push({ label: 'Footage', value: steady < 25 ? 'Shaky' : 'Steady', sub: `${steady} scenery points held per frame` });
  out.push({ label: 'Frame rate', value: Number.isFinite(fr) ? `${Math.round(fr)} fps` : dash, sub: `${(m1 - m0).toFixed(1)} s of video` });
  out.push({ label: utcKnown ? 'Clip starts at (UTC)' : 'Clip audio timecode', value: fmtClock(utcOf(m0)), sub: utcKnown ? 'from the clip clock' : 'UTC basis unknown' });
  return out;
}
