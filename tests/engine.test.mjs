import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { placePoints, athleteCurve } from '../site/lib/engine.js';
const fx = JSON.parse(readFileSync(new URL('./engine-fixture.json', import.meta.url)));
test('placePoints matches the Python engine on synthetic data', () => {
  const { x, scale } = placePoints(fx.t, fx.v, fx.L);
  x.forEach((v, k) => assert.ok(Math.abs(v - fx.x[k]) < 0.05, `point ${k}: ${v} vs ${fx.x[k]}`));
  assert.ok(Math.abs(scale - fx.s) < 1e-4);
});
test('athleteCurve matches scipy PCHIP value and slope', () => {
  const { x } = placePoints(fx.t, fx.v, fx.L);
  const c = athleteCurve(fx.t[0], x);
  fx.probe.forEach((p, i) => {
    assert.ok(Math.abs(c.value(p) - fx.d[i]) < 0.05, `d ${c.value(p)} vs ${fx.d[i]}`);
    assert.ok(Math.abs(c.slope(p) - fx.sp[i]) < 0.01, `v ${c.slope(p)} vs ${fx.sp[i]}`);
  });
});
