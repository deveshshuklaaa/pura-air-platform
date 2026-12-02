# PURA AIR: requirements traceability (patent specification to repository)

Phase P1, 1 December 2026. Branch `wip/phase-3a-3c`, base `8654d0c` plus uncommitted P1 work.

Rows are keyed only by **claim numbers, figure step numbers and reference numerals** of the
private complete specification and drawings. That source is not reproduced here. Each
"Requirement" cell is a short paraphrase written for this table.

## How to read this table

**Status**
- **DONE:** implemented in this repository and covered by an automated test here. It never means
  physically validated on the unit.
- **PARTIAL:** some of it exists. The gap is named in the row.
- **MISSING:** nothing in the repository implements it.

**Legacy**: the archived ESP1/ESP2 Arduino firmware (`firmware/legacy`, analysed in
`docs/development/PHASE_3D_LEGACY_HARDWARE_BUILD_RECONCILIATION.md`, "3D-A"). Its behaviour is
**expected from source, not verified on hardware**.

**Hardware facts to respect**
- Fan (291) and mist (294) are **ON/OFF relays** with no speed control (legacy ESP2 GPIO27/GPIO14).
- The HEPA (292) and carbon (293) filters are **passive** media in the fan air path; they are only
  "operated" by running the fan. Unverified.

**Planned phases** (proposals for owner approval):

| Phase | Scope |
| --- | --- |
| P1 | TPF engine, environment profiles, shared vectors, synthetic evaluation (this phase) |
| P2 | Server: run TPF on ingest; write TPF output and adaptive-control hints to the database; alerts |
| P3 | App: show TPF status/ETA, select an environment profile, threshold settings, persisted alert preferences |
| P4 | Edge: integrate TPF on ESP1; mode logic incl. Balanced/Idle; mist/PM sensing scheduler; offline control |
| hardware | Physical checks per `docs/development/PURA_AIR_HARDWARE_VALIDATION_HANDOFF.md` |

## Claims

| Ref | Requirement (paraphrase) | Current implementation | Status | Evidence | Phase |
| --- | --- | --- | --- | --- | --- |
| Claim 1 (device) | Device (105) acquires indoor environmental data | Legacy ESP1 is the live path. New firmware: `firmware/src/sensor_acquisition.cpp`, `PmsDecoder`/`Scd40` in `lib/PuraCore`; network publication locked by `publication_policy.h` | PARTIAL | Host tests `firmware/scripts/test_host.py`; 3D-A §3 | P4, hardware |
| Claim 1 (server) | Server (115) derives predictive insights from current and historical data | `backend/forecast.js` `buildForecast` (linear AQI fit, +10/+30 min) on the last 60 history points via `durable-telemetry.js`; TPF engine `backend/tpf.js` exists but is not wired | PARTIAL | `test/telemetry.test.js`, `test/forecast-eval.test.js`, `test/tpf.test.js` | P2 |
| Claim 1 (user device) | User device (125) receives data and insights | Flutter app reads RTDB `state`/`forecast` and Firestore history (`FirestoreDeviceRepository`); prototype forecast shown, no TPF | PARTIAL | `test/telemetry_test.dart`, `test/legacy_telemetry_test.dart` | P3 |
| Claim 1 (TPF) | Insights include threshold-proximity forecasting: approach of a parameter toward a predefined condition | P1: `backend/tpf.js` `evaluateParameter` and `firmware/lib/PuraCore/src/tpf.{h,cpp}` (status, slope, ETA, confidence) | PARTIAL | `test/tpf.test.js`; `firmware/scripts/test_tpf.py` (472 shared evaluations); synthetic only | P2, P4 |
| Claim 1 (pre-emptive action) | Device starts treatment from TPF before the condition occurs | Not in the new stack. Legacy SMART follows boolean `fan`/`mist` in `/forecast`, whose writer is unknown (3D-A N7). TPF hysteresis helper `stepHysteresis`/`Hysteresis::step` gives a trigger signal, unused | MISSING | 3D-A N7; `test/tpf.test.js` hysteresis | P4, hardware |
| Claim 2 | Device has sensor unit (265) for PM, gas, CO2, temperature, humidity; dual controllers (275A/275B) on a serial link; comms (280); local memory (285); actuation (290) | Sensors: PMS5003/7003 (PM), SCD4x (CO2, temperature, humidity), MQ135 (raw gas ADC). Legacy ESP1/ESP2 over UART (JSON plus `MODE:`/`FAN:`/`MIST:`). New firmware reserves UART1 for ESP2 but does not implement it (`board_config.h` `esp2Implemented = false`). Local memory is RAM only (`Outbox` 4 events, TPF rings) | PARTIAL | 3D-A §3–4; `board_config.h` | P4, hardware |
| Claim 3 | Edge controller does local evaluation and mode selection | Legacy ESP1 computes a local AQI and holds mode (buttons/RTDB). New firmware: TPF edge engine (P1) not integrated into a mode decision | PARTIAL | 3D-A §3; `test_tpf.py` | P4 |
| Claim 4 | Actuation controls fan (291), HEPA (292), carbon (293), mist (294) | Legacy ESP2 `relays.cpp`: fan and mist ON/OFF relays. HEPA/carbon have no actuator (passive, fan-driven, unverified) | PARTIAL | 3D-A §4 pin table | hardware |
| Claim 5 | Server does historical and trend analysis | Firestore history (`firestore.js` `saveHistoryRecord`, `getRecentHistory`); slope in `forecast.js` and `tpf.js`; no recurring-pattern detection | PARTIAL | `test/telemetry.test.js`, `test/tpf.test.js` | P2 |
| Claim 6 | Treatment = ventilation, filtration, conditioning | Fan relay (airflow through passive filters) and mist relay (legacy) | PARTIAL | 3D-A §3 | hardware |
| Claim 7 | Mist operation coordinated with sensing | P1: TPF ignores samples flagged `mist_contaminated` (JS and C++). Nothing sets the flag yet; no coordination found in legacy source | PARTIAL | `mist_contaminated` vector with an unflagged control (`test/tpf.test.js`) | P4, hardware |
| Claim 8 | PM sampled in intervals separate from mist intervals | No sensing/mist scheduler in legacy or new firmware | MISSING | — | P4, hardware |
| Claim 9 | User device shows data, insights, alerts, device status from the server | Dashboard, history, Online/Checking/Offline status, prototype forecast. Alerts screen toggles are local widget state only; backend sends no alerts (`NotificationService` is client-only) | PARTIAL | `test/legacy_telemetry_test.dart`, `test/telemetry_test.dart` | P2, P3 |
| Claim 10 | Edge keeps evaluating and controlling during server outages | Legacy: ESP2 ECO/POWER/MANUAL relays work locally; SMART depends on cloud `/forecast`. New: `WifiRecovery`, `Outbox` (4 events). TPF edge engine is pure and offline-capable but not integrated | PARTIAL | Host tests; handoff offline test O1–O7 not yet run | P4, hardware |

## Operating modes

| Ref | Requirement (paraphrase) | Current implementation | Status | Evidence | Phase |
| --- | --- | --- | --- | --- | --- |
| Eco mode (105) | Low-energy operating mode | Legacy ECO = fan ON, mist OFF | PARTIAL | 3D-A §3 (`control.cpp`); unverified | P4, hardware |
| Balanced mode (105) | Intermediate operating mode | None. With ON/OFF relays it can only be a duty-cycle or threshold policy, not a speed | MISSING | — | P4 |
| Power mode (105) | Maximum treatment mode | Legacy POWER = fan ON, mist ON | PARTIAL | 3D-A §3; unverified | P4, hardware |
| Smart mode (105) | Predictive mode acting before deterioration | Legacy SMART follows `/forecast` `fan`/`mist` booleans (writer unknown, N7; the new backend forecast has no such fields). TPF engine ready, not connected | PARTIAL | 3D-A N7; `test/tpf.test.js` | P2, P4 |
| Idle mode (105) | Resting mode | None. The older legacy build had an `IDEAL` mode, not "Idle" (3D-A N2) | MISSING | 3D-A §3.5 | P4 |
| (275) mode categories | Monitoring, purification, conditioning and predictive operating modes | Not modelled as such; legacy MANUAL toggles relays directly | MISSING | — | P4 |

## FIG. 5 method steps

| Ref | Requirement (paraphrase) | Current implementation | Status | Evidence | Phase |
| --- | --- | --- | --- | --- | --- |
| FIG.5 step 505 | Acquire environmental data | Legacy ESP1 every 5 s; new `TelemetryPipeline` (10 s), host-tested only | PARTIAL | `test_host.py`; 3D-A | P4, hardware |
| FIG.5 step 510 | Local analysis | Legacy local AQI; P1 edge TPF engine (not integrated) | PARTIAL | `test_tpf.py` | P4 |
| FIG.5 step 515 | Determine air-quality status | Legacy AQI/dominant pollutant; TPF status CLEAR/APPROACHING/EXCEEDED/INSUFFICIENT_DATA | PARTIAL | `test/tpf.test.js` | P4 |
| FIG.5 step 520 | Decide whether treatment is needed, incl. predictive info | TPF status plus hysteresis is the decision primitive (P1), not yet in any control loop | PARTIAL | shared vectors (hysteresis per evaluation) | P4 |
| FIG.5 step 525 | Enter purification mode | User-selected legacy modes; automatic only via legacy SMART booleans | PARTIAL | 3D-A | P4 |
| FIG.5 step 530 | Run fan/filtration | Fan relay; passive HEPA/carbon | PARTIAL | 3D-A §4 | hardware |
| FIG.5 step 535 | Re-evaluate after purification | No post-purification evaluation | MISSING | — | P4 |
| FIG.5 step 540 | Decide/enter conditioning mode | Mist ON in POWER/SMART/MANUAL only; no condition-based decision | PARTIAL | 3D-A | P4 |
| FIG.5 step 545 | Generate and disperse mist | Mist relay (ON/OFF) | PARTIAL | 3D-A §4 | hardware |
| FIG.5 step 550 | Transmit data to server | Legacy writes RTDB directly. New firmware HTTPS ingest is implemented but locked (`PURA_NETWORK_PUBLISH_ENABLED` `#error`). Backend ingest `server.js` `createHttpServer` + `durable-telemetry.js` | PARTIAL | `test/telemetry.test.js`, emulator suites | P4 |
| FIG.5 step 555 | Historical analysis | Last 60 history points used by `buildForecast`; legacy writes no history | PARTIAL | `test/telemetry.test.js` | P2 |
| FIG.5 step 560 | Generate predictive insights | `forecast.js` (+10/+30 min AQI); `tpf.js` not wired | PARTIAL | `test/forecast-eval.test.js`, `test/tpf.test.js` | P2 |
| FIG.5 step 565 | Store in database | v2 telemetry: Firestore history + RTDB `state`/`forecast` (`durable-telemetry.js`); no TPF/alert records | PARTIAL | emulator suites | P2 |
| FIG.5 step 570 | Provide data to user device | App RTDB/Firestore listeners | PARTIAL | `test/telemetry_test.dart` | P3 |
| FIG.5 step 575 | Display analytics and alerts | Dashboard/history yes; alerts no | PARTIAL | app widget tests | P3 |
| FIG.5 step 580 | Continue monitoring (loop) | Legacy 5 s loop; `TelemetryPipeline` interval loop (host) | PARTIAL | `test_host.py`; hardware not observed | hardware |

## Server modules (FIG. 3)

| Ref | Requirement (paraphrase) | Current implementation | Status | Evidence | Phase |
| --- | --- | --- | --- | --- | --- |
| (305) | Communication interface for devices and users | `server.js` `createHttpServer` (device ingest, auth) + `user-api.js` | DONE | `test/security.test.js`, emulator suites | — |
| (310) | Device management (identity, connectivity, state, config, firmware info) | `device-security.js` (pairing codes, rename, remove, device credentials); no firmware-version tracking | PARTIAL | `test/security.test.js` | P2 |
| (315) | Receive, validate, aggregate device data | `telemetry-contract.js` `validateEvent`/`validateTime`, idempotent ingest; no aggregation | PARTIAL | `test/telemetry.test.js` | P2 |
| (320) | Historical repository | `firestore.js` history + retention cleanup; no alert/predictive records | PARTIAL | `test/telemetry.test.js` | P2 |
| (325) | Trend analysis (patterns, rates of change) | Slopes in `forecast.js`/`tpf.js`; no recurring-pattern analysis | PARTIAL | `test/tpf.test.js` | P2 |
| (330) | Predictive analytics incl. TPF and threshold-arrival estimate | `tpf.js` gives `eta_s`, status, confidence (P1, synthetic-tested, not wired); `forecast.js` live | PARTIAL | `test/tpf.test.js`, `test/tpf-eval.test.js` | P2 |
| (335) | Adaptive control instructions from predictions | None. `server.js` `attachControls` only echoes app controls into `state` | MISSING | — | P2 |
| (340) | Synchronization server ↔ device ↔ app | RTDB `state`/`forecast`/`controls`; legacy and v2 paths differ | PARTIAL | emulator suites | P2, P4 |
| (345) | Dashboard service for the app | No server dashboard service; the app reads the database directly | PARTIAL | — | P3 |
| (350) | User management (accounts, access, notification preferences) | Firebase Auth, profiles, owner/shared roles; notification preferences not stored | PARTIAL | `test/security.test.js`, `test/device_permissions_test.dart` | P3 |
| (355) | Configuration management incl. environmental thresholds | P1: `backend/config/tpf-profiles.json` (home/classroom/office, **placeholders**) + `resolveThresholds`; no per-device storage/API | PARTIAL | `test/tpf.test.js` (profiles test) | P2, P3 |
| (360) | Alert generation from measurements, predictions, device status | None | MISSING | — | P2 |
| (365) | Database interface | `firebase.js`, `firestore.js`, RTDB access in `durable-telemetry.js` | DONE | emulator suites | — |

## App modules (FIG. 4)

| Ref | Requirement (paraphrase) | Current implementation | Status | Evidence | Phase |
| --- | --- | --- | --- | --- | --- |
| (405) | Client application component | Flutter app (`lib/main.dart`, `HomeShell`) | DONE | `test/widget_test.dart`, `test/home_shell_test.dart` | — |
| (410) | UI: navigation, input, user-authorized control via server | Screens and navigation; v2 control panel writes `controls`; legacy devices read-only (3D-App §12); no firmware consumes v2 controls | PARTIAL | `test/device_permissions_test.dart`, `test/legacy_controls_test.dart` | P3, P4 |
| (415) | Visualization of measurements, history, trends, TPF, modes | Metric cards, `HistoryChart`, prototype forecast, legacy mode/fan/mist; no TPF/ETA view | PARTIAL | `test/legacy_telemetry_test.dart` | P3 |
| (420) | Alerts and notifications | `NotificationService` (FCM client, local channel); toggles not persisted; no alerts received | PARTIAL | — | P2, P3 |
| (425) | Configuration incl. thresholds and preferences | Pairing, rename, profile; no threshold/profile selection | PARTIAL | `test/device_permissions_test.dart` | P3 |
| (430) | Device monitoring (status, sync, predictive info) | Online/Checking/Offline with legacy freshness; no TPF info | PARTIAL | `test/legacy_telemetry_test.dart` | P3 |
| (435) | Communication with server/devices | `FirestoreDeviceRepository`, `DeviceApiClient` | DONE | `test/device_api_client_test.dart` | — |

## Environment-adaptive thresholds and other numerals

| Ref | Requirement (paraphrase) | Current implementation | Status | Evidence | Phase |
| --- | --- | --- | --- | --- | --- |
| Environment-adaptive thresholds (deployment context) | Thresholds and responses adapt to the deployment environment (home, school, office, ...) | P1 profiles home/classroom/office for pm25/pm10/co2 warn/action, all **PLACEHOLDER, owner must confirm**; MQ135 uses its own 24 h baseline ratio; engine takes thresholds as input. No per-device profile selection yet | PARTIAL | `backend/config/tpf-profiles.json`; `test/tpf.test.js` | P2, P3 |
| (266)–(270) | Five sensors covering PM, gas, CO2, temperature, humidity | Three modules cover those parameters (PMS, SCD4x, MQ135); MQ135 is raw uncalibrated ADC, never ppm | PARTIAL | 3D-A §4 | hardware |
| (245) | Display shows status, modes, insights | Legacy ESP2 ILI9341 screens (AQI, mode); no predictive info on the display | PARTIAL | 3D-A §3 | P4 |
| (285) | Local memory holds measurements, config, predictions | RAM only: TPF rings (128 samples/parameter, 288 MQ135 baseline points), `Outbox` 4 events; nothing persisted across reboot | PARTIAL | `test_tpf.py` (no-heap test) | P4 |
| (294) + (265) | Mist interference with PM measurements is avoided | TPF excludes flagged samples; flag producer missing (see Claims 7–8) | PARTIAL | `mist_contaminated` vector | P4, hardware |

## Summary

- **DONE: 4.** Server (305) and (365); app (405) and (435). All are software-only and none is
  hardware-verified.
- **MISSING:**
  - pre-emptive device action from TPF (Claim 1);
  - mist/PM interval scheduling (Claim 8);
  - Balanced and Idle modes, and the named mode categories;
  - post-purification re-evaluation (step 535);
  - adaptive control (335) and alert generation (360).
- **Everything else is PARTIAL.** The largest gaps are:
  - wiring TPF into the server (P2) and the edge (P4);
  - alerts;
  - physical validation of every hardware-dependent row.
