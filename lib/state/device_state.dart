import 'package:firebase_core/firebase_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../models/device.dart';
import '../models/history_bucket.dart';
import '../models/legacy_telemetry.dart';
import '../models/telemetry_reading.dart';
import '../repositories/device_repository.dart';
import '../repositories/firestore_device_repository.dart';
import '../repositories/unavailable_device_repository.dart';
import '../services/notification_service.dart';

final useFirebaseProvider = Provider<bool>((ref) {
  return Firebase.apps.isNotEmpty;
});

final deviceRepositoryProvider = Provider<DeviceRepository>((ref) {
  final useFirebase = ref.watch(useFirebaseProvider);
  return useFirebase
      ? FirestoreDeviceRepository()
      : UnavailableDeviceRepository();
});

final devicesStreamProvider = StreamProvider<List<Device>>((ref) {
  final repo = ref.watch(deviceRepositoryProvider);
  return repo.watchDevices();
});

final selectedDeviceIdProvider = StateProvider<String?>((ref) => null);

final selectedDeviceProvider = Provider<Device?>((ref) {
  final devicesAsync = ref.watch(devicesStreamProvider);
  final selectedId = ref.watch(selectedDeviceIdProvider);

  return devicesAsync.maybeWhen(
    data: (devices) {
      if (devices.isEmpty) return null;
      return devices.firstWhere(
        (device) => device.deviceId == selectedId,
        orElse: () => devices.first,
      );
    },
    orElse: () => null,
  );
});

final selectedDeviceHistoryProvider =
    StreamProvider<List<TelemetryReading>>((ref) {
  final device = ref.watch(selectedDeviceProvider);
  final repo = ref.watch(deviceRepositoryProvider);
  if (device == null) return Stream.value(<TelemetryReading>[]);
  if (repo is! FirestoreDeviceRepository) {
    return Stream.value(<TelemetryReading>[]);
  }
  return repo.watchHistory(device.deviceId);
});

/// Legacy devices: 1-minute history buckets (newest 24 h of minutes).
final selectedDeviceHistoryBucketsProvider =
    StreamProvider<List<HistoryBucket>>((ref) {
  final device = ref.watch(selectedDeviceProvider);
  final repo = ref.watch(deviceRepositoryProvider);
  if (device == null || repo is! FirestoreDeviceRepository) {
    return Stream.value(<HistoryBucket>[]);
  }
  return repo.watchHistoryBuckets(device.deviceId);
});

/// Legacy history screen: selected range (1 h / 6 h / 24 h) and CPCB band
/// shading toggle.
final legacyHistoryRangeProvider =
    StateProvider<Duration>((ref) => const Duration(hours: 1));
final legacyHistoryBandsProvider = StateProvider<bool>((ref) => true);

final legacyAlertSenderProvider = Provider<LegacyAlertSender>((ref) {
  return NotificationService.showAlert;
});
