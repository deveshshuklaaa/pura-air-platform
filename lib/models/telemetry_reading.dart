import 'device.dart';
import 'device_snapshot.dart';
import 'legacy_telemetry.dart';
import '../utils/cpcb_aqi.dart';

const indicatorVersion = 'pura-particulate-v1';

double? measurement(dynamic value,
        {double min = 0, double max = double.infinity}) =>
    value is num && value.isFinite && value >= min && value <= max
        ? value.toDouble()
        : null;
DateTime? telemetryTime(dynamic value) {
  if (value is! num ||
      !value.isFinite ||
      value % 1 != 0 ||
      value <= 0 ||
      value > 8640000000000000) {
    return null;
  }
  return DateTime.fromMillisecondsSinceEpoch(value.toInt());
}

int? mq135Counts(dynamic value) {
  final raw = measurement(value, max: 4095);
  return raw != null && raw % 1 == 0 ? raw.toInt() : null;
}

int? indicatorValue(Map<String, dynamic>? data, String key) {
  if (data?['indicator_version'] != indicatorVersion) return null;
  final value = measurement(data?[key]);
  return value != null && value >= 0 && value <= 500 ? value.round() : null;
}

class TelemetryReading {
  final DateTime timestamp;
  final double? pm25, pm10;
  final int? indicator;
  final bool isTestData;
  final String? eventId;
  const TelemetryReading(
      {required this.timestamp,
      this.pm25,
      this.pm10,
      this.indicator,
      this.isTestData = false,
      this.eventId});
  static TelemetryReading? parse(Map<String, dynamic> data) {
    final time = telemetryTime(data['timestamp']);
    if (time == null) return null;
    return TelemetryReading(
        timestamp: time,
        pm25: measurement(data['pm25'], max: 5000),
        pm10: measurement(data['pm10'], max: 5000),
        indicator: indicatorValue(data, 'particulate_indicator'),
        isTestData: data['source'] == 'simulator',
        eventId:
            data['event_id'] is String ? data['event_id'] as String : null);
  }
}

Device mapTelemetryDevice(
    {required String deviceId,
    required Map<String, dynamic> metadata,
    Map<String, dynamic>? state,
    Map<String, dynamic>? forecast,
    required DateTime now,
    bool loading = false,
    String? error,
    Map<String, dynamic>? sensors,
    LegacyFreshnessTracker? legacyTracker}) {
  if (isLegacyTelemetry(state)) {
    return _mapLegacyDevice(
        deviceId: deviceId,
        metadata: metadata,
        state: state!,
        sensors: sensors,
        forecast: forecast,
        tracker: legacyTracker,
        now: now,
        loading: loading,
        error: error);
  }
  final measured =
      telemetryTime(state?['timestamp'] ?? state?['device_timestamp']);
  final received =
      telemetryTime(state?['server_received_at'] ?? state?['last_updated']);
  final aqi = indicatorValue(state, 'particulate_indicator');
  final matchingForecast = forecast?['source_event_id'] == state?['event_id'] &&
      telemetryTime(forecast?['calculated_at']) != null;
  final forecast10 =
      matchingForecast ? indicatorValue(forecast, 'aqi_10min') : null;
  final forecast30 =
      matchingForecast ? indicatorValue(forecast, 'aqi_30min') : null;
  bool recent(DateTime? time) =>
      time != null &&
      now.difference(time).inMilliseconds >= -300000 &&
      now.difference(time) <= const Duration(minutes: 2);
  return Device(
      deviceId: deviceId,
      name:
          metadata['name'] is String ? metadata['name'] as String : 'PURA AIR',
      role: metadata['role'] == 'owner' ? 'owner' : 'shared',
      online: error == null && recent(measured) && recent(received),
      lastSeen: measured ?? DateTime.fromMillisecondsSinceEpoch(0),
      snapshot: DeviceSnapshot(
          co2: measurement(state?['co2'], max: 50000),
          pm25Avg: measurement(state?['pm25'], max: 5000),
          pm10: measurement(state?['pm10'], max: 5000),
          mq135Raw: mq135Counts(state?['mq135_raw']),
          aqi: aqi,
          aqiCategory:
              aqi == null ? 'Unavailable' : 'Prototype band ${aqi ~/ 100 + 1}',
          aqiTrend: aqi == null || forecast10 == null ? null : forecast10 - aqi,
          gasIndex: measurement(state?['gas_index'], max: 1000),
          fanLevel: (measurement(state?['fan_level']) ?? 1).round().clamp(1, 5),
          mist: state?['mist'] == true,
          mode: state?['mode'] == 'MANUAL' ? 'MANUAL' : 'AUTO',
          humidity: measurement(state?['humidity'], max: 100),
          temperature: measurement(state?['temperature'], min: -40, max: 85),
          forecast10: forecast10,
          forecast30: forecast30,
          forecastAt: telemetryTime(forecast?['calculated_at']),
          measuredAt: measured,
          receivedAt: received,
          eventId: state?['event_id'] is String
              ? state!['event_id'] as String
              : null,
          loading: loading,
          error: error,
          isTestData: state?['source'] == 'simulator'));
}

/// Legacy ESP1 mapping (Phase 3D-App). Device uptime fields are never turned
/// into dates: measuredAt/receivedAt stay null, and liveness comes only from
/// the repository's [LegacyFreshnessTracker] (client receipt of changes).
/// Measurement fields keep their existing names, ranges and labels.
Device _mapLegacyDevice(
    {required String deviceId,
    required Map<String, dynamic> metadata,
    required Map<String, dynamic> state,
    Map<String, dynamic>? sensors,
    Map<String, dynamic>? forecast,
    LegacyFreshnessTracker? tracker,
    required DateTime now,
    required bool loading,
    String? error}) {
  final freshness = tracker?.status(now) ?? LegacyFreshness.checking;
  final changedAt =
      freshness == LegacyFreshness.checking ? null : tracker?.lastChangeAt;
  final trend = legacyForecast(forecast, now);
  final prediction = parseLegacyPrediction(forecast);
  final predictionFresh = prediction?.isFreshAt(now) ?? false;
  final predictionOfflineMinutes =
      prediction != null && !predictionFresh ? prediction.offlineMinutesAt(now) : null;

  // Contract §4.3: zeros right after a reboot are warm-up placeholders, not
  // readings. PM == 0 within 40 s of the observed reset; SCD 0.0 until the
  // field's first non-zero value after it. Any field stuck > 2 min after reset
  // reports "No reading, check sensor".
  final stuck = tracker?.warmupStuck(now) ?? false;
  final warming = <String>{};
  final checkSensor = <String>{};
  double? reading(String key, double? value, bool warmingUp) {
    if (value == 0 && warmingUp) {
      if (stuck) {
        checkSensor.add(key);
      } else {
        warming.add(key);
      }
      return null;
    }
    return value;
  }

  final pmWarm = tracker?.pmWarmingUp(now) ?? false;
  bool scdWarm(String field) => tracker?.scdWarmingUp(field) ?? false;
  final pm1 = reading(
      'pm1', measurement(state['pm1'] ?? sensors?['pm1'], max: 5000), pmWarm);
  final pm25 = reading('pm25', measurement(state['pm25'], max: 5000), pmWarm);
  final pm10 = reading('pm10', measurement(state['pm10'], max: 5000), pmWarm);
  final co2 =
      reading('co2', measurement(state['co2'], max: 50000), scdWarm('co2'));
  final humidity = reading('humidity',
      measurement(state['humidity'], max: 100), scdWarm('humidity'));
  final temperature = reading(
      'temperature',
      measurement(state['temperature'], min: -40, max: 85),
      scdWarm('temperature'));
  // Indian AQI (CPCB breakpoints) estimated from the live PM; the firmware's
  // own state.aqi is ignored (its scale is not the product's AQI).
  final indianAqi = cpcbAqi(pm25: pm25, pm10: pm10);
  return Device(
      deviceId: deviceId,
      name:
          metadata['name'] is String ? metadata['name'] as String : 'PURA AIR',
      role: metadata['role'] == 'owner' ? 'owner' : 'shared',
      online: error == null && freshness == LegacyFreshness.fresh,
      lastSeen: changedAt ?? DateTime.fromMillisecondsSinceEpoch(0),
      snapshot: DeviceSnapshot(
          co2: co2,
          pm1: pm1,
          pm25Avg: pm25,
          pm10: pm10,
          mq135Raw: mq135Counts(state['mq135_raw'] ?? sensors?['mq135_raw']),
          aqi: indianAqi.aqi,
          aqiCategory: indianAqi.category ?? 'Unavailable',
          aqiDominant: indianAqi.dominant,
          aqiTrend: null,
          gasIndex: measurement(state['gas_index'], max: 1000),
          // v2 control fields are inert for legacy (never shown or written; the
          // legacy write path is mode-only): the raw mode label, no fan level
          // (0 is outside v2's 1..5), no mist.
          fanLevel: 0,
          mist: false,
          mode: legacyModeLabel(state['mode']),
          legacyMode: legacyModeLabel(state['mode']),
          legacyFan: legacySwitchState(state['fan']),
          legacyMist: legacySwitchState(state['mist']),
          humidity: humidity,
          temperature: temperature,
          legacyWarmingUp: warming,
          legacyCheckSensor: checkSensor,
          legacyPrediction: prediction,
          predictionFresh: predictionFresh,
          predictionOfflineMinutes: predictionOfflineMinutes,
          forecast10: trend?.aqi10,
          forecast30: trend?.aqi30,
          forecastAt: trend?.calculatedAt,
          loading: loading,
          error: error,
          isLegacy: true,
          legacyFreshness: freshness,
          appReceivedAt: changedAt,
          appReceivedAge: changedAt == null ? null : now.difference(changedAt)));
}
