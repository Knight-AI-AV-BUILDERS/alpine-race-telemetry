// Head-to-head comparison of two athletes at the same course points, and a coaching summary.

// Time at which an athlete reached distance d (inverse of the monotone distance curve).
export function timeAtDistance(a, d) {
  let lo = a.start, hi = a.finish;
  if (!(a.distance(hi) >= d)) return NaN;
  for (let i = 0; i < 50; i++) {
    const mid = (lo + hi) / 2, x = a.distance(mid);
    if (!Number.isFinite(x) || x < d) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

const covered = (a, u) => a.spans.some(([p, q]) => u >= p && u <= q);

// Sampled comparison along the course: running gap (B minus A, s; positive = A ahead) and speeds.
export function compare(a, b, L, step = 10) {
  const rows = [];
  for (let d = step; d < L; d += step) {
    const ua = timeAtDistance(a, d), ub = timeAtDistance(b, d);
    if (!Number.isFinite(ua) || !Number.isFinite(ub)) continue;
    rows.push({ d, gap: (ub - b.start) - (ua - a.start), va: a.speed(ua) * 3.6, vb: b.speed(ub) * 3.6,
      seen: covered(a, ua) && covered(b, ub), conf: Math.min(a.confidence(ua), b.confidence(ub)) });
  }
  return rows;
}

const fmtS = (s) => `${Math.abs(s).toFixed(2)} s`;
const fmtM = (m) => `${Math.round(m).toLocaleString('en-US')} m`;

export function coachingSummary(nameA, nameB, rows, sectionEdges) {
  const shared = rows.filter((r) => r.seen);
  if (shared.length < 2) return ['Add footage of both racers at the same part of the course to compare them.'];
  const at = (d) => rows.reduce((best, r) => (Math.abs(r.d - d) < Math.abs(best.d - d) ? r : best), rows[0]);
  const sections = [];
  for (let i = 0; i + 1 < sectionEdges.length; i++) {
    const r0 = at(sectionEdges[i]), r1 = at(sectionEdges[i + 1]);
    if (r1.d - r0.d < 50) continue;
    const inside = rows.filter((r) => r.d >= r0.d && r.d <= r1.d);
    const dv = inside.reduce((s, r) => s + (r.va - r.vb), 0) / inside.length;
    const exit = inside.slice(-Math.max(1, Math.floor(inside.length / 5)));
    const dvExit = exit.reduce((s, r) => s + (r.va - r.vb), 0) / exit.length;
    const conf = Math.min(...inside.map((r) => r.conf));
    sections.push({ from: r0.d, to: r1.d, change: r1.gap - r0.gap, dv, dvExit, conf, seen: inside.every((r) => r.seen) });
  }
  const lines = [];
  const final = shared.at(-1);
  const leader = final.gap >= 0 ? nameA : nameB;
  lines.push(Math.abs(final.gap) < 0.03 ? `The estimated gap is under 0.03 s at ${fmtM(final.d)}.`
    : `${leader} is estimated to lead by ${fmtS(final.gap)} at the last shared point (${fmtM(final.d)}).`);
  const ranked = sections.filter((s) => s.seen && s.conf >= 0.45).sort((p, q) => Math.abs(q.change) - Math.abs(p.change)).slice(0, 3);
  for (const s of ranked) {
    if (Math.abs(s.change) < 0.03) continue;
    const who = s.change > 0 ? nameA : nameB, other = s.change > 0 ? nameB : nameA;
    const faster = s.change > 0 ? s.dv : -s.dv, exitFaster = s.change > 0 ? s.dvExit : -s.dvExit;
    let why = faster > 0.5 ? `carrying about ${faster.toFixed(0)} km/h more speed on average` : 'with similar average speed';
    if (exitFaster > 1.5) why += ` and leaving the section ${exitFaster.toFixed(0)} km/h faster`;
    lines.push(`${who} gained ${fmtS(s.change)} on ${other} between ${fmtM(s.from)} and ${fmtM(s.to)}, ${why}.`);
  }
  const level = sections.filter((s) => s.seen && s.conf >= 0.45 && Math.abs(s.change) < 0.03);
  if (level.length) lines.push(`The gap changed by under 0.03 s between ${level.map((s) => `${fmtM(s.from)} and ${fmtM(s.to)}`).join(', ')}.`);
  const weak = sections.filter((s) => s.conf < 0.45 || !s.seen);
  if (weak.length) lines.push(`Limited evidence between ${weak.map((s) => `${fmtM(s.from)} and ${fmtM(s.to)}`).join(', ')}. Review the footage before drawing conclusions about line or technique.`);
  return lines;
}
