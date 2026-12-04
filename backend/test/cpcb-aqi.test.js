'use strict';
// Indian AQI (CPCB breakpoints) against the shared vector file, plus hand-worked values.
// The same vectors are checked by the Flutter test test/cpcb_aqi_test.dart.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { cpcbAqi, subIndex, category } = require('../cpcb-aqi');

const VECTORS = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'cpcb_aqi_vectors.json'), 'utf8'));

test('shared vectors: every case matches', () => {
  assert.ok(VECTORS.cases.length >= 50);
  for (const c of VECTORS.cases) assert.deepEqual(cpcbAqi({ pm25: c.pm25, pm10: c.pm10 }), c.expected, c.name);
});

test('hand-worked sub-indices: continuous segments, no gaps, half-up rounding, Severe assumption, cap', () => {
  // Ip = ILo + (IHi - ILo) * (C - BPLo) / (BPHi - BPLo)
  // PM2.5 45: 50 + 50 * 15 / 30 = 75
  assert.equal(subIndex('pm25', 45), 75);
  // PM2.5 75: 100 + 100 * 15 / 30 = 150
  assert.equal(subIndex('pm25', 75), 150);
  // PM10 175: 100 + 100 * 75 / 150 = 150
  assert.equal(subIndex('pm10', 175), 150);
  // No gaps: 30.5 -> 50.83 -> 51; 60.5 -> 101.67 -> 102; PM10 50.5 -> 50.5 -> 51 (half up); 100.5 -> 100.33 -> 100.
  assert.deepEqual([subIndex('pm25', 30.5), subIndex('pm25', 60.5), subIndex('pm10', 50.5), subIndex('pm10', 100.5)], [51, 102, 51, 100]);
  // Severe band BPHi assumed 380 / 510; above caps at 500. PM2.5 251: 400 + 100 / 130 = 400.77 -> 401.
  assert.deepEqual([subIndex('pm25', 251), subIndex('pm25', 380), subIndex('pm25', 9999)], [401, 500, 500]);
  assert.deepEqual([subIndex('pm10', 431), subIndex('pm10', 510), subIndex('pm10', 9999)], [401, 500, 500]);
  // The decision action levels sit on the Satisfactory / Moderately polluted boundary.
  assert.deepEqual([category(subIndex('pm25', 60)), category(subIndex('pm25', 61))], ['Satisfactory', 'Moderately polluted']);
  assert.deepEqual([category(subIndex('pm10', 100)), category(subIndex('pm10', 101))], ['Satisfactory', 'Moderately polluted']);
  // Monotone with steps of at most 1 index point over PM2.5 0-500 in 0.05 steps (as aqi.py's own test).
  let prev = 0;
  for (let i = 0; i <= 10000; i += 1) {
    const v = subIndex('pm25', i / 20);
    assert.ok(v >= prev && v - prev <= 1, `pm25 ${i / 20}`);
    prev = v;
  }
});

test('missing PM is null, never 0; AQI = max, dominant = argmax', () => {
  assert.deepEqual(cpcbAqi({}), { aqi: null, category: null, dominant: null, pm25_index: null, pm10_index: null });
  for (const bad of [null, undefined, NaN, Infinity, -1, '12']) assert.equal(subIndex('pm25', bad), null);
  // PM2.5 20: 50 * 20 / 30 = 33.3 -> 33; PM10 120: 100 + 100 * 20 / 150 = 113.3 -> 113.
  assert.deepEqual(cpcbAqi({ pm25: 20, pm10: 120 }), { aqi: 113, category: 'Moderately polluted', dominant: 'pm10', pm25_index: 33, pm10_index: 113 });
  assert.equal(cpcbAqi({ pm25: null, pm10: 40 }).aqi, 40);
  assert.throws(() => subIndex('co2', 400), /unknown pollutant/);
});
