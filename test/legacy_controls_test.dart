import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pura_air/models/device.dart';
import 'package:pura_air/models/device_snapshot.dart';
import 'package:pura_air/models/legacy_telemetry.dart';
import 'package:pura_air/models/telemetry_reading.dart';
import 'package:pura_air/repositories/device_repository.dart';
import 'package:pura_air/screens/control_panel_screen.dart';
import 'package:pura_air/screens/device_dashboard_screen.dart';
import 'package:pura_air/screens/home_shell.dart';
import 'package:pura_air/state/auth_state.dart';
import 'package:pura_air/state/device_state.dart';
import 'package:pura_air/widgets/control_panel.dart';

// Phase 3D-App fix: legacy ESP1 devices are read-only in the app.
// Legacy /state shape per PHASE_3D_LEGACY_HARDWARE_BUILD_RECONCILIATION.md
// §3.2 (source-derived; no captured production payload exists in the repo).
Map<String, dynamic> legacyState(
        {Object? mode = 'SMART', Object? fan = true, Object? mist = false}) =>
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
    };

Device legacyDevice({String role = 'owner', Map<String, dynamic>? state}) =>
    mapTelemetryDevice(
        deviceId: 'TEST-001',
        metadata: {'name': 'Legacy unit', 'role': role},
        state: state ?? legacyState(),
        now: DateTime(2026, 12, 1, 12));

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

/// Records every updateControls call; any other repository call fails.
class CountingRepository implements DeviceRepository {
  final calls = <String>[];
  @override
  Future<void> updateControls(
      {required String deviceId,
      required bool manual,
      required int fanLevel,
      required bool mist}) async {
    calls.add(deviceId);
  }

  @override
  dynamic noSuchMethod(Invocation invocation) =>
      throw UnsupportedError('Unexpected repository call');
}

void expectNoControlWidgets() {
  expect(find.byType(ControlPanel), findsNothing);
  expect(find.byType(Slider), findsNothing);
  expect(find.byType(Switch), findsNothing);
  expect(find.byType(SwitchListTile), findsNothing);
  expect(find.text('Manual Mode'), findsNothing);
}

void expectLegacyUnitState(
    {String mode = 'SMART', String fan = 'ON', String mist = 'OFF'}) {
  expect(find.text(legacyControlsUnavailableMessage), findsOneWidget);
  String text(String key) =>
      (find.byKey(Key(key)).evaluate().single.widget as Text).data!;
  expect(text('legacy-mode'), mode);
  expect(text('legacy-fan'), fan);
  expect(text('legacy-mist'), mist);
}

void main() {
  group('legacy mode / fan / mist mapping', () {
    test('mode is the raw firmware label, never AUTO/MANUAL', () {
      for (final mode in ['SMART', 'ECO', 'POWER', 'IDEAL']) {
        final s = legacyDevice(state: legacyState(mode: mode)).snapshot;
        expect(s.legacyMode, mode);
        expect(s.mode, mode);
      }
      for (final mode in [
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

    test('fan/mist accept only true/false/1/0; anything else is Unknown', () {
      const accepted = {true: true, 1: true, false: false, 0: false};
      for (final entry in accepted.entries) {
        final s = legacyDevice(
                state: legacyState(fan: entry.key, mist: entry.key))
            .snapshot;
        expect(s.legacyFan, entry.value, reason: '${entry.key}');
        expect(s.legacyMist, entry.value, reason: '${entry.key}');
      }
      for (final v in [null, 'true', 'ON', '1', 2, -1, 1.5, 0.5, <int>[]]) {
        final s = legacyDevice(state: legacyState(fan: v, mist: v)).snapshot;
        expect(s.legacyFan, isNull, reason: '$v');
        expect(s.legacyMist, isNull, reason: '$v');
      }
      expect(legacySwitchLabel(true), 'ON');
      expect(legacySwitchLabel(false), 'OFF');
      expect(legacySwitchLabel(null), 'Unknown');
    });

    test('no fabricated control values: fan_level is ignored', () {
      final s = legacyDevice(
              state: {...legacyState(), 'fan_level': 4, 'mist': 1})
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
        expect(s.legacyFan, isNull);
        expect(s.legacyMist, isNull);
      }
    });
  });

  group('legacy devices are read-only', () {
    Widget harness(Widget child, Device device, DeviceRepository repo) =>
        ProviderScope(overrides: [
          selectedDeviceProvider.overrideWithValue(device),
          devicesStreamProvider.overrideWith((ref) => Stream.value([device])),
          deviceRepositoryProvider.overrideWithValue(repo),
          selectedDeviceHistoryProvider
              .overrideWith((ref) => Stream.value(<TelemetryReading>[])),
        ], child: MaterialApp(home: Scaffold(body: child)));

    testWidgets('control panel screen: owner gets no controls and no writes',
        (tester) async {
      final repo = CountingRepository();
      await tester.pumpWidget(
          harness(const ControlPanelScreen(), legacyDevice(), repo));
      await tester.pumpAndSettle();
      expectNoControlWidgets();
      expectLegacyUnitState();
      for (final label in ['Mode', 'Fan', 'Mist', 'SMART', 'ON', 'OFF']) {
        await tester.tap(find.text(label));
        await tester.pumpAndSettle();
      }
      expect(repo.calls, isEmpty);
    });

    testWidgets('control panel screen: shared member sees the same message',
        (tester) async {
      final repo = CountingRepository();
      await tester.pumpWidget(harness(const ControlPanelScreen(),
          legacyDevice(role: 'shared'), repo));
      await tester.pumpAndSettle();
      expectNoControlWidgets();
      expectLegacyUnitState();
      expect(repo.calls, isEmpty);
    });

    testWidgets('unknown values are shown as Unknown', (tester) async {
      await tester.pumpWidget(harness(
          const ControlPanelScreen(),
          legacyDevice(state: legacyState(mode: 'AUTO', fan: 2, mist: 'on')),
          CountingRepository()));
      await tester.pumpAndSettle();
      expectLegacyUnitState(mode: 'Unknown', fan: 'Unknown', mist: 'Unknown');
      expect(find.text('AUTO'), findsNothing);
      expect(find.text('MANUAL'), findsNothing);
    });

    testWidgets('legacy dashboard shows read-only unit state, no controls',
        (tester) async {
      await tester.binding.setSurfaceSize(const Size(800, 3000));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      final repo = CountingRepository();
      await tester.pumpWidget(harness(const DeviceDashboardScreen(),
          legacyDevice(state: legacyState(mode: 'ECO', fan: 1, mist: 0)),
          repo));
      await tester.pumpAndSettle();
      expectNoControlWidgets();
      expectLegacyUnitState(mode: 'ECO', fan: 'ON', mist: 'OFF');
      expect(repo.calls, isEmpty);
    });

    testWidgets(
        'v2 -> legacy -> v2 on the Control screen: controls only for v2, '
        'updateControls never called while legacy', (tester) async {
      final devices = StreamController<List<Device>>.broadcast();
      addTearDown(devices.close);
      final repo = CountingRepository();
      await tester.pumpWidget(ProviderScope(overrides: [
        devicesStreamProvider.overrideWith((ref) => devices.stream),
        deviceRepositoryProvider.overrideWithValue(repo),
      ], child: const MaterialApp(home: Scaffold(body: ControlPanelScreen()))));
      devices.add([v2Device(fanLevel: 3)]);
      await tester.pumpAndSettle();
      expect(find.byType(Slider), findsOneWidget);
      expect(tester.widget<Slider>(find.byType(Slider)).value, 3);

      devices.add([legacyDevice()]);
      await tester.pumpAndSettle();
      expectNoControlWidgets();
      expectLegacyUnitState();
      expect(repo.calls, isEmpty);

      devices.add([v2Device(fanLevel: 4)]);
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      expect(tester.widget<Slider>(find.byType(Slider)).value, 4);
      expect(repo.calls, isEmpty);
      // Positive control: the same harness does record a v2 write.
      await tester.tap(find.text('Manual Mode'));
      await tester.pumpAndSettle();
      expect(repo.calls, ['TEST-001']);
    });

    testWidgets('home shell: every tab is control-free for a legacy device',
        (tester) async {
      await tester.binding.setSurfaceSize(const Size(800, 3000));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      final repo = CountingRepository();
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
        expectNoControlWidgets();
      }
      await tester.tap(find.descendant(
          of: find.byType(NavigationBar), matching: find.text('Control')));
      await tester.pumpAndSettle();
      expectLegacyUnitState();
      expect(repo.calls, isEmpty);
      expect(tester.takeException(), isNull);
    });
  });
}

class _UnusedAuthController implements AuthController {
  @override
  dynamic noSuchMethod(Invocation invocation) =>
      throw UnsupportedError('No authentication request expected');
}
