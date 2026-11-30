// Results CSV in the organizers' format: one row per 0.1 s over covered spans.
// Required: athlete, time_utc, run_elapsed_s, distance_m, speed_kmh. Added: confidence, source, time_video_tc.
import { fmtUtc } from './ltc.js';

export const COLUMNS = ['athlete', 'time_utc', 'run_elapsed_s', 'distance_m', 'speed_kmh', 'confidence', 'source', 'time_video_tc'];

export function resultsCsv(code, a, { step = 0.1, clockOffsetS = 0 } = {}) {
  const lines = [COLUMNS.join(',')];
  const near = (u) => a.passages.some((p) => Number.isFinite(p) && Math.abs(u - p) < 0.5);
  for (const [s0, s1] of a.spans) {
    for (let u = Math.ceil(s0 / step) * step; u <= s1 + 1e-9; u += step) {
      const d = a.distance(u), v = a.speed(u);
      if (!Number.isFinite(d) || !Number.isFinite(v)) continue;
      lines.push([code, fmtUtc(u), (u - a.start).toFixed(2), d.toFixed(1), (v * 3.6).toFixed(1),
        a.confidence(u).toFixed(2), near(u) ? 'measured' : 'estimated', fmtUtc(u + clockOffsetS)].join(','));
    }
  }
  return lines.join('\n') + '\n';
}
