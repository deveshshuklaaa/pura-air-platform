/// Live data from the flashed unit (RTDB `devices/{id}/{sensors,state,forecast}`)
/// mapped onto the app's models. Pure code, no Firebase imports, so it is
/// tested directly.
///
/// The rules follow docs/development/PURA_AIR_RTDB_CONTRACT.md §4 and the
/// behaviour proven in the root app (lib/models/legacy_telemetry.dart):
///  * liveness is the phone's receipt time of CHANGES to sensors.counter or
///    state.last_updated (device clocks are uptime, never dates);
///  * zeros right after a reboot are warm-up, not clean air;
///  * PM while the mist runs, and for a settle period after, is marked;
///  * the prediction (forecast node, written by backend/prediction-service.js)
///    is used only while calculated_at is within 90 s of the phone clock.
library;

import '../models.dart';
import 'cpcb_aqi.dart';

// ------------------------------------------------------------- constants

/// Freshness threshold for receipt-time liveness.
const liveFreshness = Duration(minutes: 2);

/// PM == 0 within this long of an observed reset is PMS warm-up.
const livePmWarmup = Duration(seconds: 40);

/// A field still warming up this long after a reset reports a sensor check.
const liveWarmupStuck = Duration(minutes: 2);

/// SCD4x fields whose 0.0 before the first non-zero value is "no reading yet".
const liveScdFields = ['co2', 'temperature', 'humidity'];

/// Mist settle time after the mist stops (contract §4.5 placeholder; same
/// value as backend/ingest-clean.js settle_s).
const liveMistSettle = Duration(seconds: 120);

/// The prediction is fresh only while calculated_at is this close to now.
const livePredictionMaxAge = Duration(seconds: 90);

/// The alert AQI the prediction service asks the model about (Phase A).
const liveAlertAqi = 100;

/// The only modes the flashed ESP1 accepts on controls/mode.
const liveCommandModes = ['ECO', 'POWER', 'SMART'];

const warmingUpLabel = 'Warming up';
const checkSensorLabel = 'No reading, check sensor';

/// Shown wherever times appear: the firmware sends no clock time.
const legacyTimeNote =
    'Legacy firmware: the device sends no clock time, so times shown are '
    'when this phone received the data.';

/// Phone mode changes reach RTDB but the flashed ESP1 does not act on them.
const modeStreamNote =
    'Mode changes from the phone are saved but not yet applied by the unit: '
    'the flashed firmware ignores the controls stream until dev1 fixes ESP1. '
    "Use the unit's buttons to change mode for now.";

/// Why fan and mist switches and Manual are hidden.
const noManualNote =
    "This unit has no cloud command for fan or mist on their own, so Manual "
    "is not offered. Use the unit's buttons.";

/// Shown to shared (non-owner) members on the Control tab.
const sharedReadOnlyNote =
    'Shared access is read-only. Only the owner can change the mode.';

/// Why add, rename, share and remove are hidden.
const manageHiddenNote =
    'Adding, renaming, sharing and removing devices need the pairing service, '
    'which this build does not use yet.';

const mistPmNote =
    'Mist is on or settling: PM readings are affected by the mist.';

// ------------------------------------------------------------- freshness

enum LiveFreshness {
  /// Not yet proven live (no field has changed twice since the app attached).
  checking,

  /// A change was received within the last two minutes.
  fresh,

  /// No change received for more than two minutes.
  stale,
}

/// Receipt-time liveness, reboot and mist tracking for one device. A port of
/// the root app's LegacyFreshnessTracker plus mist settle tracking.
class LiveTracker {
  LiveTracker({this.threshold = liveFreshness});
  final Duration threshold;

  DateTime? _firstObservedAt;
  DateTime? _lastChangeAt;
  DateTime? _resetAt;
  final Map<String, num> _lastValues = {};
  final Map<String, int> _changeCounts = {};
  final Set<String> _nonZeroSinceReset = {};
  bool _mistOn = false;
  DateTime? _mistOffAt;

  DateTime? get lastChangeAt => _lastChangeAt;
  DateTime? get lastResetAt => _resetAt;
  bool get proven => _changeCounts.values.any((c) => c >= 2);

  void observeState(Map<String, dynamic>? state, DateTime at) {
    _observe(
      'state.last_updated',
      state?['last_updated'],
      at,
      (uptime) => uptime >= 0 && uptime < livePmWarmup.inMilliseconds
          ? Duration(milliseconds: uptime.round())
          : null,
    );
    _observeScd(state);
    final mist = state?['mist'];
    if (mist == true) {
      _mistOn = true;
      _mistOffAt = null;
    } else if (mist == false && _mistOn) {
      _mistOn = false;
      _mistOffAt = at;
    }
  }

  void observeSensors(Map<String, dynamic>? sensors, DateTime at) {
    _observe(
      'sensors.counter',
      sensors?['counter'],
      at,
      (counter) => counter >= 1 && counter <= 8 && counter % 1 == 0
          ? Duration(seconds: 5 * (counter.toInt() - 1))
          : null,
    );
    _observeScd(sensors);
  }

  void _observe(
    String field,
    Object? value,
    DateTime at,
    Duration? Function(num value) sinceResetOnFirstSight,
  ) {
    _firstObservedAt ??= at;
    if (value is! num || !value.isFinite) return;
    final previous = _lastValues[field];
    _lastValues[field] = value;
    if (previous == null) {
      final since = sinceResetOnFirstSight(value);
      if (since != null) _markReset(at.subtract(since));
      return;
    }
    if (previous == value) return;
    if (value < previous) _markReset(at);
    _changeCounts[field] = (_changeCounts[field] ?? 0) + 1;
    _lastChangeAt = at;
  }

  void _markReset(DateTime at) {
    if (_resetAt == null || at.isAfter(_resetAt!)) _resetAt = at;
    _nonZeroSinceReset.clear();
  }

  void _observeScd(Map<String, dynamic>? values) {
    for (final f in liveScdFields) {
      final v = values?[f];
      if (v is num && v.isFinite && v != 0) _nonZeroSinceReset.add(f);
    }
  }

  bool pmWarmingUp(DateTime now) =>
      _resetAt != null && now.difference(_resetAt!) <= livePmWarmup;

  bool scdWarmingUp(String field) =>
      _resetAt != null && !_nonZeroSinceReset.contains(field);

  bool warmupStuck(DateTime now) =>
      _resetAt != null && now.difference(_resetAt!) > liveWarmupStuck;

  /// True while the mist runs and for [liveMistSettle] after it stops.
  bool mistAffectsPm(DateTime now) =>
      _mistOn ||
      (_mistOffAt != null && now.difference(_mistOffAt!) <= liveMistSettle);

  LiveFreshness status(DateTime now) {
    if (!proven) {
      final first = _firstObservedAt;
      return first == null || now.difference(first) <= threshold
          ? LiveFreshness.checking
          : LiveFreshness.stale;
    }
    return now.difference(_lastChangeAt!) <= threshold
        ? LiveFreshness.fresh
        : LiveFreshness.stale;
  }
}

// ------------------------------------------------------------ prediction

class TpfParam {
  const TpfParam({required this.status, this.etaSeconds});
  final String status;
  final int? etaSeconds;

  /// Rounded minutes >= 1 when APPROACHING with an ETA; null otherwise.
  int? get etaMinutes {
    if (status != 'APPROACHING' || etaSeconds == null) return null;
    final m = (etaSeconds! / 60).round();
    return m < 1 ? 1 : m;
  }
}

/// The model forecast written as forecast.fc (Phase A compact payload).
class LiveModelForecast {
  const LiveModelForecast({
    this.p10at10,
    this.p50at10,
    this.p50at30,
    this.p90at30,
    this.p50at60,
    this.minutesToAlert,
  });
  final int? p10at10, p50at10, p50at30, p90at30, p50at60, minutesToAlert;

  bool get isEmpty => p50at10 == null && p50at30 == null && p50at60 == null;
}

class LivePrediction {
  const LivePrediction({
    required this.calculatedAt,
    this.fan,
    this.mist,
    this.aqi10,
    this.aqi30,
    this.tpf = const {},
    this.alerts = const [],
    this.reason,
    this.version,
    this.model,
    this.cause,
  });

  final DateTime calculatedAt;
  final bool? fan, mist;
  final int? aqi10, aqi30;
  final Map<String, TpfParam> tpf;
  final List<String> alerts;
  final String? reason, version;
  final LiveModelForecast? model;

  /// Cause label from the cause model ("cooking", ...), only when the model
  /// was sure; null otherwise.
  final String? cause;

  bool isFreshAt(DateTime now) =>
      now.difference(calculatedAt).abs() <= livePredictionMaxAge;

  int offlineMinutesAt(DateTime now) {
    final d = now.difference(calculatedAt);
    if (d.isNegative) return 0;
    return d.inMinutes < 1 ? 1 : d.inMinutes;
  }
}

final _epochFloor = DateTime.utc(2024).millisecondsSinceEpoch;

DateTime? _epochMs(Object? v) {
  if (v is! num || !v.isFinite || v % 1 != 0 || v < _epochFloor) return null;
  if (v > 8640000000000000) return null;
  return DateTime.fromMillisecondsSinceEpoch(v.toInt());
}

int? _aqi(Object? v) =>
    v is num && v.isFinite && v >= 0 && v <= 500 ? v.round() : null;

int? _nonNeg(Object? v) => v is num && v.isFinite && v >= 0 ? v.round() : null;

String? _text(Object? v) =>
    v is String && v.trim().isNotEmpty ? v.trim() : null;

const _tpfParams = ['pm25', 'pm10', 'co2'];
const _tpfStatuses = {'CLEAR', 'APPROACHING', 'EXCEEDED', 'NO_DATA'};
const _causeLabels = {'cooking', 'smoke', 'dust', 'outdoor'};

/// Defensive parse of `devices/{id}/forecast`. Missing or malformed fields are
/// hidden, never defaulted to zero. Null when calculated_at is invalid or no
/// prediction field is present.
LivePrediction? parsePrediction(Map<String, dynamic>? f) {
  if (f == null || f.isEmpty) return null;
  final at = _epochMs(f['calculated_at']);
  if (at == null) return null;

  final tpf = <String, TpfParam>{};
  final rawTpf = f['tpf'];
  if (rawTpf is Map) {
    for (final p in _tpfParams) {
      final e = rawTpf[p];
      if (e is Map) {
        final s = e['s'];
        if (s is String && _tpfStatuses.contains(s)) {
          tpf[p] = TpfParam(
            status: s,
            etaSeconds: s == 'APPROACHING' ? _nonNeg(e['eta']) : null,
          );
        }
      }
    }
  }

  final rawAlerts = f['alerts'];
  final alerts = [
    for (final a
        in rawAlerts is List
            ? rawAlerts
            : rawAlerts is Map
            ? rawAlerts.values
            : const [])
      ?_text(a),
  ];

  LiveModelForecast? model;
  final fc = f['fc'];
  if (fc is Map) {
    final m = LiveModelForecast(
      p10at10: _nonNeg(fc['p10_10']),
      p50at10: _nonNeg(fc['p50_10']),
      p50at30: _nonNeg(fc['p50_30']),
      p90at30: _nonNeg(fc['p90_30']),
      p50at60: _nonNeg(fc['p50_60']),
      minutesToAlert: _nonNeg(fc['tta_min']),
    );
    if (!m.isEmpty) model = m;
  }
  final cause = f['cause'];

  final p = LivePrediction(
    calculatedAt: at,
    fan: f['fan'] is bool ? f['fan'] as bool : null,
    mist: f['mist'] is bool ? f['mist'] as bool : null,
    aqi10: _aqi(f['aqi_10min']),
    aqi30: _aqi(f['aqi_30min']),
    tpf: Map.unmodifiable(tpf),
    alerts: List.unmodifiable(alerts),
    reason: _text(f['reason']),
    version: _text(f['v']),
    model: model,
    cause: cause is String && _causeLabels.contains(cause) ? cause : null,
  );
  if (p.tpf.isEmpty &&
      p.aqi10 == null &&
      p.aqi30 == null &&
      p.alerts.isEmpty &&
      p.reason == null &&
      p.version == null &&
      p.model == null) {
    return null;
  }
  return p;
}

// ------------------------------------------------------------- live info

enum FieldStatus { ok, warmingUp, checkSensor, missing }

/// Everything about one device's live data that the shared Snapshot model
/// cannot carry.
class LiveInfo {
  const LiveInfo({
    required this.deviceId,
    required this.freshness,
    required this.isOwner,
    this.lastChangeAt,
    this.fields = const {},
    this.mistAffectsPm = false,
    this.prediction,
    this.predictionFresh = false,
    this.deviceMode,
  });

  final String deviceId;
  final LiveFreshness freshness;
  final bool isOwner;

  /// Phone receipt time of the last observed change.
  final DateTime? lastChangeAt;

  /// pm1, pm25, pm10, co2, temperature, humidity.
  final Map<String, FieldStatus> fields;
  final bool mistAffectsPm;
  final LivePrediction? prediction;
  final bool predictionFresh;

  /// Raw state.mode when it is ECO, POWER or SMART; else null (unknown).
  final String? deviceMode;

  FieldStatus field(String key) => fields[key] ?? FieldStatus.missing;

  /// The label to show instead of a value, or null when a value exists.
  String? placeholder(String key) => switch (field(key)) {
    FieldStatus.warmingUp => warmingUpLabel,
    FieldStatus.checkSensor => checkSensorLabel,
    FieldStatus.missing => 'No reading',
    FieldStatus.ok => null,
  };

  bool get pmWarming =>
      field('pm25') == FieldStatus.warmingUp ||
      field('pm10') == FieldStatus.warmingUp;
  bool get pmCheckSensor =>
      field('pm25') == FieldStatus.checkSensor ||
      field('pm10') == FieldStatus.checkSensor;
}

double? _measure(Object? v, {double min = 0, double max = double.infinity}) =>
    v is num && v.isFinite && v >= min && v <= max ? v.toDouble() : null;

const _limits = {
  'pm1': (0.0, 5000.0),
  'pm25': (0.0, 5000.0),
  'pm10': (0.0, 5000.0),
  'co2': (0.0, 50000.0),
  'temperature': (-40.0, 85.0),
  'humidity': (0.0, 100.0),
};

/// The model's PM2.5 path as forecast points (10, 30, 60 min). A missing
/// band edge falls back to the median. Null when nothing usable exists.
Forecast? modelForecast(LivePrediction p, {required double? pm25Now}) {
  final m = p.model;
  if (m == null) return null;
  ForecastPoint? point(int h, int? lo, int? mid, int? hi) {
    if (mid == null) return null;
    final low = (lo ?? mid).toDouble(), high = (hi ?? mid).toDouble();
    return ForecastPoint(
      horizonMin: h,
      pm25: mid.toDouble(),
      pm25Low: low < mid ? low : mid.toDouble(),
      pm25High: high > mid ? high : mid.toDouble(),
      aqi: cpcbAqi(pm25: mid).aqi ?? 0,
    );
  }

  final points = [
    ?point(10, m.p10at10, m.p50at10, null),
    ?point(30, null, m.p50at30, m.p90at30),
    ?point(60, null, m.p50at60, null),
  ];
  if (points.isEmpty) return null;
  final ahead = (m.p50at30 ?? m.p50at10 ?? m.p50at60)!.toDouble();
  final trend = pm25Now == null
      ? Trend.unknown
      : ahead - pm25Now > _trendBand(pm25Now)
      ? Trend.rising
      : pm25Now - ahead > _trendBand(pm25Now)
      ? Trend.falling
      : Trend.steady;
  return Forecast(
    generatedAt: p.calculatedAt.toUtc(),
    modelVersion: p.version ?? 'unknown',
    trainedOn:
        'a model trained on the DALTON indoor dataset, not yet validated on '
        'this unit',
    trend: trend,
    points: List.unmodifiable(points),
    threshold: ForecastThreshold(aqi: liveAlertAqi, etaMin: m.minutesToAlert),
  );
}

/// "Steady" band: 3 µg/m³ or 10 %, whichever is larger.
double _trendBand(double now) => now * .1 > 3 ? now * .1 : 3;

CauseLabel _causeLabel(String c) => CauseLabel.parse(c);

/// Maps one device's raw RTDB nodes (plus the users/{uid}/devices mirror) to
/// a Snapshot for the shared screens and a LiveInfo for the rtdb panels.
(Snapshot, LiveInfo) mapLive({
  required String deviceId,
  required Map<String, dynamic> mirror,
  required Map<String, dynamic>? state,
  required Map<String, dynamic>? sensors,
  required Map<String, dynamic>? forecast,
  required LiveTracker tracker,
  required DateTime now,
}) {
  final freshness = tracker.status(now);
  final stuck = tracker.warmupStuck(now);
  final pmWarm = tracker.pmWarmingUp(now);
  final fields = <String, FieldStatus>{};
  final values = <String, double?>{};
  for (final e in _limits.entries) {
    final key = e.key;
    final raw = state?[key] ?? sensors?[key];
    final v = _measure(raw, min: e.value.$1, max: e.value.$2);
    final warm = key.startsWith('pm') ? pmWarm : tracker.scdWarmingUp(key);
    if (v == null) {
      fields[key] = FieldStatus.missing;
      values[key] = null;
    } else if (v == 0 && warm) {
      fields[key] = stuck ? FieldStatus.checkSensor : FieldStatus.warmingUp;
      values[key] = null;
    } else {
      fields[key] = FieldStatus.ok;
      values[key] = v;
    }
  }

  final pm25 = values['pm25'], pm10 = values['pm10'];
  final ts = (tracker.lastChangeAt ?? now).toUtc();
  final reading = pm25 == null || pm10 == null
      ? null
      : Reading(
          ts: ts,
          pm1: values['pm1'],
          pm25: pm25,
          pm10: pm10,
          temperatureC: values['temperature'],
          humidityPct: values['humidity'],
          co2Ppm: values['co2']?.round(),
        );
  final cpcb = cpcbAqi(pm25: pm25, pm10: pm10);
  final aqi = cpcb.aqi == null || reading == null
      ? null
      : Aqi(
          value: cpcb.aqi!,
          category: AqiCategory.fromValue(cpcb.aqi!),
          dominant: cpcb.dominant!,
        );

  final prediction = parsePrediction(forecast);
  final fresh = prediction?.isFreshAt(now) ?? false;
  final rawMode = state?['mode'];
  final deviceMode = rawMode is String && liveCommandModes.contains(rawMode)
      ? rawMode
      : null;
  final role = Role.parse(mirror['role']);
  final name = _text(mirror['name']) ?? deviceId;
  final room = _text(mirror['room']) ?? _text(mirror['location']) ?? '';

  final snapshot = Snapshot(
    deviceId: deviceId,
    name: name,
    room: room,
    online: freshness == LiveFreshness.fresh,
    lastSeen: tracker.lastChangeAt?.toUtc(),
    role: role,
    source: DataSource.device,
    reading: reading,
    aqi: aqi,
    forecast: fresh ? modelForecast(prediction!, pm25Now: pm25) : null,
    cause: !fresh
        ? null
        : prediction!.cause == null
        ? Cause(
            label: CauseLabel.unknown,
            confidence: 0,
            uncertain: true,
            modelVersion: prediction.version ?? 'unknown',
            probabilities: const {},
          )
        : Cause(
            label: _causeLabel(prediction.cause!),
            confidence: 0,
            uncertain: false,
            modelVersion: prediction.version ?? 'unknown',
            probabilities: const {},
            explanation:
                'Named by the cause model from how the readings '
                'moved together.',
          ),
    controls: Controls(
      mode: ControlMode.parse(deviceMode),
      fan: state?['fan'] == true,
      mist: state?['mist'] == true,
      reason: fresh ? prediction!.reason : null,
      updatedBy: 'device',
    ),
  );
  final info = LiveInfo(
    deviceId: deviceId,
    freshness: freshness,
    isOwner: role == Role.owner,
    lastChangeAt: tracker.lastChangeAt,
    fields: Map.unmodifiable(fields),
    mistAffectsPm: tracker.mistAffectsPm(now),
    prediction: prediction,
    predictionFresh: fresh,
    deviceMode: deviceMode,
  );
  return (snapshot, info);
}

/// "Xs" / "Xm Ys" / "Xh Ym" for receipt ages.
String formatAge(Duration age) {
  final s = age.isNegative ? 0 : age.inSeconds;
  if (s < 120) return '${s}s';
  if (s < 7200) return '${s ~/ 60}m ${s % 60}s';
  return '${s ~/ 3600}h ${(s % 3600) ~/ 60}m';
}
