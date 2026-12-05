import 'package:flutter_test/flutter_test.dart';
import 'package:pura_air/data/models.dart';
import 'package:pura_air/data/rtdb/live.dart';

import 'fake_source.dart';

void main() {
  final t0 = DateTime(2026, 12, 4, 10);
  const mirror = {'name': 'Living room', 'role': 'owner'};

  (Snapshot, LiveInfo) map(
    LiveTracker tracker,
    DateTime now, {
    Map<String, dynamic>? state,
    Map<String, dynamic>? sensors,
    Map<String, dynamic>? forecast,
    Map<String, dynamic> m = mirror,
  }) => mapLive(
    deviceId: 'TEST-001',
    mirror: m,
    state: state,
    sensors: sensors,
    forecast: forecast,
    tracker: tracker,
    now: now,
  );

  /// A device seen uploading: counter changes twice (proven live).
  LiveTracker liveTracker(DateTime at, {int from = 100}) {
    final tr = LiveTracker();
    tr.observeSensors(
      sensorsNode(from),
      at.subtract(const Duration(seconds: 10)),
    );
    tr.observeSensors(
      sensorsNode(from + 1),
      at.subtract(const Duration(seconds: 5)),
    );
    tr.observeSensors(sensorsNode(from + 2), at);
    return tr;
  }

  group('freshness (receipt time)', () {
    test('checking until two changes, then fresh, then stale after 2 min', () {
      final tr = LiveTracker();
      tr.observeSensors(sensorsNode(100), t0);
      expect(
        map(tr, t0, state: stateNode()).$2.freshness,
        LiveFreshness.checking,
      );
      tr.observeSensors(sensorsNode(101), t0.add(const Duration(seconds: 5)));
      expect(tr.proven, isFalse);
      tr.observeSensors(sensorsNode(102), t0.add(const Duration(seconds: 10)));
      final (s, info) = map(
        tr,
        t0.add(const Duration(seconds: 15)),
        state: stateNode(),
      );
      expect(info.freshness, LiveFreshness.fresh);
      expect(s.online, isTrue);
      expect(s.lastSeen, t0.add(const Duration(seconds: 10)).toUtc());

      final late = t0.add(const Duration(seconds: 10 + 121));
      final (s2, info2) = map(tr, late, state: stateNode());
      expect(info2.freshness, LiveFreshness.stale);
      expect(s2.online, isFalse);
    });

    test('a value that never changes is stale after 2 min, never fresh', () {
      final tr = LiveTracker();
      tr.observeSensors(sensorsNode(100), t0);
      tr.observeSensors(sensorsNode(100), t0.add(const Duration(seconds: 60)));
      expect(
        tr.status(t0.add(const Duration(seconds: 119))),
        LiveFreshness.checking,
      );
      expect(
        tr.status(t0.add(const Duration(seconds: 121))),
        LiveFreshness.stale,
      );
    });
  });

  group('reboot zeros', () {
    test('PM zeros within 40 s of a reset are warm-up, not clean air', () {
      final tr = LiveTracker();
      // First sight of counter 1: the unit has just booted.
      tr.observeSensors(
        sensorsNode(1, pm25: 0, pm10: 0, co2: 0, temperature: 0, humidity: 0),
        t0,
      );
      final zeros = stateNode(
        pm25: 0,
        pm10: 0,
        co2: 0,
        temperature: 0,
        humidity: 0,
      );
      final (s, info) = map(
        tr,
        t0.add(const Duration(seconds: 10)),
        state: zeros,
      );
      expect(s.reading, isNull);
      expect(s.aqi, isNull);
      expect(info.field('pm25'), FieldStatus.warmingUp);
      expect(info.pmWarming, isTrue);
      expect(info.placeholder('co2'), 'Warming up');
    });

    test(
      'a field still zero 2 min after the reset asks for a sensor check',
      () {
        final tr = LiveTracker();
        tr.observeSensors(sensorsNode(1, co2: 0), t0);
        final (s, info) = map(
          tr,
          t0.add(const Duration(minutes: 3)),
          state: stateNode(co2: 0),
        );
        expect(info.field('co2'), FieldStatus.checkSensor);
        expect(info.placeholder('co2'), 'No reading, check sensor');
        expect(s.reading!.co2Ppm, isNull);
        expect(s.reading!.pm25, 35); // PM is past its 40 s warm-up
      },
    );

    test('a counter drop is a reboot', () {
      final tr = liveTracker(t0);
      tr.observeSensors(
        sensorsNode(1, pm25: 0, pm10: 0),
        t0.add(const Duration(seconds: 5)),
      );
      expect(tr.lastResetAt, t0.add(const Duration(seconds: 5)));
      final (_, info) = map(
        tr,
        t0.add(const Duration(seconds: 6)),
        state: stateNode(pm25: 0, pm10: 0),
      );
      expect(info.pmWarming, isTrue);
    });

    test('missing PM is missing, not zero', () {
      final (s, info) = map(liveTracker(t0), t0, state: {'mode': 'ECO'});
      expect(s.reading, isNull);
      expect(info.field('pm25'), FieldStatus.missing);
    });
  });

  test('mist marks PM while on and for 120 s after', () {
    final tr = liveTracker(t0);
    tr.observeState(stateNode(mist: true, mode: 'POWER'), t0);
    expect(map(tr, t0, state: stateNode(mist: true)).$2.mistAffectsPm, isTrue);
    final off = t0.add(const Duration(seconds: 30));
    tr.observeState(stateNode(mist: false), off);
    expect(tr.mistAffectsPm(off.add(const Duration(seconds: 120))), isTrue);
    expect(tr.mistAffectsPm(off.add(const Duration(seconds: 121))), isFalse);
    // The PM value itself is still shown (marked, not hidden).
    expect(map(tr, off, state: stateNode(mist: false)).$1.reading!.pm25, 35);
  });

  group('prediction', () {
    test('missing forecast: no forecast, no cause', () {
      final (s, info) = map(liveTracker(t0), t0, state: stateNode());
      expect(s.forecast, isNull);
      expect(s.cause, isNull);
      expect(info.prediction, isNull);
      expect(info.predictionFresh, isFalse);
    });

    test('fresh model forecast maps to 10 / 30 / 60 min points', () {
      final at = t0.subtract(const Duration(seconds: 20));
      final f = forecastNode(
        at,
        fc: {
          'p10_10': 30,
          'p50_10': 40,
          'p50_30': 64,
          'p90_30': 80,
          'p50_60': 70,
          'tta_min': 25,
        },
        cause: 'cooking',
        reason: 'pending: forecast 30 min: 64',
      );
      final (s, info) = map(
        liveTracker(t0),
        t0,
        state: stateNode(),
        forecast: f,
      );
      expect(info.predictionFresh, isTrue);
      final fc = s.forecast!;
      expect([for (final p in fc.points) p.horizonMin], [10, 30, 60]);
      expect(fc.points[0].pm25Low, 30);
      expect(fc.points[0].pm25High, 40); // no p90 at 10 min: band edge = median
      expect(fc.points[1].pm25High, 80);
      expect(fc.points[2].pm25Low, fc.points[2].pm25High);
      expect(fc.points[1].aqi, 113); // CPCB: 100 + 100 * (64 - 60) / 30
      expect(fc.threshold!.aqi, 100);
      expect(fc.threshold!.etaMin, 25);
      expect(fc.trend, Trend.rising);
      expect(s.cause!.label, CauseLabel.cooking);
      expect(s.cause!.uncertain, isFalse);
      expect(s.cause!.confidence, 0); // the payload carries no score
      expect(s.controls.reason, 'pending: forecast 30 min: 64');
    });

    test('fresh prediction without a sure cause shows "not sure"', () {
      final f = forecastNode(t0, fc: {'p50_10': 35});
      final (s, _) = map(liveTracker(t0), t0, state: stateNode(), forecast: f);
      expect(s.cause!.uncertain, isTrue);
      expect(s.forecast!.points.single.horizonMin, 10);
    });

    test('a prediction older than 90 s is offline', () {
      final f = forecastNode(
        t0.subtract(const Duration(seconds: 91)),
        fc: {'p50_10': 40},
      );
      final (s, info) = map(
        liveTracker(t0),
        t0,
        state: stateNode(),
        forecast: f,
      );
      expect(info.prediction, isNotNull);
      expect(info.predictionFresh, isFalse);
      expect(info.prediction!.offlineMinutesAt(t0), 1);
      expect(s.forecast, isNull);
      expect(s.cause, isNull);
      expect(s.controls.reason, isNull);
    });

    test('malformed fields are hidden, never zero', () {
      final p = parsePrediction({
        'calculated_at': t0.millisecondsSinceEpoch,
        'fc': {'p50_10': 'x', 'p50_30': -4},
        'cause': 'aliens',
        'tpf': {
          'pm25': {'s': 'BOGUS'},
        },
        'reason': 'ok',
      })!;
      expect(p.model, isNull);
      expect(p.cause, isNull);
      expect(p.tpf, isEmpty);
      expect(parsePrediction({'calculated_at': 12345, 'reason': 'x'}), isNull);
    });
  });

  test('mirror and state map to name, role and the device mode', () {
    final (s, info) = map(
      liveTracker(t0),
      t0,
      state: stateNode(mode: 'ECO', fan: true),
      m: const {'name': 'Bedroom', 'role': 'member'},
    );
    expect(s.name, 'Bedroom');
    expect(s.role, Role.member);
    expect(info.isOwner, isFalse);
    expect(s.controls.mode, ControlMode.eco);
    expect(s.controls.fan, isTrue);
    expect(info.deviceMode, 'ECO');
    // Indian AQI from PM, never the firmware's state.aqi.
    expect(s.aqi!.value, 60);
    final (_, unknown) = map(
      liveTracker(t0),
      t0,
      state: stateNode(mode: 'AUTO'),
    );
    expect(unknown.deviceMode, isNull);
  });
}
