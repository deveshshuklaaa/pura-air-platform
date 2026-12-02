'use strict';
// Phase 3D-AI offline forecast evaluation harness.
//
// Walk-forward only: every prediction made at origin time t uses observations with timestamp <= t.
// No model is trained here, and no accuracy claim follows from running it on synthetic data.
// Reads a local CSV/JSON file only; it never touches Firebase.
const fs = require('node:fs');
const { buildForecast } = require('../forecast');
const tpfEngine = require('../tpf');
const { makeSeries, ramp } = require('./tpf-scenarios');

const MINUTE_MS = 60 * 1000;
const DEFAULTS = Object.freeze({
  horizonsMin: [10, 30],
  toleranceMs: 60 * 1000,
  // Mirrors durable-telemetry.js, which feeds buildForecast the 60 most recent history records.
  historyLimit: 60,
  // Models see at least this much history (and always the last historyLimit points). Bounds cost to
  // O(n log n) instead of O(n^2); the longest built-in window is 15 min.
  lookbackMs: 60 * 60 * 1000,
  fields: ['pm25', 'pm10', 'aqi'],
});

const finite = (value) => typeof value === 'number' && Number.isFinite(value);

function toNumberOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

// Normalises rows to {t, pm25, pm10, aqi}, drops rows without a finite epoch-ms timestamp,
// and sorts by time (stable, so duplicate timestamps keep input order).
function normalizeSeries(rows) {
  if (!Array.isArray(rows)) throw new TypeError('series must be an array');
  const kept = [];
  let dropped = 0;
  rows.forEach((row, index) => {
    const t = toNumberOrNull(row && row.t_epoch_ms);
    if (t === null) { dropped += 1; return; }
    kept.push({ t, pm25: toNumberOrNull(row.pm25), pm10: toNumberOrNull(row.pm10), aqi: toNumberOrNull(row.aqi), index });
  });
  kept.sort((a, b) => a.t - b.t || a.index - b.index);
  return { series: kept.map(({ index, ...rest }) => rest), dropped };
}

// First index in sorted `items` whose t >= value (binary search).
function lowerBound(items, value) {
  let lo = 0, hi = items.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (items[mid].t < value) lo = mid + 1; else hi = mid; }
  return lo;
}

// Nearest observation of `field` to targetT within +/- toleranceMs (inclusive). Ties go to the
// earlier observation. Returns null when the target window has no observation (a gap).
// `series` must be sorted by t.
function findTarget(series, field, targetT, toleranceMs) {
  let best = null;
  for (let i = lowerBound(series, targetT - toleranceMs); i < series.length; i += 1) {
    const obs = series[i];
    if (obs.t > targetT + toleranceMs) break;
    if (!finite(obs[field])) continue;
    if (!best || Math.abs(obs.t - targetT) < Math.abs(best.t - targetT)) best = obs;
  }
  return best;
}

// --- Models. Each receives only the past (t <= originT) and returns a number or null. ---

function persistence(past) {
  return past.length ? past[past.length - 1].value : null;
}

// Mean of observations with t in (originT - windowMs, originT].
function movingAverage(windowMs) {
  return (past, originT) => {
    const inWindow = past.filter((p) => p.t > originT - windowMs);
    if (!inWindow.length) return null;
    return inWindow.reduce((sum, p) => sum + p.value, 0) / inWindow.length;
  };
}

// The production buildForecast(), called unchanged. It forecasts AQI only, so it is applied to the
// aqi field only. calculatedAt is pinned to the origin so the call is deterministic.
function buildForecastModel(historyLimit) {
  return (past, originT, horizonMin) => {
    const points = past.slice(-historyLimit).map((p) => ({ timestamp: p.t, aqi: p.value }));
    const forecast = buildForecast(points, originT, originT);
    if (!forecast) return null;
    if (horizonMin === 10) return forecast.aqi_10min;
    if (horizonMin === 30) return forecast.aqi_30min;
    return null; // buildForecast only exposes +10 and +30 minute horizons
  };
}

function defaultModels(historyLimit = DEFAULTS.historyLimit) {
  return [
    { name: 'persistence', fields: null, predict: persistence },
    { name: 'moving_average_5min', fields: null, predict: movingAverage(5 * MINUTE_MS) },
    { name: 'moving_average_15min', fields: null, predict: movingAverage(15 * MINUTE_MS) },
    { name: 'buildForecast', fields: ['aqi'], predict: buildForecastModel(historyLimit) },
  ];
}

function errorMetrics(errors) {
  if (!errors.length) return { n: 0, mae: null, rmse: null };
  let abs = 0, sq = 0;
  for (const e of errors) { abs += Math.abs(e); sq += e * e; }
  return { n: errors.length, mae: abs / errors.length, rmse: Math.sqrt(sq / errors.length) };
}

// Evaluates every applicable model for each (field, horizon) on a *paired* target set: a target
// counts only when it has an observation within tolerance AND every applicable model produced a
// finite prediction for it, so MAE/RMSE rows within one block are directly comparable.
function evaluate(rows, options = {}) {
  const horizonsMin = options.horizonsMin || DEFAULTS.horizonsMin;
  const toleranceMs = options.toleranceMs ?? DEFAULTS.toleranceMs;
  const historyLimit = options.historyLimit ?? DEFAULTS.historyLimit;
  const lookbackMs = options.lookbackMs ?? DEFAULTS.lookbackMs;
  const fields = options.fields || DEFAULTS.fields;
  const models = options.models || defaultModels(historyLimit);
  const { series, dropped } = normalizeSeries(rows);

  const results = [];
  for (const field of fields) {
    const applicable = models.filter((m) => !m.fields || m.fields.includes(field));
    const obs = series.filter((o) => finite(o[field]));
    for (const horizonMin of horizonsMin) {
      const horizonMs = horizonMin * MINUTE_MS;
      const errors = Object.fromEntries(applicable.map((m) => [m.name, []]));
      let origins = 0, skippedNoTarget = 0, skippedNoPrediction = 0;
      let end = 0; // exclusive end of the visible past; only ever moves forward
      for (let i = 0; i < obs.length; i += 1) {
        const originT = obs[i].t;
        if (i > 0 && obs[i - 1].t === originT) continue; // one forecast per distinct timestamp
        while (end < obs.length && obs[end].t <= originT) end += 1; // walk-forward boundary: t <= origin
        origins += 1;
        const target = findTarget(obs, field, originT + horizonMs, toleranceMs);
        if (!target) { skippedNoTarget += 1; continue; }
        const start = Math.min(lowerBound(obs, originT - lookbackMs), Math.max(0, end - historyLimit));
        const past = obs.slice(start, end).map((o) => ({ t: o.t, value: o[field] }));
        const predictions = applicable.map((m) => m.predict(past, originT, horizonMin, field));
        if (!predictions.every(finite)) { skippedNoPrediction += 1; continue; }
        applicable.forEach((m, k) => errors[m.name].push(predictions[k] - target[field]));
      }
      results.push({
        field, horizon_min: horizonMin, origins, evaluated: origins - skippedNoTarget - skippedNoPrediction,
        skipped_no_target: skippedNoTarget, skipped_no_prediction: skippedNoPrediction,
        models: Object.fromEntries(applicable.map((m) => [m.name, errorMetrics(errors[m.name])])),
      });
    }
  }
  return {
    observations: series.length, dropped_rows: dropped, tolerance_ms: toleranceMs,
    history_limit: historyLimit, lookback_ms: lookbackMs, error_sign: 'predicted - actual', results,
  };
}

// --- Phase P1: threshold-proximity forecasting (TPF) versus a reactive baseline, SYNTHETIC ONLY ---
//
// Each policy turns a sample stream into activation times (inactive -> active). Scoring uses the
// noise-free truth of the synthetic scenario:
//   crossing      first sample time at which the truth is >= action (scenarios start below action)
//   detected      the policy activates within [crossing - detectBeforeMs, crossing + detectAfterMs]
//   lead time     crossing - first activation in that window (positive = before the exceedance)
//   missed        a crossing with no activation in that window
//   false alarm   an activation with no truth >= action within [activation, activation + confirmMs]
// Numbers from these scenarios say nothing about real rooms; they compare policies on invented data.

const TPF_EVAL_DEFAULTS = Object.freeze({
  detectBeforeMs: 20 * MINUTE_MS,
  detectAfterMs: 10 * MINUTE_MS,
  confirmMs: 15 * MINUTE_MS,
  reactiveDebounce: 3,
});

function tpfActivations(samples, parameter, thresholds, config = {}) {
  let state = tpfEngine.initialHysteresis();
  const activations = [];
  for (const s of samples) {
    const out = tpfEngine.evaluateParameter({ parameter, samples, now: s.t_ms, thresholds, config });
    const next = tpfEngine.stepHysteresis(state, out, config);
    if (next.active && !state.active) activations.push(s.t_ms);
    state = next;
  }
  return activations;
}

// Reactive baseline: act only when the measured value is >= action, for `debounce` consecutive
// valid samples (debounce 1 = act on any single sample); deactivate on the first valid sample below.
// Uses the same valid/mist flags as TPF so both see identical inputs.
function reactiveActivations(samples, action, debounce = 1) {
  const activations = [];
  let run = 0;
  let active = false;
  for (const s of samples) {
    if (s.invalid === true || s.mist_contaminated === true || !finite(s.value)) continue;
    if (s.value >= action) {
      run += 1;
      if (!active && run >= debounce) { active = true; activations.push(s.t_ms); }
    } else {
      run = 0;
      active = false;
    }
  }
  return activations;
}

function scoreActivations(activations, truths, action, options = {}) {
  const o = { ...TPF_EVAL_DEFAULTS, ...options };
  const hit = truths.find((p) => p.value >= action);
  const crossing = hit ? hit.t_ms : null;
  const exceedsWithin = (from, to) => truths.some((p) => p.t_ms >= from && p.t_ms <= to && p.value >= action);
  const falseAlarms = activations.filter((a) => !exceedsWithin(a, a + o.confirmMs)).length;
  let leadMs = null;
  if (crossing !== null) {
    const first = activations.find((a) => a >= crossing - o.detectBeforeMs && a <= crossing + o.detectAfterMs);
    if (first !== undefined) leadMs = crossing - first;
  }
  return {
    crossing_ms: crossing, events: crossing === null ? 0 : 1, detected: leadMs === null ? 0 : 1,
    missed: crossing !== null && leadMs === null ? 1 : 0, lead_ms: leadMs,
    activations: activations.length, false_alarms: falseAlarms,
  };
}

// Synthetic scenario families. Seeds make every run reproducible.
function tpfSyntheticScenarios(seedsPerCase = 5) {
  const PM = { warn: 25, action: 35 }; // PLACEHOLDER (config/tpf-profiles.json, home)
  const CO2 = { warn: 1000, action: 1400 };
  const cases = [];
  const add = (family, parameter, thresholds, label, build) => {
    for (let k = 1; k <= seedsPerCase; k += 1) {
      const seed = 1000 * (cases.length + 1) + k;
      cases.push({ family, label, parameter, thresholds, seed, ...build(seed) });
    }
  };
  for (const rate of [2, 4, 8, 12, 20]) {
    add('pm25_rise', 'pm25', PM, `${rate} ug/m3/min`, (seed) => makeSeries({
      seed, durationMin: 40, noise: 1.5, truth: ramp(8, 8 + (seed % 5), rate, 150) }));
  }
  for (const rate of [10, 20, 30, 50]) {
    add('co2_rise', 'co2', CO2, `${rate} ppm/min`, (seed) => makeSeries({
      seed, durationMin: 100, noise: 10, truth: ramp(600, 8 + (seed % 5), rate, 1800) }));
  }
  add('pm25_near_miss', 'pm25', PM, 'rise 3/min to a 30 plateau (action 35)', (seed) => makeSeries({
    seed, durationMin: 40, noise: 1.5, truth: ramp(8, 8, 3, 30) }));
  add('co2_near_miss', 'co2', CO2, 'rise 20/min to a 1300 plateau (action 1400)', (seed) => makeSeries({
    seed, durationMin: 60, noise: 10, truth: ramp(600, 8, 20, 1300) }));
  add('pm25_noisy_flat', 'pm25', PM, 'flat 15 +/- 6', (seed) => makeSeries({
    seed, durationMin: 40, noise: 6, truth: () => 15 }));
  add('pm25_outliers', 'pm25', PM, 'flat 12, three single 300 spikes', (seed) => makeSeries({
    seed, durationMin: 40, noise: 1, truth: () => 12,
    mutate: (i) => ([60, 120, 180].includes(i) ? { value: 300 } : null) }));
  add('pm25_mist_flagged', 'pm25', PM, 'flat 10, flagged two-sample 250 mist bursts', (seed) => makeSeries({
    seed, durationMin: 40, noise: 1, truth: () => 10,
    mutate: (i, m) => (m >= 5 && i % 8 < 2 ? { value: 250, flag: 'mist' } : null) }));
  return cases;
}

function summarizePolicy(scores) {
  const leads = scores.map((s) => s.lead_ms).filter((x) => x !== null).sort((a, b) => a - b);
  const activations = scores.reduce((n, s) => n + s.activations, 0);
  const falseAlarms = scores.reduce((n, s) => n + s.false_alarms, 0);
  const sec = (ms) => (ms === null || ms === undefined ? null : ms / 1000);
  const mid = leads.length ? (leads.length % 2 ? leads[(leads.length - 1) / 2]
    : (leads[leads.length / 2 - 1] + leads[leads.length / 2]) / 2) : null;
  return {
    runs: scores.length,
    events: scores.reduce((n, s) => n + s.events, 0),
    detected: scores.reduce((n, s) => n + s.detected, 0),
    missed: scores.reduce((n, s) => n + s.missed, 0),
    lead_s: {
      n: leads.length, min: sec(leads[0]), median: sec(mid), max: sec(leads.at(-1)),
      mean: leads.length ? sec(leads.reduce((a, b) => a + b, 0) / leads.length) : null,
      before_crossing: leads.filter((x) => x > 0).length,
    },
    activations, false_alarms: falseAlarms,
    false_alarm_rate: activations ? falseAlarms / activations : null,
  };
}

function evaluateTpfSynthetic(options = {}) {
  const o = { ...TPF_EVAL_DEFAULTS, seedsPerCase: 5, tpfConfig: {}, ...options };
  const policies = {
    tpf: (c) => tpfActivations(c.samples, c.parameter, c.thresholds, o.tpfConfig),
    reactive: (c) => reactiveActivations(c.samples, c.thresholds.action, 1),
    reactive_debounced: (c) => reactiveActivations(c.samples, c.thresholds.action, o.reactiveDebounce),
  };
  const scored = tpfSyntheticScenarios(o.seedsPerCase).map((c) => ({
    family: c.family, label: c.label,
    scores: Object.fromEntries(Object.entries(policies).map(([name, run]) => [
      name, scoreActivations(run(c), c.truths, c.thresholds.action, o)])),
  }));
  const families = [...new Set(scored.map((s) => s.family))];
  const block = (rows) => Object.fromEntries(Object.keys(policies).map((name) => [
    name, summarizePolicy(rows.map((r) => r.scores[name]))]));
  return {
    synthetic_only: true,
    note: 'SYNTHETIC scenarios only (backend/scripts/tpf-scenarios.js); thresholds are PLACEHOLDERS. '
      + 'These numbers compare policies on invented data and are not evidence of real-world performance.',
    definitions: {
      lead_s: 'noise-free crossing time minus first activation within the detection window (positive = before)',
      detection_window_s: [-o.detectBeforeMs / 1000, o.detectAfterMs / 1000],
      false_alarm: `activation with no noise-free value >= action within ${o.confirmMs / 1000} s after it`,
      reactive: 'activate on a single valid sample >= action',
      reactive_debounced: `activate after ${o.reactiveDebounce} consecutive valid samples >= action`,
      tpf: 'backend/tpf.js evaluated at every sample with the hysteresis helper (default config)',
    },
    seeds_per_case: o.seedsPerCase,
    overall: block(scored),
    by_family: Object.fromEntries(families.map((f) => [f, block(scored.filter((s) => s.family === f))])),
    by_case: [...new Set(scored.map((s) => `${s.family}: ${s.label}`))].map((key) => ({
      case: key, ...block(scored.filter((s) => `${s.family}: ${s.label}` === key)),
    })),
  };
}

// --- File input ---

function parseCsv(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '');
  if (!lines.length) return [];
  const header = lines[0].split(',').map((h) => h.trim());
  for (const required of ['t_epoch_ms', 'pm25', 'pm10', 'aqi']) {
    if (!header.includes(required)) throw new Error(`CSV header is missing column: ${required}`);
  }
  return lines.slice(1).map((line) => {
    const cells = line.split(',');
    return Object.fromEntries(header.map((h, i) => [h, (cells[i] ?? '').trim()]));
  });
}

function loadSeries(path) {
  const text = fs.readFileSync(path, 'utf8');
  if (/\.json$/i.test(path)) {
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : parsed.series;
  }
  return parseCsv(text);
}

function parseArgs(argv) {
  const args = { input: null, historyLimit: DEFAULTS.historyLimit, toleranceMs: DEFAULTS.toleranceMs };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--input') args.input = argv[++i];
    else if (flag === '--history-limit') args.historyLimit = Number(argv[++i]);
    else if (flag === '--tolerance-ms') args.toleranceMs = Number(argv[++i]);
    else if (flag === '--tpf-synthetic') args.tpfSynthetic = true;
    else if (flag === '--seeds') args.seeds = Number(argv[++i]);
    else if (flag === '--help' || flag === '-h') args.help = true;
    else throw new Error(`unknown argument: ${flag}`);
  }
  return args;
}

const USAGE = 'usage: node scripts/forecast-eval.js --input <series.csv|series.json> [--history-limit 60] [--tolerance-ms 60000]\n'
  + 'CSV header must include t_epoch_ms,pm25,pm10,aqi (extra columns ignored; blank = missing).\n'
  + '       node scripts/forecast-eval.js --tpf-synthetic [--seeds 5]   (Phase P1 TPF vs reactive, synthetic only)';

function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.tpfSynthetic) {
    const seeds = args.seeds === undefined ? 5 : args.seeds;
    if (!Number.isInteger(seeds) || seeds < 1) throw new Error('--seeds must be a positive integer');
    console.log(JSON.stringify(evaluateTpfSynthetic({ seedsPerCase: seeds }), null, 2));
    return 0;
  }
  if (args.help || !args.input) { console.log(USAGE); return args.help ? 0 : 2; }
  const report = evaluate(loadSeries(args.input), { historyLimit: args.historyLimit, toleranceMs: args.toleranceMs });
  console.log(JSON.stringify(report, null, 2));
  return 0;
}

if (require.main === module) {
  try { process.exitCode = main(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = {
  DEFAULTS, normalizeSeries, lowerBound, findTarget, persistence, movingAverage,
  buildForecastModel, defaultModels, errorMetrics, evaluate, parseCsv,
  TPF_EVAL_DEFAULTS, tpfActivations, reactiveActivations, scoreActivations, tpfSyntheticScenarios,
  summarizePolicy, evaluateTpfSynthetic, main,
};
