// Tracks the athlete in one clip in headless Chrome and writes the per-frame track JSON.
// AI: POST /api/identify is forwarded to ALPINE_AI_URL (a deployed preview) when set; otherwise
// the page gets a 404 and falls back to motion seeding, exactly as offline use would.
// Usage: node tests/browser/run-track.mjs <clip name> <out.json> [noai]
import http from 'node:http';
import { createReadStream, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const data = process.env.ALPINE_DATA || 'data/organizer';
const aiUrl = process.env.ALPINE_AI_URL || '';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.MP4': 'video/mp4', '.mp4': 'video/mp4' };
const srv = http.createServer(async (q, s) => {
  const u = decodeURIComponent(q.url.split('?')[0]);
  if (u === '/api/identify' && q.method === 'POST') {
    if (!aiUrl) { s.writeHead(404); s.end(); return; }
    const chunks = []; for await (const c of q) chunks.push(c);
    const r = await fetch(new URL('/api/identify', aiUrl), { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1' }, body: Buffer.concat(chunks) });
    s.writeHead(r.status, { 'content-type': 'application/json' }); s.end(await r.text()); return;
  }
  const root = u.startsWith('/data/') ? path.resolve(data) : path.resolve(repo);
  const f = path.resolve(root, '.' + (u.startsWith('/data/') ? u.slice(5) : u));
  if (f !== root && !f.startsWith(root + path.sep)) { s.writeHead(403); s.end(); return; }
  try { statSync(f); s.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); createReadStream(f).pipe(s); }
  catch { s.writeHead(404); s.end(); }
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const port = srv.address().port;
const [name, out, mode] = process.argv.slice(2);
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined, channel: process.env.CHROME_PATH ? undefined : 'chrome' });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(`http://127.0.0.1:${port}/tests/browser/harness.html`);
  await page.waitForFunction(() => window.ready === true);
  const r = await page.evaluate(([u, n, ai]) => window.runTrack(u, n, ai), [`/data/${name}`, name, mode !== 'noai']);
  writeFileSync(out, JSON.stringify(r));
  const tracked = r.frames.filter((f) => f.box).length;
  console.log(JSON.stringify({ surveyMs: r.surveyMs, trackMs: r.trackMs, stages: r.stages, window: r.window, ai: r.ai, seeds: r.seeds.length, frames: r.frames.length, tracked, errors }));
} finally { await browser.close(); srv.close(); }
