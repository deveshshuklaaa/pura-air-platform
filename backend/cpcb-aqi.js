'use strict';
// Indian National AQI (CPCB breakpoints) from PM2.5 and PM10 only. Pure, no I/O.
// The Dart twin is lib/utils/cpcb_aqi.dart; both are tested against test/fixtures/cpcb_aqi_vectors.json.
//
// Sub-index  Ip = (IHi - ILo) / (BPHi - BPLo) * (C - BPLo) + ILo, rounded to the nearest integer.
//   - Band: the first band whose BPHi >= C. A non-integer value in the gap between two bands (e.g. PM2.5
//     30.5, between 0-30 and 31-60) uses the upper band and is evaluated at its BPLo, i.e. Ip = ILo (51).
//   - ASSUMPTION: CPCB publishes the Severe band as "> 250" (PM2.5) and "> 430" (PM10) without an upper
//     concentration; this module uses 380 and 510 as the Severe-band BPHi. Values above them cap at 500.
//   - A missing, non-finite or negative concentration gives a null sub-index, never 0.
// AQI = max of the available sub-indices (null when neither PM is available); dominant = the pollutant
// with the larger sub-index (PM2.5 on a tie).
//
// Simplifications (documented in FINAL_PROJECT_REPORT.md): the official AQI uses 24-h averages of at
// least three pollutants; this is a live, 2-pollutant estimate.

const BANDS = Object.freeze({
  pm25: Object.freeze([
    [0, 30, 0, 50], [31, 60, 51, 100], [61, 90, 101, 200], [91, 120, 201, 300], [121, 250, 301, 400], [251, 380, 401, 500],
  ]),
  pm10: Object.freeze([
    [0, 50, 0, 50], [51, 100, 51, 100], [101, 250, 101, 200], [251, 350, 201, 300], [351, 430, 301, 400], [431, 510, 401, 500],
  ]),
});
const CATEGORIES = Object.freeze([
  [50, 'Good'], [100, 'Satisfactory'], [200, 'Moderately polluted'], [300, 'Poor'], [400, 'Very poor'], [500, 'Severe'],
]);

const valid = (c) => typeof c === 'number' && Number.isFinite(c) && c >= 0;

function subIndex(pollutant, concentration) {
  const bands = BANDS[pollutant];
  if (!bands) throw new RangeError(`unknown pollutant: ${pollutant}`);
  if (!valid(concentration)) return null;
  const band = bands.find(([, hi]) => concentration <= hi);
  if (!band) return 500;
  const [lo, hi, iLo, iHi] = band;
  const c = Math.max(concentration, lo);
  return Math.min(500, Math.round(((iHi - iLo) / (hi - lo)) * (c - lo) + iLo));
}

function category(aqi) {
  if (!valid(aqi)) return null;
  for (const [max, name] of CATEGORIES) if (aqi <= max) return name;
  return 'Severe';
}

function cpcbAqi({ pm25 = null, pm10 = null } = {}) {
  const pm25Index = subIndex('pm25', pm25);
  const pm10Index = subIndex('pm10', pm10);
  if (pm25Index === null && pm10Index === null) {
    return { aqi: null, category: null, dominant: null, pm25_index: null, pm10_index: null };
  }
  const dominant = pm10Index === null || (pm25Index !== null && pm25Index >= pm10Index) ? 'pm25' : 'pm10';
  const aqi = dominant === 'pm25' ? pm25Index : pm10Index;
  return { aqi, category: category(aqi), dominant, pm25_index: pm25Index, pm10_index: pm10Index };
}

module.exports = { BANDS, CATEGORIES, subIndex, category, cpcbAqi };
