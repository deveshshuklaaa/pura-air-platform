import 'dart:async';

import 'package:pura_air/data/rtdb/alerts.dart';
import 'package:pura_air/data/rtdb/rtdb_source.dart';

const serverTs = 'SERVER_TIMESTAMP';

/// In-memory LiveSource: every stream emits its current value on listen.
class FakeLiveSource implements LiveSource {
  String? _uid = 'owner-1';
  final _uidCtl = StreamController<String?>.broadcast();
  final Map<String, Map<String, Map<String, dynamic>>> mirrors = {};
  final _mirrorCtl = StreamController<String>.broadcast();
  final Map<String, Map<String, dynamic>?> nodes = {};
  final _nodeCtl = StreamController<String>.broadcast();
  final List<Map<String, dynamic>> history = [];
  final List<(String, Map<String, Object?>)> updates = [];
  final List<(int, int?)> historyCalls = [];
  bool failUpdates = false;

  void signIn(String? uid) {
    _uid = uid;
    _uidCtl.add(uid);
  }

  void setMirror(String uid, Map<String, Map<String, dynamic>> devices) {
    mirrors[uid] = devices;
    _mirrorCtl.add(uid);
  }

  void setNode(String path, Map<String, dynamic>? value) {
    nodes[path] = value;
    _nodeCtl.add(path);
  }

  @override
  Stream<String?> get uid async* {
    yield _uid;
    yield* _uidCtl.stream;
  }

  @override
  String? get currentUid => _uid;

  @override
  Stream<Map<String, Map<String, dynamic>>> memberships(String uid) async* {
    yield mirrors[uid] ?? const {};
    yield* _mirrorCtl.stream
        .where((u) => u == uid)
        .map((u) => mirrors[u] ?? const {});
  }

  @override
  Future<String?> role(String uid, String deviceId) async {
    final r = mirrors[uid]?[deviceId]?['role'];
    return r is String ? r : null;
  }

  @override
  Stream<Map<String, dynamic>?> node(String path) async* {
    if (nodes.containsKey(path)) yield nodes[path];
    yield* _nodeCtl.stream.where((p) => p == path).map((p) => nodes[p]);
  }

  @override
  Stream<bool> get connected => Stream.value(true);

  @override
  Future<List<Map<String, dynamic>>> historyDocs(
    String deviceId, {
    required int fromMs,
    int? beforeMs,
    required int limit,
  }) async {
    historyCalls.add((fromMs, beforeMs));
    final docs =
        history.where((d) {
          final t = d['timestamp'] as int;
          return t >= fromMs && (beforeMs == null || t < beforeMs);
        }).toList()..sort(
          (a, b) => (a['timestamp'] as int).compareTo(b['timestamp'] as int),
        );
    return docs.take(limit).toList();
  }

  @override
  Future<void> update(String path, Map<String, Object?> value) async {
    if (failUpdates) throw Exception('denied');
    updates.add((path, value));
  }

  @override
  Object get serverTimestamp => serverTs;
}

/// Records notifications instead of showing them.
class FakeNotifier extends LocalNotifier {
  final List<String> shown = [];
  @override
  Future<void> requestPermission() async {}
  @override
  Future<void> show({
    required int id,
    required String title,
    required String body,
  }) async => shown.add(title);
}

/// A live device as the flashed ESP1 writes it.
Map<String, dynamic> stateNode({
  num pm25 = 35,
  num pm10 = 60,
  num co2 = 620,
  num temperature = 27.4,
  num humidity = 48,
  bool fan = false,
  bool mist = false,
  String mode = 'SMART',
  int lastUpdated = 600000,
}) => {
  'pm1': 20,
  'pm25': pm25,
  'pm10': pm10,
  'co2': co2,
  'temperature': temperature,
  'humidity': humidity,
  'fan': fan,
  'mist': mist,
  'mode': mode,
  'aqi': 999, // ignored: the app computes the Indian AQI itself
  'last_updated': lastUpdated,
};

Map<String, dynamic> sensorsNode(
  int counter, {
  num pm25 = 35,
  num pm10 = 60,
  num co2 = 620,
  num temperature = 27.4,
  num humidity = 48,
}) => {
  'pm1': 20,
  'pm25': pm25,
  'pm10': pm10,
  'co2': co2,
  'temperature': temperature,
  'humidity': humidity,
  'mq135_raw': 1200,
  'counter': counter,
  'timestamp': counter * 5000,
};

Map<String, dynamic> forecastNode(
  DateTime at, {
  Map<String, dynamic>? fc,
  String? cause,
  String pm25 = 'CLEAR',
  int? eta,
  String reason = 'PM clear',
}) => {
  'fan': false,
  'mist': false,
  'aqi_10min': 60,
  'aqi_30min': 70,
  'calculated_at': at.millisecondsSinceEpoch,
  'tpf': {
    'pm25': {'s': pm25, 'eta': eta},
    'pm10': {'s': 'CLEAR', 'eta': null},
    'co2': {'s': 'CLEAR', 'eta': null},
  },
  'alerts': <String>[],
  'fc': ?fc,
  'cause': cause,
  'reason': reason,
  'v': 'p3a-1',
};
