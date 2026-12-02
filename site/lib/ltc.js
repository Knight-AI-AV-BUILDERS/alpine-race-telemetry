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
      if (frames <= 29 && seconds <= 59 && minutes <= 59 && hours <= 23)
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

// Media time (s) -> timecode seconds of day, fitted robustly over every decoded word.
export function clipClock(samples, sampleRate, audioStart = 0, fps = 25) {
  const words = decodeSamples(samples, sampleRate, fps);
  if (words.length < 10) throw new Error(`Only ${words.length} timecode words found in the left audio channel.`);
  let tm = words.map((w) => audioStart + w.startSample / sampleRate);
  let tu = words.map((w) => secondsOfDay(w, fps));
  let f = linfit(tm, tu);
  const keep = tm.map((t, i) => Math.abs(tu[i] - (f.slope * t + f.intercept)) < 0.5 / fps);
  tm = tm.filter((_, i) => keep[i]); tu = tu.filter((_, i) => keep[i]);
  f = linfit(tm, tu);
  let maxRes = 0;
  for (let i = 0; i < tm.length; i++) maxRes = Math.max(maxRes, Math.abs(tu[i] - (f.slope * tm[i] + f.intercept)));
  return { ...f, words: tm.length, residualMs: maxRes * 1000, first: label(words[0]), last: label(words[words.length - 1]),
    utc: (t) => f.intercept + f.slope * t };
}

export function fmtUtc(s) {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${sec.toFixed(3).padStart(6, '0')}`;
}
