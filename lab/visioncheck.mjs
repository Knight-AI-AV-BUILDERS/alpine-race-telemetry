// Video speed at each passage for the tuning racers (final holdout excluded), for a GPS sanity check.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { analyse, CAL, _setFrac } from '../site/lib/analysis.js';
import { loadTrackVision } from '../tests/browser/vision-track.mjs';
const [dir, trackDir, out] = process.argv.slice(2);
const TUNE = new Set(['ADRSEJ', 'ERIARV', 'RYACOC', 'KYLNEG', 'RIVRAD', 'SAMMOR']);
_setFrac(0.75);
const athletes = {};
for (const f of readdirSync(dir)) {
  const m = /^([A-Z]+)_.*_POS(\d+)\.json$/.exec(f); if (!m) continue;
  const j = JSON.parse(readFileSync(`${dir}/${f}`, 'utf8'));
  (athletes[m[1]] ||= []).push({ pos: Number(m[2]), clock: { intercept: j.intercept, slope: j.slope }, survey: { width: 480, series: j.series.map((r) => ({ t: r[0], M: Number.isFinite(r[1]) ? r.slice(1, 7) : null, inliers: r[7] })) } });
}
const r = analyse(athletes, { length: 2349, startAltitude: 613, finishAltitude: 0 }, { cal: CAL });
const sp = loadTrackVision(trackDir, dir, { offset: CAL.clockOffsetS });
const rows = [];
for (const [c, a] of Object.entries(r.athletes)) {
  if (!TUNE.has(c)) continue;
  r.pointPos.forEach((pos, k) => { const u = a.passages[k + 1]; if (Number.isFinite(u)) rows.push({ c, pos, k: k + 1, u, v: sp(c, pos, { u }), model: a.speed(u) }); });
}
writeFileSync(out, JSON.stringify(rows));
console.log(rows.length, 'passages,', rows.filter((x) => Number.isFinite(x.v)).length, 'with video speed');
