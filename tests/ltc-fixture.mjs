import { SYNC } from '../site/lib/ltc.js';

export function encodeLtc(labels, sampleRate = 48000, fps = 25) {
  const cell = sampleRate / (80 * fps), samples = [];
  let level = 1, position = 0;
  for (const [h, m, s, f] of labels) {
    const bits = new Array(80).fill(0);
    const put = (value, start, count) => {
      for (let bit = 0; bit < count; bit++) bits[start + bit] = (value >> bit) & 1;
    };
    put(f % 10, 0, 4); put(Math.floor(f / 10), 8, 2);
    put(s % 10, 16, 4); put(Math.floor(s / 10), 24, 3);
    put(m % 10, 32, 4); put(Math.floor(m / 10), 40, 3);
    put(h % 10, 48, 4); put(Math.floor(h / 10), 56, 2);
    SYNC.forEach((bit, i) => { bits[64 + i] = bit; });
    for (const bit of bits) {
      const start = Math.round(position), middle = Math.round(position + cell / 2), end = Math.round(position + cell);
      level = -level;
      for (let i = start; i < (bit ? middle : end); i++) samples.push(level);
      if (bit) {
        level = -level;
        for (let i = middle; i < end; i++) samples.push(level);
      }
      position += cell;
    }
  }
  return Float32Array.from(samples, (value) => 0.5 * value);
}
