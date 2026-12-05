import 'package:flutter/material.dart';
import '../models/device_snapshot.dart';
import '../utils/aqi_utils.dart';
import '../utils/cpcb_aqi.dart';

class AQIIndicator extends StatelessWidget {
  final DeviceSnapshot snapshot;
  const AQIIndicator({super.key, required this.snapshot});
  @override
  Widget build(BuildContext context) =>
      snapshot.isLegacy ? _indianAqi(context) : _v2Indicator(context);

  Widget _v2Indicator(BuildContext context) => Card(
      child: Padding(
          padding: const EdgeInsets.all(20),
          child:
              Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            const Text('PURA particulate indicator (prototype)'),
            Text(snapshot.aqi?.toString() ?? 'Unavailable',
                key: const Key('particulate-indicator'),
                style: Theme.of(context)
                    .textTheme
                    .displaySmall
                    ?.copyWith(color: aqiColor(snapshot.aqi))),
            const Text('Instantaneous particulate estimate — not official AQI'),
          ])));

  /// Legacy devices: Indian AQI (CPCB breakpoints) estimated from live PM.
  Widget _indianAqi(BuildContext context) {
    final theme = Theme.of(context);
    final aqi = snapshot.aqi;
    final category = aqi == null ? null : snapshot.aqiCategory;
    final color = cpcbCategoryColor(category);
    return Card(
        key: const Key('indian-aqi-card'),
        child: Padding(
            padding: const EdgeInsets.all(20),
            child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text(cpcbAqiTitle),
                  Text(aqi?.toString() ?? 'Unavailable',
                      key: const Key('indian-aqi-value'),
                      style:
                          theme.textTheme.displaySmall?.copyWith(color: color)),
                  if (category != null)
                    Text(category,
                        key: const Key('indian-aqi-category'),
                        style: theme.textTheme.titleMedium
                            ?.copyWith(color: color)),
                  if (snapshot.aqiDominant != null)
                    Text(
                        'Dominant pollutant: '
                        '${cpcbPollutantLabel(snapshot.aqiDominant)}',
                        key: const Key('indian-aqi-dominant')),
                  const SizedBox(height: 6),
                  Text(cpcbAqiFootnote,
                      key: const Key('indian-aqi-footnote'),
                      style: theme.textTheme.bodySmall),
                ])));
  }
}
