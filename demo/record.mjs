// Kineticus demo film, rendered unattended (the D-REC demo stage, adapted). Raw take: the product's own
// movements, no captions, no cards. The race videos are muted, so the film has no audio track.
//   node demo/record.mjs            records demo/out/kineticus-demo.mp4 + scenes.json
// The browser window is parked off-screen and keeps rendering, so nothing on the desktop is disturbed.
// It serves the repo locally and forwards the one AI call (POST /api/identify) to the live site.
import http from 'node:http';
import { createReadStream, statSync, mkdirSync, writeFileSync, renameSync, existsSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT || 'C:/Users/Copper Mile/Projects/d-rec/demo/node_modules/playwright');

const HERE = path.dirname(fileURLToPath(import.meta.url)), REPO = path.resolve(HERE, '..');
const OUT = path.join(HERE, 'out'), PROFILE = path.join(HERE, '.profile');
const DATA = process.env.ALPINE_DATA || 'Z:/alpine-data/organizer-20261201';
const AI = process.env.ALPINE_AI_URL || 'https://alpine-race-telemetry.pages.dev';
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const FFMPEG = process.env.FFMPEG || 'C:/Users/Copper Mile/AppData/Local/Microsoft/WinGet/Packages/Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe/ffmpeg-8.0.1-full_build/bin/ffmpeg.exe';
const RACERS = (process.env.RACERS || 'ERIARV,RYACOC').split(',');
const W = 1920, H = 1080, ONSCREEN = process.argv.includes('--onscreen');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(OUT, { recursive: true });

// ---------- local server: the repo, plus the AI call forwarded to the live site ----------
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.png': 'image/png', '.json': 'application/json' };
const srv = http.createServer(async (q, s) => {
  const u = decodeURIComponent(q.url.split('?')[0]);
  if (u === '/api/identify') {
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

// a fresh profile: the film shows a first visit (intro, how-it-works card)
if (existsSync(PROFILE)) rmSync(PROFILE, { recursive: true, force: true });
const ctx = await chromium.launchPersistentContext(PROFILE, {
  headless: false, executablePath: CHROME,
  viewport: { width: W, height: H }, deviceScaleFactor: 1, colorScheme: 'light',
  recordVideo: { dir: OUT, size: { width: W, height: H } },
  args: ['--autoplay-policy=no-user-gesture-required', '--hide-scrollbars', '--window-size=1920,1080',
    ONSCREEN ? '--window-position=0,0' : '--window-position=-3200,-3200',
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-features=CalculateNativeWinOcclusion'],
});
const t0 = Date.now();
const page = ctx.pages()[0] || (await ctx.newPage());
page.on('pageerror', (e) => console.log('PAGEERROR', e.message.slice(0, 200)));
page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE', m.text().slice(0, 200)); });

await page.goto(ORIGIN + '/demo/stage.html');
const tReady = Date.now() - t0;
const frame = page.frames().find((f) => f !== page.mainFrame());
await frame.waitForSelector('#intro:not([hidden])', { timeout: 15000 });
console.log('visibility', await page.evaluate(() => document.visibilityState), ONSCREEN ? 'on-screen' : 'off-screen');

// ---------- helpers (as in the D-REC kit) ----------
const scenes = [], ramps = [];
const rel = () => +((Date.now() - t0 - tReady) / 1000).toFixed(2);
const mark = (name) => { scenes.push({ at: rel(), name }); console.log('scene', rel(), name); };
const center = async (sel) => { const b = await frame.locator(sel).first().boundingBox(); if (!b) throw new Error('no box ' + sel); return { x: b.x + b.width / 2, y: b.y + b.height / 2, w: b.width, h: b.height, left: b.x, top: b.y }; };
const glideTo = async (p, ms = 700) => { await page.evaluate(([x, y, ms]) => demo.moveTo(x, y, ms), [p.x, p.y, ms]); await page.mouse.move(p.x, p.y, { steps: 18 }); await sleep(ms + 60); };
const glide = async (sel, ms = 700) => { const p = await center(sel); await glideTo(p, ms); return p; };
const press = async (p) => { await page.evaluate(([x, y]) => demo.click(x, y), [p.x, p.y]); await page.mouse.down(); await sleep(80); await page.mouse.up(); };
const tap = async (sel) => { const p = await glide(sel, 650); await press(p); return p; };
const zoomOn = async (p, s, ms = 900) => { await page.evaluate(([x, y, s, ms]) => demo.zoom(x, y, s, ms), [p.x, p.y, s, ms]); await sleep(ms + 60); };
const zoomOut = async (ms = 900) => { await page.evaluate((ms) => demo.zoom(0, 0, 1, ms), ms); await sleep(ms + 60); };
const until = async (fn, maxMs, every = 500) => { const s = Date.now(); while (Date.now() - s < maxMs) { if (await frame.evaluate(fn).catch(() => false)) return true; await sleep(every); } return false; };

// ---------- the film ----------
await sleep(500);
mark('intro');                                        // Knight AI+AV, the challenge, Kineticus
await until(() => !document.getElementById('howto').hidden, 9000, 150);
mark('how it works');
await glideTo({ x: 1240, y: 640 }, 900);
await sleep(3800);                                    // the path animation plays once
await tap('#howtoClose');
await sleep(900);

mark('course');
await glide('.screen[data-screen="1"] .slider', 800);
await sleep(700);
await tap('.screen[data-screen="1"] [data-go="2"]');
await sleep(1100);
mark('height');
await glide('#derived', 700);
await sleep(900);
await tap('.screen[data-screen="2"] [data-go="3"]');
await sleep(1100);

mark('videos');
const dropP = await glide('#drop', 800);
const files = [];
const { readdirSync } = await import('node:fs');
for (const r of RACERS) for (const n of readdirSync(DATA)) if (n.startsWith(r + '_') && /\.mp4$/i.test(n)) files.push(path.join(DATA, n));
await press(dropP);
await frame.setInputFiles('#files', files);
await sleep(1800);
await tap('#run');
mark('analyse');
const tA = rel();
await frame.waitForSelector('#results:not([hidden])', { timeout: 20 * 60 * 1000 });
const tB = rel();
mark('results');
ramps.push({ from: tA + 2.5, to: tB - 1.2, speed: 16 });

// both racers are found and followed in the background; the Claude pill shows meanwhile
await until(() => !document.getElementById('aiFooter').hidden, 15000, 200);
mark('tracking');
const tC = rel();
await glideTo({ x: 960, y: 1010 }, 900);
await until(() => document.getElementById('aiFooter').hidden, 15 * 60 * 1000, 500);
const tD = rel();
mark('tracked');
ramps.push({ from: tC + 4, to: tD - 0.6, speed: 12 });

// scrub along the course line to a camera, then play at half speed with the lines on the snow
const strip = await center('#strip');
const L = await frame.evaluate(() => Number(document.getElementById('at').max));
const at = (m) => ({ x: strip.left + 10 + ((strip.w - 20) * m) / L, y: strip.y });
const cur = await frame.evaluate(() => Number(document.getElementById('at').value));
await glideTo(at(cur), 800);
await page.mouse.down();
const TARGET = Number(process.env.SCRUB_TO || 530);
for (let m = cur; Math.abs(m - TARGET) > 8; m += Math.sign(TARGET - m) * Math.max(8, Math.abs(TARGET - m) / 9)) {
  const p = at(m); await page.evaluate(([x, y]) => demo.moveTo(x, y, 70), [p.x, p.y]); await page.mouse.move(p.x, p.y, { steps: 2 }); await sleep(70);
}
const pT = at(TARGET); await page.mouse.move(pT.x, pT.y); await page.mouse.up();
mark('scrub');
await sleep(1200);
await tap('.rate button[data-rate="0.5"]');
await sleep(500);
const playP = await tap('#play');
mark('play');
const pair = await center('.pair');
await zoomOn({ x: pair.x, y: pair.y + 20 }, 1.36, 1100);
await sleep(8500);
await zoomOut(1000);
await tap('#play');
await sleep(800);

// the gap and where the race was won
await glideTo({ x: 960, y: 700 }, 700);
for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, 110); await sleep(90); }
mark('gap');
await sleep(2400);
for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, 110); await sleep(90); }
mark('won');
await sleep(3000);
for (let i = 0; i < 12; i++) { await page.mouse.wheel(0, -120); await sleep(70); }
await sleep(700);

// dark mode, then play a moment more
await tap('#themeToggle');
mark('dark');
await sleep(1600);
await tap('#play');
await sleep(4200);
await tap('#play');
await glideTo({ x: 1650, y: 560 }, 900);
await sleep(1500);
mark('end');
const tEnd = Date.now() - t0;

const video = page.video();
await ctx.close();
srv.close();
const webm = await video.path();
const keep = path.join(OUT, 'kineticus-demo.webm');
if (existsSync(keep)) renameSync(keep, keep + '.prev');
renameSync(webm, keep);
const duration = (tEnd - tReady) / 1000;
writeFileSync(path.join(OUT, 'scenes.json'), JSON.stringify({ trimSec: +(tReady / 1000).toFixed(2), durationSec: +duration.toFixed(2), ramps, scenes }, null, 2));

// ---------- render: trim, speed up the waits, 30 fps H.264 ----------
const segs = [];
let tcur = 0;
for (const r of ramps.filter((r) => r.to > r.from + 1).sort((a, b) => a.from - b.from)) {
  if (r.from > tcur) segs.push({ from: tcur, to: r.from, speed: 1 });
  segs.push(r); tcur = r.to;
}
segs.push({ from: tcur, to: duration, speed: 1 });
const parts = segs.map((g, i) => `[0:v]trim=start=${(g.from).toFixed(3)}:end=${(g.to).toFixed(3)},setpts=(PTS-STARTPTS)/${g.speed}[v${i}]`);
const graph = `${parts.join(';')};${segs.map((_, i) => `[v${i}]`).join('')}concat=n=${segs.length}:v=1:a=0,fps=30,format=yuv420p[out]`;
const mp4 = path.join(OUT, 'kineticus-demo.mp4');
execFileSync(FFMPEG, ['-y', '-ss', (tReady / 1000).toFixed(3), '-i', keep, '-filter_complex', graph, '-map', '[out]',
  '-c:v', 'libx264', '-preset', 'slow', '-crf', '18', '-movflags', '+faststart', mp4], { stdio: 'inherit' });
console.log('DONE', mp4, JSON.stringify({ segs, scenes }));
