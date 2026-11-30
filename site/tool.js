import { parseClipName, readTimecode, surveyClip } from './lib/media.js';
import { analyse, CAL } from './lib/analysis.js';
import { resultsCsv } from './lib/results.js';
import { compare, coachingSummary, timeAtDistance } from './lib/summary.js';
import { parseGpsCsv, detectClockOffset, scoreAgainstGps } from './lib/gps.js';

const $ = (id) => document.getElementById(id);
const clips = []; // { file, athlete, pos, row, clock, survey }
const gps = {};   // code -> parsed GPS (optional)
let result = null, rows = [], playing = false;

function addFiles(list) {
  for (const file of list) {
    const p = parseClipName(file.name);
    if (!p || clips.some((c) => c.file.name === file.name)) continue;
    const tr = document.createElement('tr');
    const td = (t) => { const e = document.createElement('td'); e.textContent = t; return e; };
    tr.append(td(p.athlete), td(`POS${p.pos}`), td(file.name), td('waiting'));
    clips.push({ file, ...p, row: tr });
  }
  clips.sort((a, b) => a.athlete.localeCompare(b.athlete) || a.pos - b.pos);
  const body = $('clipTable').tBodies[0];
  body.replaceChildren(...clips.map((c) => c.row));
  $('clipTable').hidden = clips.length === 0;
  const athletes = new Set(clips.map((c) => c.athlete));
  $('run').disabled = athletes.size < 1;
  $('status').textContent = clips.length ? `${clips.length} clips, ${athletes.size} athletes.` : 'No clips named ATHLETE_..._POSn found.';
}

$('files').addEventListener('change', (e) => addFiles(e.target.files));
$('gpsFiles').addEventListener('change', async (e) => {
  for (const f of e.target.files) {
    try { const g = parseGpsCsv(await f.text()); if (g.code) gps[g.code] = g; }
    catch (err) { $('status').textContent = `${f.name}: ${err.message}`; }
  }
  $('status').textContent = `${Object.keys(gps).length} GPS file(s) loaded for checking: ${Object.keys(gps).join(', ')}.`;
});
$('drop').addEventListener('dragover', (e) => e.preventDefault());
$('drop').addEventListener('drop', (e) => { e.preventDefault(); addFiles(e.dataTransfer.files); });

$('run').addEventListener('click', async () => {
  $('run').disabled = true;
  const cal = { ...CAL, clockOffsetS: Number($('offset').value) };
  try {
    for (const c of clips) {
      if (!c.clock) { c.row.children[3].textContent = 'reading timecode'; c.clock = await readTimecode(c.file); }
      c.row.children[3].textContent = c.survey ? `timecode ${c.clock.first} to ${c.clock.last}` : 'queued';
    }
    // camera motion: a few clips at a time, each in its own worker
    const queue = clips.filter((c) => !c.survey);
    const lanes = Math.max(1, Math.min(3, Math.floor((navigator.hardwareConcurrency || 4) / 2)));
    let done = clips.length - queue.length;
    await Promise.all(Array.from({ length: lanes }, async () => {
      while (queue.length) {
        const c = queue.shift(), cell = c.row.children[3];
        c.survey = await surveyClip(c.file, { onProgress: (t) => { cell.textContent = `camera motion ${t.toFixed(0)} s`; } });
        cell.textContent = `timecode ${c.clock.first} to ${c.clock.last}`;
        $('status').textContent = `Analysed ${++done} of ${clips.length} clips.`;
      }
    }));
    const athletes = {};
    for (const c of clips) (athletes[c.athlete] ||= []).push({ pos: c.pos, clock: c.clock, survey: c.survey });
    const course = { length: Number($('length').value), startAltitude: Number($('startAlt').value), finishAltitude: Number($('finishAlt').value) };
    result = analyse(athletes, course, { cal });
    const withGps = Object.fromEntries(Object.entries(gps).filter(([c]) => result.athletes[c]));
    let clockNote = '';
    if (Object.keys(withGps).length) {
      const det = detectClockOffset(result, withGps, cal.clockOffsetS);
      if (Number.isFinite(det.offset)) {
        cal.clockOffsetS = Math.round(det.offset * 1000) / 1000;
        $('offset').value = cal.clockOffsetS;
        result = analyse(athletes, course, { cal });
        clockNote = `Timecode clock offset measured from ${det.samples} start and finish times: ${cal.clockOffsetS.toFixed(3)} s (applied).`;
      }
    }
    result.course = course; result.cal = cal;
    showGpsCheck(withGps, clockNote);
    showResults();
    $('status').textContent = 'Done. Pick two athletes and a camera to compare.';
  } catch (err) {
    $('status').textContent = `Could not analyse the clips: ${err.message}`;
  } finally { $('run').disabled = false; }
});

function showGpsCheck(withGps, note) {
  const codes = Object.keys(withGps);
  $('gpsCheck').hidden = codes.length === 0;
  if (!codes.length) return;
  $('gpsClock').textContent = note;
  const td = (t) => { const e = document.createElement('td'); e.textContent = t; return e; };
  $('gpsTable').tBodies[0].replaceChildren(...codes.map((c) => {
    const s = scoreAgainstGps(result.athletes[c], withGps[c]), tr = document.createElement('tr');
    tr.append(td(c), td(`${s.speedMae.toFixed(1)} km/h`), td(`${s.distanceMae.toFixed(0)} m`), td(`${s.startError >= 0 ? '+' : ''}${s.startError.toFixed(2)} s`));
    return tr;
  }));
}

function showResults() {
  const codes = Object.keys(result.athletes);
  for (const [sel, i] of [[$('athA'), 0], [$('athB'), 1]]) {
    sel.replaceChildren(...codes.map((c) => new Option(c, c)));
    sel.value = codes[Math.min(i, codes.length - 1)];
  }
  $('pos').replaceChildren(...result.positions.map((p) => new Option(`POS${p}`, p)));
  const links = codes.map((c) => {
    const url = URL.createObjectURL(new Blob([resultsCsv(c, result.athletes[c], { clockOffsetS: result.cal.clockOffsetS })], { type: 'text/csv' }));
    const a = document.createElement('a'); a.href = url; a.download = `${c}_results.csv`; a.textContent = `${c}_results.csv`; return a;
  });
  $('downloads').replaceChildren(...links);
  $('results').hidden = false;
  refresh();
}

const clipFor = (code, pos) => clips.find((c) => c.athlete === code && c.pos === Number(pos));
const utcOf = (c, media) => c.clock.intercept + c.clock.slope * media - result.cal.clockOffsetS;
const mediaOf = (c, utc) => (utc + result.cal.clockOffsetS - c.clock.intercept) / c.clock.slope;

function refresh() {
  const A = $('athA').value, B = $('athB').value, pos = $('pos').value;
  const ca = clipFor(A, pos), cb = clipFor(B, pos);
  for (const [v, c, cap, code] of [[$('vidA'), ca, $('capA'), A], [$('vidB'), cb, $('capB'), B]]) {
    if (v.dataset.name !== (c ? c.file.name : '')) {
      if (v.src) URL.revokeObjectURL(v.src);
      v.src = c ? URL.createObjectURL(c.file) : '';
      v.dataset.name = c ? c.file.name : '';
    }
    cap.textContent = c ? `${code}, camera POS${pos}` : `${code}: no clip from POS${pos}`;
  }
  const ks = result.pointPos.map((p, j) => (p === Number(pos) ? j + 1 : -1)).filter((j) => j > 0);
  const pass = ks.map((j) => result.athletes[A].passages[j]).find(Number.isFinite);
  if (ca) {
    const v = $('vidA'), target = Number.isFinite(pass) ? Math.max(0, mediaOf(ca, pass) - 2) : 0;
    const seek = () => { v.currentTime = target; };
    if (v.readyState >= 1) seek(); else v.addEventListener('loadedmetadata', seek, { once: true });
  }
  rows = compare(result.athletes[A], result.athletes[B], result.course.length);
  drawChart(A, B);
  const edges = [0, ...result.points.slice(1, -1), result.course.length];
  $('summary').replaceChildren(...coachingSummary(A, B, rows, edges).map((t) => { const li = document.createElement('li'); li.textContent = t; return li; }));
}
['athA', 'athB', 'pos'].forEach((id) => $(id).addEventListener('change', () => { playing = false; refresh(); }));

const esc = (t) => String(t).replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);
function drawChart(A0, B0, cursor = null) {
  const A = esc(A0), B = esc(B0);
  const svg = $('chart'), W = 900, H = 260, L = result.course.length, pad = 40;
  const x = (d) => pad + ((W - 2 * pad) * d) / L;
  const vmax = Math.max(60, ...rows.map((r) => Math.max(r.va, r.vb))) * 1.05;
  const gmax = Math.max(0.2, ...rows.map((r) => Math.abs(r.gap))) * 1.1;
  const ys = (v) => 20 + (130 * (1 - v / vmax)), yg = (g) => 205 - (45 * g) / gmax;
  const path = (key, y) => rows.map((r, i) => `${i ? 'L' : 'M'}${x(r.d).toFixed(1)},${y(r[key]).toFixed(1)}`).join('');
  const seen = rows.filter((r) => !r.seen).map((r) => `<rect x="${x(r.d - 5)}" y="15" width="${x(10) - pad}" height="${H - 35}" fill="#ffffff08"/>`).join('');
  svg.innerHTML = `${seen}
    <text x="${pad}" y="14" fill="#8fa3b3" font-size="12">Speed (km/h): <tspan fill="#63c5ff">${A}</tspan> / <tspan fill="#ffb35c">${B}</tspan>. Shaded: no footage, interpolated.</text>
    <path d="${path('va', ys)}" fill="none" stroke="#63c5ff" stroke-width="2"/><path d="${path('vb', ys)}" fill="none" stroke="#ffb35c" stroke-width="2"/>
    <text x="${pad}" y="168" fill="#8fa3b3" font-size="12">Gap at the same point (s): above the line ${A} is ahead</text>
    <line x1="${pad}" x2="${W - pad}" y1="${yg(0)}" y2="${yg(0)}" stroke="#23323f"/>
    <path d="${path('gap', yg)}" fill="none" stroke="#59d39c" stroke-width="2"/>
    ${[50, 100].filter((v) => v < vmax).map((v) => `<line x1="${pad}" x2="${W - pad}" y1="${ys(v)}" y2="${ys(v)}" stroke="#ffffff14"/><text x="${pad - 4}" y="${ys(v) + 4}" fill="#8fa3b3" font-size="10" text-anchor="end">${v}</text>`).join('')}
    <text x="${pad - 4}" y="${yg(gmax / 1.1) + 4}" fill="#8fa3b3" font-size="10" text-anchor="end">+${(gmax / 1.1).toFixed(1)}</text><text x="${pad - 4}" y="${yg(-gmax / 1.1) + 4}" fill="#8fa3b3" font-size="10" text-anchor="end">-${(gmax / 1.1).toFixed(1)}</text>
    <text x="${W - pad}" y="${H - 4}" fill="#8fa3b3" font-size="11" text-anchor="end">${L} m</text><text x="${pad}" y="${H - 4}" fill="#8fa3b3" font-size="11">0 m</text>
    ${cursor !== null ? `<line x1="${x(cursor)}" x2="${x(cursor)}" y1="15" y2="${H - 20}" stroke="#e7eef4" stroke-dasharray="3 3"/>` : ''}`;
}

function overlay(canvas, video, code, a, u, gapText) {
  const w = (canvas.width = canvas.clientWidth * devicePixelRatio), h = (canvas.height = canvas.clientHeight * devicePixelRatio);
  const g = canvas.getContext('2d'); g.clearRect(0, 0, w, h);
  const s = devicePixelRatio, v = a.speed(u) * 3.6, d = a.distance(u), conf = a.confidence(u);
  g.fillStyle = '#000a'; g.fillRect(8 * s, h - 62 * s, 300 * s, 54 * s);
  g.fillStyle = '#e7eef4'; g.font = `${15 * s}px system-ui`;
  g.fillText(code, 16 * s, h - 42 * s);
  g.font = `bold ${20 * s}px ui-monospace, monospace`;
  const txt = Number.isFinite(v) ? `${v.toFixed(0)} km/h  ${(u - a.start).toFixed(2)} s  ${Number.isFinite(d) ? d.toFixed(0) : '-'} m` : 'outside the run';
  g.fillText(txt, 16 * s, h - 18 * s);
  g.font = `${12 * s}px system-ui`; g.fillStyle = conf > 0.6 ? '#59d39c' : '#ffb35c';
  g.fillText(conf > 0.6 ? 'near a camera passage' : 'interpolated', 200 * s, h - 42 * s);
  if (gapText) { g.fillStyle = '#000a'; g.font = `bold ${16 * s}px ui-monospace, monospace`; const tw = g.measureText(gapText).width; g.fillRect(w - tw - 24 * s, 8 * s, tw + 16 * s, 30 * s); g.fillStyle = '#e7eef4'; g.fillText(gapText, w - tw - 16 * s, 29 * s); }
}

function tick() {
  if (!result) return;
  const A = $('athA').value, B = $('athB').value, pos = $('pos').value, ca = clipFor(A, pos), cb = clipFor(B, pos);
  const a = result.athletes[A], b = result.athletes[B];
  if (ca) {
    const ua = utcOf(ca, $('vidA').currentTime), d = a.distance(ua);
    let gap = '';
    if (cb && Number.isFinite(d)) {
      const ub = timeAtDistance(b, d);
      if (Number.isFinite(ub)) {
        const want = mediaOf(cb, ub), vb = $('vidB');
        if (want >= 0 && want <= (vb.duration || 0) && Math.abs(vb.currentTime - want) > 0.08) vb.currentTime = want;
        const dt = (ub - b.start) - (ua - a.start);
        gap = Math.abs(dt) < 0.005 ? 'level' : `${dt > 0 ? A : B} +${Math.abs(dt).toFixed(2)} s`;
        overlay($('ovB'), vb, B, b, ub, gap);
      }
    }
    overlay($('ovA'), $('vidA'), A, a, ua, '');
    if (Number.isFinite(d)) drawChart(A, B, d);
  }
  if (playing) requestAnimationFrame(tick);
}

$('play').addEventListener('click', () => {
  playing = !playing;
  $('play').textContent = playing ? 'Pause' : 'Play';
  const va = $('vidA');
  if (playing) { va.play(); requestAnimationFrame(tick); } else { va.pause(); $('vidB').pause(); }
});
$('vidA').addEventListener('seeked', tick);
$('vidA').addEventListener('ended', () => { playing = false; $('play').textContent = 'Play'; });
