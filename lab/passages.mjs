// Passage times per athlete and point, from a survey directory (for checking point placement against GPS).
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { analyse, CAL, _debug } from '../site/lib/analysis.js';
const [dir, out] = process.argv.slice(2);
const athletes = {};
for (const f of readdirSync(dir)) {
  const m = /^([A-Z]+)_.*_POS(\d+)\.json$/.exec(f); if (!m) continue;
  const j = JSON.parse(readFileSync(`${dir}/${f}`, 'utf8'));
  (athletes[m[1]] ||= []).push({ pos: Number(m[2]), clock: { intercept: j.intercept, slope: j.slope }, survey: { width: 480, series: j.series.map((r) => ({ t: r[0], M: Number.isFinite(r[1]) ? r.slice(1, 7) : null, inliers: r[7] })) } });
}
const r = analyse(athletes, { length: 2349, startAltitude: 613, finishAltitude: 0 }, { cal: CAL });
writeFileSync(out, JSON.stringify({ points: r.points, pointPos: r.pointPos, offset: CAL.clockOffsetS, athletes: Object.fromEntries(Object.entries(r.athletes).map(([c, a]) => [c, { start: a.start, passages: a.passages }])) }));
console.log(r.points.map(Math.round).join(' '), '|', r.pointPos.join(' '));
if (process.env.CLUSTERS) for (const c of _debug.clusters) console.log('POS' + c.pos, JSON.stringify(c.clusters));
