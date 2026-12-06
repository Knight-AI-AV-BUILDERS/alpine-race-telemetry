import { readTimecode, surveyClip } from './lib/media.js';
import { assignment, clipEntry, fileKind, isBeaverCreekName, placeClocks, sameFile } from './lib/intake.js';
import { analyse, CAL, panSeries } from './lib/analysis.js';
import { resultsCsv } from './lib/results.js';
import { compare, coachingSummary, timeAtDistance } from './lib/summary.js';
import { parseGpsCsv, detectClockOffset, scoreAgainstGps } from './lib/gps.js';
import { trackClip } from './lib/track.js';
import { runStats, clipStats, splits } from './lib/stats.js';
import { prepareTrail, drawTrail, contentRect, videoClock } from './lib/trail.js';
import { surveySpans } from './lib/coverage.js';

const $ = (id) => document.getElementById(id);
const clips = [];   // { file, athlete, pos, cell, clock, survey, track, trail }
let intakeBusy = false, running = false, demoLoading = false;
let previewUrl = '';
const gps = Object.create(null); // code -> parsed GPS (optional)
let result = null, rows = [], A = null, B = null, playing = false, activeA = null, activeB = null;
let sectionA = null;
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
  Object.assign(num, { type: 'number', id: key, min: el.dataset.min, max: el.dataset.max, step: el.dataset.step, value: el.dataset.value, inputMode: 'decimal', required: true });
  const u = document.createElement('span'); u.textContent = unit;
  box.append(num, u);
  const range = document.createElement('input');
  Object.assign(range, { type: 'range', min: el.dataset.min, max: el.dataset.max, step: el.dataset.step, value: el.dataset.value });
  const label = el.querySelector('label');
  range.setAttribute('aria-label', key === 'at' ? 'Course point on the track' : label.textContent);
  if (key === 'at') {
    const position = Object.assign(document.createElement('div'), { className: 'course-position' });
    position.append(label, box);
    el.append(range, position);
  } else el.append(box, range);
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
  const paint = () => {
    const p = ((range.value - range.min) / (range.max - range.min)) * 100;
    range.style.setProperty('--pct', `${p}%`);
    if (key === 'at') {
      const text = `${Number(range.value).toLocaleString('en-US')} m`;
      if (range.getAttribute('aria-valuetext') !== text) range.setAttribute('aria-valuetext', text);
    }
  };
  const s = { el, num, range, listeners: [], get: () => Number(num.value),
    set(v, quiet = false) { if (Number(num.value) !== Number(v) || num.value === '') num.value = v; range.value = v; paint(); if (!quiet) s.listeners.forEach((f) => f(Number(v))); },
    setMax(m) { num.max = m; range.max = m; paint(); } };
  range.addEventListener('input', () => s.set(range.value));
  num.addEventListener('input', () => {
    if (num.value === '' || !Number.isFinite(Number(num.value)) || (key === 'at' && !num.checkValidity())) return;
    range.value = num.value;
    paint();
    s.listeners.forEach((f) => f(Number(num.value)));
  });
  if (key === 'at') num.addEventListener('change', () => { if (!num.checkValidity()) num.value = range.value; });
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
  $('camDist').value = c.cameras || '';
  $('finishCamera').value = c.finishCamera || '';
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
  if ($('finishCamera').value) c.finishCamera = $('finishCamera').value;
  const list = store.get().filter((s) => s.name !== name);
  list.push(c);
  $('saveNote').textContent = store.set(list) ? `Saved. ${name} is now under Your courses on the first step.` : 'This browser would not save it. Private windows often block saving.';
  drawCourses(name);
});
drawCourses('Beaver Creek');
$('backToSetup').addEventListener('click', () => {
  pause();
  for (const c of trackQueue.splice(0)) c.trackJob = false;
  load($('vidA'), null); load($('vidB'), null);
  activeA = null; activeB = null; sectionA = null;
  $('results').hidden = true; $('onboard').hidden = false; go(3); scrollTo({ top: 0 });
});

// ---------- videos ----------
async function addFiles(list, { gpsOnly = false } = {}) {
  if (intakeBusy || running) return;
  intakeBusy = true;
  updateRunButton();
  const issues = $('intakeIssues');
  issues.replaceChildren();
  let added = 0;
  const gpsAdded = new Set();
  try {
    for (const file of list) {
      let message;
      try {
        const kind = gpsOnly ? 'gps' : await fileKind(file);
        if (kind === 'gps' || (kind !== 'movie' && (/\.csv$/i.test(file.name) || file.type === 'text/csv'))) {
          const text = await file.text();
          try {
            const reference = parseGpsCsv(text);
            gps[reference.code] = reference;
            gpsAdded.add(reference.code);
          } catch (err) { message = err.message; }
        }
        else if (kind === 'invalid') message = 'Empty or unreadable video. Try the original camera export.';
        else {
          const candidates = clips.filter((c) => c.file.size === file.size);
          for (const c of candidates) {
            if (await sameFile(c.file, file)) { message = 'Duplicate of a clip already added.'; break; }
          }
          if (!message) {
            const entry = clipEntry(file, kind);
            clips.push(entry); drawClip(entry); added++;
          }
        }
      } catch { message = 'The browser could not read this file. Copy it locally and try again.'; }
      if (message) issues.append(Object.assign(document.createElement('li'), { textContent: `${file.name}. ${message}` }));
    }
  } finally {
    intakeBusy = false;
    issues.hidden = !issues.childElementCount;
    const feedback = [];
    if (added) feedback.push(`${added} ${added === 1 ? 'video added' : 'videos added'}.`);
    if (gpsAdded.size) feedback.push(`GPS added for ${[...gpsAdded].join(', ')}.`);
    $('status').textContent = feedback.join(' ') || 'No new files added.';
    syncAssignments();
  }
}

function closePreview() {
  const video = $('previewVideo');
  video.pause(); video.removeAttribute('src'); video.load();
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = '';
  $('clipPreview').hidden = true;
}
$('closePreview').addEventListener('click', closePreview);
$('previewVideo').addEventListener('error', () => {
  if (previewUrl) $('previewTitle').textContent = 'This browser cannot play the clip. Try the original file or export H.264 MP4 with the LTC audio preserved.';
});
function drawClip(c) {
  const row = Object.assign(document.createElement('div'), { className: 'clip-row' });
  const input = (label, value, settings, onInput) => {
    const el = document.createElement('label');
    const control = Object.assign(document.createElement('input'), { className: 'text', value, ...settings });
    control.setAttribute('aria-label', `${label} for ${c.file.name}`);
    el.append(label, control);
    control.addEventListener('input', () => { onInput(control.value); syncAssignments(); });
    return el;
  };
  const who = input('Racer', c.nameInput, { type: 'text', maxLength: 40 }, (v) => { c.nameInput = v; });
  const where = input('Camera', c.posInput, { type: 'number', min: 1, max: 99, step: 1, inputMode: 'numeric' }, (v) => { c.posInput = v; });
  who.hidden = where.hidden = c.kind !== 'movie';
  const preview = Object.assign(document.createElement('button'), { type: 'button', className: 'secondary', textContent: 'Preview' });
  preview.setAttribute('aria-label', `Preview ${c.file.name}`);
  preview.addEventListener('click', () => {
    closePreview();
    previewUrl = URL.createObjectURL(c.file);
    $('previewTitle').textContent = c.file.name;
    $('previewVideo').src = previewUrl;
    $('clipPreview').hidden = false;
    $('closePreview').focus();
  });
  const remove = Object.assign(document.createElement('button'), { type: 'button', className: 'secondary', textContent: 'Remove' });
  remove.setAttribute('aria-label', `Remove ${c.file.name}`);
  remove.addEventListener('click', () => {
    closePreview();
    clips.splice(clips.indexOf(c), 1);
    row.remove(); syncAssignments(); $('files').focus();
  });
  const actions = Object.assign(document.createElement('div'), { className: 'clip-actions' });
  actions.append(preview, remove);
  c.message = Object.assign(document.createElement('p'), { className: 'clip-message' });
  row.append(Object.assign(document.createElement('strong'), { className: 'clip-name', textContent: c.file.name }), who, where, actions, c.message);
  $('clipList').append(row);
}
const assignedClips = () => clips.filter((c) => c.kind === 'movie' && c.athlete && !c.conflict && !c.raceConflict);
function updateRunButton() {
  const busy = intakeBusy || running || demoLoading;
  $('files').disabled = busy;
  $('gpsFiles').disabled = busy;
  $('run').disabled = busy || !assignedClips().length;
  $('clipList').querySelectorAll('button, input').forEach((el) => { el.disabled = busy; });
  document.querySelectorAll('button[data-demo]').forEach((el) => { el.disabled = busy; });
}
function syncAssignments() {
  const counts = new Map(), racesByAthlete = new Map();
  for (const c of clips) {
    const p = assignment(c.nameInput, c.posInput);
    c.athlete = p?.athlete; c.pos = p?.pos; c.key = p ? JSON.stringify([p.athlete, p.pos]) : '';
    if (!c.key || c.kind !== 'movie') continue;
    counts.set(c.key, (counts.get(c.key) || 0) + 1);
    if (c.raceKey) {
      if (!racesByAthlete.has(c.athlete)) racesByAthlete.set(c.athlete, new Set());
      racesByAthlete.get(c.athlete).add(c.raceKey);
    }
  }
  for (const c of clips) {
    c.conflict = counts.get(c.key) > 1;
    c.raceConflict = racesByAthlete.get(c.athlete)?.size > 1;
    const message = c.kind !== 'movie' ? 'Preview only if your browser can play it. For telemetry, export H.264 MP4 with the original left-channel LTC.'
      : c.raceConflict ? 'The filenames for this racer indicate different dated events. Separate these clips by event or correct the racer assignment.'
        : c.conflict ? 'Two clips have this racer and camera. Change the assignment or remove one.'
          : !c.athlete ? 'Enter a racer and a camera number from 1 to 99.' : c.problem || (c.survey ? 'Camera motion ready.' : '');
    c.message.textContent = message; c.message.hidden = !message;
    c.message.dataset.error = String(Boolean(c.raceConflict || c.conflict || c.problem || !c.athlete));
  }
  const ready = assignedClips();
  $('clipDetails').hidden = !clips.length;
  $('clipSummary').textContent = `Clip assignments (${ready.length} of ${clips.length} assigned)`;
  if (clips.some((c) => !ready.includes(c) || c.problem)) $('clipDetails').open = true;
  drawMatrix();
  showClock();
  updateRunButton();
}

function drawMatrix() {
  const ready = assignedClips();
  const m = $('matrix'), athletes = [...new Set(ready.map((c) => c.athlete))], cams = [...new Set(ready.map((c) => c.pos))].sort((a, b) => a - b);
  m.hidden = ready.length === 0;
  m.style.setProperty('--cams', cams.length);
  const head = document.createElement('div'); head.className = 'row';
  head.append(Object.assign(document.createElement('span'), { className: 'head', textContent: 'Camera' }), ...cams.map((p) => Object.assign(document.createElement('span'), { className: 'head', textContent: String(p) })));
  const body = athletes.map((code) => {
    const r = document.createElement('div'); r.className = 'row';
    r.append(Object.assign(document.createElement('span'), { className: 'name', textContent: code }));
    for (const p of cams) {
      const c = ready.find((x) => x.athlete === code && x.pos === p), cell = document.createElement('span');
      cell.className = 'cell';
      cell.append(Object.assign(document.createElement('i'), { className: 'fill' }), document.createElement('span'));
      cell.lastChild.textContent = c?.problem ? '!' : c?.survey ? '✓' : '';
      if (c) {
        c.cell = cell;
        cell.title = c.problem ? `${c.file.name}. ${c.problem}` : c.file.name;
        if (c.problem) cell.classList.add('error');
        else if (c.survey) cell.classList.add('done');
      } else cell.title = 'No video';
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

$('files').addEventListener('change', (e) => {
  const files = [...e.target.files]; e.target.value = ''; void addFiles(files);
});

function clockSettings() {
  const basis = $('clockBasis').value;
  const automatic = basis === 'auto' ? assignedClips() : [];
  const recognized = automatic.filter((c) => isBeaverCreekName(c.file.name)).length;
  if (recognized && recognized < automatic.length) {
    return { offset: 0, known: false, note: 'Auto found Beaver Creek filenames mixed with other clips. CSV UTC is blank. Choose Known offset if the clips share a confirmed clock, or analyse clips from different clocks separately.' };
  }
  if (basis === 'beaver' || recognized) return { offset: 37, known: true, note: 'Beaver Creek clock correction applied. Audio LTC runs 37 s ahead of UTC.' };
  if (basis === 'offset') return { offset: sliders.offset.get(), known: true, note: `User-supplied timecode offset applied (${sliders.offset.get()} s).` };
  if (basis === 'unknown') return { offset: 0, known: false, note: 'Clock basis unknown. CSV UTC is blank. Camera alignment requires a shared audio clock.' };
  return { offset: 0, known: true, note: 'Audio LTC treated as UTC under the event clock specification. Choose Unknown if your event has not confirmed its clock.' };
}
function showClock() {
  $('clockOffset').hidden = $('clockBasis').value !== 'offset';
  const hint = $('clockHint'), note = clockSettings().note;
  if (hint.textContent !== note) hint.textContent = note;
}
$('clockBasis').addEventListener('change', showClock);
sliders.offset.listeners.push(showClock);
showClock();

// One click: the Beaver Creek course, two racers' videos from this site, then the analysis.
async function startDemo() {
  if (clips.length) {
    go(3);
    $('status').textContent = 'Your footage is already loaded. The recorded demo is available under Watch the demo.';
    return;
  }
  demoLoading = true;
  updateRunButton();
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
    $('clockBasis').value = 'beaver';
    $('finishCamera').value = '8';
    $('camDist').value = '';
    $('useAi').checked = false;
    await addFiles(files);
  } catch (err) {
    $('status').textContent = `The demo could not load: ${err.message}`;
  } finally { demoLoading = false; updateRunButton(); }
  if (clips.length) $('run').click();
}
document.querySelectorAll('[data-demo]').forEach((b) => b.addEventListener('click', startDemo));
$('drop').addEventListener('dragover', (e) => { e.preventDefault(); $('drop').classList.add('over'); });
$('drop').addEventListener('dragleave', () => $('drop').classList.remove('over'));
$('drop').addEventListener('drop', (e) => { e.preventDefault(); $('drop').classList.remove('over'); if (!demoLoading) void addFiles([...e.dataTransfer.files]); });
$('gpsFiles').addEventListener('change', (e) => {
  const files = [...e.target.files]; e.target.value = ''; void addFiles(files, { gpsOnly: true });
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
  if (running || !assignedClips().length) return;
  const badInput = ['length', 'startAlt', 'finishAlt'].some((k) => !unknown[k] && !sliders[k].num.checkValidity());
  let L = sliders.length.get();
  const knownDrop = sliders.startAlt.get() - sliders.finishAlt.get();
  if (badInput || (!unknown.length && !(L > 0)) || (!heightUnknown() && (!(knownDrop > 0) || (!unknown.length && knownDrop >= L)))) {
    $('status').textContent = 'Check the course values. The start must be higher than the finish, and the vertical drop must be shorter than the course.';
    return;
  }
  const clock = clockSettings();
  if ($('clockBasis').value === 'offset' && (!sliders.offset.num.value || !sliders.offset.num.checkValidity())) {
    $('status').textContent = 'Enter a valid timecode offset or choose Unknown.';
    return;
  }
  if (!$('finishCamera').checkValidity()) {
    $('status').textContent = 'Enter a finish camera number from 2 to 99.';
    return;
  }
  const finishPos = Number($('finishCamera').value || 8);
  const available = assignedClips();
  const cal = { ...CAL, clockOffsetS: clock.offset };
  const useAi = $('useAi').checked;
  const courseMissing = { length: unknown.length, height: heightUnknown() };
  const manualDistances = $('camDist').value;
  const total = available.length * 2;
  running = true;
  closePreview();
  $('onboard').setAttribute('aria-busy', 'true');
  updateRunButton();
  let done = 0;
  const tickMeter = () => { $('meterFill').style.width = `${Math.round((100 * done) / total)}%`; };
  try {
    $('status').textContent = 'Reading the timecode in each video.';
    for (const c of available) {
      c.problem = '';
      if (!c.clock) {
        try { c.clock = await readTimecode(c.file); }
        catch (err) { c.problem = err.message; }
      }
      done++; tickMeter();
    }
    const usable = available.filter((c) => c.clock);
    if (!usable.length) {
      $('status').textContent = 'No usable audio timecode. You can preview the clips below. Race timing and CSV export need a shared LTC clock.';
      return;
    }
    const queue = usable.filter((c) => !c.survey);
    done += available.length - queue.length; tickMeter();
    const lanes = Math.max(1, Math.min(3, Math.floor((navigator.hardwareConcurrency || 4) / 2)));
    let surveyed = usable.length - queue.length;
    await Promise.all(Array.from({ length: lanes }, async () => {
      while (queue.length) {
        const c = queue.shift();
        try {
          const survey = await surveyClip(c.file, { onProgress: (t) => cellState(c, `${Math.round(t)}s`, Math.min(1, t / 30)) });
          const first = survey.series[0].t, last = survey.series.at(-1).t;
          if (c.clock.from > first + 0.5 || c.clock.to < last - 0.5) {
            throw new Error('LTC covers only part of this video. Use an original export with timecode throughout.');
          }
          if (c.clock.container === 'webm') {
            const timed = survey.series.filter(({ t }) => t >= c.clock.from && t <= c.clock.to);
            if (timed.length < 3) throw new Error('The WebM picture and usable audio timecode overlap for too little time.');
            c.timingTrimmed = timed.length !== survey.series.length;
            survey.series = timed;
          }
          if (!surveySpans(survey).length) throw new Error('These frames are too far apart for timed playback. Use an original export with continuous picture and audio timecode.');
          c.survey = survey;
          c.shaky = isShaky(c.survey);
          cellState(c, c.shaky ? '~' : '✓', null, c.shaky ? 'shaky' : 'done');
          if (c.shaky && c.cell) c.cell.title = `${c.file.name}: shaky footage, estimates here are less certain`;
        } catch (err) {
          c.problem = err.message;
          cellState(c, '!', null, 'error');
        }
        done++; surveyed++; tickMeter();
        $('status').textContent = `Measuring camera motion: ${surveyed} of ${usable.length} videos.`;
      }
    }));
    const athletes = Object.create(null), selected = new Set(), notes = [];
    const codes = [...new Set(usable.map((c) => c.athlete))];
    for (const code of codes) {
      const surveyedClips = usable.filter((c) => c.athlete === code && c.survey && !c.problem && c.pos <= finishPos);
      const timeline = placeClocks(surveyedClips);
      const first = timeline.find((e) => e.clip.pos === 1), last = timeline.find((e) => e.clip.pos === finishPos);
      if (!first || !last || last.end <= first.start || !panSeries(first.clip.survey).pan.some((v) => v >= CAL.panOnsetThreshold)) {
        notes.push(`${code} left out. Timing needs an ordered start clip with visible camera motion and a finish clip.`);
        continue;
      }
      if (timeline.some((e, i) => i > 0 && e.end < timeline[i - 1].start)) {
        notes.push(`${code} left out. Camera timecodes run backwards. Check the camera numbers and synchronization.`);
        continue;
      }
      athletes[code] = timeline.map(({ clip, intercept }) => {
        clip.raceClock = { ...clip.clock, intercept };
        selected.add(clip);
        return { pos: clip.pos, clock: clip.raceClock, survey: clip.survey };
      });
    }
    if (!Object.keys(athletes).length) {
      $('status').textContent = notes.join(' ') || 'No complete race footage could be decoded. Preview the clips and check the file messages below.';
      return;
    }

    // missing course facts: estimate them, and say so
    const dropFor = (len) => courseMissing.height ? Math.round(TYPICAL_GRADIENT * len) : knownDrop;
    if (courseMissing.length) {
      const probe = analyse(athletes, { length: 2500, startAltitude: dropFor(2500), finishAltitude: 0 }, { cal });
      const T = median(Object.values(probe.athletes).map((a) => a.finish - a.start));
      if (!(T > 20)) {
        $('status').textContent = 'There is too little timed footage to estimate course length. Enter the length or add the start and finish clips.';
        return;
      }
      L = Math.round((T * TYPICAL_SPEED) / 10) * 10;
      notes.push(`Course length estimated at ${L.toLocaleString('en-US')} m from a median run time of ${T.toFixed(1)} s at a typical Downhill average of 90 km/h, so every distance is an estimate.`);
    }
    if (courseMissing.height) notes.push(`Vertical drop assumed from a typical Downhill gradient of ${Math.round(TYPICAL_GRADIENT * 100)}%, so speeds between cameras are less certain.`);
    const shaky = [...selected].filter((c) => c.shaky);
    if (shaky.length) notes.push(`Shaky footage from ${[...new Set(shaky.map((c) => `camera ${c.pos}`))].join(', ')}. Estimates there are less certain.`);
    const cameraDistances = parseCameraDistances(manualDistances, L);
    const distances = Object.values(cameraDistances);
    if (distances.some((distance, i) => i && distance <= distances[i - 1]) || (manualDistances.trim() && !distances.length)) {
      $('status').textContent = 'Check the optional camera distances. Enter metres from the start, in increasing camera order, inside the course length.';
      return;
    }
    const course = { length: L, startAltitude: dropFor(L), finishAltitude: 0, cameraDistances };
    if (!(course.startAltitude < course.length)) {
      $('status').textContent = 'The estimated course length is shorter than the vertical drop. Enter the measured course length.';
      return;
    }
    result = analyse(athletes, course, { cal });
    let withGps = {};
    let clockNote = '';
    let gpsIssue = '';
    if (Object.keys(gps).length) {
      if (clock.known) {
        const det = detectClockOffset(result, gps, cal.clockOffsetS);
        if (det.matched.length) {
          withGps = Object.fromEntries(det.matched.map((code) => [code, gps[code]]));
          cal.clockOffsetS = Math.round(det.offset * 1000) / 1000;
          sliders.offset.set(cal.clockOffsetS, true);
          result = analyse(athletes, course, { cal });
          clockNote = `Timecode clock offset measured from ${det.samples} start and finish times: ${cal.clockOffsetS.toFixed(3)} s, applied.`;
        }
        if (det.unmatched.length) gpsIssue = `GPS could not be matched to the video run for ${det.unmatched.join(', ')}. Check the athlete, run and selected clock.`;
      } else {
        gpsIssue = 'Choose a confirmed timecode clock to check GPS. UTC remains blank.';
      }
    }
    const omitted = clips.length - selected.size;
    if (omitted) notes.push(`${omitted} ${omitted === 1 ? 'file was' : 'files were'} left out. Return to clip assignments for details.`);
    if ([...selected].some((c) => c.timingTrimmed)) notes.push('WebM telemetry uses only the picture that overlaps usable audio timecode.');
    if ([...selected].some((c) => c.survey.pictureGaps?.length)) {
      notes.push('Missing or frozen pictures are left out of playback and exports unless another camera covers the same time. Use a continuous original export if available.');
    }
    notes.push(clockNote || clock.note);
    notes.push('Start and finish use video cues calibrated at Beaver Creek. Camera positions without surveyed distances and all speed values are estimates.');
    if (result.ambiguous.length) notes.push(`More than one passage fits camera ${result.ambiguous.join(', ')}. Distance and speed near these cameras are less certain.`);
    if (result.sparse.length) {
      const cameras = result.sparse.map((pos) => `camera ${pos}`).join(', ');
      notes.push(`Widely spaced frames near timing cues at ${cameras} reduce confidence in nearby estimates. If available, use an original export that preserves more frames.`);
    }
    for (const run of Object.values(result.athletes)) {
      const confidence = run.confidence;
      const cap = courseMissing.length || courseMissing.height ? 0.45 : 1;
      run.confidence = (u) => Math.min(cap, confidence(u));
    }
    result.course = course; result.cal = cal; result.notes = notes; result.selected = selected;
    result.utcKnown = clock.known; result.useAi = useAi; result.courseMissing = courseMissing;
    showGpsCheck(withGps, [clockNote, gpsIssue].filter(Boolean).join(' '));
    $('status').textContent = 'Done.';
    $('onboard').hidden = true;
    showResults();
    scrollTo({ top: 0 });
    const heading = $('results').querySelector('h1');
    heading.tabIndex = -1; heading.focus({ preventScroll: true });
  } catch (err) {
    $('status').textContent = `Kineticus could not analyse these videos: ${err.message}`;
  } finally {
    running = false;
    $('onboard').removeAttribute('aria-busy');
    syncAssignments();
  }
});

function showGpsCheck(withGps, note) {
  const codes = Object.keys(withGps);
  $('gpsCheck').hidden = !note && !codes.length;
  $('gpsTable').hidden = !codes.length;
  $('gpsClock').textContent = note;
  const td = (t) => Object.assign(document.createElement('td'), { textContent: t });
  $('gpsTable').tBodies[0].replaceChildren(...codes.map((c) => {
    const s = scoreAgainstGps(result.athletes[c], withGps[c]), tr = document.createElement('tr');
    tr.append(td(c), td(`${s.speedMae.toFixed(1)} km/h`), td(`${s.distanceMae.toFixed(0)} m`), td(`${s.startError >= 0 ? '+' : ''}${s.startError.toFixed(2)} s`));
    return tr;
  }));
}

// ---------- skier path tracking ----------
const trackQueue = [];
let trackLanes = 0;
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
    trackClip(c.file, c.survey, {
      hint: 'a downhill ski racer',
      useAi: result.useAi,
      onStatus: (stage) => { c.trackStage = stage; showTracking(); },
    })
      .then((t) => {
        c.track = t;
        c.trail = prepareTrail(t);
        c.trackMode = c.trail.sources.includes('ai') ? 'ai' : c.trail.sources.includes('motion') ? 'motion' : null;
      })
      .catch(() => { c.track = null; })
      .finally(() => { trackLanes--; showTracking(); pumpTracks(); if (!playing) update(); });
  }
}
function showTracking() {
  const visible = [activeA, activeB].filter(Boolean);
  const pending = (c) => c.track === undefined && c.trackJob;
  $('aiFooter').hidden = !visible.some((c) => pending(c) && c.trackStage === 'ai');
  const text = visible.map((c) => {
    const path = pending(c) ? 'estimating skier path'
      : c.trackMode === 'ai' ? 'path estimated with AI keyframes'
        : c.trackMode === 'motion' ? 'tentative path from motion' : 'skier path unavailable';
    return `${c.athlete}, camera ${c.pos} · ${path}`;
  }).join('. ');
  if ($('trackStatus').textContent !== text) $('trackStatus').textContent = text;
}

// ---------- results ----------
function setRadio(button, checked) {
  button.setAttribute('aria-checked', String(checked));
  button.tabIndex = checked ? 0 : -1;
}

function replaceRadios(group, buttons) {
  const hadFocus = group.contains(document.activeElement);
  group.replaceChildren(...buttons);
  if (hadFocus) group.querySelector('[aria-checked="true"]')?.focus({ preventScroll: true });
}

for (const group of $('results').querySelectorAll('[role="radiogroup"]')) {
  group.addEventListener('keydown', (e) => {
    const direction = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!direction || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const buttons = [...group.querySelectorAll('button[role="radio"]')];
    const index = buttons.indexOf(e.target);
    if (index < 0) return;
    e.preventDefault();
    const next = buttons[(index + direction + buttons.length) % buttons.length];
    if (next === e.target) return;
    next.focus({ preventScroll: true });
    next.click();
  });
}

function chips(container, codes, current, onPick) {
  replaceRadios(container, codes.map((c) => {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = c; b.setAttribute('role', 'radio'); setRadio(b, c === current);
    b.addEventListener('click', () => onPick(c));
    return b;
  }));
}

function showResults() {
  const codes = Object.keys(result.athletes);
  A = codes.includes(A) ? A : codes[0];
  B = codes.includes(B) && B !== A ? B : codes.find((c) => c !== A) || null;
  if (!B) statsWho = 'A';
  $('results').querySelector('h1').textContent = B ? 'Compare two racers' : 'Review the run';
  $('athB').closest('.picker').hidden = !B;
  $('vidB').closest('figure').hidden = !B;
  sliders.at.setMax(Math.round(result.course.length));
  $('downloads').querySelectorAll('a').forEach((a) => URL.revokeObjectURL(a.href));
  $('downloads').replaceChildren(...codes.map((c) => {
    const url = URL.createObjectURL(new Blob([resultsCsv(c, result.athletes[c], { clockOffsetS: result.cal.clockOffsetS, utcKnown: result.utcKnown })], { type: 'text/csv' }));
    return Object.assign(document.createElement('a'), { href: url, download: `${c.replace(/[<>:"/\\|?*]/g, '_')}_results.csv`, textContent: `${c}_results.csv` });
  }));
  $('assumptions').textContent = result.notes.join(' ');
  $('results').hidden = false;
  const { applied, skipped } = result.cameraDistances;
  const cameraNote = $('cameraDistanceNote');
  const appliedText = applied.length ? `Applied your distance for camera ${applied.join(', ')}.` : '';
  const skippedText = skipped.length ? `Kineticus left out the distance you entered for camera ${skipped.join(', ')}. Check the camera numbers and the distances to the passage points, or clear those entries and run again.` : '';
  cameraNote.hidden = !appliedText && !skippedText;
  cameraNote.textContent = [appliedText, skippedText].filter(Boolean).join(' ');
  $('seekStatus').textContent = '';
  refresh();
}

const clipsOf = (code) => [...result.selected].filter((c) => c.athlete === code);
const utcOf = (c, media) => c.raceClock.intercept + c.raceClock.slope * media - result.cal.clockOffsetS;
const mediaOf = (c, utc) => (utc + result.cal.clockOffsetS - c.raceClock.intercept) / c.raceClock.slope;
const videoSections = (code) => clipsOf(code).flatMap((clip) => surveySpans(clip.survey)
  .map(([start, end]) => ({ clip, start: utcOf(clip, start), end: utcOf(clip, end) })));
const margin = (section, u) => Math.min(u - section.start, section.end - u);
function sectionCovering(code, u, prefer) {
  const sections = videoSections(code).filter((section) => margin(section, u) >= 0);
  return sections.find(({ clip }) => clip.pos === prefer?.pos)
    || sections.sort((x, y) => margin(y, u) - margin(x, u))[0] || null;
}
const videoFiles = new WeakMap();
function load(video, c) {
  if (videoFiles.get(video) === c) return;
  if (video.hasAttribute('src')) URL.revokeObjectURL(video.src);
  video.onloadedmetadata = null;
  if (c) video.src = URL.createObjectURL(c.file);
  else { video.removeAttribute('src'); video.load(); }
  videoFiles.set(video, c);
}
function setVideoTime(video, time, tolerance = 0.02, autoplay = false) {
  const apply = () => {
    if (Math.abs(video.currentTime - time) > tolerance) video.currentTime = Math.max(0, time);
    if (autoplay && playing && video.paused) video.play().catch(() => {});
  };
  if (video.readyState >= 1) apply();
  else video.onloadedmetadata = apply;
}

function setCameraA(section, uA, autoplay = false) {
  sectionA = section;
  activeA = section?.clip ?? null;
  here = { uA, d: result.athletes[A].distance(uA) };
  const video = $('vidA');
  load(video, activeA);
  if (activeA) setVideoTime(video, mediaOf(activeA, uA), autoplay ? 0.001 : 0.02, autoplay);
}

function refresh(keepPoint = false) {
  const codes = Object.keys(result.athletes);
  const point = Number(sliders.at.range.value);
  pause();
  chips($('athA'), codes, A, (c) => { A = c; if (B === A) B = codes.find((x) => x !== A); refresh(true); });
  chips($('athB'), codes, B, (c) => { B = c; if (A === B) A = codes.find((x) => x !== B); refresh(true); });
  rows = B ? compare(result.athletes[A], result.athletes[B], result.course.length) : [];
  gapRows.clear();
  const edges = [0, ...result.points.slice(1, -1), result.course.length];
  const summary = B ? coachingSummary(A, B, rows, edges) : ['Add a second racer to compare speed and time gain or loss.'];
  $('summary').replaceChildren(...summary.map((t) => Object.assign(document.createElement('li'), { textContent: t })));
  const a = result.athletes[A], first = a.passages.slice(1, -1).find(Number.isFinite);
  seekTo(keepPoint ? point : Number.isFinite(first) ? a.distance(first) : 0, keepPoint);
  wantTracks([A, B], [activeA, activeB]);
}

// Move both racers to course point d (metres).
function seekTo(d, announce = false) {
  const point = Math.max(0, Math.min(result.course.length, d));
  const a = result.athletes[A], uA = timeAtDistance(a, point);
  if (!Number.isFinite(uA)) return;
  setCameraA(sectionCovering(A, uA, activeA), uA);
  update(point, uA);
  if (announce) {
    const verdict = $('gapLead').textContent;
    const comparison = B ? [$('capB').textContent, verdict ? `${verdict} ${$('gapValue').textContent}` : $('gapWhere').textContent] : [];
    $('seekStatus').textContent = [`Course point ${fmtM(point)}`, $('capA').textContent, ...comparison].join('. ');
  }
}
sliders.at.listeners.push((d) => { pause(); seekTo(d, true); });

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const svgFont = () => css('--font').replace(/"/g, "'");   // safe inside a double-quoted SVG attribute
const fmtM = (m) => `${Math.round(m).toLocaleString('en-US')} m`;

function update(dHint = null, uHint = null) {
  if (!result) return;
  const a = result.athletes[A], b = result.athletes[B];
  const va = $('vidA');
  const observed = activeA ? utcOf(activeA, va.currentTime) : NaN;
  const canRead = sectionA && !va.seeking && va.readyState >= 1 && margin(sectionA, observed) >= 0;
  const uA = uHint ?? (canRead ? observed : here.uA);
  const d = dHint ?? (canRead ? a.distance(uA) : here.d);
  if (!Number.isFinite(d)) return;
  sliders.at.set(Math.round(d), true);
  const uB = b ? timeAtDistance(b, d) : NaN;
  let gap = NaN;
  const vb = $('vidB');
  activeB = Number.isFinite(uB) ? sectionCovering(B, uB, activeA)?.clip ?? null : null;
  load(vb, activeB);
  if (activeB) {
    if (playing) {
      const ratio = a.speed(uA) / b.speed(uB);
      vb.playbackRate = Number.isFinite(ratio) ? Math.min(2, Math.max(0.125, rate * ratio)) : rate;
    }
    setVideoTime(vb, mediaOf(activeB, uB), playing ? 0.10 : 0.02, playing);
    if (activeA) gap = (uB - b.start) - (uA - a.start);
  }
  const caption = (code, clip, run, u) => clip
    ? `${code}, camera ${clip.pos} · ${(run.speed(u) * 3.6).toFixed(0)} km/h · ${(u - run.start).toFixed(2)} s estimated`
    : `${code}: no video at ${fmtM(d)}`;
  $('capA').textContent = caption(A, activeA, a, uA);
  if (B) $('capB').textContent = caption(B, activeB, b, uB);
  $('gapLead').textContent = !Number.isFinite(gap) ? '' : Math.abs(gap) < 0.005 ? 'Level' : `${gap > 0 ? A : B} ahead by`;
  $('gapValue').textContent = Number.isFinite(gap) ? `${Math.abs(gap).toFixed(2)} s` : '-';
  $('gapValue').style.color = !Number.isFinite(gap) || Math.abs(gap) < 0.005 ? css('--ink') : gap > 0 ? css('--a') : css('--b');
  const faster = Number.isFinite(gap) ? (a.speed(uA) - b.speed(uB)) * 3.6 : NaN;
  $('gapWhere').textContent = Number.isFinite(faster)
    ? `At ${fmtM(d)} · ${Math.abs(faster) < 0.5 ? 'similar speed' : `${faster > 0 ? A : B} about ${Math.abs(faster).toFixed(0)} km/h faster`}`
    : (B ? `Shared video unavailable at ${fmtM(d)}` : `At ${fmtM(d)}`);
  overlay($('ovA'), A, a, uA, css('--a'), activeA, $('vidA'), clockA);
  if (B) overlay($('ovB'), B, b, uB, css('--b'), activeB, vb, clockB);
  showTracking();
  // where B is at the same race time as A: the gap shown as a distance on the course
  drawStrip(d, b ? b.distance(b.start + (uA - a.start)) : NaN);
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
  const key = JSON.stringify(statsScope === 'run' ? [code, other, statsScope]
    : [code, other, statsScope, clip?.file.name, Boolean(clip?.track), tracking]);
  if (!force && key === statsKey) return;
  statsKey = key;
  const who = B ? [['A', A], ['B', B]] : [['A', A]];
  replaceRadios($('statsWho'), who.map(([w, c]) => {
    const b = Object.assign(document.createElement('button'), { type: 'button', textContent: c, className: w === 'A' ? 'a' : 'b' });
    b.setAttribute('role', 'radio'); setRadio(b, w === statsWho);
    b.addEventListener('click', () => { statsWho = w; renderStats(true); });
    return b;
  }));
  $('statsScope').querySelectorAll('button').forEach((b) => setRadio(b, b.dataset.scope === statsScope));
  const a = result.athletes[code], L = result.course.length;
  const geo = { points: result.points, pointPos: result.pointPos };
  const notes = [];
  let list = [];
  if (statsScope === 'run') {
    let gaps = null;
    if (other && other !== code) {
      const k = `${code}>${other}`;
      if (!gapRows.has(k)) gapRows.set(k, compare(a, result.athletes[other], L).filter((r) => r.seen));
      gaps = gapRows.get(k);
    }
    list = runStats(a, { length: L, drop: result.course.startAltitude - result.course.finishAltitude, ...geo, rows: gaps, other: other !== code ? other : '' });
  } else if (clip) {
    list = clipStats(a, clip, { utcOf: (m) => utcOf(clip, m), utcKnown: result.utcKnown, ...geo, tracking });
  } else notes.push(`No video of ${code} at this point on the course. Scrub or play to a camera to see its clip.`);
  if (result.courseMissing.length) notes.push('Distances use an estimated course length.');
  if (result.courseMissing.height && statsScope === 'run') notes.push('Vertical speed assumes a typical Downhill gradient.');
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
      if (i) c.textContent = t;
      else {
        c.scope = 'row';
        const jump = Object.assign(document.createElement('button'), { className: 'split-jump', type: 'button', textContent: t });
        jump.setAttribute('aria-label', `Review at ${t.toLowerCase()}, ${fmtM(r.d)}`);
        jump.addEventListener('click', () => { pause(); seekTo(r.d, true); });
        c.append(jump);
      }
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
  if (!clip || !Number.isFinite(u)) return;
  const v = a.speed(u) * 3.6, d = a.distance(u), near = a.confidence(u) > 0.6;
  if (!Number.isFinite(v)) return;
  const font = css('--font');
  if (clip && clip.trail && video.readyState >= 2)
    drawTrail(g, contentRect(video, w, h), clip.trail, clock(), { color: col, scale: s, label: { text: `${code}  ${v.toFixed(0)} km/h`, font: `600 ${12 * s}px ${font}` } });
  // race clock in the corner: time big, distance small
  const x = 12 * s, y = h - 66 * s, bw = 220 * s, bh = 54 * s;
  g.fillStyle = 'rgba(8,16,28,0.62)';
  g.beginPath(); g.roundRect(x, y, bw, bh, 12 * s); g.fill();
  g.fillStyle = col; g.fillRect(x, y + 12 * s, 3 * s, bh - 24 * s);
  g.fillStyle = '#fff'; g.textBaseline = 'alphabetic';
  g.font = `600 ${20 * s}px ${font}`; g.fillText(`${(u - a.start).toFixed(2)} s · ${v.toFixed(0)} km/h`, x + 12 * s, y + 28 * s);
  g.font = `400 ${11.5 * s}px ${font}`; g.fillStyle = 'rgba(255,255,255,0.75)';
  g.fillText(`${fmtM(d)} · ${near ? 'estimated' : 'lower confidence'}`, x + 12 * s, y + 44 * s);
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
  pause(); seekTo(d, true);
});
addEventListener('themechange', () => { if (result) update(); });
addEventListener('resize', () => { if (result && !playing) update(); });

// ---------- playback ----------
let rate = 1;
function loop() {
  if (!playing) return;
  const v = $('vidA');
  if (activeA && !v.seeking && v.readyState >= 2) {
    const end = Math.min(sectionA.end, result.athletes[A].finish);
    if (utcOf(activeA, v.currentTime) >= end) advanceFrom(end);
  }
  if (playing) { update(); requestAnimationFrame(loop); }
}
function setPlayButton(on) {
  $('play').classList.toggle('playing', on);
  $('play').setAttribute('aria-label', on ? 'Pause' : 'Play');
}
function play() {
  if (!activeA) {
    const next = nextSection(here.uA);
    if (!next) return;
    const u = Math.max(here.uA, next.start);
    setCameraA(next, u);
    update(here.d, u);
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
function nextSection(u, previous = null) {
  return videoSections(A).filter((section) => section.start < result.athletes[A].finish && section.end > u + 1e-6
    && (section.clip !== previous?.clip || section.start !== previous.start))
    .sort((x, y) => x.start - y.start)[0];
}
function advanceFrom(u) {
  const end = result.athletes[A].finish;
  const next = nextSection(u, sectionA);
  if (!next || u >= end) {
    pause();
    seekTo(result.athletes[A].distance(Math.min(u, end)));
    return;
  }
  const handoff = Math.max(u, next.start);
  setCameraA(next, handoff, true);
  update(here.d, handoff);
}
$('vidA').addEventListener('ended', () => {
  const v = $('vidA');
  if (playing && activeA && v.ended) advanceFrom(Math.min(utcOf(activeA, v.currentTime), sectionA.end));
});
for (const b of document.querySelectorAll('.rate button')) {
  b.addEventListener('click', () => {
    rate = Number(b.dataset.rate);
    document.querySelectorAll('.rate button').forEach((x) => setRadio(x, x === b));
    $('vidA').playbackRate = rate; $('vidB').playbackRate = rate;
  });
}
addEventListener('keydown', (e) => {
  if (!result || $('results').hidden || !$('howto').hidden || !(e.target instanceof Element)
      || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey
      || e.target.closest('input, button, select, textarea, a, summary, [contenteditable]')) return;
  if (e.key === ' ') { e.preventDefault(); if (playing) pause(); else play(); }
  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { pause(); seekTo(sliders.at.get() + (e.key === 'ArrowRight' ? 10 : -10), true); }
});
