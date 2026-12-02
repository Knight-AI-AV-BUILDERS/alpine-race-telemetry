import { parseClipName, readTimecode, surveyClip } from './lib/media.js';
import { analyse, CAL } from './lib/analysis.js';
import { resultsCsv } from './lib/results.js';
import { compare, coachingSummary, timeAtDistance } from './lib/summary.js';
import { parseGpsCsv, detectClockOffset, scoreAgainstGps } from './lib/gps.js';
import { trackClip } from './lib/track.js';
import { runStats, clipStats, splits } from './lib/stats.js';
import { prepareTrail, drawTrail, contentRect, videoClock } from './lib/trail.js';

const $ = (id) => document.getElementById(id);
const clips = [];   // { file, athlete, pos, cell, clock, survey, track, trail }
const gps = {};     // code -> parsed GPS (optional)
let result = null, rows = [], A = null, B = null, playing = false, activeA = null, activeB = null;
let here = { d: 0, uA: NaN };   // current course point when racer A has no footage there
const clockA = videoClock($('vidA')), clockB = videoClock($('vidB'));
const unknown = { length: false, startAlt: false, finishAlt: false };
const heightUnknown = () => unknown.startAlt || unknown.finishAlt;
const TYPICAL_SPEED = 25;      // m/s (90 km/h), a typical Downhill average, when the length is unknown
const TYPICAL_GRADIENT = 0.26; // when the heights are unknown (Beaver Creek: 613 m over 2,349 m)

// ---------- slider + box controls ----------
const sliders = {};
for (const el of document.querySelectorAll('.slider[data-key]')) {
  const key = el.dataset.key, unit = el.dataset.unit;
  const box = document.createElement('div'); box.className = 'box';
  const num = document.createElement('input');
  Object.assign(num, { type: 'number', id: key, min: el.dataset.min, max: el.dataset.max, step: el.dataset.step, value: el.dataset.value, inputMode: 'decimal' });
  const u = document.createElement('span'); u.textContent = unit;
  box.append(num, u);
  const range = document.createElement('input');
  Object.assign(range, { type: 'range', min: el.dataset.min, max: el.dataset.max, step: el.dataset.step, value: el.dataset.value });
  range.setAttribute('aria-label', el.querySelector('label').textContent);
  el.append(box, range);
  if (el.dataset.idk) {
    // each value can be skipped on its own; the note says what Kineticus does instead
    const idk = Object.assign(document.createElement('button'), { type: 'button', className: 'idk', textContent: "I don't know" });
    idk.setAttribute('aria-pressed', 'false');
    const note = Object.assign(document.createElement('p'), { className: 'unknown-note', textContent: el.dataset.idk, hidden: true });
    el.querySelector('label').after(idk);
    el.after(note);
    idk.addEventListener('click', () => setUnknown(key, !unknown[key]));
    el._idk = idk; el._note = note;
  }
  const paint = () => { const p = ((range.value - range.min) / (range.max - range.min)) * 100; range.style.setProperty('--pct', `${p}%`); };
  const s = { el, num, range, listeners: [], get: () => Number(num.value),
    set(v, quiet = false) { num.value = v; range.value = v; paint(); if (!quiet) s.listeners.forEach((f) => f(Number(v))); },
    setMax(m) { num.max = m; range.max = m; paint(); } };
  range.addEventListener('input', () => s.set(range.value));
  num.addEventListener('input', () => { if (num.value !== '' && Number.isFinite(Number(num.value))) { range.value = num.value; paint(); s.listeners.forEach((f) => f(Number(num.value))); } });
  paint();
  sliders[key] = s;
}
const showDerived = () => {
  const L = sliders.length.get(), drop = sliders.startAlt.get() - sliders.finishAlt.get();
  $('derived').textContent = heightUnknown() ? '' : drop > 0 && L > 0
    ? `${drop.toLocaleString('en-US')} m drop${unknown.length ? '' : `, ${((100 * drop) / L).toFixed(0)}% average gradient`}`
    : 'The start must be higher than the finish.';
};
['length', 'startAlt', 'finishAlt'].forEach((k) => sliders[k].listeners.push(showDerived));
showDerived();

// ---------- one question at a time ----------
function go(n) {
  for (const s of document.querySelectorAll('.screen')) s.hidden = s.dataset.screen !== String(n);
  for (const li of document.querySelectorAll('.steps li')) {
    const k = Number(li.dataset.step);
    if (k === n) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
    li.classList.toggle('done', k < n);
  }
  const h = document.querySelector(`.screen[data-screen="${n}"] h1`);
  if (h) { h.tabIndex = -1; h.focus({ preventScroll: true }); }
}
for (const b of document.querySelectorAll('[data-go]')) b.addEventListener('click', () => go(Number(b.dataset.go)));
function setUnknown(key, on) {
  unknown[key] = on;
  const el = sliders[key].el;
  el.classList.toggle('is-unknown', on);
  el._idk.setAttribute('aria-pressed', String(on));
  el._idk.textContent = on ? 'I know it' : "I don't know";
  el._note.hidden = !on;
  showDerived();
}

// ---------- saved courses: Beaver Creek built in, the coach's own kept in this browser ----------
const BUILT_IN = [{ name: 'Beaver Creek', length: 2349, startAlt: 3459, finishAlt: 2846, builtIn: true }];
const store = {
  get() { try { return JSON.parse(localStorage.getItem('kineticus.courses') || '[]'); } catch { return []; } },
  set(list) { try { localStorage.setItem('kineticus.courses', JSON.stringify(list)); return true; } catch { return false; } },
};
function useCourse(c) {
  for (const k of ['length', 'startAlt', 'finishAlt']) {
    const v = c[k];
    if (Number.isFinite(v)) { setUnknown(k, false); sliders[k].set(v); } else setUnknown(k, true);
  }
  if (c.cameras) $('camDist').value = c.cameras;
  drawCourses(c.name);
}
function drawCourses(active = null) {
  const saved = store.get();
  $('courseChips').replaceChildren(...[...BUILT_IN, ...saved].map((c) => {
    const wrap = document.createElement('span'); wrap.className = 'course-chip';
    const b = Object.assign(document.createElement('button'), { type: 'button', textContent: c.name });
    b.setAttribute('aria-pressed', String(c.name === active));
    b.title = [Number.isFinite(c.length) ? `${c.length.toLocaleString('en-US')} m` : null, Number.isFinite(c.startAlt) && Number.isFinite(c.finishAlt) ? `${(c.startAlt - c.finishAlt).toLocaleString('en-US')} m drop` : null].filter(Boolean).join(', ');
    b.addEventListener('click', () => useCourse(c));
    wrap.append(b);
    if (!c.builtIn) {
      const x = Object.assign(document.createElement('button'), { type: 'button', className: 'remove', textContent: '×' });
      x.setAttribute('aria-label', `Remove ${c.name}`);
      x.addEventListener('click', () => { store.set(store.get().filter((s) => s.name !== c.name)); drawCourses(active === c.name ? null : active); });
      wrap.append(x);
    }
    return wrap;
  }));
}
$('saveCourse').addEventListener('click', () => {
  const name = $('courseName').value.trim().slice(0, 40);
  if (!name) { $('saveNote').textContent = 'Give the course a name first.'; $('courseName').focus(); return; }
  const c = { name };
  for (const k of ['length', 'startAlt', 'finishAlt']) if (!unknown[k]) c[k] = sliders[k].get();
  if ($('camDist').value.trim()) c.cameras = $('camDist').value.trim();
  const list = store.get().filter((s) => s.name !== name);
  list.push(c);
  $('saveNote').textContent = store.set(list) ? `Saved. ${name} is now under Your courses on the first step.` : 'This browser would not save it. Private windows often block saving.';
  drawCourses(name);
});
drawCourses('Beaver Creek');
$('backToSetup').addEventListener('click', () => { pause(); $('results').hidden = true; $('onboard').hidden = false; go(3); scrollTo({ top: 0 }); });

// ---------- videos ----------
function addFiles(list) {
  let skipped = 0;
  for (const file of list) {
    const p = parseClipName(file.name);
    if (!p) { skipped++; continue; }
    if (clips.some((c) => c.file.name === file.name)) continue;
    clips.push({ file, ...p });
  }
  clips.sort((a, b) => a.athlete.localeCompare(b.athlete) || a.pos - b.pos);
  drawMatrix();
  const n = new Set(clips.map((c) => c.athlete)).size;
  $('run').disabled = n < 1;
  $('status').textContent = clips.length
    ? `${clips.length} video${clips.length === 1 ? '' : 's'} from ${n} racer${n === 1 ? '' : 's'}.${skipped ? ` ${skipped} file${skipped === 1 ? '' : 's'} skipped: the name must end in _POS and the camera number.` : ''}`
    : 'Kineticus reads the racer and the camera from the file name, so it needs names like ADRSEJ_251203_BEAVERCREEK_DH_GJNKJ2_POS2.MP4.';
}

function drawMatrix() {
  const m = $('matrix'), athletes = [...new Set(clips.map((c) => c.athlete))], cams = [...new Set(clips.map((c) => c.pos))].sort((a, b) => a - b);
  m.hidden = clips.length === 0;
  m.style.setProperty('--cams', cams.length);
  const head = document.createElement('div'); head.className = 'row';
  head.append(Object.assign(document.createElement('span'), { className: 'head', textContent: 'Camera' }), ...cams.map((p) => Object.assign(document.createElement('span'), { className: 'head', textContent: String(p) })));
  const body = athletes.map((code) => {
    const r = document.createElement('div'); r.className = 'row';
    r.append(Object.assign(document.createElement('span'), { className: 'name', textContent: code }));
    for (const p of cams) {
      const c = clips.find((x) => x.athlete === code && x.pos === p), cell = document.createElement('span');
      cell.className = 'cell';
      cell.append(Object.assign(document.createElement('i'), { className: 'fill' }), document.createElement('span'));
      cell.lastChild.textContent = c ? (c.survey ? '✓' : '') : '';
      if (c) { c.cell = cell; cell.title = c.file.name; if (c.survey) cell.classList.add('done'); } else cell.title = 'No video';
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
  for (const k of ['done', 'error', 'shaky']) c.cell.classList.toggle(k, cls === k);
};

$('files').addEventListener('change', (e) => addFiles(e.target.files));

// One click: the Beaver Creek course, two racers' videos from this site, then the analysis.
async function startDemo() {
  const buttons = document.querySelectorAll('[data-demo]');
  buttons.forEach((b) => { b.disabled = true; });
  try {
    go(3);
    const man = await (await fetch('demo-clips/manifest.json', { cache: 'no-cache' })).json();
    for (const k of ['length', 'startAlt', 'finishAlt']) if (unknown[k]) setUnknown(k, false);
    drawCourses('Beaver Creek');
    sliders.length.set(man.course.length); sliders.startAlt.set(man.course.startAlt); sliders.finishAlt.set(man.course.finishAlt);
    const total = man.files.reduce((a, f) => a + f.bytes, 0);
    let got = 0;
    const show = () => { $('status').textContent = `Loading the demo videos: ${Math.round((100 * got) / total)}%`; $('meterFill').style.width = `${Math.round((100 * got) / total)}%`; };
    show();
    const files = new Array(man.files.length), queue = man.files.map((f, i) => [f, i]);
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (queue.length) {
        const [f, i] = queue.shift();
        const r = await fetch(`demo-clips/${encodeURIComponent(f.name)}`);
        if (!r.ok) throw new Error(`${f.name}: ${r.status}`);
        const reader = r.body.getReader(), parts = [];
        for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(value); got += value.length; show(); }
        files[i] = new File(parts, f.name, { type: 'video/mp4' });
      }
    }));
    $('meterFill').style.width = '0';
    addFiles(files);
    $('run').click();
  } catch (err) {
    $('status').textContent = `The demo could not load: ${err.message}`;
  } finally { buttons.forEach((b) => { b.disabled = false; }); }
}
document.querySelectorAll('[data-demo]').forEach((b) => b.addEventListener('click', startDemo));
$('drop').addEventListener('dragover', (e) => { e.preventDefault(); $('drop').classList.add('over'); });
$('drop').addEventListener('dragleave', () => $('drop').classList.remove('over'));
$('drop').addEventListener('drop', (e) => { e.preventDefault(); $('drop').classList.remove('over'); addFiles(e.dataTransfer.files); });
$('gpsFiles').addEventListener('change', async (e) => {
  for (const f of e.target.files) {
    try { const g = parseGpsCsv(await f.text()); if (g.code) gps[g.code] = g; } catch (err) { $('status').textContent = `${f.name}: ${err.message}`; return; }
  }
  $('status').textContent = `GPS for ${Object.keys(gps).join(', ')} will be used to check the clock and the accuracy.`;
});

// "1: 50, 2: 610" -> { 1: 50, 2: 610 }, keeping only distances inside the course
export function parseCameraDistances(text, L) {
  const out = {};
  for (const m of String(text || '').matchAll(/(\d{1,2})\s*[:=]\s*(\d+(?:\.\d+)?)/g)) {
    const d = Number(m[2]);
    if (d > 0 && d < L) out[Number(m[1])] = d;
  }
  return out;
}

// shaky footage: the camera-motion fit keeps few agreeing points
const median = (a) => { const s = a.filter(Number.isFinite).sort((x, y) => x - y); return s.length ? s[s.length >> 1] : NaN; };
const isShaky = (survey) => median(survey.series.map((s) => s.inliers)) < 25;

// ---------- analysis ----------
$('run').addEventListener('click', async () => {
  $('run').disabled = true;
  const cal = { ...CAL, clockOffsetS: sliders.offset.get() };
  const total = clips.length * 2;
  let done = 0;
  const tickMeter = () => { $('meterFill').style.width = `${Math.round((100 * done) / total)}%`; };
  try {
    $('status').textContent = 'Reading the timecode in each video.';
    for (const c of clips) {
      if (!c.clock && !c.noClock) {
        try { c.clock = await readTimecode(c.file); }
        catch { c.noClock = true; cellState(c, '!', null, 'error'); if (c.cell) c.cell.title = `${c.file.name}: no timecode found on the audio track`; }
      }
      done++; tickMeter();
    }
    const usable = clips.filter((c) => c.clock);
    if (!usable.length) {
      $('status').textContent = 'None of these videos has a timecode track, so the cameras cannot be lined up in time. Kineticus needs the timecode that race cameras record on the audio track.';
      return;
    }
    const queue = usable.filter((c) => !c.survey);
    done += clips.length - queue.length; tickMeter();
    const lanes = Math.max(1, Math.min(3, Math.floor((navigator.hardwareConcurrency || 4) / 2)));
    let surveyed = usable.length - queue.length;
    await Promise.all(Array.from({ length: lanes }, async () => {
      while (queue.length) {
        const c = queue.shift();
        try {
          c.survey = await surveyClip(c.file, { onProgress: (t) => cellState(c, `${Math.round(t)}s`, Math.min(1, t / 30)) });
          c.shaky = isShaky(c.survey);
          cellState(c, c.shaky ? '~' : '✓', null, c.shaky ? 'shaky' : 'done');
          if (c.shaky && c.cell) c.cell.title = `${c.file.name}: shaky footage, estimates here are less certain`;
        } catch (err) { cellState(c, '!', null, 'error'); if (c.cell) c.cell.title = `${c.file.name}: ${err.message}`; }
        done++; surveyed++; tickMeter();
        $('status').textContent = `Measuring camera motion: ${surveyed} of ${usable.length} videos.`;
      }
    }));
    const athletes = {};
    for (const c of clips.filter((x) => x.survey)) (athletes[c.athlete] ||= []).push({ pos: c.pos, clock: c.clock, survey: c.survey });
    if (!Object.keys(athletes).length) { $('status').textContent = 'Kineticus could not read any of these videos. Try MP4 files from the race cameras.'; return; }

    // missing course facts: estimate them, and say so
    const notes = [];
    let L = sliders.length.get();
    const dropFor = (len) => (heightUnknown() ? Math.round(TYPICAL_GRADIENT * len) : sliders.startAlt.get() - sliders.finishAlt.get());
    if (unknown.length) {
      const probe = analyse(athletes, { length: 2500, startAltitude: dropFor(2500), finishAltitude: 0 }, { cal });
      const T = median(Object.values(probe.athletes).map((a) => a.finish - a.start));
      L = Number.isFinite(T) && T > 20 ? Math.round((T * TYPICAL_SPEED) / 10) * 10 : 2500;
      notes.push(`Course length estimated at ${L.toLocaleString('en-US')} m from a median run time of ${T.toFixed(1)} s at a typical Downhill average of 90 km/h, so every distance is an estimate.`);
    }
    if (heightUnknown()) notes.push(`Vertical drop assumed from a typical Downhill gradient of ${Math.round(TYPICAL_GRADIENT * 100)}%, so speeds between cameras are less certain.`);
    if (clips.some((c) => c.shaky)) notes.push(`Shaky footage from ${[...new Set(clips.filter((c) => c.shaky).map((c) => `camera ${c.pos}`))].join(', ')}: estimates there are less certain.`);
    const cameraDistances = parseCameraDistances($('camDist').value, L);
    if (Object.keys(cameraDistances).length) notes.push(`Camera distances you entered were used for camera ${Object.keys(cameraDistances).join(', ')}.`);
    const course = { length: L, startAltitude: dropFor(L), finishAltitude: 0, cameraDistances };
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
    result.course = course; result.cal = cal; result.notes = notes;
    showGpsCheck(withGps, clockNote);
    $('status').textContent = 'Done.';
    $('onboard').hidden = true;
    showResults();
    scrollTo({ top: 0 });
    $('results').querySelector('h1').focus({ preventScroll: true });
  } catch (err) {
    $('status').textContent = `Kineticus could not analyse these videos: ${err.message}`;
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

// ---------- following the racers (Claude finds them, the tracker follows every frame) ----------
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
    trackClip(c.file, c.survey, { hint: 'a downhill ski racer', useAi: $('useAi').checked })
      .then((t) => { c.track = t; c.trail = prepareTrail(t); if (t.ai) aiState = t.ai.used ? 'on' : t.ai.reason; })
      .catch(() => { c.track = null; })
      .finally(() => { trackLanes--; showTracking(); pumpTracks(); if (!playing) update(); });
  }
}
function showTracking() {
  const busy = trackLanes > 0 || trackQueue.length > 0, builtIn = aiState && aiState !== 'on';
  $('aiFooter').hidden = !busy || !$('useAi').checked;
  $('trackStatus').textContent = busy
    ? (builtIn ? `Following the racers with the built-in tracker. ${aiState}.` : 'Finding and following both racers, frame by frame.')
    : (builtIn ? `Racers followed with the built-in tracker. ${aiState}.` : '');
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
  $('assumptions').textContent = result.notes.join(' ');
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
  chips($('athB'), codes, B, (c) => { B = c; if (A === B) A = codes.find((x) => x !== B) || B; refresh(); });
  rows = compare(result.athletes[A], result.athletes[B], result.course.length);
  gapRows.clear();
  const edges = [0, ...result.points.slice(1, -1), result.course.length];
  $('summary').replaceChildren(...coachingSummary(A, B, rows, edges).map((t) => Object.assign(document.createElement('li'), { textContent: t })));
  const a = result.athletes[A], first = a.passages.slice(1, -1).find(Number.isFinite);
  seekTo(Number.isFinite(first) ? a.distance(first) : 0);
  wantTracks([A, B], [activeA, activeB]);
}

// Move both racers to course point d (metres).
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
const svgFont = () => css('--font').replace(/"/g, "'");   // safe inside a double-quoted SVG attribute
const fmtM = (m) => `${Math.round(m).toLocaleString('en-US')} m`;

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
      if (playing && vb.paused) vb.play().catch(() => {});   // a seek can interrupt play(); harmless
    }
    gap = (uB - b.start) - (uA - a.start);
  }
  $('capA').textContent = activeA ? `${A}, camera ${activeA.pos}` : `${A}: no video at ${fmtM(d)}`;
  $('capB').textContent = activeB ? `${B}, camera ${activeB.pos}` : `${B}: no video at ${fmtM(d)}`;
  $('gapLead').textContent = !Number.isFinite(gap) ? '' : Math.abs(gap) < 0.005 ? 'Level' : `${gap > 0 ? A : B} ahead by`;
  $('gapValue').textContent = Number.isFinite(gap) ? `${Math.abs(gap).toFixed(2)} s` : '-';
  $('gapValue').style.color = !Number.isFinite(gap) || Math.abs(gap) < 0.005 ? css('--ink') : gap > 0 ? css('--a') : css('--b');
  $('gapWhere').textContent = `at ${fmtM(d)}${unknown.length ? ' (estimated)' : ''}`;
  overlay($('ovA'), A, a, uA, css('--a'), activeA, $('vidA'), clockA);
  overlay($('ovB'), B, b, uB, css('--b'), activeB, $('vidB'), clockB);
  // where B is at the same race time as A: the gap shown as a distance on the course
  drawStrip(d, b.distance(b.start + (uA - a.start)));
  drawChart(d);
  renderStats();
}

// ---------- stats: everything Kineticus derives for one racer's run, or the clip on screen ----------
let statsOn = false, statsWho = 'A', statsScope = 'run', statsKey = '';
const gapRows = new Map();
function renderStats(force = false) {
  if (!statsOn || !result) return;
  const code = statsWho === 'B' ? B : A, other = statsWho === 'B' ? A : B;
  const clip = statsWho === 'B' ? activeB : activeA;
  const tracking = Boolean(clip && clip.trackJob && clip.track === undefined);
  const key = [code, other, statsScope, clip ? clip.file.name : '', clip && clip.track ? 'tracked' : '', tracking].join('|');
  if (!force && key === statsKey) return;
  statsKey = key;
  const seg = (b, on) => b.setAttribute('aria-checked', String(on));
  const who = A === B ? [['A', A]] : [['A', A], ['B', B]];
  $('statsWho').replaceChildren(...who.map(([w, c]) => {
    const b = Object.assign(document.createElement('button'), { type: 'button', textContent: c, className: w === 'A' ? 'a' : 'b' });
    b.setAttribute('role', 'radio'); seg(b, w === statsWho);
    b.addEventListener('click', () => { statsWho = w; renderStats(true); });
    return b;
  }));
  $('statsScope').querySelectorAll('button').forEach((b) => seg(b, b.dataset.scope === statsScope));
  const a = result.athletes[code], L = result.course.length;
  const geo = { points: result.points, pointPos: result.pointPos };
  const notes = [];
  let list = [];
  if (statsScope === 'run') {
    let gaps = null;
    if (other && other !== code) {
      const k = `${code}>${other}`;
      if (!gapRows.has(k)) gapRows.set(k, compare(a, result.athletes[other], L));
      gaps = gapRows.get(k);
    }
    list = runStats(a, { length: L, drop: result.course.startAltitude - result.course.finishAltitude, ...geo, rows: gaps, other: other !== code ? other : '' });
  } else if (clip) {
    list = clipStats(a, clip, { utcOf: (m) => utcOf(clip, m), ...geo, tracking });
  } else notes.push(`No video of ${code} at this point on the course. Scrub or play to a camera to see its clip.`);
  if (unknown.length) notes.push('Distances are estimates, because the course length was not entered.');
  if (heightUnknown() && statsScope === 'run') notes.push('Vertical speed assumes a typical Downhill gradient.');
  $('statsNote').hidden = !notes.length;
  $('statsNote').textContent = notes.join(' ');
  $('statGrid').replaceChildren(...list.map((s) => {
    const el = Object.assign(document.createElement('div'), { className: 'stat' });
    el.append(
      Object.assign(document.createElement('span'), { className: 'stat-label', textContent: s.label }),
      Object.assign(document.createElement('span'), { className: 'stat-value', textContent: s.value }),
      Object.assign(document.createElement('span'), { className: 'stat-sub', textContent: s.sub || '' }));
    return el;
  }));
  const sp = statsScope === 'run' ? splits(a, geo.points, geo.pointPos) : [];
  if (!sp.length) { $('statSplits').replaceChildren(); return; }
  const table = document.createElement('table');
  table.className = 'split-table';
  table.innerHTML = '<caption>Splits</caption><thead><tr><th scope="col">Point</th><th scope="col">Distance</th><th scope="col">Time</th><th scope="col">Speed</th></tr></thead>';
  const body = document.createElement('tbody');
  for (const r of sp) {
    const tr = document.createElement('tr');
    const cells = [r.name, fmtM(r.d), `${r.t.toFixed(2)} s`, `${Math.round(r.v * 3.6)} km/h`];
    cells.forEach((t, i) => {
      const c = document.createElement(i ? 'td' : 'th');
      c.textContent = t; if (!i) c.scope = 'row';
      tr.append(c);
    });
    body.append(tr);
  }
  table.append(body);
  $('statSplits').replaceChildren(table);
}
$('statsToggle').addEventListener('click', () => {
  statsOn = !statsOn;
  $('statsToggle').setAttribute('aria-expanded', String(statsOn));
  $('stats').hidden = !statsOn;
  renderStats(true);
});
$('statsScope').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-scope]');
  if (b) { statsScope = b.dataset.scope; renderStats(true); }
});

function overlay(canvas, code, a, u, col, clip, video, clock) {
  const w = (canvas.width = canvas.clientWidth * devicePixelRatio), h = (canvas.height = canvas.clientHeight * devicePixelRatio);
  const s = devicePixelRatio * Math.max(0.62, Math.min(1, canvas.clientWidth / 560));   // smaller on a phone
  const g = canvas.getContext('2d'); g.clearRect(0, 0, w, h);
  if (!Number.isFinite(u)) return;
  const v = a.speed(u) * 3.6, d = a.distance(u), near = a.confidence(u) > 0.6;
  if (!Number.isFinite(v)) return;
  const font = css('--font');
  if (clip && clip.trail && video.readyState >= 2)
    drawTrail(g, contentRect(video, w, h), clip.trail, clock(), { color: col, scale: s, label: { text: `${code}  ${v.toFixed(0)} km/h`, font: `600 ${12 * s}px ${font}` } });
  // race clock in the corner: time big, distance small
  const x = 14 * s, y = h - 64 * s, bw = 176 * s, bh = 50 * s;
  g.fillStyle = 'rgba(8,16,28,0.62)';
  g.beginPath(); g.roundRect(x, y, bw, bh, 12 * s); g.fill();
  g.fillStyle = col; g.fillRect(x, y + 12 * s, 3 * s, bh - 24 * s);
  g.fillStyle = '#fff'; g.textBaseline = 'alphabetic';
  g.font = `600 ${24 * s}px ${font}`; g.fillText(`${(u - a.start).toFixed(2)} s`, x + 14 * s, y + 31 * s);
  g.font = `400 ${11.5 * s}px ${font}`; g.fillStyle = 'rgba(255,255,255,0.75)';
  g.fillText(`${fmtM(d)}${near ? '' : ', between cameras'}`, x + 14 * s, y + 44 * s);
}

function drawStrip(d, dB) {
  const W = Math.max(200, $('strip').clientWidth || 1000), L = result.course.length, pad = 10, x = (m) => pad + ((W - 2 * pad) * m) / L;
  const ink = css('--ink'), muted = css('--muted'), line = css('--line');
  $('strip').setAttribute('viewBox', `0 0 ${W} 72`);
  let lastLabel = -Infinity;
  const gates = result.points.slice(1, -1).map((p, i) => {
    const show = W >= 520 && x(p) - lastLabel > 16;
    if (show) lastLabel = x(p);
    return `<line x1="${x(p)}" x2="${x(p)}" y1="26" y2="42" stroke="${muted}" stroke-width="1.5"/>${show ? `<text x="${x(p)}" y="62" font-size="11" text-anchor="middle" font-family="${svgFont()}" fill="${muted}">${result.pointPos[i]}</text>` : ''}`;
  }).join('');
  const marker = (m, col, r) => (Number.isFinite(m) ? `<circle cx="${x(Math.max(0, Math.min(L, m)))}" cy="34" r="${r}" fill="${col}" stroke="${css('--bg')}" stroke-width="2.5"/>` : '');
  $('strip').innerHTML = `<line x1="${x(0)}" x2="${x(L)}" y1="34" y2="34" stroke="${line}" stroke-width="2" stroke-linecap="round"/>
    <line x1="${x(0)}" x2="${x(Math.max(0, Math.min(L, d)))}" y1="34" y2="34" stroke="${ink}" stroke-width="2.5" stroke-linecap="round"/>
    <text x="${x(0)}" y="16" font-size="11" font-family="${svgFont()}" fill="${muted}">Start</text>
    <text x="${x(L)}" y="16" font-size="11" text-anchor="end" font-family="${svgFont()}" fill="${muted}">Finish</text>
    ${gates}${marker(dB, css('--b'), 7)}${marker(d, css('--a'), 8)}`;
}

let chartW = 900;
function drawChart(cursor = null) {
  // drawn at the screen's width (up to 900), so the labels stay readable on a phone
  const svg = $('chart'), W = (chartW = Math.round(Math.min(900, Math.max(320, svg.clientWidth || 900)))), H = 220, L = result.course.length, pad = 44;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  const ink = css('--ink'), muted = css('--muted'), line = css('--line'), track = css('--track'), A_ = css('--a'), B_ = css('--b'), font = svgFont();
  const x = (d) => pad + ((W - 2 * pad) * d) / L;
  const vmax = Math.max(60, ...rows.map((r) => Math.max(r.va, r.vb))) * 1.05;
  const gmax = Math.max(0.2, ...rows.map((r) => Math.abs(r.gap))) * 1.1;
  const ys = (v) => 12 + 110 * (1 - v / vmax), yg = (g) => 175 - (35 * g) / gmax;
  const path = (key, y) => rows.map((r, i) => `${i ? 'L' : 'M'}${x(r.d).toFixed(1)},${y(r[key]).toFixed(1)}`).join('');
  const unseen = rows.filter((r) => !r.seen).map((r) => `<rect x="${x(r.d - 5)}" y="8" width="${(x(10) - pad).toFixed(2)}" height="${H - 30}" fill="${track}"/>`).join('');
  const gapFill = rows.length ? `M${x(rows[0].d)},${yg(0)} ${path('gap', yg).replace(/^M/, 'L')} L${x(rows[rows.length - 1].d)},${yg(0)} Z` : '';
  svg.innerHTML = `${unseen}
    ${[50, 100].filter((v) => v < vmax).map((v) => `<line x1="${pad}" x2="${W - pad}" y1="${ys(v)}" y2="${ys(v)}" stroke="${line}"/><text x="${pad - 6}" y="${ys(v) + 4}" font-size="11" font-family="${font}" fill="${muted}" text-anchor="end">${v}</text>`).join('')}
    <text x="${pad - 6}" y="${ys(0) + 4}" font-size="11" font-family="${font}" fill="${muted}" text-anchor="end">km/h</text>
    <path d="${path('va', ys)}" fill="none" stroke="${A_}" stroke-width="2.2"/><path d="${path('vb', ys)}" fill="none" stroke="${B_}" stroke-width="2.2"/>
    <line x1="${pad}" x2="${W - pad}" y1="${yg(0)}" y2="${yg(0)}" stroke="${line}"/>
    <path d="${gapFill}" fill="${ink}" opacity="0.1"/><path d="${path('gap', yg)}" fill="none" stroke="${ink}" stroke-width="1.8"/>
    <text x="${pad - 6}" y="${yg(gmax / 1.1) + 4}" font-size="11" font-family="${font}" fill="${A_}" text-anchor="end">+${(gmax / 1.1).toFixed(1)} s</text>
    <text x="${pad - 6}" y="${yg(-gmax / 1.1) + 4}" font-size="11" font-family="${font}" fill="${B_}" text-anchor="end">-${(gmax / 1.1).toFixed(1)} s</text>
    <text x="${pad}" y="${H - 4}" font-size="11" font-family="${font}" fill="${muted}">0 m</text><text x="${W - pad}" y="${H - 4}" font-size="11" font-family="${font}" fill="${muted}" text-anchor="end">${fmtM(L)}</text>
    ${cursor !== null ? `<line x1="${x(cursor)}" x2="${x(cursor)}" y1="8" y2="${H - 20}" stroke="${ink}" stroke-dasharray="3 3"/>` : ''}`;
}
$('chart').addEventListener('click', (e) => {
  if (!result) return;
  const r = $('chart').getBoundingClientRect(), pad = (44 / chartW) * r.width;
  const d = ((e.clientX - r.left - pad) / (r.width - 2 * pad)) * result.course.length;
  pause(); seekTo(Math.max(0, Math.min(result.course.length, d)));
});
addEventListener('themechange', () => { if (result) update(); });
addEventListener('resize', () => { if (result && !playing) update(); });

// ---------- playback ----------
let rate = 1;
function loop() { if (!playing) return; update(); requestAnimationFrame(loop); }
function setPlayButton(on) {
  $('play').classList.toggle('playing', on);
  $('play').setAttribute('aria-label', on ? 'Pause' : 'Play');
}
function play() {
  if (!activeA) {
    // no video of A here: start from the next camera that has some
    const next = clipsOf(A).filter((c) => spanOf(c)[1] > here.uA).sort((x, y) => spanOf(x)[0] - spanOf(y)[0])[0];
    if (!next) return;
    seekTo(result.athletes[A].distance(Math.max(here.uA, spanOf(next)[0] + 0.05)));
    if (!activeA) return;
  }
  playing = true; setPlayButton(true);
  $('vidA').playbackRate = rate; $('vidB').playbackRate = rate;
  $('vidA').play().catch(() => {}); if (activeB) $('vidB').play().catch(() => {});
  requestAnimationFrame(loop);
}
function pause() {
  playing = false; setPlayButton(false);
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
  $('vidA').addEventListener('loadedmetadata', () => { $('vidA').currentTime = Math.max(0, mediaOf(next, Math.max(u, spanOf(next)[0]))); $('vidA').play().catch(() => {}); }, { once: true });
});
for (const b of document.querySelectorAll('.rate button')) {
  b.addEventListener('click', () => {
    rate = Number(b.dataset.rate);
    document.querySelectorAll('.rate button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    $('vidA').playbackRate = rate; $('vidB').playbackRate = rate;
  });
}
addEventListener('keydown', (e) => {
  if (!result || $('results').hidden || e.target.matches('input, button, summary') || !$('howto').hidden) return;
  if (e.key === ' ') { e.preventDefault(); if (playing) pause(); else play(); }
  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { pause(); seekTo(sliders.at.get() + (e.key === 'ArrowRight' ? 10 : -10)); }
});
