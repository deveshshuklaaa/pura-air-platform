'use strict';
// Phase 3D-AI offline forecast evaluation harness.
//
// Walk-forward only: every prediction made at origin time t uses observations with timestamp <= t.
// No model is trained here, and no accuracy claim follows from running it on synthetic data.
// Reads a local CSV/JSON file only; it never touches Firebase.
const fs = require('node:fs');
const { buildForecast } = require('../forecast');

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
    else if (flag === '--help' || flag === '-h') args.help = true;
    else throw new Error(`unknown argument: ${flag}`);
  }
  return args;
}

const USAGE = 'usage: node scripts/forecast-eval.js --input <series.csv|series.json> [--history-limit 60] [--tolerance-ms 60000]\n'
  + 'CSV header must include t_epoch_ms,pm25,pm10,aqi (extra columns ignored; blank = missing).';

function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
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
};
