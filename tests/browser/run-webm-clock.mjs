// Run with FFmpeg (FFMPEG_PATH), Chrome and playwright-core (PLAYWRIGHT_CORE).
// Usage: node tests/browser/run-webm-clock.mjs <fixture output directory>
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createReadStream, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeLtc } from '../ltc-fixture.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dir = path.resolve(process.argv[2]);
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
const csp = readFileSync(path.join(root, 'site/_headers'), 'utf8').match(/Content-Security-Policy: (.+)/)[1].trim();
mkdirSync(dir, { recursive: true });

const audio = encodeLtc(Array.from({ length: 150 }, (_, i) => [10, 11, 12 + Math.floor(i / 25), i % 25]));
function pcm(name, reverse = false) {
  const data = Buffer.alloc(audio.length * 8);
  for (const [i, sample] of audio.entries()) data.writeFloatLE(sample, i * 8 + (reverse ? 4 : 0));
  writeFileSync(path.join(dir, name + '.raw'), data);
}
pcm('left'); pcm('right', true);

function fixture(name, { codec = 'libvpx-vp9', videoOffset = 0, audioOffset = 0, source = 'left', audioFilter = [] } = {}) {
  const args = ['-hide_banner', '-nostdin', '-v', 'error', '-y',
    '-itsoffset', String(videoOffset), '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=25:duration=6',
    '-itsoffset', String(audioOffset), '-f', 'f32le', '-ar', '48000', '-ac', '2', '-i', path.join(dir, source + '.raw'),
    '-t', '6', '-c:v', codec, '-deadline', 'realtime', '-cpu-used', '6', '-b:v', '380k',
    ...audioFilter, '-c:a', 'libopus', '-b:a', '160k', path.join(dir, name + '.webm')];
  const result = spawnSync(ffmpeg, args, { encoding: 'utf8' });
  assert.equal(result.status, 0, result.error?.message || result.stderr);
}
fixture('control');
fixture('audio-late', { codec: 'libvpx', audioOffset: 0.35 });
fixture('video-late', { videoOffset: 0.2 });
fixture('packet-gap', { audioFilter: ['-af', "aselect='not(between(t,2,2.4))'"] });
fixture('wrong-channel', { source: 'right' });

const server = http.createServer((request, response) => {
  response.setHeader('content-security-policy', csp);
  if (request.url === '/') {
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end('<title>Kineticus WebM clock test</title>');
    return;
  }
  const url = request.url;
  const f = url.startsWith('/site/') ? path.resolve(root, '.' + url)
    : /^\/[\w-]+\.webm$/.test(url) ? path.join(dir, url.slice(1)) : '';
  if (!f || (url.startsWith('/site/') && !f.startsWith(path.join(root, 'site') + path.sep))) {
    response.writeHead(404); response.end(); return;
  }
  try {
    const size = statSync(f).size;
    response.writeHead(200, { 'content-length': size, 'content-type': f.endsWith('.js') ? 'text/javascript' : 'video/webm' });
    createReadStream(f).pipe(response);
  } catch { response.writeHead(404); response.end(); }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
try {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const evidence = await page.evaluate(async () => {
    const { demux, readTimecode, surveyClip } = await import('/site/lib/media.js');
    const load = async (name) => new File([await (await fetch(`/${name}.webm`)).blob()], name + '.webm', { type: 'video/webm' });
    async function firstPlaybackTime(file) {
      const el = document.createElement('video');
      el.src = URL.createObjectURL(file);
      el.muted = true;
      document.body.append(el);
      try {
        return await new Promise((resolve, reject) => {
          el.onerror = () => reject(new Error('Video playback could not decode the fixture.'));
          el.requestVideoFrameCallback((_, frame) => resolve(frame.mediaTime));
        });
      } finally { URL.revokeObjectURL(el.src); el.remove(); }
    }
    const cases = {};
    for (const name of ['control', 'audio-late', 'video-late', 'packet-gap', 'wrong-channel']) {
      const file = await load(name);
      try {
        const clock = await readTimecode(file);
        const video = await demux(file);
        const survey = await surveyClip(file, { width: 160, iters: 20 });
        cases[name] = { offset: clock.intercept, codec: video.config.codec, start: video.start, pictureTime: await firstPlaybackTime(file),
          fps: video.fps, words: clock.words, firstSurveyTime: survey.series[0].t };
      } catch (err) { cases[name] = { error: err.message }; }
    }
    return cases;
  });
  const control = evidence.control, late = evidence['audio-late'], lateVideo = evidence['video-late'];
  for (const c of [control, late, lateVideo]) {
    assert.ok(!c.error, c.error);
    assert.ok(c.words > 120);
    assert.equal(c.fps, 25);
    assert.ok(Math.abs(c.start - c.pictureTime) < 0.001);
    assert.ok(c.firstSurveyTime >= c.start && c.firstSurveyTime < c.start + 0.12);
  }
  assert.ok(Math.abs(control.offset - (10 * 3600 + 11 * 60 + 12)) < 0.004);
  assert.match(late.codec, /^vp8/);
  assert.ok(Math.abs(control.offset - late.offset - 0.35) < 0.003);
  assert.ok(Math.abs(lateVideo.start - 0.2) < 0.003);
  assert.ok(Math.abs(control.offset - lateVideo.offset) < 0.003);
  assert.match(evidence['packet-gap'].error, /discontinuous/i);
  assert.match(evidence['wrong-channel'].error, /left audio channel/i);
  console.log(JSON.stringify(evidence, null, 2));
} finally { await browser.close(); server.close(); }
