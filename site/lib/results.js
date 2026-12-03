// Results CSV in the organizers' format: one row per 0.1 s over covered spans.
// UTC is blank when the basis of the audio clock is unknown.
import { fmtUtc } from './ltc.js';

export const COLUMNS = ['athlete', 'time_utc', 'run_elapsed_s', 'distance_m', 'speed_kmh', 'confidence', 'source', 'time_video_tc'];

export function resultsCsv(code, a, { step = 0.1, clockOffsetS = 0, utcKnown = true } = {}) {
  const lines = [COLUMNS.join(',')];
  const near = (u) => a.passages.slice(1, -1).some((p) => Number.isFinite(p) && Math.abs(u - p) < 0.5);
  const athlete = /^[=+\-@\t\r\n]/.test(code) ? `'${code}` : code;
  const csvName = /[",\r\n]/.test(athlete) ? `"${athlete.replaceAll('"', '""')}"` : athlete;
  for (const [s0, s1] of a.spans) {
    for (let i = Math.ceil((s0 - 1e-9) / step); i * step <= s1 + 1e-9; i++) {
      const u = i * step;
      const d = a.distance(u), v = a.speed(u);
      if (!Number.isFinite(d) || !Number.isFinite(v)) continue;
      lines.push([csvName, utcKnown ? fmtUtc(u) : '', (u - a.start).toFixed(2), d.toFixed(1), (v * 3.6).toFixed(1),
        a.confidence(u).toFixed(2), near(u) ? 'passage estimate' : 'interpolated estimate', fmtUtc(u + clockOffsetS)].join(','));
    }
  }
  return lines.join('\n') + '\n';
}
