import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../models/device_snapshot.dart';
import '../models/legacy_telemetry.dart';
import '../state/device_state.dart';
import '../repositories/device_repository.dart';
import '../widgets/control_panel.dart';
import '../widgets/legacy_mode_controls.dart';
import '../widgets/section_header.dart';

class ControlPanelScreen extends ConsumerStatefulWidget {
  const ControlPanelScreen({super.key});

  @override
  ConsumerState<ControlPanelScreen> createState() => _ControlPanelScreenState();
}

class _ControlPanelScreenState extends ConsumerState<ControlPanelScreen> {
  bool _manual = false;
  int _fanLevel = 2;
  bool _mist = false;
  String? _lastDeviceId;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _syncFromDevice();
  }

  @override
  Widget build(BuildContext context) {
    final device = ref.watch(selectedDeviceProvider);
    final repo = ref.watch(deviceRepositoryProvider);
    if (device == null) {
      return const Center(child: Text('No device selected.'));
    }
    if (device.snapshot.isLegacy) {
      // Flashed legacy ESP1 (PURA_AIR_RTDB_CONTRACT.md): mode-only commands via
      // setLegacyMode; the v2 ControlPanel (fan level, mist toggle) is never
      // built. Forget the synced device so a later telemetry v2 snapshot
      // re-syncs the v2 control values before rendering.
      _lastDeviceId = null;
      return ListView(padding: const EdgeInsets.all(16), children: [
        LegacyUnitState(snapshot: device.snapshot, padded: false),
        const SizedBox(height: 8),
        if (device.canControl)
          LegacyModeControls(
            deviceId: device.deviceId,
            reportedMode: device.snapshot.legacyMode ?? 'Unknown',
            repository: repo,
          )
        else
          const Text(legacySharedReadOnlyMessage,
              key: Key('legacy-shared-read-only')),
      ]);
    }
    if (!device.canControl) {
      return const Center(
          child: Text(
              'Shared access is read-only. Only the owner can control this device.'));
    }
    if (device.deviceId != _lastDeviceId) {
      _syncFromDevice();
    }

    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        const SectionHeader(
          title: 'Control Panel',
          subtitle: 'Manual controls override auto logic',
        ),
        ControlPanel(
          mode: _manual ? 'MANUAL' : 'AUTO',
          fanLevel: _fanLevel,
          mist: _mist,
          onModeChanged: (value) {
            setState(() => _manual = value);
            _persistControls(repo, device.deviceId);
          },
          onFanChanged: (value) => setState(() => _fanLevel = value.round()),
          onFanChangeEnd: (_) => _persistControls(repo, device.deviceId),
          onMistChanged: (value) {
            setState(() => _mist = value);
            _persistControls(repo, device.deviceId);
          },
        ),
      ],
    );
  }

  Future<void> _persistControls(DeviceRepository repo, String deviceId) async {
    // Defence in depth: never write v2 controls for legacy firmware.
    final current = ref.read(selectedDeviceProvider);
    if (current?.deviceId == deviceId && current!.snapshot.isLegacy) return;
    try {
      await repo.updateControls(
        deviceId: deviceId,
        manual: _manual,
        fanLevel: _fanLevel,
        mist: _mist,
      );
    } catch (_) {
      if (!mounted) return;
      setState(_syncFromDevice);
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
            content: Text(
                'Control request was rejected or unavailable. Please refresh and try again.')),
      );
    }
  }

  void _syncFromDevice() {
    final device = ref.read(selectedDeviceProvider);
    if (device == null || device.snapshot.isLegacy) return;
    _lastDeviceId = device.deviceId;
    _manual = device.snapshot.mode == 'MANUAL';
    _fanLevel = device.snapshot.fanLevel;
    _mist = device.snapshot.mist;
  }
}

/// Read-only state of a legacy ESP1 unit, as reported by its firmware.
/// Contains no interactive control. Used by the Control tab and the legacy
/// dashboard. Fan/mist are ESP1's last commanded relay states, not an
/// electrical confirmation.
class LegacyUnitState extends StatelessWidget {
  final DeviceSnapshot snapshot;
  final bool padded;

  /// Optional line under the header (the dashboard points to the Control tab).
  final String? note;
  const LegacyUnitState(
      {super.key, required this.snapshot, this.padded = true, this.note});

  @override
  Widget build(BuildContext context) {
    final s = snapshot;
    final rows = [
      ('Mode', s.legacyMode ?? 'Unknown', 'legacy-mode'),
      ('Fan (as last commanded)', legacySwitchLabel(s.legacyFan), 'legacy-fan'),
      (
        'Mist (as last commanded)',
        legacySwitchLabel(s.legacyMist),
        'legacy-mist'
      ),
    ];
    final content = Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const SectionHeader(
          title: 'Unit state',
          subtitle: 'Reported by the unit (read-only)',
        ),
        if (note != null) Text(note!, key: const Key('legacy-unit-note')),
        for (final (label, value, key) in rows)
          ListTile(
            dense: true,
            contentPadding: EdgeInsets.zero,
            title: Text(label),
            trailing: Text(value, key: Key(key)),
          ),
      ],
    );
    return padded
        ? ListView(padding: const EdgeInsets.all(16), children: [content])
        : content;
  }
}
