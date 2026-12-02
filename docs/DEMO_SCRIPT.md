# PURA AIR — 5-Minute Live Demo Script

**Total Duration:** 5:00  
**Props / Setup:** Powered `TEST-001` ("Library") unit in `SMART` mode, Samsung phone running PURA AIR debug APK, laptop terminal in `C:\dev\PuraAir\backend`.

---

## 0:00 – 0:45 | Problem & System Overview
**[SHOW ON SCREEN]:** Slide or architecture diagram (`ESP1/ESP2 -> RTDB -> Prediction Service -> App`), plus the powered `TEST-001` unit.

> "Indoor air purifiers normally wait until pollution is already bad before turning on, and ultrasonic misting can fool optical PM sensors into false high readings. PURA AIR solves this with Threshold-Proximity Forecasting — predicting when PM2.5, PM10, or CO2 will cross limits and starting filtration pre-emptively."
>
> "On our `TEST-001` prototype, ESP1 and ESP2 sample PM, CO2, humidity, temperature, and MQ135 every second and push to Firebase Realtime Database every five seconds. Our Node.js prediction service reads that stream, cleans warm-up and mist-contaminated readings, runs TPF, and publishes compact control decisions back to `forecast`."

---

## 0:45 – 1:45 | Mobile App Walkthrough (`TEST-001` Live Dashboard)
**[SHOW ON SCREEN]:** Samsung phone opened to `TEST-001` Dashboard tab (while prediction service is stopped so Prediction card shows offline).

> "Here is the PURA AIR Android app connected to `TEST-001`. Because the legacy firmware only sends uptime rather than real clock time, the app tracks freshness using phone receipt time — showing `Online` and the exact age of the latest reading."
>
> "At the top we show the Indian AQI card: the CPCB breakpoints applied to live PM2.5 and PM10, with its category colour and dominant pollutant. It's an estimate — the official AQI uses 24-hour averages — and the app says so. Below it are rounded live sensor readings — integer PM values, zero-decimal CO2 and humidity, and one-decimal temperature — with automatic warm-up zero suppression after a reboot."
>
> "Notice the `Prediction` card right now: the unit is in `SMART` mode, and because the prediction service is currently stopped, it clearly tells the user: `SMART mode, prediction offline: fan not being controlled`."

---

## 1:45 – 3:00 | Prediction Method & Safety Design
**[SHOW ON SCREEN]:** Terminal showing `backend\config\tpf-profiles.json` (or `PREDICTION_SERVICE_RUNBOOK.md`) and `npm test` / `flutter test --no-pub` summary.

> "Under the hood, our prediction pipeline applies a median-of-three filter and exponential smoothing over a five-minute window, then fits a linear slope and R-squared confidence score against owner-set thresholds — India NAAQS 24-hour limits of 60 micrograms per cubic meter for PM2.5 and 100 for PM10 applied to instantaneous readings, and 1500 ppm CO2 for ventilation alerts."
>
> "Mist stays disabled in live mode (`mist_enabled: false`) as a safety guard, and our policy applies hysteresis — three consecutive triggers to turn the fan on, and a five-minute calm release hold to avoid short-cycling."
>
> "Before touching hardware, all 147 backend tests, 88 Flutter app tests, and 472 shared C++/JavaScript TPF parity evaluations pass."
>
> **[SHOW ON SCREEN]:** the History tab, range **6 h**: PM2.5 and PM10 with the 60 / 100 action lines and CO₂ for the 2 Dec runs.
>
> "Every minute the service runs, it stores a one-minute average of the clean samples in Firestore; mist-contaminated and reboot-warm-up readings are left out. These are our 2 December runs; the gaps are Wi-Fi outages at the unit's site."

---

## 3:00 – 4:15 | Live Control Demo & Real Test Results
**[SHOW ON SCREEN]:** Start `node prediction-service.js --device TEST-001 --live --i-approve-shadow-write --i-approve-live-forecast` in PowerShell, wait ~10 s for `device=fresh`, then show the phone's `Prediction` card flipping to fresh (`Fan controlled by prediction`) alongside `TEST-001` status.

> "Now let's start the prediction service in `--live` mode. Every 5 seconds it evaluates the incoming stream, and every 25 seconds — or immediately on any change — it publishes a compact payload under 700 bytes to `devices/TEST-001/forecast`."
>
> "Look at the phone: within seconds, the Prediction card updates to `Fan controlled by prediction`, displaying per-parameter `CLEAR`, `APPROACHING`, or `EXCEEDED` chips, ETAs when approaching, and the decision reason."
>
> "In our 1.021-hour shadow run on `TEST-001`, we achieved 735 evaluations with zero stale periods and 100% SMART agreement. In our 1.117-hour live control run, once the unit was online, 519 out of 520 fresh evaluations agreed — and when the service switched the fan off, the unit's relay followed within 5 seconds."

---

## 4:15 – 5:00 | Graceful Stop, Honest Limitations & Next Steps
**[SHOW ON SCREEN]:** Run `New-Item -ItemType File recordings\STOP-TEST-001`, show `prediction service stopped mode=live write=ok` in `live-run.log`, and show the app returning to `prediction offline`.

> "To stop safely on Windows, we create the `STOP-TEST-001` file. On the next tick, the service writes a fail-safe `fan: false, mist: false` payload, cleans up the stop file, and exits cleanly."
>
> "We are also transparent about current limitations: app mode taps aren't yet read by the flashed ESP1 stream, the firmware staleness patch isn't flashed yet, production RTDB rules still need device-identity hardening with dev1, and our first live run uncovered a reconnect warm-up echo that switched the relay about 36 times in three minutes — that broke our own abort rule. It's fixed: the service now holds its own decision while warming up, and a regression test replays that exact recording."
>
> "Next steps are flashing dev1's firmware updates, moving the service from the laptop to the cloud, and tuning thresholds on multi-day household data. Thank you."
