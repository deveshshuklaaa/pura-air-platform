# Forecast model on our own device: first check (2 Dec 2026 recording)

Offline and read-only: `node backend/scripts/model-eval.js` (re-run it to reproduce; it needs the
sidecar venv, see `ai-sidecar/README.md`). Run on 4 Dec 2026 with models `fc-1.0.0` / `cz-1.0.0`.

## Data

- `backend/recordings/TEST-001-2026-12-02.jsonl` (gitignored), the read-only recording of the 2 Dec runs.
- 1,135 cleaned samples (5 s uploads) = about **95 minutes** of data in four pieces between 11:17 and
  16:56 UTC, with gaps of 1.8 h, 24 min and 1.6 h. No reboots, no mist (no contaminated PM).
- **Mostly clean air**: PM2.5 28 to 45 ug/m3 (mean 34.5). There was no pollution event: no cooking, no
  smoke, PM2.5 never reached the action level of 60.

## Method

- An origin every 60 s (338). At each, the sidecar gets the last 180 min of cleaned samples up to the
  origin, exactly as the prediction service sends them. It answers only after 20 minutes of recent data
  in a piece (the runtime's warm-up) and with a reading in the last 10 minutes: 98 origins got a forecast.
- Truth: mean clean PM2.5 within +-2.5 min of origin + horizon (the model card's 5-minute target), with
  data in at least 4 of those 5 minutes. Persistence: mean PM2.5 in the minute before the origin.
- Model and persistence are scored on the same origins.

## Result

| Horizon | n | MAE model (ug/m3) | MAE persistence (ug/m3) | Skill vs persistence | Truth inside p10-p90 |
|---|---:|---:|---:|---:|---:|
| 10 min | 56 | 0.99 | 0.83 | -19% | 100% |
| 30 min | 17 | 2.23 | 1.61 | -38% | 100% |

## What this says

- On this data the model was slightly **worse than "no change"** at both horizons. The errors are about
  1 to 2 ug/m3 in air that barely moved, where persistence is very hard to beat; the source model card
  also reports little gain in clean air.
- The p10-p90 range always contained the truth, so the range was wide enough here (it may be too wide).
- This is **weak evidence**: about 2 hours of one room, mostly clean air, 56 and 17 scored points, no
  event of the kind the model exists for (rising PM before an alert). It says nothing yet about early
  warning on our sensor.
- It is the **first check of these models on PMS7003 data**. They were trained on DALTON homes with
  different sensors, and nobody has compared the two sensors.
- The cause model was not scored: there were no labelled events.

Consequence for the product: the model may only add early APPROACHING evaluations toward the existing
trigger count (`backend/decision.js`); TPF and every safety rule stay in charge, and the model's effect on
the real unit has to be shown in a shadow check and a recorded event before relying on it.
