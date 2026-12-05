import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pura_air/data/rtdb/cpcb_aqi.dart';

/// The same vectors as backend/test/cpcb-aqi.test.js, the root app's
/// test/cpcb_aqi_test.dart and ai-sidecar/tests/test_aqi_vectors.py.
void main() {
  final file = File('../backend/test/fixtures/cpcb_aqi_vectors.json');
  final doc = jsonDecode(file.readAsStringSync()) as Map<String, dynamic>;
  final cases = (doc['cases'] as List).cast<Map<String, dynamic>>();

  test('shared CPCB vectors match the rtdb implementation', () {
    expect(cases.length, greaterThanOrEqualTo(50));
    for (final c in cases) {
      final r = cpcbAqi(pm25: c['pm25'], pm10: c['pm10']);
      final e = c['expected'] as Map<String, dynamic>;
      final name = c['name'];
      expect(r.aqi, e['aqi'], reason: '$name aqi');
      expect(r.category, e['category'], reason: '$name category');
      expect(r.dominant, e['dominant'], reason: '$name dominant');
      expect(r.pm25Index, e['pm25_index'], reason: '$name pm25_index');
      expect(r.pm10Index, e['pm10_index'], reason: '$name pm10_index');
    }
  });
}
