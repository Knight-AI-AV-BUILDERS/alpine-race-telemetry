// Carousel cards, the 3:4 tech card and the info PDF, from real screenshots of the product.
//   node demo/cards.mjs shots    -> demo/shots/*.png  (the local site at 1440x900 @2x, AI forwarded to the live site)
//   node demo/cards.mjs render   -> demo/out/cards/*.png and demo/out/Kineticus-info.pdf
import http from 'node:http';
import { createReadStream, statSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');

const HERE = path.dirname(fileURLToPath(import.meta.url)), REPO = path.resolve(HERE, '..');
const AI = process.env.ALPINE_AI_URL || 'https://alpine-race-telemetry.pages.dev';
const mode = process.argv[2] || 'render';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.png': 'image/png', '.json': 'application/json', '.mp4': 'video/mp4' };
const srv = http.createServer(async (q, s) => {
  const u = decodeURIComponent(q.url.split('?')[0]);
  if (u.endsWith('/api/identify')) {
    const chunks = []; for await (const c of q) chunks.push(c);
    const r = await fetch(new URL('/api/identify', AI), { method: q.method, headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1' }, body: q.method === 'POST' ? Buffer.concat(chunks) : undefined });
    s.writeHead(r.status, { 'content-type': 'application/json' }); s.end(await r.text()); return;
  }
  const f = path.resolve(REPO, '.' + (u.endsWith('/') ? u + 'index.html' : u));
  if (!f.startsWith(REPO + path.sep)) { s.writeHead(403); s.end(); return; }
  try { statSync(f); s.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); createReadStream(f).pipe(s); }
  catch { s.writeHead(404); s.end(); }
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${srv.address().port}`;
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined, channel: process.env.CHROME_PATH ? undefined : 'chrome' });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  if (mode === 'shots') {
    const dir = path.join(HERE, 'shots'); mkdirSync(dir, { recursive: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'light' });
    page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
    await page.goto(ORIGIN + '/site/?nointro');
    await page.waitForTimeout(1200);
    if (await page.isVisible('#howto')) { for (let i = 0; i < 2; i++) await page.click('#slideNext').catch(() => {}); await page.click('#howtoClose').catch(() => {}); }
    // a saved course next to Beaver Creek, then the first screen
    await page.click('.screen[data-screen="1"] [data-go="2"]');
    await page.fill('#courseName', 'Birds of Prey');
    await page.click('#saveCourse');
    await page.click('.screen[data-screen="2"] [data-go="1"]');
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(dir, 'setup.png') });
    await page.click('.screen[data-screen="1"] [data-demo]');
    await page.waitForSelector('#results:not([hidden])', { timeout: 30 * 60 * 1000 });
    await page.waitForFunction(() => document.getElementById('aiFooter').hidden, null, { timeout: 30 * 60 * 1000 });
    console.log('track status:', await page.textContent('#trackStatus'));
    // as in the film: from 530 m play at half speed on camera 2, then pause with the racers close and the paths drawn
    await page.fill('#at', process.env.ALPINE_AT || '530');
    await page.waitForTimeout(2000);
    await page.click('.rate button[data-rate="0.5"]');
    await page.click('#play');
    await page.waitForTimeout(Number(process.env.ALPINE_PLAY_MS || 5800));
    await page.click('#play');
    await page.waitForTimeout(1200);
    await page.evaluate(() => scrollTo(0, 0));
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(dir, 'results.png') });
    await page.locator('.pair').screenshot({ path: path.join(dir, 'pair.png') });
    await page.locator('#vidA').locator('xpath=..').screenshot({ path: path.join(dir, 'racer.png') });
    await page.evaluate(() => { const r = document.getElementById('chart').getBoundingClientRect(); scrollTo(0, scrollY + r.top - 140); });
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(dir, 'won.png') });
    await page.evaluate(() => scrollTo(0, 0));
    await page.click('#statsToggle');
    await page.waitForTimeout(600);
    await page.locator('#stats').screenshot({ path: path.join(dir, 'stats.png') });
    console.log('SHOTS', dir);
  } else {
    const dir = path.join(HERE, 'out', 'cards'); mkdirSync(dir, { recursive: true });
    const page = await browser.newPage({ viewport: { width: 1080, height: 1440 }, deviceScaleFactor: 2 });
    await page.goto(ORIGIN + '/demo/cards.html');
    await page.evaluate(async () => { await document.fonts.ready; await Promise.all([...document.images].map((i) => i.decode().catch(() => {}))); });
    const cards = page.locator('section.card');
    const n = await cards.count();
    for (let i = 0; i < n; i++) {
      const name = await cards.nth(i).getAttribute('data-name');
      await cards.nth(i).screenshot({ path: path.join(dir, `${name}.png`) });
    }
    await page.emulateMedia({ media: 'print' });
    await page.pdf({ path: path.join(HERE, 'out', 'Kineticus-info.pdf'), printBackground: true, preferCSSPageSize: true });
    console.log('CARDS', n, dir);
  }
} finally { await browser.close(); srv.close(); }
