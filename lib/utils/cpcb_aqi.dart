import 'package:flutter/material.dart';

// Indian National AQI (CPCB breakpoints) from PM2.5 and PM10 only.
// Twin of backend/cpcb-aqi.js; both are tested against
// backend/test/fixtures/cpcb_aqi_vectors.json.
//
// Sub-index Ip = (IHi - ILo) / (BPHi - BPLo) * (C - BPLo) + ILo, rounded.
//  - Band: the first band whose BPHi >= C. A non-integer value in the gap
//    between two bands (e.g. PM2.5 30.5) uses the upper band at its BPLo.
//  - ASSUMPTION: Severe-band BPHi 380 (PM2.5) and 510 (PM10); values above
//    cap at 500.
//  - Missing, non-finite or negative concentration -> null, never 0.
// AQI = max of the available sub-indices; dominant = argmax (PM2.5 on a tie).
// A live 2-pollutant estimate: the official AQI uses 24-h averages.

const _pm25Bands = <List<double>>[
  [0, 30, 0, 50],
  [31, 60, 51, 100],
  [61, 90, 101, 200],
  [91, 120, 201, 300],
  [121, 250, 301, 400],
  [251, 380, 401, 500],
];
const _pm10Bands = <List<double>>[
  [0, 50, 0, 50],
  [51, 100, 51, 100],
  [101, 250, 101, 200],
  [251, 350, 201, 300],
  [351, 430, 301, 400],
  [431, 510, 401, 500],
];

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

/// CPCB sub-index for 'pm25' or 'pm10'; null when the value is missing.
int? cpcbSubIndex(String pollutant, Object? concentration) {
  final bands = switch (pollutant) {
    'pm25' => _pm25Bands,
    'pm10' => _pm10Bands,
    _ => throw ArgumentError('unknown pollutant: $pollutant'),
  };
  final value = _valid(concentration);
  if (value == null) return null;
  for (final band in bands) {
    final lo = band[0], hi = band[1], iLo = band[2], iHi = band[3];
    if (value <= hi) {
      final c = value < lo ? lo : value;
      final ip = ((iHi - iLo) / (hi - lo)) * (c - lo) + iLo;
      final rounded = ip.round();
      return rounded > 500 ? 500 : rounded;
    }
  }
  return 500;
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
  final pm25Index = cpcbSubIndex('pm25', pm25);
  final pm10Index = cpcbSubIndex('pm10', pm10);
  if (pm25Index == null && pm10Index == null) return const CpcbAqi();
  final dominant =
      pm10Index == null || (pm25Index != null && pm25Index >= pm10Index)
          ? 'pm25'
          : 'pm10';
  final aqi = dominant == 'pm25' ? pm25Index : pm10Index;
  return CpcbAqi(
      aqi: aqi,
      category: cpcbCategory(aqi),
      dominant: dominant,
      pm25Index: pm25Index,
      pm10Index: pm10Index);
}
