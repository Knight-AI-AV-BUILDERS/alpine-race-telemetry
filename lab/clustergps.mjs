// For each camera's passage clusters: write member passage times (UTC) so GPS can say whether it is one spot.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { analyse, CAL, _debug } from '../site/lib/analysis.js';
const [dir, out] = process.argv.slice(2);
const athletes = {};
for (const f of readdirSync(dir)) {
  const m = /^([A-Z]+)_.*_POS(\d+)\.json$/.exec(f); if (!m) continue;
  const j = JSON.parse(readFileSync(`${dir}/${f}`, 'utf8'));
  (athletes[m[1]] ||= []).push({ pos: Number(m[2]), clock: { intercept: j.intercept, slope: j.slope }, survey: { width: 480, series: j.series.map((r) => ({ t: r[0], M: Number.isFinite(r[1]) ? r.slice(1, 7) : null, inliers: r[7] })) } });
}
_debug.clusters.length = 0;
analyse(athletes, { length: 2349, startAltitude: 613, finishAltitude: 0 }, { cal: CAL });
writeFileSync(out, JSON.stringify({ offset: CAL.clockOffsetS, clusters: _debug.clusters }));
