import '../models/device.dart';

abstract class DeviceRepository {
  Stream<List<Device>> watchDevices();

  Future<void> updateControls({
    required String deviceId,
    required bool manual,
    required int fanLevel,
    required bool mist,
  });

  /// Legacy (flashed ESP1) devices only: request [mode] (ECO, POWER or SMART)
  /// by merging `{mode, source: "app", updated_at}` into
  /// `devices/<id>/controls`. Never used for telemetry v2 devices.
  Future<void> setLegacyMode({
    required String deviceId,
    required String mode,
  });

  Future<bool> validateDeviceId(String deviceId);

  Future<void> addDevice({
    required String deviceId,
    required String name,
  });

  Future<void> addDeviceWithPairingCode({
    required String pairingCode,
    required String name,
  });

  Future<String> createPairingCode({
    required String deviceId,
  });

  Future<void> renameDevice({
    required String deviceId,
    required String name,
  });

  Future<void> removeDevice({
    required String deviceId,
  });
}
