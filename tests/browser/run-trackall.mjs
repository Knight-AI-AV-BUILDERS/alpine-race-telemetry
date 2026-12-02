// Tracks the racer in every clip of a survey directory with the shipped tracker (headless Chrome),
// reusing the saved camera surveys, and writes one track JSON per clip. For the accuracy lab.
// AI: POST /api/identify is forwarded to ALPINE_AI_URL when set (else the motion fallback runs).
// Usage: node tests/browser/run-trackall.mjs <survey dir> <out dir> [lanes=2]
import http from 'node:http';
import { createReadStream, statSync, writeFileSync, readdirSync, readFileSync, mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const data = process.env.ALPINE_DATA || 'data/organizer';
const aiUrl = process.env.ALPINE_AI_URL || '';
const [surveyDir, outDir, lanesArg] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript' };
const srv = http.createServer(async (q, s) => {
  const u = decodeURIComponent(q.url.split('?')[0]);
  if (u === '/api/identify' && q.method === 'POST') {
    if (!aiUrl) { s.writeHead(404); s.end(); return; }
    try {
      const chunks = []; for await (const c of q) chunks.push(c);
      const r = await fetch(new URL('/api/identify', aiUrl), { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1' }, body: Buffer.concat(chunks) });
      s.writeHead(r.status, { 'content-type': 'application/json' }); s.end(await r.text());
    } catch (e) { s.writeHead(502, { 'content-type': 'application/json' }); s.end(JSON.stringify({ fallback: true, reason: 'proxy error' })); }
    return;
  }
  const root = u.startsWith('/data/') ? path.resolve(data) : path.resolve(repo);
  const f = path.resolve(root, '.' + (u.startsWith('/data/') ? u.slice(5) : u));
  if (f !== root && !f.startsWith(root + path.sep)) { s.writeHead(403); s.end(); return; }
  try { statSync(f); s.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); createReadStream(f).pipe(s); }
  catch { s.writeHead(404); s.end(); }
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const port = srv.address().port;
const clips = readdirSync(surveyDir).filter((n) => n.endsWith('.json')).map((n) => n.replace(/\.json$/, ''))
  .filter((b) => !existsSync(path.join(outDir, b + '.json')));
const files = readdirSync(data);
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined, channel: process.env.CHROME_PATH ? undefined : 'chrome' });
const lanes = Number(lanesArg || 2);
let done = 0;
// A fresh page per clip: one long-lived page ran out of memory after ~40 videos of 100+ MB each
// and every later fetch failed.
async function lane() {
  while (clips.length) {
    const b = clips.shift();
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${port}/tests/browser/harness.html`);
    await page.waitForFunction(() => window.ready === true);
    const name = files.find((n) => n.replace(/\.(mp4|MP4)$/, '') === b);
    if (!name) { await page.close(); continue; }
    const sv = JSON.parse(readFileSync(path.join(surveyDir, b + '.json'), 'utf8'));
    try {
      const r = await page.evaluate(async ([url, nm, series]) => {
        const { trackClip } = await import('/site/lib/track.js');
        const blob = await (await fetch(url)).blob();
        const survey = { width: 480, series: series.map(([t, a, b2, c, d, e, f, inl]) => ({ t, M: Number.isFinite(a) ? [a, b2, c, d, e, f] : null, inliers: inl })) };
        return trackClip(new File([blob], nm), survey, { useAi: true });
      }, [`/data/${name}`, name, sv.series]);
      writeFileSync(path.join(outDir, b + '.json'), JSON.stringify(r));
      console.log(++done, b, 'ai', r.ai && r.ai.used, 'seeds', r.seeds.length, 'tracked', r.frames.filter((f) => f.box && f.src !== 'coast').length, '/', r.frames.length);
    } catch (e) { console.log('FAIL', b, e.message.slice(0, 120)); }
    await page.close();
  }
}
try { await Promise.all(Array.from({ length: lanes }, lane)); } finally { await browser.close(); srv.close(); }
