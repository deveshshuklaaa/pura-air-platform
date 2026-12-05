/// State for BACKEND=rtdb only: live info per device and mode-command
/// confirmation (Sending / Confirmed / Not confirmed by device yet).
library;

import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../data/models.dart';
import '../data/rtdb/live.dart';
import '../data/rtdb/rtdb_air_repository.dart';
import 'providers.dart';

final isRtdbProvider = Provider<bool>(
  (ref) => ref.watch(backendModeProvider) == BackendMode.rtdb,
);

final liveInfoMapProvider = StreamProvider<Map<String, LiveInfo>>((ref) {
  final repo = ref.watch(airRepositoryProvider);
  return repo is RtdbAirRepository
      ? repo.watchLive()
      : Stream.value(const <String, LiveInfo>{});
});

/// Live info for the selected device; null outside rtdb or before data.
final selectedLiveProvider = Provider<LiveInfo?>((ref) {
  final id = ref.watch(selectedSnapshotProvider.select((s) => s?.deviceId));
  if (id == null) return null;
  return ref.watch(liveInfoMapProvider).value?[id];
});

enum ModeRequestPhase { sending, waiting, confirmed, notConfirmed, failed }

class ModeRequest {
  const ModeRequest(this.mode, this.phase);
  final ControlMode mode;
  final ModeRequestPhase phase;

  String get text {
    final m = mode.wire;
    return switch (phase) {
      ModeRequestPhase.sending => 'Sending… ($m)',
      ModeRequestPhase.waiting => 'Sent. Waiting for the device to report $m',
      ModeRequestPhase.confirmed => 'Confirmed: device reports $m',
      ModeRequestPhase.notConfirmed =>
        'Not confirmed by device yet (requested $m)',
      ModeRequestPhase.failed => 'Not sent ($m)',
    };
  }
}

/// How long the device has to report the requested mode in state.mode.
const modeConfirmTimeout = Duration(seconds: 15);

class ModeRequests extends Notifier<Map<String, ModeRequest>> {
  final Map<String, Timer> _timers = {};

  @override
  Map<String, ModeRequest> build() {
    ref.watch(airRepositoryProvider);
    ref.onDispose(_cancelAll);
    ref.listen(liveInfoMapProvider, (_, next) {
      final live = next.value;
      if (live == null) return;
      for (final e in state.entries) {
        final p = e.value.phase;
        if ((p == ModeRequestPhase.waiting ||
                p == ModeRequestPhase.notConfirmed) &&
            live[e.key]?.deviceMode == e.value.mode.wire) {
          _set(e.key, ModeRequest(e.value.mode, ModeRequestPhase.confirmed));
        }
      }
    });
    return {};
  }

  void _cancelAll() {
    for (final t in _timers.values) {
      t.cancel();
    }
    _timers.clear();
  }

  void _set(String id, ModeRequest r) {
    if (r.phase != ModeRequestPhase.waiting) _timers.remove(id)?.cancel();
    state = {...state, id: r};
  }

  /// Sends a mode command and tracks the device's confirmation.
  Future<void> request(String id, ControlMode mode) async {
    _set(id, ModeRequest(mode, ModeRequestPhase.sending));
    final ok = await ref
        .read(controlActionsProvider.notifier)
        .setControls(id, mode: mode);
    if (!ref.mounted || state[id]?.mode != mode) return;
    if (!ok) {
      _set(id, ModeRequest(mode, ModeRequestPhase.failed));
      return;
    }
    final reported = ref.read(liveInfoMapProvider).value?[id]?.deviceMode;
    if (reported == mode.wire) {
      _set(id, ModeRequest(mode, ModeRequestPhase.confirmed));
      return;
    }
    _set(id, ModeRequest(mode, ModeRequestPhase.waiting));
    _timers[id]?.cancel();
    _timers[id] = Timer(modeConfirmTimeout, () {
      _timers.remove(id);
      if (!ref.mounted) return;
      final cur = state[id];
      if (cur != null &&
          cur.mode == mode &&
          cur.phase == ModeRequestPhase.waiting) {
        _set(id, ModeRequest(mode, ModeRequestPhase.notConfirmed));
      }
    });
  }
}

final modeRequestsProvider =
    NotifierProvider<ModeRequests, Map<String, ModeRequest>>(ModeRequests.new);
