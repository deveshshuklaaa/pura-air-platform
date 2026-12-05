import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pura_air/utils/cpcb_aqi.dart';

// Same vector file as backend/test/cpcb-aqi.test.js.
void main() {
  final doc = jsonDecode(
          File('backend/test/fixtures/cpcb_aqi_vectors.json').readAsStringSync())
      as Map<String, dynamic>;
  final cases = (doc['cases'] as List).cast<Map<String, dynamic>>();

  test('shared CPCB vectors match the Dart implementation', () {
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

  test('categories and colours', () {
    expect(cpcbCategory(null), isNull);
    expect(cpcbCategory(100), 'Satisfactory');
    expect(cpcbCategory(101), 'Moderately polluted');
    expect(cpcbCategory(500), 'Severe');
    expect(cpcbCategoryColor('Good'), isNot(cpcbCategoryColor('Severe')));
    expect(cpcbPollutantLabel('pm25'), 'PM2.5');
  });
}
