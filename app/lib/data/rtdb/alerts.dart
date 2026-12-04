/// Local prediction alerts for the rtdb backend: a port of the root app's
/// LegacyPredictionAlertTracker (15-minute de-duplication per parameter and
/// state) plus a flutter_local_notifications sender.
library;

import 'package:flutter/foundation.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';

import 'live.dart';

/// De-duplication window per device / parameter / state.
const alertDedupWindow = Duration(minutes: 15);

/// PM action levels of the prediction service (tpf-profiles.json, home), on
/// the CPCB Satisfactory / Moderately polluted boundary.
const pmActionLevels = {'pm25': 60, 'pm10': 100};
const pmAlertCategory = 'Moderately polluted';

String paramLabel(String p) => switch (p) {
  'pm25' => 'PM2.5',
  'pm10' => 'PM10',
  'co2' => 'CO₂',
  _ => p.toUpperCase(),
};

/// Alert text for an APPROACHING or EXCEEDED parameter.
String alertText(String param, TpfParam e) {
  final label = paramLabel(param);
  final mins = e.etaMinutes;
  final level = pmActionLevels[param];
  if (level != null) {
    return e.status == 'EXCEEDED'
        ? '$label: $pmAlertCategory (above $level µg/m³)'
        : (mins != null
              ? '$label reaches $pmAlertCategory in ~$mins min'
              : '$label approaching $pmAlertCategory');
  }
  return e.status == 'EXCEEDED'
      ? '$label: above limit'
      : (mins != null
            ? '$label reaches limit in ~$mins min'
            : '$label approaching limit');
}

typedef AlertSender = Future<void> Function({
  required int id,
  required String deviceId,
  required String title,
  required String body,
});

class AlertTracker {
  AlertTracker({required this.send, this.dedupWindow = alertDedupWindow});
  final AlertSender send;
  final Duration dedupWindow;

  final Map<String, String> _lastStatus = {};
  final Map<String, bool> _lastVentilate = {};
  final Map<String, DateTime> _lastSentAt = {};

  static int _id(String key) => key.hashCode & 0x7fffffff;

  bool _canSend(String key, DateTime now) {
    final prev = _lastSentAt[key];
    return prev == null || now.difference(prev) >= dedupWindow;
  }

  /// [approaching] false skips APPROACHING (forecast) alerts.
  Future<void> process({
    required String deviceId,
    required String deviceName,
    required LivePrediction? prediction,
    required DateTime now,
    bool approaching = true,
  }) async {
    if (prediction == null || !prediction.isFreshAt(now)) return;
    for (final param in const ['pm25', 'pm10', 'co2']) {
      final e = prediction.tpf[param];
      if (e == null) continue;
      final key = '$deviceId:$param';
      final prev = _lastStatus[key];
      _lastStatus[key] = e.status;
      final alerting =
          e.status == 'EXCEEDED' || (approaching && e.status == 'APPROACHING');
      if (alerting && prev != e.status) {
        final dedup = '$deviceId:$param:${e.status}';
        if (_canSend(dedup, now)) {
          _lastSentAt[dedup] = now;
          await send(
            id: _id(dedup),
            deviceId: deviceId,
            title:
                '$deviceName: ${paramLabel(param)} ${e.status.toLowerCase()}',
            body: alertText(param, e),
          );
        }
      }
    }
    final ventilate = prediction.alerts.any(
      (c) => c.toLowerCase().contains('ventilate'),
    );
    final prevVentilate = _lastVentilate[deviceId] ?? false;
    _lastVentilate[deviceId] = ventilate;
    if (ventilate && !prevVentilate) {
      final dedup = '$deviceId:ventilate';
      if (_canSend(dedup, now)) {
        _lastSentAt[dedup] = now;
        await send(
          id: _id(dedup),
          deviceId: deviceId,
          title: '$deviceName: ventilate the room',
          body: 'CO₂ alert: ventilate the room.',
        );
      }
    }
  }
}

/// Shows alerts as Android notifications. Every failure is logged and
/// swallowed: an alert must never break the live data path.
class LocalNotifier {
  LocalNotifier([FlutterLocalNotificationsPlugin? plugin])
    : _plugin = plugin ?? FlutterLocalNotificationsPlugin();
  final FlutterLocalNotificationsPlugin _plugin;
  Future<bool>? _ready;

  static const _channel = AndroidNotificationDetails(
    'pura_air_alerts',
    'Air alerts',
    channelDescription: 'Prediction alerts from your Pura Air unit',
    importance: Importance.high,
    priority: Priority.high,
  );

  Future<bool> _init() => _ready ??= () async {
    try {
      await _plugin.initialize(
        settings: const InitializationSettings(
          android: AndroidInitializationSettings('@mipmap/ic_launcher'),
        ),
      );
      return true;
    } catch (e) {
      debugPrint('Notifications unavailable: $e');
      return false;
    }
  }();

  /// Asks for the Android 13+ notification permission (first time only).
  Future<void> requestPermission() async {
    if (!await _init()) return;
    try {
      await _plugin
          .resolvePlatformSpecificImplementation<
            AndroidFlutterLocalNotificationsPlugin
          >()
          ?.requestNotificationsPermission();
    } catch (e) {
      debugPrint('Notification permission request failed: $e');
    }
  }

  Future<void> show({
    required int id,
    required String title,
    required String body,
  }) async {
    if (!await _init()) return;
    try {
      await _plugin.show(
        id: id,
        title: title,
        body: body,
        notificationDetails: const NotificationDetails(android: _channel),
      );
    } catch (e) {
      debugPrint('Notification failed: $e');
    }
  }
}
