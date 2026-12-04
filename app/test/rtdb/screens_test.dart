import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pura_air/data/auth_service.dart';
import 'package:pura_air/data/rtdb/live.dart';
import 'package:pura_air/main.dart';
import 'package:pura_air/state/auth_providers.dart';
import 'package:pura_air/state/providers.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'fake_source.dart';

late FakeLiveSource src;

Future<void> settle(WidgetTester tester, [int frames = 10]) async {
  for (var i = 0; i < frames; i++) {
    await tester.pump(const Duration(milliseconds: 100));
  }
}

Future<void> open(
  WidgetTester tester, {
  String role = 'owner',
  Map<String, dynamic>? state,
  Map<String, dynamic>? sensors,
  Map<String, dynamic>? forecast,
}) async {
  SharedPreferences.setMockInitialValues({});
  tester.view.physicalSize = const Size(800, 2600);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  src = FakeLiveSource();
  src.setMirror('owner-1', {
    'TEST-001': {'name': 'Living room', 'role': role},
  });
  src.setNode('devices/TEST-001/state', state ?? stateNode());
  src.setNode('devices/TEST-001/sensors', sensors ?? sensorsNode(100));
  if (forecast != null) src.setNode('devices/TEST-001/forecast', forecast);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        backendModeProvider.overrideWithValue(BackendMode.rtdb),
        liveSourceProvider.overrideWithValue(src),
        authServiceProvider.overrideWithValue(const NoAuthService()),
        localNotifierProvider.overrideWithValue(FakeNotifier()),
      ],
      child: const PuraAirApp(),
    ),
  );
  await settle(tester);
}

Future<void> close(WidgetTester tester) async {
  await tester.pumpWidget(const SizedBox());
  await tester.pump(const Duration(seconds: 1));
}

Future<void> tab(WidgetTester tester, String name) async {
  await tester.tap(find.bySemanticsLabel(name).last);
  await settle(tester, 6);
}

Finder textContaining(String s) => find.textContaining(s, findRichText: true);

void main() {
  testWidgets('home: Indian AQI, receipt-time freshness, prediction status', (
    tester,
  ) async {
    await open(
      tester,
      forecast: forecastNode(
        DateTime.now().subtract(const Duration(minutes: 5)),
      ),
    );
    expect(find.text('60'), findsWidgets); // CPCB from PM, not state.aqi 999
    expect(textContaining('Satisfactory'), findsWidgets);
    expect(find.byKey(const Key('rtdb-freshness')), findsOneWidget);
    expect(textContaining('Checking: waiting for the device'), findsOneWidget);
    expect(
      find.text('Checking'),
      findsOneWidget,
    ); // top pill, not 'Device offline'
    expect(
      textContaining('Prediction offline (last update 5m ago)'),
      findsOneWidget,
    );
    expect(find.text(legacyTimeNote), findsOneWidget);
    expect(tester.takeException(), isNull);
    await close(tester);
  });

  testWidgets('home: reboot zeros show Warming up, not clean air', (
    tester,
  ) async {
    await open(
      tester,
      state: stateNode(pm25: 0, pm10: 0, co2: 0, temperature: 0, humidity: 0),
      sensors: sensorsNode(
        1,
        pm25: 0,
        pm10: 0,
        co2: 0,
        temperature: 0,
        humidity: 0,
      ),
    );
    expect(find.text('Warming up'), findsOneWidget);
    expect(find.text('0'), findsNothing);
    await close(tester);
  });

  testWidgets('home: mist marks PM', (tester) async {
    await open(tester, state: stateNode(mist: true, mode: 'POWER'));
    expect(find.byKey(const Key('rtdb-mist')), findsOneWidget);
    expect(find.text('Affected by mist'), findsOneWidget);
    await close(tester);
  });

  testWidgets('forecast: model forecast and cause when fresh', (tester) async {
    await open(
      tester,
      forecast: forecastNode(
        DateTime.now(),
        fc: {
          'p10_10': 33,
          'p50_10': 40,
          'p50_30': 64,
          'p90_30': 80,
          'p50_60': 70,
          'tta_min': 25,
        },
        cause: 'cooking',
        reason: 'pending: forecast 30 min: 64',
      ),
    );
    expect(
      textContaining(
        'Prediction live (TPF + model): pending: forecast 30 min: 64',
      ),
      findsOneWidget,
    );
    await tab(tester, 'Forecast');
    expect(find.text('Likely to rise'), findsOneWidget);
    expect(
      textContaining('PM2.5 may be 64 to 80 in 30 minutes.'),
      findsOneWidget,
    );
    expect(textContaining('DALTON'), findsOneWidget);
    expect(find.text('Cooking'), findsWidgets);
    expect(tester.takeException(), isNull);
    await close(tester);
  });

  testWidgets('prediction offline age reads in hours and days', (tester) async {
    await open(
      tester,
      forecast: forecastNode(
        DateTime.now().subtract(const Duration(hours: 50)),
      ),
    );
    expect(
      textContaining('Prediction offline (last update 2d 2h ago)'),
      findsOneWidget,
    );
    await close(tester);
  });

  testWidgets('forecast: no prediction yet', (tester) async {
    await open(tester);
    await tab(tester, 'Forecast');
    expect(find.text('No prediction yet'), findsOneWidget);
    expect(find.text('Past air'), findsOneWidget);
    await close(tester);
  });

  testWidgets('control: ECO / POWER / SMART only, sent, then confirmed', (
    tester,
  ) async {
    await open(tester);
    await tab(tester, 'Control');
    expect(find.text('Manual'), findsNothing);
    expect(find.byType(Switch), findsNothing);
    expect(find.byKey(const Key('rtdb-stream-note')), findsOneWidget);
    expect(find.byKey(const Key('rtdb-no-manual')), findsOneWidget);

    await tester.tap(find.text('Eco'));
    await settle(tester, 3);
    expect(src.updates.single.$1, 'devices/TEST-001/controls');
    expect(src.updates.single.$2, {
      'mode': 'ECO',
      'source': 'app',
      'updated_at': serverTs,
    });
    expect(
      find.text('Sent. Waiting for the device to report ECO'),
      findsOneWidget,
    );

    await tester.pump(const Duration(seconds: 16));
    expect(
      find.text('Not confirmed by device yet (requested ECO)'),
      findsOneWidget,
    );

    src.setNode('devices/TEST-001/state', stateNode(mode: 'ECO', fan: true));
    await settle(tester, 3);
    expect(find.text('Confirmed: device reports ECO'), findsOneWidget);
    await close(tester);
  });

  testWidgets('control: POWER asks first', (tester) async {
    await open(tester);
    await tab(tester, 'Control');
    await tester.tap(find.text('Power'));
    await settle(tester, 3);
    expect(find.text('Switch to POWER?'), findsOneWidget);
    await tester.tap(find.text('Cancel'));
    await settle(tester, 3);
    expect(src.updates, isEmpty);
    await tester.tap(find.text('Power'));
    await settle(tester, 3);
    await tester.tap(find.text('Switch to POWER'));
    await settle(tester, 3);
    expect(src.updates.single.$2['mode'], 'POWER');
    await close(tester);
  });

  testWidgets('control: shared members are read-only', (tester) async {
    await open(tester, role: 'member');
    await tab(tester, 'Control');
    expect(find.byKey(const Key('rtdb-readonly')), findsOneWidget);
    await tester.tap(find.text('Eco'));
    await settle(tester, 3);
    expect(src.updates, isEmpty);
    await close(tester);
  });

  testWidgets('devices: add and manage hidden with the reason', (tester) async {
    await open(tester);
    await tab(tester, 'Devices');
    expect(find.text(manageHiddenNote), findsOneWidget);
    expect(find.bySemanticsLabel(RegExp('More options')), findsNothing);
    expect(
      find.text('Device offline'),
      findsNothing,
    ); // no offline alert in rtdb
    expect(tester.takeException(), isNull);
    await close(tester);
  });
}
