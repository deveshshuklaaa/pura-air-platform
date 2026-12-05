import 'telemetry_reading.dart';

/// One 1-minute history document written by backend/history.js
/// (devices/<id>/history/<bucket_start_ms>), for legacy devices.
///
/// Every value is optional: a missing or malformed field is null, never 0.
class HistoryBucket {
  final DateTime timestamp;
  final double? pm1, pm25, pm10, co2, temperature, humidity;
  final double? pm25Max, pm10Max;
  final int? aqiIn;
  final String? aqiInCategory;
  final int? samples;

  const HistoryBucket(
      {required this.timestamp,
      this.pm1,
      this.pm25,
      this.pm10,
      this.co2,
      this.temperature,
      this.humidity,
      this.pm25Max,
      this.pm10Max,
      this.aqiIn,
      this.aqiInCategory,
      this.samples});

  static HistoryBucket? parse(Map<String, dynamic> data) {
    final time = telemetryTime(data['timestamp']);
    if (time == null) return null;
    final aqi = measurement(data['aqi_in'], max: 500);
    final category = data['aqi_in_category'];
    final samples = measurement(data['samples']);
    return HistoryBucket(
        timestamp: time,
        pm1: measurement(data['pm1'], max: 5000),
        pm25: measurement(data['pm25'], max: 5000),
        pm10: measurement(data['pm10'], max: 5000),
        co2: measurement(data['co2'], max: 50000),
        temperature: measurement(data['temperature'], min: -40, max: 85),
        humidity: measurement(data['humidity'], max: 100),
        pm25Max: measurement(data['pm25_max'], max: 5000),
        pm10Max: measurement(data['pm10_max'], max: 5000),
        aqiIn: aqi?.round(),
        aqiInCategory: category is String ? category : null,
        samples: samples?.round());
  }

  double? value(String metric) => switch (metric) {
        'pm25' => pm25,
        'pm10' => pm10,
        'co2' => co2,
        'humidity' => humidity,
        'temperature' => temperature,
        _ => null,
      };
}
