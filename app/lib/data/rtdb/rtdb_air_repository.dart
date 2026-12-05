/// BACKEND=rtdb: the live data path of the flashed unit.
///
/// Devices come from the signed-in user's users/{uid}/devices mirror (role
/// from the mirror); live data from RTDB devices/{id}/{state,sensors};
/// the prediction from devices/{id}/forecast; history from Firestore
/// devices/{id}/history (1-minute buckets). The only write is a mode
/// command: update() of devices/{id}/controls with exactly
/// {mode, source: "app", updated_at: server time}, owner only, ECO / POWER /
/// SMART only (docs/development/PURA_AIR_RTDB_CONTRACT.md §2, §6).
library;

import 'dart:async';
import 'dart:convert';

import 'package:shared_preferences/shared_preferences.dart';

import '../air_repository.dart';
import '../models.dart';
import 'alerts.dart';
import 'history.dart';
import 'live.dart';
import 'rtdb_source.dart';

final _deviceIdPattern = RegExp(r'^[A-Za-z0-9_-]{1,128}$');

/// Payload of a mode command. Throws [ApiException] INVALID_INPUT for any
/// mode the unit does not accept, so no write can be built for it.
Map<String, Object?> modeCommand(ControlMode mode, Object serverTimestamp) {
  if (mode == ControlMode.manual) {
    throw const ApiException('INVALID_INPUT', noManualNote);
  }
  return {'mode': mode.wire, 'source': 'app', 'updated_at': serverTimestamp};
}

class _Device {
  _Device(this.id);
  final String id;
  Map<String, dynamic> mirror = const {};
  Map<String, dynamic>? state, sensors, forecast;
  final tracker = LiveTracker();
  final subs = <StreamSubscription<Object?>>[];
  bool loaded = false;

  void cancel() {
    for (final s in subs) {
      s.cancel();
    }
    subs.clear();
  }
}

class _HistoryCache {
  int? fromMs;
  final Map<int, MinuteBucket> buckets = {};
  int? get lastMs =>
      buckets.isEmpty ? null : buckets.keys.reduce((a, b) => a > b ? a : b);
}

class RtdbAirRepository implements AirRepository {
  RtdbAirRepository(
    this._source, {
    DateTime Function()? now,
    this.tick = const Duration(seconds: 10),
    AlertSender? notify,
    Future<SharedPreferences> Function()? prefs,
  }) : _now = now ?? DateTime.now,
       _prefs = prefs ?? SharedPreferences.getInstance {
    _alerts = AlertTracker(send: _sendAlert);
    _notify = notify;
    _start();
  }

  final LiveSource _source;
  final DateTime Function() _now;
  /// Re-evaluation interval (freshness ages without new data).
  final Duration tick;
  final Future<SharedPreferences> Function() _prefs;
  late final AlertTracker _alerts;
  AlertSender? _notify;

  final _devicesOut = StreamController<List<Snapshot>>.broadcast();
  final _liveOut = StreamController<Map<String, LiveInfo>>.broadcast();
  final _connOut = StreamController<ConnectionStatus>.broadcast();
  final Map<String, _Device> _devices = {};
  final Map<String, _HistoryCache> _history = {};
  final List<AppEvent> _events = [];

  StreamSubscription<String?>? _uidSub;
  StreamSubscription<Map<String, Map<String, dynamic>>>? _memberSub;
  StreamSubscription<bool>? _connSub;
  Timer? _timer;
  String? _uid;
  bool _mirrorLoaded = false;
  List<Snapshot>? _last;
  Map<String, LiveInfo> _live = const {};
  Object? _error;
  ConnectionStatus _connection = ConnectionStatus.offline;
  AlertPrefs? _alertPrefs;
  bool _disposed = false;

  static const _alertsKey = 'rtdb_alert_prefs';

  // ------------------------------------------------------------ lifecycle

  void _start() {
    _uidSub = _source.uid.listen(_onUid, onError: _fail);
    _connSub = _source.connected.listen((up) {
      _setConnection(
        up
            ? ConnectionStatus.live
            : (_last == null
                  ? ConnectionStatus.offline
                  : ConnectionStatus.stale),
      );
    }, onError: (_) {});
    _startTimer();
  }

  void _startTimer() {
    _timer?.cancel();
    _timer = Timer.periodic(tick, (_) => _emit());
  }

  void _onUid(String? uid) {
    if (uid == _uid && _memberSub != null) return;
    _uid = uid;
    _memberSub?.cancel();
    _memberSub = null;
    _clearDevices();
    _mirrorLoaded = false;
    _error = null;
    if (uid == null) {
      _last = const [];
      _live = const {};
      _devicesOut.add(const []);
      _liveOut.add(const {});
      return;
    }
    _memberSub = _source.memberships(uid).listen(_onMirror, onError: _fail);
  }

  void _clearDevices() {
    for (final d in _devices.values) {
      d.cancel();
    }
    _devices.clear();
    _history.clear();
  }

  void _onMirror(Map<String, Map<String, dynamic>> mirror) {
    _mirrorLoaded = true;
    _error = null;
    for (final id in _devices.keys.toList()) {
      if (!mirror.containsKey(id)) _devices.remove(id)!.cancel();
    }
    for (final e in mirror.entries) {
      if (!_deviceIdPattern.hasMatch(e.key)) continue;
      final d = _devices.putIfAbsent(e.key, () => _attach(e.key));
      d.mirror = e.value;
    }
    _emit();
  }

  _Device _attach(String id) {
    final d = _Device(id);
    void watch(String child, void Function(Map<String, dynamic>?) onValue) {
      d.subs.add(
        _source
            .node('devices/$id/$child')
            .listen(
              (v) {
                onValue(v);
                _emit();
              },
              // A denied or failing read leaves the fields unavailable.
              onError: (_) {
                onValue(null);
                _emit();
              },
            ),
      );
    }

    watch('state', (v) {
      d.state = v;
      d.loaded = true;
      d.tracker.observeState(v, _now());
    });
    watch('sensors', (v) {
      d.sensors = v;
      d.tracker.observeSensors(v, _now());
    });
    watch('forecast', (v) => d.forecast = v);
    return d;
  }

  void _fail(Object e) {
    _error = e is ApiException
        ? e
        : ApiException('UPSTREAM_UNAVAILABLE', e.toString(), cause: e);
    if (_last == null) _devicesOut.addError(_error!);
    _setConnection(
      _last == null ? ConnectionStatus.offline : ConnectionStatus.stale,
    );
  }

  void _setConnection(ConnectionStatus c) {
    if (c == _connection) return;
    _connection = c;
    _connOut.add(c);
  }

  // ------------------------------------------------------------- mapping

  void _emit() {
    if (_disposed || !_mirrorLoaded) return;
    final now = _now();
    final list = <Snapshot>[];
    final live = <String, LiveInfo>{};
    for (final d in _devices.values) {
      final (s, info) = mapLive(
        deviceId: d.id,
        mirror: d.mirror,
        state: d.state,
        sensors: d.sensors,
        forecast: d.forecast,
        tracker: d.tracker,
        now: now,
      );
      list.add(s);
      live[d.id] = info;
      unawaited(_processAlerts(s, info, now));
    }
    list.sort((a, b) => a.name.toLowerCase().compareTo(b.name.toLowerCase()));
    _last = List.unmodifiable(list);
    _live = Map.unmodifiable(live);
    _devicesOut.add(_last!);
    _liveOut.add(_live);
  }

  /// Latest live info per device, then every update.
  Stream<Map<String, LiveInfo>> watchLive() async* {
    yield _live;
    yield* _liveOut.stream;
  }

  @override
  Stream<List<Snapshot>> watchDevices() async* {
    if (_last != null) {
      yield _last!;
    } else if (_error != null) {
      yield* Stream<List<Snapshot>>.error(_error!);
    }
    yield* _devicesOut.stream;
  }

  @override
  Stream<Snapshot> watchDevice(String id) => watchDevices().map(
    (list) => list.firstWhere(
      (s) => s.deviceId == id,
      orElse: () => throw const ApiException('NOT_FOUND', 'Device not found'),
    ),
  );

  @override
  ConnectionStatus get connection => _connection;
  @override
  Stream<ConnectionStatus> get connectionChanges => _connOut.stream;
  @override
  Object? get lastError => _error;

  // ------------------------------------------------------------- history

  @override
  Future<History> history(String id, HistoryRange range) async {
    if (!_devices.containsKey(id)) {
      throw const ApiException('NOT_FOUND', 'Device not found');
    }
    final now = _now();
    final from = now.millisecondsSinceEpoch - rangeSpan(range).inMilliseconds;
    final c = _history.putIfAbsent(id, _HistoryCache.new);
    try {
      if (c.fromMs == null || from < c.fromMs!) {
        _add(
          c,
          await _source.historyDocs(
            id,
            fromMs: from,
            beforeMs: c.fromMs,
            limit: 10080 + 60,
          ),
        );
        c.fromMs = from;
      }
      // The newest bucket may have been rewritten; fetch from it onwards.
      final since = c.lastMs ?? from;
      _add(c, await _source.historyDocs(id, fromMs: since, limit: 10080 + 60));
    } catch (e) {
      throw e is ApiException
          ? e
          : ApiException(
              'UPSTREAM_UNAVAILABLE',
              'History did not load.',
              cause: e,
            );
    }
    final keep =
        now.millisecondsSinceEpoch -
        rangeSpan(HistoryRange.week).inMilliseconds;
    c.buckets.removeWhere((k, _) => k < keep);
    return buildHistory(c.buckets.values, range, now: now);
  }

  void _add(_HistoryCache c, List<Map<String, dynamic>> docs) {
    for (final d in docs) {
      final b = MinuteBucket.parse(d);
      if (b != null) c.buckets[b.startMs] = b;
    }
  }

  // ------------------------------------------------------------ controls

  @override
  Future<Controls> setControls(
    String id, {
    required ControlMode mode,
    bool? fan,
    bool? mist,
  }) async {
    final payload = modeCommand(mode, _source.serverTimestamp);
    if (!_deviceIdPattern.hasMatch(id)) {
      throw const ApiException('INVALID_INPUT', 'Invalid device id');
    }
    final uid = _source.currentUid;
    if (uid == null) throw const ApiException('UNAUTHORIZED', 'Signed out');
    final String? role;
    try {
      role = await _source.role(uid, id);
    } catch (e) {
      throw ApiException('NETWORK', 'Could not check access', cause: e);
    }
    if (role != 'owner') {
      throw const ApiException('FORBIDDEN', sharedReadOnlyNote);
    }
    try {
      await _source.update('devices/$id/controls', payload);
    } catch (e) {
      throw ApiException('UPSTREAM_UNAVAILABLE', 'Mode not saved', cause: e);
    }
    final current = _last?.where((s) => s.deviceId == id).firstOrNull?.controls;
    return (current ??
            const Controls(mode: ControlMode.smart, fan: false, mist: false))
        .copyWith(mode: mode, updatedBy: 'user', updatedAt: _now().toUtc());
  }

  // ------------------------------------------------- not in this backend

  Never _unsupported() =>
      throw const ApiException('INVALID_INPUT', manageHiddenNote);

  @override
  Future<Snapshot> claim({
    required String deviceId,
    required String claimCode,
    required String name,
    required String room,
  }) async => _unsupported();
  @override
  Future<ShareCode> share(String id) async => _unsupported();
  @override
  Future<Snapshot> join(String code) async => _unsupported();
  @override
  Future<List<Member>> members(String id) async => _unsupported();
  @override
  Future<void> removeMember(String id, String uid) async => _unsupported();
  @override
  Future<Snapshot> rename(String id, {String? name, String? room}) async =>
      _unsupported();
  @override
  Future<void> remove(String id) async => _unsupported();

  // -------------------------------------------------------------- alerts

  @override
  Future<AlertPrefs> getAlerts() async {
    if (_alertPrefs != null) return _alertPrefs!;
    try {
      final raw = (await _prefs()).getString(_alertsKey);
      if (raw != null) {
        return _alertPrefs = AlertPrefs.fromJson(jsonDecode(raw));
      }
    } catch (_) {
      // Fall back to defaults.
    }
    return _alertPrefs = AlertPrefs.defaults;
  }

  @override
  Future<AlertPrefs> putAlerts(AlertPrefs prefs) async {
    _alertPrefs = prefs;
    try {
      await (await _prefs()).setString(_alertsKey, jsonEncode(prefs.toJson()));
    } catch (_) {
      // Kept in memory for this session.
    }
    return prefs;
  }

  /// Replaces the notification sender (null = record events only).
  set notify(AlertSender? sender) => _notify = sender;

  Future<void> _processAlerts(Snapshot s, LiveInfo info, DateTime now) async {
    final prefs = await getAlerts();
    if (!prefs.enabled) return;
    await _alerts.process(
      deviceId: s.deviceId,
      deviceName: s.name,
      prediction: info.prediction,
      now: now,
      approaching: prefs.forecastWarnings,
    );
  }

  Future<void> _sendAlert({
    required int id,
    required String deviceId,
    required String title,
    required String body,
  }) async {
    final now = _now().toUtc();
    _events.insert(
      0,
      AppEvent(
        id: '${now.millisecondsSinceEpoch}-$id',
        ts: now,
        deviceId: deviceId,
        type: title.endsWith('approaching')
            ? EventType.forecastHigh
            : EventType.aqiHigh,
        title: title,
        body: body,
      ),
    );
    if (_events.length > 100) _events.removeLast();
    await _notify?.call(id: id, deviceId: deviceId, title: title, body: body);
  }

  @override
  Future<List<AppEvent>> events({int limit = 50}) async =>
      List.unmodifiable(_events.take(limit));

  // ----------------------------------------------------------- lifecycle

  @override
  Future<void> refresh() async => _emit();

  @override
  void pause() => _timer?.cancel();

  @override
  void resume() {
    _startTimer();
    _emit();
  }

  @override
  void dispose() {
    if (_disposed) return;
    _disposed = true;
    _timer?.cancel();
    _uidSub?.cancel();
    _memberSub?.cancel();
    _connSub?.cancel();
    _clearDevices();
    _devicesOut.close();
    _liveOut.close();
    _connOut.close();
  }
}
