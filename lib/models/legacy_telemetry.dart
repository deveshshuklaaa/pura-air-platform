// Legacy ESP1 firmware compatibility (Phase 3D-App).
//
// The only live data path today is the legacy ESP1 firmware writing RTDB
// devices/<id>/{sensors,state,forecast,status} directly. Those payloads carry
// no producer event_id, and their timestamp / last_updated / lastSeen fields are
// ESP32 millis() UPTIME, not UTC epoch time. Telemetry v2 payloads always carry
// a string event_id and an epoch-millisecond timestamp.
//
// Nothing in this file is used for telemetry v2 state: mapTelemetryDevice only
// takes the legacy branch when isLegacyTelemetry() is true.

/// Legacy uptime values are below this many milliseconds (about 31.7 years of
/// uptime, or 9 September 2001 as an epoch). Every real v2 epoch timestamp is
/// far above it.
const legacyUptimeCeilingMs = 1000000000000; // 1e12

/// Legacy freshness and the v2 stale threshold are the same two minutes.
const legacyFreshnessThreshold = Duration(minutes: 2);

/// A legacy forecast is shown only when calculated_at is a plausible epoch on
/// or after 2024-01-01T00:00:00Z ...
final legacyForecastEpochFloor = DateTime.utc(2024);

/// ... and within this distance of the client clock.
const legacyForecastMaxAge = Duration(minutes: 15);

bool _hasEventId(Map<String, dynamic> state) {
  final id = state['event_id'];
  return id is String && id.isNotEmpty;
}

/// Detection rule (documented in PHASE_3D_APP_LEGACY_COMPAT.md):
///
/// A live state is LEGACY when, and only when,
///  1. it has no non-empty string `event_id`, AND
///  2. its device time field (`timestamp`, else `last_updated`) is a finite
///     number in the range 0 <= t < 1e12.
///
/// Anything else (including an empty map, or a map with no numeric time) is
/// handled by the unchanged telemetry v2 mapping.
bool isLegacyTelemetry(Map<String, dynamic>? state) {
  if (state == null || state.isEmpty || _hasEventId(state)) return false;
  final time = state['timestamp'] ?? state['last_updated'];
  return time is num &&
      time.isFinite &&
      time >= 0 &&
      time < legacyUptimeCeilingMs;
}

enum LegacyFreshness {
  /// Not yet proven live: no field has changed twice since the app attached.
  checking,

  /// A change was received by the app within the last two minutes.
  fresh,

  /// No change received by the app for more than two minutes.
  stale,
}

/// Tracks client receipt time of observed CHANGES to legacy liveness fields.
///
/// Watched fields: `state.last_updated` and `sensors.counter`. Their values are
/// device uptime / upload counters and are only compared for equality; they are
/// never interpreted as dates.
///
/// * The first value seen for a field is a baseline, not a change. A field
///   going from absent to present is not a change.
/// * A field must change twice before the device is considered live. The first
///   observed change can be an RTDB local-cache value being replaced by the
///   server's latest (possibly long-dead) value; the second can only come from
///   a device that is still writing. Counting is per field, so the state and
///   sensors writes of one ESP1 upload cycle cannot satisfy this together.
/// * Until then the status is [LegacyFreshness.checking]; if the threshold
///   passes since the first observation without that proof, it is stale.
/// * Once proven, the status is fresh while the last change is no older than
///   the threshold, and stale afterwards.
class LegacyFreshnessTracker {
  final Duration threshold;
  LegacyFreshnessTracker({this.threshold = legacyFreshnessThreshold});

  DateTime? _firstObservedAt;
  DateTime? _lastChangeAt;
  DateTime? _resetAt;
  final Map<String, num> _lastValues = {};
  final Map<String, int> _changeCounts = {};
  final Set<String> _nonZeroSinceReset = {};

  DateTime? get firstObservedAt => _firstObservedAt;

  /// Client receipt time of the most recent observed change.
  DateTime? get lastChangeAt => _lastChangeAt;

  /// Client-clock estimate of the most recent device reset (reboot), or null
  /// when none has been observed. A reset is a drop of `sensors.counter` or
  /// `state.last_updated`; a first-seen counter <= 8 (<= 40 s of 5 s uploads)
  /// or uptime < 40 s counts as a reset that many seconds before receipt.
  DateTime? get lastResetAt => _resetAt;

  bool get proven => _changeCounts.values.any((count) => count >= 2);

  void observeState(Map<String, dynamic>? state, DateTime receivedAt) {
    _observe('state.last_updated', state?['last_updated'], receivedAt,
        (uptime) => uptime >= 0 && uptime < legacyPmWarmup.inMilliseconds
            ? Duration(milliseconds: uptime.round())
            : null);
    _observeScd(state);
  }

  void observeSensors(Map<String, dynamic>? sensors, DateTime receivedAt) {
    _observe('sensors.counter', sensors?['counter'], receivedAt,
        (counter) => counter >= 1 && counter <= 8 && counter % 1 == 0
            ? Duration(seconds: 5 * (counter.toInt() - 1))
            : null);
    _observeScd(sensors);
  }

  void _observe(String field, dynamic value, DateTime receivedAt,
      Duration? Function(num value) sinceResetOnFirstSight) {
    _firstObservedAt ??= receivedAt;
    if (value is! num || !value.isFinite) return;
    final previous = _lastValues[field];
    _lastValues[field] = value;
    if (previous == null) {
      final since = sinceResetOnFirstSight(value);
      if (since != null) _markReset(receivedAt.subtract(since));
      return;
    }
    if (previous == value) return;
    if (value < previous) _markReset(receivedAt);
    _changeCounts[field] = (_changeCounts[field] ?? 0) + 1;
    _lastChangeAt = receivedAt;
  }

  void _markReset(DateTime at) {
    if (_resetAt == null || at.isAfter(_resetAt!)) _resetAt = at;
    _nonZeroSinceReset.clear();
  }

  void _observeScd(Map<String, dynamic>? values) {
    for (final field in legacyScdFields) {
      final v = values?[field];
      if (v is num && v.isFinite && v != 0) _nonZeroSinceReset.add(field);
    }
  }

  /// PM == 0 is warm-up within [legacyPmWarmup] of the last observed reset.
  bool pmWarmingUp(DateTime now) {
    final reset = _resetAt;
    return reset != null && now.difference(reset) <= legacyPmWarmup;
  }

  /// SCD 0.0 is warm-up until the field's first non-zero value after a reset.
  bool scdWarmingUp(String field) =>
      _resetAt != null && !_nonZeroSinceReset.contains(field);

  /// True when a field still in warm-up has been stuck longer than 2 min
  /// after the last observed reset.
  bool warmupStuck(DateTime now) {
    final reset = _resetAt;
    return reset != null && now.difference(reset) > legacyWarmupStuckThreshold;
  }

  LegacyFreshness status(DateTime now) {
    if (!proven) {
      final first = _firstObservedAt;
      return first == null || now.difference(first) <= threshold
          ? LegacyFreshness.checking
          : LegacyFreshness.stale;
    }
    return now.difference(_lastChangeAt!) <= threshold
        ? LegacyFreshness.fresh
        : LegacyFreshness.stale;
  }
}

class LegacyForecast {
  final int? aqi10, aqi30;
  final DateTime calculatedAt;
  const LegacyForecast(
      {required this.aqi10, required this.aqi30, required this.calculatedAt});
}

int? _legacyForecastValue(dynamic value) => value is num &&
        value.isFinite &&
        value >= 0 &&
        value <= 500
    ? value.round()
    : null;

/// Legacy forecast gate: shown only when `calculated_at` is an integer epoch
/// millisecond value on/after 2024-01-01Z and within 15 minutes of [now].
/// Only `aqi_10min` / `aqi_30min` (0..500) are read. The legacy forecast
/// `fan` / `mist` booleans are actuator hints, never predictions, and are
/// deliberately ignored.
LegacyForecast? legacyForecast(Map<String, dynamic>? forecast, DateTime now) {
  final at = forecast?['calculated_at'];
  if (at is! num ||
      !at.isFinite ||
      at % 1 != 0 ||
      at < legacyForecastEpochFloor.millisecondsSinceEpoch ||
      at > 8640000000000000) {
    return null;
  }
  final calculatedAt = DateTime.fromMillisecondsSinceEpoch(at.toInt());
  if (now.difference(calculatedAt).abs() > legacyForecastMaxAge) return null;
  final aqi10 = _legacyForecastValue(forecast?['aqi_10min']);
  final aqi30 = _legacyForecastValue(forecast?['aqi_30min']);
  if (aqi10 == null && aqi30 == null) return null;
  return LegacyForecast(aqi10: aqi10, aqi30: aqi30, calculatedAt: calculatedAt);
}

/// "Xs" / "Xm Ys" / "Xh Ym" for the app-receipt age line.
String formatReceiptAge(Duration age) {
  final seconds = age.isNegative ? 0 : age.inSeconds;
  if (seconds < 120) return '${seconds}s';
  if (seconds < 7200) return '${seconds ~/ 60}m ${seconds % 60}s';
  return '${seconds ~/ 3600}h ${(seconds % 3600) ~/ 60}m';
}

// --- Legacy controls (docs/development/PURA_AIR_RTDB_CONTRACT.md §2-§3) ---

/// The only `controls/mode` values the flashed ESP1 accepts (case-sensitive),
/// in button order. ESP1 ignores anything else. There is no cloud command for
/// fan or mist on their own.
const legacyCommandModes = ['ECO', 'POWER', 'SMART'];

/// One-line mode explanations (contract §3).
const legacyModeExplanations = {
  'ECO': 'Fan ON, mist OFF.',
  'POWER': 'Fan ON, mist ON.',
  'SMART': 'Fan and mist follow the cloud forecast; '
      'without one they keep their last state.',
};

/// Shown with the legacy mode controls: fan and mist have no cloud command.
const legacyNoRelayCommandMessage =
    "Fan and mist can't be switched individually from the app: "
    "use the unit's buttons.";

/// Shown to shared (non-owner) members on the Control tab.
const legacySharedReadOnlyMessage =
    'Shared access is read-only. Only the owner can change the mode.';

/// The raw `state.mode` when it is exactly ECO, POWER or SMART; otherwise
/// 'Unknown'. Never mapped to AUTO/MANUAL.
String legacyModeLabel(dynamic value) =>
    value is String && legacyCommandModes.contains(value) ? value : 'Unknown';

/// Legacy `state.fan` / `state.mist` are JSON booleans: ESP1's belief about
/// the relays (last command sent), not an electrical confirmation. Anything
/// that is not a bool is unknown (null).
bool? legacySwitchState(dynamic value) => value is bool ? value : null;

String legacySwitchLabel(bool? value) =>
    value == null ? 'Unknown' : (value ? 'ON' : 'OFF');

/// Display-only rounding for legacy metrics:
/// CO2 0 dp, humidity 0 dp, temperature 1 dp, PM integers.
String formatLegacyMeasurement(String key, num? value, String unit) {
  if (value == null) return 'Unavailable';
  final String text = switch (key) {
    'co2' || 'humidity' => value.toStringAsFixed(0),
    'temperature' => value.toStringAsFixed(1),
    'pm1' || 'pm25' || 'pm10' => value.round().toString(),
    _ => value.toString().replaceFirst(RegExp(r'\.0$'), ''),
  };
  return unit.isEmpty ? text : '$text $unit';
}

// --- Warm-up zeros after a reboot (contract §4.3) ---

/// PM values of exactly 0 within this long of an observed reset are treated as
/// PMS warm-up, not as clean air.
const legacyPmWarmup = Duration(seconds: 40);

/// SCD4x fields whose 0.0 before the first non-zero value after a reset means
/// "no reading yet".
const legacyScdFields = ['co2', 'temperature', 'humidity'];

/// Label used instead of a value while a field is warming up.
const legacyWarmingUpLabel = 'Warming up';

/// Maximum time after a reset a field may remain "Warming up" before
/// reporting a sensor check message.
const legacyWarmupStuckThreshold = Duration(minutes: 2);

/// Label shown when a field remains stuck in warm-up > 2 min after reset.
const legacyCheckSensorLabel = 'No reading, check sensor';

// --- P3-app: compact prediction payload (prediction-service.js) ---

/// PM action levels of the prediction service (tpf-profiles.json, home). They
/// sit on the CPCB Satisfactory / Moderately polluted boundary, so alerts name
/// that CPCB category.
const legacyPmActionLevels = {'pm25': 60, 'pm10': 100};
const legacyPmAlertCategory = 'Moderately polluted';

/// Alert / detail text for an APPROACHING or EXCEEDED parameter. PM texts use
/// CPCB category names; CO2 has no CPCB category.
String legacyAlertText(String param, LegacyTpfParam entry) {
  final label = switch (param) {
    'pm25' => 'PM2.5',
    'pm10' => 'PM10',
    'co2' => 'CO₂',
    _ => param.toUpperCase(),
  };
  final mins = entry.etaMinutes;
  final level = legacyPmActionLevels[param];
  if (level != null) {
    return entry.status == 'EXCEEDED'
        ? '$label: $legacyPmAlertCategory (above $level µg/m³)'
        : (mins != null
            ? '$label reaches $legacyPmAlertCategory in ~$mins min'
            : '$label approaching $legacyPmAlertCategory');
  }
  return entry.status == 'EXCEEDED'
      ? '$label: above limit'
      : (mins != null
          ? '$label reaches limit in ~$mins min'
          : '$label approaching limit');
}

/// Forecast `calculated_at` must be within 90 s of phone time to be fresh.
const legacyPredictionMaxAge = Duration(seconds: 90);

/// Local notification de-duplication window per parameter/state.
const legacyAlertDedupWindow = Duration(minutes: 15);

const legacyTpfParameters = ['pm25', 'pm10', 'co2'];
const legacyTpfStatuses = {'CLEAR', 'APPROACHING', 'EXCEEDED', 'NO_DATA'};

class LegacyTpfParam {
  final String status;
  final int? etaSeconds;

  const LegacyTpfParam({required this.status, this.etaSeconds});

  /// Rounded minutes >= 1 when APPROACHING with a finite ETA; null otherwise.
  int? get etaMinutes {
    if (status != 'APPROACHING' || etaSeconds == null) return null;
    final mins = (etaSeconds! / 60).round();
    return mins < 1 ? 1 : mins;
  }
}

class LegacyPrediction {
  final bool? fan;
  final bool? mist;
  final int? aqi10;
  final int? aqi30;
  final DateTime calculatedAt;
  final Map<String, LegacyTpfParam> tpf;
  final List<String> alerts;
  final String? reason;
  final String? version;

  const LegacyPrediction({
    this.fan,
    this.mist,
    this.aqi10,
    this.aqi30,
    required this.calculatedAt,
    this.tpf = const {},
    this.alerts = const [],
    this.reason,
    this.version,
  });

  bool isFreshAt(DateTime now) =>
      now.difference(calculatedAt).abs() <= legacyPredictionMaxAge;

  int offlineMinutesAt(DateTime now) {
    final diff = now.difference(calculatedAt);
    if (diff.isNegative) return 0;
    return diff.inMinutes < 1 ? 1 : diff.inMinutes;
  }
}

DateTime? _parseEpochMs(dynamic at) {
  if (at is! num ||
      !at.isFinite ||
      at % 1 != 0 ||
      at < legacyForecastEpochFloor.millisecondsSinceEpoch ||
      at > 8640000000000000) {
    return null;
  }
  return DateTime.fromMillisecondsSinceEpoch(at.toInt());
}

int? _nonNegInt(dynamic value) =>
    value is num && value.isFinite && value >= 0 ? value.round() : null;

List<String> _parseStringList(dynamic raw) {
  Iterable<dynamic> items;
  if (raw is List) {
    items = raw;
  } else if (raw is Map) {
    items = raw.values;
  } else {
    return const [];
  }
  return items
      .whereType<String>()
      .map((s) => s.trim())
      .where((s) => s.isNotEmpty)
      .toList();
}

/// Defensively parses `devices/<id>/forecast` written by the prediction
/// service: missing or malformed fields are hidden (null / omitted), never
/// defaulted to zero. Returns null if `calculated_at` is missing/invalid or
/// if no prediction fields are present.
LegacyPrediction? parseLegacyPrediction(Map<String, dynamic>? forecast) {
  if (forecast == null || forecast.isEmpty) return null;
  final calculatedAt = _parseEpochMs(forecast['calculated_at']);
  if (calculatedAt == null) return null;

  final fan = forecast['fan'] is bool ? forecast['fan'] as bool : null;
  final mist = forecast['mist'] is bool ? forecast['mist'] as bool : null;
  final aqi10 = _legacyForecastValue(forecast['aqi_10min']);
  final aqi30 = _legacyForecastValue(forecast['aqi_30min']);

  final tpf = <String, LegacyTpfParam>{};
  final rawTpf = forecast['tpf'];
  if (rawTpf is Map) {
    for (final param in legacyTpfParameters) {
      final entry = rawTpf[param];
      if (entry is Map) {
        final s = entry['s'];
        if (s is String && legacyTpfStatuses.contains(s)) {
          final eta = s == 'APPROACHING' ? _nonNegInt(entry['eta']) : null;
          tpf[param] = LegacyTpfParam(status: s, etaSeconds: eta);
        }
      }
    }
  }

  final alerts = _parseStringList(forecast['alerts']);
  final rawReason = forecast['reason'];
  final reason = rawReason is String && rawReason.trim().isNotEmpty
      ? rawReason.trim()
      : null;
  final rawVersion = forecast['v'];
  final version = rawVersion is String && rawVersion.trim().isNotEmpty
      ? rawVersion.trim()
      : null;

  if (tpf.isEmpty &&
      aqi10 == null &&
      aqi30 == null &&
      alerts.isEmpty &&
      reason == null &&
      version == null) {
    return null;
  }

  return LegacyPrediction(
    fan: fan,
    mist: mist,
    aqi10: aqi10,
    aqi30: aqi30,
    calculatedAt: calculatedAt,
    tpf: Map.unmodifiable(tpf),
    alerts: List.unmodifiable(alerts),
    reason: reason,
    version: version,
  );
}

typedef LegacyAlertSender = Future<void> Function({
  required int id,
  required String title,
  required String body,
});

/// Emits local notifications when a parameter newly becomes APPROACHING or
/// EXCEEDED, and when a ventilate alert newly arrives, de-duplicated per
/// parameter/state for 15 minutes.
class LegacyPredictionAlertTracker {
  final LegacyAlertSender send;
  final Duration dedupWindow;

  final Map<String, String> _lastParamStatus = {};
  final Map<String, bool> _lastVentilate = {};
  final Map<String, DateTime> _lastSentAt = {};

  LegacyPredictionAlertTracker({
    required this.send,
    this.dedupWindow = legacyAlertDedupWindow,
  });

  static String _paramLabel(String param) => switch (param) {
        'pm25' => 'PM2.5',
        'pm10' => 'PM10',
        'co2' => 'CO₂',
        _ => param.toUpperCase(),
      };

  static int _notificationId(String key) => key.hashCode & 0x7fffffff;

  bool _canSend(String dedupKey, DateTime now) {
    final prev = _lastSentAt[dedupKey];
    return prev == null || now.difference(prev) >= dedupWindow;
  }

  Future<void> process({
    required String deviceId,
    required String deviceName,
    required LegacyPrediction? prediction,
    required DateTime now,
  }) async {
    if (prediction == null || !prediction.isFreshAt(now)) return;

    for (final param in legacyTpfParameters) {
      final entry = prediction.tpf[param];
      if (entry == null) continue;
      final stateKey = '$deviceId:$param';
      final prevStatus = _lastParamStatus[stateKey];
      _lastParamStatus[stateKey] = entry.status;

      if ((entry.status == 'APPROACHING' || entry.status == 'EXCEEDED') &&
          prevStatus != entry.status) {
        final dedupKey = '$deviceId:$param:${entry.status}';
        if (_canSend(dedupKey, now)) {
          _lastSentAt[dedupKey] = now;
          final label = _paramLabel(param);
          final body = legacyAlertText(param, entry);
          await send(
            id: _notificationId(dedupKey),
            title: '$deviceName — $label ${entry.status.toLowerCase()}',
            body: body,
          );
        }
      }
    }

    final hasVentilate = prediction.alerts
        .any((code) => code.toLowerCase().contains('ventilate'));
    final prevVentilate = _lastVentilate[deviceId] ?? false;
    _lastVentilate[deviceId] = hasVentilate;
    if (hasVentilate && !prevVentilate) {
      final dedupKey = '$deviceId:ventilate';
      if (_canSend(dedupKey, now)) {
        _lastSentAt[dedupKey] = now;
        await send(
          id: _notificationId(dedupKey),
          title: '$deviceName — Ventilate room',
          body: 'CO₂ alert: ventilate the room.',
        );
      }
    }
  }
}
