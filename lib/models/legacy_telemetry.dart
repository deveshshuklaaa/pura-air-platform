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
  final Map<String, num> _lastValues = {};
  final Map<String, int> _changeCounts = {};

  DateTime? get firstObservedAt => _firstObservedAt;

  /// Client receipt time of the most recent observed change.
  DateTime? get lastChangeAt => _lastChangeAt;

  bool get proven => _changeCounts.values.any((count) => count >= 2);

  void observeState(Map<String, dynamic>? state, DateTime receivedAt) =>
      _observe('state.last_updated', state?['last_updated'], receivedAt);

  void observeSensors(Map<String, dynamic>? sensors, DateTime receivedAt) =>
      _observe('sensors.counter', sensors?['counter'], receivedAt);

  void _observe(String field, dynamic value, DateTime receivedAt) {
    _firstObservedAt ??= receivedAt;
    if (value is! num || !value.isFinite) return;
    final previous = _lastValues[field];
    _lastValues[field] = value;
    if (previous == null || previous == value) return;
    _changeCounts[field] = (_changeCounts[field] ?? 0) + 1;
    _lastChangeAt = receivedAt;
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

/// Shown wherever a v2 device would offer controls. The legacy ESP1 firmware
/// does not read devices/<id>/controls, so the app offers no write path at all.
const legacyControlsUnavailableMessage =
    "Controls unavailable for this firmware: use the unit's buttons";

/// Modes the legacy firmware is known to write to `/state.mode` (IDEAL only in
/// the older 4 Aug build). Shown verbatim, never mapped to AUTO/MANUAL.
const legacyKnownModes = {'SMART', 'ECO', 'POWER', 'IDEAL'};

/// The raw legacy mode when it is one of [legacyKnownModes] (exact match),
/// otherwise 'Unknown'.
String legacyModeLabel(dynamic value) =>
    value is String && legacyKnownModes.contains(value) ? value : 'Unknown';

/// Legacy `/state.fan` / `/state.mist`: accepts only true/false or the
/// integers 1/0. Anything else (absent, strings, 2, 1.5, ...) is unknown (null).
bool? legacySwitchState(dynamic value) {
  if (value == true || (value is int && value == 1)) return true;
  if (value == false || (value is int && value == 0)) return false;
  return null;
}

String legacySwitchLabel(bool? value) =>
    value == null ? 'Unknown' : (value ? 'ON' : 'OFF');
