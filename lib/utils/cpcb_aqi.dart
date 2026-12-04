import 'package:flutter/material.dart';

// Indian National AQI (CPCB breakpoints) from PM2.5 and PM10 only.
// Twin of backend/cpcb-aqi.js; both are tested against
// backend/test/fixtures/cpcb_aqi_vectors.json (also checked against the
// forecast runtime's aqi.py by ai-sidecar/tests/test_aqi_vectors.py).
//
// Continuous breakpoints, identical to the forecast runtime and the proposed
// device-screen function, so the unit, the app and the service agree:
//   PM2.5 [0, 30, 60, 90, 120, 250, 380], PM10 [0, 50, 100, 250, 350, 430, 510]
//   -> index [0, 50, 100, 200, 300, 400, 500].
// Ip = ILo + (IHi - ILo) * (C - BPLo) / (BPHi - BPLo) on the first segment
// with C <= BPHi; above the last edge 500 (cap). Rounded half up. No gaps.
//  - ASSUMPTION: Severe-band BPHi 380 (PM2.5) and 510 (PM10).
//  - Missing, non-finite or negative concentration -> null, never 0.
// AQI = the larger sub-index; dominant = larger unrounded sub-index (PM2.5 on
// a tie). A live 2-pollutant estimate: the official AQI uses 24-h averages.

const _pm25Edges = <double>[0, 30, 60, 90, 120, 250, 380];
const _pm10Edges = <double>[0, 50, 100, 250, 350, 430, 510];
const _index = <double>[0, 50, 100, 200, 300, 400, 500];

const cpcbCategories = [
  'Good',
  'Satisfactory',
  'Moderately polluted',
  'Poor',
  'Very poor',
  'Severe',
];

const cpcbAqiTitle = 'Indian AQI (CPCB breakpoints, estimate)';
const cpcbAqiFootnote =
    'Official AQI uses 24-h averages; this is a live estimate';

double? _valid(Object? c) =>
    c is num && c.isFinite && c >= 0 ? c.toDouble() : null;

int _roundHalfUp(double x) {
  final r = (x + 0.5).floor();
  return r > 500 ? 500 : r;
}

/// Unrounded CPCB sub-index; null when the value is missing.
double? cpcbRawSubIndex(String pollutant, Object? concentration) {
  final edges = switch (pollutant) {
    'pm25' => _pm25Edges,
    'pm10' => _pm10Edges,
    _ => throw ArgumentError('unknown pollutant: $pollutant'),
  };
  final c = _valid(concentration);
  if (c == null) return null;
  for (var i = 0; i < _index.length - 1; i++) {
    if (c <= edges[i + 1]) {
      return _index[i] +
          (_index[i + 1] - _index[i]) *
              (c - edges[i]) /
              (edges[i + 1] - edges[i]);
    }
  }
  return 500;
}

/// CPCB sub-index for 'pm25' or 'pm10'; null when the value is missing.
int? cpcbSubIndex(String pollutant, Object? concentration) {
  final raw = cpcbRawSubIndex(pollutant, concentration);
  return raw == null ? null : _roundHalfUp(raw);
}

String? cpcbCategory(int? aqi) {
  if (aqi == null || aqi < 0) return null;
  if (aqi <= 50) return cpcbCategories[0];
  if (aqi <= 100) return cpcbCategories[1];
  if (aqi <= 200) return cpcbCategories[2];
  if (aqi <= 300) return cpcbCategories[3];
  if (aqi <= 400) return cpcbCategories[4];
  return cpcbCategories[5];
}

/// CPCB category colours (Good dark green ... Severe maroon).
Color cpcbCategoryColor(String? category) => switch (category) {
      'Good' => const Color(0xFF00B050),
      'Satisfactory' => const Color(0xFF92D050),
      'Moderately polluted' => const Color(0xFFFFD400),
      'Poor' => const Color(0xFFFF9900),
      'Very poor' => const Color(0xFFFF0000),
      'Severe' => const Color(0xFFC00000),
      _ => Colors.grey,
    };

String cpcbPollutantLabel(String? pollutant) => switch (pollutant) {
      'pm25' => 'PM2.5',
      'pm10' => 'PM10',
      _ => 'Unavailable',
    };

class CpcbAqi {
  final int? aqi, pm25Index, pm10Index;
  final String? category, dominant;
  const CpcbAqi(
      {this.aqi, this.category, this.dominant, this.pm25Index, this.pm10Index});
}

CpcbAqi cpcbAqi({Object? pm25, Object? pm10}) {
  final a = cpcbRawSubIndex('pm25', pm25);
  final b = cpcbRawSubIndex('pm10', pm10);
  if (a == null && b == null) return const CpcbAqi();
  final dominant = b == null || (a != null && a >= b) ? 'pm25' : 'pm10';
  final aqi = _roundHalfUp(dominant == 'pm25' ? a! : b!);
  return CpcbAqi(
      aqi: aqi,
      category: cpcbCategory(aqi),
      dominant: dominant,
      pm25Index: a == null ? null : _roundHalfUp(a),
      pm10Index: b == null ? null : _roundHalfUp(b));
}
