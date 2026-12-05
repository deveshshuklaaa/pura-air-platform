import 'package:fl_chart/fl_chart.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../models/history_bucket.dart';
import '../state/device_state.dart';
import '../utils/cpcb_aqi.dart';

/// Shown when a legacy device has no history documents at all.
const legacyHistoryEmptyMessage =
    'No history yet: history is recorded while the prediction service runs';

/// Prediction-service action levels (tpf-profiles.json, home profile).
const legacyHistoryActionLevels = {'pm25': 60.0, 'pm10': 100.0};

/// CPCB concentration bands (µg/m³) for optional shading, upper edges.
const _cpcbBandEdges = {
  'pm25': [30.0, 60.0, 90.0, 120.0, 250.0, double.infinity],
  'pm10': [50.0, 100.0, 250.0, 350.0, 430.0, double.infinity],
};

const legacyHistoryRanges = {
  '1 h': Duration(hours: 1),
  '6 h': Duration(hours: 6),
  '24 h': Duration(hours: 24),
};

String _hhmm(DateTime t) {
  final l = t.toLocal();
  return '${l.hour.toString().padLeft(2, '0')}:${l.minute.toString().padLeft(2, '0')}';
}

/// A line chart of one metric over [windowStart, windowEnd]. Minutes with no
/// bucket break the line (no invented values).
class LegacyHistoryChart extends StatelessWidget {
  final String label, metric, unit;
  final List<HistoryBucket> buckets;
  final DateTime windowStart, windowEnd;
  final Color color;
  final bool bands;

  const LegacyHistoryChart(
      {super.key,
      required this.label,
      required this.metric,
      required this.unit,
      required this.buckets,
      required this.windowStart,
      required this.windowEnd,
      required this.color,
      this.bands = false});

  double? get actionLevel => legacyHistoryActionLevels[metric];

  /// Line segments as chart spots: x = minutes since [windowStart]; a gap of
  /// more than 2 minutes between buckets inserts a break.
  List<FlSpot> spots() {
    final out = <FlSpot>[];
    DateTime? previous;
    for (final b in buckets) {
      final v = b.value(metric);
      if (v == null) {
        previous = null;
        continue;
      }
      if (previous != null &&
          b.timestamp.difference(previous) > const Duration(minutes: 2)) {
        out.add(FlSpot.nullSpot);
      }
      out.add(FlSpot(
          b.timestamp.difference(windowStart).inSeconds / 60, v.toDouble()));
      previous = b.timestamp;
    }
    return out;
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final data = spots();
    final values = data.where((s) => !s.isNull()).map((s) => s.y);
    final top = [
      ...values,
      if (actionLevel != null) actionLevel! * 1.2,
    ].fold<double>(1, (a, b) => a > b ? a : b);
    final maxY = (top * 1.1).ceilToDouble();
    final edges = bands ? _cpcbBandEdges[metric] : null;
    return Card(
        key: Key('history-chart-$metric'),
        child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(label, style: theme.textTheme.titleMedium),
                  Text('${_hhmm(windowStart)} → ${_hhmm(windowEnd)}'
                      '${actionLevel != null ? '  ·  action ${actionLevel!.round()} $unit' : ''}',
                      style: theme.textTheme.bodySmall),
                  const SizedBox(height: 12),
                  if (values.isEmpty)
                    Text('No $label values in this range.',
                        key: Key('history-chart-empty-$metric'))
                  else
                    AspectRatio(
                        aspectRatio: 2.2,
                        child: LineChart(LineChartData(
                          minX: 0,
                          maxX: windowEnd.difference(windowStart).inSeconds / 60,
                          minY: 0,
                          maxY: maxY,
                          gridData: const FlGridData(show: false),
                          borderData: FlBorderData(show: false),
                          titlesData: FlTitlesData(
                              topTitles: const AxisTitles(
                                  sideTitles: SideTitles(showTitles: false)),
                              rightTitles: const AxisTitles(
                                  sideTitles: SideTitles(showTitles: false)),
                              bottomTitles: const AxisTitles(
                                  sideTitles: SideTitles(showTitles: false)),
                              leftTitles: AxisTitles(
                                  sideTitles: SideTitles(
                                      showTitles: true,
                                      reservedSize: 40,
                                      interval: maxY / 4))),
                          rangeAnnotations: RangeAnnotations(
                              horizontalRangeAnnotations: [
                                if (edges != null)
                                  for (var i = 0; i < edges.length; i++)
                                    if ((i == 0 ? 0.0 : edges[i - 1]) < maxY)
                                      HorizontalRangeAnnotation(
                                          y1: i == 0 ? 0 : edges[i - 1],
                                          y2: edges[i] > maxY ? maxY : edges[i],
                                          color: cpcbCategoryColor(
                                                  cpcbCategories[i])
                                              .withValues(alpha: 0.10)),
                              ]),
                          extraLinesData: ExtraLinesData(horizontalLines: [
                            if (actionLevel != null)
                              HorizontalLine(
                                  y: actionLevel!,
                                  color: Colors.redAccent,
                                  strokeWidth: 1.5,
                                  dashArray: const [6, 4],
                                  label: HorizontalLineLabel(
                                      show: true,
                                      alignment: Alignment.topRight,
                                      labelResolver: (_) =>
                                          'action ${actionLevel!.round()}')),
                          ]),
                          lineBarsData: [
                            LineChartBarData(
                                spots: data,
                                isCurved: false,
                                color: color,
                                barWidth: 2,
                                dotData: const FlDotData(show: false))
                          ],
                        ))),
                ])));
  }
}

/// Legacy history: range selector, CPCB band toggle, PM2.5 / PM10 / CO2
/// charts. [now] defaults to the phone clock.
class LegacyHistoryView extends ConsumerWidget {
  final List<HistoryBucket> buckets;
  final DateTime? now;
  final bool compact;
  const LegacyHistoryView(
      {super.key, required this.buckets, this.now, this.compact = false});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    if (buckets.isEmpty) {
      return const Padding(
          padding: EdgeInsets.all(24),
          child: Text(legacyHistoryEmptyMessage,
              key: Key('legacy-history-empty'), textAlign: TextAlign.center));
    }
    final end = now ?? DateTime.now();
    final range =
        compact ? const Duration(hours: 1) : ref.watch(legacyHistoryRangeProvider);
    final bands = ref.watch(legacyHistoryBandsProvider);
    final start = end.subtract(range);
    final inRange =
        buckets.where((b) => !b.timestamp.isBefore(start)).toList();
    final latest = buckets.last.timestamp;
    Widget chart(String metric, String label, String unit, Color color) =>
        LegacyHistoryChart(
            label: label,
            metric: metric,
            unit: unit,
            buckets: inRange,
            windowStart: start,
            windowEnd: end,
            color: color,
            bands: bands && metric != 'co2');
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      if (!compact) ...[
        Wrap(spacing: 8, children: [
          for (final e in legacyHistoryRanges.entries)
            ChoiceChip(
                key: Key('history-range-${e.key.replaceAll(' ', '')}'),
                label: Text(e.key),
                selected: range == e.value,
                onSelected: (_) =>
                    ref.read(legacyHistoryRangeProvider.notifier).state =
                        e.value),
          FilterChip(
              key: const Key('history-bands'),
              label: const Text('CPCB bands'),
              selected: bands,
              onSelected: (v) =>
                  ref.read(legacyHistoryBandsProvider.notifier).state = v),
        ]),
        const SizedBox(height: 8),
      ],
      Text('1-minute averages of clean samples, recorded while the prediction '
          'service runs. Latest record ${_hhmm(latest)}.',
          key: const Key('legacy-history-note')),
      if (inRange.isEmpty)
        Padding(
            padding: const EdgeInsets.symmetric(vertical: 12),
            child: Text(
                'No history in the last ${legacyHistoryRanges.entries.firstWhere((e) => e.value == range, orElse: () => const MapEntry('1 h', Duration(hours: 1))).key}.',
                key: const Key('legacy-history-range-empty')))
      else ...[
        chart('pm25', 'PM2.5 (µg/m³)', 'µg/m³', Colors.orangeAccent),
        if (!compact) ...[
          chart('pm10', 'PM10 (µg/m³)', 'µg/m³', Colors.tealAccent),
          chart('co2', 'CO₂ (ppm)', 'ppm', Colors.lightBlueAccent),
        ],
      ],
    ]);
  }
}
