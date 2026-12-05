# PURA AIR: requirements traceability (patent specification to repository)

Updated 5 December 2026 (integration, tag `v1.1-integrated`, branch `wip/phase-3a-3c`): Dhruv Sharma's
forecast/cause models through the AI sidecar (`ai-sidecar/`, `backend/ai-client.js`, policy `p3a-1`), the new
app (`app/`, `BACKEND=rtdb`), a 50-min shadow pass and a 20-min live demo with the model
(`docs/development/INTEGRATION_RUNS_5DEC.md`). Earlier: 2 December 2026 (Phase F, tag `v1.0-demo`).
Includes P2/P2b prediction service (`backend/prediction-service.js`), P3-app (`lib/` Prediction card,
display fixes, local alerts), 60-min shadow run (`1.021 h`, `735` evals) and live run (`1.117 h`,
`804` evals / `520` fresh evals) on `TEST-001`, and `docs/development/PURA_AIR_RTDB_CONTRACT.md`.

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
| Claim 1 (device) | Device (105) acquires indoor environmental data | Flashed legacy ESP1 writes `sensors`/`state` every 5 s (contract §1). New firmware acquisition is host-tested only, with publication locked | PARTIAL | dev1-firmware | Contract §1; `firmware/scripts/test_host.py`; live/shadow `TEST-001` uploads (`735` shadow + `520` fresh live) | hardware |
| Claim 1 (server) | Server (115) derives predictive insights from current and historical data | `forecast.js` (+10/+30 min AQI) is live for v2. `prediction-service.js` wires `ingest-clean.js` → `tpf.js` → `decision.js` + `forecast.js` to RTDB (`forecast_shadow` / `forecast`), and since `p3a-1` asks the AI sidecar (Dhruv Sharma's PM2.5 quantile forecast and cause models, last 180 min of history) and publishes `fc` / `cause`. The model only adds an APPROACHING-equivalent trigger. Model not validated beyond the offline check (`MODEL_EVAL_2DEC.md`: slightly worse than persistence in clean air, weak evidence) | PARTIAL | devesh-service; models: Dhruv Sharma | `test/*.test.js` (`168/168`); `ai-sidecar/tests` (`9/9`); 2 Dec shadow (`1.021 h`, `735` evals) and live (`1.117 h`, `804` evals); 5 Dec shadow with model (`607` evals, 0 stale, model `367/367` after warm-up) and live demo with model (`241` evals, 0 switches, `241/241` SMART agreement, no pollution event) | P2, P3 |
| Claim 1 (user device) | User device (125) receives data and insights | Root app reads RTDB `state`/`sensors`/`forecast`; receipt-time freshness, Indian AQI (CPCB breakpoints, live estimate from PM2.5/PM10; firmware `state.aqi` ignored), Prediction card (TPF chips/ETA/reason), History charts from Firestore, local alerts. **New app** (`app/`, Dhruv Sharma's UI, `BACKEND=rtdb`): same data path plus the model forecast band and cause; ECO/POWER/SMART owner-only with device confirmation; manage/share hidden | PARTIAL | devesh-app; app UI: Dhruv Sharma | Root `test/` (`88/88`); `app/test/` (`144/144`); both verified live on `SM S928B` | P3 |
| Claim 1 (TPF) | Insights include threshold-proximity forecasting toward a predefined condition | `backend/tpf.js` live in `prediction-service.js`. C++ `firmware/lib/PuraCore/src/tpf.{h,cpp}` is a **reference for dev1, not integrated** | PARTIAL | devesh-service (JS); dev1-firmware (C++ use) | `test/tpf.test.js`; `test_tpf.py` (472 shared evaluations, synthetic); shadow + live runs (`TEST-001` stayed ambient `CLEAR`) | P2, P4 |
| Claim 1 (pre-emptive action) | Device starts treatment from TPF before the condition occurs | SMART switches relays from `forecast/fan`/`mist` (contract §2); `prediction-service.js --live` writes them. Observed `5.01 s` fan-off follow live (2 Dec). With the model (5 Dec): live demo stable, but the planned incense test did not happen, so **no pre-emptive start has been observed** with TPF or the model | PARTIAL | joint | `test/decision.test.js`, `test/prediction-service.test.js`; 2 Dec live (`519/520`, `5.01 s` follow); 5 Dec live demo (`INTEGRATION_RUNS_5DEC.md`) | P2, hardware |
| Claim 2 | Sensor unit (265), dual controllers (275A/275B) on serial, comms (280), local memory (285), actuation (290) | PMS7003, SCD40, MQ135 (raw ADC). ESP1 and ESP2 over UART; ESP2 drives relays. Local memory is RAM only | PARTIAL | dev1-firmware | Contract §1–3; 3D-A §3–4 | hardware |
| Claim 3 | Edge does local evaluation and mode selection | ESP1 computes a local AQI and applies the ECO/POWER/SMART outputs; ESP2 buttons change mode. No TPF on the edge | PARTIAL | dev1-firmware | Contract §3 | P4 |
| Claim 4 | Actuation controls fan (291), HEPA (292), carbon (293), mist (294) | Fan and mist ON/OFF relays (ESP2 GPIO27/14). HEPA/carbon passive, fan-driven | PARTIAL | dev1-firmware | Contract §3; 3D-A §4 | hardware |
| Claim 5 | Server historical and trend analysis | Firestore history (v2); legacy: `prediction-service.js` writes 1-minute buckets to `devices/<id>/history` (only while it runs; `backfill-history.js` from local recordings, `109` docs for 2 Dec); TPF least-squares trend; no recurring-pattern detection | PARTIAL | devesh-service | `test/telemetry.test.js`, `test/tpf.test.js`, `test/history.test.js`; shadow + live JSONL logs | P2 |
| Claim 6 | Treatment = ventilation, filtration, conditioning | Fan relay (airflow through passive filters) and mist relay | PARTIAL | dev1-firmware | Contract §3; fan relay verified live in `SMART` | hardware |
| Claim 7 | Mist operation coordinated with sensing | **Server-side, SMART mode:** `decision.js` runs mist only when PM is known clean and the fan is off, caps a run at `mist_max_on_s`, then holds a mist-free window. `mist_enabled: false` in live run. **Firmware-level** coordination is dev1's | PARTIAL | joint (service: devesh-service; firmware: dev1-firmware) | `test/decision.test.js`, `test/ingest-clean.test.js`, synthetic actuation (`PHASE_P2_SHADOW_SERVICE.md`); live `mist_on_pct=0` | P2, P4 |
| Claim 8 | PM sampled in intervals separate from mist intervals | **Server-side, SMART mode:** forced OFF window ≥ `settle_s + pm_sense_s` after each mist run; `mist_enabled: false` in live run. **Firmware-level** scheduling is dev1's | PARTIAL | joint (service: devesh-service; firmware: dev1-firmware) | `test/decision.test.js`, synthetic actuation; live `mist_enabled=false` | P2, P4 |
| Claim 9 | User device shows data, insights, alerts, device status | Root app: Prediction card (TPF chips, ETA, reason, trend, SMART offline note) + de-duplicated local alerts (`NotificationService`). New app: live status panel (receipt-time freshness, prediction live/offline), model forecast band, cause, local alerts (15-min de-dup) | PARTIAL | devesh-app (display); devesh-service (delivery) | `test/legacy_prediction_test.dart`, `test/decision.test.js`; live app verified on `SM S928B` (no live threshold crossing) | P2, P3 |
| Claim 10 | Edge keeps evaluating and controlling during server outages | ECO/POWER and ESP2 buttons work locally. SMART kept last `forecast` boolean during 21.7 min offline/stale window (`TEST-001` live). **Staleness patch (contract §7) not flashed** | PARTIAL | dev1-firmware | Contract §2, §7; observed in live run (`1302 s` stale window) | P4, hardware |

## Operating modes

| Ref | Requirement (paraphrase) | Current implementation | Status | Owner | Evidence | Phase |
| --- | --- | --- | --- | --- | --- | --- |
| Eco mode (105) | Low-energy mode | Flashed ECO = fan ON, mist OFF. App can select it (`setLegacyMode`, update-only) | PARTIAL | dev1-firmware (behaviour); devesh-app (command) | Contract §3; `test/legacy_controls_test.dart` | hardware |
| Balanced mode (105) | Intermediate mode | Not in firmware (contract §3). With ON/OFF relays it can only be a duty-cycle policy | MISSING | joint | — | P4 |
| Power mode (105) | Maximum treatment | Flashed POWER = fan ON, mist ON; the app asks for confirmation first | PARTIAL | dev1-firmware; devesh-app | Contract §3; app tests | hardware |
| Smart mode (105) | Predictive mode acting before deterioration | Flashed SMART follows `forecast/fan`/`mist`. `prediction-service.js --live` writes `forecast`; `519/520` fresh SMART agreement. The 2 Dec live run's warm-up echo (~36 real relay switches in ~3 min, breaching its > 6 per 10 min abort rule) is fixed in `p2c-1` | PARTIAL | joint | `test/decision.test.js`, `test/prediction-service.test.js` (2 Dec reconnect regression replay); shadow (`100%`) + live (`99.8%` fresh) runs | P2 |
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
| FIG.5 step 555 | Historical analysis | v2 history; `ingest-clean.js` prepares legacy readings (receipt time, reboot, range, mist flags); legacy 1-minute Firestore buckets of clean samples | PARTIAL | devesh-service | `test/ingest-clean.test.js`, `test/history.test.js` | P2 |
| FIG.5 step 560 | Generate predictive insights | `forecast.js` live (v2); `prediction-service.js` runs `tpf.js` + `decision.js` + `forecast.js` + the AI sidecar model live for `TEST-001` | PARTIAL | devesh-service | `test/*.test.js` (`168/168`); shadow + live runs (2 and 5 Dec) | P2 |
| FIG.5 step 565 | Store in database | v2 history/state; legacy predictions written to RTDB `forecast_shadow`/`forecast`; legacy 1-minute history in Firestore `devices/<id>/history` (service-written) + local JSONL recordings | PARTIAL | devesh-service | emulator suites; `test/history.test.js`; shadow + live JSONL logs; `109` backfilled docs | P2 |
| FIG.5 step 570 | Provide data to user device | App listeners on `state`, `sensors`, `forecast`; Firestore `history` query | PARTIAL | devesh-app | app tests (`88/88`); verified live on `SM S928B` | P3 |
| FIG.5 step 575 | Display analytics and alerts | Dashboard Indian AQI (CPCB estimate), rounded metrics, Prediction card, History charts (1 h / 6 h / 24 h), local notifications (`NotificationService`) | PARTIAL | devesh-app | `test/legacy_prediction_test.dart`; verified live on `SM S928B` | P3 |
| FIG.5 step 580 | Continue monitoring | ESP1 5 s loop | PARTIAL | dev1-firmware | Contract §1 | hardware |

## Server modules (FIG. 3)

| Ref | Requirement (paraphrase) | Current implementation | Status | Owner | Evidence | Phase |
| --- | --- | --- | --- | --- | --- | --- |
| (305) | Communication interface | `server.js` `createHttpServer`, `user-api.js` | DONE | devesh-service | `test/security.test.js`, emulator suites | — |
| (310) | Device management | `device-security.js` (pairing, rename, remove); no firmware-version tracking; ESP1 has no fixed identity (contract §6) | PARTIAL | devesh-service; joint (identity) | `test/security.test.js` | P2, P4 |
| (315) | Receive, validate, aggregate | v2: `telemetry-contract.js`. Legacy: `ingest-clean.js` (one sample per counter, out-of-range → null, warm-up zeros → null). No aggregation | PARTIAL | devesh-service | `test/telemetry.test.js`, `test/ingest-clean.test.js` | P2 |
| (320) | Historical repository | `firestore.js` history (v2); `history.js` 1-minute buckets for legacy devices (written by `prediction-service.js` while it runs) | PARTIAL | devesh-service | `test/telemetry.test.js`, `test/history.test.js` | P2 |
| (325) | Trend analysis | TPF slope/R²; no pattern mining | PARTIAL | devesh-service | `test/tpf.test.js`; shadow + live runs | P2 |
| (330) | Predictive analytics incl. TPF | `tpf.js` wired in `prediction-service.js` | PARTIAL | devesh-service | `test/tpf.test.js`, `test/tpf-eval.test.js`, `test/prediction-service.test.js`; shadow + live runs | P2 |
| (335) | Adaptive control instructions | `decision.js` `decide()` → fan/mist booleans published by `prediction-service.js` | PARTIAL | devesh-service | `test/decision.test.js`, `test/prediction-service.test.js`; live run | P2 |
| (340) | Synchronization | RTDB paths per contract; app `controls/mode` stream not read by flashed ESP1 (mode changed via ESP2 buttons) | PARTIAL | joint | Contract; app tests; live observation (app mode stream unread) | P2 |
| (345) | Dashboard service | None; the app reads the database directly | PARTIAL | devesh-service | — | P3 |
| (350) | User management | Firebase Auth, roles; notification preferences not stored | PARTIAL | devesh-service | `test/security.test.js` | P3 |
| (355) | Configuration incl. thresholds | `config/tpf-profiles.json`: thresholds & RH `OWNER_SET` (`home` NAAQS simplification); timings **PLACEHOLDER** | PARTIAL | devesh-service | `test/tpf.test.js`, `test/decision.test.js`; shadow + live runs | P2, P3 |
| (360) | Alert generation | `decision.js` emits `ventilate`; `prediction-service.js` publishes compact `alerts` codes (`DEVICE_STALE`, `PM_EXCEEDED`, `CO2_VENTILATE`) | PARTIAL | devesh-service | `test/decision.test.js`, `test/prediction-service.test.js`; live `DEVICE_STALE` during offline period | P2 |
| (365) | Database interface | `firebase.js`, `firestore.js` | DONE | devesh-service | emulator suites | — |

## App modules (FIG. 4)

| Ref | Requirement (paraphrase) | Current implementation | Status | Owner | Evidence | Phase |
| --- | --- | --- | --- | --- | --- | --- |
| (405) | Client application | Flutter app | DONE | devesh-app | `test/widget_test.dart`, `test/home_shell_test.dart` | — |
| (410) | UI incl. user-authorized control via server | Legacy ECO/POWER/SMART via `update()` (owner-only app gate); flashed ESP1 does not act on `controls/mode` stream | PARTIAL | devesh-app | `test/legacy_controls_test.dart`; verified UI on `SM S928B` | P3 |
| (415) | Visualization incl. TPF and modes | Rounded metrics, Indian AQI card (CPCB estimate), Prediction card (TPF chips, ETA, reason, SMART offline notice), History charts | PARTIAL | devesh-app | `test/legacy_prediction_test.dart`, `test/legacy_telemetry_test.dart`; live on `SM S928B` | P3 |
| (420) | Alerts and notifications | FCM client + `NotificationService` local alerts on new `APPROACHING`/`EXCEEDED` and `ventilate` (15-min dedup) | PARTIAL | devesh-app; devesh-service | `test/legacy_prediction_test.dart` | P2, P3 |
| (425) | Configuration incl. thresholds | Pairing, rename, profile; no threshold/profile selection | PARTIAL | devesh-app | app tests | P3 |
| (430) | Device monitoring | Online/Checking/Offline, warm-up zeros ("Warming up", then "No reading, check sensor" > 2 min) | PARTIAL | devesh-app | `test/legacy_controls_test.dart`, `test/legacy_prediction_test.dart`; live on `SM S928B` | P3 |
| (435) | Communication | `FirestoreDeviceRepository`, `DeviceApiClient` | DONE | devesh-app | `test/device_api_client_test.dart` | — |

## Environment-adaptive thresholds, security and other numerals

| Ref | Requirement (paraphrase) | Current implementation | Status | Owner | Evidence | Phase |
| --- | --- | --- | --- | --- | --- | --- |
| Environment-adaptive thresholds | Thresholds and responses adapt to the deployment environment | Profiles home/classroom/office (pm25/pm10/co2 warn/action) plus decision settings with per-profile overrides; all **PLACEHOLDER, owner must confirm** | PARTIAL | devesh-service (engine); joint (values) | `test/tpf.test.js`, `test/decision.test.js` | P2, P3 |
| Security gaps (contract §6) | Only the device and authorised users may write device data and controls | Production rules let any signed-in user write `sensors`/`state`/`status`/`controls` and grant themselves `device_access`. ESP1 signs in anonymously on every boot, so there is no fixed device identity. The app's owner gate does not fix the rules | MISSING | joint | Contract §6 | P2, P4 |
| (266)–(270) | Sensors for PM, gas, CO2, temperature, humidity | PMS7003, SCD40, MQ135 (raw, uncalibrated, never ppm) | PARTIAL | dev1-firmware | Contract §1 | hardware |
| (245) | Display shows status, modes, insights | ESP2 screens (AQI, mode) | PARTIAL | dev1-firmware | 3D-A §3 | P4 |
| (285) | Local memory | RAM only on the device | PARTIAL | dev1-firmware | 3D-A | P4 |
| (294) + (265) | Mist does not corrupt PM measurements | Service: `pm_contaminated` flag (mist ON + `settle_s`, PLACEHOLDER 120 s) and TPF/model exclusion; mist cycling in SMART. Firmware: none. 5 Dec (C-3): raw PM2.5 rose 42 → 124 during unit misting and was excluded; at the end of the 120 s settle it still read 86, so `settle_s` may be too short | PARTIAL | joint | `test/ingest-clean.test.js`, `test/decision.test.js`; `INTEGRATION_RUNS_5DEC.md` | P2, P4, hardware |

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
  - dev1's staleness patch (not flashed), `controls/mode` stream handling (app mode commands are not applied by the flashed ESP1; handed to dev1), and fixed device identity;
  - deployed Firestore rules differ from the repo `firestore.rules` (owner review before any deploy);
  - real-data validation of `PLACEHOLDER` timings and mist (`mist_enabled: true`) in live operation.
