'use strict';
// Firestore device history: 1-minute buckets of clean samples (FINAL-2).
//
// Doc devices/<id>/history/<bucket_start_ms> (deterministic numeric id -> idempotent re-writes):
//   { timestamp: bucket_start_ms, pm1, pm25, pm10, co2, temperature, humidity, pm25_max, pm10_max,
//     aqi_in, aqi_in_category, fan_on_fraction, mist_on_fraction, pm_excluded_fraction, samples,
//     source: 'prediction-service' }
// - Input: ingest-clean.js samples (receipt time t_ms, one per sensors.counter, reboot zeros nulled).
// - PM averages and maxima use only samples that are neither mist-contaminated nor in reboot warm-up;
//   pm_excluded_fraction is the share of samples left out of the PM figures (flagged or PM missing).
// - co2 / temperature / humidity average every non-null value. A field with no value is null, never 0.
// - aqi_in / aqi_in_category: Indian AQI (CPCB breakpoints) of the averaged PM2.5 and PM10.
// - fan_on_fraction / mist_on_fraction: share of samples whose state.fan / state.mist was true, among the
//   samples that reported it (the unit's own belief, any mode); null when none reported it.
// - timestamp is an epoch-ms number, as the app's history query (orderBy('timestamp')) expects.
//
// Write guard: writeHistoryGuarded() is the only write entry point and allows exactly
// devices/<id>/history/<numeric id>. The app reads these docs; firestore.rules grants clients read only.
const { cpcbAqi } = require('./cpcb-aqi');

const BUCKET_MS = 60 * 1000;
const HISTORY_WRITE_PATH = 'devices/<id>/history/<numeric id>';
const SOURCE = 'prediction-service';
const DEVICE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const NUMERIC_ID = /^[0-9]{1,16}$/;

const bucketStart = (t) => Math.floor(t / BUCKET_MS) * BUCKET_MS;
const historyDocPath = (deviceId, start) => `devices/${deviceId}/history/${start}`;

function historyPathAllowed(deviceId, docPath) {
  if (!DEVICE_ID.test(deviceId || '') || typeof docPath !== 'string') return false;
  const parts = docPath.split('/');
  return parts.length === 4 && parts[0] === 'devices' && parts[1] === deviceId && parts[2] === 'history'
    && NUMERIC_ID.test(parts[3]);
}

// The only history write entry point. Throws (before any I/O) for any other path.
function writeHistoryGuarded(store, deviceId, docPath, data) {
  if (!historyPathAllowed(deviceId, docPath)) throw new Error(`write refused: ${docPath} is not ${HISTORY_WRITE_PATH}`);
  return store.set(docPath, data);
}

// Admin SDK Firestore adapter: one set() per document path.
function firestoreHistoryStore(db) {
  return { set(docPath, data) { return db.doc(docPath).set(data); } };
}

const finite = (x) => typeof x === 'number' && Number.isFinite(x);
const round = (x, d) => (x === null ? null : Math.round(x * 10 ** d) / 10 ** d);
const pmClean = (s) => s.pm_contaminated !== true && s.reboot_warmup !== true;

function mean(values) {
  const v = values.filter(finite);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
}

function fraction(samples, field) {
  const known = samples.filter((s) => typeof s[field] === 'boolean');
  return known.length ? round(known.filter((s) => s[field]).length / known.length, 3) : null;
}

function bucketDoc(start, samples) {
  const pm = samples.filter(pmClean);
  const avg = (field, rows, d = 2) => round(mean(rows.map((s) => s[field])), d);
  const max = (field) => { const v = pm.map((s) => s[field]).filter(finite); return v.length ? Math.max(...v) : null; };
  const pm25 = avg('pm25', pm);
  const pm10 = avg('pm10', pm);
  const aqi = cpcbAqi({ pm25, pm10 });
  const excluded = samples.filter((s) => !pmClean(s) || (!finite(s.pm25) && !finite(s.pm10))).length;
  return {
    timestamp: start,
    pm1: avg('pm1', pm),
    pm25,
    pm10,
    co2: avg('co2', samples, 1),
    temperature: avg('temperature', samples),
    humidity: avg('humidity', samples),
    pm25_max: max('pm25'),
    pm10_max: max('pm10'),
    aqi_in: aqi.aqi,
    aqi_in_category: aqi.category,
    fan_on_fraction: fraction(samples, 'device_fan'),
    mist_on_fraction: fraction(samples, 'device_mist'),
    pm_excluded_fraction: round(excluded / samples.length, 3),
    samples: samples.length,
    source: SOURCE,
  };
}

// Buckets with start in [fromMs, beforeMs): only minutes that have at least one sample.
function buildBuckets(samples, { fromMs = -Infinity, beforeMs = Infinity } = {}) {
  const groups = new Map();
  for (const s of samples) {
    if (!s || !finite(s.t_ms)) continue;
    const start = bucketStart(s.t_ms);
    if (start < fromMs || start >= beforeMs) continue;
    if (!groups.has(start)) groups.set(start, []);
    groups.get(start).push(s);
  }
  return [...groups.keys()].sort((a, b) => a - b).map((start) => bucketDoc(start, groups.get(start)));
}

module.exports = {
  BUCKET_MS, HISTORY_WRITE_PATH, SOURCE, bucketStart, historyDocPath, historyPathAllowed, writeHistoryGuarded,
  firestoreHistoryStore, buildBuckets, bucketDoc,
};
