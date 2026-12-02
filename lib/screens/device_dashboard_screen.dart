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
    // Post-reboot zeros (contract §4.3) are shown as warm-up, not as values.
    String legacyValue(String key, num? value, String unit) =>
        s.legacyWarmingUp.contains(key)
            ? legacyWarmingUpLabel
            : measurementLabel(value, unit);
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
      if (s.forecast10 != null || s.forecast30 != null) ...[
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
