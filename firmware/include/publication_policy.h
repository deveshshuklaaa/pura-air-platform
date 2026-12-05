#pragma once
// Phase 3C is pre-production. A local config/build flag cannot unlock transport.
#ifndef PURA_NETWORK_PUBLISH_ENABLED
#define PURA_NETWORK_PUBLISH_ENABLED 0
#endif
#if PURA_NETWORK_PUBLISH_ENABLED
#error "Phase 3C production publishing is locked; a separately reviewed migration is required"
#endif
#if defined(PURA_NETWORK_HOST_TEST) && defined(ARDUINO)
#error "Host injection must never be compiled into ESP32 firmware"
#endif
namespace pura { constexpr bool networkPublishEnabled = false; }
