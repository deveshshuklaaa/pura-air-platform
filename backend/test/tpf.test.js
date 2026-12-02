'use strict';
// TPF engine (Phase P1). Synthetic data only; hand-derived numbers are explained inline.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const tpf = require('../tpf');
const { buildVectors, decodeSamples, FIXTURE } = require('../scripts/tpf-vectors');

const MIN = 60000;
const T0 = Date.UTC(2026, 0, 1);
const close = (a, b, tol = 1e-12) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(a), Math.abs(b)), `${a} != ${b}`);
const series = (n, f, stepMs = 10000) => Array.from({ length: n }, (_, i) => ({ t_ms: T0 + i * stepMs, value: f(i) }));
const PM = { warn: 25, action: 35 };
const evalPm = (samples, now, extra = {}) => tpf.evaluateParameter({ parameter: 'pm25', samples, now, thresholds: PM, ...extra });

test('median of 3 and EWMA smoothing (hand-derived)', () => {
  assert.equal(tpf.median3(1, 100, 2), 2);
  assert.equal(tpf.median3(3, 2, 1), 2);
  assert.equal(tpf.median3(5, 5, 1), 5);
  // values [1,100,2,3,4], alpha .5. Medians: first two reuse median(1,100,2)=2; then 2, 3, 3.
  // EWMA: 2, 2, 2, .5*3+.5*2 = 2.5, .5*3+.5*2.5 = 2.75. The 100 outlier never reaches the output.
  assert.deepEqual(tpf.smooth([1, 100, 2, 3, 4], 0.5), [2, 2, 2, 2.5, 2.75]);
  assert.deepEqual(tpf.smooth([7, 9], 0.5), [7, 8]); // n < 3: no median, EWMA only
});

test('least squares slope per minute and R^2 (hand-derived)', () => {
  const t = [T0, T0 + MIN, T0 + 2 * MIN];
  assert.deepEqual(tpf.regression(t, [1, 3, 5]), { slope: 2, r2: 1 });
  assert.deepEqual(tpf.regression(t, [4, 4, 4]), { slope: 0, r2: 1 });
  // x = -2,-1,0 -> dx -1,0,1; y 0,2,1 -> dy -1,1,0: Sxx 2, Sxy 1, Syy 2 -> slope .5, R^2 = 1/4.
  assert.deepEqual(tpf.regression(t, [0, 2, 1]), { slope: 0.5, r2: 0.25 });
  assert.equal(tpf.regression([T0, T0], [1, 2]), null); // no time variance
});

test('sample acceptance: invalid, mist, future, out-of-order and non-finite samples are ignored', () => {
  const s = [
    { t_ms: T0, value: 1 },
    { t_ms: T0 + 1000, value: 99, invalid: true },
    { t_ms: T0 + 2000, value: 99, mist_contaminated: true },
    { t_ms: T0 + 3000, value: 2 },
    { t_ms: T0 + 3000, value: 3 }, // duplicate time
    { t_ms: T0 + 2500, value: 4 }, // goes back in time
    { t_ms: T0 + 4000, value: Number.NaN },
    { t_ms: T0 + 5000, value: '5' },
    { t_ms: T0 + 9000, value: 6 }, // after now
    null,
  ];
  assert.deepEqual(tpf.acceptSamples(s, T0 + 8000), [{ t: T0, v: 1 }, { t: T0 + 3000, v: 2 }]);
});

test('INSUFFICIENT_DATA: too few samples, short span, stale newest sample, no thresholds', () => {
  const flat = series(31, () => 10); // 0..300 s, every 10 s
  const now = T0 + 300000;
  assert.equal(evalPm(flat, now).status, 'CLEAR');
  assert.equal(evalPm(flat.slice(-19), now).status, 'INSUFFICIENT_DATA'); // 19 < 20
  // 20 samples every 2 s span 38 s < 0.6 * 300 s.
  assert.equal(evalPm(series(20, () => 10, 2000), T0 + 38000).status, 'INSUFFICIENT_DATA');
  // Newest sample 61 s old (> max_sample_age_ms 60 s); 60 s old is still fresh.
  assert.equal(evalPm(flat, now + 61000).status, 'INSUFFICIENT_DATA');
  assert.equal(evalPm(series(36, () => 10), T0 + 410000).status, 'CLEAR');
  const none = tpf.evaluateParameter({ parameter: 'co2', samples: flat, now });
  assert.equal(none.status, 'INSUFFICIENT_DATA');
  assert.equal(none.threshold_action, null);
  assert.equal(none.samples_used, 30); // window is (now - 300 s, now]: t = 0 is excluded
  for (const o of [evalPm(flat.slice(-19), now), none]) {
    assert.equal(o.slope_per_min, null); assert.equal(o.eta_s, null); assert.equal(o.confidence, 0);
  }
});

test('status rule: EXCEEDED, APPROACHING within horizon, CLEAR beyond it, low confidence never triggers', () => {
  const now = T0 + 300000;
  const rising = series(31, (i) => 20 + 0.25 * i); // +1.5 ug/m3 per minute, noise-free
  const a = evalPm(rising, now);
  assert.equal(a.status, 'APPROACHING');
  // Only one sample precedes the window, so the EWMA is still warming up and the fit under-estimates
  // the true 1.5/min (1.41). With 30 samples of warm-up history the slope is 1.5 to 5 decimals.
  assert.ok(a.slope_per_min > 1.35 && a.slope_per_min < 1.5);
  const warm = evalPm(series(61, (i) => 20 + 0.25 * i), T0 + 600000, { thresholds: { warn: 25, action: 40 } });
  assert.ok(Math.abs(warm.slope_per_min - 1.5) < 1e-4, `${warm.slope_per_min}`);
  close(a.eta_s, ((35 - a.current) / a.slope_per_min) * 60);
  assert.ok(a.eta_s <= 600 && a.confidence >= 0.5);
  // confidence = R^2 * min(1, n / (2 * min_samples)) with n = 30 -> R^2 * 0.75. Smoothing runs over the
  // whole history (31 samples); the fit uses the 30 window samples.
  const smoothedHistory = tpf.smooth(rising.map((s) => s.value), 0.3);
  const fit = tpf.regression(rising.slice(1).map((s) => s.t_ms), smoothedHistory.slice(1));
  close(a.confidence, fit.r2 * 0.75);
  close(a.slope_per_min, fit.slope);
  assert.equal(evalPm(rising, now, { config: { horizon_ms: 60000 } }).status, 'CLEAR');
  assert.equal(evalPm(rising, now, { config: { min_confidence: 0.99 } }).status, 'CLEAR');
  assert.notEqual(evalPm(rising, now, { config: { min_confidence: 0.99 } }).eta_s, null); // eta kept for display
  const high = evalPm(series(31, () => 40), now);
  assert.equal(high.status, 'EXCEEDED'); assert.equal(high.eta_s, null);
  const falling = evalPm(series(31, (i) => 30 - 0.1 * i), now);
  assert.equal(falling.status, 'CLEAR'); assert.equal(falling.eta_s, null);
  assert.ok(falling.slope_per_min < 0);
});

test('output shape and source', () => {
  const o = tpf.evaluateParameter({ parameter: 'pm10', samples: series(31, () => 30), now: T0 + 300000, thresholds: { warn: 50, action: 100 }, source: 'edge' });
  assert.deepEqual(Object.keys(o), ['parameter', 'current', 'threshold_warn', 'threshold_action', 'slope_per_min', 'eta_s',
    'status', 'confidence', 'experimental', 'window_s', 'samples_used', 'computed_at', 'source']);
  assert.equal(o.source, 'edge'); assert.equal(o.window_s, 300); assert.equal(o.computed_at, T0 + 300000);
  assert.equal(o.experimental, false);
  assert.throws(() => tpf.evaluateParameter({ parameter: 'voc', samples: [], now: T0 }), /unknown parameter/);
  assert.throws(() => tpf.evaluateParameter({ parameter: 'pm25', samples: [], now: T0, source: 'cloud' }), /source/);
  assert.throws(() => tpf.resolveConfig({ alpha: 0 }), /alpha/);
  assert.throws(() => tpf.resolveConfig({ min_samples: 500 }), /min_samples/);
});

test('window keeps at most 128 samples (edge ring-buffer capacity)', () => {
  const dense = series(400, () => 10, 1000); // 1 Hz: 300 samples in a 5-minute window
  assert.equal(evalPm(dense, T0 + 399000).samples_used, tpf.MAX_WINDOW_SAMPLES);
});

test('MQ135: baseline needs 1 h, is the 24 h median of 5-minute samples, and is always experimental', () => {
  const minute = (n, f) => series(n, f, MIN);
  const short = tpf.evaluateParameter({ parameter: 'mq135', samples: minute(59, () => 900), now: T0 + 58 * MIN });
  assert.equal(short.status, 'INSUFFICIENT_DATA'); assert.equal(short.experimental, true);
  assert.equal(short.threshold_action, null);
  // Baseline samples at minutes 0,5,...,60 (13 of them): values 800 + minute -> median = 830.
  const hour = minute(61, (i) => 800 + i);
  const accepted = tpf.acceptSamples(hour, T0 + 60 * MIN);
  assert.equal(tpf.mq135Baseline(accepted, T0 + 60 * MIN, tpf.resolveConfig()), 830);
  const o = tpf.evaluateParameter({ parameter: 'mq135', samples: hour, now: T0 + 60 * MIN, thresholds: { warn: 1, action: 2 } });
  assert.equal(o.threshold_warn, 830 * 1.5); assert.equal(o.threshold_action, 830 * 2); // caller thresholds ignored
  assert.equal(o.experimental, true);
  // Even count: minutes 0..55 baseline samples 0,5,..,55 (12) span 55 min < 60 -> none; after 24 h old data drops.
  assert.equal(tpf.mq135Baseline(tpf.acceptSamples(minute(56, () => 1), T0 + 55 * MIN), T0 + 55 * MIN, tpf.resolveConfig()), null);
  const day = tpf.acceptSamples(minute(61, (i) => 800 + i), T0 + 60 * MIN);
  assert.equal(tpf.mq135Baseline(day, T0 + 25 * 60 * MIN, tpf.resolveConfig()), null);
});

test('hysteresis: trigger after K consecutive, release only after calm hold, insufficient data never releases', () => {
  const out = (status, current, slope, at) => ({ status, current, slope_per_min: slope, threshold_action: 35, computed_at: T0 + at * MIN });
  let h = tpf.initialHysteresis();
  h = tpf.stepHysteresis(h, out('APPROACHING', 30, 1, 0));
  h = tpf.stepHysteresis(h, out('CLEAR', 30, 1, 1)); // breaks the run
  assert.deepEqual(h, { active: false, consecutive: 0, release_since_ms: null });
  for (const [s, m] of [['APPROACHING', 2], ['EXCEEDED', 3]]) h = tpf.stepHysteresis(h, out(s, 36, 1, m));
  assert.equal(h.active, false); assert.equal(h.consecutive, 2);
  h = tpf.stepHysteresis(h, out('EXCEEDED', 36, 1, 4));
  assert.equal(h.active, true);
  // Calm = current < 35 - 3.5 = 31.5 and slope <= 0.
  h = tpf.stepHysteresis(h, out('CLEAR', 31, 0, 5)); assert.equal(h.release_since_ms, T0 + 5 * MIN);
  h = tpf.stepHysteresis(h, out('CLEAR', 31.6, -1, 6)); assert.equal(h.release_since_ms, null); // not below margin
  h = tpf.stepHysteresis(h, out('CLEAR', 20, -1, 7));
  h = tpf.stepHysteresis(h, out('INSUFFICIENT_DATA', null, null, 9)); // resets the hold
  assert.equal(h.active, true); assert.equal(h.release_since_ms, null);
  h = tpf.stepHysteresis(h, out('CLEAR', 20, -0.5, 10));
  h = tpf.stepHysteresis(h, out('CLEAR', 20, 0, 14.99)); assert.equal(h.active, true);
  h = tpf.stepHysteresis(h, out('CLEAR', 20, 0, 15)); // held 5 min
  assert.deepEqual(h, { active: false, consecutive: 0, release_since_ms: null });
});

test('environment profiles file: three profiles, owner-set sourced thresholds, warn < action', () => {
  const doc = JSON.parse(fs.readFileSync(path.join(__dirname, '../config/tpf-profiles.json'), 'utf8'));
  assert.match(doc.status, /PLACEHOLDER/); assert.match(doc.status, /owner must confirm/);
  assert.deepEqual(Object.keys(doc.profiles).sort(), ['classroom', 'home', 'office']);
  for (const name of Object.keys(doc.profiles)) {
    // P2b: thresholds are OWNER_SET with a source note per value (were PLACEHOLDER, owner_must_confirm).
    assert.equal(doc.profiles[name].thresholds_status, 'OWNER_SET');
    for (const p of ['pm25', 'pm10', 'co2']) {
      const th = tpf.resolveThresholds(doc, name, p);
      assert.ok(th.warn < th.action);
      assert.ok(typeof doc.profiles[name][p].source === 'string' && doc.profiles[name][p].source.length > 0);
    }
    assert.deepEqual(['pm25', 'pm10', 'co2'].map((p) => tpf.resolveThresholds(doc, name, p)),
      [{ warn: 36, action: 60 }, { warn: 60, action: 100 }, { warn: 1000, action: 1500 }]);
    assert.equal(tpf.resolveThresholds(doc, name, 'mq135'), null);
  }
  assert.equal(doc.mq135_experimental.warn_ratio, tpf.DEFAULTS.mq135_warn_ratio);
  assert.equal(doc.mq135_experimental.action_ratio, tpf.DEFAULTS.mq135_action_ratio);
  assert.throws(() => tpf.resolveThresholds(doc, 'hospital', 'pm25'), /unknown environment profile/);
});

test('pure: inputs are not mutated and repeated calls are identical', () => {
  const samples = series(31, (i) => 20 + 0.25 * i);
  const copy = JSON.parse(JSON.stringify(samples));
  const a = evalPm(samples, T0 + 300000);
  assert.deepEqual(evalPm(samples, T0 + 300000), a);
  assert.deepEqual(samples, copy);
});

// --- Shared vectors (firmware/test/fixtures/tpf_vectors.json) ---

const fixture = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
const minuteOf = (now) => (now - T0) / MIN;

test('shared vectors: committed fixture equals the reference output (regenerate with --write)', () => {
  const fresh = JSON.parse(JSON.stringify(buildVectors()));
  assert.equal(fixture.vectors.length, fresh.vectors.length);
  assert.deepEqual(fixture.defaults, tpf.DEFAULTS);
  fixture.vectors.forEach((v, k) => {
    assert.deepEqual(v.samples, fresh.vectors[k].samples, v.name);
    assert.equal(v.evaluations.length, fresh.vectors[k].evaluations.length, v.name);
    v.evaluations.forEach((e, j) => {
      const f = fresh.vectors[k].evaluations[j];
      for (const [key, value] of Object.entries(e.output)) {
        if (typeof value === 'number') close(value, f.output[key], fixture.tolerance);
        else assert.equal(value, f.output[key], `${v.name} #${j} ${key}`);
      }
      assert.deepEqual(e.hysteresis, f.hysteresis);
    });
  });
});

test('shared vectors cover every scenario required by the P1 brief', () => {
  const names = fixture.vectors.map((v) => v.name);
  for (const required of ['steady_clean_air', 'cooking_spike', 'slow_co2_rise', 'noisy_flat', 'single_outlier',
    'sensor_dropout', 'mist_contaminated', 'above_action', 'falling_after_event', 'mq135_no_baseline']) {
    assert.ok(names.includes(required), required);
  }
});

for (const v of fixture.vectors) {
  test(`vector behaviour: ${v.name}`, () => {
    const ev = v.evaluations;
    const statuses = ev.map((e) => e.output.status);
    const firstAt = (pred) => ev.find(pred);
    const x = v.expect;
    if (x.never_trigger) {
      assert.ok(!statuses.includes('APPROACHING') && !statuses.includes('EXCEEDED'), statuses.join());
      assert.ok(ev.every((e) => !e.hysteresis.active));
    }
    if (x.final_status) assert.equal(statuses.at(-1), x.final_status);
    if (x.statuses_subset) assert.ok(statuses.every((s) => x.statuses_subset.includes(s)));
    if (x.no_approaching) assert.ok(!statuses.includes('APPROACHING'));
    if (x.approaching_before_exceeded) {
      const a = firstAt((e) => e.output.status === 'APPROACHING');
      const e = firstAt((q) => q.output.status === 'EXCEEDED');
      assert.ok(a && e && a.now < e.now, 'APPROACHING must precede EXCEEDED');
    }
    if (x.active_before_truth_exceeds) {
      const a = firstAt((e) => e.hysteresis.active);
      assert.ok(a && v.truth_crossing_ms && a.now < v.truth_crossing_ms, 'trigger must precede the noise-free crossing');
    }
    if (x.active_by_min !== undefined) assert.ok(minuteOf(firstAt((e) => e.hysteresis.active).now) <= x.active_by_min);
    if (x.max_current_below !== undefined) assert.ok(ev.every((e) => e.output.current === null || e.output.current < x.max_current_below));
    if (x.insufficient_between_min) {
      const [a, b] = x.insufficient_between_min;
      const inside = ev.filter((e) => minuteOf(e.now) >= a && minuteOf(e.now) <= b);
      assert.ok(inside.length > 0 && inside.every((e) => e.output.status === 'INSUFFICIENT_DATA'));
    }
    if (x.all_insufficient) assert.ok(statuses.every((s) => s === 'INSUFFICIENT_DATA'));
    if (x.experimental) assert.ok(ev.every((e) => e.output.experimental === true));
    if (x.thresholds_null) assert.ok(ev.every((e) => e.output.threshold_action === null && e.output.threshold_warn === null));
    if (x.active_at_some_point) assert.ok(ev.some((e) => e.hysteresis.active));
    if (x.released_by_end) assert.equal(ev.at(-1).hysteresis.active, false);
    if (x.release_after_calm_hold) {
      const cfg = tpf.resolveConfig(v.config);
      const k = ev.findIndex((e, i) => i > 0 && ev[i - 1].hysteresis.active && !e.hysteresis.active);
      assert.ok(k > 0);
      let start = k;
      const calm = (o) => o.current !== null && o.slope_per_min !== null
        && o.current < o.threshold_action * (1 - cfg.release_margin_fraction) && o.slope_per_min <= 0;
      while (start > 0 && calm(ev[start - 1].output)) start -= 1;
      assert.ok(ev[k].now - ev[start].now >= cfg.release_hold_ms);
    }
    if (x.unflagged_would_trigger) {
      // Control: the same samples with the mist flag removed do trigger, so the exclusion matters.
      const raw = decodeSamples(v.samples).map(({ mist_contaminated, ...s }) => s);
      const triggered = ev.some((e) => ['APPROACHING', 'EXCEEDED'].includes(
        tpf.evaluateParameter({ parameter: v.parameter, samples: raw, now: e.now, thresholds: v.thresholds, config: v.config }).status));
      assert.ok(triggered);
    }
  });
}
