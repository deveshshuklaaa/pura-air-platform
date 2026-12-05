/// Indian National AQI (CPCB breakpoints) from PM2.5 and PM10, identical to
/// backend/cpcb-aqi.js and the root app's lib/utils/cpcb_aqi.dart, and tested
/// against the same vectors (backend/test/fixtures/cpcb_aqi_vectors.json).
///
/// Continuous breakpoints: PM2.5 [0, 30, 60, 90, 120, 250, 380], PM10
/// [0, 50, 100, 250, 350, 430, 510] -> [0, 50, 100, 200, 300, 400, 500];
/// rounded half up, capped at 500. Missing or negative concentration -> null.
/// Dominant = larger unrounded sub-index (PM2.5 on a tie). A live estimate:
/// the official AQI uses 24-hour averages.
library;

const _pm25Edges = <double>[0, 30, 60, 90, 120, 250, 380];
const _pm10Edges = <double>[0, 50, 100, 250, 350, 430, 510];
const _index = <double>[0, 50, 100, 200, 300, 400, 500];

double? _valid(Object? c) =>
    c is num && c.isFinite && c >= 0 ? c.toDouble() : null;

int _roundHalfUp(double x) {
  final r = (x + 0.5).floor();
  return r > 500 ? 500 : r;
}

double? _raw(List<double> edges, Object? concentration) {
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

/// The CPCB category names (official spelling).
String? cpcbCategoryName(int? aqi) {
  if (aqi == null || aqi < 0) return null;
  if (aqi <= 50) return 'Good';
  if (aqi <= 100) return 'Satisfactory';
  if (aqi <= 200) return 'Moderately polluted';
  if (aqi <= 300) return 'Poor';
  if (aqi <= 400) return 'Very poor';
  return 'Severe';
}

class CpcbResult {
  const CpcbResult({this.aqi, this.dominant, this.pm25Index, this.pm10Index});
  final int? aqi, pm25Index, pm10Index;
  final String? dominant;
  String? get category => cpcbCategoryName(aqi);
}

CpcbResult cpcbAqi({Object? pm25, Object? pm10}) {
  final a = _raw(_pm25Edges, pm25);
  final b = _raw(_pm10Edges, pm10);
  if (a == null && b == null) return const CpcbResult();
  final dominant = b == null || (a != null && a >= b) ? 'pm25' : 'pm10';
  return CpcbResult(
    aqi: _roundHalfUp(dominant == 'pm25' ? a! : b!),
    dominant: dominant,
    pm25Index: a == null ? null : _roundHalfUp(a),
    pm10Index: b == null ? null : _roundHalfUp(b),
  );
}
