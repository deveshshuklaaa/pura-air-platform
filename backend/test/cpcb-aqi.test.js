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

test('hand-worked sub-indices: band edges, mid-band, gaps, Severe assumption, cap', () => {
  // PM2.5 45: (100 - 51) / (60 - 31) * (45 - 31) + 51 = 74.66 -> 75
  assert.equal(subIndex('pm25', 45), 75);
  // PM2.5 75: (200 - 101) / (90 - 61) * (75 - 61) + 101 = 148.79 -> 149
  assert.equal(subIndex('pm25', 75), 149);
  // PM10 175: (200 - 101) / (250 - 101) * (175 - 101) + 101 = 150.17 -> 150
  assert.equal(subIndex('pm10', 175), 150);
  // Gaps use the upper band at its BPLo: ILo.
  assert.deepEqual([subIndex('pm25', 30.5), subIndex('pm25', 60.5), subIndex('pm10', 50.5), subIndex('pm10', 100.5)], [51, 101, 51, 101]);
  // Severe band BPHi assumed 380 / 510; above caps at 500.
  assert.deepEqual([subIndex('pm25', 251), subIndex('pm25', 380), subIndex('pm25', 9999)], [401, 500, 500]);
  assert.deepEqual([subIndex('pm10', 431), subIndex('pm10', 510), subIndex('pm10', 9999)], [401, 500, 500]);
  // The decision action levels sit on the Satisfactory / Moderately polluted boundary.
  assert.deepEqual([category(subIndex('pm25', 60)), category(subIndex('pm25', 61))], ['Satisfactory', 'Moderately polluted']);
  assert.deepEqual([category(subIndex('pm10', 100)), category(subIndex('pm10', 101))], ['Satisfactory', 'Moderately polluted']);
});

test('missing PM is null, never 0; AQI = max, dominant = argmax', () => {
  assert.deepEqual(cpcbAqi({}), { aqi: null, category: null, dominant: null, pm25_index: null, pm10_index: null });
  for (const bad of [null, undefined, NaN, Infinity, -1, '12']) assert.equal(subIndex('pm25', bad), null);
  assert.deepEqual(cpcbAqi({ pm25: 20, pm10: 120 }), { aqi: 114, category: 'Moderately polluted', dominant: 'pm10', pm25_index: 33, pm10_index: 114 });
  assert.equal(cpcbAqi({ pm25: null, pm10: 40 }).aqi, 40);
  assert.throws(() => subIndex('co2', 400), /unknown pollutant/);
});
