'use strict';
// Phase P1 TPF evaluation (forecast-eval.js --tpf-synthetic). Synthetic data; hand-derived cases.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  reactiveActivations, scoreActivations, summarizePolicy, evaluateTpfSynthetic, tpfSyntheticScenarios, main,
} = require('../scripts/forecast-eval');

const MIN = 60000;
const T0 = Date.UTC(2026, 0, 1);
// Truth: 0 until minute 10, then 40 (action 35 crossed at exactly minute 10). One point per minute.
const truths = Array.from({ length: 40 }, (_, m) => ({ t_ms: T0 + m * MIN, value: m < 10 ? 0 : 40 }));

test('scoring: lead time, missed events and false alarms (hand-derived)', () => {
  // Activation 5 min before the crossing: lead +300 s; truth >= action within 15 min -> not false.
  assert.deepEqual(scoreActivations([T0 + 5 * MIN], truths, 35), {
    crossing_ms: T0 + 10 * MIN, events: 1, detected: 1, missed: 0, lead_ms: 5 * MIN, activations: 1, false_alarms: 0,
  });
  // Activation 2 min after the crossing: lead -120 s (reactive-style lag), still detected.
  assert.equal(scoreActivations([T0 + 12 * MIN], truths, 35).lead_ms, -2 * MIN);
  // Activation 30 min after the crossing is outside the +10 min window: missed.
  const late = scoreActivations([T0 + 21 * MIN], truths, 35);
  assert.equal(late.missed, 1); assert.equal(late.detected, 0); assert.equal(late.lead_ms, null);
  // No crossing at all: every activation is a false alarm; no events.
  const flat = truths.map((p) => ({ ...p, value: 0 }));
  assert.deepEqual(scoreActivations([T0 + MIN, T0 + 20 * MIN], flat, 35), {
    crossing_ms: null, events: 0, detected: 0, missed: 0, lead_ms: null, activations: 2, false_alarms: 2,
  });
  // Activation 25 min early: no exceedance within its 15-min confirmation window -> false alarm,
  // and outside the 20-min detection window -> the event is missed.
  const early = scoreActivations([T0 - 15 * MIN], truths, 35);
  assert.equal(early.false_alarms, 1); assert.equal(early.missed, 1);
});

test('reactive baseline: acts only on value >= action, optional debounce, ignores flagged samples', () => {
  const s = [40, 10, 40, 40, 40, 10].map((v, i) => ({ t_ms: T0 + i * 10000, value: v }));
  assert.deepEqual(reactiveActivations(s, 35, 1), [T0, T0 + 20000]);
  assert.deepEqual(reactiveActivations(s, 35, 3), [T0 + 40000]);
  const mist = s.map((x) => ({ ...x, mist_contaminated: true }));
  assert.deepEqual(reactiveActivations(mist, 35, 1), []);
  assert.deepEqual(reactiveActivations([{ t_ms: T0, value: 35 }], 35, 1), [T0]); // >= is inclusive
});

test('policy summary aggregates counts and lead-time statistics', () => {
  const sum = summarizePolicy([
    { events: 1, detected: 1, missed: 0, lead_ms: 60000, activations: 1, false_alarms: 0 },
    { events: 1, detected: 1, missed: 0, lead_ms: -20000, activations: 2, false_alarms: 1 },
    { events: 1, detected: 0, missed: 1, lead_ms: null, activations: 0, false_alarms: 0 },
  ]);
  assert.equal(sum.events, 3); assert.equal(sum.detected, 2); assert.equal(sum.missed, 1);
  assert.deepEqual(sum.lead_s, { n: 2, min: -20, median: 20, max: 60, mean: 20, before_crossing: 1 });
  assert.equal(sum.false_alarm_rate, 1 / 3);
});

test('synthetic evaluation is deterministic, labelled synthetic-only, and covers every family', () => {
  const a = evaluateTpfSynthetic({ seedsPerCase: 1 });
  const b = evaluateTpfSynthetic({ seedsPerCase: 1 });
  assert.deepEqual(a, b);
  assert.equal(a.synthetic_only, true);
  assert.match(a.note, /SYNTHETIC/); assert.match(a.note, /PLACEHOLDER/);
  assert.deepEqual(Object.keys(a.by_family).sort(), ['co2_near_miss', 'co2_rise', 'pm25_mist_flagged',
    'pm25_near_miss', 'pm25_noisy_flat', 'pm25_outliers', 'pm25_rise']);
  for (const policy of ['tpf', 'reactive', 'reactive_debounced']) assert.ok(a.overall[policy]);
  assert.equal(tpfSyntheticScenarios(2).length, 2 * 14);
  // Guard rails on these synthetic families (not claims about real rooms):
  assert.ok(a.by_family.co2_rise.tpf.lead_s.min > 0, 'TPF should lead the slow CO2 rises');
  assert.equal(a.by_family.pm25_outliers.tpf.activations, 0);
  assert.equal(a.by_family.pm25_mist_flagged.tpf.activations, 0);
  assert.ok(a.by_family.pm25_outliers.reactive.false_alarms > 0, 'single-sample reactive reacts to outliers');
});

test('CLI: existing --input behaviour is unchanged; --tpf-synthetic validates --seeds', () => {
  const log = console.log;
  const lines = [];
  console.log = (x) => lines.push(String(x));
  try {
    assert.equal(main([]), 2); // usage, as before
    assert.equal(main(['--help']), 0);
    assert.match(lines[0], /--input <series.csv\|series.json>/);
    assert.throws(() => main(['--tpf-synthetic', '--seeds', '0']), /--seeds/);
    assert.equal(main(['--tpf-synthetic', '--seeds', '1']), 0);
    assert.equal(JSON.parse(lines.at(-1)).synthetic_only, true);
  } finally {
    console.log = log;
  }
});

test('P1b actuation (synthetic): labelled synthetic-only; mist/PM separation and CO2 alerts behave as designed', () => {
  const { evaluateActuationSynthetic } = require('../scripts/forecast-eval');
  const r = evaluateActuationSynthetic({ seedsPerCase: 1 });
  assert.equal(r.synthetic_only, true);
  assert.match(r.note, /SYNTHETIC/); assert.match(r.note, /PLACEHOLDER/);
  assert.deepEqual(Object.keys(r.by_family), ['dry_clean', 'dry_cooking', 'humid_cooking', 'co2_occupancy']);
  const dry = r.by_family.dry_clean;
  // Guard rails on invented data (not claims about real rooms):
  assert.ok(dry.tpf_decision.mist_on_min > 0 && dry.tpf_decision.pm_samples_excluded > 0, 'dry air mists, mist PM excluded');
  assert.ok(dry.reactive.fan_activations > dry.tpf_decision.fan_activations, 'mist-blind reactive fan chatters');
  assert.equal(r.by_family.humid_cooking.tpf_decision.mist_on_min, 0);
  assert.equal(r.by_family.co2_occupancy.tpf_decision.ventilate_alerts, 1);
  assert.equal(r.by_family.co2_occupancy.reactive.ventilate_alerts, 0);
});
