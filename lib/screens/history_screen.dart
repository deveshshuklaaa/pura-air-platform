import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../state/device_state.dart';
import '../widgets/history_chart.dart';

/// Legacy ESP1 firmware writes only live RTDB nodes; it never records history.
const legacyNoHistoryMessage =
    "No history recorded by this device's current firmware";
const legacyOlderHistoryNote =
    "This device's current firmware records no history; the records below "
    'were stored earlier by other firmware.';

class HistoryScreen extends ConsumerWidget {
  const HistoryScreen({super.key});
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final device = ref.watch(selectedDeviceProvider);
    if (device == null) {
      return const Center(child: Text('No device selected.'));
    }
    final legacy = device.snapshot.isLegacy;
    const legacyEmpty = Center(
        child: Padding(
            padding: EdgeInsets.all(24),
            child: Text(legacyNoHistoryMessage,
                key: Key('legacy-no-history'), textAlign: TextAlign.center)));
    return ref.watch(selectedDeviceHistoryProvider).when(
        data: (rows) {
          if (rows.isEmpty) {
            if (legacy) return legacyEmpty;
            return const Center(child: Text('No measured history yet.'));
          }
          return ListView(padding: const EdgeInsets.all(16), children: [
            Text('History', style: Theme.of(context).textTheme.titleLarge),
            if (legacy) const Text(legacyOlderHistoryNote),
            if (rows.any((r) => r.isTestData))
              const Text('SIMULATED TEST DATA'),
            HistoryChart(
                label: 'PURA particulate indicator (prototype)',
                points: rows,
                metric: 'indicator',
                color: Colors.blueAccent),
            HistoryChart(
                label: 'PM2.5 (µg/m³)',
                points: rows,
                metric: 'pm25',
                color: Colors.orangeAccent),
            HistoryChart(
                label: 'PM10 (µg/m³)',
                points: rows,
                metric: 'pm10',
                color: Colors.tealAccent),
          ]);
        },
        loading: () => const Center(child: CircularProgressIndicator()),
        error: (_, __) => legacy
            ? legacyEmpty
            : const Center(
            child: Text(
                'History unavailable — check your connection or access.')));
  }
}
