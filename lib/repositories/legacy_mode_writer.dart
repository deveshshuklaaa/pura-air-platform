import 'package:firebase_database/firebase_database.dart';

import '../models/legacy_telemetry.dart';

/// The only RTDB write the legacy (flashed ESP1) control path may perform.
/// Deliberately exposes `update` (merge) and nothing else: the legacy
/// `controls` node must never be replaced with `set()`
/// (docs/development/PURA_AIR_RTDB_CONTRACT.md §2, §6).
abstract class RtdbUpdater {
  Future<void> update(String path, Map<String, Object?> value);
}

class FirebaseRtdbUpdater implements RtdbUpdater {
  final FirebaseDatabase _database;
  FirebaseRtdbUpdater(this._database);

  @override
  Future<void> update(String path, Map<String, Object?> value) =>
      _database.ref(path).update(value);
}

/// Payload for a legacy mode command: exactly the three children the
/// production rules accept. Throws [ArgumentError] for any other mode, so no
/// write can be built for it.
Map<String, Object?> legacyModeCommand(String mode) {
  if (!legacyCommandModes.contains(mode)) {
    throw ArgumentError.value(mode, 'mode', 'must be ECO, POWER or SMART');
  }
  return {
    'mode': mode,
    'source': 'app',
    'updated_at': ServerValue.timestamp,
  };
}

final _deviceIdPattern = RegExp(r'^[A-Za-z0-9_-]{1,128}$'); // backend identifier()

/// Writes `devices/<deviceId>/controls` with `update()` only.
Future<void> writeLegacyMode(
    RtdbUpdater rtdb, String deviceId, String mode) async {
  if (!_deviceIdPattern.hasMatch(deviceId)) {
    throw ArgumentError.value(deviceId, 'deviceId', 'invalid device id');
  }
  final payload = legacyModeCommand(mode);
  await rtdb.update('devices/$deviceId/controls', payload);
}
