import 'dart:async';

import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pura_air/models/device.dart';
import 'package:pura_air/models/legacy_telemetry.dart';
import 'package:pura_air/models/telemetry_reading.dart';
import 'package:pura_air/repositories/device_repository.dart';
import 'package:pura_air/screens/device_dashboard_screen.dart';
import 'package:pura_air/screens/home_shell.dart';
import 'package:pura_air/state/auth_state.dart';
import 'package:pura_air/state/device_state.dart';

void main() {
  final now = DateTime.utc(2026, 12, 2, 12, 0, 0);

  Map<String, dynamic> legacyState({String mode = 'SMART', Map<String, Object?> extra = const {}}) => {
        'co2': 650.0,
        'temperature': 26.5,
        'humidity': 52.0,
        'pm1': 8,
        'pm25': 14,
        'pm10': 22,
        'fan': true,
        'mist': false,
        'mode': mode,
        'last_updated': 3605000,
        ...extra,
      };

  Device makeLegacyDevice({
    Map<String, dynamic>? state,
    Map<String, dynamic>? forecast,
    LegacyFreshnessTracker? tracker,
    DateTime? at,
  }) =>
      mapTelemetryDevice(
        deviceId: 'TEST-001',
        metadata: const {'name': 'Living Room', 'role': 'owner'},
        state: state ?? legacyState(),
        sensors: const {'counter': 720, 'mq135_raw': 1800, 'timestamp': 3604990},
        forecast: forecast,
        legacyTracker: tracker,
        now: at ?? now,
      );

  group('parseLegacyPrediction', () {
    test('parses compact prediction payload cleanly', () {
      final at = now.subtract(const Duration(seconds: 20));
      final p = parseLegacyPrediction({
        'fan': true,
        'mist': false,
        'aqi_10min': 65,
        'aqi_30min': 80.2,
        'calculated_at': at.millisecondsSinceEpoch,
        'tpf': {
          'pm25': {'s': 'APPROACHING', 'eta': 180},
          'pm10': {'s': 'CLEAR'},
          'co2': {'s': 'EXCEEDED', 'eta': 10},
        },
        'alerts': ['CO2_VENTILATE'],
        'reason': 'pm25 APPROACHING',
        'v': 'p2b-1',
      });
      expect(p, isNotNull);
      expect(p!.fan, isTrue);
      expect(p.mist, isFalse);
      expect(p.aqi10, 65);
      expect(p.aqi30, 80);
      expect(p.tpf['pm25']!.status, 'APPROACHING');
      expect(p.tpf['pm25']!.etaMinutes, 3);
      expect(p.tpf['pm10']!.status, 'CLEAR');
      expect(p.tpf['pm10']!.etaMinutes, isNull);
      expect(p.tpf['co2']!.status, 'EXCEEDED');
      expect(p.tpf['co2']!.etaMinutes, isNull);
      expect(p.alerts, ['CO2_VENTILATE']);
      expect(p.reason, 'pm25 APPROACHING');
      expect(p.version, 'p2b-1');
      expect(p.isFreshAt(now), isTrue);
    });

    test('defensive parsing: missing or malformed fields are hidden, never zero', () {
      final p = parseLegacyPrediction({
        'calculated_at': now.millisecondsSinceEpoch,
        'aqi_10min': -5,
        'aqi_30min': 'bad',
        'tpf': {
          'pm25': {'s': 'APPROACHING', 'eta': -10},
          'pm10': {'s': 'UNKNOWN_STATUS'},
          'co2': {'s': 'APPROACHING', 'eta': 25}, // rounds <1 min up to 1
        },
        'alerts': {'0': 'CO2_VENTILATE', '1': ''},
        'reason': '   ',
      });
      expect(p, isNotNull);
      expect(p!.fan, isNull);
      expect(p.mist, isNull);
      expect(p.aqi10, isNull);
      expect(p.aqi30, isNull);
      expect(p.tpf['pm25']!.etaSeconds, isNull);
      expect(p.tpf['pm25']!.etaMinutes, isNull);
      expect(p.tpf.containsKey('pm10'), isFalse);
      expect(p.tpf['co2']!.etaMinutes, 1);
      expect(p.alerts, ['CO2_VENTILATE']);
      expect(p.reason, isNull);
    });

    test('returns null on missing/invalid calculated_at or actuator-only map', () {
      expect(parseLegacyPrediction(null), isNull);
      expect(parseLegacyPrediction({}), isNull);
      expect(parseLegacyPrediction({'calculated_at': 3605000, 'reason': 'x'}), isNull);
      expect(parseLegacyPrediction({'calculated_at': now.millisecondsSinceEpoch, 'fan': true}), isNull);
    });

    test('freshness boundary is exactly 90 seconds', () {
      final p = parseLegacyPrediction({
        'calculated_at': now.millisecondsSinceEpoch,
        'reason': 'PM clear',
      })!;
      expect(p.isFreshAt(now.add(const Duration(seconds: 90))), isTrue);
      final staleAt = now.add(const Duration(seconds: 91));
      expect(p.isFreshAt(staleAt), isFalse);
      expect(p.offlineMinutesAt(staleAt), 1);
      expect(p.offlineMinutesAt(now.add(const Duration(minutes: 4))), 4);
    });
  });

  group('Prediction card UI', () {
    Widget harness(Device device) => ProviderScope(
          overrides: [
            selectedDeviceProvider.overrideWithValue(device),
            selectedDeviceHistoryProvider.overrideWith((ref) => Stream.value(<TelemetryReading>[])),
          ],
          child: const MaterialApp(home: Scaffold(body: DeviceDashboardScreen())),
        );

    testWidgets('fresh prediction in SMART mode shows chips, ETAs, reason, trend', (tester) async {
      await tester.binding.setSurfaceSize(const Size(800, 3000));
      addTearDown(() => tester.binding.setSurfaceSize(null));

      final device = makeLegacyDevice(
        state: legacyState(mode: 'SMART'),
        forecast: {
          'calculated_at': now.subtract(const Duration(seconds: 15)).millisecondsSinceEpoch,
          'aqi_10min': 65,
          'aqi_30min': 82,
          'tpf': {
            'pm25': {'s': 'APPROACHING', 'eta': 180},
            'pm10': {'s': 'CLEAR'},
            'co2': {'s': 'EXCEEDED'},
          },
          'alerts': ['CO2_VENTILATE'],
          'reason': 'fan on: pm25 APPROACHING',
          'v': 'p2b-1',
        },
      );

      await tester.pumpWidget(harness(device));
      await tester.pumpAndSettle();

      expect(find.byKey(const Key('legacy-prediction-card')), findsOneWidget);
      expect(find.text('Prediction'), findsOneWidget);
      expect(find.byKey(const Key('prediction-offline')), findsNothing);
      expect(find.text('Fan controlled by prediction'), findsOneWidget);
      expect(find.text('APPROACHING'), findsOneWidget);
      expect(find.text('CLEAR'), findsOneWidget);
      expect(find.text('EXCEEDED'), findsOneWidget);
      // PM texts use CPCB category names; CO2 has none.
      expect(find.text('PM2.5 reaches Moderately polluted in ~3 min'), findsOneWidget);
      expect(find.text('CO₂: above limit'), findsOneWidget);
      expect(find.text('fan on: pm25 APPROACHING'), findsOneWidget);
      // aqi_10min / aqi_30min are present in the payload but never shown.
      expect(find.textContaining('trend estimate'), findsNothing);
      expect(find.byKey(const Key('forecast-10')), findsNothing);
      expect(find.byKey(const Key('forecast-30')), findsNothing);
    });

    testWidgets('offline (> 90s) and non-SMART advisory banner; missing fields hidden', (tester) async {
      await tester.binding.setSurfaceSize(const Size(800, 3000));
      addTearDown(() => tester.binding.setSurfaceSize(null));

      final device = makeLegacyDevice(
        state: legacyState(mode: 'ECO'),
        forecast: {
          'calculated_at': now.subtract(const Duration(minutes: 4)).millisecondsSinceEpoch,
          'tpf': {
            'pm25': {'s': 'APPROACHING'}, // eta missing -> never ~0 min
          },
        },
      );

      await tester.pumpWidget(harness(device));
      await tester.pumpAndSettle();

      expect(find.text('Prediction offline (last update 4m ago)'), findsOneWidget);
      expect(find.text('Prediction advisory only (mode: ECO)'), findsOneWidget);
      expect(find.textContaining('reaches'), findsNothing);
      expect(find.textContaining('~0 min'), findsNothing);
      expect(find.byKey(const Key('forecast-10')), findsNothing);
      expect(find.byKey(const Key('prediction-reason')), findsNothing);
    });

    testWidgets('SMART mode with offline or missing forecast shows fan-not-controlled note', (tester) async {
      await tester.binding.setSurfaceSize(const Size(800, 3000));
      addTearDown(() => tester.binding.setSurfaceSize(null));

      // Case 1: SMART mode with stale forecast (> 90s)
      final stale = makeLegacyDevice(
        state: legacyState(mode: 'SMART'),
        forecast: {
          'calculated_at': now.subtract(const Duration(minutes: 3)).millisecondsSinceEpoch,
          'reason': 'PM clear',
        },
      );
      await tester.pumpWidget(harness(stale));
      await tester.pumpAndSettle();
      expect(find.text('Prediction offline (last update 3m ago)'), findsOneWidget);
      expect(find.text('SMART mode, prediction offline: fan not being controlled'), findsOneWidget);
      expect(find.text('Fan controlled by prediction'), findsNothing);

      // Case 2: SMART mode with missing/Feb-2026 actuator-only forecast (no prediction)
      await tester.pumpWidget(const SizedBox.shrink());
      final missing = makeLegacyDevice(
        state: legacyState(mode: 'SMART'),
        forecast: null,
      );
      await tester.pumpWidget(harness(missing));
      await tester.pumpAndSettle();
      expect(find.text('Prediction'), findsOneWidget);
      expect(find.text('Prediction offline'), findsOneWidget);
      expect(find.text('SMART mode, prediction offline: fan not being controlled'), findsOneWidget);
      expect(find.text('Fan controlled by prediction'), findsNothing);
    });

    testWidgets('display rounding (legacy only, display only) and Indian AQI card', (tester) async {
      await tester.binding.setSurfaceSize(const Size(800, 3000));
      addTearDown(() => tester.binding.setSurfaceSize(null));

      final fractional = makeLegacyDevice(
        state: legacyState(extra: {
          'aqi': 123,
          'co2': 642.7,
          'humidity': 48.6,
          'temperature': 27.0,
          'pm1': 7.6,
          'pm25': 19.6,
          'pm10': 44.2,
        }),
      );
      // Display-only: snapshot keeps exact raw numbers.
      expect(fractional.snapshot.co2, 642.7);
      expect(fractional.snapshot.pm25Avg, 19.6);
      // Indian AQI from live PM (PM2.5 19.6 -> 33, PM10 44.2 -> 44); the
      // firmware's state.aqi (123) is ignored.
      expect(fractional.snapshot.aqi, 44);
      expect(fractional.snapshot.aqiCategory, 'Good');
      expect(fractional.snapshot.aqiDominant, 'pm10');

      await tester.pumpWidget(harness(fractional));
      await tester.pumpAndSettle();

      expect(find.text('Indian AQI (CPCB breakpoints, estimate)'), findsOneWidget);
      expect(find.textContaining('US-EPA'), findsNothing);
      expect(find.text('PURA particulate indicator (prototype)'), findsNothing);
      expect(find.byKey(const Key('particulate-indicator')), findsNothing);
      expect(tester.widget<Text>(find.byKey(const Key('indian-aqi-value'))).data, '44');
      expect(tester.widget<Text>(find.byKey(const Key('indian-aqi-category'))).data, 'Good');
      expect(tester.widget<Text>(find.byKey(const Key('indian-aqi-dominant'))).data, 'Dominant pollutant: PM10');
      expect(find.text('Official AQI uses 24-h averages; this is a live estimate'), findsOneWidget);
      expect(find.text('123'), findsNothing);
      expect(tester.widget<Text>(find.byKey(const Key('metric-co2'))).data, '643 ppm');
      expect(tester.widget<Text>(find.byKey(const Key('metric-humidity'))).data, '49 %');
      expect(tester.widget<Text>(find.byKey(const Key('metric-temperature'))).data, '27.0 °C');
      expect(tester.widget<Text>(find.byKey(const Key('metric-pm1'))).data, '8 µg/m³');
      expect(tester.widget<Text>(find.byKey(const Key('metric-pm25'))).data, '20 µg/m³');
      expect(tester.widget<Text>(find.byKey(const Key('metric-pm10'))).data, '44 µg/m³');

      // The firmware AQI never reaches the display, whatever its value.
      for (final deviceAqi in [null, -1, 501, 67.5, '67', 300]) {
        final d = makeLegacyDevice(state: legacyState(extra: {'aqi': deviceAqi, 'pm25': 75, 'pm10': 40}));
        // Continuous CPCB breakpoints: 100 + 100 * (75 - 60) / 30 = 150.
        expect(d.snapshot.aqi, 150, reason: 'aqi=$deviceAqi');
        expect(d.snapshot.aqiCategory, 'Moderately polluted');
      }
      // Missing PM -> Unavailable, never 0.
      await tester.pumpWidget(const SizedBox.shrink());
      final noPm = makeLegacyDevice(state: legacyState(extra: {'aqi': 50, 'pm25': null, 'pm10': null}));
      expect(noPm.snapshot.aqi, isNull);
      await tester.pumpWidget(harness(noPm));
      await tester.pumpAndSettle();
      expect(tester.widget<Text>(find.byKey(const Key('indian-aqi-value'))).data, 'Unavailable');
      expect(find.byKey(const Key('indian-aqi-category')), findsNothing);
    });
  });

  group('notification de-duplication', () {
    test('notifies on new APPROACHING / EXCEEDED / ventilate, dedups for 15 min', () async {
      final sent = <({int id, String title, String body})>[];
      final tracker = LegacyPredictionAlertTracker(
        send: ({required id, required title, required body}) async {
          sent.add((id: id, title: title, body: body));
        },
      );

      LegacyPrediction pred({
        required DateTime at,
        String pm25 = 'CLEAR',
        int? eta,
        List<String> alerts = const [],
      }) =>
          parseLegacyPrediction({
            'calculated_at': at.millisecondsSinceEpoch,
            'tpf': {
              'pm25': {'s': pm25, if (eta != null) 'eta': eta},
            },
            'alerts': alerts,
            'v': 'p2b-1',
          })!;

      // Initial CLEAR -> no alerts.
      await tracker.process(
          deviceId: 'TEST-001', deviceName: 'Unit', prediction: pred(at: now), now: now);
      expect(sent, isEmpty);

      // Transitions to APPROACHING -> notifies once.
      final t1 = now.add(const Duration(seconds: 30));
      await tracker.process(
          deviceId: 'TEST-001',
          deviceName: 'Unit',
          prediction: pred(at: t1, pm25: 'APPROACHING', eta: 180),
          now: t1);
      expect(sent, hasLength(1));
      expect(sent.last.body, 'PM2.5 reaches Moderately polluted in ~3 min');

      // Repeated APPROACHING -> no duplicate.
      final t2 = t1.add(const Duration(seconds: 30));
      await tracker.process(
          deviceId: 'TEST-001',
          deviceName: 'Unit',
          prediction: pred(at: t2, pm25: 'APPROACHING', eta: 120),
          now: t2);
      expect(sent, hasLength(1));

      // Oscillates CLEAR then back to APPROACHING within 15 min -> suppressed.
      final t3 = t1.add(const Duration(minutes: 5));
      await tracker.process(
          deviceId: 'TEST-001', deviceName: 'Unit', prediction: pred(at: t3, pm25: 'CLEAR'), now: t3);
      final t4 = t1.add(const Duration(minutes: 6));
      await tracker.process(
          deviceId: 'TEST-001',
          deviceName: 'Unit',
          prediction: pred(at: t4, pm25: 'APPROACHING', eta: 180),
          now: t4);
      expect(sent, hasLength(1));

      // Transitions to EXCEEDED -> different state, notifies immediately.
      final t5 = t1.add(const Duration(minutes: 7));
      await tracker.process(
          deviceId: 'TEST-001',
          deviceName: 'Unit',
          prediction: pred(at: t5, pm25: 'EXCEEDED'),
          now: t5);
      expect(sent, hasLength(2));
      expect(sent.last.body, 'PM2.5: Moderately polluted (above 60 µg/m³)');

      // Ventilate alert -> notifies once, suppressed if re-triggered within 15 min.
      final t6 = t1.add(const Duration(minutes: 8));
      await tracker.process(
          deviceId: 'TEST-001',
          deviceName: 'Unit',
          prediction: pred(at: t6, pm25: 'EXCEEDED', alerts: ['CO2_VENTILATE']),
          now: t6);
      expect(sent, hasLength(3));
      expect(sent.last.title, contains('Ventilate'));

      // After 15 min cooldown, APPROACHING again notifies.
      final t7 = t1.add(const Duration(minutes: 15));
      await tracker.process(
          deviceId: 'TEST-001', deviceName: 'Unit', prediction: pred(at: t7, pm25: 'CLEAR'), now: t7);
      final t8 = t1.add(const Duration(minutes: 16));
      await tracker.process(
          deviceId: 'TEST-001',
          deviceName: 'Unit',
          prediction: pred(at: t8, pm25: 'APPROACHING', eta: 120),
          now: t8);
      expect(sent, hasLength(4));

      // Stale prediction (> 90s old) never notifies.
      final t9 = t8.add(const Duration(minutes: 5));
      await tracker.process(
          deviceId: 'TEST-001',
          deviceName: 'Unit',
          prediction: pred(at: t8, pm25: 'EXCEEDED', alerts: ['CO2_VENTILATE']),
          now: t9);
      expect(sent, hasLength(4));
    });

    testWidgets('HomeShell dispatches local alert when fresh prediction arrives', (tester) async {
      final sent = <String>[];
      final devices = StreamController<List<Device>>.broadcast();
      final auth = StreamController<User?>.broadcast();
      addTearDown(devices.close);
      addTearDown(auth.close);

      await tester.pumpWidget(ProviderScope(
        overrides: [
          devicesStreamProvider.overrideWith((ref) => devices.stream),
          deviceRepositoryProvider.overrideWithValue(_DummyRepo()),
          selectedDeviceHistoryProvider.overrideWith((ref) => Stream.value(<TelemetryReading>[])),
          authStateProvider.overrideWith((ref) => auth.stream),
          authControllerProvider.overrideWithValue(_UnusedAuthController()),
          legacyAlertSenderProvider.overrideWithValue(({required id, required title, required body}) async {
            sent.add('$title: $body');
          }),
        ],
        child: const MaterialApp(home: HomeShell()),
      ));

      final currentNow = DateTime.now();
      devices.add([
        makeLegacyDevice(
          at: currentNow,
          forecast: {
            'calculated_at': currentNow.millisecondsSinceEpoch,
            'tpf': {'pm25': {'s': 'EXCEEDED'}},
            'alerts': ['CO2_VENTILATE'],
            'v': 'p2b-1',
          },
        ),
      ]);
      await tester.pump();
      expect(sent, hasLength(2));
      expect(sent[0], contains('Moderately polluted'));
      expect(sent[1], contains('Ventilate'));
    });
  });

  group('warm-up stuck > 2 min', () {
    testWidgets('shows Warming up within 2 min, then No reading, check sensor after 2 min', (tester) async {
      await tester.binding.setSurfaceSize(const Size(800, 3000));
      addTearDown(() => tester.binding.setSurfaceSize(null));

      final tracker = LegacyFreshnessTracker()..observeSensors({'counter': 500}, now);
      final reboot = now.add(const Duration(seconds: 10));
      final zeros = legacyState(extra: {
        'co2': 0.0,
        'temperature': 0.0,
        'humidity': 0.0,
        'pm1': 0,
        'pm25': 0,
        'pm10': 0,
      });
      tracker.observeSensors({'counter': 1}, reboot);
      tracker.observeState(zeros, reboot);

      // At +90 s (<= 2 min): SCD still shows "Warming up", PM (>40s) is 0.
      final within2m = makeLegacyDevice(state: zeros, tracker: tracker, at: reboot.add(const Duration(seconds: 90)));
      expect(within2m.snapshot.legacyWarmingUp, {'co2', 'temperature', 'humidity'});
      expect(within2m.snapshot.legacyCheckSensor, isEmpty);

      await tester.pumpWidget(ProviderScope(
        overrides: [
          selectedDeviceProvider.overrideWithValue(within2m),
          selectedDeviceHistoryProvider.overrideWith((ref) => Stream.value(<TelemetryReading>[])),
        ],
        child: const MaterialApp(home: Scaffold(body: DeviceDashboardScreen())),
      ));
      await tester.pumpAndSettle();
      expect(tester.widget<Text>(find.byKey(const Key('metric-co2'))).data, legacyWarmingUpLabel);
      expect(find.text(legacyCheckSensorLabel), findsNothing);

      // At +2m 1s (> 2 min): stuck fields become "No reading, check sensor".
      await tester.pumpWidget(const SizedBox.shrink());
      final over2m = makeLegacyDevice(
        state: zeros,
        tracker: tracker,
        at: reboot.add(const Duration(minutes: 2, seconds: 1)),
      );
      expect(over2m.snapshot.legacyWarmingUp, isEmpty);
      expect(over2m.snapshot.legacyCheckSensor, {'co2', 'temperature', 'humidity'});

      await tester.pumpWidget(ProviderScope(
        overrides: [
          selectedDeviceProvider.overrideWithValue(over2m),
          selectedDeviceHistoryProvider.overrideWith((ref) => Stream.value(<TelemetryReading>[])),
        ],
        child: const MaterialApp(home: Scaffold(body: DeviceDashboardScreen())),
      ));
      await tester.pumpAndSettle();
      expect(tester.widget<Text>(find.byKey(const Key('metric-co2'))).data, legacyCheckSensorLabel);
      expect(find.text(legacyCheckSensorLabel), findsNWidgets(3));

      // Once SCD reports non-zero, it immediately recovers to the real reading.
      tracker.observeState({...zeros, 'co2': 612.0}, reboot.add(const Duration(minutes: 2, seconds: 10)));
      final recovered = makeLegacyDevice(
        state: {...zeros, 'co2': 612.0},
        tracker: tracker,
        at: reboot.add(const Duration(minutes: 2, seconds: 10)),
      );
      expect(recovered.snapshot.co2, 612.0);
      expect(recovered.snapshot.legacyCheckSensor, {'temperature', 'humidity'});
    });
  });
}

class _DummyRepo implements DeviceRepository {
  @override
  dynamic noSuchMethod(Invocation invocation) => throw UnimplementedError();
}

class _UnusedAuthController implements AuthController {
  @override
  dynamic noSuchMethod(Invocation invocation) => throw UnimplementedError();
}
