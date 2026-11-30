// Detect the timecode clock offset from real surveys + GPS files, starting from a given guess.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { analyse, CAL } from '../../site/lib/analysis.js';
import { parseGpsCsv, detectClockOffset, scoreAgainstGps } from '../../site/lib/gps.js';
const [dir, gpsDir, guess] = process.argv.slice(2);
const athletes = {};
for (const f of readdirSync(dir).filter((n) => n.endsWith('.json'))) {
  const r = JSON.parse(readFileSync(path.join(dir, f), 'utf8'));
  const series = r.series.map(([t, ...rest]) => ({ t, M: Number.isFinite(rest[0]) ? rest.slice(0, 6) : null }));
  (athletes[r.parsed.athlete] ||= []).push({ pos: r.parsed.pos, clock: { slope: r.slope, intercept: r.intercept }, survey: { width: 480, series } });
}
const gps = {};
for (const f of readdirSync(gpsDir).filter((n) => n.endsWith('-Runs.csv'))) { const g = parseGpsCsv(readFileSync(path.join(gpsDir, f), 'utf8')); if (athletes[g.code]) gps[g.code] = g; }
const course = { length: 2349, startAltitude: 3459, finishAltitude: 2846 };
const first = analyse(athletes, course, { cal: { ...CAL, clockOffsetS: Number(guess) } });
const det = detectClockOffset(first, gps, Number(guess));
console.log('guess', guess, '-> detected', det.offset.toFixed(3), 's from', det.samples, 'start/finish samples');
const second = analyse(athletes, course, { cal: { ...CAL, clockOffsetS: det.offset } });
for (const [c, g] of Object.entries(gps)) { const s = scoreAgainstGps(second.athletes[c], g); console.log(c, `speed ${s.speedMae.toFixed(2)} km/h, distance ${s.distanceMae.toFixed(1)} m, start ${s.startError.toFixed(2)} s`); }
