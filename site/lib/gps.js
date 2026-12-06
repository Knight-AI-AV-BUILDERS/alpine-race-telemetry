// Optional GPS files: detect the timecode clock offset and score the video-only results.
// The tool never needs GPS; when a team adds its own athletes' GPS, it checks the clock and accuracy.

export function athleteCode(name) {
  // first three letters of the first name + first three of the last word (organizers' convention)
  const words = name.trim().split(/\s+/);
  if (words.length < 2) return null;
  return (words[0].slice(0, 3) + words[words.length - 1].slice(0, 3)).toUpperCase();
}

const sod = (stamp) => {
  // 20251203T182321950 -> seconds of day
  const m = /^\d{8}T([01]\d|2[0-3])([0-5]\d)([0-5]\d)(\d{3})$/.exec(stamp);
  return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4] / 1000 : NaN;
};

export function parseGpsCsv(text) {
  const [header, ...lines] = text.trimStart().split(/\r?\n/);
  if (!header) throw new Error('This GPS CSV is empty. Choose the original organizer GPS export.');
  const head = header.split(',').map((field) => field.trim());
  const col = (name) => head.indexOf(name);
  const it = col('time[ISO-UTC]'), ia = col('athlete'), ie = col('run-elapsed_time[s]'), id = col('distance[m]'), iv = col('speed[km/h]');
  if ([it, ia, ie, id, iv].includes(-1)) {
    throw new Error('Use the organizer GPS CSV with UTC time, athlete, elapsed time, distance and speed columns.');
  }
  const utc = [], elapsed = [], distance = [], speed = [];
  let athlete = '';
  for (const [i, line] of lines.entries()) {
    if (!line.trim()) continue;
    const row = line.split(',').map((field) => field.trim());
    const fields = [row[it], row[ia], row[ie], row[id], row[iv]];
    const time = sod(row[it]), values = [Number(row[ie]), Number(row[id]), Number(row[iv])];
    if (!fields.every(Boolean) || ![time, ...values].every(Number.isFinite)) {
      throw new Error(`GPS row ${i + 2} has missing or invalid values. Choose the original organizer GPS export.`);
    }
    if (!athlete) athlete = row[ia];
    if (row[ia] !== athlete || (utc.length && time <= utc.at(-1))) {
      throw new Error(`GPS row ${i + 2} changes racer or time order. Use one organizer GPS export per racer and run.`);
    }
    utc.push(time); elapsed.push(values[0]); distance.push(values[1]); speed.push(values[2]);
  }
  if (utc.length < 2) throw new Error('This GPS CSV needs at least two complete samples. Choose the original organizer GPS export.');
  const code = athleteCode(athlete);
  if (!code) throw new Error('Use the racer name from the original organizer GPS export.');
  return { athlete, code, utc, elapsed, distance, speed, start: utc[0] - elapsed[0], finish: utc.at(-1) };
}

const interp = (x, xs, ys) => {
  if (!(x >= xs[0] && x <= xs[xs.length - 1])) return NaN;
  let lo = 0, hi = xs.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (xs[m] <= x) lo = m; else hi = m; }
  return ys[lo] + ((ys[hi] - ys[lo]) * (x - xs[lo])) / (xs[hi] - xs[lo]);
};
const median = (a) => { const s = a.filter(Number.isFinite).sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : NaN; };

// Offset = video timecode clock minus GPS clock, from each athlete's start-house and finish evidence.
// `result` must come from an analysis run with clockOffsetS = usedOffset.
const GPS_ENDPOINT_TOLERANCE_S = 2;

export function detectClockOffset(result, gpsByCode, usedOffset) {
  const est = [], matched = [], unmatched = [];
  for (const [code, g] of Object.entries(gpsByCode)) {
    const a = result.athletes[code];
    // Athlete code alone does not identify the run. Verify both video endpoints on the
    // selected clock before GPS contributes to the shared offset or accuracy display.
    const startError = a ? a.start - g.start : NaN, finishError = a ? a.finish - g.finish : NaN;
    if (!(Math.abs(startError) <= GPS_ENDPOINT_TOLERANCE_S && Math.abs(finishError) <= GPS_ENDPOINT_TOLERANCE_S)) {
      unmatched.push(code);
      continue;
    }
    matched.push(code);
    est.push(startError + usedOffset, finishError + usedOffset);
  }
  return { offset: median(est), samples: est.length, matched, unmatched };
}

// Accuracy of one athlete's video-only curves against GPS, over the covered spans.
export function scoreAgainstGps(a, g, step = 0.1) {
  let n = 0, sv = 0, sd = 0;
  for (const [s0, s1] of a.spans) for (let u = s0; u <= s1; u += step) {
    const gv = interp(u, g.utc, g.speed), gd = interp(u, g.utc, g.distance), v = a.speed(u) * 3.6, d = a.distance(u);
    if (![gv, gd, v, d].every(Number.isFinite)) continue;
    n++; sv += Math.abs(v - gv); sd += Math.abs(d - gd);
  }
  return { rows: n, speedMae: sv / n, distanceMae: sd / n, startError: a.start - g.start, finishError: a.finish - g.finish };
}
