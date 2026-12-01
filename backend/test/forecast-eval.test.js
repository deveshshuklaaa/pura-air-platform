'use strict';
// Synthetic series only. Every expected number below is derived by hand in the comments.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  evaluate, findTarget, errorMetrics, normalizeSeries, parseCsv, buildForecastModel, persistence, movingAverage,
} = require('../scripts/forecast-eval');
const { buildForecast } = require('../forecast');

const MIN = 60000;
const T0 = Date.UTC(2026, 0, 1); // arbitrary epoch origin
const row = (minute, value, extra = {}) => ({ t_epoch_ms: T0 + minute * MIN, pm25: value, pm10: value, aqi: value, ...extra });
const block = (report, field, horizon) => report.results.find((r) => r.field === field && r.horizon_min === horizon);
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

test('MAE/RMSE on known errors', () => {
  // errors 1, -1, 3: MAE = 5/3, RMSE = sqrt((1 + 1 + 9) / 3)
  const m = errorMetrics([1, -1, 3]);
  assert.equal(m.n, 3); close(m.mae, 5 / 3); close(m.rmse, Math.sqrt(11 / 3));
  assert.deepEqual(errorMetrics([]), { n: 0, mae: null, rmse: null });
});

test('target matching: +/-60 s inclusive, nearest wins, ties go earlier, gaps return null', () => {
  const target = T0 + 10 * MIN;
  const at = (...offsets) => offsets.map((o) => ({ t: target + o, aqi: 1 }));
  assert.equal(findTarget(at(60000), 'aqi', target, 60000).t, target + 60000);
  assert.equal(findTarget(at(-60000), 'aqi', target, 60000).t, target - 60000);
  assert.equal(findTarget(at(60001), 'aqi', target, 60000), null);
  assert.equal(findTarget(at(-30000, 20000), 'aqi', target, 60000).t, target + 20000);
  assert.equal(findTarget(at(-30000, 30000), 'aqi', target, 60000).t, target - 30000);
  // An observation whose field is missing does not count as a target.
  assert.equal(findTarget([{ t: target, aqi: null }], 'aqi', target, 60000), null);
});

test('moving average window is (origin - W, origin]; persistence is the last value', () => {
  const past = [0, 1, 2, 3, 4, 5].map((m) => ({ t: T0 + m * MIN, value: (m + 1) * 10 }));
  const origin = T0 + 5 * MIN;
  // 5-minute window excludes minute 0 (exactly origin - 5 min): mean(20,30,40,50,60) = 40
  assert.equal(movingAverage(5 * MIN)(past, origin), 40);
  // 15-minute window includes everything: mean(10..60) = 35
  assert.equal(movingAverage(15 * MIN)(past, origin), 35);
  assert.equal(persistence(past), 60);
  assert.equal(persistence([]), null);
});

test('step series: paired comparison drops the origin where buildForecast has < 2 points', () => {
  // aqi by minute 0..12 = [0 x10, 10, 20, 40]; only pm fields are blank.
  const values = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 10, 20, 40];
  const rows = values.map((v, m) => ({ t_epoch_ms: T0 + m * MIN, aqi: v }));
  // +/-30 s so a 1-minute series never matches the neighbouring sample (see ramp test for 60 s).
  const r = evaluate(rows, { horizonsMin: [10], toleranceMs: 30000 });
  const aqi = block(r, 'aqi', 10);
  // 13 origins; only origins 0,1,2 have a +10 target (10 skipped); origin 0 has one point -> no buildForecast.
  assert.equal(aqi.origins, 13); assert.equal(aqi.skipped_no_target, 10); assert.equal(aqi.skipped_no_prediction, 1);
  assert.equal(aqi.evaluated, 2);
  // Origins 1,2: every model predicts 0 (flat history); targets 20, 40 -> errors -20, -40.
  for (const name of ['persistence', 'moving_average_5min', 'moving_average_15min', 'buildForecast']) {
    close(aqi.models[name].mae, 30); close(aqi.models[name].rmse, Math.sqrt(1000));
  }
  assert.equal(block(r, 'pm25', 10).origins, 0);

  // Persistence alone keeps origin 0: errors -10, -20, -40 -> MAE 70/3, RMSE sqrt(2100/3) = sqrt(700).
  const alone = evaluate(rows, { horizonsMin: [10], toleranceMs: 30000, fields: ['aqi'], models: [{ name: 'persistence', fields: null, predict: persistence }] });
  const p = block(alone, 'aqi', 10).models.persistence;
  assert.equal(p.n, 3); close(p.mae, 70 / 3); close(p.rmse, Math.sqrt(700));
});

test('linear ramp: hand-derived errors for every model at +10 and +30 min', () => {
  // value = minute, minutes 0..40, one sample per minute.
  const rows = Array.from({ length: 41 }, (_, k) => row(k, k));
  // Default +/-60 s is inclusive: on 1-minute data origin 31 (target minute 41) matches the minute-40
  // sample exactly 60 s away, so only 9 origins lack a target. Hand math below uses +/-30 s.
  assert.equal(block(evaluate(rows, { horizonsMin: [10] }), 'aqi', 10).skipped_no_target, 9);
  const r = evaluate(rows, { toleranceMs: 30000 });
  const a10 = block(r, 'aqi', 10);
  // Targets exist for origins 0..30; origin 0 lacks a regression -> evaluated k = 1..30.
  assert.equal(a10.origins, 41); assert.equal(a10.skipped_no_target, 10); assert.equal(a10.skipped_no_prediction, 1);
  assert.equal(a10.evaluated, 30);
  close(a10.models.persistence.mae, 10); close(a10.models.persistence.rmse, 10);
  // Perfect line: regression slope 1/min, intercept 0 -> predicts k + 10 exactly.
  close(a10.models.buildForecast.mae, 0); close(a10.models.buildForecast.rmse, 0);
  // MA5: k>=4 -> mean(k-4..k) = k-2, error -12; k=1,2,3 -> mean(0..k) = k/2, errors -10.5, -11, -11.5.
  close(a10.models.moving_average_5min.mae, (10.5 + 11 + 11.5 + 27 * 12) / 30);
  close(a10.models.moving_average_5min.rmse, Math.sqrt((10.5 ** 2 + 11 ** 2 + 11.5 ** 2 + 27 * 144) / 30));
  // MA15: k>=14 -> mean(k-14..k) = k-7, error -17 (17 origins); k=1..13 -> error -(10 + k/2), sum 175.5.
  close(a10.models.moving_average_15min.mae, (175.5 + 17 * 17) / 30);

  const a30 = block(r, 'aqi', 30);
  // Targets exist for origins 0..10; origin 0 dropped -> 10 evaluated.
  assert.equal(a30.evaluated, 10);
  close(a30.models.persistence.mae, 30); close(a30.models.buildForecast.mae, 0);

  // pm25 has no buildForecast (AQI-only), so origin 0 stays: 31 evaluated. MA5 at k=0 predicts 0 -> -10.
  const p10 = block(r, 'pm25', 10);
  assert.equal(p10.evaluated, 31); assert.equal('buildForecast' in p10.models, false);
  close(p10.models.persistence.mae, 10);
  close(p10.models.moving_average_5min.mae, (10 + 10.5 + 11 + 11.5 + 27 * 12) / 31);
});

test('gaps: targets without an observation within +/-60 s are skipped, not interpolated', () => {
  // Every 2 minutes from 0 to 40, with minutes 16..26 missing. value = minute.
  const minutes = []; for (let m = 0; m <= 40; m += 2) if (m < 16 || m > 26) minutes.push(m);
  const rows = minutes.map((m) => row(m, m));
  const r = evaluate(rows, { horizonsMin: [10], fields: ['aqi'], models: [{ name: 'persistence', fields: null, predict: persistence }] });
  const b = block(r, 'aqi', 10);
  // 15 origins. Targets found only for 0->10, 2->12, 4->14, 28->38, 30->40 (neighbours are 2 min away).
  assert.equal(b.origins, 15); assert.equal(b.evaluated, 5); assert.equal(b.skipped_no_target, 10);
  close(b.models.persistence.mae, 10);
});

test('walk-forward: no model ever sees an observation after its origin', () => {
  const rows = Array.from({ length: 50 }, (_, k) => row(k, (k * 7) % 13));
  // Shuffle the input order; the harness must sort before slicing the past.
  rows.reverse();
  const calls = [];
  const spy = { name: 'spy', fields: null, predict: (past, originT) => {
    calls.push({ originT, maxT: Math.max(...past.map((p) => p.t)), count: past.length }); return 0;
  } };
  evaluate(rows, { models: [spy] });
  assert.ok(calls.length > 0);
  for (const c of calls) {
    assert.ok(c.maxT <= c.originT, 'model saw the future');
    assert.equal(c.maxT, c.originT, 'origin observation itself should be visible');
    assert.equal(c.count, (c.originT - T0) / MIN + 1);
  }
});

test('buildForecast adapter calls the production function unchanged (last 60 points, calculatedAt = origin)', () => {
  const past = Array.from({ length: 80 }, (_, k) => ({ t: T0 + k * MIN, value: 50 + (k % 5) }));
  const origin = past.at(-1).t;
  const expected = buildForecast(past.slice(-60).map((p) => ({ timestamp: p.t, aqi: p.value })), origin, origin);
  const model = buildForecastModel(60);
  assert.equal(model(past, origin, 10), expected.aqi_10min);
  assert.equal(model(past, origin, 30), expected.aqi_30min);
  assert.equal(model(past.slice(0, 1), past[0].t, 10), null);
});

test('input handling: unsorted rows sorted, rows without timestamps dropped, CSV blanks are missing', () => {
  const { series, dropped } = normalizeSeries([row(2, 3), { t_epoch_ms: '', aqi: 1 }, row(1, 2), { aqi: 5 }]);
  assert.equal(dropped, 2); assert.deepEqual(series.map((s) => s.aqi), [2, 3]);
  const csv = parseCsv(`t_epoch_ms,pm25,pm10,aqi,note\r\n${T0},12.5,,40,x\n`);
  assert.deepEqual(normalizeSeries(csv).series[0], { t: T0, pm25: 12.5, pm10: null, aqi: 40 });
  assert.throws(() => parseCsv('t,pm25\n1,2'), /missing column: t_epoch_ms/);
});

test('bounded lookback gives identical results to unbounded history for the built-in models', () => {
  // Irregular 5-90 s spacing with a 2-hour hole; deterministic pseudo-random values.
  const rows = []; let t = T0, seed = 7;
  const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let k = 0; k < 3000; k += 1) {
    t += 5000 + Math.floor(rand() * 85000); if (k === 1500) t += 2 * 60 * MIN;
    rows.push({ t_epoch_ms: t, pm25: 10 + rand() * 80, pm10: 20 + rand() * 120, aqi: Math.round(rand() * 200) });
  }
  const strip = ({ lookback_ms, ...rest }) => rest;
  assert.deepEqual(strip(evaluate(rows)), strip(evaluate(rows, { lookbackMs: Infinity })));
});
