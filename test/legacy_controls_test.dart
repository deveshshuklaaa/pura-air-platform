import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:firebase_database/firebase_database.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pura_air/models/device.dart';
import 'package:pura_air/models/device_snapshot.dart';
import 'package:pura_air/models/legacy_telemetry.dart';
import 'package:pura_air/models/telemetry_reading.dart';
import 'package:pura_air/repositories/device_repository.dart';
import 'package:pura_air/repositories/legacy_mode_writer.dart';
import 'package:pura_air/screens/control_panel_screen.dart';
import 'package:pura_air/screens/device_dashboard_screen.dart';
import 'package:pura_air/screens/home_shell.dart';
import 'package:pura_air/state/auth_state.dart';
import 'package:pura_air/state/device_state.dart';
import 'package:pura_air/widgets/control_panel.dart';

// Legacy controls per the flashed-firmware contract
// (docs/development/PURA_AIR_RTDB_CONTRACT.md). Synthetic, source-derived
// legacy /state shape; no production payload is read.
Map<String, dynamic> legacyState(
        {Object? mode = 'SMART',
        Object? fan = true,
        Object? mist = false,
        Map<String, Object?> extra = const {}}) =>
    {
      'co2': 640,
      'pm25': 12,
      'pm10': 20,
      'temperature': 27.5,
      'humidity': 55,
      if (mode != null) 'mode': mode,
      if (fan != null) 'fan': fan,
      if (mist != null) 'mist': mist,
      'last_updated': 3605000, // millis() uptime
      ...extra,
    };

final t0 = DateTime(2026, 12, 2, 12);

Device legacyDevice(
        {String role = 'owner',
        Map<String, dynamic>? state,
        Map<String, dynamic>? sensors,
        LegacyFreshnessTracker? tracker,
        DateTime? now}) =>
    mapTelemetryDevice(
        deviceId: 'TEST-001',
        metadata: {'name': 'Legacy unit', 'role': role},
        state: state ?? legacyState(),
        sensors: sensors,
        legacyTracker: tracker,
        now: now ?? t0);

Device v2Device({int fanLevel = 3}) => Device(
    deviceId: 'TEST-001',
    name: 'Legacy unit',
    online: true,
    role: 'owner',
    lastSeen: DateTime(2026),
    snapshot: DeviceSnapshot(
        co2: 0,
        pm25Avg: 0,
        aqi: 0,
        aqiCategory: 'Unavailable',
        aqiTrend: 0,
        gasIndex: 0,
        fanLevel: fanLevel,
        mist: false,
        mode: 'AUTO',
        humidity: 0,
        temperature: 0));

/// Records control calls; any other repository call fails the test.
class RecordingRepository implements DeviceRepository {
  final v2Calls = <String>[];
  final legacyModes = <String>[];
  Object? legacyError;
  @override
  Future<void> updateControls(
      {required String deviceId,
      required bool manual,
      required int fanLevel,
      required bool mist}) async {
    v2Calls.add(deviceId);
  }

  @override
  Future<void> setLegacyMode(
      {required String deviceId, required String mode}) async {
    legacyModes.add('$deviceId:$mode');
    if (legacyError != null) throw legacyError!;
  }

  @override
  dynamic noSuchMethod(Invocation invocation) =>
      throw UnsupportedError('Unexpected repository call');
}

/// Fake RTDB writer: the seam has `update` only, so a `set()` cannot happen.
class FakeUpdater implements RtdbUpdater {
  final writes = <(String, Map<String, Object?>)>[];
  @override
  Future<void> update(String path, Map<String, Object?> value) async =>
      writes.add((path, value));
}

String textOf(String key) =>
    (find.byKey(Key(key)).evaluate().single.widget as Text).data!;

void expectNoV2ControlWidgets() {
  expect(find.byType(ControlPanel), findsNothing);
  expect(find.byType(Slider), findsNothing);
  expect(find.byType(Switch), findsNothing);
  expect(find.byType(SwitchListTile), findsNothing);
  expect(find.text('Manual Mode'), findsNothing);
  expect(find.textContaining('Fan Speed'), findsNothing);
}

void expectUnitState(
    {String mode = 'SMART', String fan = 'ON', String mist = 'OFF'}) {
  expect(textOf('legacy-mode'), mode);
  expect(textOf('legacy-fan'), fan);
  expect(textOf('legacy-mist'), mist);
  expect(find.text('Fan (as last commanded)'), findsOneWidget);
  expect(find.text('Mist (as last commanded)'), findsOneWidget);
}

bool buttonEnabled(WidgetTester tester, String mode) {
  final widget = tester.widget(find.byKey(Key('legacy-mode-$mode')));
  return widget is ButtonStyleButton && widget.onPressed != null;
}

void main() {
  group('legacy display mapping', () {
    test('mode is the raw ECO/POWER/SMART string; anything else is Unknown',
        () {
      for (final mode in ['ECO', 'POWER', 'SMART']) {
        final s = legacyDevice(state: legacyState(mode: mode)).snapshot;
        expect(s.legacyMode, mode);
        expect(s.mode, mode);
      }
      for (final mode in [
        'IDEAL', // older build only; not in the flashed contract
        'AUTO',
        'MANUAL',
        'smart',
        'Eco',
        '',
        ' SMART',
        1,
        true,
        null
      ]) {
        final s = legacyDevice(state: legacyState(mode: mode)).snapshot;
        expect(s.legacyMode, 'Unknown', reason: '$mode');
        expect(s.mode, 'Unknown', reason: '$mode');
      }
    });

    test('fan/mist are ON/OFF from booleans only; anything else is Unknown',
        () {
      for (final v in [true, false]) {
        final s = legacyDevice(state: legacyState(fan: v, mist: v)).snapshot;
        expect(s.legacyFan, v);
        expect(s.legacyMist, v);
      }
      for (final v in [null, 1, 0, 'true', 'ON', 2, 1.0, <int>[]]) {
        final s = legacyDevice(state: legacyState(fan: v, mist: v)).snapshot;
        expect(s.legacyFan, isNull, reason: '$v');
        expect(s.legacyMist, isNull, reason: '$v');
      }
      expect(legacySwitchLabel(true), 'ON');
      expect(legacySwitchLabel(false), 'OFF');
      expect(legacySwitchLabel(null), 'Unknown');
    });

    test('no fabricated v2 control values: fan_level is ignored', () {
      final s = legacyDevice(
              state: legacyState(mist: true, extra: {'fan_level': 4}))
          .snapshot;
      expect(s.fanLevel, 0); // inert, outside v2's 1..5
      expect(s.mist, isFalse); // inert placeholder, never shown or written
      expect(s.legacyMist, isTrue);
    });

    test('telemetry v2 control mapping is unchanged', () {
      final fixture = jsonDecode(File(
                  'docs/development/artifacts/physical-telemetry-fixture.json')
              .readAsStringSync()) as Map<String, dynamic>;
      for (final extra in <Map<String, dynamic>>[
        {},
        {'mode': 'MANUAL', 'fan_level': 4.4, 'mist': true},
        {'mode': 'SMART', 'fan_level': 9, 'mist': 1},
      ]) {
        final state = {
          ...Map<String, dynamic>.from(fixture['state'] as Map),
          ...extra
        };
        final s = mapTelemetryDevice(
                deviceId: 'PA-SIM',
                metadata: const {},
                state: state,
                now: DateTime(2026))
            .snapshot;
        expect(s.isLegacy, isFalse);
        expect(s.mode, state['mode'] == 'MANUAL' ? 'MANUAL' : 'AUTO');
        expect(s.fanLevel,
            (measurement(state['fan_level']) ?? 1).round().clamp(1, 5));
        expect(s.mist, state['mist'] == true);
        expect(s.legacyMode, isNull);
        expect(s.legacyWarmingUp, isEmpty);
      }
    });
  });

  group('legacy mode command (write path)', () {
    test('payload is exactly {mode, source: app, updated_at: server time}',
        () {
      for (final mode in ['ECO', 'POWER', 'SMART']) {
        expect(legacyModeCommand(mode), {
          'mode': mode,
          'source': 'app',
          'updated_at': ServerValue.timestamp,
        });
      }
      expect(ServerValue.timestamp, {'.sv': 'timestamp'});
    });

    test('writes with update() at devices/<id>/controls', () async {
      final rtdb = FakeUpdater();
      await writeLegacyMode(rtdb, 'TEST-001', 'ECO');
      expect(rtdb.writes, hasLength(1));
      expect(rtdb.writes.single.$1, 'devices/TEST-001/controls');
      expect(rtdb.writes.single.$2.keys.toSet(), {'mode', 'source', 'updated_at'});
      expect(rtdb.writes.single.$2['mode'], 'ECO');
    });

    test('no write for invalid modes or device ids', () async {
      final rtdb = FakeUpdater();
      for (final mode in ['AUTO', 'MANUAL', 'IDEAL', 'eco', 'ECO ', '', 'OFF']) {
        expect(() => legacyModeCommand(mode), throwsArgumentError);
        await expectLater(
            writeLegacyMode(rtdb, 'TEST-001', mode), throwsArgumentError);
      }
      for (final id in ['', 'a/b', 'TEST-001/state', '../x']) {
        await expectLater(writeLegacyMode(rtdb, id, 'ECO'), throwsArgumentError);
      }
      expect(rtdb.writes, isEmpty);
    });

    test('source guard: the legacy write path contains no set()', () {
      final writer =
          File('lib/repositories/legacy_mode_writer.dart').readAsStringSync();
      expect(writer.contains('.set('), isFalse);
      final repo = File('lib/repositories/firestore_device_repository.dart')
          .readAsStringSync();
      final start = repo.indexOf('Future<void> setLegacyMode(');
      final end = repo.indexOf('@override', start);
      expect(start, greaterThan(0));
      final body = repo.substring(start, end);
      expect(body.contains('.set('), isFalse);
      expect(body.contains('writeLegacyMode(_legacyControls'), isTrue);
    });
  });

  group('warm-up zeros after a reboot (contract §4.3)', () {
    test('tracker: counter drop marks a reset; PM 40 s window; SCD until first '
        'non-zero', () {
      final tracker = LegacyFreshnessTracker();
      tracker.observeSensors({'counter': 700, 'co2': 650.0}, t0);
      expect(tracker.lastResetAt, isNull);
      expect(tracker.pmWarmingUp(t0), isFalse);
      expect(tracker.scdWarmingUp('co2'), isFalse); // no reset seen: values
      final reboot = t0.add(const Duration(seconds: 30));
      tracker.observeSensors({'counter': 1, 'co2': 0.0}, reboot);
      expect(tracker.lastResetAt, reboot);
      expect(tracker.pmWarmingUp(reboot.add(const Duration(seconds: 40))),
          isTrue);
      expect(tracker.pmWarmingUp(reboot.add(const Duration(seconds: 41))),
          isFalse);
      expect(tracker.scdWarmingUp('co2'), isTrue);
      tracker.observeSensors({'counter': 2, 'co2': 0.0, 'humidity': 41.5},
          reboot.add(const Duration(seconds: 5)));
      expect(tracker.scdWarmingUp('co2'), isTrue);
      expect(tracker.scdWarmingUp('humidity'), isFalse);
      tracker.observeSensors(
          {'counter': 3, 'co2': 612.0}, reboot.add(const Duration(seconds: 10)));
      expect(tracker.scdWarmingUp('co2'), isFalse);
    });

    test('tracker: app attaching shortly after boot counts as a reset', () {
      final tracker = LegacyFreshnessTracker();
      // counter 4 = 15 s after the first upload.
      tracker.observeSensors({'counter': 4}, t0);
      expect(tracker.lastResetAt, t0.subtract(const Duration(seconds: 15)));
      final late = LegacyFreshnessTracker()..observeSensors({'counter': 9}, t0);
      expect(late.lastResetAt, isNull);
      final uptime = LegacyFreshnessTracker()
        ..observeState({'last_updated': 12000}, t0);
      expect(uptime.lastResetAt, t0.subtract(const Duration(seconds: 12)));
      final uptimeLate = LegacyFreshnessTracker()
        ..observeState({'last_updated': 40000}, t0);
      expect(uptimeLate.lastResetAt, isNull);
    });

    test('mapping: zeros become warm-up, non-zero readings still show', () {
      final tracker = LegacyFreshnessTracker()
        ..observeSensors({'counter': 700}, t0);
      final reboot = t0.add(const Duration(seconds: 30));
      final zeros = legacyState(extra: {
        'pm1': 0,
        'pm25': 0,
        'pm10': 7,
        'co2': 0.0,
        'temperature': 0.0,
        'humidity': 0.0,
        'last_updated': 6000,
      });
      tracker.observeSensors({'counter': 1}, reboot);
      tracker.observeState(zeros, reboot);
      final warm = legacyDevice(
              state: zeros, tracker: tracker, now: reboot.add(const Duration(seconds: 20)))
          .snapshot;
      expect(warm.legacyWarmingUp,
          {'pm1', 'pm25', 'co2', 'temperature', 'humidity'});
      expect(warm.pm25Avg, isNull);
      expect(warm.pm10, 7); // non-zero PM is a value even in the window
      expect(warm.co2, isNull);
      final later = legacyDevice(
              state: zeros, tracker: tracker, now: reboot.add(const Duration(seconds: 41)))
          .snapshot;
      expect(later.legacyWarmingUp, {'co2', 'temperature', 'humidity'});
      expect(later.pm25Avg, 0); // after 40 s a PM zero is a reading
      // Without any observed reset, zeros are shown as values.
      final noReset = legacyDevice(state: zeros).snapshot;
      expect(noReset.legacyWarmingUp, isEmpty);
      expect(noReset.co2, 0);
    });

    testWidgets('dashboard shows "Warming up" instead of zero', (tester) async {
      await tester.binding.setSurfaceSize(const Size(800, 3000));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      final tracker = LegacyFreshnessTracker()
        ..observeSensors({'counter': 2}, t0);
      final state = legacyState(extra: {'pm25': 0, 'co2': 0.0});
      tracker.observeState(state, t0);
      await tester.pumpWidget(ProviderScope(overrides: [
        selectedDeviceProvider.overrideWithValue(legacyDevice(
            state: state, tracker: tracker, now: t0.add(const Duration(seconds: 5)))),
        selectedDeviceHistoryProvider
            .overrideWith((ref) => Stream.value(<TelemetryReading>[])),
      ], child: const MaterialApp(home: Scaffold(body: DeviceDashboardScreen()))));
      await tester.pumpAndSettle();
      expect(textOf('metric-pm25'), legacyWarmingUpLabel);
      expect(textOf('metric-co2'), legacyWarmingUpLabel);
      expect(textOf('metric-pm10'), '20 µg/m³');
      expect(textOf('metric-temperature'), '27.5 °C');
      expectUnitState();
      expectNoV2ControlWidgets();
      expect(find.byKey(const Key('legacy-mode-ECO')), findsNothing);
    });
  });

  group('Control tab for a legacy device', () {
    Widget harness(Device device, DeviceRepository repo) => ProviderScope(
            overrides: [
              selectedDeviceProvider.overrideWithValue(device),
              devicesStreamProvider.overrideWith((ref) => Stream.value([device])),
              deviceRepositoryProvider.overrideWithValue(repo),
            ],
            child:
                const MaterialApp(home: Scaffold(body: ControlPanelScreen())));

    Future<StreamController<List<Device>>> live(
        WidgetTester tester, DeviceRepository repo, Device first) async {
      final devices = StreamController<List<Device>>.broadcast();
      addTearDown(devices.close);
      await tester.pumpWidget(ProviderScope(overrides: [
        devicesStreamProvider.overrideWith((ref) => devices.stream),
        deviceRepositoryProvider.overrideWithValue(repo),
      ], child: const MaterialApp(home: Scaffold(body: ControlPanelScreen()))));
      devices.add([first]);
      await tester.pumpAndSettle();
      return devices;
    }

    testWidgets('owner: three mode buttons with explanations, no v2 controls',
        (tester) async {
      final repo = RecordingRepository();
      await tester.pumpWidget(harness(legacyDevice(), repo));
      await tester.pumpAndSettle();
      expectNoV2ControlWidgets();
      expectUnitState();
      for (final mode in ['ECO', 'POWER', 'SMART']) {
        expect(find.byKey(Key('legacy-mode-$mode')), findsOneWidget);
        expect(find.text(legacyModeExplanations[mode]!), findsOneWidget);
      }
      expect(buttonEnabled(tester, 'SMART'), isFalse); // current mode
      expect(buttonEnabled(tester, 'ECO'), isTrue);
      expect(find.text(legacyNoRelayCommandMessage), findsOneWidget);
      expect(repo.legacyModes, isEmpty);
      expect(repo.v2Calls, isEmpty);
    });

    testWidgets('tap ECO: one mode write, never updateControls; Sending…',
        (tester) async {
      final repo = RecordingRepository();
      await tester.pumpWidget(harness(legacyDevice(), repo));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('legacy-mode-ECO')));
      await tester.pump();
      expect(repo.legacyModes, ['TEST-001:ECO']);
      expect(repo.v2Calls, isEmpty);
      expect(textOf('legacy-mode-status'), 'Sending… (ECO)');
      expect(buttonEnabled(tester, 'POWER'), isFalse); // no spamming while sending
      await tester.pumpWidget(const SizedBox.shrink()); // dispose the timer
    });

    testWidgets('pending -> confirmed when state.mode matches', (tester) async {
      final repo = RecordingRepository();
      final devices = await live(tester, repo, legacyDevice());
      await tester.tap(find.byKey(const Key('legacy-mode-ECO')));
      await tester.pump();
      expect(textOf('legacy-mode-status'), 'Sending… (ECO)');
      // Device still reports SMART: still pending.
      devices.add([legacyDevice()]);
      await tester.pump(const Duration(seconds: 3));
      expect(textOf('legacy-mode-status'), 'Sending… (ECO)');
      devices.add([legacyDevice(state: legacyState(mode: 'ECO', mist: false))]);
      await tester.pump(); // deliver the stream event
      await tester.pump(); // rebuild
      expect(textOf('legacy-mode-status'), 'Confirmed: device reports ECO');
      await tester.pump(const Duration(seconds: 20)); // no timeout after confirm
      expect(textOf('legacy-mode-status'), 'Confirmed: device reports ECO');
      expect(repo.legacyModes, ['TEST-001:ECO']);
    });

    testWidgets('pending -> not confirmed after 15 s, no automatic retry',
        (tester) async {
      final repo = RecordingRepository();
      final devices = await live(tester, repo, legacyDevice());
      await tester.tap(find.byKey(const Key('legacy-mode-ECO')));
      await tester.pump();
      await tester.pump(const Duration(seconds: 14));
      expect(textOf('legacy-mode-status'), 'Sending… (ECO)');
      await tester.pump(const Duration(seconds: 1));
      expect(textOf('legacy-mode-status'),
          'Not confirmed by device yet (requested ECO)');
      await tester.pump(const Duration(minutes: 2));
      expect(repo.legacyModes, ['TEST-001:ECO']); // never retried
      expect(buttonEnabled(tester, 'ECO'), isTrue); // user may retry by hand
      // A late device confirmation still resolves it.
      devices.add([legacyDevice(state: legacyState(mode: 'ECO'))]);
      await tester.pump();
      await tester.pump();
      expect(textOf('legacy-mode-status'), 'Confirmed: device reports ECO');
    });

    testWidgets('POWER asks first; cancel sends nothing', (tester) async {
      final repo = RecordingRepository();
      await tester.pumpWidget(harness(legacyDevice(), repo));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('legacy-mode-POWER')));
      await tester.pumpAndSettle();
      expect(find.text('Switch to POWER?'), findsOneWidget);
      expect(find.text('POWER turns the fan ON and the mist ON.'), findsOneWidget);
      await tester.tap(find.text('Cancel'));
      await tester.pumpAndSettle();
      expect(repo.legacyModes, isEmpty);
      expect(find.byKey(const Key('legacy-mode-status')), findsNothing);
      await tester.tap(find.byKey(const Key('legacy-mode-POWER')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('legacy-power-confirm')));
      await tester.pump();
      expect(repo.legacyModes, ['TEST-001:POWER']);
      await tester.pumpWidget(const SizedBox.shrink());
    });

    testWidgets('write errors are shown plainly and clear the pending state',
        (tester) async {
      final repo = RecordingRepository()
        ..legacyError = FirebaseException(
            plugin: 'firebase_database', code: 'permission-denied');
      await tester.pumpWidget(harness(legacyDevice(), repo));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('legacy-mode-ECO')));
      await tester.pumpAndSettle();
      expect(textOf('legacy-mode-error'),
          'Mode not sent: permission denied by the database rules');
      expect(find.byKey(const Key('legacy-mode-status')), findsNothing);
      expect(buttonEnabled(tester, 'ECO'), isTrue);
      await tester.pump(const Duration(seconds: 20));
      expect(find.textContaining('Not confirmed'), findsNothing);
    });

    testWidgets('shared member: state only, no mode buttons, no writes',
        (tester) async {
      final repo = RecordingRepository();
      await tester.pumpWidget(harness(legacyDevice(role: 'shared'), repo));
      await tester.pumpAndSettle();
      expectUnitState();
      expectNoV2ControlWidgets();
      expect(find.byKey(const Key('legacy-mode-ECO')), findsNothing);
      expect(find.text(legacySharedReadOnlyMessage), findsOneWidget);
      expect(repo.legacyModes, isEmpty);
    });

    testWidgets('Unknown mode and relays: all three buttons enabled',
        (tester) async {
      await tester.pumpWidget(harness(
          legacyDevice(state: legacyState(mode: 'IDEAL', fan: 1, mist: 'on')),
          RecordingRepository()));
      await tester.pumpAndSettle();
      expectUnitState(mode: 'Unknown', fan: 'Unknown', mist: 'Unknown');
      for (final mode in ['ECO', 'POWER', 'SMART']) {
        expect(buttonEnabled(tester, mode), isTrue);
      }
    });

    testWidgets('v2 -> legacy -> v2 on one screen: v2 panel only for v2',
        (tester) async {
      final repo = RecordingRepository();
      final devices = await live(tester, repo, v2Device(fanLevel: 3));
      expect(tester.widget<Slider>(find.byType(Slider)).value, 3);
      devices.add([legacyDevice()]);
      await tester.pumpAndSettle();
      expectNoV2ControlWidgets();
      expect(find.byKey(const Key('legacy-mode-ECO')), findsOneWidget);
      devices.add([v2Device(fanLevel: 4)]);
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      expect(tester.widget<Slider>(find.byType(Slider)).value, 4);
      expect(find.byKey(const Key('legacy-mode-ECO')), findsNothing);
      await tester.tap(find.text('Manual Mode')); // v2 path unchanged
      await tester.pumpAndSettle();
      expect(repo.v2Calls, ['TEST-001']);
      expect(repo.legacyModes, isEmpty);
    });

    testWidgets('home shell: no v2 controls on any tab for a legacy device',
        (tester) async {
      await tester.binding.setSurfaceSize(const Size(800, 3000));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      final repo = RecordingRepository();
      final auth = StreamController<User?>.broadcast();
      addTearDown(auth.close);
      final device = legacyDevice();
      await tester.pumpWidget(ProviderScope(overrides: [
        devicesStreamProvider.overrideWith((ref) => Stream.value([device])),
        deviceRepositoryProvider.overrideWithValue(repo),
        selectedDeviceHistoryProvider
            .overrideWith((ref) => Stream.value(<TelemetryReading>[])),
        authStateProvider.overrideWith((ref) => auth.stream),
        authControllerProvider.overrideWithValue(_UnusedAuthController()),
      ], child: const MaterialApp(home: HomeShell())));
      await tester.pumpAndSettle();
      for (final tab in ['Devices', 'Dashboard', 'Control', 'History']) {
        await tester.tap(find.descendant(
            of: find.byType(NavigationBar), matching: find.text(tab)));
        await tester.pumpAndSettle();
        expectNoV2ControlWidgets();
      }
      await tester.tap(find.descendant(
          of: find.byType(NavigationBar), matching: find.text('Control')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('legacy-mode-ECO')), findsOneWidget);
      expect(repo.legacyModes, isEmpty);
      expect(repo.v2Calls, isEmpty);
      expect(tester.takeException(), isNull);
    });
  });
}

class _UnusedAuthController implements AuthController {
  @override
  dynamic noSuchMethod(Invocation invocation) =>
      throw UnsupportedError('No authentication request expected');
}
