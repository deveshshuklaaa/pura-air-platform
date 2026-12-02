# PURA AIR: requirements traceability (patent specification to repository)

Phase P1b, 2 December 2026. Branch `wip/phase-3a-3c`, base `cc48e5d` plus uncommitted P1b work.
P1b added `backend/ingest-clean.js` and `backend/decision.js`, plus the RTDB contract
`docs/development/PURA_AIR_RTDB_CONTRACT.md`.

Rows are keyed only by **claim numbers, figure step numbers and reference numerals** of the
private complete specification and drawings. That source is not reproduced here. Each
"Requirement" cell is a short paraphrase written for this table.

## How to read this table

**Status**
- **DONE:** implemented in this repository and covered by an automated test here. It never means
  physically validated on the unit.
- **PARTIAL:** some of it exists. The gap is named in the row.
- **MISSING:** nothing in the repository implements it.

**Owner**

| Owner | Responsibility |
| --- | --- |
| `dev1-firmware` | Flashed ESP1/ESP2 firmware and anything that must run on the device |
| `devesh-service` | Backend and prediction service (`backend/`) |
| `devesh-app` | Flutter app (`lib/`) |
| `joint` | Needs both firmware and service/app changes, or owner decisions |

**Contract**: `docs/development/PURA_AIR_RTDB_CONTRACT.md` describes the flashed 31 Oct ESP1 build
(owner-confirmed). It is derived from source, not observed.
- ESP1 reads `controls/mode` (ECO/POWER/SMART).
- In SMART mode it reads `forecast/fan` and `forecast/mist` as booleans, with no staleness check.
- It writes `sensors`/`state`/`status` every 5 s.

**Legacy**: that same archived firmware, analysed in
`docs/development/PHASE_3D_LEGACY_HARDWARE_BUILD_RECONCILIATION.md` ("3D-A"). Its behaviour is
expected from source, not verified on hardware.

**Hardware facts**
- Fan (291) and mist (294) are **ON/OFF relays** with no speed control.
- HEPA (292) and carbon (293) are **passive** media in the fan path (unverified).

**Planned phases** (proposals):

| Phase | Scope |
| --- | --- |
| P1 / P1b | TPF engine; profiles; shared vectors; cleaning; fan/mist decision policy; synthetic evaluation (done, pure JS) |
| P2 | Service: run cleaning, TPF and decision on live readings; write a shadow `forecast_shadow` (Admin SDK); alerts. Switching to the real `forecast` needs owner approval |
| P3 | App: TPF status/ETA, profile selection, alert preferences |
| P4 | Firmware (dev1): forecast staleness patch, device identity, mist/PM scheduling on the edge, optional C++ TPF integration |
| hardware | Physical checks per `docs/development/PURA_AIR_HARDWARE_VALIDATION_HANDOFF.md` |

## Claims

| Ref | Requirement (paraphrase) | Current implementation | Status | Owner | Evidence | Phase |
| --- | --- | --- | --- | --- | --- | --- |
| Claim 1 (device) | Device (105) acquires indoor environmental data | Flashed legacy ESP1 writes `sensors`/`state` every 5 s (contract §1). New firmware acquisition is host-tested only, with publication locked | PARTIAL | dev1-firmware | Contract §1; `firmware/scripts/test_host.py` | hardware |
| Claim 1 (server) | Server (115) derives predictive insights from current and historical data | `forecast.js` (+10/+30 min AQI) is live for v2 telemetry. `ingest-clean.js` → `tpf.js` → `decision.js` are pure and not wired to live data | PARTIAL | devesh-service | `test/telemetry.test.js`, `test/tpf.test.js`, `test/decision.test.js` | P2 |
| Claim 1 (user device) | User device (125) receives data and insights | App reads RTDB/Firestore; legacy freshness, prototype trend, legacy mode/fan/mist. No TPF view | PARTIAL | devesh-app | `test/legacy_telemetry_test.dart`, `test/legacy_controls_test.dart` | P3 |
| Claim 1 (TPF) | Insights include threshold-proximity forecasting toward a predefined condition | `backend/tpf.js` (status, slope, ETA, confidence; P1b: PM cleaning flags). The C++ `firmware/lib/PuraCore/src/tpf.{h,cpp}` is a **reference for dev1, not integrated** | PARTIAL | devesh-service (JS); dev1-firmware (C++ use) | `test/tpf.test.js`; `test_tpf.py` (472 shared evaluations); synthetic only | P2, P4 |
| Claim 1 (pre-emptive action) | Device starts treatment from TPF before the condition occurs | Device side exists: SMART switches relays from `forecast/fan`/`mist` (contract §2). `decision.js` produces those booleans from TPF. Nothing writes them: wiring is P2, shadow path first | PARTIAL | joint | `test/decision.test.js` (PM spike → fan after K); contract §5 | P2, hardware |
| Claim 2 | Sensor unit (265), dual controllers (275A/275B) on serial, comms (280), local memory (285), actuation (290) | PMS7003, SCD40, MQ135 (raw ADC). ESP1 and ESP2 over UART; ESP2 drives relays. Local memory is RAM only | PARTIAL | dev1-firmware | Contract §1–3; 3D-A §3–4 | hardware |
| Claim 3 | Edge does local evaluation and mode selection | ESP1 computes a local AQI and applies the ECO/POWER/SMART outputs; ESP2 buttons change mode. No TPF on the edge | PARTIAL | dev1-firmware | Contract §3 | P4 |
| Claim 4 | Actuation controls fan (291), HEPA (292), carbon (293), mist (294) | Fan and mist ON/OFF relays (ESP2 GPIO27/14). HEPA/carbon passive, fan-driven | PARTIAL | dev1-firmware | Contract §3; 3D-A §4 | hardware |
| Claim 5 | Server historical and trend analysis | Firestore history (v2); TPF least-squares trend; no recurring-pattern detection. Legacy writes no history | PARTIAL | devesh-service | `test/telemetry.test.js`, `test/tpf.test.js` | P2 |
| Claim 6 | Treatment = ventilation, filtration, conditioning | Fan relay (airflow through passive filters) and mist relay | PARTIAL | dev1-firmware | Contract §3 | hardware |
| Claim 7 | Mist operation coordinated with sensing | **Server-side, SMART mode:** `decision.js` runs mist only when PM is known clean and the fan is off, caps a run at `mist_max_on_s`, then holds a mist-free window. `ingest-clean.js` flags `pm_contaminated` (mist ON + `settle_s`) and TPF excludes those PM samples. **Firmware-level** coordination (POWER/manual mist) is dev1's | PARTIAL | joint (service: devesh-service; firmware: dev1-firmware) | `test/decision.test.js` (dry air, mist-inflated PM), `test/ingest-clean.test.js` | P2, P4 |
| Claim 8 | PM sampled in intervals separate from mist intervals | **Server-side, SMART mode:** forced OFF window ≥ `settle_s + pm_sense_s` after each mist run; mist restarts only after clean PM data refills TPF. Not possible in POWER mode (contract §5). **Firmware-level** scheduling is dev1's | PARTIAL | joint (service: devesh-service; firmware: dev1-firmware) | `test/decision.test.js` ("dry air: mist limited to 300 s…") | P2, P4 |
| Claim 9 | User device shows data, insights, alerts, device status | Dashboard, history, status, prototype trend. `decision.js` builds `ventilate` alert objects; none are delivered or shown | PARTIAL | devesh-app (display); devesh-service (delivery) | app widget tests; `test/decision.test.js` (CO2) | P2, P3 |
| Claim 10 | Edge keeps evaluating and controlling during server outages | ECO/POWER and ESP2 buttons work locally. SMART keeps the **last** `forecast` booleans forever: no staleness check in the flashed build. **Staleness patch proposed (contract §7), not flashed** | PARTIAL | dev1-firmware | Contract §2, §7; handoff offline test not run | P4, hardware |

## Operating modes

| Ref | Requirement (paraphrase) | Current implementation | Status | Owner | Evidence | Phase |
| --- | --- | --- | --- | --- | --- | --- |
| Eco mode (105) | Low-energy mode | Flashed ECO = fan ON, mist OFF. App can select it (`setLegacyMode`, update-only) | PARTIAL | dev1-firmware (behaviour); devesh-app (command) | Contract §3; `test/legacy_controls_test.dart` | hardware |
| Balanced mode (105) | Intermediate mode | Not in firmware (contract §3). With ON/OFF relays it can only be a duty-cycle policy | MISSING | joint | — | P4 |
| Power mode (105) | Maximum treatment | Flashed POWER = fan ON, mist ON; the app asks for confirmation first | PARTIAL | dev1-firmware; devesh-app | Contract §3; app tests | hardware |
| Smart mode (105) | Predictive mode acting before deterioration | Flashed SMART follows `forecast/fan`/`mist`. `decision.js` provides the policy (TPF fan trigger, CO2 alerts, mist cycling, fail-safes); it is not wired and has no writer yet | PARTIAL | joint | `test/decision.test.js`; contract §5 | P2 |
| Idle mode (105) | Resting mode | Not in firmware | MISSING | joint | Contract §3 | P4 |
| (275) mode categories | Monitoring, purification, conditioning, predictive modes | Not modelled as such | MISSING | joint | — | P4 |

## FIG. 5 method steps

| Ref | Requirement (paraphrase) | Current implementation | Status | Owner | Evidence | Phase |
| --- | --- | --- | --- | --- | --- | --- |
| FIG.5 step 505 | Acquire environmental data | ESP1 every 1 s, uploaded every 5 s | PARTIAL | dev1-firmware | Contract §1 | hardware |
| FIG.5 step 510 | Local analysis | ESP1 local AQI; no edge TPF | PARTIAL | dev1-firmware | Contract §1 | P4 |
| FIG.5 step 515 | Determine air-quality status | Edge AQI; service-side TPF statuses (pure) | PARTIAL | devesh-service | `test/tpf.test.js` | P2 |
| FIG.5 step 520 | Decide whether treatment is needed, incl. predictive info | `decision.js` `decide()` (K-consecutive TPF trigger, fail-safe on missing PM data) | PARTIAL | devesh-service | `test/decision.test.js` | P2 |
| FIG.5 step 525 | Enter purification mode | User-selected modes; in SMART the `decision.js` fan output (not wired) | PARTIAL | joint | as above | P2 |
| FIG.5 step 530 | Run fan/filtration | Fan relay; passive filters | PARTIAL | dev1-firmware | Contract §3 | hardware |
| FIG.5 step 535 | Re-evaluate after purification | `decision.js` release: fan OFF only after PM stays below action − margin, not rising, for `release_hold_s`, and after the minimum ON time | PARTIAL | devesh-service | `test/decision.test.js` (decline) | P2 |
| FIG.5 step 540 | Decide/enter conditioning mode | `decision.js` mist: only with fresh RH < `rh_low`, never at ≥ `rh_high`, never during PM purification | PARTIAL | devesh-service | `test/decision.test.js` (humid / missing humidity) | P2 |
| FIG.5 step 545 | Generate and disperse mist | Mist relay | PARTIAL | dev1-firmware | Contract §3 | hardware |
| FIG.5 step 550 | Transmit data to server | Legacy ESP1 writes RTDB directly; new-firmware HTTPS ingest locked | PARTIAL | dev1-firmware | Contract §1 | P4 |
| FIG.5 step 555 | Historical analysis | v2 history; `ingest-clean.js` prepares legacy readings (receipt time, reboot, range, mist flags) | PARTIAL | devesh-service | `test/ingest-clean.test.js` | P2 |
| FIG.5 step 560 | Generate predictive insights | `forecast.js` live (v2); `tpf.js` + `decision.js` pure, not wired | PARTIAL | devesh-service | backend tests | P2 |
| FIG.5 step 565 | Store in database | v2 history/state; no TPF/decision/alert records | PARTIAL | devesh-service | emulator suites | P2 |
| FIG.5 step 570 | Provide data to user device | App listeners | PARTIAL | devesh-app | app tests | P3 |
| FIG.5 step 575 | Display analytics and alerts | Dashboard/history; no alerts | PARTIAL | devesh-app | app tests | P3 |
| FIG.5 step 580 | Continue monitoring | ESP1 5 s loop | PARTIAL | dev1-firmware | Contract §1 | hardware |

## Server modules (FIG. 3)

| Ref | Requirement (paraphrase) | Current implementation | Status | Owner | Evidence | Phase |
| --- | --- | --- | --- | --- | --- | --- |
| (305) | Communication interface | `server.js` `createHttpServer`, `user-api.js` | DONE | devesh-service | `test/security.test.js`, emulator suites | — |
| (310) | Device management | `device-security.js` (pairing, rename, remove); no firmware-version tracking; ESP1 has no fixed identity (contract §6) | PARTIAL | devesh-service; joint (identity) | `test/security.test.js` | P2, P4 |
| (315) | Receive, validate, aggregate | v2: `telemetry-contract.js`. Legacy: `ingest-clean.js` (one sample per counter, out-of-range → null, warm-up zeros → null). No aggregation | PARTIAL | devesh-service | `test/telemetry.test.js`, `test/ingest-clean.test.js` | P2 |
| (320) | Historical repository | `firestore.js` history (v2 only) | PARTIAL | devesh-service | `test/telemetry.test.js` | P2 |
| (325) | Trend analysis | TPF slope/R²; no pattern mining | PARTIAL | devesh-service | `test/tpf.test.js` | P2 |
| (330) | Predictive analytics incl. TPF | `tpf.js` (ETA, status, confidence), not wired | PARTIAL | devesh-service | `test/tpf.test.js`, `test/tpf-eval.test.js` | P2 |
| (335) | Adaptive control instructions | `decision.js` `decide()` → fan/mist booleans in the contract §5 shape, with reasons; pure, writes nothing | PARTIAL | devesh-service | `test/decision.test.js` | P2 |
| (340) | Synchronization | RTDB paths per contract; the app writes `controls` (update-only) | PARTIAL | joint | Contract; app tests | P2 |
| (345) | Dashboard service | None; the app reads the database directly | PARTIAL | devesh-service | — | P3 |
| (350) | User management | Firebase Auth, roles; notification preferences not stored | PARTIAL | devesh-service | `test/security.test.js` | P3 |
| (355) | Configuration incl. thresholds | `config/tpf-profiles.json`: thresholds and decision settings, all **PLACEHOLDER**; resolved by `resolveThresholds` / `resolveDecisionConfig`; no per-device storage | PARTIAL | devesh-service | `test/tpf.test.js`, `test/decision.test.js` | P2, P3 |
| (360) | Alert generation | `decision.js` emits `{type: "ventilate", eta_s, …}` for CO2 APPROACHING/EXCEEDED; not delivered | PARTIAL | devesh-service | `test/decision.test.js` (CO2) | P2 |
| (365) | Database interface | `firebase.js`, `firestore.js` | DONE | devesh-service | emulator suites | — |

## App modules (FIG. 4)

| Ref | Requirement (paraphrase) | Current implementation | Status | Owner | Evidence | Phase |
| --- | --- | --- | --- | --- | --- | --- |
| (405) | Client application | Flutter app | DONE | devesh-app | `test/widget_test.dart`, `test/home_shell_test.dart` | — |
| (410) | UI incl. user-authorized control via server | Legacy ECO/POWER/SMART via `update()` (owner-only, POWER confirm, pending/confirm/timeout); v2 control panel unchanged | PARTIAL | devesh-app | `test/legacy_controls_test.dart` | P3 |
| (415) | Visualization incl. TPF and modes | Metrics, history, prototype trend, mode and relays "as last commanded"; no TPF view | PARTIAL | devesh-app | app tests | P3 |
| (420) | Alerts and notifications | FCM client only; no alerts delivered | PARTIAL | devesh-app; devesh-service | — | P2, P3 |
| (425) | Configuration incl. thresholds | Pairing, rename, profile; no threshold/profile selection | PARTIAL | devesh-app | app tests | P3 |
| (430) | Device monitoring | Online/Checking/Offline, warm-up zeros shown as "Warming up" | PARTIAL | devesh-app | `test/legacy_controls_test.dart` | P3 |
| (435) | Communication | `FirestoreDeviceRepository`, `DeviceApiClient` | DONE | devesh-app | `test/device_api_client_test.dart` | — |

## Environment-adaptive thresholds, security and other numerals

| Ref | Requirement (paraphrase) | Current implementation | Status | Owner | Evidence | Phase |
| --- | --- | --- | --- | --- | --- | --- |
| Environment-adaptive thresholds | Thresholds and responses adapt to the deployment environment | Profiles home/classroom/office (pm25/pm10/co2 warn/action) plus decision settings with per-profile overrides; all **PLACEHOLDER, owner must confirm** | PARTIAL | devesh-service (engine); joint (values) | `test/tpf.test.js`, `test/decision.test.js` | P2, P3 |
| Security gaps (contract §6) | Only the device and authorised users may write device data and controls | Production rules let any signed-in user write `sensors`/`state`/`status`/`controls` and grant themselves `device_access`. ESP1 signs in anonymously on every boot, so there is no fixed device identity. The app's owner gate does not fix the rules | MISSING | joint | Contract §6 | P2, P4 |
| (266)–(270) | Sensors for PM, gas, CO2, temperature, humidity | PMS7003, SCD40, MQ135 (raw, uncalibrated, never ppm) | PARTIAL | dev1-firmware | Contract §1 | hardware |
| (245) | Display shows status, modes, insights | ESP2 screens (AQI, mode) | PARTIAL | dev1-firmware | 3D-A §3 | P4 |
| (285) | Local memory | RAM only on the device | PARTIAL | dev1-firmware | 3D-A | P4 |
| (294) + (265) | Mist does not corrupt PM measurements | Service: `pm_contaminated` flag (mist ON + `settle_s`, PLACEHOLDER 120 s, not measured) and TPF exclusion; mist cycling in SMART. Firmware: none | PARTIAL | joint | `test/ingest-clean.test.js`, `test/decision.test.js` | P2, P4, hardware |

## Summary

- **DONE: 4**, all software-only: (305), (365), (405), (435).
- **MISSING:**
  - Balanced and Idle modes, and the named mode categories;
  - the security gaps (contract §6).
- **P1b moved these to PARTIAL:**
  - claims 7–8 (server-side in SMART via `decision.js`; firmware-level is dev1's);
  - pre-emptive action (Claim 1);
  - step 535;
  - adaptive control (335);
  - alert generation (360).
- **Largest remaining gaps:**
  - P2 wiring to a shadow `forecast_shadow` path, then owner-approved `forecast`;
  - dev1's staleness patch and device identity;
  - real-data validation of every PLACEHOLDER value.
