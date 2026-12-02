import 'dart:convert';
import 'dart:io';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pura_air/models/device.dart';
import 'package:pura_air/models/legacy_telemetry.dart';
import 'package:pura_air/models/telemetry_reading.dart';
import 'package:pura_air/screens/device_dashboard_screen.dart';
import 'package:pura_air/screens/history_screen.dart';
import 'package:pura_air/state/device_state.dart';
import 'package:pura_air/widgets/history_chart.dart';

Map<String, dynamic> _load(String path) =>
    jsonDecode(File(path).readAsStringSync()) as Map<String, dynamic>;

void main() {
  // Telemetry v2 fixtures (the "physical" one is the physical-phone fixture;
  // its data is simulator-generated v2 telemetry).
  final physical = _load(
      'docs/development/artifacts/physical-telemetry-fixture.json');
  final emulator =
      _load('docs/development/artifacts/telemetry-fixture.json');
  final v2State = Map<String, dynamic>.from(physical['state'] as Map);
  final v2Forecast = Map<String, dynamic>.from(physical['forecast'] as Map);
  final v2Now = telemetryTime(v2State['server_received_at'])!
      .add(const Duration(seconds: 1));

  // Legacy ESP1 shape, field set per PHASE_3D_LEGACY_HARDWARE_BUILD_
  // RECONCILIATION.md §3.2, carrying the physical fixture's measurements.
  // last_updated / timestamp are millis() uptime; counter = uploads since boot.
  // Source-derived: no captured production legacy payload exists in the repo.
  Map<String, dynamic> legacyState({int lastUpdated = 3605000}) => {
        'aqi': v2State['aqi'],
        'co2': v2State['co2'],
        'temperature': v2State['temperature'],
        'humidity': v2State['humidity'],
        'pm1': v2State['pm1'],
        'pm25': v2State['pm25'],
        'pm10': v2State['pm10'],
        'dominant_pollutant': 'pm25',
        'fan': true,
        'mist': false,
        'mode': 'SMART',
        'last_updated': lastUpdated,
      };
  Map<String, dynamic> legacySensors({int counter = 720}) => {
        'co2': v2State['co2'],
        'temperature': v2State['temperature'],
        'humidity': v2State['humidity'],
        'pm1': v2State['pm1'],
        'pm25': v2State['pm25'],
        'pm10': v2State['pm10'],
        'mq135_raw': v2State['mq135_raw'],
        'counter': counter,
        'timestamp': 3604990,
      };
  final t0 = DateTime(2026, 12, 1, 12);

  /// Feeds [cycles] ESP1 upload cycles (5 s apart) into a tracker, the way the
  /// repository listeners do, and returns it.
  LegacyFreshnessTracker trackerAfter(int cycles, {DateTime? start}) {
    final tracker = LegacyFreshnessTracker();
    final begin = start ?? t0;
    for (var i = 0; i < cycles; i++) {
      final at = begin.add(Duration(seconds: 5 * i));
      tracker.observeState(legacyState(lastUpdated: 3605000 + 5000 * i), at);
      tracker.observeSensors(legacySensors(counter: 720 + i), at);
    }
    return tracker;
  }

  Device mapLegacy(
          {LegacyFreshnessTracker? tracker,
          DateTime? now,
          Map<String, dynamic>? state,
          Map<String, dynamic>? sensors,
          Map<String, dynamic>? forecast,
          String? error}) =>
      mapTelemetryDevice(
          deviceId: 'TEST-001',
          metadata: {'name': 'Legacy unit', 'role': 'owner'},
          state: state ?? legacyState(),
          sensors: sensors ?? legacySensors(),
          forecast: forecast,
          legacyTracker: tracker,
          now: now ?? t0,
          error: error);

  group('legacy detection', () {
    test('legacy shape: no event_id and uptime-sized time', () {
      expect(isLegacyTelemetry(legacyState()), isTrue);
      expect(isLegacyTelemetry(legacySensors()), isTrue);
      expect(isLegacyTelemetry({'last_updated': 0}), isTrue);
      expect(isLegacyTelemetry({'timestamp': 999999999999}), isTrue);
    });
    test('telemetry v2 fixtures are never legacy', () {
      expect(isLegacyTelemetry(v2State), isFalse);
      expect(
          isLegacyTelemetry(
              Map<String, dynamic>.from(emulator['state'] as Map)),
          isFalse);
    });
    test('ambiguous or malformed states fall through to the v2 mapping', () {
      expect(isLegacyTelemetry(null), isFalse);
      expect(isLegacyTelemetry({}), isFalse);
      expect(isLegacyTelemetry({'aqi': 0, 'pm25': false}), isFalse);
      // event_id present: v2 even with a small time.
      expect(isLegacyTelemetry({'event_id': 'e1', 'timestamp': 5000}), isFalse);
      // Epoch-sized time without event_id is not legacy uptime.
      expect(isLegacyTelemetry({'timestamp': 1000000000000}), isFalse);
      expect(isLegacyTelemetry({'last_updated': 1792605704755}), isFalse);
      expect(isLegacyTelemetry({'last_updated': '3605000'}), isFalse);
      expect(isLegacyTelemetry({'last_updated': -1}), isFalse);
      expect(isLegacyTelemetry({'last_updated': double.nan}), isFalse);
    });
  });

  group('legacy freshness state machine', () {
    test('first observation is only a baseline: checking', () {
      final tracker = LegacyFreshnessTracker()
        ..observeState(legacyState(), t0)
        ..observeSensors(legacySensors(), t0);
      expect(tracker.status(t0), LegacyFreshness.checking);
      expect(tracker.lastChangeAt, isNull);
    });
    test('absent to present is not a change', () {
      final tracker = LegacyFreshnessTracker()
        ..observeState({'pm25': 3}, t0)
        ..observeState(legacyState(), t0.add(const Duration(seconds: 5)));
      expect(tracker.lastChangeAt, isNull);
      expect(tracker.status(t0.add(const Duration(seconds: 5))),
          LegacyFreshness.checking);
    });
    test('one change (possibly cache -> server) is still checking', () {
      final tracker = trackerAfter(2);
      final at = t0.add(const Duration(seconds: 5));
      expect(tracker.lastChangeAt, at);
      expect(tracker.status(at), LegacyFreshness.checking);
    });
    test('state and sensors changes of one cycle do not combine', () {
      final tracker = LegacyFreshnessTracker()
        ..observeState(legacyState(lastUpdated: 1), t0)
        ..observeSensors(legacySensors(counter: 1), t0)
        ..observeState(legacyState(lastUpdated: 2), t0)
        ..observeSensors(legacySensors(counter: 2), t0);
      expect(tracker.status(t0), LegacyFreshness.checking);
    });
    test('second change of a field: checking -> fresh -> stale', () {
      final tracker = trackerAfter(3);
      final last = t0.add(const Duration(seconds: 10));
      expect(tracker.lastChangeAt, last);
      expect(tracker.status(last), LegacyFreshness.fresh);
      expect(tracker.status(last.add(const Duration(minutes: 2))),
          LegacyFreshness.fresh);
      expect(
          tracker.status(last.add(const Duration(minutes: 2, seconds: 1))),
          LegacyFreshness.stale);
    });
    test('repeated identical values never refresh; a new change does', () {
      final tracker = trackerAfter(3);
      final late = t0.add(const Duration(minutes: 5));
      tracker.observeState(legacyState(lastUpdated: 3615000), late);
      expect(tracker.status(late), LegacyFreshness.stale);
      tracker.observeState(legacyState(lastUpdated: 5000), late);
      expect(tracker.status(late), LegacyFreshness.fresh,
          reason: 'an ESP1 reboot (uptime/counter reset) is a change');
    });
    test('checking with no proven change goes stale after two minutes', () {
      final tracker = LegacyFreshnessTracker()
        ..observeState(legacyState(), t0);
      expect(tracker.status(t0.add(const Duration(minutes: 2))),
          LegacyFreshness.checking);
      expect(tracker.status(t0.add(const Duration(minutes: 2, seconds: 1))),
          LegacyFreshness.stale);
    });
  });

  group('legacy forecast gating', () {
    final now = DateTime.utc(2026, 12, 1, 12);
    Map<String, dynamic> fc(dynamic at) => {
          'aqi_10min': 70,
          'aqi_30min': 75.4,
          'calculated_at': at,
          'fan': true,
          'mist': true,
        };
    test('plausible recent epoch is shown', () {
      final at = now.subtract(const Duration(minutes: 14));
      final f = legacyForecast(fc(at.millisecondsSinceEpoch), now)!;
      expect(f.aqi10, 70);
      expect(f.aqi30, 75);
      expect(f.calculatedAt, at.toLocal());
    });
    test('uptime, pre-2024, old, future, fractional or string times hide it',
        () {
      for (final at in [
        3605000,
        DateTime.utc(2023, 12, 31, 23, 59).millisecondsSinceEpoch,
        now.subtract(const Duration(minutes: 16)).millisecondsSinceEpoch,
        now.add(const Duration(minutes: 16)).millisecondsSinceEpoch,
        now.millisecondsSinceEpoch + 0.5,
        '${now.millisecondsSinceEpoch}',
        null,
      ]) {
        expect(legacyForecast(fc(at), now), isNull, reason: '$at');
      }
    });
    test('fan/mist are never treated as predictions', () {
      final onlyActuators = {
        'fan': true,
        'mist': false,
        'calculated_at': now.millisecondsSinceEpoch
      };
      expect(legacyForecast(onlyActuators, now), isNull);
      final outOfRange = {
        'aqi_10min': 501,
        'aqi_30min': -1,
        'calculated_at': now.millisecondsSinceEpoch
      };
      expect(legacyForecast(outOfRange, now), isNull);
    });
    test('mapped legacy device carries only gated forecast values', () {
      final at = t0.subtract(const Duration(minutes: 1));
      final shown = mapLegacy(forecast: fc(at.millisecondsSinceEpoch));
      expect(shown.snapshot.forecast10, 70);
      expect(shown.snapshot.forecast30, 75);
      final hidden = mapLegacy(forecast: fc(3605000));
      expect(hidden.snapshot.forecast10, isNull);
      expect(hidden.snapshot.forecastAt, isNull);
      // v2 source_event_id gating is not applied to legacy state.
      expect(hidden.snapshot.aqiTrend, isNull);
    });
  });

  group('legacy mapping', () {
    test('uptime is never a date; checking is neither online nor offline', () {
      final device = mapLegacy(tracker: trackerAfter(1));
      expect(device.snapshot.isLegacy, isTrue);
      expect(device.snapshot.measuredAt, isNull);
      expect(device.snapshot.receivedAt, isNull);
      expect(device.lastSeen.millisecondsSinceEpoch, 0);
      expect(device.online, isFalse);
      expect(device.checking, isTrue);
      expect(device.statusLabel, 'Checking');
      expect(device.snapshot.pm1, v2State['pm1']);
      expect(device.snapshot.pm25Avg, v2State['pm25']);
      expect(device.snapshot.pm10, v2State['pm10']);
      expect(device.snapshot.mq135Raw, v2State['mq135_raw']);
      expect(device.snapshot.aqi, v2State['aqi'],
          reason: 'legacy device AQI maps integer 0..500 from state.aqi');
    });
    test('fresh uses app receipt time; errors and staleness are offline', () {
      final tracker = trackerAfter(3);
      final last = t0.add(const Duration(seconds: 10));
      final now = last.add(const Duration(seconds: 7));
      final fresh = mapLegacy(tracker: tracker, now: now);
      expect(fresh.online, isTrue);
      expect(fresh.statusLabel, 'Online');
      expect(fresh.lastSeen, last);
      expect(fresh.snapshot.appReceivedAt, last);
      expect(fresh.snapshot.appReceivedAge, const Duration(seconds: 7));
      expect(mapLegacy(tracker: tracker, now: now, error: 'denied').online,
          isFalse);
      final stale =
          mapLegacy(tracker: tracker, now: last.add(const Duration(minutes: 3)));
      expect(stale.online, isFalse);
      expect(stale.statusLabel, 'Offline');
      expect(stale.snapshot.legacyFreshness, LegacyFreshness.stale);
    });
    test('without a tracker a legacy device stays checking', () {
      expect(mapLegacy().snapshot.legacyFreshness, LegacyFreshness.checking);
    });
    test('MQ135 raw validation is unchanged (0..4095 integer counts)', () {
      for (final v in [4096, -1, 12.5, '603']) {
        expect(
            mapLegacy(sensors: {...legacySensors(), 'mq135_raw': v})
                .snapshot
                .mq135Raw,
            isNull);
      }
      expect(
          mapLegacy(sensors: {...legacySensors(), 'mq135_raw': 0})
              .snapshot
              .mq135Raw,
          0);
    });
  });

  test('telemetry v2 mapping is unaffected by the legacy parameters', () {
    for (final fixture in [physical, emulator]) {
      final state = Map<String, dynamic>.from(fixture['state'] as Map);
      final forecast = Map<String, dynamic>.from(fixture['forecast'] as Map);
      final now = telemetryTime(state['server_received_at'])!
          .add(const Duration(seconds: 1));
      Device run({bool withLegacyArgs = false}) => mapTelemetryDevice(
          deviceId: 'PA-SIM',
          metadata: {'name': 'Fixture', 'role': 'owner'},
          state: state,
          forecast: forecast,
          now: now,
          sensors: withLegacyArgs ? legacySensors() : null,
          legacyTracker: withLegacyArgs ? trackerAfter(1) : null);
      final a = run(), b = run(withLegacyArgs: true);
      for (final d in [a, b]) {
        expect(d.snapshot.isLegacy, isFalse);
        expect(d.snapshot.legacyFreshness, isNull);
        expect(d.snapshot.pm1, isNull);
        expect(d.checking, isFalse);
        expect(d.statusLabel, 'Online');
      }
      expect(b.online, a.online);
      expect(b.lastSeen, a.lastSeen);
      expect(b.snapshot.measuredAt, a.snapshot.measuredAt);
      expect(b.snapshot.receivedAt, a.snapshot.receivedAt);
      expect(b.snapshot.mq135Raw, a.snapshot.mq135Raw);
      expect(b.snapshot.aqi, a.snapshot.aqi);
      expect(b.snapshot.forecast10, forecast['aqi_10min']);
      expect(b.snapshot.forecast30, forecast['aqi_30min']);
      expect(b.snapshot.aqiTrend, a.snapshot.aqiTrend);
    }
  });

  group('widgets', () {
    Widget harness(Widget screen, Device device,
            {Stream<List<TelemetryReading>>? history}) =>
        ProviderScope(overrides: [
          selectedDeviceProvider.overrideWithValue(device),
          selectedDeviceHistoryProvider.overrideWith(
              (ref) => history ?? Stream.value(<TelemetryReading>[])),
        ], child: MaterialApp(home: Scaffold(body: screen)));
    Future<void> tall(WidgetTester tester) async {
      await tester.binding.setSurfaceSize(const Size(800, 3000));
      addTearDown(() => tester.binding.setSurfaceSize(null));
    }

    String metric(WidgetTester tester, String key) =>
        tester.widget<Text>(find.byKey(Key('metric-$key'))).data!;

    testWidgets('physical fixture (v2) dashboard keeps its v2 presentation',
        (tester) async {
      await tall(tester);
      final device = mapTelemetryDevice(
          deviceId: 'PA-SIM',
          metadata: {'name': 'Physical fixture', 'role': 'owner'},
          state: v2State,
          forecast: v2Forecast,
          now: v2Now);
      await tester.pumpWidget(harness(const DeviceDashboardScreen(), device));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('legacy-label')), findsNothing);
      expect(find.byKey(const Key('metric-pm1')), findsNothing);
      expect(find.text('MQ-135 raw (ADC counts)'), findsOneWidget);
      expect(metric(tester, 'mq135'), '${v2State['mq135_raw']} counts');
      expect(metric(tester, 'pm25'), '${v2State['pm25']} µg/m³');
      expect(find.textContaining('Measured: '), findsOneWidget);
      expect(find.text('SIMULATED TEST DATA'), findsOneWidget);
      expect(
          find.text('10-minute prototype forecast: ${v2Forecast['aqi_10min']}'),
          findsOneWidget);
      expect(find.textContaining('trend estimate'), findsNothing);
      expect(find.text('No measured history yet.'), findsOneWidget);
    });

    testWidgets('legacy dashboard: checking, PM1, MQ135 raw, no forecast',
        (tester) async {
      await tall(tester);
      await tester.pumpWidget(harness(
          const DeviceDashboardScreen(), mapLegacy(tracker: trackerAfter(1))));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('legacy-label')), findsOneWidget);
      expect(find.byKey(const Key('legacy-checking')), findsOneWidget);
      expect(find.byKey(const Key('legacy-updated')), findsNothing);
      expect(find.textContaining('Stale / offline'), findsNothing);
      expect(find.text('Telemetry unavailable'), findsNothing);
      expect(find.textContaining('1970'), findsNothing);
      expect(find.textContaining('Measured: '), findsNothing);
      expect(metric(tester, 'pm1'), '${v2State['pm1']} µg/m³');
      expect(find.text('MQ135 raw (0–4095), not a gas concentration'),
          findsOneWidget);
      expect(find.text('MQ-135 raw (ADC counts)'), findsNothing);
      expect(metric(tester, 'mq135'), '${v2State['mq135_raw']}');
      expect(find.byKey(const Key('metric-pm1')), findsOneWidget);
      expect(find.byKey(const Key('forecast-10')), findsNothing);
      expect(find.textContaining('forecast'), findsNothing);
      expect(find.text(legacyNoHistoryMessage), findsOneWidget);
      expect(find.byType(HistoryChart), findsNothing);
    });

    testWidgets('legacy dashboard: fresh receipt age, gated trend, then stale',
        (tester) async {
      await tall(tester);
      final tracker = trackerAfter(3);
      final last = t0.add(const Duration(seconds: 10));
      final now = last.add(const Duration(seconds: 12));
      final forecast = {
        'aqi_10min': 70,
        'aqi_30min': 74,
        'calculated_at':
            now.subtract(const Duration(minutes: 2)).millisecondsSinceEpoch,
        'fan': true,
        'mist': true,
      };
      await tester.pumpWidget(harness(const DeviceDashboardScreen(),
          mapLegacy(tracker: tracker, now: now, forecast: forecast)));
      await tester.pumpAndSettle();
      expect(find.text('Updated 12s ago (app receipt time)'), findsOneWidget);
      expect(find.byKey(const Key('legacy-checking')), findsNothing);
      expect(find.text('Prototype trend estimate'), findsOneWidget);
      expect(find.text('10-minute prototype trend estimate: 70'),
          findsOneWidget);
      expect(find.text('30-minute prototype trend estimate: 74'),
          findsOneWidget);
      expect(find.text('SMART mode, prediction offline: fan not being controlled'),
          findsOneWidget);
      expect(find.text('Fan controlled by prediction'), findsNothing);
      expect(find.textContaining('mist', findRichText: true), findsNothing);

      await tester.pumpWidget(const SizedBox.shrink());
      final later = last.add(const Duration(minutes: 3));
      await tester.pumpWidget(harness(const DeviceDashboardScreen(),
          mapLegacy(tracker: tracker, now: later, forecast: forecast)));
      await tester.pumpAndSettle();
      expect(find.textContaining('Stale / offline'), findsOneWidget);
      expect(find.text('Updated 3m 0s ago (app receipt time)'),
          findsOneWidget);
      // calculated_at is now 4 min 48 s old: still within 15 min.
      expect(find.text('Prototype trend estimate'), findsOneWidget);
    });

    testWidgets('legacy history screen: explicit state for empty and error',
        (tester) async {
      final device = mapLegacy(tracker: trackerAfter(1));
      await tester.pumpWidget(harness(const HistoryScreen(), device));
      await tester.pumpAndSettle();
      expect(find.text(legacyNoHistoryMessage), findsOneWidget);
      expect(find.text('No measured history yet.'), findsNothing);
      expect(find.byType(HistoryChart), findsNothing);

      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pumpWidget(harness(const HistoryScreen(), device,
          history: Stream.error(StateError('permission-denied'))));
      await tester.pumpAndSettle();
      expect(find.text(legacyNoHistoryMessage), findsOneWidget);
      expect(find.textContaining('History unavailable'), findsNothing);
    });
  });
}
