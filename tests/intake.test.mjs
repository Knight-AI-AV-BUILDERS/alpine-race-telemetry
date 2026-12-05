import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assignment, clipEntry, fileKind, placeClocks, sameFile } from '../site/lib/intake.js';
import { resultsCsv } from '../site/lib/results.js';

test('recognizes content and permits manual labels for an arbitrary name', async () => {
  const a = new File(['0000ftyp000000000001'], 'take 001.bin');
  const duplicate = new File(['0000ftyp000000000001'], 'renamed.mov');
  const other = new File(['0000ftyp000000000002'], 'take 001.bin');
  assert.equal(await fileKind(a), 'movie');
  assert.equal(await fileKind(new File(['pretend video'], 'bad.mp4')), 'invalid');
  assert.equal(clipEntry(a, 'movie').nameInput, '');
  assert.equal(clipEntry(new File([], 'Alex Kim CAM 03.MOV'), 'movie').nameInput, 'ALEX KIM');
  assert.deepEqual(assignment('  Alex   Kim ', '03'), { athlete: 'ALEX KIM', pos: 3 });
  assert.equal(assignment('Alex', '0'), null);
  assert.equal(await sameFile(a, duplicate), true);
  assert.equal(await sameFile(a, other), false);
});

test('organizer race identity includes the dated event and stays separate from the clip assignment', () => {
  const entry = (name) => clipEntry(new File([], name), 'movie');
  const start = entry('ADRSEJ_251203_BEAVERCREEK_DH_GJNKJ2_POS1.MP4');
  assert.equal(start.nameInput, 'ADRSEJ');
  assert.equal(start.posInput, '1');
  assert.equal(start.raceKey, '251203_BEAVERCREEK_DH_GJNKJ2');
  assert.notEqual(entry('ADRSEJ_251204_BEAVERCREEK_DH_GJNKJ2_POS8.MP4').raceKey, start.raceKey);
  assert.notEqual(entry('ADRSEJ_251203_BEAVERCREEK_DH_OTHER2_POS8.MP4').raceKey, start.raceKey);
  assert.equal(entry('ryacoc_251203_beavercreek_dh_gjnkj2_pos8.mov').raceKey, start.raceKey);
  assert.equal(entry('ADRSEJ_251332_BEAVERCREEK_DH_GJNKJ2_POS1.MP4').raceKey, undefined);
  assert.equal(entry('race take.mp4').raceKey, undefined);
});

test('camera order preserves LTC across midnight and CSV keeps gaps and unknown UTC', () => {
  const clip = (pos, intercept) => ({ pos, clock: { intercept, slope: 1 }, survey: { series: [{ t: 0 }, { t: 5 }] } });
  const timeline = placeClocks([clip(8, 4), clip(1, 86398)]);
  assert.deepEqual(timeline.map((row) => row.start), [86398, 86404]);
  const run = { start: 86404, spans: [[86404, 86404.2], [86406, 86406.2]], passages: [86404, 86406.2],
    distance: (u) => (u - 86404) * 10, speed: () => 10, confidence: () => 0.5 };
  const [header, ...rows] = resultsCsv('ALPINE, TWO', run, { utcKnown: false }).trimEnd().split('\n');
  assert.match(header, /^athlete,time_utc,run_elapsed_s,distance_m,speed_kmh,/);
  assert.equal(rows.length, 6);
  assert.match(rows[0], /^"ALPINE, TWO",,0\.00,0\.0,36\.0,0\.50,interpolated estimate,00:00:04\.000$/);
  assert.match(rows[3], /^"ALPINE, TWO",,2\.00,/);
});
