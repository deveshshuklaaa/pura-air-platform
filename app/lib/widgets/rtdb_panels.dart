/// Panels shown only in BACKEND=rtdb: liveness (receipt time), warm-up, mist
/// and prediction status, and the mode command confirmation line.
library;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../data/rtdb/alerts.dart';
import '../data/rtdb/live.dart';
import '../design/glass.dart';
import '../design/tokens.dart';
import '../state/rtdb_providers.dart';
import 'common.dart';

/// One-line freshness text from receipt-time liveness.
String freshnessText(LiveInfo info, DateTime now) => switch (info.freshness) {
  LiveFreshness.checking =>
    'Checking: waiting for the device to send a new reading',
  LiveFreshness.stale =>
    info.lastChangeAt == null
        ? 'Stale / offline: no new reading from the device'
        : 'Stale / offline: last new reading '
              '${formatAge(now.difference(info.lastChangeAt!))} ago',
  LiveFreshness.fresh =>
    'Updated ${formatAge(now.difference(info.lastChangeAt!))} ago '
        '(phone receipt time)',
};

/// "45m", "3h 5m" or "2d 1h" since the prediction was calculated.
String offlineAge(LivePrediction p, DateTime now) {
  final m = p.offlineMinutesAt(now);
  if (m < 120) return '${m}m';
  if (m < 2880) return '${m ~/ 60}h ${m % 60}m';
  return '${m ~/ 1440}d ${(m % 1440) ~/ 60}h';
}

/// Prediction status line: live (with the service's reason) or offline.
String predictionText(LiveInfo info, DateTime now) {
  final p = info.prediction;
  if (p == null) {
    return 'No prediction yet: the prediction service is not writing.';
  }
  if (!info.predictionFresh) {
    return 'Prediction offline (last update ${offlineAge(p, now)} ago)';
  }
  final model = p.model == null ? 'model unavailable, TPF only' : 'TPF + model';
  return 'Prediction live ($model)${p.reason == null ? '' : ': ${p.reason}'}';
}

/// Alert lines for parameters that are APPROACHING or EXCEEDED.
List<String> predictionAlerts(LiveInfo info) {
  final p = info.prediction;
  if (p == null || !info.predictionFresh) return const [];
  return [
    for (final e in p.tpf.entries)
      if (e.value.status == 'APPROACHING' || e.value.status == 'EXCEEDED')
        alertText(e.key, e.value),
    if (p.alerts.any((a) => a.toLowerCase().contains('ventilate')))
      'CO₂ alert: ventilate the room.',
  ];
}

class LiveStatusPanel extends ConsumerWidget {
  const LiveStatusPanel({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final info = ref.watch(selectedLiveProvider);
    if (info == null) return const SizedBox.shrink();
    final now = DateTime.now();
    final alerts = predictionAlerts(info);
    final type = context.type;
    return Semantics(
      container: true,
      child: Glass(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              freshnessText(info, now),
              key: const Key('rtdb-freshness'),
              style: type.titleMedium,
            ),
            if (info.mistAffectsPm) ...[
              const SizedBox(height: Gap.xs),
              Text(
                mistPmNote,
                key: const Key('rtdb-mist'),
                style: type.bodyMedium,
              ),
            ],
            const SizedBox(height: Gap.s),
            Text(
              predictionText(info, now),
              key: const Key('rtdb-prediction'),
              style: type.bodyMedium,
            ),
            for (final a in alerts) ...[
              const SizedBox(height: Gap.xs),
              Text(a, style: type.labelLarge),
            ],
            const SizedBox(height: Gap.s),
            Text(legacyTimeNote, style: type.bodySmall),
          ],
        ),
      ),
    );
  }
}

/// Forecast tab when there is no fresh model forecast.
class PredictionUnavailableBox extends ConsumerWidget {
  const PredictionUnavailableBox({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final info = ref.watch(selectedLiveProvider);
    final now = DateTime.now();
    final p = info?.prediction;
    if (p != null && info!.predictionFresh) {
      return StateBox(
        title: 'Model forecast unavailable',
        body:
            '${predictionText(info, now)}. The model needs a few minutes of '
            'clean readings before it forecasts.',
      );
    }
    return StateBox(
      title: p == null ? 'No prediction yet' : 'Prediction offline',
      body: p == null
          ? 'The prediction service writes a forecast every 30 s while it runs '
                'on the laptop. None has been received.'
          : 'Last update ${offlineAge(p, now)} ago. A forecast is shown '
                'only when it is under 90 s old.',
    );
  }
}

/// The mode command's progress for the selected device.
class ModeStatusLine extends ConsumerWidget {
  const ModeStatusLine({super.key, required this.deviceId});
  final String deviceId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final r = ref.watch(modeRequestsProvider)[deviceId];
    if (r == null) return const SizedBox.shrink();
    return Semantics(
      liveRegion: true,
      child: Text(
        r.text,
        key: const Key('rtdb-mode-status'),
        style: context.type.labelLarge,
      ),
    );
  }
}
