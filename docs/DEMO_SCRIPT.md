# PURA AIR — 5-Minute Live Demo Script (`v1.1-integrated`)

**Total Duration:** 5:00  
**Props / Setup:** Powered `TEST-001` ("Library") unit in `SMART` mode; Samsung phone running the **new app**
(`app/`, built with `--dart-define=BACKEND=rtdb`); laptop terminal in `C:\dev\PuraAir\backend` with the AI sidecar
set up (`ai-sidecar\README.md`) and the laptop set not to sleep. Optional: one incense stick and a lighter, used
by dev1 about 1 m from the unit in a ventilated room.

**Before the audience arrives (≥ 20 min ahead):** start the service in **shadow** mode with `--no-history`, so the
model has its 20 minutes of recent data when the demo starts (it reloads recent recordings on restart). Stop it
with the stop file just before the demo.

---

## 0:00 – 0:45 | Problem & System Overview
**[SHOW ON SCREEN]:** Architecture (`ESP1/ESP2 -> RTDB -> prediction service + AI sidecar -> RTDB -> app`) and the
powered unit.

> "Purifiers usually wait until the air is already bad, and ultrasonic mist fools optical PM sensors. PURA AIR
> forecasts when PM2.5, PM10 or CO2 will cross a limit and starts filtering early."
>
> "The unit uploads its readings every five seconds. Our prediction service cleans them (reboot zeros, mist
> contamination), runs threshold-proximity forecasting, and asks a learned PM2.5 forecast model, built by our
> teammate Dhruv Sharma, for the next 10, 30 and 60 minutes. The decision goes back to the unit."

---

## 0:45 – 1:45 | The App (new UI on live data)
**[SHOW ON SCREEN]:** the new app, Home tab, while the service is stopped.

> "This is the new app, Dhruv's design, running on our live data path. Freshness comes from when the phone
> receives a new reading, because the legacy firmware only sends uptime."
>
> "The AQI is the Indian national AQI, computed with CPCB breakpoints from PM2.5 and PM10. It is a live estimate;
> the official index uses 24-hour averages."
>
> "With the service stopped, the app says so: 'Prediction offline', with how long ago it last updated. It never
> shows a stale forecast as current."

**[SHOW]:** Control tab: ECO / POWER / SMART only, the note that the flashed unit does not yet act on phone mode
commands, and the confirmation line ("Sent. Waiting for the device to report …"). Manual mode and device
management are hidden on purpose.

---

## 1:45 – 2:45 | Method & Safety
**[SHOW ON SCREEN]:** `backend\config\tpf-profiles.json` and the test summary.

> "TPF fits a trend over the last five minutes against owner-set limits: 60 µg/m³ PM2.5 and 100 PM10 (India's
> 24-hour limits applied to live readings), 1500 ppm CO2 as a ventilation alert only."
>
> "The model can only add a warning: if its median forecast reaches the PM2.5 limit while rising, that counts like
> one TPF warning toward three in a row. It never switches the fan by itself, and every safety rule comes first:
> the stale-data fail-safe, minimum on and off times, and mist stays disabled."
>
> "Before any hardware run, the backend, sidecar and both app test suites pass."

---

## 2:45 – 4:00 | Live Control
**[SHOW ON SCREEN]:** start

```powershell
node prediction-service.js --device TEST-001 --live --i-approve-shadow-write --i-approve-live-forecast
```

then the phone.

> "Live mode writes the decision the unit follows in SMART. On the phone: 'Prediction live (TPF + model)' with
> the reason, and on the Forecast tab the model's PM2.5 band for 30 minutes. The app also says the model was
> trained on the DALTON indoor dataset and is not yet validated on this unit."

**Optional (dev1):** light one incense stick about 1 m away for one minute, then put it out. Watch PM2.5, the
TPF status, the model band and the fan decision. If nothing rises, say so.

> "Our results so far: on 2 December the unit's relay followed the service within 5 seconds. On 5 December,
> with the model, a 50-minute shadow check passed with zero stale periods, and a 20-minute live run had zero
> fan switches and 100% agreement with the unit. No pollution event happened in those runs, so we have not yet
> shown the model warning early."

---

## 4:00 – 5:00 | Stop, Limitations, Next Steps
**[SHOW ON SCREEN]:** `New-Item -ItemType File recordings\STOP-TEST-001`, the log line
`prediction service stopped mode=live write=ok`, and the app returning to "Prediction offline". Then set the unit
to ECO.

> "Stopping writes a final fan-off, mist-off decision and exits cleanly."
>
> "Honest limitations: the model is not validated on our sensor yet (offline it was slightly worse than 'no
> change' in clean air); it was trained on DALTON data licensed for non-commercial research; the service runs on a
> laptop; phone mode commands and the firmware staleness check wait on dev1's firmware fix; and device-account
> security needs a firmware change too."
>
> "Next: a recorded pollution test with the model in shadow, cloud hosting, and the firmware fixes. Credits: the
> app UI and models are Dhruv Sharma's, the hardware and firmware dev1's. Thank you."
