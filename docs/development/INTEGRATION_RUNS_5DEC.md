# Integrated model on the unit: shadow checks and live demo (4–5 Dec 2026)

Unit `TEST-001`, flashed legacy ESP1/ESP2 build. Service `backend/prediction-service.js` with the AI sidecar
(`fc-1.0.0` / `cz-1.0.0`), policy `p3a-1`, profile `home`, `mist_enabled: false`. The laptop hosted the
service. Recordings and logs are in `backend/recordings/` (gitignored, kept local):
`int-shadow*.log`, `int-shadow*-compare.jsonl`, `int-live.log`, `int-live-compare.jsonl`.
Summaries come from `node scripts/compare-summary.js <file>`; model availability is the share of
compare lines with `model.status == "fresh"`.

## Acceptance used (Phase C)

1. 0 stale periods after the first device update.
2. At most 6 fan switches in any 10 minutes.
3. Model available in at least 90% of evaluations. The model needs 20 minutes of recent data before it
   forecasts (`WARMUP_MIN = 20`, 75% coverage, in `ai-sidecar/pura_ai/features.py`), so a run starting
   without recent recordings cannot reach 90% over its first 20 minutes. The owner approved measuring it
   **after the 20-minute warm-up**, in a 50-minute run (20 warm-up + 30 measured). Whole-run figures are
   given too.
4. The reasons make sense (manual check).

## Runs

| Run | Window (UTC) | Evaluations | Result |
|---|---|---:|---|
| C-1 shadow (30 min planned) | 4 Dec 19:09–19:12, then 21:23 | 43 | **Invalid.** The laptop slept from about 19:12 to 21:23; one 7,859 s gap, one stale line on wake. The model never forecast (0/43: still inside its 20-min warm-up). The shutdown write did not finish within the 10 s hard-exit, so the service exited 1 and left its stop file and a `forecast_shadow` `fan:true` (shadow only, which the unit does not read; cleared by the next run) |
| C-2 aborted restart | 5 Dec 06:05–06:06 | 7 | Started **without `--no-history`** by mistake, stopped within a minute. Its shutdown flush wrote **one Firestore history doc** that the shadow phase was not authorised to write: `devices/TEST-001/history/1796450760000` (06:06 minute, a real reading). The owner chose to keep it |
| C-3 shadow, 50 min | 5 Dec 06:07:45–06:57:35 | 598 | **Fail.** 0 gaps, 3 fan switches (max 1 in any 10 min). The unit went off line at 06:49:04 (site Wi-Fi down, owner-confirmed): one stale period of 510 s. Model: first forecast at 06:20:56 (13.2 min), 86.6% after the 20-min warm-up (310/358), 65.6% overall. The model was unavailable 06:39:58–06:43:58 while mist ran (see below) |
| C-4 shadow, 50 min | 5 Dec 07:46:53–08:37:27 | 607 | **Pass.** 0 gaps, 0 stale periods, 1 fan switch (max 1 in any 10 min). Model: first forecast at 08:00:59 (14.1 min), then **100% after the 20-min warm-up (367/367)**, 72.2% overall. Reasons: `PM clear` 436, `PM clear, model unavailable` 71, `fan on: release hold` 60, `service warming up` 39, `fan off: PM clear` 1. PM2.5 45–50, CO2 394–507 ppm, no mist, no cause label |
| D live demo, 20 min | 5 Dec 09:00:47–09:20:49 | 241 | Ran to the 20-min limit; no abort rule tripped. Details below |

All runs ended with `history=off` except D (history allowed in Phase D) and C-2 (the mistake above).

## C-3: mist and PM (observed)

- At 06:15:35 (about 5 s, in SMART) and from 06:39:53 to 06:41:03 the unit reported mist on while the
  service wrote `mist:false`; around 06:40 its mode also flicked between SMART and POWER (consistent with
  someone using the unit's buttons; not confirmed).
- Raw PM2.5 rose from 42 to 124 µg/m³ during the mist. The cleaner flagged those samples
  (`PM unmeasured (mist)`), as intended, and the model had no usable PM for that window.
- When the 120 s settle ended (06:43:08), PM2.5 still read 86, and the shadow decision turned the fan on
  (`fan on: pm25 EXCEEDED`). Whether that was mist residue or real particles is not known. It is one
  observation that the placeholder `settle_s = 120` may be too short for this unit.

## D: live demo (observed facts only)

- Unit in SMART. Command: `node prediction-service.js --device TEST-001 --live --i-approve-shadow-write
  --i-approve-live-forecast` (history on). Hard-abort watcher armed for > 6 fan switches in 10 min, device
  stale > 2 min, or the same write error 3 times.
- Warm-up ended 09:05. At 09:02:12 the unit misted for about 5 s while the service was writing
  `mist:false`, so PM was set aside for the 120 s settle.
- **The incense test did not happen**: the stick was not lit (owner). PM2.5 stayed 47–52, CO2 390–502 ppm.
- Fan decision OFF throughout; device fan off throughout; **0 fan switches**; SMART agreement 241/241
  (100%); 0 stale periods; 0 write failures.
- Model: first forecast at 09:14:53 (about 14 min, no recordings existed for 08:37–09:00), then fresh in
  72/72 evaluations. p50 at 10 min 46–48 and at 30 min 47–48 against an actual 47–48. No cause label.
- Stop at 09:20:50 via the stop file. Final write `{fan:false, mist:false, reason:"service stopping",
  v:"p3a-1"}` landed at 09:20:54 on `forecast` and `forecast_shadow`; exit 0. The owner had the unit set
  to ECO afterwards.
- 21 Firestore history docs written (09:00–09:20).

## What this shows, and what it does not

- The integrated decision (TPF + model trigger) ran on the real unit for 50 minutes in shadow and
  20 minutes live without oscillation, stale data or write errors, and released correctly in clean air.
- The model's forecasts tracked steady air closely.
- **Not shown:** any response to rising pollution. No pollution event happened in C-4 or D, so the
  model's early-warning value and the cause classifier remain unverified on this unit. The model is
  still unvalidated beyond the offline check in `MODEL_EVAL_2DEC.md` (where it was slightly worse than
  persistence on weak evidence).
- The laptop-hosted service is fragile: sleep (C-1) and site Wi-Fi (C-3) each broke a run.
