// Renders the path overlay over real frames in headless Chrome, for a visual check.
// Usage: node tests/browser/run-trail.mjs <clip name> <track.json> <out prefix> <t1,t2,...>
import http from 'node:http';
import { createReadStream, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const data = process.env.ALPINE_DATA || 'data/organizer';
const [name, trackFile, prefix, times] = process.argv.slice(2);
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
const port = srv.address().port;
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined, channel: process.env.CHROME_PATH ? undefined : 'chrome' });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${port}/tests/browser/trail.html`);
  await page.waitForFunction(() => window.ready === true);
  console.log(JSON.stringify(await page.evaluate(([c]) => window.setup(c, '/track.json', 960), [`/data/${name}`])));
  for (const t of times.split(',').map(Number)) {
    const r = await page.evaluate(([tt]) => window.renderAt(tt, '#d3263a'), [t]);
    writeFileSync(`${prefix}-${t.toFixed(2)}.jpg`, Buffer.from(r.png.split(',')[1], 'base64'));
    console.log(t, JSON.stringify(r.hit));
  }
  if (errors.length) console.log('errors', errors);
} finally { await browser.close(); srv.close(); }
