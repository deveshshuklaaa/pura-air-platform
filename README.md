# PURA AIR

PURA AIR is a predictive indoor air-quality purifier. A two-board ESP32 unit (ESP1: sensors + cloud, ESP2: screen,
buttons, fan and mist relays) reports PM1/PM2.5/PM10, CO2, temperature, humidity and a raw MQ135 value to Firebase.
A prediction service watches those readings, forecasts when the air will cross a limit, and in SMART mode tells the
unit to start purifying before it does. A Flutter app shows live air, the Indian AQI, the forecast, history and
alerts, and lets the owner pick the mode.

The patent application (India, 202621141761) describes the target system. Its text is private and is **not** in this
repo; this README and `docs/product/REQUIREMENTS_TRACEABILITY.md` refer to it by claim number, figure step and
reference numeral only.

> **Status: `v1.1-integrated` (5 Dec 2026), branch `wip/phase-3a-3c` (pushed, not merged to `main`).**
> Working end to end on the real unit while the prediction service is running. Not a finished product: see
> [Known problems](#known-problems-found-5-dec) and [Not yet aligned with the patent](#not-yet-aligned-with-the-patent).

## Team and credits

| Person | Owns |
|---|---|
| dev1 | Hardware, ESP1/ESP2 firmware (flashed build), the physical unit |
| Devesh Shukla | Data contract, prediction service, decision policy, Firestore history, live integration and testing on the unit, root app |
| Dhruv Sharma | New app UI and app architecture (`app/`), forecast and cause models (`ai-sidecar/`), CPCB AQI firmware function and device-account security design (proposed to dev1) |

Details and pinned source commits: [`docs/CREDITS.md`](docs/CREDITS.md).

## How it fits together

```
ESP1 (sensors) ──UART── ESP2 (screen, buttons, fan + mist relays)
  │  writes every 5 s: devices/TEST-001/{sensors,state,status}
  │  reads: controls/mode (stream; see known problems) and, in SMART, forecast/{fan,mist} every 5 s
  ▼
Firebase Realtime Database (project pura-air)
  ▲                                   ▲
  │ writes forecast (+ history)       │ reads live data, forecast; writes controls/mode
prediction-service.js (laptop)        Flutter app (app/, BACKEND=rtdb)
  ├─ ingest-clean → TPF → decide()      reads history from Firestore devices/TEST-001/history
  └─ ai-sidecar (Python: forecast + cause models)
```

The data contract every part follows is
[`docs/development/PURA_AIR_RTDB_CONTRACT.md`](docs/development/PURA_AIR_RTDB_CONTRACT.md). Read it before changing
any path or field.

**Important:** the forecast exists only while `prediction-service.js` is running. Nothing hosts it yet. When it
stops, it writes `fan:false, mist:false` once and the forecast goes stale. In SMART mode the unit then holds that
state.

## Repo map

| Path | What it is |
|---|---|
| `backend/` | Node services. `prediction-service.js` (live loop), `decision.js` (fan/mist policy), `tpf.js` (threshold-proximity forecasting), `ingest-clean.js`, `cpcb-aqi.js`, `ai-client.js`, `scripts/compare-summary.js`, `scripts/backfill-history.js`. Older v2 backend: `server.js`, `user-api.js`, `device-security.js` |
| `backend/config/tpf-profiles.json` | Thresholds (owner-set) and timings (PLACEHOLDER) per profile |
| `ai-sidecar/` | Dhruv's forecast + cause models, vendored unchanged, behind a JSON-lines sidecar. See `PROVENANCE.md` |
| `app/` | **Current app** (Dhruv's UI) with the `rtdb` backend for our live data path |
| `lib/`, `test/`, `android/` (root) | Earlier app, kept as a fallback |
| `firmware/` | Host-tested firmware work and a C++ TPF reference. **Not** the flashed firmware; dev1 owns that |
| `docs/` | Report, handoff, runbook, contract, traceability, run logs, demo script |

## Run it

Full, exact steps (credentials location, sidecar venv, stop file, rollback):
[`docs/development/PREDICTION_SERVICE_RUNBOOK.md`](docs/development/PREDICTION_SERVICE_RUNBOOK.md) and
[`docs/HANDOFF.md`](docs/HANDOFF.md). Summary:

1. **Prediction service** (Windows, PowerShell), with the AI sidecar set up per the runbook:
   ```powershell
   cd C:\dev\PuraAir\backend
   $env:FIREBASE_DATABASE_URL = "https://pura-air-default-rtdb.firebaseio.com"
   node prediction-service.js --device TEST-001 --shadow --i-approve-shadow-write     # safe: unit ignores it
   node prediction-service.js --device TEST-001 --live --i-approve-shadow-write --i-approve-live-forecast   # drives SMART
   ```
   Stop with the stop file described in the runbook (`backend/recordings/STOP-TEST-001`). Do not kill the process;
   the stop file makes it write `fan:false, mist:false` first. Keep the laptop plugged in with sleep off; sleep broke
   a run on 4 Dec.
2. **App:** `cd app`, then `flutter build apk --debug --dart-define=BACKEND=rtdb` (plus the Firebase defines in
   `docs/HANDOFF.md`), then `adb install -r`.
3. **Tests:** `cd backend; npm run check; npm test`. In `ai-sidecar/`, run pytest. Run `flutter analyze` and
   `flutter test` in `app/` and in the repo root. Counts at `v1.1-integrated`: backend 168/168, sidecar 9/9,
   root app 88/88, new app 144/144. The new app's analyzer reports 10 style notes in the original copied code.

Never commit `backend/serviceAccountKey.json`, `backend/recordings/`, or anything with keys or passwords.

## What is proven on the real unit (TEST-001)

- Live readings reach Firebase and the app. Freshness uses receipt time, because the device clock is uptime.
- The service's `forecast/fan` decision switched the real fan in SMART mode: followed within about 5 s, with 100%
  agreement over 20 minutes live on 5 Dec.
- 50-minute shadow and 20-minute live runs with the integrated model: no oscillation, no stale data, no write errors.
  The 2 Dec fan-relay oscillation (about 36 switches in about 3 minutes) is fixed and covered by a regression test.
- Mist inflates PM readings. On 5 Dec, PM2.5 went from 42 to 124 µg/m³ during mist, which is why mist-time PM is
  excluded.
- The Indian AQI (CPCB, continuous breakpoints) in the app matches the unit's screen (both showed 85 on 5 Dec).

Run logs: [`docs/development/INTEGRATION_RUNS_5DEC.md`](docs/development/INTEGRATION_RUNS_5DEC.md),
[`docs/FINAL_PROJECT_REPORT.md`](docs/FINAL_PROJECT_REPORT.md).

## Known problems (found 5 Dec)

1. **Forecast not updating:** the service is not running, and nothing hosts it. The last run stopped at 14:50 IST,
   5 Dec. The app correctly shows "Prediction offline". It needs an always-on host (see patent gap 2).
2. **Wrong forecast age in the new app:** it showed "last update 2d 16h ago" about 2 h 20 m after the last write.
   Check `devices/TEST-001/forecast/calculated_at` in the console. Either the stop write lacks `calculated_at`, or the
   app's age calculation or fallback field is wrong.
3. **New app History tab fails** with "The service is busy right now" (an error mapped to UPSTREAM_UNAVAILABLE).
   Likely a Firestore read error (rules/`member()`, query or index). Surface the real error code, then fix.
4. **Misleading copy while the prediction is offline:** the Control tab says "Smart mode is watching the forecast"
   and "AI decides early" even when no forecast is being produced. Show the offline state instead. The old app
   already does this.
5. **Phone mode changes are not applied by the unit:** flashed ESP1 never calls `Firebase.readStream()`. The fix was
   sent to dev1. Until then, change mode with the unit's buttons.
6. **The unit misted while the service commanded mist off** (5 Dec, short bursts plus SMART/POWER flicks). Probably
   buttons; dev1 to confirm.
7. **The device is owned by a personal account** (`owner_uid` = Dhruv's login). Move it to a project account before
   any demo or handover.
8. **Unit Wi-Fi at the site drops** (2 Dec, 5 Dec). Expect stale periods.

## Not yet aligned with the patent

Status per claim, with evidence: [`docs/product/REQUIREMENTS_TRACEABILITY.md`](docs/product/REQUIREMENTS_TRACEABILITY.md).
These are the gaps the next team must close, most important first. Owner tags as in that file.

| # | Patent item | Gap today | What to do | Owner |
|---|---|---|---|---|
| 1 | **Claim 1: pre-emptive treatment from threshold-proximity forecasting** | Pipeline works, but the unit has never been seen reacting to *rising* pollution (the incense test was never done). The model is unvalidated on our PMS7003; on the 2 Dec data it was slightly worse than persistence (weak evidence) | Run controlled PM events (incense, cooking) with the service live. Record when the forecast flags, the fan start versus the threshold crossing, and the peak. Collect at least 2 weeks of real data and evaluate the model against persistence | service + dev1 |
| 2 | **Claims 1, 5, server (115): continuous server-side analysis** | The service runs on a laptop only. No forecast, history or alerts when it is off | Host `prediction-service.js` + sidecar on an always-on machine or cloud VM, with restart-on-failure and monitoring. Check free options first (free-for-dev list) | service |
| 3 | **Claim 10: edge keeps working during server outage** | SMART freezes on the last forecast. The staleness patch (fall back after 120 s) is written and host-tested but not flashed. No forecasting on the device | dev1 flashes the staleness patch. Later, add edge TPF using `firmware/lib/PuraCore/src/tpf.*` (reference, not integrated) | dev1 |
| 4 | **Claims 7–8: mist coordinated with sensing; PM sampled outside mist intervals** | Server-side only, SMART only, and mist is disabled live. Nothing in firmware. Settle time unmeasured: PM still read 86 µg/m³ 120 s after mist stopped | Measure the mist settle time on the unit. Enable mist in the policy with the measured value. Move PM/mist interval scheduling into firmware so it holds in every mode | dev1 + service |
| 5 | **Modes: Eco, Balanced, Power, Smart, Idle; mode categories (monitoring, purification, conditioning, predictive)** | Firmware has only ECO, POWER, SMART. Balanced and Idle are missing. Categories are not modelled | Define Balanced (fan duty cycle; relays are ON/OFF only) and Idle (monitor only). Add them to firmware, ESP2 screen, contract, rules validation and app | dev1 + app |
| 6 | **Claim 9 / (410): user-authorised control via the server** | App mode writes are ignored by ESP1 (stream bug). There is no manual fan/mist command path | dev1 flashes the stream fix. Decide whether to add a manual fan/mist path (contract + firmware + rules) | dev1 + app |
| 7 | **Claim 9 / (420): alerts and notifications** | Local notifications only while the app is running. No server-side push (FCM) | Send FCM pushes from the service on APPROACHING/EXCEEDED/ventilate, with the existing de-duplication | service + app |
| 8 | **(355)/(425): environment-adaptive thresholds and configuration** | Profiles exist in `tpf-profiles.json`, but only `home` is used. Timings are PLACEHOLDER. The app has no profile/threshold settings | Measure and set the timings. Add profile/threshold selection in the app, stored server-side | service + app |
| 9 | **Claim 5 / (325): historical and trend analysis** | 1-minute history only while the service runs. Trend is only the TPF slope. No recurring-pattern detection (time of day, cooking hours) | After hosting (gap 2), add daily/weekly pattern detection, and use it in the forecast and alerts | service |
| 10 | **Claim 2: local memory (285); device identity** | ESP1 keeps no local history (RAM only). It signs in as a new anonymous user every boot | Buffer readings in flash during outages and upload later. Give each device its own account (Dhruv's design in his repo's `firebase/FIRMWARE_CHANGE.md`) | dev1 |
| 11 | **Claims 4, 6: HEPA, activated carbon, ventilation** | Filters are passive in the fan path, not physically verified. There is no fresh-air ventilation; the fan recirculates, so CO2 can only raise a "ventilate" alert | Photograph and document the fitted filters. Decide whether ventilation hardware is in scope | dev1 |
| 12 | **Claim 3 / FIG. 5 steps 510–525 on the device: local evaluation and mode decision** | ESP1 only computes AQI and applies fixed mode outputs | Part of gap 3: edge decision logic mirroring `decision.js` | dev1 |
| 13 | **Device display of predictive insights** | ESP2's "Predictive" page says "No prediction data on the device yet" | ESP1 forwards the forecast summary (status, ETA, cause) to ESP2 over the existing UART JSON | dev1 |
| 14 | **Security (needed for any product)** | RTDB rules let any signed-in user, including anonymous ones, write controls, sensors and state, and grant themselves read access | Apply device accounts (gap 10), then deploy Dhruv's stricter rules. Never deploy them before the firmware change, or the unit is cut off | dev1 + service |
| 15 | **Model licence** | Models are trained on DALTON (AGPL-3.0, non-commercial research) | Retrain on our own data (gap 1) or get a licence review before any commercial use | service |

Simplifications to keep stating in any report: the AQI is a live CPCB-breakpoint estimate from PM2.5/PM10 (official
AQI uses 24-hour averages and at least 3 pollutants), and action thresholds (PM2.5 60, PM10 100 µg/m³) are the
24-hour NAAQS limits applied to instantaneous values.

## Working rules for this repo

- `main` is untouched since Feb 2026. Merge `wip/phase-3a-3c` with a normal merge commit (`git merge --no-ff`).
  Never squash or rebase: the dated history is evidence of the work timeline.
- Never force-push, rewrite or backdate commits.
- Do not run two programs that write `devices/<id>/forecast` or `controls` at the same time.
- The firmware is dev1's. Changes go to him as patches with tests, never flashed by someone else.
- Keep the repo private. The patent application is not yet published.

## Older notes

The sections that used to be here described the first app's v2 backend model (claim/pairing codes, anonymous guest
sign-in, a recommended data model with `fan_level`). They no longer match the live system and are not repeated.
See `docs/development/AUTHORIZATION_SECURITY.md` and git history for them.
