#include "network_worker.h"
#include <type_traits>

NetworkWorker::Session::Session(const std::string& deviceId, const std::string& bootId,
    const pura::Clock& clock, uint64_t warmupMs, uint64_t intervalMs)
    : utc_(clock), identity_(bootId),
      adapter_(deviceId, pura::EventSource::Hardware, utc_, identity_, sequence_, outbox_),
      warmup_(warmupMs), interval_(intervalMs) {}

bool NetworkWorker::Session::capture(const pura::SensorSnapshot& sample, uint64_t now) {
  if (now < warmup_ || now < nextEvent_) return false;
  if (!adapter_.admit(sample, now)) return false;
  nextEvent_ = now + interval_;
  return true;
}

#ifdef PURA_NETWORK_HOST_TEST
bool NetworkWorker::begin() { return session_ != nullptr; }
void NetworkWorker::publish(const pura::SensorSnapshot& sample) {
  if (session_) latest_ = sample;
}
void NetworkWorker::tickForTest(pura::HttpTransport& http, bool wifi, bool timeValid, uint64_t now) {
  if (!session_) return;
  session_->capture(latest_, now);
  session_->transmit(http, wifi, timeValid, now);
}
#else
#include "board_config.h"
#include "connectivity.h"
#include "http_transport.h"
#include <Arduino.h>
#include <esp_system.h>
#include <cstdio>

static_assert(std::is_trivially_copyable<pura::SensorSnapshot>::value,
              "FreeRTOS queue entries must not own strings/pointers");

bool NetworkWorker::begin() {
  if (!pura::networkPublishEnabled) return false;
  if (task_) return true;
  if (!runtimeConfigured()) return false;
  samples_ = xQueueCreate(1, sizeof(pura::SensorSnapshot));
  if (!samples_) return false;
  // ESP-IDF task stack size is bytes. No affinity assumption about the real board.
  if (xTaskCreate(run, "pura-network", 8192, this, 1, &task_) != pdPASS) {
    vQueueDelete(samples_); samples_ = nullptr; task_ = nullptr;
    return false;
  }
  return true;
}

void NetworkWorker::publish(const pura::SensorSnapshot& sample) {
  // Zero-wait, single-element overwrite; acquisition never waits for HTTP.
  if (samples_) xQueueOverwrite(samples_, &sample);
}

void NetworkWorker::run(void* argument) {
  auto& self = *static_cast<NetworkWorker*>(argument);
  EspWifi wifi;
  TimeSync time;
  EspHttpTransport http;
  // Observe the connection supplied by the acquisition application's Wi-Fi
  // owner. Never take ownership from legacy WiFiManager or reconnect here.
  uint8_t random[16]; esp_fill_random(random, sizeof(random)); char nonce[33];
  for (unsigned i = 0; i < sizeof(random); ++i)
    std::snprintf(nonce + 2 * i, 3, "%02x", random[i]);
  Session pipeline(PURA_DEVICE_ID, nonce, time.clock(), board::pmsWarmupMs, board::eventIntervalMs);
  time.begin();
  pura::SensorSnapshot latest;
  uint64_t nextDiagnostics = 0;
  for (;;) {
    xQueueReceive(self.samples_, &latest, 0);
    const uint64_t now = uptimeMs();
    time.tick(now);
    pipeline.capture(latest, now);
    // This bounded synchronous call is isolated from the acquisition task.
    pipeline.transmit(http, wifi.connected(), time.valid(now), now);
    if (now >= nextDiagnostics) {
      nextDiagnostics = now + 30000;
      const auto& q = pipeline.outbox();
      Serial.printf("telemetry wifi=%u time=%u queued=%u accepted=%lu dropped=%lu exhausted=%lu rejected=%lu auth_blocked=%u\n",
        wifi.connected(), time.valid(now), static_cast<unsigned>(q.size()),
        static_cast<unsigned long>(q.accepted), static_cast<unsigned long>(q.dropped),
        static_cast<unsigned long>(q.exhausted), static_cast<unsigned long>(q.rejected), q.unauthorized());
    }
    const TickType_t pauseTicks = pdMS_TO_TICKS(5);
    vTaskDelay(pauseTicks ? pauseTicks : 1);
  }
}
#endif
