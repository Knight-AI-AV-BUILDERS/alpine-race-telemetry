// Serves the repo and Z:\alpine-data, runs the harness in headless Chrome, writes the survey JSON.
import http from 'node:http';
import { createReadStream, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const data = process.env.ALPINE_DATA || 'data/organizer';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.MP4': 'video/mp4', '.mp4': 'video/mp4' };
const srv = http.createServer((q, s) => {
  const u = decodeURIComponent(q.url.split('?')[0]);
  const root = u.startsWith('/data/') ? path.resolve(data) : path.resolve(repo);
  const f = path.resolve(root, '.' + (u.startsWith('/data/') ? u.slice(5) : u));
  if (f !== root && !f.startsWith(root + path.sep)) { s.writeHead(403); s.end(); return; }
  try { statSync(f); s.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); createReadStream(f).pipe(s); }
  catch { s.writeHead(404); s.end(); }
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const port = srv.address().port;
const name = process.argv[2];
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined, channel: process.env.CHROME_PATH ? undefined : 'chrome' });
try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.error('pageerror', e.message));
  await page.goto(`http://127.0.0.1:${port}/tests/browser/harness.html`);
  await page.waitForFunction(() => window.ready === true);
  if (process.env.ALPINE_SEED) await page.evaluate((v) => { globalThis.KINETICUS_SEED = Number(v); }, process.env.ALPINE_SEED);
  if (process.env.ALPINE_ITERS) await page.evaluate((v) => { globalThis.KINETICUS_ITERS = Number(v); }, process.env.ALPINE_ITERS);
  const r = await page.evaluate(([u, n]) => window.runClip(u, n), [`/data/${name}`, name]);
  writeFileSync(process.argv[3], JSON.stringify(r));
  console.log(JSON.stringify({ ...r, series: undefined }));
} finally { await browser.close(); srv.close(); }
