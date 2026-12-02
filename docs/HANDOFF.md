# PURA AIR — Developer & Operations Handoff

**Branch:** `wip/phase-3a-3c`  
**Code Base Commit:** `e6ee17b` (fan-oscillation fix, Indian AQI, Firestore history), docs tagged `v1.0.1-demo`

---

## 1. Key Contract & Runbook Pointers

- **RTDB Data Contract (flashed ESP1/ESP2):** [PURA_AIR_RTDB_CONTRACT.md](file:///c:/dev/PuraAir/docs/development/PURA_AIR_RTDB_CONTRACT.md)
- **Prediction Service Runbook:** [PREDICTION_SERVICE_RUNBOOK.md](file:///c:/dev/PuraAir/docs/development/PREDICTION_SERVICE_RUNBOOK.md)
- **App Legacy Compatibility Spec:** [PHASE_3D_APP_LEGACY_COMPAT.md](file:///c:/dev/PuraAir/docs/development/PHASE_3D_APP_LEGACY_COMPAT.md)
- **Requirements Traceability Matrix:** [REQUIREMENTS_TRACEABILITY.md](file:///c:/dev/PuraAir/docs/product/REQUIREMENTS_TRACEABILITY.md)
- **Final Report:** [FINAL_PROJECT_REPORT.md](file:///c:/dev/PuraAir/docs/FINAL_PROJECT_REPORT.md)

---

## 2. Environment Variables & Credential Locations (Names Only)

Never commit or print credential contents.

| Item | Purpose | Location / Variable Name |
| --- | --- | --- |
| Firebase Admin SDK key | Backend RTDB read/write and Firestore history writes (`prediction-service.js`, `scripts/backfill-history.js`) | `backend/serviceAccountKey.json` (gitignored), or env vars `FIREBASE_SERVICE_ACCOUNT_PATH` / `FIREBASE_SERVICE_ACCOUNT_JSON` |
| Firebase RTDB URL | Target RTDB instance for backend scripts | Env var `FIREBASE_DATABASE_URL` |
| Android Firebase client config | Mobile app Firebase connection | `android/app/google-services.json` |
| Flutter Firebase options | Generated Flutter client options | `lib/firebase_options.dart` |

---

## 3. How to Run

### 3.1 Automated Tests & Static Checks

```powershell
# Backend syntax check (22 targets) + 147 unit/integration tests
cd C:\dev\PuraAir\backend
npm run check
npm test

# Flutter static analysis + 88 unit/widget tests
cd C:\dev\PuraAir
flutter analyze --no-pub
flutter test --no-pub
```

### 3.2 Build & Install Android App

```powershell
cd C:\dev\PuraAir
flutter devices
adb devices -l
flutter build apk --debug
adb install -r build\app\outputs\flutter-apk\app-debug.apk
```

### 3.3 Prediction Service (Laptop-Hosted)

```powershell
cd C:\dev\PuraAir\backend
$env:FIREBASE_DATABASE_URL = "https://<project>-default-rtdb.firebaseio.com"

# 1. Shadow mode (writes devices/TEST-001/forecast_shadow only; safe, no relay control)
node prediction-service.js --device TEST-001 --shadow --i-approve-shadow-write

# 2. Live mode (writes forecast AND forecast_shadow; drives relays when unit is in SMART)
node prediction-service.js --device TEST-001 --live --i-approve-shadow-write --i-approve-live-forecast

# Graceful stop on Windows (writes fan:false, mist:false, deletes stop file, exits 0)
New-Item -ItemType File recordings\STOP-TEST-001

# Summarize compare log (acceptance includes max_fan_switches_any_10min <= 6)
node scripts\compare-summary.js recordings\TEST-001-shadow-compare.jsonl

# Firestore history backfill from local recordings (dry run first; idempotent)
node scripts\backfill-history.js --device TEST-001 --dry-run
node scripts\backfill-history.js --device TEST-001 --i-approve-history-write
```

If `flutter build apk` fails with `Unable to establish loopback connection`, set
`$env:JAVA_TOOL_OPTIONS = "-Djdk.net.unixdomain.tmpdir=C:\dev\gradle-tmp"` (an existing folder) for that terminal.

---

## 4. Status Summary

### Done
- `backend/ingest-clean.js`, `backend/tpf.js`, `backend/decision.js` (`p2c-1`: warm-up echo fixed, regression test from the 2 Dec log), `backend/prediction-service.js` (+ 1-minute Firestore history), `backend/history.js`, `backend/cpcb-aqi.js`, `backend/scripts/compare-summary.js` (+ `max_fan_switches_any_10min`), `backend/scripts/backfill-history.js`, and Windows `STOP-<id>` shutdown support (`147/147` backend tests passing).
- Flutter legacy compatibility (`lib/models/legacy_telemetry.dart`, `lib/screens/device_dashboard_screen.dart`, `lib/widgets/aqi_indicator.dart`, `lib/screens/home_shell.dart`): receipt-time freshness, warm-up zero handling + `> 2 min` stuck sensor warning, Indian AQI card (CPCB breakpoints, live estimate; firmware AQI not shown), `Prediction` card with 90 s freshness + SMART offline notice (aqi_10min/30min hidden), History charts (PM2.5/PM10 with action lines, CO₂; 1 h / 6 h / 24 h), display rounding, and 15-min de-duplicated local alerts using CPCB category names (`88/88` Flutter tests passing).
- 2 Dec history backfilled: `109` docs in `devices/TEST-001/history` (owner-approved); owner confirmed the AQI card and History charts on the phone.
- 60-min shadow run (`1.021 h`, `735` evaluations, `100%` SMART agreement, `0` stale periods) and live control run (`1.117 h`, `804` evaluations; `519/520` = `99.8%` fresh SMART agreement, `5.01 s` relay follow verified on `TEST-001` and phone app).

### Remaining
- Review the deployed Firestore rules (they differ from repo `firestore.rules`; see report §7.4) and deploy one reviewed set.
- Firmware (`dev1`, handed over): flash `calculated_at` staleness check (contract §7, **not flashed**), wire `controls/mode` stream so phone mode taps switch the unit, assign fixed device identity, and integrate edge mist/PM scheduling.
- Tighten production RTDB security rules jointly with fixed device identity.
- Host `prediction-service.js` on a cloud/always-on runtime and tune `PLACEHOLDER` timings using polluted/high-CO2 real recordings.

---

## 5. Open Risks

1. **No ESP1 Staleness Patch:** If the live service crashes without sending its shutdown write, a unit in `SMART` holds its last `forecast` booleans indefinitely (`mist_enabled` is `false`, so worst case is a stuck fan ON/OFF until manual button switch to `ECO`).
2. **Open RTDB Production Rules:** Any signed-in user (including anonymous auth) can write `controls`, `sensors`, and `state` and grant themselves `device_access`; app owner checks are UI-side only.
3. **App Mode Commands Ignored by Flashed ESP1:** Phone mode buttons update RTDB `controls`, but the flashed firmware does not act on the stream; mode changes require physical ESP2 buttons. Fix handed to dev1.
4. **History Only While the Service Runs:** the laptop-hosted service is the only history writer; gaps mean it was not running (or the unit was offline: the 2 Dec drop-outs were Wi-Fi outages at the unit's site).
5. **Fixed: Warm-Up Echo (2 Dec):** ~36 real relay switches in ~3 min on reconnect, breaching that run's abort rule (> 6 per 10 min). Fixed in `p2c-1`; regression test replays the recorded window.
6. **Unvalidated Timing Constants & Disabled Mist:** Timing thresholds are placeholders and misting (`mist_enabled=false`) has not been physically tested in live mode.
