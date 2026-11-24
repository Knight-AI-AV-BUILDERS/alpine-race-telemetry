/* Data model shared by the browser and dependency-free Node tests. Times are integer microseconds. */
(() => {
  'use strict';
  const US = 1_000_000;
  const MAX_GAP = 250_000;
  const fail = (message) => { throw new Error(message); };
  const integer = (x, min, max) => Number.isSafeInteger(x) && x >= min && x <= max;
  const number = (x, min, max) => Number.isFinite(x) && x >= min && x <= max;
  const between = (a, b, w) => a + (b - a) * w;
  const atTick = (tick, rate) => Math.round(tick * US / rate);
  const signed = (n) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toFixed(2)}`;

  function floorIndex(items, t, read = (x) => x.tUs) {
    let low = 0, high = items.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (read(items[mid]) <= t) low = mid + 1; else high = mid;
    }
    return low - 1;
  }

  function validate(raw) {
    if (!raw || raw.version !== 1 || !['DH', 'SG'].includes(raw.discipline)) fail('Expected a version 1 Downhill or Super-G bundle.');
    if (typeof raw.title !== 'string' || !raw.title.trim()) fail('The clip needs a title.');
    if (!integer(raw.width, 1, 8192) || !integer(raw.height, 1, 8192)) fail('Invalid frame dimensions.');
    if (!Array.isArray(raw.frames) || raw.frames.length < 2 || raw.frames.length > 3600) fail('A short bundle must contain 2 to 3,600 source frames.');
    const demo = raw.kind === 'demo';
    if (!demo && raw.kind !== 'source') fail('Unknown media kind.');
    const ids = new Set();
    raw.frames.forEach((f, i) => {
      if (!f || !integer(f.tUs, 0, 30 * US) || (!i ? f.tUs !== 0 : f.tUs <= raw.frames[i-1].tUs)) fail(`Invalid source timestamp at frame ${i}.`);
      if (!demo && (typeof f.file !== 'string' || !/^frames\/\d{6}\.webp$/.test(f.file) || ids.has(f.file))) fail(`Invalid or repeated frame file at ${i}.`);
      if (!demo) ids.add(f.file);
    });
    const durationUs = raw.frames.at(-1).tUs;
    let expanded = null;
    if (!demo && raw.expanded != null) {
      expanded = raw.expanded;
      if (typeof expanded.method !== 'string' || !expanded.method.trim() || !Array.isArray(expanded.frames) || expanded.frames.length < 2 || expanded.frames.length > 7201) fail('Invalid expanded-frame bundle.');
      expanded.frames.forEach((f,i) => {
        if (!f || !integer(f.tUs,0,durationUs) || (!i ? f.tUs!==0 : f.tUs<=expanded.frames[i-1].tUs)) fail('Expanded timestamps must increase from zero within the original clip.');
        const original=raw.frames[floorIndex(raw.frames,f.tUs)];
        if (f.tUs!==original.tUs && (typeof f.file!=='string' || !/^expanded\/\d{6}\.webp$/.test(f.file) || ids.has(f.file))) fail('An in-between frame needs its own expanded image.');
        if(f.tUs!==original.tUs)ids.add(f.file);
      });
      if(expanded.frames.at(-1).tUs!==durationUs)fail('Expanded timeline must end on the last original frame.');
    }
    const observations = raw.observations ?? [];
    const matches = raw.matches ?? [];
    if (!Array.isArray(observations) || !Array.isArray(matches) || observations.length > raw.frames.length || matches.length > raw.frames.length) fail('Invalid annotation lists.');
    const used = new Set();
    const points = observations.map((o) => {
      if (!o || !integer(o.frame, 0, raw.frames.length - 1) || used.has(o.frame)) fail('Observations must refer to unique source frames.');
      used.add(o.frame);
      if (typeof o.shot !== 'string' || !o.shot.trim() || !['manual', 'tracker', 'simulated'].includes(o.origin) || (!demo && o.origin === 'simulated')) fail('Each observation needs a shot and provenance.');
      if (o.visible !== false && (!number(o.x, 0, 1) || !number(o.y, 0, 1))) fail('Subject coordinates must be normalized.');
      if (o.confidence != null && !number(o.confidence, 0, 1)) fail('Confidence must be between zero and one.');
      if (o.speed != null && (!number(o.speed.kmh, 0, 350) || !['broadcast', 'calibrated', 'manual', 'simulated'].includes(o.speed.origin) || (!demo && o.speed.origin === 'simulated') || typeof o.speed.evidence !== 'string' || !o.speed.evidence.trim() || (o.speed.uncertaintyKmh != null && !number(o.speed.uncertaintyKmh, 0, 350)))) fail('A speed estimate needs a valid value and evidence.');
      return {...o, tUs: raw.frames[o.frame].tUs};
    }).sort((a, b) => a.tUs - b.tUs);
    const landmarks = matches.map((a, i) => {
      if (!a || !integer(a.frame, 0, raw.frames.length - 1) || !integer(a.refUs, 0, 120 * US) || (a.uncertaintyUs!=null && !integer(a.uncertaintyUs,0,5*US)) || typeof a.label !== 'string' || !a.label.trim() || typeof a.evidence !== 'string' || !a.evidence.trim()) fail('Every matched landmark needs a source frame, reference time, and evidence.');
      if (i && (a.frame <= matches[i-1].frame || a.refUs <= matches[i-1].refUs)) fail('Matched landmarks must increase in both runs.');
      return {...a, tUs: raw.frames[a.frame].tUs};
    });
    return {...raw, demo, expanded, observations, matches, points, landmarks, durationUs};
  }

  function select(run, mode, index) {
    const expanded = mode === 'expanded' && Boolean(run.demo || run.expanded);
    const end = expanded ? (run.demo ? Math.floor(run.durationUs * 240 / US) : run.expanded.frames.length-1) : run.frames.length - 1;
    const i = Math.min(end, Math.max(0, Math.trunc(index) || 0));
    const tUs = expanded ? (run.demo ? atTick(i, 240) : run.expanded.frames[i].tUs) : run.frames[i].tUs;
    const source = floorIndex(run.frames, tUs);
    return {index: i, end, tUs, source, expanded, between: tUs !== run.frames[source].tUs};
  }

  function atTime(run, mode, tUs) {
    // Choose the last grid point no later than the clock, using the same rounded ticks as select().
    let tick = Math.floor(tUs * 240 / US);
    if (atTick(tick + 1, 240) <= tUs) tick++;
    return select(run, mode, mode === 'expanded' && run.demo ? tick : floorIndex(mode==='expanded' && run.expanded ? run.expanded.frames : run.frames,tUs));
  }

  function frameFile(run, f){return f.expanded && f.between && !run.demo ? run.expanded.frames[f.index].file : run.frames[f.source].file;}

  function bracket(items, tUs) {
    const i = floorIndex(items, tUs);
    if (i < 0) return null;
    const a = items[i];
    if (a.tUs === tUs) return [a, a, 0];
    const b = items[i + 1];
    return b ? [a, b, (tUs - a.tUs) / (b.tUs - a.tUs)] : null;
  }

  function trackAt(run, tUs) {
    const pair = bracket(run.points, tUs);
    if (!pair) return null;
    const [a, b, w] = pair;
    if (a.visible === false || b.visible === false || a.shot !== b.shot || b.tUs - a.tUs > MAX_GAP) return null;
    const confidence = a.confidence == null || b.confidence == null ? null : Math.min(a.confidence, b.confidence);
    return {x: between(a.x, b.x, w), y: between(a.y, b.y, w), confidence, origin: a === b ? a.origin : 'interpolated', shot: a.shot};
  }

  function speedAt(run, tUs) {
    const pair = bracket(run.points, tUs);
    if (!pair) return null;
    const [a, b, w] = pair;
    if (!a.speed || !b.speed || a.shot !== b.shot || b.tUs - a.tUs > MAX_GAP || a.speed.origin !== b.speed.origin) return null;
    return {kmh: between(a.speed.kmh, b.speed.kmh, w), origin: a === b ? a.speed.origin : `interpolated ${a.speed.origin}`, uncertaintyKmh: a.speed.uncertaintyKmh == null || b.speed.uncertaintyKmh == null ? null : Math.max(a.speed.uncertaintyKmh, b.speed.uncertaintyKmh),evidence:a.speed.evidence===b.speed.evidence?a.speed.evidence:`${a.speed.evidence}; ${b.speed.evidence}`};
  }

  function deltaAt(run, tUs) {
    const pair = bracket(run.landmarks, tUs);
    if (!pair || run.landmarks.length < 2) return null;
    const [a, b, w] = pair;
    const first = run.landmarks[0];
    const d = (tUs - first.tUs) - (between(a.refUs, b.refUs, w) - first.refUs);
    const bound=a===first && b===first?0:(a.uncertaintyUs==null || b.uncertaintyUs==null || first.uncertaintyUs==null?null:first.uncertaintyUs+Math.max(a.uncertaintyUs,b.uncertaintyUs));
    return {us: Math.round(d), origin: a === b ? 'matched landmark' : 'between matched landmarks',boundUs:bound,evidence:a===b?a.evidence:`${a.evidence}; ${b.evidence}`};
  }

  function sections(run) {
    return run.landmarks.slice(1).map((b, i) => {
      const a = run.landmarks[i];
      return {label: `${a.label} to ${b.label}`, frame: b.frame, changeUs: (b.tUs - a.tUs) - (b.refUs - a.refUs)};
    });
  }

  function fixture(discipline) {
    const sg = discipline === 'SG', rate = 60;
    const frames = Array.from({length: 901}, (_, i) => ({tUs: atTick(i, rate)}));
    const observations = frames.map(({tUs}, frame) => {
      const s = tUs / US;
      const x = .51 + (sg ? .21 : .17) * Math.sin(s * (sg ? 1.36 : .87) - .65) + .027 * Math.sin(s * 2.6);
      const y = .57 + .055 * Math.cos(s * 1.3) + .03 * Math.sin(s * .6);
      return {frame, x, y, visible: s < 7.1 || s > 7.43, shot: 'simulated continuous shot', origin: 'simulated', speed: {kmh: (sg ? 84 : 101) + 8 * Math.sin(s * .41) + s * 1.2, origin: 'simulated', evidence: 'Designed motion for interface testing'}};
    });
    const refs = sg ? [0, 4.81, 9.91, 15.12] : [0, 5.24, 10.12, 14.8];
    const matches = ['Entry', 'Upper pitch', 'Traverse', 'Exit'].map((label, i) => ({label, frame: i * 300, refUs: Math.round(refs[i] * US), evidence: 'Simulated equivalent course landmarks'}));
    return validate({version: 1, kind: 'demo', discipline, width: 1280, height: 720, title: sg ? 'Super-G / Traverse' : 'Downhill / Upper pitch', frames, observations, matches, reference: 'Simulated reference line'});
  }

  const api = {US, MAX_GAP, atTick, floorIndex, validate, select, atTime, frameFile, trackAt, speedAt, deltaAt, sections, fixture, signed};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.Alpine = api;
})();
