// Runs the browser analysis on browser survey JSONs (from run-media.mjs) and writes results CSVs.
// Usage: node run-analysis.mjs <survey dir> <out dir> <course length> <start alt> <finish alt>
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { analyse, CAL, _setRule, _setRefine, _setTwo, _setAllPoints, _setFrac, _setShape } from '../../site/lib/analysis.js';
if (process.env.ALPINE_REFINE) _setRefine(true);
if (process.env.ALPINE_FRAC) _setFrac(process.env.ALPINE_FRAC);
if (process.env.ALPINE_SHAPE) { const [sm, an] = process.env.ALPINE_SHAPE.split(",").map(Number); _setShape({ smooth: sm, anchor: an }); }
if (process.env.ALPINE_ALLPTS) { const [a, b, g] = process.env.ALPINE_ALLPTS.split(",").map(Number); _setAllPoints(a, b, g); }
if (process.env.ALPINE_TWO) { const [a, b, g] = process.env.ALPINE_TWO.split(",").map(Number); _setTwo(a, b, g); }
if (process.env.ALPINE_RULE) { const [tie, order] = process.env.ALPINE_RULE.split(','); _setRule(Number(tie), order); }
import { resultsCsv } from '../../site/lib/results.js';
import { loadVision } from './vision-loader.mjs';
import { loadTrackVision } from './vision-track.mjs';

const [dir, out, L, sa, fa] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const athletes = {};
for (const f of readdirSync(dir).filter((n) => n.endsWith('.json'))) {
  const r = JSON.parse(readFileSync(path.join(dir, f), 'utf8'));
  if (!r.parsed) continue;
  const sub = Number(process.env.ALPINE_SUB || 1);
  const series = r.series.filter((_, i) => i % sub === 0).map(([t, ...rest]) => ({ t, M: Number.isFinite(rest[0]) ? rest.slice(0, 6) : null, inliers: rest[6] }));
  (athletes[r.parsed.athlete] ||= []).push({ pos: r.parsed.pos, clock: { slope: r.slope, intercept: r.intercept },
    survey: { width: 480, series } });
}
const cal = { ...CAL, ...(process.env.ALPINE_CAL ? JSON.parse(process.env.ALPINE_CAL) : {}) };
const speedAt = process.env.ALPINE_VTRACK
  ? loadTrackVision(process.env.ALPINE_VTRACK, dir, { offset: cal.clockOffsetS })
  : process.env.ALPINE_VISION ? loadVision(process.env.ALPINE_VISION, Number(process.env.ALPINE_BODY || 1.284)) : null;
const res = analyse(athletes, { length: Number(L), startAltitude: Number(sa), finishAltitude: Number(fa), cameraDistances: process.env.ALPINE_CAMS ? JSON.parse(process.env.ALPINE_CAMS) : undefined }, { cal, speedAt });
console.log('points', res.points.map((x) => Math.round(x)).join(' '));
writeFileSync(path.join(out, 'passages.json'), JSON.stringify({ points: res.points, positions: res.positions, pointPos: res.pointPos, athletes: Object.fromEntries(Object.entries(res.athletes).map(([c, a]) => [c, a.passages])) }));
for (const [code, a] of Object.entries(res.athletes)) {
  writeFileSync(path.join(out, `${code}.csv`), resultsCsv(code, a, { clockOffsetS: CAL.clockOffsetS }));
  console.log(code, 'passages found', a.passages.filter(Number.isFinite).length - 2, 'spans', a.spans.map(([p, q]) => (q - p).toFixed(1)).join('+'));
}
