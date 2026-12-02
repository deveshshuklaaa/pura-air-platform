import 'legacy_telemetry.dart';

class DeviceSnapshot {
  final double? co2, pm1, pm25Avg, pm10, gasIndex, humidity, temperature;
  final int? aqi, aqiTrend, forecast10, forecast30;
  final int? mq135Raw;
  final String aqiCategory;

  /// Legacy only: dominant pollutant of the Indian AQI estimate ('pm25' or
  /// 'pm10'), null when unavailable.
  final String? aqiDominant;
  final int fanLevel;
  final bool mist, isTestData, loading;
  final String mode;
  final String? eventId, error;
  final DateTime? measuredAt, receivedAt, forecastAt;

  /// Legacy ESP1 firmware state (no event_id, uptime clock). See
  /// legacy_telemetry.dart. Always false for telemetry v2.
  final bool isLegacy;

  /// Legacy only: liveness derived from app receipt of observed changes.
  final LegacyFreshness? legacyFreshness;

  /// Legacy only: client (app) receipt time of the last observed change, and
  /// its age when this snapshot was mapped. Never device time.
  final DateTime? appReceivedAt;
  final Duration? appReceivedAge;

  /// Legacy only, display only: the firmware's own mode label
  /// (SMART/ECO/POWER/IDEAL or 'Unknown') and fan/mist relay states
  /// (null = unknown). For legacy devices the v2 control fields [mode],
  /// [fanLevel] and [mist] are inert placeholders that are never shown or
  /// written: controls are unavailable for legacy firmware.
  final String? legacyMode;
  final bool? legacyFan, legacyMist;

  /// Legacy only: fields whose zero reading is a post-reboot warm-up value
  /// (contract §4.3). Their numeric field is null and the UI shows
  /// "Warming up". Keys: pm1, pm25, pm10, co2, temperature, humidity.
  final Set<String> legacyWarmingUp;

  /// Legacy only: fields stuck in warm-up > 2 min after reset; UI shows
  /// "No reading, check sensor".
  final Set<String> legacyCheckSensor;

  /// Legacy only: parsed `devices/<id>/forecast` prediction payload (P3-app).
  final LegacyPrediction? legacyPrediction;

  /// Legacy only: whether `legacyPrediction.calculatedAt` is within 90 s of
  /// phone time, and offline age in minutes when stale.
  final bool predictionFresh;
  final int? predictionOfflineMinutes;

  const DeviceSnapshot(
      {required this.co2,
      required this.pm25Avg,
      this.pm1,
      this.pm10,
      this.mq135Raw,
      required this.aqi,
      required this.aqiCategory,
      this.aqiDominant,
      required this.aqiTrend,
      required this.gasIndex,
      required this.fanLevel,
      required this.mist,
      required this.mode,
      required this.humidity,
      required this.temperature,
      this.forecast10,
      this.forecast30,
      this.forecastAt,
      this.eventId,
      this.measuredAt,
      this.receivedAt,
      this.error,
      this.loading = false,
      this.isTestData = false,
      this.isLegacy = false,
      this.legacyFreshness,
      this.appReceivedAt,
      this.appReceivedAge,
      this.legacyMode,
      this.legacyFan,
      this.legacyMist,
      this.legacyWarmingUp = const {},
      this.legacyCheckSensor = const {},
      this.legacyPrediction,
      this.predictionFresh = false,
      this.predictionOfflineMinutes});

  DeviceSnapshot copyWith(
          {double? co2,
          double? pm25Avg,
          int? aqi,
          int? mq135Raw,
          String? aqiCategory,
          int? aqiTrend,
          double? gasIndex,
          int? fanLevel,
          bool? mist,
          String? mode,
          double? humidity,
          double? temperature}) =>
      DeviceSnapshot(
          co2: co2 ?? this.co2,
          pm25Avg: pm25Avg ?? this.pm25Avg,
          pm1: pm1,
          pm10: pm10,
          mq135Raw: mq135Raw ?? this.mq135Raw,
          aqi: aqi ?? this.aqi,
          aqiCategory: aqiCategory ?? this.aqiCategory,
          aqiDominant: aqiDominant,
          aqiTrend: aqiTrend ?? this.aqiTrend,
          gasIndex: gasIndex ?? this.gasIndex,
          fanLevel: fanLevel ?? this.fanLevel,
          mist: mist ?? this.mist,
          mode: mode ?? this.mode,
          humidity: humidity ?? this.humidity,
          temperature: temperature ?? this.temperature,
          forecast10: forecast10,
          forecast30: forecast30,
          forecastAt: forecastAt,
          eventId: eventId,
          measuredAt: measuredAt,
          receivedAt: receivedAt,
          error: error,
          loading: loading,
          isTestData: isTestData,
          isLegacy: isLegacy,
          legacyFreshness: legacyFreshness,
          appReceivedAt: appReceivedAt,
          appReceivedAge: appReceivedAge,
          legacyMode: legacyMode,
          legacyFan: legacyFan,
          legacyMist: legacyMist,
          legacyWarmingUp: legacyWarmingUp,
          legacyCheckSensor: legacyCheckSensor,
          legacyPrediction: legacyPrediction,
          predictionFresh: predictionFresh,
          predictionOfflineMinutes: predictionOfflineMinutes);
}
