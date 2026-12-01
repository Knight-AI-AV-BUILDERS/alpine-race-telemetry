import { parseClipName, readTimecode, surveyClip } from './lib/media.js';
import { analyse, CAL } from './lib/analysis.js';
import { resultsCsv } from './lib/results.js';
import { compare, coachingSummary, timeAtDistance } from './lib/summary.js';
import { parseGpsCsv, detectClockOffset, scoreAgainstGps } from './lib/gps.js';
import { trackClip } from './lib/track.js';
import { prepareTrail, drawTrail, contentRect, videoClock } from './lib/trail.js';

const $ = (id) => document.getElementById(id);
const clips = [];   // { file, athlete, pos, cell, clock, survey }
const gps = {};     // code -> parsed GPS (optional)
let result = null, rows = [], A = null, B = null, playing = false, activeA = null, activeB = null;
let here = { d: 0, uA: NaN };   // current course point when athlete A has no footage there
const clockA = videoClock($('vidA')), clockB = videoClock($('vidB'));

// ---------- following the athletes (Claude finds them, the tracker follows every frame) ----------
const trackQueue = [];
let trackLanes = 0, aiState = null;
function wantTracks(codes, first = []) {
  const fresh = (c) => c && c.survey && !c.track && !c.trackJob;
  for (const c of first.filter(fresh).reverse()) { c.trackJob = true; trackQueue.unshift(c); }
  for (const code of codes) for (const c of clipsOf(code).filter(fresh)) { c.trackJob = true; trackQueue.push(c); }
  pumpTracks();
}
function pumpTracks() {
  while (trackLanes < 2 && trackQueue.length) {
    const c = trackQueue.shift();
    trackLanes++;
    showTracking();
    trackClip(c.file, c.survey, { hint: 'a downhill ski racer' })
      .then((t) => { c.track = t; c.trail = prepareTrail(t); if (t.ai) aiState = t.ai.used ? 'on' : t.ai.reason; })
      .catch(() => { c.track = null; })
      .finally(() => { trackLanes--; showTracking(); pumpTracks(); if (!playing) update(); });
  }
}
function showTracking() {
  const busy = trackLanes > 0 || trackQueue.length > 0, plain = aiState && aiState !== 'on';
  $('aiFooter').hidden = !busy;
  $('trackStatus').textContent = busy
    ? (plain ? `Following the racers with the built-in tracker. ${aiState}.` : 'Following the racers frame by frame.')
    : (plain ? `Racers followed with the built-in tracker. ${aiState}.` : '');
}

// ---------- slider + box controls ----------
const sliders = {};
for (const el of document.querySelectorAll('.slider[data-key]')) {
  const key = el.dataset.key, unit = el.dataset.unit;
  const box = document.createElement('div'); box.className = 'box';
  const num = document.createElement('input');
  Object.assign(num, { type: 'number', id: key, min: el.dataset.min, max: el.dataset.max, step: el.dataset.step, value: el.dataset.value });
  const u = document.createElement('span'); u.textContent = unit;
  box.append(num, u);
  const range = document.createElement('input');
  Object.assign(range, { type: 'range', min: el.dataset.min, max: el.dataset.max, step: el.dataset.step, value: el.dataset.value });
  range.setAttribute('aria-label', el.querySelector('label').textContent);
  el.append(box, range);
  const paint = () => { const p = ((range.value - range.min) / (range.max - range.min)) * 100; range.style.setProperty('--pct', `${p}%`); };
  const s = { num, range, listeners: [], get: () => Number(num.value),
    set(v, quiet = false) { num.value = v; range.value = v; paint(); if (!quiet) s.listeners.forEach((f) => f(Number(v))); },
    setMax(m) { num.max = m; range.max = m; paint(); } };
  range.addEventListener('input', () => s.set(range.value));
  num.addEventListener('input', () => { if (num.value !== '' && Number.isFinite(Number(num.value))) { range.value = num.value; paint(); s.listeners.forEach((f) => f(Number(num.value))); } });
  paint();
  sliders[key] = s;
}
const showDerived = () => {
  const L = sliders.length.get(), drop = sliders.startAlt.get() - sliders.finishAlt.get();
  $('derived').textContent = drop > 0 && L > 0 ? `Vertical drop ${drop.toLocaleString('en-US')} m, average gradient ${((100 * drop) / L).toFixed(0)}%` : 'The start must be higher than the finish.';
};
['length', 'startAlt', 'finishAlt'].forEach((k) => sliders[k].listeners.push(showDerived));
showDerived();

// ---------- clips ----------
function addFiles(list) {
  for (const file of list) {
    const p = parseClipName(file.name);
    if (!p || clips.some((c) => c.file.name === file.name)) continue;
    clips.push({ file, ...p });
  }
  clips.sort((a, b) => a.athlete.localeCompare(b.athlete) || a.pos - b.pos);
  drawMatrix();
  const n = new Set(clips.map((c) => c.athlete)).size;
  $('run').disabled = n < 1;
  $('status').textContent = clips.length ? `${clips.length} clips from ${n} athlete${n === 1 ? '' : 's'}.` : 'No clips named ATHLETE_..._POSn.mp4 were found.';
}

function drawMatrix() {
  const m = $('matrix'), athletes = [...new Set(clips.map((c) => c.athlete))], cams = [...new Set(clips.map((c) => c.pos))].sort((a, b) => a - b);
  m.hidden = clips.length === 0;
  m.style.setProperty('--cams', cams.length);
  const head = document.createElement('div'); head.className = 'row';
  head.append(Object.assign(document.createElement('span'), { className: 'head' }), ...cams.map((p) => Object.assign(document.createElement('span'), { className: 'head', textContent: `POS${p}` })));
  const body = athletes.map((code) => {
    const r = document.createElement('div'); r.className = 'row';
    r.append(Object.assign(document.createElement('span'), { className: 'name', textContent: code }));
    for (const p of cams) {
      const c = clips.find((x) => x.athlete === code && x.pos === p), cell = document.createElement('span');
      cell.className = 'cell';
      cell.append(Object.assign(document.createElement('i'), { className: 'fill' }), document.createElement('span'));
      cell.lastChild.textContent = c ? (c.survey ? '✓' : '·') : '';
      if (c) { c.cell = cell; cell.title = c.file.name; if (c.survey) cell.classList.add('done'); } else cell.title = 'No clip';
      r.append(cell);
    }
    return r;
  });
  m.replaceChildren(head, ...body);
}
const cellState = (c, text, frac = null, cls = null) => {
  if (!c.cell) return;
  c.cell.lastChild.textContent = text;
  c.cell.firstChild.style.width = frac === null ? '0' : `${Math.round(frac * 100)}%`;
  c.cell.classList.toggle('done', cls === 'done');
  c.cell.classList.toggle('error', cls === 'error');
};

$('files').addEventListener('change', (e) => addFiles(e.target.files));
$('drop').addEventListener('dragover', (e) => { e.preventDefault(); $('drop').classList.add('over'); });
$('drop').addEventListener('dragleave', () => $('drop').classList.remove('over'));
$('drop').addEventListener('drop', (e) => { e.preventDefault(); $('drop').classList.remove('over'); addFiles(e.dataTransfer.files); });
$('gpsFiles').addEventListener('change', async (e) => {
  for (const f of e.target.files) {
    try { const g = parseGpsCsv(await f.text()); if (g.code) gps[g.code] = g; } catch (err) { $('status').textContent = `${f.name}: ${err.message}`; return; }
  }
  $('status').textContent = `GPS for ${Object.keys(gps).join(', ')} will be used to check the clock and the accuracy.`;
});

// ---------- analysis ----------
$('run').addEventListener('click', async () => {
  $('run').disabled = true;
  const cal = { ...CAL, clockOffsetS: sliders.offset.get() };
  const total = clips.length * 2;
  let done = 0;
  const tickMeter = () => { $('meterFill').style.width = `${Math.round((100 * done) / total)}%`; };
  try {
    for (const c of clips) {
      if (!c.clock) { cellState(c, 'TC'); c.clock = await readTimecode(c.file); }
      done++; tickMeter();
    }
    const queue = clips.filter((c) => !c.survey);
    done += clips.length - queue.length; tickMeter();
    const lanes = Math.max(1, Math.min(3, Math.floor((navigator.hardwareConcurrency || 4) / 2)));
    await Promise.all(Array.from({ length: lanes }, async () => {
      while (queue.length) {
        const c = queue.shift();
        try {
          c.survey = await surveyClip(c.file, { onProgress: (t) => cellState(c, `${Math.round(t)} s`, Math.min(1, t / 30)) });
          cellState(c, '✓', null, 'done');
        } catch (err) { cellState(c, '!', null, 'error'); if (c.cell) c.cell.title = `${c.file.name}: ${err.message}`; }
        done++; tickMeter();
        $('status').textContent = `Camera motion: ${done - clips.length} of ${clips.length} clips.`;
      }
    }));
    const athletes = {};
    for (const c of clips.filter((x) => x.survey)) (athletes[c.athlete] ||= []).push({ pos: c.pos, clock: c.clock, survey: c.survey });
    const course = { length: sliders.length.get(), startAltitude: sliders.startAlt.get(), finishAltitude: sliders.finishAlt.get() };
    result = analyse(athletes, course, { cal });
    const withGps = Object.fromEntries(Object.entries(gps).filter(([c]) => result.athletes[c]));
    let clockNote = '';
    if (Object.keys(withGps).length) {
      const det = detectClockOffset(result, withGps, cal.clockOffsetS);
      if (Number.isFinite(det.offset)) {
        cal.clockOffsetS = Math.round(det.offset * 1000) / 1000;
        sliders.offset.set(cal.clockOffsetS, true);
        result = analyse(athletes, course, { cal });
        clockNote = `Timecode clock offset measured from ${det.samples} start and finish times: ${cal.clockOffsetS.toFixed(3)} s, applied.`;
      }
    }
    result.course = course; result.cal = cal;
    showGpsCheck(withGps, clockNote);
    showResults();
    $('status').textContent = 'Done. Drag the course slider or press Play.';
  } catch (err) {
    $('status').textContent = `Could not analyse the clips: ${err.message}`;
  } finally { $('run').disabled = false; }
});

function showGpsCheck(withGps, note) {
  const codes = Object.keys(withGps);
  $('gpsCheck').hidden = codes.length === 0;
  if (!codes.length) return;
  $('gpsClock').textContent = note;
  const td = (t) => Object.assign(document.createElement('td'), { textContent: t });
  $('gpsTable').tBodies[0].replaceChildren(...codes.map((c) => {
    const s = scoreAgainstGps(result.athletes[c], withGps[c]), tr = document.createElement('tr');
    tr.append(td(c), td(`${s.speedMae.toFixed(1)} km/h`), td(`${s.distanceMae.toFixed(0)} m`), td(`${s.startError >= 0 ? '+' : ''}${s.startError.toFixed(2)} s`));
    return tr;
  }));
}

// ---------- results ----------
function chips(container, codes, current, onPick) {
  container.replaceChildren(...codes.map((c) => {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = c; b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(c === current));
    b.addEventListener('click', () => onPick(c));
    return b;
  }));
}

function showResults() {
  const codes = Object.keys(result.athletes);
  A = codes.includes(A) ? A : codes[0];
  B = codes.includes(B) && B !== A ? B : codes[Math.min(1, codes.length - 1)];
  sliders.at.setMax(Math.round(result.course.length));
  $('downloads').replaceChildren(...codes.map((c) => {
    const url = URL.createObjectURL(new Blob([resultsCsv(c, result.athletes[c], { clockOffsetS: result.cal.clockOffsetS })], { type: 'text/csv' }));
    return Object.assign(document.createElement('a'), { href: url, download: `${c}_results.csv`, textContent: `${c}_results.csv` });
  }));
  $('results').hidden = false;
  refresh();
}

const clipsOf = (code) => clips.filter((c) => c.athlete === code && c.survey);
const utcOf = (c, media) => c.clock.intercept + c.clock.slope * media - result.cal.clockOffsetS;
const mediaOf = (c, utc) => (utc + result.cal.clockOffsetS - c.clock.intercept) / c.clock.slope;
const spanOf = (c) => { const s = c.survey.series; return [utcOf(c, s[0].t), utcOf(c, s[s.length - 1].t)]; };
const margin = (c, u) => Math.min(u - spanOf(c)[0], spanOf(c)[1] - u);
function clipCovering(code, u, prefer) {
  const cs = clipsOf(code).filter((c) => margin(c, u) >= 0);
  return cs.find((c) => prefer && c.pos === prefer.pos) || cs.sort((x, y) => margin(y, u) - margin(x, u))[0] || null;
}
function load(video, c) {
  if (video.dataset.name === (c ? c.file.name : '')) return;
  if (video.src) URL.revokeObjectURL(video.src);
  video.src = c ? URL.createObjectURL(c.file) : '';
  video.dataset.name = c ? c.file.name : '';
}

function refresh() {
  const codes = Object.keys(result.athletes);
  chips($('athA'), codes, A, (c) => { A = c; if (B === A) B = codes.find((x) => x !== A) || A; refresh(); });
  chips($('athB'), codes, B, (c) => { B = c; refresh(); });
  rows = compare(result.athletes[A], result.athletes[B], result.course.length);
  const edges = [0, ...result.points.slice(1, -1), result.course.length];
  $('summary').replaceChildren(...coachingSummary(A, B, rows, edges).map((t) => Object.assign(document.createElement('li'), { textContent: t })));
  const a = result.athletes[A], first = a.passages.slice(1, -1).find(Number.isFinite);
  seekTo(Number.isFinite(first) ? a.distance(first) : 0);
  wantTracks([A, B], [activeA, activeB]);
}

// Move both athletes to course point d (metres).
function seekTo(d) {
  const a = result.athletes[A], uA = timeAtDistance(a, Math.max(1, d));
  if (!Number.isFinite(uA)) return;
  activeA = clipCovering(A, uA, activeA);
  here = { d, uA };
  load($('vidA'), activeA);
  if (activeA) {
    const v = $('vidA'), t = Math.max(0, mediaOf(activeA, uA));
    if (v.readyState >= 1) v.currentTime = t; else v.addEventListener('loadedmetadata', () => { v.currentTime = t; }, { once: true });
  }
  update(d, uA);
}
sliders.at.listeners.push((d) => { pause(); seekTo(d); });

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

function update(dHint = null, uHint = null) {
  if (!result) return;
  const a = result.athletes[A], b = result.athletes[B];
  const uA = uHint ?? (activeA ? utcOf(activeA, $('vidA').currentTime) : here.uA);
  const d = dHint ?? (activeA ? a.distance(uA) : here.d);
  if (!Number.isFinite(d)) return;
  sliders.at.set(Math.round(d), true);
  const uB = timeAtDistance(b, d);
  let gap = NaN;
  if (Number.isFinite(uB)) {
    activeB = clipCovering(B, uB, activeA) || null;
    load($('vidB'), activeB);
    const vb = $('vidB');
    if (activeB && vb.readyState >= 1) {
      const want = mediaOf(activeB, uB);
      if (Math.abs(vb.currentTime - want) > (playing ? 0.15 : 0.02)) vb.currentTime = want;
      if (playing && vb.paused) vb.play();
    }
    gap = (uB - b.start) - (uA - a.start);
  }
  $('capA').textContent = activeA ? `${A}, camera POS${activeA.pos}` : `${A}: no footage at ${Math.round(d)} m`;
  $('capB').textContent = activeB ? `${B}, camera POS${activeB.pos}` : `${B}: no footage at ${Math.round(d)} m`;
  $('gapLead').textContent = !Number.isFinite(gap) ? '' : Math.abs(gap) < 0.005 ? 'Level' : `${gap > 0 ? A : B} ahead by`;
  $('gapValue').textContent = Number.isFinite(gap) ? `${Math.abs(gap).toFixed(2)} s` : '-';
  $('gapValue').style.color = !Number.isFinite(gap) || Math.abs(gap) < 0.005 ? css('--ink') : gap > 0 ? css('--a') : css('--b');
  $('gapWhere').textContent = `at ${Math.round(d).toLocaleString('en-US')} m`;
  overlay($('ovA'), A, a, uA, css('--a'), activeA, $('vidA'), clockA);
  overlay($('ovB'), B, b, uB, css('--b'), activeB, $('vidB'), clockB);
  // where B is at the same race time as A: the gap shown as a distance on the course
  drawStrip(d, b.distance(b.start + (uA - a.start)));
  drawChart(d);
}

function overlay(canvas, code, a, u, col, clip, video, clock) {
  const s = devicePixelRatio, w = (canvas.width = canvas.clientWidth * s), h = (canvas.height = canvas.clientHeight * s);
  const g = canvas.getContext('2d'); g.clearRect(0, 0, w, h);
  if (!Number.isFinite(u)) return;
  const v = a.speed(u) * 3.6, d = a.distance(u), conf = a.confidence(u);
  if (!Number.isFinite(v)) return;
  const num = css('--num');
  if (clip && clip.trail && video.readyState >= 2)
    drawTrail(g, contentRect(video, w, h), clip.trail, clock(), { color: col, scale: s, label: { text: `${code}  ${v.toFixed(0)} km/h`, font: `600 ${13 * s}px ${num}` } });
  g.fillStyle = 'rgba(20,34,49,0.8)'; g.fillRect(12 * s, h - 74 * s, 380 * s, 62 * s);
  g.fillStyle = col; g.fillRect(12 * s, h - 74 * s, 6 * s, 62 * s);
  g.fillStyle = '#fff'; g.font = `600 ${15 * s}px ${num}`; g.fillText(code, 28 * s, h - 52 * s);
  g.font = `600 ${26 * s}px ${num}`;
  g.fillText(`${v.toFixed(0)} km/h   ${(u - a.start).toFixed(2)} s   ${d.toFixed(0)} m`, 28 * s, h - 22 * s);
  g.font = `${12 * s}px ${num}`; g.fillStyle = conf > 0.6 ? '#bfe7cf' : '#ffd79a';
  g.fillText(conf > 0.6 ? 'near a camera passage' : 'interpolated', 240 * s, h - 52 * s);
}

function drawStrip(d, dB) {
  const W = Math.max(200, $('strip').clientWidth || 1000), L = result.course.length, x = (m) => (W * m) / L;
  $('strip').setAttribute('viewBox', `0 0 ${W} 64`);
  const flags = result.points.slice(1, -1).map((p, i) => `<line x1="${x(p)}" x2="${x(p)}" y1="12" y2="40" stroke="#5b6b7a" stroke-width="1.5"/><path d="M${x(p)} 12 l12 4 l-12 4z" fill="#5b6b7a"/>${W >= 520 ? `<text x="${x(p) + 3}" y="58" font-size="12" font-family="${css('--num')}" fill="#5b6b7a">POS${result.pointPos[i]}</text>` : ''}`).join('');
  const marker = (m, col) => (Number.isFinite(m) ? `<circle cx="${x(Math.max(0, Math.min(L, m)))}" cy="30" r="7" fill="${col}" stroke="#fff" stroke-width="2"/>` : '');
  $('strip').innerHTML = `<rect x="0" y="27" width="${W}" height="6" rx="3" fill="#e6ecf2"/><rect x="0" y="27" width="${x(d)}" height="6" rx="3" fill="#142231"/>${flags}${marker(dB, css('--b'))}${marker(d, css('--a'))}`;
}

function drawChart(cursor = null) {
  const svg = $('chart'), W = 900, H = 220, L = result.course.length, pad = 44;
  const x = (d) => pad + ((W - 2 * pad) * d) / L;
  const vmax = Math.max(60, ...rows.map((r) => Math.max(r.va, r.vb))) * 1.05;
  const gmax = Math.max(0.2, ...rows.map((r) => Math.abs(r.gap))) * 1.1;
  const ys = (v) => 12 + 110 * (1 - v / vmax), yg = (g) => 175 - (35 * g) / gmax;
  const path = (key, y) => rows.map((r, i) => `${i ? 'L' : 'M'}${x(r.d).toFixed(1)},${y(r[key]).toFixed(1)}`).join('');
  const unseen = rows.filter((r) => !r.seen).map((r) => `<rect x="${x(r.d - 5)}" y="8" width="${(x(10) - pad).toFixed(2)}" height="${H - 30}" fill="#eef2f6"/>`).join('');
  const gapFill = rows.length ? `M${x(rows[0].d)},${yg(0)} ${path('gap', yg).replace(/^M/, 'L')} L${x(rows[rows.length - 1].d)},${yg(0)} Z` : '';
  svg.innerHTML = `${unseen}
    ${[50, 100].filter((v) => v < vmax).map((v) => `<line x1="${pad}" x2="${W - pad}" y1="${ys(v)}" y2="${ys(v)}" stroke="#e1e7ee"/><text x="${pad - 6}" y="${ys(v) + 4}" font-size="11" fill="#5b6b7a" text-anchor="end">${v}</text>`).join('')}
    <text x="${pad - 6}" y="${ys(0) + 4}" font-size="11" fill="#5b6b7a" text-anchor="end">km/h</text>
    <path d="${path('va', ys)}" fill="none" stroke="${css('--a')}" stroke-width="2.2"/><path d="${path('vb', ys)}" fill="none" stroke="${css('--b')}" stroke-width="2.2"/>
    <line x1="${pad}" x2="${W - pad}" y1="${yg(0)}" y2="${yg(0)}" stroke="#c9d3dd"/>
    <path d="${gapFill}" fill="#142231" opacity="0.12"/><path d="${path('gap', yg)}" fill="none" stroke="#142231" stroke-width="1.8"/>
    <text x="${pad - 6}" y="${yg(gmax / 1.1) + 4}" font-size="11" fill="${css('--a')}" text-anchor="end">+${(gmax / 1.1).toFixed(1)} s</text>
    <text x="${pad - 6}" y="${yg(-gmax / 1.1) + 4}" font-size="11" fill="${css('--b')}" text-anchor="end">-${(gmax / 1.1).toFixed(1)} s</text>
    <text x="${pad}" y="${H - 4}" font-size="11" fill="#5b6b7a">0 m</text><text x="${W - pad}" y="${H - 4}" font-size="11" fill="#5b6b7a" text-anchor="end">${Math.round(L).toLocaleString('en-US')} m</text>
    ${cursor !== null ? `<line x1="${x(cursor)}" x2="${x(cursor)}" y1="8" y2="${H - 20}" stroke="#142231" stroke-dasharray="3 3"/>` : ''}`;
}
$('chart').addEventListener('click', (e) => {
  if (!result) return;
  const r = $('chart').getBoundingClientRect(), pad = (44 / 900) * r.width;
  const d = ((e.clientX - r.left - pad) / (r.width - 2 * pad)) * result.course.length;
  pause(); seekTo(Math.max(0, Math.min(result.course.length, d)));
});

// ---------- playback ----------
let rate = 1;
function loop() { if (!playing) return; update(); requestAnimationFrame(loop); }
function play() {
  if (!activeA) {
    // no footage of A here: start from the next camera that has some
    const next = clipsOf(A).filter((c) => spanOf(c)[1] > here.uA).sort((x, y) => spanOf(x)[0] - spanOf(y)[0])[0];
    if (!next) return;
    seekTo(result.athletes[A].distance(Math.max(here.uA, spanOf(next)[0] + 0.05)));
    if (!activeA) return;
  }
  playing = true; $('play').textContent = 'Pause'; $('play').setAttribute('aria-label', 'Pause');
  $('vidA').playbackRate = rate; $('vidB').playbackRate = rate;
  $('vidA').play(); if (activeB) $('vidB').play();
  requestAnimationFrame(loop);
}
function pause() {
  playing = false; $('play').textContent = 'Play'; $('play').setAttribute('aria-label', 'Play');
  $('vidA').pause(); $('vidB').pause();
}
$('play').addEventListener('click', () => (playing ? pause() : play()));
$('vidA').addEventListener('seeked', () => { if (!playing) update(); });
$('vidB').addEventListener('seeked', () => { if (!playing) update(); });
$('vidA').addEventListener('ended', () => {
  // carry on with the next camera that covers the rest of A's run
  const u = utcOf(activeA, $('vidA').currentTime) + 0.05;
  const next = clipsOf(A).filter((c) => spanOf(c)[1] > u).sort((x, y) => spanOf(x)[0] - spanOf(y)[0])[0];
  if (!next || !playing) { pause(); return; }
  activeA = next; load($('vidA'), next);
  $('vidA').addEventListener('loadedmetadata', () => { $('vidA').currentTime = Math.max(0, mediaOf(next, Math.max(u, spanOf(next)[0]))); $('vidA').play(); }, { once: true });
});
for (const b of document.querySelectorAll('.rate button')) {
  b.addEventListener('click', () => {
    rate = Number(b.dataset.rate);
    document.querySelectorAll('.rate button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    $('vidA').playbackRate = rate; $('vidB').playbackRate = rate;
  });
}
addEventListener('keydown', (e) => {
  if (!result || e.target.matches('input')) return;
  if (e.key === ' ') { e.preventDefault(); if (playing) pause(); else play(); }
  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { pause(); seekTo(sliders.at.get() + (e.key === 'ArrowRight' ? 10 : -10)); }
});
