'use strict';
// Indian National AQI (CPCB breakpoints) from PM2.5 and PM10 only. Pure, no I/O.
// The Dart twin is lib/utils/cpcb_aqi.dart; both are tested against test/fixtures/cpcb_aqi_vectors.json,
// and ai-sidecar/tests/test_aqi_vectors.py checks the same vectors against the source runtime's aqi.py.
//
// Continuous breakpoints (P3, aligned with ai-sidecar/pura_ai/aqi.py and the device-screen function
// proposed in the source repository's firebase/FIRMWARE_CHANGE.md, so the unit, the app and the service
// show the same number):
//   PM2.5 [0, 30, 60, 90, 120, 250, 380] ug/m3, PM10 [0, 50, 100, 250, 350, 430, 510] ug/m3
//   -> index [0, 50, 100, 200, 300, 400, 500].
//   Ip = ILo + (IHi - ILo) * (C - BPLo) / (BPHi - BPLo) on the first segment with C <= BPHi (same operation
//   order as aqi.py, so results are bit-identical); above the last edge Ip = 500 (cap).
//   Rounding: half up, floor(x + 0.5). There are no gaps between bands (30.5 -> 50.8 -> 51).
//   ASSUMPTION (as before): CPCB publishes Severe as "> 250" (PM2.5) / "> 430" (PM10); 380 / 510 close it.
// Difference from aqi.py, kept on purpose (contract §4): a missing, non-finite or negative concentration
// gives a null sub-index, never 0 (aqi.py clamps negatives to 0 and requires PM2.5).
// AQI = the larger sub-index (null when neither PM is available); dominant = the pollutant with the larger
// unrounded sub-index (PM2.5 on a tie), as in aqi.py. pm25_index / pm10_index are the rounded sub-indices.
//
// Simplifications (documented in FINAL_PROJECT_REPORT.md): the official AQI uses 24-h averages of at
// least three pollutants; this is a live, 2-pollutant estimate.

const EDGES = Object.freeze({
  pm25: Object.freeze([0, 30, 60, 90, 120, 250, 380]),
  pm10: Object.freeze([0, 50, 100, 250, 350, 430, 510]),
});
const INDEX = Object.freeze([0, 50, 100, 200, 300, 400, 500]);
const CATEGORIES = Object.freeze([
  [50, 'Good'], [100, 'Satisfactory'], [200, 'Moderately polluted'], [300, 'Poor'], [400, 'Very poor'], [500, 'Severe'],
]);

const valid = (c) => typeof c === 'number' && Number.isFinite(c) && c >= 0;
const roundHalfUp = (x) => Math.floor(x + 0.5);

// Unrounded sub-index (aqi.py _sub), or null for a missing concentration.
function rawSubIndex(pollutant, concentration) {
  const edges = EDGES[pollutant];
  if (!edges) throw new RangeError(`unknown pollutant: ${pollutant}`);
  if (!valid(concentration)) return null;
  for (let i = 0; i < INDEX.length - 1; i += 1) {
    if (concentration <= edges[i + 1]) {
      return INDEX[i] + (INDEX[i + 1] - INDEX[i]) * (concentration - edges[i]) / (edges[i + 1] - edges[i]);
    }
  }
  return 500;
}

function subIndex(pollutant, concentration) {
  const raw = rawSubIndex(pollutant, concentration);
  return raw === null ? null : Math.min(500, roundHalfUp(raw));
}

function category(aqi) {
  if (!valid(aqi)) return null;
  for (const [max, name] of CATEGORIES) if (aqi <= max) return name;
  return 'Severe';
}

function cpcbAqi({ pm25 = null, pm10 = null } = {}) {
  const a = rawSubIndex('pm25', pm25);
  const b = rawSubIndex('pm10', pm10);
  if (a === null && b === null) {
    return { aqi: null, category: null, dominant: null, pm25_index: null, pm10_index: null };
  }
  const dominant = b === null || (a !== null && a >= b) ? 'pm25' : 'pm10';
  const aqi = Math.min(500, roundHalfUp(dominant === 'pm25' ? a : b));
  return {
    aqi, category: category(aqi), dominant,
    pm25_index: a === null ? null : Math.min(500, roundHalfUp(a)),
    pm10_index: b === null ? null : Math.min(500, roundHalfUp(b)),
  };
}

module.exports = { EDGES, INDEX, CATEGORIES, rawSubIndex, subIndex, category, cpcbAqi };
