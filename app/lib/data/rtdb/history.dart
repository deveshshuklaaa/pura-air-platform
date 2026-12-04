/// Firestore `devices/{id}/history` documents (1-minute buckets written by
/// backend/history.js) turned into the app's History for 1 h, 24 h and 7 d.
library;

import '../models.dart';
import 'cpcb_aqi.dart';

/// One parsed bucket. Every value is optional: missing or malformed is null,
/// never 0.
class MinuteBucket {
  const MinuteBucket({
    required this.startMs,
    this.pm25,
    this.pm10,
    this.co2,
    this.temperature,
    this.humidity,
  });
  final int startMs;
  final double? pm25, pm10, co2, temperature, humidity;

  static double? _m(Object? v, {double min = 0, double max = 50000}) =>
      v is num && v.isFinite && v >= min && v <= max ? v.toDouble() : null;

  static MinuteBucket? parse(Map<String, dynamic> d) {
    final t = d['timestamp'];
    if (t is! num || !t.isFinite || t <= 0 || t % 1 != 0) return null;
    return MinuteBucket(
      startMs: t.toInt(),
      pm25: _m(d['pm25'], max: 5000),
      pm10: _m(d['pm10'], max: 5000),
      co2: _m(d['co2']),
      temperature: _m(d['temperature'], min: -40, max: 85),
      humidity: _m(d['humidity'], max: 100),
    );
  }
}

Duration rangeSpan(HistoryRange r) => switch (r) {
  HistoryRange.hour => const Duration(hours: 1),
  HistoryRange.day => const Duration(hours: 24),
  HistoryRange.week => const Duration(days: 7),
};

/// Chart bucket per range: 1 min, 5 min, 30 min.
int rangeBucketSeconds(HistoryRange r) => switch (r) {
  HistoryRange.hour => 60,
  HistoryRange.day => 300,
  HistoryRange.week => 1800,
};

double? _mean(Iterable<double?> xs) {
  var sum = 0.0, n = 0;
  for (final x in xs) {
    if (x == null) continue;
    sum += x;
    n++;
  }
  return n == 0 ? null : sum / n;
}

/// Averages the minute buckets inside [range] (ending at [now]) into chart
/// buckets. Buckets with no PM2.5 are left out (no zero is invented).
History buildHistory(
  Iterable<MinuteBucket> minutes,
  HistoryRange range, {
  required DateTime now,
}) {
  final step = rangeBucketSeconds(range) * 1000;
  final from = now.millisecondsSinceEpoch - rangeSpan(range).inMilliseconds;
  final groups = <int, List<MinuteBucket>>{};
  for (final m in minutes) {
    if (m.startMs < from || m.startMs > now.millisecondsSinceEpoch) continue;
    groups.putIfAbsent(m.startMs - m.startMs % step, () => []).add(m);
  }
  final keys = groups.keys.toList()..sort();
  final points = <HistoryPoint>[];
  for (final k in keys) {
    final g = groups[k]!;
    final pm25 = _mean(g.map((m) => m.pm25));
    if (pm25 == null) continue;
    final pm10 = _mean(g.map((m) => m.pm10));
    points.add(
      HistoryPoint(
        ts: DateTime.fromMillisecondsSinceEpoch(k, isUtc: true),
        pm25: pm25,
        pm10: pm10,
        aqi: cpcbAqi(pm25: pm25, pm10: pm10).aqi,
        co2Ppm: _mean(g.map((m) => m.co2)),
        temperatureC: _mean(g.map((m) => m.temperature)),
        humidityPct: _mean(g.map((m) => m.humidity)),
      ),
    );
  }
  return History(
    range: range,
    bucketSeconds: rangeBucketSeconds(range),
    points: List.unmodifiable(points),
  );
}
