#pragma once
#include <acquisition_telemetry.h>
#include "publication_policy.h"
#ifndef PURA_NETWORK_HOST_TEST
#include <freertos/FreeRTOS.h>
#include <freertos/queue.h>
#include <freertos/task.h>
#endif

// One immutable latest-sample mailbox; all network/outbox state has one owner.
class NetworkWorker {
 public:
  // The existing task's portable processing state. Exactly one Outbox; the
  // canonical adapter references it. Host injection tests this same loop body.
  class Session {
   public:
    Session(const std::string& deviceId, const std::string& bootId,
            const pura::Clock& clock, uint64_t warmupMs, uint64_t intervalMs);
    Session(const Session&) = delete;
    Session& operator=(const Session&) = delete;
    bool capture(const pura::SensorSnapshot& sample, uint64_t now);
    void transmit(pura::HttpTransport& http, bool wifi, bool timeValid, uint64_t now) {
      outbox_.tick(http, wifi, timeValid, now);
    }
    const pura::Outbox& outbox() const { return outbox_; }
    uint64_t sequence() const { return sequence_.current(); }
   private:
    pura::Outbox outbox_;
    pura::AnchoredMeasurementClock utc_;
    pura::BootEventIdentity identity_;
    pura::EventCounter sequence_;
    pura::AcquisitionTelemetryAdapter adapter_;
    uint64_t warmup_, interval_, nextEvent_ = 0;
  };
  bool begin();
  void publish(const pura::SensorSnapshot& sample);
#ifdef PURA_NETWORK_HOST_TEST
  // Host-only stand-in for the existing zero-wait single-slot RTOS mailbox.
  // No Arduino, sockets, threads or physical interfaces exist in this build.
  void attachForTest(Session& session) { session_ = &session; latest_ = {}; }
  void tickForTest(pura::HttpTransport& http, bool wifi, bool timeValid, uint64_t now);
#endif
 private:
#ifdef PURA_NETWORK_HOST_TEST
  Session* session_ = nullptr;
  pura::SensorSnapshot latest_;
#else
  QueueHandle_t samples_ = nullptr;
  TaskHandle_t task_ = nullptr;
  static void run(void* argument);
#endif
};
