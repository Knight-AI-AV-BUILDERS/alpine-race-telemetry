// Headless UI smoke test: load clips into the real page, analyse, compare, play, screenshot.
// Usage: node run-ui.mjs <out dir> <clip> [clip...]   (clips read from Z:\alpine-data\organizer-20261201)
import http from 'node:http';
import { createReadStream, statSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const site = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../site');
const data = process.env.ALPINE_DATA || 'data/organizer';
const [out, ...names] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.png': 'image/png', '.json': 'application/json', '.mp4': 'video/mp4' };
const aiUrl = process.env.ALPINE_AI_URL || '';
const srv = http.createServer(async (q, s) => {
  if (q.url === '/api/identify' && q.method === 'POST') {
    if (!aiUrl) { s.writeHead(404); s.end(); return; }
    const chunks = []; for await (const c of q) chunks.push(c);
    const r = await fetch(new URL('/api/identify', aiUrl), { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1' }, body: Buffer.concat(chunks) });
    s.writeHead(r.status, { 'content-type': 'application/json' }); s.end(await r.text()); return;
  }
  const root = path.resolve(site);
  const f = path.resolve(root, '.' + decodeURIComponent(q.url.split('?')[0]).replace(/\/$/, '/index.html'));
  if (!f.startsWith(root + path.sep)) { s.writeHead(403); s.end(); return; }
  try { statSync(f); s.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); createReadStream(f).pipe(s); }
  catch { s.writeHead(404); s.end(); }
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined, channel: process.env.CHROME_PATH ? undefined : 'chrome' });
const report = { errors: [] };
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('pageerror', (e) => report.errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') report.errors.push(m.text()); });
  await page.goto(process.env.ALPINE_BASE_URL || `http://127.0.0.1:${srv.address().port}/`);
  // first visit: intro, then the how-to card
  await page.waitForTimeout(1500);
  report.introShown = await page.isVisible('#intro');
  await page.screenshot({ path: path.join(out, 'intro.png') });
  await page.click('.intro-skip').catch(() => {});
  await page.waitForSelector('#howto:not([hidden])', { timeout: 5000 }).catch(() => {});
  report.howtoShown = await page.isVisible('#howto');
  await page.waitForTimeout(1600);
  await page.screenshot({ path: path.join(out, 'howto.png') });
  // the three explainer slides, then Get started
  for (let i = 1; i <= 3; i++) {
    await page.waitForTimeout(2600);
    await page.locator('.howto-card').screenshot({ path: path.join(out, `slide${i}.png`) }).catch(() => {});
    report[`slide${i}Playing`] = await page.evaluate((n) => { const v = document.querySelector(`.slide[data-slide="${n - 1}"] video`); return v ? !v.paused && v.readyState >= 2 : false; }, i);
    if (i < 3) await page.click('#slideNext');
  }
  await page.click('#howtoClose').catch(() => {});
  await page.screenshot({ path: path.join(out, 'start.png'), fullPage: true });
  if (process.env.ALPINE_DEMO) {
    // the one-click demo from the first screen: no uploads at all
    report.demoButton = await page.textContent('.screen[data-screen="1"] [data-demo]');
    await page.screenshot({ path: path.join(out, 'demo-button.png') });
    await page.click('.screen[data-screen="1"] [data-demo]');
    await page.waitForFunction(() => /Loading the demo videos/.test(document.getElementById('status').textContent), null, { timeout: 30000 });
    report.demoLoading = await page.textContent('#status');
  } else {
  // one question at a time
  await page.click('.screen[data-screen="1"] [data-go="2"]');
  await page.screenshot({ path: path.join(out, 'height.png'), fullPage: true });
  if (process.env.ALPINE_UNKNOWN) await page.click('.slider[data-key="finishAlt"] .idk');
  await page.click('.screen[data-screen="2"] [data-go="3"]');
  const advanced = page.getByText('Advanced', { exact: true });
  if (process.env.ALPINE_NOAI) { await advanced.click(); await page.uncheck('#useAi'); }
  if (process.env.ALPINE_CAMDIST) { if (!(await page.isVisible('#camDist'))) await advanced.click(); await page.fill('#camDist', process.env.ALPINE_CAMDIST); }
  await page.setInputFiles('#files', names.map((n) => path.join(data, n)));
  if (process.env.ALPINE_GPS) { if (!(await page.isVisible('#gpsFiles'))) await advanced.click(); await page.setInputFiles('#gpsFiles', process.env.ALPINE_GPS.split(';').map((n) => path.join(data, n))); }
  report.listed = await page.locator('#matrix .cell[title$=".MP4"], #matrix .cell[title$=".mp4"]').count();
  await page.screenshot({ path: path.join(out, 'videos.png'), fullPage: true });
  }
  if (!process.env.ALPINE_DEMO) await page.click('#run');
  await page.waitForSelector('#results:not([hidden])', { timeout: 30 * 60 * 1000 });
  report.status = await page.textContent('#status');
  report.summary = await page.locator('#summary li').allTextContents();
  report.downloads = await page.locator('#downloads a').allTextContents();
  report.gpsClock = await page.textContent('#gpsClock');
  report.assumptions = await page.textContent('#assumptions');
  report.gpsRows = await page.locator('#gpsTable tbody tr').allTextContents();
  report.offsetField = await page.inputValue('#offset');
  await page.screenshot({ path: path.join(out, 'results.png'), fullPage: true });
  // type a course point, play a few seconds, check that the course point moved, then screenshot
  await page.fill('#at', '1200');
  await page.waitForTimeout(1500);
  report.gapAt1200 = await page.textContent('.gapnow');
  await page.click('#play');
  await page.waitForTimeout(4000);
  report.videoState = await page.evaluate(() => ({ label: document.getElementById('play').getAttribute('aria-label'), tA: document.getElementById('vidA').currentTime, paused: document.getElementById('vidA').paused, at: document.getElementById('at').value }));
  await page.click('#play');
  report.afterPlay = await page.textContent('.gapnow');
  // wait for the racers to be followed, then show a moment with the path drawn
  await page.waitForFunction(() => document.getElementById('aiFooter').hidden, null, { timeout: 10 * 60 * 1000 }).catch(() => {});
  report.trackStatus = await page.textContent('#trackStatus');
  await page.fill('#at', process.env.ALPINE_AT || '600');
  await page.waitForTimeout(1500);
  await page.locator('.pair').screenshot({ path: path.join(out, 'trail.png') });
  await page.locator('.results').screenshot({ path: path.join(out, 'results.png') });
  await page.locator('.pair').screenshot({ path: path.join(out, 'side-by-side.png') });
  // the Stats toggle: whole run for each racer, then the clip on screen
  await page.click('#statsToggle');
  await page.waitForTimeout(400);
  const tiles = () => page.$$eval('#statGrid .stat', (els) => els.map((e) => [...e.children].map((c) => c.textContent).join(' | ')));
  report.statsRunA = await tiles();
  report.statsSplits = await page.$$eval('.split-table tbody tr', (rs) => rs.map((r) => r.textContent.trim().replace(/\s+/g, ' ')));
  await page.locator('#stats').screenshot({ path: path.join(out, 'stats-run.png') });
  await page.click('#statsWho button.b');
  await page.waitForTimeout(300);
  report.statsRunB = await tiles();
  await page.click('#statsWho button.a');
  await page.click('#statsScope [data-scope="clip"]');
  await page.waitForTimeout(300);
  report.statsClip = await tiles();
  report.statsNote = await page.textContent('#statsNote');
  await page.locator('#stats').screenshot({ path: path.join(out, 'stats-clip.png') });
  await page.click('#statsScope [data-scope="run"]');
  await page.screenshot({ path: path.join(out, 'results-light.png'), fullPage: true });
  await page.selectOption('#themeToggle', 'dark');
  await page.waitForTimeout(400);
  report.theme = await page.evaluate(() => document.documentElement.dataset.theme);
  await page.screenshot({ path: path.join(out, 'results-dark.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(500);
  report.phoneOverflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  report.phoneWide = await page.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).slice(0, 8).map((e) => e.tagName + '.' + e.className + '#' + e.id + ' ' + Math.round(e.getBoundingClientRect().right)));
  await page.screenshot({ path: path.join(out, 'phone.png'), fullPage: true });
  report.gapOverlay = await page.evaluate(() => document.getElementById('vidB').currentTime);
} catch (e) { report.fatal = e.message; }
finally { await browser.close(); srv.close(); writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report, null, 2)); }
