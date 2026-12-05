import 'dart:async';

import 'package:firebase_core/firebase_core.dart';
import 'package:flutter/material.dart';

import '../models/legacy_telemetry.dart';
import '../repositories/device_repository.dart';
import '../services/device_api_client.dart';

/// How long a mode request may stay unconfirmed before the UI says so.
const legacyModeConfirmTimeout = Duration(seconds: 15);

/// Plain-language reason for a failed control write.
String describeControlWriteError(Object error) {
  if (error is FirebaseException) {
    if (error.code == 'permission-denied') {
      return 'permission denied by the database rules';
    }
    return error.message ?? error.code;
  }
  if (error is DeviceApiException) {
    return error.code == 'owner_required'
        ? 'only the device owner can change the mode'
        : error.toString();
  }
  if (error is StateError) return error.message;
  return error.toString();
}

/// ECO / POWER / SMART mode buttons for the flashed legacy ESP1
/// (PURA_AIR_RTDB_CONTRACT.md §2-§3). A tap writes only the mode, via
/// [DeviceRepository.setLegacyMode]. The request counts as confirmed only when
/// the device reports the same mode in `state.mode`; it is never retried.
class LegacyModeControls extends StatefulWidget {
  final String deviceId;

  /// `state.mode` as mapped by [legacyModeLabel] (ECO/POWER/SMART/Unknown).
  final String reportedMode;
  final DeviceRepository repository;

  const LegacyModeControls({
    super.key,
    required this.deviceId,
    required this.reportedMode,
    required this.repository,
  });

  @override
  State<LegacyModeControls> createState() => _LegacyModeControlsState();
}

class _LegacyModeControlsState extends State<LegacyModeControls> {
  String? _requested;
  String? _confirmed;
  String? _error;
  bool _timedOut = false;
  Timer? _timer;

  @override
  void didUpdateWidget(LegacyModeControls oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.deviceId != widget.deviceId) {
      _reset();
      return;
    }
    _checkConfirmed();
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  void _reset() {
    _timer?.cancel();
    _timer = null;
    _requested = null;
    _confirmed = null;
    _error = null;
    _timedOut = false;
  }

  void _checkConfirmed() {
    final requested = _requested;
    if (requested != null && widget.reportedMode == requested) {
      _timer?.cancel();
      _timer = null;
      _requested = null;
      _timedOut = false;
      _confirmed = requested;
    }
  }

  Future<bool> _confirmPower() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Switch to POWER?'),
        content: const Text('POWER turns the fan ON and the mist ON.'),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            key: const Key('legacy-power-confirm'),
            onPressed: () => Navigator.of(context).pop(true),
            child: const Text('Switch to POWER'),
          ),
        ],
      ),
    );
    return ok == true;
  }

  Future<void> _send(String mode) async {
    if (!legacyCommandModes.contains(mode)) return; // never write other values
    if (mode == 'POWER' && !await _confirmPower()) return;
    if (!mounted) return;
    final deviceId = widget.deviceId;
    setState(() {
      _reset();
      _requested = mode;
      _timer = Timer(legacyModeConfirmTimeout, () {
        if (mounted && _requested == mode) setState(() => _timedOut = true);
      });
    });
    try {
      await widget.repository.setLegacyMode(deviceId: deviceId, mode: mode);
      if (!mounted || widget.deviceId != deviceId) return;
      setState(_checkConfirmed);
    } catch (error) {
      if (!mounted || widget.deviceId != deviceId || _requested != mode) {
        return;
      }
      setState(() {
        _reset();
        _error = 'Mode not sent: ${describeControlWriteError(error)}';
      });
    }
  }

  String? _status() {
    final requested = _requested;
    if (requested != null) {
      return _timedOut
          ? 'Not confirmed by device yet (requested $requested)'
          : 'Sending… ($requested)';
    }
    if (_confirmed != null) return 'Confirmed: device reports $_confirmed';
    return null;
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final sending = _requested != null && !_timedOut;
    final status = _status();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text('Mode', style: theme.textTheme.titleMedium),
        const SizedBox(height: 4),
        for (final mode in legacyCommandModes)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 4),
            child: Row(
              children: [
                SizedBox(
                  width: 104,
                  child: widget.reportedMode == mode
                      ? FilledButton(
                          key: Key('legacy-mode-$mode'),
                          onPressed: null,
                          child: Text(mode),
                        )
                      : OutlinedButton(
                          key: Key('legacy-mode-$mode'),
                          onPressed: sending ? null : () => _send(mode),
                          child: Text(mode),
                        ),
                ),
                const SizedBox(width: 12),
                Expanded(child: Text(legacyModeExplanations[mode]!)),
              ],
            ),
          ),
        if (status != null)
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: Text(status, key: const Key('legacy-mode-status')),
          ),
        if (_error != null)
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: Text(_error!,
                key: const Key('legacy-mode-error'),
                style: TextStyle(color: theme.colorScheme.error)),
          ),
        const SizedBox(height: 8),
        const Text(legacyNoRelayCommandMessage,
            key: Key('legacy-no-relay-command')),
      ],
    );
  }
}
