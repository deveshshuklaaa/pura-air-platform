import '../models/device.dart';
import 'device_repository.dart';

/// Missing Firebase must never be replaced with apparently live mock readings.
class UnavailableDeviceRepository implements DeviceRepository {
  Exception _error() => Exception(
      'Firebase telemetry is unavailable. Check configuration and connection.');
  Future<T> _unavailable<T>() => Future<T>.error(_error());
  @override
  Stream<List<Device>> watchDevices() => Stream<List<Device>>.error(_error());
  @override
  Future<void> updateControls(
          {required String deviceId,
          required bool manual,
          required int fanLevel,
          required bool mist}) =>
      _unavailable<void>();
  @override
  Future<void> setLegacyMode(
          {required String deviceId, required String mode}) =>
      _unavailable<void>();
  @override
  Future<bool> validateDeviceId(String deviceId) => _unavailable<bool>();
  @override
  Future<void> addDevice({required String deviceId, required String name}) =>
      _unavailable<void>();
  @override
  Future<void> addDeviceWithPairingCode(
          {required String pairingCode, required String name}) =>
      _unavailable<void>();
  @override
  Future<String> createPairingCode({required String deviceId}) =>
      _unavailable<String>();
  @override
  Future<void> renameDevice({required String deviceId, required String name}) =>
      _unavailable<void>();
  @override
  Future<void> removeDevice({required String deviceId}) => _unavailable<void>();
}
