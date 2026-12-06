import { test } from 'node:test';
import assert from 'node:assert/strict';
import { athleteCode, parseGpsCsv, detectClockOffset, scoreAgainstGps } from '../site/lib/gps.js';
test('athlete codes follow the organizer convention', () => {
  assert.equal(athleteCode('Adrian Smiseth Sejersted'), 'ADRSEJ');
  assert.equal(athleteCode('Ryan Cochran-Siegle'), 'RYACOC');
  assert.equal(athleteCode('Aleksander Aamodt Kilde'), 'ALEKIL');
});
const csv = ['time[ISO-UTC],athlete,run-number,run-elapsed_time[s],distance[m],speed[km/h]',
  ...Array.from({ length: 101 }, (_, i) => `20251203T1823${String(20 + Math.floor(i / 10)).padStart(2, '0')}${String((i % 10) * 100).padStart(3, '0')},Test Athlete,1,${(i / 10).toFixed(2)},${(i * 2.5).toFixed(2)},90.0`)].join('\n');
test('parses a GPS file and recovers a known clock offset', () => {
  const g = parseGpsCsv(csv);
  assert.equal(g.code, 'TESATH');
  assert.equal(g.start, 18 * 3600 + 23 * 60 + 20);
  const a = { start: g.start + 0.1, finish: g.finish - 0.1, spans: [[g.start, g.finish]], distance: (u) => (u - g.start) * 25, speed: () => 25 };
  const r = detectClockOffset({ athletes: { TESATH: a } }, { TESATH: g }, 37);
  assert.ok(Math.abs(r.offset - 37) < 0.11, String(r.offset));
  assert.deepEqual(r.matched, ['TESATH']);
  const s = scoreAgainstGps(a, g);
  assert.ok(s.speedMae < 1e-6 && s.distanceMae < 1e-6);
});

test('rejects incomplete organizer GPS before it can supply run endpoints', () => {
  const [header, first] = csv.split('\n');
  const fileWithLast = (...last) => [header, first, last.join(',')].join('\n');
  assert.throws(() => parseGpsCsv(''), /GPS CSV is empty/);
  assert.throws(() => parseGpsCsv(header), /at least two complete samples/);
  assert.throws(() => parseGpsCsv(header.replace('athlete', 'name')), /organizer GPS CSV/);
  assert.throws(() => parseGpsCsv(fileWithLast('invalid', 'Test Athlete', 0.1, 2.5, 90)), /GPS row 3/);
  assert.throws(() => parseGpsCsv(fileWithLast('20251203T182320100', 'Test Athlete', 0.1, 2.5, 'Infinity')), /GPS row 3/);
  assert.throws(() => parseGpsCsv(fileWithLast('20251203T182320100', 'Test Athlete', '', 2.5, 90)), /GPS row 3/);
  assert.throws(() => parseGpsCsv([header, first, first].join('\n')), /time order/);
  assert.deepEqual(parseGpsCsv('\uFEFF' + csv.replaceAll('\n', '\r\n')), parseGpsCsv(csv));
});

test('GPS from a different run cannot change the shared clock', () => {
  const gps = parseGpsCsv(csv);
  const run = { start: gps.start, finish: gps.finish };
  const result = { athletes: { TESATH: run, SECRAC: run } };
  const shifted = { start: gps.start + 3600, finish: gps.finish + 3600 };
  const wrong = detectClockOffset(result, { TESATH: shifted }, 37);
  assert.ok(Number.isNaN(wrong.offset));
  assert.deepEqual(wrong.unmatched, ['TESATH']);
  const mixed = detectClockOffset(result, { TESATH: { ...gps, finish: gps.finish + 4 }, SECRAC: gps }, 37);
  assert.equal(mixed.offset, 37);
  assert.equal(mixed.samples, 2);
  assert.deepEqual(mixed.matched, ['SECRAC']);
  assert.deepEqual(mixed.unmatched, ['TESATH']);
});
