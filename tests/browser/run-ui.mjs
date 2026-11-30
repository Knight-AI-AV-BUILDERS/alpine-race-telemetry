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
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const srv = http.createServer((q, s) => {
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
  await page.setInputFiles('#files', names.map((n) => path.join(data, n)));
  if (process.env.ALPINE_GPS) await page.setInputFiles('#gpsFiles', process.env.ALPINE_GPS.split(';').map((n) => path.join(data, n)));
  report.listed = await page.locator('#clipTable tbody tr').count();
  await page.click('#run');
  await page.waitForSelector('#results:not([hidden])', { timeout: 30 * 60 * 1000 });
  report.status = await page.textContent('#status');
  report.summary = await page.locator('#summary li').allTextContents();
  report.downloads = await page.locator('#downloads a').allTextContents();
  report.gpsClock = await page.textContent('#gpsClock');
  report.gpsRows = await page.locator('#gpsTable tbody tr').allTextContents();
  report.offsetField = await page.inputValue('#offset');
  await page.screenshot({ path: path.join(out, 'results.png'), fullPage: true });
  await page.selectOption('#pos', { index: 1 });
  await page.waitForFunction(() => document.getElementById('vidA').readyState >= 2);
  await page.click('#play');
  await page.waitForTimeout(6000);
  await page.click('#play');
  await page.locator('.pair').screenshot({ path: path.join(out, 'side-by-side.png') });
  report.gapOverlay = await page.evaluate(() => document.getElementById('vidB').currentTime);
} catch (e) { report.fatal = e.message; }
finally { await browser.close(); srv.close(); writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report, null, 2)); }
