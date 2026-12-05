'use strict';
// Scoring in scripts/model-eval.js with a hand-made forecast: no sidecar.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { score, truthAt, persistenceAt, origins } = require('../scripts/model-eval');

const T0 = Date.UTC(2026, 11, 2, 12);
const S = 1000;
// 5 s samples for an hour: PM2.5 20 for 30 min, then 40.
const samples = [];
for (let s = 0; s <= 3600; s += 5) samples.push({ t_ms: T0 + s * S, pm25: s < 1800 ? 20 : 40, pm_contaminated: false, reboot_warmup: false });

test('truth needs 4 of 5 minutes; persistence is the last minute; flagged PM is ignored', () => {
  assert.equal(truthAt(samples, T0 + 600 * S), 20);
  assert.equal(truthAt(samples, T0 + 3600 * S), null); // only 2.5 minutes of data around it
  assert.equal(persistenceAt(samples, T0 + 600 * S), 20);
  const flagged = samples.map((x) => ({ ...x, pm_contaminated: true }));
  assert.equal(persistenceAt(flagged, T0 + 600 * S), null);
  assert.equal(origins(samples, 60000).length, 60);
});

test('paired MAE, skill and p10-p90 coverage at 10 and 30 min', () => {
  // Origin at 25 min: truth at 35 min = 40 and at 55 min = 40; persistence 20 (error 20 each).
  const fc = { h10: { p10: 30, p50: 38, p90: 45 }, h30: { p10: 10, p50: 30, p90: 35 } };
  const r = score(samples, [{ t0: T0 + 1500 * S, fc }, { t0: T0 + 1560 * S, fc: null }]);
  assert.deepEqual(r['10min'], { n: 1, mae_model: 2, mae_persistence: 20, skill_vs_persistence_pct: 90, p10_p90_coverage_pct: 100 });
  assert.deepEqual(r['30min'], { n: 1, mae_model: 10, mae_persistence: 20, skill_vs_persistence_pct: 50, p10_p90_coverage_pct: 0 });
});
