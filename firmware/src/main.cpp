#include <Arduino.h>
#include "board_config.h"
#include "sensor_acquisition.h"
#include "connectivity.h"
#include "network_worker.h"

namespace {
SensorAcquisition sensors;
NetworkWorker network;
uint64_t nextDiagnostics = 0;
}
void setup() {
  Serial.begin(115200);
  if (!board::sensorIo) {
    Serial.println("PURA sensor I/O and networking disabled: hardware review required");
    return;
  }
  sensors.begin(uptimeMs());
  if (!network.begin())
    Serial.println("PURA network worker disabled/unavailable; local acquisition continues");
}
void loop() {
  if (!board::sensorIo) { delay(100); return; }
  const uint64_t now = uptimeMs();
  sensors.tick(now);
  network.publish(sensors.snapshot(now));
  if (now >= nextDiagnostics) {
    nextDiagnostics = now + 30000;
    Serial.printf("sensors pm_fresh=%u scd_fresh=%u pms_errors=%lu scd_errors=%lu\n",
      sensors.pm().valid && pura::fresh(sensors.pm().sampled, now, 10000),
      sensors.scd().valid && pura::fresh(sensors.scd().sampled, now, 15000),
      static_cast<unsigned long>(sensors.pmsErrors()), static_cast<unsigned long>(sensors.scdErrors()));
  }
  delay(5);
}
