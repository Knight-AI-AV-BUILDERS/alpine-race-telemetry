// Renders a stretch of a clip with the racer's path drawn, as numbered JPEG frames (for the explainer).
// Usage: node render-clip.mjs <clip> <track.json> <outdir> <t0> <t1> <fps> <color> <label> [width]
import http from 'node:http';
import { createReadStream, statSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const data = process.env.ALPINE_DATA || 'data/organizer';
const [name, trackFile, outDir, t0, t1, fps, color, label, width] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.MP4': 'video/mp4', '.mp4': 'video/mp4' };
const srv = http.createServer((q, s) => {
  const u = decodeURIComponent(q.url.split('?')[0]);
  if (u === '/track.json') { s.writeHead(200, { 'content-type': 'application/json' }); createReadStream(trackFile).pipe(s); return; }
  const root = u.startsWith('/data/') ? path.resolve(data) : path.resolve(repo);
  const f = path.resolve(root, '.' + (u.startsWith('/data/') ? u.slice(5) : u));
  if (f !== root && !f.startsWith(root + path.sep)) { s.writeHead(403); s.end(); return; }
  try {
    const st = statSync(f), type = types[path.extname(f)] || 'application/octet-stream', range = q.headers.range;
    if (range) {
      const [a, b] = range.replace('bytes=', '').split('-'), start = Number(a), end = b ? Number(b) : st.size - 1;
      s.writeHead(206, { 'content-type': type, 'content-range': `bytes ${start}-${end}/${st.size}`, 'accept-ranges': 'bytes', 'content-length': end - start + 1 });
      createReadStream(f, { start, end }).pipe(s);
    } else { s.writeHead(200, { 'content-type': type, 'accept-ranges': 'bytes', 'content-length': st.size }); createReadStream(f).pipe(s); }
  } catch { s.writeHead(404); s.end(); }
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined });
try {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${srv.address().port}/tests/browser/trail.html`);
  await page.waitForFunction(() => window.ready === true);
  await page.evaluate(([c, w]) => window.setup(c, '/track.json', w), [`/data/${name}`, Number(width || 960)]);
  let n = 0;
  for (let t = Number(t0); t <= Number(t1) + 1e-6; t += 1 / Number(fps)) {
    const r = await page.evaluate(([tt, col, lab]) => window.renderAt(tt, col, lab || null), [t, color, label === '-' ? '' : label]);
    writeFileSync(path.join(outDir, `f_${String(++n).padStart(4, '0')}.jpg`), Buffer.from(r.png.split(',')[1], 'base64'));
  }
  console.log('frames', n);
} finally { await browser.close(); srv.close(); }
