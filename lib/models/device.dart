import 'device_snapshot.dart';
import 'legacy_telemetry.dart';

class Device {
  final String deviceId;
  final String name;
  final bool online;
  final DateTime lastSeen;
  final DeviceSnapshot snapshot;
  final String role;
  bool get canControl => role == 'owner';

  /// Legacy firmware only: liveness not yet proven (neither online nor
  /// offline). Always false for telemetry v2 devices.
  bool get checking => snapshot.legacyFreshness == LegacyFreshness.checking;

  String get statusLabel =>
      checking ? 'Checking' : (online ? 'Online' : 'Offline');

  const Device({
    required this.deviceId,
    required this.name,
    required this.online,
    required this.lastSeen,
    required this.snapshot,
    this.role = 'shared',
  });
}
