// Kineticus keynote film: the full run-through with title cards between chapters, rendered unattended.
//   node demo/keynote.mjs        -> demo/out/kineticus-keynote.mp4, keynote-scenes.json, ai-cost.json
// The window is parked off-screen and keeps rendering. The repo is served locally; the AI call is
// forwarded to the live site, and every call's cost is logged so one analysed race can be priced.
import http from 'node:http';
import { createReadStream, statSync, mkdirSync, writeFileSync, renameSync, existsSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');

const HERE = path.dirname(fileURLToPath(import.meta.url)), REPO = path.resolve(HERE, '..');
const OUT = path.join(HERE, 'out'), PROFILE = path.join(HERE, '.profile-keynote');
const AI = process.env.ALPINE_AI_URL || 'https://alpine-race-telemetry.pages.dev';
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const FFMPEG = process.env.FFMPEG || 'ffmpeg';
const W = 1920, H = 1080, ONSCREEN = process.argv.includes('--onscreen');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(OUT, { recursive: true });

// Title-card copy, exactly as cleaned at aitextclean.com (Copy Output), 2026-12-02.
const COPY = {
  open: 'AI telemetry for alpine racing.',
  promise: 'Race video in. Speed, line and gap out.',
  courses: 'Set up a course once. Use it all season.',
  unsure: 'Not sure of a number? Say so.',
  demo: 'Two racers. Eight cameras. One click.',
  ai: 'AI finds the racer. Then follows every frame.',
  pair: 'Two runs, side by side, on one clock.',
  won: 'See where the race was won.',
  stats: 'Every stat, one tap.',
  cloudflare: 'Built on Cloudflare.',
  maker: 'Made by Knight AI+AV',
};

// ---------- local server: the repo, plus the AI call forwarded (and priced) ----------
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.png': 'image/png', '.json': 'application/json', '.mp4': 'video/mp4' };
const aiCalls = [];
const srv = http.createServer(async (q, s) => {
  const u = decodeURIComponent(q.url.split('?')[0]);
  if (u === '/site/api/identify' || u === '/api/identify') {
    const chunks = []; for await (const c of q) chunks.push(c);
    const body = q.method === 'POST' ? Buffer.concat(chunks) : undefined;
    const started = Date.now();
    const r = await fetch(new URL('/api/identify', AI), { method: q.method, headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1' }, body });
    const text = await r.text();
    if (q.method === 'POST') {
      let images = 0; try { images = JSON.parse(body.toString()).images.length; } catch {}
      let cost = null, fallback = null; try { const j = JSON.parse(text); cost = j.costUsd ?? null; fallback = j.fallback ? j.reason : null; } catch {}
      aiCalls.push({ at: new Date().toISOString(), status: r.status, images, costUsd: cost, ms: Date.now() - started, fallback });
    }
    s.writeHead(r.status, { 'content-type': 'application/json' }); s.end(text); return;
  }
  const f = path.resolve(REPO, '.' + (u.endsWith('/') ? u + 'index.html' : u));
  if (!f.startsWith(REPO + path.sep)) { s.writeHead(403); s.end(); return; }
  try { statSync(f); s.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); createReadStream(f).pipe(s); }
  catch { s.writeHead(404); s.end(); }
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${srv.address().port}`;

// a fresh profile: the film shows a first visit (intro, explainer)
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

await page.goto(ORIGIN + '/demo/keynote.html');
await page.evaluate(() => document.fonts.ready);
const tReady = Date.now() - t0;
console.log('visibility', await page.evaluate(() => document.visibilityState), ONSCREEN ? 'on-screen' : 'off-screen');

// ---------- helpers ----------
let frame = null;
const scenes = [], ramps = [];
const rel = () => +((Date.now() - t0 - tReady) / 1000).toFixed(2);
const mark = (name) => { scenes.push({ at: rel(), name }); console.log('scene', rel(), name); };
const card = async (c, hold) => { await page.evaluate((c) => demo.card(c), c); await sleep(hold); };
const cardOff = async (ms = 750) => { await page.evaluate(() => demo.cardOff()); await sleep(ms); };
// a target below the fold is scrolled smoothly into view first, as a person would
const center = async (sel) => {
  const off = await frame.evaluate((sel) => { const e = document.querySelector(sel); if (!e) return false; const r = e.getBoundingClientRect(); return r.top < 60 || r.bottom > innerHeight - 40; }, sel).catch(() => false);
  if (off) { await frame.evaluate((sel) => document.querySelector(sel).scrollIntoView({ behavior: 'smooth', block: 'center' }), sel); await sleep(900); }
  const b = await frame.locator(sel).first().boundingBox(); if (!b) throw new Error('no box ' + sel);
  return { x: b.x + b.width / 2, y: b.y + b.height / 2, w: b.width, h: b.height, left: b.x, top: b.y };
};
const glideTo = async (p, ms = 700) => { await page.evaluate(([x, y, ms]) => demo.moveTo(x, y, ms), [p.x, p.y, ms]); await page.mouse.move(p.x, p.y, { steps: 18 }); await sleep(ms + 60); };
const glide = async (sel, ms = 700) => { const p = await center(sel); await glideTo(p, ms); return p; };
const press = async (p) => { await page.evaluate(([x, y]) => demo.click(x, y), [p.x, p.y]); await page.mouse.down(); await sleep(80); await page.mouse.up(); };
const tap = async (sel, ms = 650) => { const p = await glide(sel, ms); await press(p); return p; };
const zoomOn = async (p, s, ms = 900) => { await page.evaluate(([x, y, s, ms]) => demo.zoom(x, y, s, ms), [p.x, p.y, s, ms]); await sleep(ms + 60); };
const zoomOut = async (ms = 900) => { await page.evaluate((ms) => demo.zoom(0, 0, 1, ms), ms); await sleep(ms + 60); };
const until = async (fn, maxMs, every = 500) => { const s = Date.now(); while (Date.now() - s < maxMs) { if (await frame.evaluate(fn).catch(() => false)) return true; await sleep(every); } return false; };
const scrollTo = async (sel, block = 'start', wait = 1400) => { await frame.evaluate(([sel, block]) => document.querySelector(sel).scrollIntoView({ behavior: 'smooth', block }), [sel, block]); await sleep(wait); };

// ---------- the film ----------
await sleep(400);
mark('open');
await card({ brand: true, line: COPY.open }, 4200);
mark('promise');
await card({ title: COPY.promise }, 3000);

await page.evaluate((src) => demo.load(src), ORIGIN + '/site/');
await page.waitForFunction(() => document.getElementById('app').contentDocument?.readyState === 'complete', null, { timeout: 30000 });
frame = page.frames().find((f) => f !== page.mainFrame() && f.url().includes('/site/'));
await frame.waitForSelector('#intro:not([hidden])', { timeout: 15000 });
await page.evaluate(() => demo.rise());
await cardOff(900);
mark('intro');

// the three-slide explainer opens by itself after the intro
await until(() => !document.getElementById('howto').hidden, 12000, 150);
mark('explainer');
await glideTo({ x: 1500, y: 760 }, 900);
await sleep(3600);
// the slides also advance by themselves, so click Next only while it is there
for (let i = 0; i < 2; i++) {
  if (await frame.isVisible('#slideNext')) await tap('#slideNext');
  await sleep(3800);
}
await frame.waitForSelector('#howtoClose:not([hidden])', { timeout: 20000 });
await tap('#howtoClose');
await sleep(800);

// courses
mark('courses');
await card({ title: COPY.courses }, 2600);
await cardOff();
const chip = await glide('#courseChips .course-chip button', 800);
await press(chip);
await sleep(900);
await glide('.slider[data-key="length"]', 800);
await sleep(900);
await tap('.screen[data-screen="1"] [data-go="2"]');
await sleep(1200);

mark('unsure');
const idk = await glide('.slider[data-key="finishAlt"] .idk', 800);
await zoomOn({ x: idk.x - 260, y: idk.y + 60 }, 1.4, 1000);
await press(await center('.slider[data-key="finishAlt"] .idk'));
await sleep(2600);
await press(await center('.slider[data-key="finishAlt"] .idk'));
await sleep(900);
await zoomOut(900);

const nameBox = await tap('#courseName');
await zoomOn({ x: nameBox.x + 120, y: nameBox.y + 20 }, 1.4, 900);
await frame.locator('#courseName').pressSequentially('Birds of Prey', { delay: 85 });
await sleep(400);
await tap('#saveCourse');
await sleep(2200);
await zoomOut(900);
await tap('.screen[data-screen="2"] [data-go="3"]');
await sleep(1100);

// one click loads the real race
mark('demo');
await card({ title: COPY.demo }, 2600);
await cardOff();
const demoP = await glide('#demoBtn', 900);
await zoomOn({ x: demoP.x + 120, y: demoP.y }, 1.36, 900);
await press(demoP);
await sleep(1600);
await zoomOut(900);
mark('analyse');
const tA = rel();
await frame.waitForSelector('#results:not([hidden])', { timeout: 30 * 60 * 1000 });
const tB = rel();
mark('results');
ramps.push({ from: tA + 2.5, to: tB - 1.2, target: 8 });
await sleep(1500);

// the AI finds both racers and the tracker follows them, in the background
await card({ title: COPY.ai }, 2600);
await cardOff();
await until(() => !document.getElementById('aiFooter').hidden, 15000, 200);
mark('tracking');
const tC = rel();
await glideTo({ x: 960, y: 1010 }, 900);
await until(() => document.getElementById('aiFooter').hidden, 30 * 60 * 1000, 500);
const tD = rel();
mark('tracked');
ramps.push({ from: tC + 3, to: tD - 0.6, target: 9 });

// side by side: scrub to a camera, half speed, zoom on the lines on the snow
await card({ title: COPY.pair }, 2600);
await cardOff();
const strip = await center('#strip');
const Lm = await frame.evaluate(() => Number(document.getElementById('at').max));
const at = (m) => ({ x: strip.left + 10 + ((strip.w - 20) * m) / Lm, y: strip.y });
const cur = await frame.evaluate(() => Number(document.getElementById('at').value));
await glideTo(at(cur), 800);
await page.mouse.down();
const TARGET = Number(process.env.SCRUB_TO || 530);
for (let m = cur; Math.abs(m - TARGET) > 8; m += Math.sign(TARGET - m) * Math.max(8, Math.abs(TARGET - m) / 9)) {
  const p = at(m); await page.evaluate(([x, y]) => demo.moveTo(x, y, 70), [p.x, p.y]); await page.mouse.move(p.x, p.y, { steps: 2 }); await sleep(70);
}
const pT = at(TARGET); await page.mouse.move(pT.x, pT.y); await page.mouse.up();
mark('scrub');
await sleep(1000);
await tap('.rate button[data-rate="0.5"]');
await sleep(400);
await tap('#play');
mark('play');
const pair = await center('.pair');
await zoomOn({ x: pair.x, y: pair.y + 20 }, 1.36, 1100);
await sleep(9000);
await zoomOut(1000);
await tap('#play');
await sleep(700);

// where the race was won
await card({ title: COPY.won }, 2400);
await cardOff();
mark('won');
await scrollTo('.gapnow', 'center', 1600);
await sleep(1800);
await scrollTo('#summary', 'center', 1600);
const sum = await center('#summary');
await zoomOn({ x: sum.x, y: sum.y }, 1.36, 1000);
await sleep(3800);
await zoomOut(900);

// every stat, one tap: the whole run for each racer, then the clip on screen
await card({ title: COPY.stats }, 2400);
await cardOff();
mark('stats');
await frame.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
await sleep(1200);
await tap('#statsToggle');
await sleep(900);
const st = await center('#stats');
await zoomOn({ x: st.x, y: st.top + 230 }, 1.36, 1000);
await sleep(3400);
await press(await center('#statsWho button.b'));
await sleep(2600);
await press(await center('#statsWho button.a'));
await sleep(500);
await press(await center('#statsScope [data-scope="clip"]'));
await sleep(3400);
await zoomOut(900);
await tap('#statsToggle');
await sleep(800);

// how it works, on Cloudflare
await card({ title: COPY.cloudflare, cloudflare: true }, 2600);
await cardOff();
mark('how');
await scrollTo('.how', 'start', 1600);
await zoomOn({ x: 960, y: 420 }, 1.42, 1000);
await sleep(1400);
for (let i = 0; i < 7; i++) { await frame.evaluate(() => window.scrollBy({ top: 150, behavior: 'smooth' })); await sleep(1500); }
await zoomOut(900);
await sleep(500);

// dark mode, play a moment more
await frame.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
await sleep(1400);
await tap('#themeToggle');
mark('dark');
await sleep(1400);
await tap('#play');
await sleep(4500);
await tap('#play');
await sleep(600);

mark('end');
await card({ brand: true, line: COPY.open, small: `alpine-race-telemetry.pages.dev   ·   ${COPY.maker}` }, 4800);
const tEnd = Date.now() - t0;

const video = page.video();
await ctx.close();
srv.close();
const webm = await video.path();
const keep = path.join(OUT, 'kineticus-keynote.webm');
if (existsSync(keep)) renameSync(keep, keep + '.prev');
renameSync(webm, keep);
const duration = (tEnd - tReady) / 1000;
writeFileSync(path.join(OUT, 'keynote-scenes.json'), JSON.stringify({ trimSec: +(tReady / 1000).toFixed(2), durationSec: +duration.toFixed(2), ramps, scenes }, null, 2));
const total = aiCalls.reduce((a, c) => a + (c.costUsd || 0), 0);
writeFileSync(path.join(OUT, 'ai-cost.json'), JSON.stringify({ calls: aiCalls.length, totalUsd: +total.toFixed(4), images: aiCalls.reduce((a, c) => a + c.images, 0), fallbacks: aiCalls.filter((c) => c.fallback).length, aiCalls }, null, 2));
console.log('AI', aiCalls.length, 'calls', total.toFixed(4), 'USD');

// ---------- render: trim, squeeze each wait to its target length, 30 fps H.264 ----------
const segs = [];
let tcur = 0;
for (const r of ramps.filter((r) => r.to - r.from > r.target).sort((a, b) => a.from - b.from)) {
  if (r.from > tcur) segs.push({ from: tcur, to: r.from, speed: 1 });
  segs.push({ ...r, speed: (r.to - r.from) / r.target }); tcur = r.to;
}
segs.push({ from: tcur, to: duration, speed: 1 });
const parts = segs.map((g, i) => `[0:v]trim=start=${g.from.toFixed(3)}:end=${g.to.toFixed(3)},setpts=(PTS-STARTPTS)/${g.speed.toFixed(4)}[v${i}]`);
const graph = `${parts.join(';')};${segs.map((_, i) => `[v${i}]`).join('')}concat=n=${segs.length}:v=1:a=0,fps=30,format=yuv420p[out]`;
const mp4 = path.join(OUT, 'kineticus-keynote.mp4');
execFileSync(FFMPEG, ['-y', '-v', 'error', '-ss', (tReady / 1000).toFixed(3), '-i', keep, '-filter_complex', graph, '-map', '[out]',
  '-c:v', 'libx264', '-preset', 'slow', '-crf', '18', '-movflags', '+faststart', mp4], { stdio: 'inherit' });
console.log('DONE', mp4, JSON.stringify(segs.map((g) => ({ from: +g.from.toFixed(1), to: +g.to.toFixed(1), speed: +g.speed.toFixed(2) }))));
