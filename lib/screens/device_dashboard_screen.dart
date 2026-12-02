import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../models/device_snapshot.dart';
import '../models/legacy_telemetry.dart';
import '../models/telemetry_reading.dart';
import '../state/device_state.dart';
import '../widgets/aqi_indicator.dart';
import '../widgets/history_chart.dart';
import '../widgets/section_header.dart';
import 'control_panel_screen.dart';
import 'history_screen.dart';

String measurementLabel(num? value, String unit) {
  if (value == null) return 'Unavailable';
  final text = value.toString().replaceFirst(RegExp(r'\.0$'), '');
  return unit.isEmpty ? text : '$text $unit';
}

class DeviceDashboardScreen extends ConsumerWidget {
  const DeviceDashboardScreen({super.key});
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final device = ref.watch(selectedDeviceProvider);
    if (device == null) return const Center(child: Text('No device selected.'));
    final s = device.snapshot;
    final history = ref.watch(selectedDeviceHistoryProvider);
    if (s.isLegacy) return _LegacyDashboard(snapshot: s, history: history);
    return ListView(padding: const EdgeInsets.all(16), children: [
      if (s.isTestData)
        const Text('SIMULATED TEST DATA', key: Key('test-data-label')),
      if (s.loading) const LinearProgressIndicator(),
      if (s.error != null) Text('Telemetry error: ${s.error}'),
      if (!s.loading && s.measuredAt == null)
        const Text('Telemetry unavailable'),
      if (s.measuredAt != null && !device.online)
        const Text('Stale / offline — last measurements are not current'),
      if (s.measuredAt != null)
        Text('Measured: ${s.measuredAt!.toLocal().toIso8601String()}'),
      if (s.receivedAt != null)
        Text('Received: ${s.receivedAt!.toLocal().toIso8601String()}'),
      AQIIndicator(snapshot: s),
      const SectionHeader(title: 'Sensor measurements'),
      Wrap(spacing: 12, runSpacing: 12, children: [
        _MetricCard(
            label: 'CO₂', value: measurementLabel(s.co2, 'ppm'), metric: 'co2'),
        _MetricCard(
            label: 'PM2.5',
            value: measurementLabel(s.pm25Avg, 'µg/m³'),
            metric: 'pm25'),
        _MetricCard(
            label: 'PM10',
            value: measurementLabel(s.pm10, 'µg/m³'),
            metric: 'pm10'),
        _MetricCard(
            label: 'MQ-135 raw (ADC counts)',
            value: measurementLabel(s.mq135Raw, 'counts'),
            metric: 'mq135'),
        _MetricCard(
            label: 'Gas index (prototype)',
            value: measurementLabel(s.gasIndex, ''),
            metric: 'gas'),
        _MetricCard(
            label: 'Humidity',
            value: measurementLabel(s.humidity, '%'),
            metric: 'humidity'),
        _MetricCard(
            label: 'Temperature',
            value: measurementLabel(s.temperature, '°C'),
            metric: 'temperature'),
      ]),
      const SectionHeader(title: 'Prototype forecast'),
      const Text('Forecast horizons start at the measurement time.'),
      Text('10-minute prototype forecast: ${s.forecast10 ?? 'Unavailable'}',
          key: const Key('forecast-10')),
      Text('30-minute prototype forecast: ${s.forecast30 ?? 'Unavailable'}',
          key: const Key('forecast-30')),
      if (s.forecastAt != null)
        Text(
            'Forecast calculated: ${s.forecastAt!.toLocal().toIso8601String()}'),
      if (s.forecastAt != null &&
          DateTime.now().difference(s.forecastAt!) > const Duration(minutes: 2))
        const Text('Forecast stale'),
      if (s.forecast10 == null)
        const Text(
            'Forecast requires at least two distinct measurement times.'),
      const SectionHeader(title: 'Measured PM2.5 history'),
      history.when(
          data: (rows) => rows.isEmpty
              ? const Text('No measured history yet.')
              : HistoryChart(
                  label: 'PM2.5 (µg/m³)',
                  points: rows,
                  metric: 'pm25',
                  color: Colors.orangeAccent),
          loading: () => const Center(child: CircularProgressIndicator()),
          error: (_, __) => const Text(
              'History unavailable — check your connection or access.')),
    ]);
  }
}

class _MetricCard extends StatelessWidget {
  final String label, value, metric;
  const _MetricCard(
      {required this.label, required this.value, required this.metric});
  @override
  Widget build(BuildContext context) => SizedBox(
      width: (MediaQuery.sizeOf(context).width - 48) / 2,
      child: Card(
          child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(label, style: Theme.of(context).textTheme.bodySmall),
                    const SizedBox(height: 6),
                    Text(value,
                        key: Key('metric-$metric'),
                        style: Theme.of(context).textTheme.titleMedium)
                  ]))));
}

/// Dashboard for legacy ESP1 firmware state (no event_id, uptime clock).
/// Telemetry v2 devices never reach this widget.
class _LegacyDashboard extends StatelessWidget {
  final DeviceSnapshot snapshot;
  final AsyncValue<List<TelemetryReading>> history;
  const _LegacyDashboard({required this.snapshot, required this.history});

  @override
  Widget build(BuildContext context) {
    final s = snapshot;
    final age = s.appReceivedAge;
    // Post-reboot zeros (contract §4.3) are shown as warm-up, not as values;
    // any field stuck in warm-up > 2 min after reset shows sensor check text.
    String legacyValue(String key, num? value, String unit) =>
        s.legacyCheckSensor.contains(key)
            ? legacyCheckSensorLabel
            : (s.legacyWarmingUp.contains(key)
                ? legacyWarmingUpLabel
                : measurementLabel(value, unit));
    return ListView(padding: const EdgeInsets.all(16), children: [
      const Text(
          'Legacy firmware — the device sends no clock time; '
          'times shown are app receipt times',
          key: Key('legacy-label')),
      if (s.loading) const LinearProgressIndicator(),
      if (s.error != null) Text('Telemetry error: ${s.error}'),
      if (s.legacyFreshness == LegacyFreshness.checking)
        const Text('Checking — waiting for the device to send a new reading',
            key: Key('legacy-checking')),
      if (s.legacyFreshness == LegacyFreshness.stale)
        const Text('Stale / offline — last measurements are not current'),
      if (s.legacyFreshness == LegacyFreshness.stale && age == null)
        const Text('No new reading received since the app connected.'),
      if (age != null)
        Text('Updated ${formatReceiptAge(age)} ago (app receipt time)',
            key: const Key('legacy-updated')),
      AQIIndicator(snapshot: s),
      const SectionHeader(title: 'Sensor measurements'),
      Wrap(spacing: 12, runSpacing: 12, children: [
        _MetricCard(
            label: 'CO₂', value: legacyValue('co2', s.co2, 'ppm'), metric: 'co2'),
        _MetricCard(
            label: 'PM1', value: legacyValue('pm1', s.pm1, 'µg/m³'), metric: 'pm1'),
        _MetricCard(
            label: 'PM2.5',
            value: legacyValue('pm25', s.pm25Avg, 'µg/m³'),
            metric: 'pm25'),
        _MetricCard(
            label: 'PM10',
            value: legacyValue('pm10', s.pm10, 'µg/m³'),
            metric: 'pm10'),
        _MetricCard(
            label: 'MQ135 raw (0–4095), not a gas concentration',
            value: measurementLabel(s.mq135Raw, ''),
            metric: 'mq135'),
        _MetricCard(
            label: 'Humidity',
            value: legacyValue('humidity', s.humidity, '%'),
            metric: 'humidity'),
        _MetricCard(
            label: 'Temperature',
            value: legacyValue('temperature', s.temperature, '°C'),
            metric: 'temperature'),
      ]),
      LegacyUnitState(
          snapshot: s,
          padded: false,
          note: "Change the mode on the Control tab or with the unit's buttons."),
      if (s.legacyPrediction != null)
        _LegacyPredictionCard(snapshot: s, prediction: s.legacyPrediction!)
      else if (s.forecast10 != null || s.forecast30 != null) ...[
        const SectionHeader(title: 'Prototype trend estimate'),
        if (s.forecast10 != null)
          Text('10-minute prototype trend estimate: ${s.forecast10}',
              key: const Key('forecast-10')),
        if (s.forecast30 != null)
          Text('30-minute prototype trend estimate: ${s.forecast30}',
              key: const Key('forecast-30')),
        if (s.forecastAt != null)
          Text('Estimate calculated: '
              '${s.forecastAt!.toLocal().toIso8601String()}'),
      ],
      const SectionHeader(title: 'Measured PM2.5 history'),
      history.when(
          data: (rows) => rows.isEmpty
              ? const Text(legacyNoHistoryMessage,
                  key: Key('legacy-no-history'))
              : Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                      const Text(legacyOlderHistoryNote),
                      HistoryChart(
                          label: 'PM2.5 (µg/m³)',
                          points: rows,
                          metric: 'pm25',
                          color: Colors.orangeAccent),
                    ]),
          loading: () => const Center(child: CircularProgressIndicator()),
          error: (_, __) => const Text(legacyNoHistoryMessage,
              key: Key('legacy-no-history'))),
    ]);
  }
}

class _LegacyPredictionCard extends StatelessWidget {
  final DeviceSnapshot snapshot;
  final LegacyPrediction prediction;

  const _LegacyPredictionCard(
      {required this.snapshot, required this.prediction});

  static String _paramLabel(String param) => switch (param) {
        'pm25' => 'PM2.5',
        'pm10' => 'PM10',
        'co2' => 'CO₂',
        _ => param.toUpperCase(),
      };

  static Color _statusColor(String status) => switch (status) {
        'EXCEEDED' => Colors.redAccent,
        'APPROACHING' => Colors.amberAccent,
        'CLEAR' => Colors.greenAccent,
        _ => Colors.grey,
      };

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final modeLabel = snapshot.legacyMode ?? 'Unknown';
    final modeNote = modeLabel == 'SMART'
        ? 'Fan controlled by prediction'
        : 'Prediction advisory only (mode: $modeLabel)';
    final offlineMins = snapshot.predictionOfflineMinutes;

    return Card(
      key: const Key('legacy-prediction-card'),
      margin: const EdgeInsets.only(top: 12),
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('Prediction', style: theme.textTheme.titleMedium),
            const SizedBox(height: 6),
            if (!snapshot.predictionFresh && offlineMins != null)
              Padding(
                padding: const EdgeInsets.only(bottom: 6),
                child: Text(
                  'Prediction offline (last update ${offlineMins}m ago)',
                  key: const Key('prediction-offline'),
                  style: TextStyle(color: theme.colorScheme.error),
                ),
              ),
            Text(modeNote, key: const Key('prediction-mode-note')),
            if (prediction.tpf.isNotEmpty) ...[
              const SizedBox(height: 10),
              for (final param in legacyTpfParameters)
                if (prediction.tpf[param] != null)
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 3),
                    child: Row(
                      children: [
                        SizedBox(
                          width: 56,
                          child: Text(_paramLabel(param),
                              style: theme.textTheme.bodyMedium),
                        ),
                        Chip(
                          key: Key('tpf-chip-$param'),
                          label: Text(prediction.tpf[param]!.status),
                          visualDensity: VisualDensity.compact,
                          backgroundColor:
                              _statusColor(prediction.tpf[param]!.status)
                                  .withValues(alpha: 0.15),
                          side: BorderSide(
                              color:
                                  _statusColor(prediction.tpf[param]!.status)),
                        ),
                        const SizedBox(width: 8),
                        if (prediction.tpf[param]!.status == 'APPROACHING' &&
                            prediction.tpf[param]!.etaMinutes != null)
                          Expanded(
                            child: Text(
                              'reaches limit in '
                              '~${prediction.tpf[param]!.etaMinutes} min',
                              key: Key('tpf-detail-$param'),
                            ),
                          )
                        else if (prediction.tpf[param]!.status == 'EXCEEDED')
                          Expanded(
                            child: Text(
                              'Above limit',
                              key: Key('tpf-detail-$param'),
                            ),
                          ),
                      ],
                    ),
                  ),
            ],
            if (prediction.reason != null) ...[
              const SizedBox(height: 8),
              Text(prediction.reason!, key: const Key('prediction-reason')),
            ],
            if (snapshot.forecast10 != null || snapshot.forecast30 != null) ...[
              const SizedBox(height: 10),
              const Text('Prototype trend estimate'),
              if (snapshot.forecast10 != null)
                Text('10-minute prototype trend estimate: ${snapshot.forecast10}',
                    key: const Key('forecast-10')),
              if (snapshot.forecast30 != null)
                Text('30-minute prototype trend estimate: ${snapshot.forecast30}',
                    key: const Key('forecast-30')),
              if (snapshot.forecastAt != null)
                Text('Estimate calculated: '
                    '${snapshot.forecastAt!.toLocal().toIso8601String()}'),
            ],
          ],
        ),
      ),
    );
  }
}
