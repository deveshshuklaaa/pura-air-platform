# PURA AIR — Final Project Report

**Date:** 2 December 2026  
**Branch:** `wip/phase-3a-3c` (tags `v1.0-demo`, `v1.0.1-demo`)  
**Target Unit:** `TEST-001` ("Library", legacy 31 Oct 2026 ESP1/ESP2 firmware build)

---

## 1. Problem Statement

Conventional indoor air purifiers react only after pollutant levels already exceed a threshold. In addition, ultrasonic misting releases water droplets that optical particle counters (PMS7003) misread as PM2.5/PM10 spikes, which can falsely trigger high-speed fan operation or hide real particulate levels.

The deployed `TEST-001` prototype also had operational gaps between its legacy firmware and the mobile/cloud stack:
- ESP1 uploads `millis()` uptime rather than UTC epoch timestamps and does not write Firestore history, causing the original app to display the unit as offline (1970 timestamps) and hide predictions. History is now written by the prediction service (§4.5).
- `devices/TEST-001/forecast` contained no live TPF controller (`fan`/`mist` booleans for `SMART` mode), and the legacy firmware lacked a forecast staleness timeout.
- The mobile app needed receipt-time freshness tracking, warm-up zero filtering, a defensive Prediction card, and local notifications.

---

## 2. System Architecture

```
+-------------------+   UART    +-------------------+
|  ESP2 Controller  | <-------> |  ESP1 Controller  |
| - Fan relay (27)  |           | - PMS7003, SCD40  |
| - Mist relay (14) |           | - MQ135 raw ADC   |
| - Buttons & OLED  |           | - Local AQI unused|
+-------------------+           +---------+---------+
                                          |
                 Writes every 5 s:        | Reads every 5 s (SMART):
         sensors, state, status           | forecast/{fan,mist}
                                          v
                        +-----------------------------------+
                        |     Firebase Realtime Database    |
                        |         /devices/TEST-001/        |
                        +--------+-----------------+--------+
                                 |                 ^
         Admin SDK onValue       |                 | Admin SDK set()
         (sensors, state)        v                 | forecast_shadow (--shadow)
                        +--------------------------+--------+
                        | backend/prediction-service.js     |
                        | ingest-clean -> tpf -> decision   |
                        | + 1-min history -> Firestore      |
                        +-----------------------------------+
                                 |
         Client SDK onValue      | (RTDB state, sensors, forecast;
                                 |  Firestore history)
                                 v
                        +-----------------------------------+
                        |   PURA AIR Flutter Mobile App     |
                        | - Receipt-time freshness & warm-up|
                        | - Indian AQI & Prediction cards   |
                        | - History charts (1 h / 6 h / 24 h)|
                        | - Local de-duplicated alerts      |
                        +-----------------------------------+
```

1. **Device (`ESP1` / `ESP2`):** Samples sensors every 1 s and merges updates into `devices/TEST-001/{sensors,state,status}` every 5 s. In `SMART` mode, ESP1 polls `devices/TEST-001/forecast/{fan,mist}` every 5 s and forwards relay changes to ESP2.
2. **Prediction Service (`backend/prediction-service.js`):** Laptop-hosted Node.js service using the Firebase Admin SDK. Reads `sensors` and `state`, archives raw events and comparison rows under `backend/recordings/`, evaluates TPF and decision policy every 5 s, and writes a compact payload (`<= 700` bytes) every 25 s (or immediately on fan/mist/alert change) to `forecast_shadow` (`--shadow`) or both `forecast` and `forecast_shadow` (`--live`). It also writes one Firestore history doc per completed minute (§4.5).
3. **Mobile App (`lib/`):** Reads RTDB `state`, `sensors`, and `forecast`; tracks client receipt-time freshness (`Online` / `Checking` / `Offline`), filters post-reboot warm-up zeros, renders the Indian AQI (CPCB estimate) and `Prediction` cards and the History charts, and triggers local notifications via `NotificationService`. The firmware's own `state.aqi` is not displayed.

---

## 3. Team Responsibilities

| Member | Ownership | Scope Delivered / Verified |
| --- | --- | --- |
| **dev1** | Hardware + ESP1/ESP2 firmware | Dual-controller hardware (`TEST-001`), PMS7003/SCD40/MQ135 sampling, `ECO`/`POWER`/`SMART` relay execution, 5 s RTDB telemetry upload and `forecast` polling. |
| **Devesh** | Flutter app, prediction service, RTDB contract, decision policy | `docs/development/PURA_AIR_RTDB_CONTRACT.md`, `backend/ingest-clean.js`, `backend/tpf.js`, `backend/decision.js`, `backend/prediction-service.js`, `backend/scripts/compare-summary.js`, `lib/` legacy compatibility + Prediction card + local alerts, and shadow/live verification. |

---

## 4. Prediction Method (Plain Language)

1. **Ingestion Cleaning (`backend/ingest-clean.js`):**
   - Uses laptop receipt time (`received_at_ms`), never ESP uptime.
   - Keeps one sample per `sensors.counter` upload (merges `state` relay beliefs on the same counter).
   - Treats post-reboot warm-up zeros (PM = 0 within 40 s of reset; CO2/temperature/humidity = 0.0 until first non-zero) and out-of-range readings as missing (`null`).
   - Flags PM samples during `state.mist == true` and for `settle_s = 120 s` afterwards as `pm_contaminated` so mist droplets are excluded from PM forecasting.
2. **Threshold-Proximity Forecasting (`backend/tpf.js`):**
   - Retains up to 128 accepted samples and inspects a 5-minute sliding window (`W = 300 s`, requiring `n >= 20` samples, span `>= 180 s`, newest sample `<= 60 s`).
   - Applies median-of-3 outlier rejection followed by causal EWMA smoothing (`alpha = 0.3`).
   - Fits ordinary least-squares linear slope over time and computes `confidence = clamp(R², 0, 1) * min(1, n / 40)`.
   - Assigns each parameter (`pm25`, `pm10`, `co2`) to `EXCEEDED` (`current >= action`), `APPROACHING` (positive slope reaching `action` within a 10-minute horizon with `confidence >= 0.5`), `CLEAR`, or `INSUFFICIENT_DATA` (`NO_DATA` in compact payload).
3. **Decision Policy (`backend/decision.js`, `p2c-1`):**
   - Turns the fan **ON** after `K = 3` consecutive `APPROACHING` or `EXCEEDED` evaluations on PM2.5/PM10.
   - Turns the fan **OFF** only after `min_on_s = 300 s`, PM below `action * 0.9`, and not rising for `release_hold_s = 300 s` (`min_off_s = 120 s`).
   - **CO2** never triggers the fan; it raises a `CO2_VENTILATE` alert only.
   - **Warm-up:** while TPF has too little PM history (`service warming up`), the service holds **its own last published fan** (persisted policy state; none → OFF), never the device's reported fan.
   - **Minimum ON/OFF times** (`min_on_s`, `min_off_s`) apply to every fan change except the stale fail-safe OFF → ON.
   - **Fail-safes:** When device updates are stale (`> 120 s` without a counter change), the service forces `fan: true, mist: false` (`device data stale`). On clean shutdown (Ctrl+C or `STOP-<id>` file), it writes `{fan: false, mist: false, reason: "service stopping"}`.
   - Also publishes `aqi_10min` and `aqi_30min` trend estimates (`backend/forecast.js`, on the CPCB AQI of clean PM samples). The app does not display them.

### 4.4 Indian AQI (CPCB breakpoints, estimate)

The app's AQI card and the history docs show the **Indian National AQI** computed from PM2.5 and PM10 with the CPCB
breakpoints (`backend/cpcb-aqi.js`, `lib/utils/cpcb_aqi.dart`; both checked against the shared vector file
`backend/test/fixtures/cpcb_aqi_vectors.json`, 58 cases).

- Sub-index `Ip = (IHi − ILo) / (BPHi − BPLo) × (C − BPLo) + ILo`, rounded.
  PM2.5 bands (µg/m³): 0–30, 31–60, 61–90, 91–120, 121–250, > 250. PM10: 0–50, 51–100, 101–250, 251–350, 351–430, > 430.
- A non-integer value in the gap between two bands uses the upper band at its lower edge (PM2.5 30.5 → 51).
- **Assumption:** CPCB publishes the Severe band without an upper concentration; we use **380 µg/m³ (PM2.5)** and
  **510 µg/m³ (PM10)** as its upper edge and cap the index at 500.
- AQI = max of the sub-indices; the dominant pollutant is the larger one (PM2.5 on a tie). Missing PM gives no AQI
  ("Unavailable"), never 0. Categories: Good, Satisfactory, Moderately polluted, Poor, Very poor, Severe.
- **Simplifications (stated in the app):** the official AQI uses **24-hour averages** of at least three pollutants;
  ours is a **live estimate from two pollutants** (PM2.5, PM10). The app footnote reads "Official AQI uses 24-h
  averages; this is a live estimate".
- The firmware's own `state.aqi` is **ignored** by the app and the service. (The flashed ESP1 labels it
  `state.aqi_scale: "NAQI"`; earlier documents described it as US-EPA, which was wrong.)
- The PM action levels (60 / 100 µg/m³) sit on the CPCB Satisfactory / Moderately polluted boundary, so PM alerts
  name that category ("PM2.5 reaches Moderately polluted in ~3 min").

### 4.5 History (Firestore, 1-minute buckets)

- **Doc:** `devices/TEST-001/history/<bucket_start_ms>` (deterministic numeric id, so re-writes are idempotent):
  `timestamp` (epoch ms number), averages of clean samples for `pm1`, `pm25`, `pm10`, `co2`, `temperature`,
  `humidity` (null if none), `pm25_max`, `pm10_max`, `aqi_in` + `aqi_in_category` (CPCB, from the averaged PM),
  `fan_on_fraction`, `mist_on_fraction`, `pm_excluded_fraction`, `samples`, `source: "prediction-service"`.
- **Clean samples only:** PM samples flagged mist-contaminated or in reboot warm-up are left out of the PM figures
  (and counted in `pm_excluded_fraction`); reboot zeros are already nulled by `ingest-clean.js`.
- **Writer:** `prediction-service.js` writes each minute 5 s after it ends (Admin SDK), retries failures and logs
  one line per failure. Its Firestore write allow-list is exactly `devices/<id>/history/<numeric id>`
  (`backend/history.js`). **History accrues only while the laptop-hosted service runs.**
- **Backfill:** `backend/scripts/backfill-history.js` builds the same buckets from the local event recordings
  (`backend/recordings/<id>-YYYY-MM-DD.jsonl`). On 2 Dec 2026 it wrote **109 docs** (11:17–15:12 UTC, the shadow and
  live runs; 0 failures), with the owner's approval.
- **App:** the legacy History tab shows PM2.5 and PM10 (dashed action lines at 60 / 100, optional CPCB band shading)
  and CO₂, for 1 h / 6 h / 24 h; minutes without a doc break the line. Empty state: "No history yet: history is
  recorded while the prediction service runs". Reads are allowed by the Firestore rules to device members.

---

## 5. Thresholds and Sources

Configured in `backend/config/tpf-profiles.json` (`home` profile, `OWNER_SET` on 2 Dec 2026):

| Parameter / Setting | Value | Source & Notes |
| --- | --- | --- |
| **PM2.5** warn / action | `36` / `60 µg/m³` | Action: India NAAQS 24-hour PM2.5 limit (`60 µg/m³`) applied to instantaneous 5 s smoothed values (**documented simplification**: reacts to short spikes a 24-h average would smooth out). Warn: 60% of action (owner choice). |
| **PM10** warn / action | `60` / `100 µg/m³` | Action: India NAAQS 24-hour PM10 limit (`100 µg/m³`) applied to instantaneous values (same simplification). Warn: 60% of action (owner choice). |
| **CO2** warn / action | `1000` / `1500 ppm` | Owner decision (ventilation guidance; alert only, never activates fan). |
| **RH band** (`rh_low` / `rh_high`) | `35%` / `60%` | Owner decision. |
| **`mist_enabled`** | `false` | Owner decision: mist stays OFF in live operation (`mist disabled`). |
| **Timing parameters** | `trigger_count: 3`, `release_hold_s: 300`, `min_on_s: 300`, `min_off_s: 120`, `device_stale_s: 120`, `mist_max_on_s: 180`, `settle_s: 120`, `pm_sense_s: 60`, `humidity_max_age_s: 60` | **PLACEHOLDER** values awaiting multi-day real-data tuning. |

---

## 6. Claim-by-Claim Status (Traceability Summary)

Full row-by-row details are maintained in `docs/product/REQUIREMENTS_TRACEABILITY.md` (patent claims cited by number only).

| Traceability Ref | Status | Evidence Type | Notes |
| --- | --- | --- | --- |
| **Claim 1 (device)** | PARTIAL | Unit test, Shadow, Live | Legacy ESP1 uploaded continuously in shadow/live runs; v2 firmware publish remains locked. |
| **Claim 1 (server)** | PARTIAL | Unit test, Synthetic, Shadow, Live | `prediction-service.js` ran live against `TEST-001` (`735` shadow + `804` live evaluations). |
| **Claim 1 (user device)** | PARTIAL | Unit test, Live | App verified on Samsung `SM S928B` showing live telemetry, Indian AQI (CPCB estimate), Prediction card, History charts, local alert support. |
| **Claim 1 (TPF)** | PARTIAL | Unit test, Synthetic, Shadow, Live | `tpf.js` evaluated live; C++ `tpf.{h,cpp}` parity-tested (`472` synthetic evals), not integrated in ESP1. |
| **Claim 1 (pre-emptive action)** | PARTIAL | Unit test, Synthetic, Live | Live `SMART` relays followed `forecast/fan` within 5 s; no natural high-PM spike occurred live. |
| **Claim 2, 3, 4, 6** | PARTIAL | Contract, Live | Dual ESP1/ESP2 relays and `ECO`/`POWER`/`SMART` confirmed on `TEST-001`; no edge TPF, HEPA/carbon passive. |
| **Claim 5** | PARTIAL | Unit test, Shadow, Live | TPF least squares ran live; Firestore 1-minute history written by the service (109 docs backfilled for 2 Dec); no recurring-pattern analysis. |
| **Claim 7, 8** | PARTIAL | Unit test, Synthetic | Server-side mist/PM isolation tested offline/synthetically; `mist_enabled: false` in live run. |
| **Claim 9** | PARTIAL | Unit test, Live | Dashboard Prediction card and local notifications implemented; live run stayed `PM clear` (no live threshold crossing). |
| **Claim 10** | PARTIAL | Contract, Live | Local `ECO`/`POWER`/buttons work offline; ESP1 staleness patch not flashed (`SMART` held last boolean during 21.7 min offline window). |
| **Modes (`ECO`/`POWER`/`SMART`)** | PARTIAL | Unit test, Live | `SMART` relay control verified live; `Balanced`/`Idle` and mode categories remain `MISSING`; app `controls/mode` stream not read by flashed ESP1. |
| **FIG. 5 steps (`505`–`580`)** | PARTIAL | Unit test, Shadow, Live | Steps `505`, `515`, `520`, `525`, `530`, `535`, `550`, `560`, `570`, `575`, `580` exercised on `TEST-001`; `540`/`545` mist disabled live; `565` Firestore 1-minute history for legacy (service-written). |
| **Server (`305`–`365`)** | DONE / PARTIAL | Unit test, Shadow, Live | `(305)`, `(365)` `DONE`; `(315)`–`(360)` `PARTIAL` (live prediction loop verified; `(345)` app reads RTDB directly). |
| **App (`405`–`435`)** | DONE / PARTIAL | Unit test, Live | `(405)`, `(435)` `DONE`; `(410)`–`(430)` `PARTIAL` (Indian AQI card, Prediction card, History charts, alerts; threshold/profile UI remains pending). |
| **Adaptive thresholds, `(245)`, `(266)–(270)`, `(285)`, `(294)+(265)`** | PARTIAL | Unit test, Synthetic, Live | `home` profile active; MQ135 raw only; device RAM only. |
| **Security gaps (contract §6)** | MISSING | Contract | Production RTDB rules + anonymous ESP1 boot auth remain open. |

---

## 7. Verification Results

### 7.1 Automated & Synthetic Benchmarks
- **Backend checks (`npm run check`):** 22 targets passed (`exit 0`).
- **Backend tests (`npm test`):** `147 / 147` passed (including Windows `STOP-<id>` shutdown, the 2 Dec reconnect regression replay, CPCB vectors, history aggregation/allow-list and backfill).
- **Flutter analysis (`flutter analyze --no-pub`):** `No issues found!`.
- **Flutter tests (`flutter test --no-pub`):** `88 / 88` passed (including Prediction card parsing, SMART offline banner, display rounding, Indian AQI card and the shared CPCB vectors, History charts and empty state, 15-min notification de-duplication, and > 2 min stuck warm-up check).
- **C++ TPF parity (`firmware/scripts/test_tpf.py`):** 10 host tests passed; 472 evaluations across 12 synthetic vectors matched `backend/tpf.js` (`worst relative diff 4.19e-13`).
- **SYNTHETIC ONLY (`forecast-eval.js --tpf-synthetic`, 5 seeds, placeholder thresholds):** 45/45 synthetic exceedance events detected (`+490 s` median lead vs `0 s` reactive / `-20 s` 3-sample reactive; 10 false alarms on near-miss plateaus).

### 7.2 Live Hardware Shadow Run (`TEST-001`, 2 Dec 2026)
- **Window:** `11:17:45.991Z` – `12:19:01.346Z` (`1.021 h` covered, `735` evaluations, `0` skipped lines, `0` gaps).
- **Liveness & Stability:** `0` stale periods after first update; `0` fan switches (`0.0/h`); `0%` fan ON; `0%` mist ON.
- **Reasons Histogram:** `PM clear` (697), `service warming up` (37), `waiting for device update` (1).
- **Ambient Range:** PM2.5 `28–35 µg/m³`, CO2 `379.2–536.6 ppm`, RH `44.8–52.6%`.
- **SMART Agreement:** `735 / 735` (`100%`).
- **Shutdown:** Clean exit via `STOP-TEST-001` (`write=ok`, stop file deleted). All automated acceptance checks passed.

### 7.3 Live Hardware Control Run (`TEST-001`, 2 Dec 2026)
- **Window:** `14:04:58.228Z` – `15:11:59.358Z` (`1.117 h` covered, `804` evaluations, `0` skipped lines, `0` gaps, `0` write failures).
- **Offline Period Before Unit Reconnected** (a Wi-Fi outage at the unit's site, as were the other 2 Dec drop-outs): `23` ticks `waiting for device update` (115 s) + `261` ticks `device data stale` (`1302.017 s` = `21.7 min`), during which fail-safe set `forecast/fan = true` while the unit was offline.
- **Online Period (`14:28:40Z` – `15:11:59Z`, `43.3 min`, `520` fresh evaluations):**
  - `0` stale periods after first device update (`first_update_t = 14:28:40.419Z`).
  - Ambient range: PM2.5 `32–37 µg/m³`, CO2 `390.4–539.1 ppm`, RH `42.3–51.0%`.
  - **SMART Relay Tracking:** `519 / 520` (`99.8%`) agreement across all fresh ticks (`482 / 483` after warm-up). When `shadow_fan` switched `true -> false` (`fan off: PM clear`) at `14:36:46.077Z`, ESP1 updated `device_fan` to `false` at `14:36:51.087Z` (**5.01 s** later).
  - **App Verification:** Confirmed on connected Samsung phone (`SM S928B`) showing live readings, rounded metrics, the (then) device AQI card, and fresh Prediction card status.
  - **Clean Shutdown:** Stopped via `STOP-TEST-001` (`prediction service stopped mode=live write=ok`, final `{fan: false, mist: false, reason: "service stopping"}` written to `forecast` and `forecast_shadow`, stop file deleted).
- **Live Defect (Warm-up Echo), now fixed:** At reconnect (`14:28:40Z`), `forecast/fan` was `true` (from the stale fail-safe) while `device_fan` was `false`. Because `decision.js` (`p2b-1`) held `device_fan` during `service warming up` while ESP1 follows `forecast/fan` ~5 s later, the loop echoed `false <-> true` every 5 s: **~36 real fan-relay switches in ~3 min** (`38` total = `34.02/h`; `max_fan_switches_any_10min = 37`). This **breached that run's own abort rule (> 6 fan switches in any 10 min)**; the run should have been stopped. It stabilised once the TPF window filled (`fan on: release hold` 60 ticks -> `fan off: PM clear` 1 tick -> `PM clear` 422 ticks).
  - **Fix (`p2c-1`):** warm-up holds the service's own last fan (never `device_fan`), and minimum ON/OFF times apply to every fan change except the stale fail-safe OFF → ON.
  - **Regression test:** `backend/test/prediction-service.test.js`, *"regression (2 Dec live run): replay of the reconnect window with SMART echo -> at most 1 fan switch"* replays the recorded events (`backend/test/fixtures/live-2dec-reconnect.json`) with the unit following `forecast/fan` 5 s later: the old policy gives 7 switches in the 5-min window (fail), the fix at most 1. Unit test: `backend/test/decision.test.js`, *"echo case"*.
  - `compare-summary.js` now reports `max_fan_switches_any_10min` and fails acceptance above 6.

### 7.4 FINAL-2 Verification (2 Dec 2026)
- **Firebase preflight:** project `pura-air`. The **deployed Firestore rules differ from the repo's `firestore.rules`** (deployed: history readable by any signed-in user with a `users/<uid>/devices/<id>` doc, no `member()`; repo: `member()` requires `active == true` and a `members` role). The owner added `active: true` and `members: {<owner uid>: "owner"}` to `devices/TEST-001` in the console so both rule sets allow the owner to read history. Rules were not changed or deployed.
- **Backfill:** `109` history docs written (`0` failures), read back as `109`.
- **Phone (`SM S928B`, debug APK):** owner confirmed the Indian AQI card and History charts for the 2 Dec runs.

---

## 8. Limitations

1. **RTDB Security Rules:** Production rules allow any signed-in user (including anonymous users with the public API key) to write `controls`, `sensors`, and `state`, and grant themselves `device_access`.
2. **ESP1 Anonymous Auth:** ESP1 signs in as a new anonymous user on every boot, preventing rule-level device identity enforcement.
3. **App Owner-Only Lock Is Client-Side Only:** Enforced in Flutter UI/repository code, not by RTDB security rules.
4. **App Mode Commands Not Applied by ESP1 Firmware (Stream Never Read):** Mode changes from the phone are not acted on by the currently flashed ESP1 build; mode must be changed via ESP2's physical buttons. The fix is handed to dev1.
5. **Laptop-Hosted Prediction Service:** Runs locally on a developer laptop rather than a cloud host; stops if the laptop sleeps or loses network. **History accrues only while it runs.**
6. **Little Real Data:** Only ~2.14 hours total across shadow and live runs under calm indoor air (`PM2.5 28–37 µg/m³`, `CO2 379–539 ppm`); no high-PM cooking/smoke spike or CO2 exceedance occurred live.
7. **Placeholder Timings:** All timing constants in `backend/config/tpf-profiles.json` remain uncalibrated placeholders.
8. **Mist Disabled Live:** `mist_enabled` is `false`; live mist/PM cycling and `settle_s` remain untested on hardware.
9. **No ML Model Yet:** Forecasting uses deterministic median-of-3 + EWMA + linear OLS slope rather than a learned model.
10. **ESP1 Staleness Patch Not Flashed:** Without the firmware `calculated_at` staleness timeout, a service crash without a shutdown write leaves `SMART` relays in their last commanded state indefinitely.
11. **AQI Is a Live 2-Pollutant Estimate:** CPCB breakpoints on instantaneous PM2.5/PM10, not the official 24-h multi-pollutant AQI; the Severe-band upper concentrations (380 / 510 µg/m³) are our assumption.
12. **Deployed Firestore Rules Differ From the Repo:** found in the FINAL-2 preflight; needs an owner review before any deploy.

---

## 9. Future Work

1. **Firestore Rules:** Review the deployed vs repo `firestore.rules` difference and deploy one reviewed rule set.
2. **Firmware Updates (`dev1`):** Flash the ESP1 `calculated_at` staleness fallback (contract §7), wire `controls/mode` stream handling, assign fixed device credentials, and integrate edge TPF / mist coordination.
3. **Security Hardening:** Lock RTDB write rules for `sensors`, `state`, `status`, `controls`, and `device_access` jointly with device identity.
4. **Cloud Hosting & Model Tuning:** Deploy `prediction-service.js` to an always-on backend service, collect multi-day polluted/occupancy recordings, tune `PLACEHOLDER` timings, validate mist `settle_s`, and evaluate ML forecasting models against the deterministic TPF baseline.
