// Re-render demo/out/kineticus-demo.mp4 from the recorded webm + scenes.json, with each sped-up wait
// squeezed to a target length (machine speed varies between takes; the film should not).
//   node demo/render.mjs [analysisSeconds=8] [trackingSeconds=10]
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'out');
const FFMPEG = process.env.FFMPEG || 'C:/Users/Copper Mile/AppData/Local/Microsoft/WinGet/Packages/Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe/ffmpeg-8.0.1-full_build/bin/ffmpeg.exe';
const [ta = 8, tt = 10] = process.argv.slice(2).map(Number);
const S = JSON.parse(readFileSync(path.join(OUT, 'scenes.json'), 'utf8'));
const at = (name) => S.scenes.find((s) => s.name === name).at;
const ramps = [
  { from: at('analyse') + 2.5, to: at('results') - 1.2, target: ta },
  { from: at('tracking') + 4, to: at('tracked') - 0.6, target: tt },
].filter((r) => r.to - r.from > r.target).map((r) => ({ ...r, speed: (r.to - r.from) / r.target }));
const segs = [];
let t = 0;
for (const r of ramps) { if (r.from > t) segs.push({ from: t, to: r.from, speed: 1 }); segs.push(r); t = r.to; }
segs.push({ from: t, to: S.durationSec, speed: 1 });
const parts = segs.map((g, i) => `[0:v]trim=start=${g.from.toFixed(3)}:end=${g.to.toFixed(3)},setpts=(PTS-STARTPTS)/${g.speed.toFixed(4)}[v${i}]`);
const graph = `${parts.join(';')};${segs.map((_, i) => `[v${i}]`).join('')}concat=n=${segs.length}:v=1:a=0,fps=30,format=yuv420p[out]`;
const mp4 = path.join(OUT, 'kineticus-demo.mp4');
execFileSync(FFMPEG, ['-y', '-v', 'error', '-ss', String(S.trimSec), '-i', path.join(OUT, 'kineticus-demo.webm'), '-filter_complex', graph, '-map', '[out]',
  '-c:v', 'libx264', '-preset', 'slow', '-crf', '18', '-movflags', '+faststart', mp4], { stdio: 'inherit' });
console.log('RENDERED', mp4, JSON.stringify(segs.map((g) => ({ from: +g.from.toFixed(2), to: +g.to.toFixed(2), speed: +g.speed.toFixed(2) }))));
