// SMPTE linear timecode (LTC) decoder for the browser. Same method as lab/ltc.py:
// biphase-mark cells (a transition at every cell start, one more mid-cell for a 1),
// 80-bit words ending in the sync pattern 0011111111111101.
export const SYNC = [0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1];

function percentile(sorted, p) {
  const i = Math.min(sorted.length - 1, Math.max(0, Math.round((p / 100) * (sorted.length - 1))));
  return sorted[i];
}

function bcd(bits, start, count) {
  let v = 0;
  for (let i = 0; i < count; i++) v |= bits[start + i] << i;
  return v;
}

export function decodeSamples(x, sampleRate, fps = 25) {
  const n = x.length;
  if (n < 1000) return [];
  // midpoint of the 1st/99th percentiles (the median of a square wave is one of its levels)
  const step = Math.max(1, Math.floor(n / 200000));
  const sample = [];
  for (let i = 0; i < n; i += step) sample.push(x[i]);
  sample.sort((a, b) => a - b);
  const lo = percentile(sample, 1), hi = percentile(sample, 99);
  const mid = (lo + hi) / 2, hyst = 0.25 * ((hi - lo) / 2);
  if (!(hi > lo)) return [];
  // Schmitt-trigger transitions
  const edges = [];
  let state = x[0] - mid >= 0 ? 1 : -1;
  for (let i = 0; i < n; i++) {
    const v = x[i] - mid;
    if (state < 0 && v > hyst) { state = 1; edges.push(i); }
    else if (state > 0 && v < -hyst) { state = -1; edges.push(i); }
  }
  if (edges.length < 200) return [];
  const cell = sampleRate / (80 * fps);
  const bits = [], starts = [];
  for (let i = 0; i < edges.length - 1;) {
    const g = edges[i + 1] - edges[i];
    if (g >= 0.75 * cell && g <= 1.3 * cell) { bits.push(0); starts.push(edges[i]); i += 1; }
    else if (g >= 0.3 * cell && g < 0.75 * cell && i + 2 < edges.length) {
      const g2 = edges[i + 2] - edges[i + 1];
      if (g2 >= 0.3 * cell && g2 < 0.75 * cell) { bits.push(1); starts.push(edges[i]); i += 2; }
      else { bits.push(-1); starts.push(edges[i]); i += 1; }
    } else { bits.push(-1); starts.push(edges[i]); i += 1; }
  }
  const words = [];
  for (let k = 79; k < bits.length;) {
    let sync = true;
    for (let j = 0; j < 16; j++) if (bits[k - 15 + j] !== SYNC[j]) { sync = false; break; }
    if (!sync) { k += 1; continue; }
    const s = k - 79;
    const w = bits.slice(s, s + 80);
    if (s >= 0 && !w.slice(0, 64).includes(-1)) {
      const frames = bcd(w, 0, 4) + 10 * bcd(w, 8, 2);
      const seconds = bcd(w, 16, 4) + 10 * bcd(w, 24, 3);
      const minutes = bcd(w, 32, 4) + 10 * bcd(w, 40, 3);
      const hours = bcd(w, 48, 4) + 10 * bcd(w, 56, 2);
      if (frames < fps && !w[10] && seconds <= 59 && minutes <= 59 && hours <= 23)
        words.push({ hours, minutes, seconds, frames, startSample: starts[s] });
    }
    k += 80;
  }
  return words;
}

export const secondsOfDay = (w, fps = 25) => w.hours * 3600 + w.minutes * 60 + w.seconds + w.frames / fps;
export const label = (w) => [w.hours, w.minutes, w.seconds, w.frames].map((v) => String(v).padStart(2, '0')).join(':');

function linfit(x, y) {
  const n = x.length;
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let i = 0; i < n; i++) { sx += x[i]; sy += y[i]; sxx += x[i] * x[i]; sxy += x[i] * y[i]; }
  const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx);
  return { slope, intercept: (sy - slope * sx) / n };
}

function rejectClockSteps(times, utc, fit, period) {
  let shiftedWords = 0, previousResidual = 0;
  for (let i = 0; i < times.length; i++) {
    const residual = utc[i] - (fit.intercept + fit.slope * times[i]);
    if (Math.abs(residual) < period / 2) {
      shiftedWords = 0;
    } else {
      // Successive words tracking the same alternate offset indicate a clock change.
      const continues = shiftedWords > 0 && times[i] - times[i - 1] <= 1.5 * period &&
        Math.abs(residual - previousResidual) <= period / 5;
      shiftedWords = continues ? shiftedWords + 1 : 1;
      if (shiftedWords === 3) {
        throw new Error('Audio timecode jumps inside this clip. Use the original clip or export one continuous take with left-channel LTC.');
      }
    }
    previousResidual = residual;
  }
}

// Media time (s) -> timecode seconds of day, fitted robustly over every decoded word.
export function clipClock(samples, sampleRate, audioStart = 0, fps = 25) {
  const words = decodeSamples(samples, sampleRate, fps);
  const fail = () => { throw new Error('No continuous 25 fps LTC found in the left audio channel.'); };
  if (words.length < 10) fail();
  const times = words.map((w) => audioStart + w.startSample / sampleRate);
  const origin = secondsOfDay(words[0], fps) - times[0];
  const days = 86400;
  const utc = words.map((w, i) => {
    const t = secondsOfDay(w, fps);
    return t + days * Math.round((origin + times[i] - t) / days);
  });
  const offsets = utc.map((u, i) => u - times[i]).sort((a, b) => a - b);
  const middle = offsets[offsets.length >> 1];
  const ids = times.map((_, i) => i).filter((i) => Math.abs(utc[i] - times[i] - middle) < 0.5 / fps);
  const tm = ids.map((i) => times[i]), tu = ids.map((i) => utc[i]);
  // Some camera encoders corrupt isolated frames. Require dominant agreement, a stable
  // clock fit, and (at intake) usable audio coverage near both video boundaries.
  if (tm.length < 10 || tm.length < 0.75 * words.length || tm.at(-1) - tm[0] < 0.35) fail();
  const f = linfit(tm, tu);
  if (!Number.isFinite(f.slope) || Math.abs(f.slope - 1) > 0.003) fail();
  let maxRes = 0;
  for (let i = 0; i < tm.length; i++) maxRes = Math.max(maxRes, Math.abs(tu[i] - (f.slope * tm[i] + f.intercept)));
  if (maxRes >= 0.5 / fps) fail();
  // A good fit can span a long interruption, even when both sides agree.
  if (tm.some((time, i) => i > 0 && time - tm[i - 1] > 1)) {
    throw new Error('Audio timecode drops out inside this clip. Use the original clip or export it with continuous left-channel LTC.');
  }
  rejectClockSteps(times, utc, f, 1 / fps);
  return { ...f, words: tm.length, residualMs: maxRes * 1000, first: label(words[0]), last: label(words[words.length - 1]),
    from: tm[0], to: tm.at(-1),
    utc: (t) => f.intercept + f.slope * t };
}

export function fmtUtc(s) {
  const dayMs = 86400000;
  const ms = ((Math.round(s * 1000) % dayMs) + dayMs) % dayMs;
  const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, sec = (ms % 60000) / 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${sec.toFixed(3).padStart(6, '0')}`;
}
