import 'package:flutter_test/flutter_test.dart';
import 'package:pura_air/data/air_repository.dart';
import 'package:pura_air/data/models.dart';
import 'package:pura_air/data/rtdb/rtdb_air_repository.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'fake_source.dart';

void main() {
  late FakeLiveSource src;
  late DateTime now;
  late List<String> notified;
  late RtdbAirRepository repo;

  RtdbAirRepository make() => RtdbAirRepository(
    src,
    now: () => now,
    tick: const Duration(hours: 1),
    notify: ({
      required int id,
      required String deviceId,
      required String title,
      required String body,
    }) async => notified.add('$deviceId|$title|$body'),
  );

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    src = FakeLiveSource();
    now = DateTime(2026, 12, 4, 10);
    notified = [];
    src.setMirror('owner-1', {
      'TEST-001': {'name': 'Living room', 'role': 'owner'},
    });
    src.setNode('devices/TEST-001/state', stateNode());
    src.setNode('devices/TEST-001/sensors', sensorsNode(100));
    repo = make();
    await pumpEventQueue(); // listeners attached, first values delivered
  });

  tearDown(() => repo.dispose());

  test('devices come from the users/{uid}/devices mirror', () async {
    final list = await repo.watchDevices().first;
    expect(list.single.deviceId, 'TEST-001');
    expect(list.single.name, 'Living room');
    expect(list.single.role, Role.owner);
    expect(list.single.reading!.pm25, 35);
    expect(list.single.aqi!.value, 60);
  });

  test('signed out shows no devices', () async {
    src.signIn(null);
    await pumpEventQueue();
    expect(await repo.watchDevices().first, isEmpty);
  });

  test('live updates arrive and prove liveness', () async {
    for (var c = 101; c <= 102; c++) {
      now = now.add(const Duration(seconds: 5));
      src.setNode('devices/TEST-001/sensors', sensorsNode(c));
      await pumpEventQueue();
    }
    src.setNode('devices/TEST-001/state', stateNode(pm25: 70, pm10: 90));
    await pumpEventQueue();
    final s = (await repo.watchDevices().first).single;
    expect(s.online, isTrue);
    expect(s.reading!.pm25, 70);
    final live = await repo.watchLive().first;
    expect(live['TEST-001']!.isOwner, isTrue);
  });

  group('controls', () {
    test('owner: one update() of exactly mode, source, updated_at', () async {
      await repo.watchDevices().first;
      final c = await repo.setControls('TEST-001', mode: ControlMode.eco);
      expect(c.mode, ControlMode.eco);
      expect(src.updates, hasLength(1));
      final (path, payload) = src.updates.single;
      expect(path, 'devices/TEST-001/controls');
      expect(payload, {'mode': 'ECO', 'source': 'app', 'updated_at': serverTs});
    });

    test('every accepted mode is sent as the firmware spells it', () async {
      for (final m in [ControlMode.smart, ControlMode.eco, ControlMode.power]) {
        await repo.setControls('TEST-001', mode: m);
      }
      expect(
        [for (final u in src.updates) u.$2['mode']],
        ['SMART', 'ECO', 'POWER'],
      );
    });

    test('MANUAL (or fan / mist) is rejected before any write', () async {
      await expectLater(
        repo.setControls('TEST-001', mode: ControlMode.manual, fan: true),
        throwsA(
          isA<ApiException>().having((e) => e.code, 'code', 'INVALID_INPUT'),
        ),
      );
      expect(
        () => modeCommand(ControlMode.manual, serverTs),
        throwsA(isA<ApiException>()),
      );
      expect(src.updates, isEmpty);
    });

    test('a shared member cannot change the mode', () async {
      src.setMirror('owner-1', {
        'TEST-001': {'name': 'Living room', 'role': 'member'},
      });
      await expectLater(
        repo.setControls('TEST-001', mode: ControlMode.eco),
        throwsA(isA<ApiException>().having((e) => e.code, 'code', 'FORBIDDEN')),
      );
      expect(src.updates, isEmpty);
    });

    test('signed out cannot write', () async {
      src.signIn(null);
      await expectLater(
        repo.setControls('TEST-001', mode: ControlMode.eco),
        throwsA(
          isA<ApiException>().having((e) => e.code, 'code', 'UNAUTHORIZED'),
        ),
      );
      expect(src.updates, isEmpty);
    });

    test('an invalid device id is rejected', () async {
      await expectLater(
        repo.setControls('../rules', mode: ControlMode.eco),
        throwsA(isA<ApiException>()),
      );
      expect(src.updates, isEmpty);
    });

    test('a failed write surfaces as an error', () async {
      src.failUpdates = true;
      await expectLater(
        repo.setControls('TEST-001', mode: ControlMode.eco),
        throwsA(isA<ApiException>()),
      );
    });
  });

  group('history', () {
    Map<String, dynamic> bucket(DateTime t, double pm25) => {
      'timestamp': t.millisecondsSinceEpoch,
      'pm25': pm25,
      'pm10': pm25 * 1.5,
      'co2': 600,
      'temperature': 27,
      'humidity': 50,
      'samples': 12,
    };

    test('empty history is empty, not zeros', () async {
      await repo.watchDevices().first;
      final h = await repo.history('TEST-001', HistoryRange.hour);
      expect(h.points, isEmpty);
      expect(h.bucketSeconds, 60);
    });

    test(
      '1 h shows minute buckets; 24 h averages 5 min; old data left out',
      () async {
        await repo.watchDevices().first;
        final start = now.subtract(const Duration(minutes: 10));
        for (var i = 0; i < 10; i++) {
          src.history.add(bucket(start.add(Duration(minutes: i)), 30.0 + i));
        }
        src.history.add(bucket(now.subtract(const Duration(days: 8)), 500));
        final hour = await repo.history('TEST-001', HistoryRange.hour);
        expect(hour.points, hasLength(10));
        expect(hour.points.first.pm25, 30);
        expect(hour.points.first.aqi, 50);
        final day = await repo.history('TEST-001', HistoryRange.day);
        expect(day.bucketSeconds, 300);
        expect(day.points.length, lessThanOrEqualTo(3));
        final week = await repo.history('TEST-001', HistoryRange.week);
        expect(week.points.every((p) => p.pm25 < 100), isTrue);
      },
    );

    test('later refreshes fetch only from the newest bucket', () async {
      await repo.watchDevices().first;
      src.history.add(bucket(now.subtract(const Duration(minutes: 2)), 40));
      await repo.history('TEST-001', HistoryRange.hour);
      src.history.add(bucket(now.subtract(const Duration(minutes: 1)), 42));
      src.historyCalls.clear();
      final h = await repo.history('TEST-001', HistoryRange.hour);
      expect(h.points, hasLength(2));
      expect(
        src.historyCalls.single.$1,
        now.subtract(const Duration(minutes: 2)).millisecondsSinceEpoch,
      );
    });

    test('unknown device is NOT_FOUND', () async {
      await repo.watchDevices().first;
      await expectLater(
        repo.history('OTHER', HistoryRange.hour),
        throwsA(isA<ApiException>().having((e) => e.code, 'code', 'NOT_FOUND')),
      );
    });
  });

  test('add, share, rename and remove are not offered', () async {
    for (final call in <Future<Object?> Function()>[
      () => repo.claim(deviceId: 'X', claimCode: 'Y', name: 'n', room: 'r'),
      () => repo.share('TEST-001'),
      () => repo.join('CODE'),
      () => repo.members('TEST-001'),
      () => repo.removeMember('TEST-001', 'u'),
      () => repo.rename('TEST-001', name: 'n'),
      () => repo.remove('TEST-001'),
    ]) {
      await expectLater(call(), throwsA(isA<ApiException>()));
    }
    expect(src.updates, isEmpty);
  });

  group('alerts', () {
    Future<void> predict(String status, {int? eta}) async {
      src.setNode(
        'devices/TEST-001/forecast',
        forecastNode(now, pm25: status, eta: eta),
      );
      await pumpEventQueue();
    }

    test('a new APPROACHING notifies once, de-duplicated for 15 min', () async {
      await repo.watchDevices().first;
      await predict('APPROACHING', eta: 600);
      expect(notified, hasLength(1));
      expect(
        notified.single,
        contains('PM2.5 reaches Moderately polluted in ~10 min'),
      );
      await predict('CLEAR');
      await predict('APPROACHING', eta: 300);
      expect(notified, hasLength(1)); // within 15 min
      now = now.add(const Duration(minutes: 16));
      await predict('CLEAR');
      await predict('APPROACHING', eta: 300);
      expect(notified, hasLength(2));
      final events = await repo.events();
      expect(events.first.type, EventType.forecastHigh);
      expect(events.first.deviceId, 'TEST-001');
    });

    test('alerts off: nothing is sent', () async {
      await repo.putAlerts(AlertPrefs.defaults.copyWith(enabled: false));
      await repo.watchDevices().first;
      await predict('EXCEEDED');
      expect(notified, isEmpty);
    });

    test('a stale prediction never alerts', () async {
      await repo.watchDevices().first;
      src.setNode(
        'devices/TEST-001/forecast',
        forecastNode(
          now.subtract(const Duration(minutes: 5)),
          pm25: 'EXCEEDED',
        ),
      );
      await pumpEventQueue();
      expect(notified, isEmpty);
    });
  });
}
