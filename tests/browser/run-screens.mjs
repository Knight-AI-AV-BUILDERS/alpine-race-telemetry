// Screenshots of the set-up screens in both themes: course chips, per-value "I don't know",
// saving a course. Usage: node tests/browser/run-screens.mjs <out dir>
import http from 'node:http';
import { createReadStream, statSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const site = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../site');
const [out] = process.argv.slice(2); mkdirSync(out, { recursive: true });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.png': 'image/png', '.json': 'application/json', '.mp4': 'video/mp4' };
const srv = http.createServer((q, s) => {
  const f = path.resolve(site, '.' + decodeURIComponent(q.url.split('?')[0]).replace(/\/$/, '/index.html'));
  if (!f.startsWith(site + path.sep)) { s.writeHead(403); s.end(); return; }
  try { statSync(f); s.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); createReadStream(f).pipe(s); } catch { s.writeHead(404); s.end(); }
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined });
const report = { errors: [] };
try {
  for (const scheme of ['light', 'dark']) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: scheme });
    page.on('pageerror', (e) => report.errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') report.errors.push(m.text()); });
    await page.goto(`http://127.0.0.1:${srv.address().port}/?nointro=1&nohowto=1`);
    await page.screenshot({ path: path.join(out, `${scheme}-1.png`) });
    await page.click('.slider[data-key="length"] .idk');
    report[`${scheme}LengthNote`] = await page.isVisible('.slider[data-key="length"] + .unknown-note');
    await page.click('.slider[data-key="length"] .idk');
    await page.click('.screen[data-screen="1"] [data-go="2"]');
    await page.click('.slider[data-key="finishAlt"] .idk');
    await page.fill('#courseName', 'Test Hill');
    await page.click('#saveCourse');
    report[`${scheme}Saved`] = await page.textContent('#saveNote');
    await page.screenshot({ path: path.join(out, `${scheme}-2.png`), fullPage: true });
    await page.click('.screen[data-screen="2"] [data-go="1"]');
    report[`${scheme}Chips`] = await page.locator('#courseChips .course-chip > button:first-child').allTextContents();
    await page.click('#courseChips .course-chip:nth-child(2) > button:first-child');
    report[`${scheme}FinishUnknownAfterLoad`] = await page.evaluate(() => document.querySelector('.slider[data-key="finishAlt"]').classList.contains('is-unknown'));
    await page.screenshot({ path: path.join(out, `${scheme}-1b.png`) });
    await page.setViewportSize({ width: 390, height: 844 });
    report[`${scheme}PhoneOverflow`] = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
    await page.close();
  }
} finally { await browser.close(); srv.close(); writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report)); }
