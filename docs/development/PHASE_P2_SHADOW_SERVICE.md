# PURA AIR Phase P2: prediction service (shadow mode) and P1b policy amendments

Date: 2 December 2026. Branch `wip/phase-3a-3c`, HEAD `fe2d5bd`. Uncommitted.
**The service was not started against production in this session.** It is built and tested offline
only. Not touched: `firmware/` (dev1), rules, production data.

## 1. Deliverables

| File | What |
| --- | --- |
| `backend/decision.js` | Owner decisions F1–F3 (`POLICY_VERSION = "p2-decision-1"`); see `PHASE_P1B_DECISION.md` §4 "Owner decisions" |
| `backend/config/tpf-profiles.json` | `device_stale_s` 120 added; `mist_max_on_s` 180; `pm_insufficient_hold_s` and `pm_refill_s` removed. All PLACEHOLDER |
| `backend/ingest-clean.js` | Additive. `device_fan`/`device_mist`/`device_mode`. A repeated counter (same upload) now takes the newest `state` for mist flags and device beliefs; reading values still keep the first receipt |
| `backend/prediction-service.js` (new) | Shadow service (§2) |
| `backend/test/prediction-service.test.js` (new) | 14 offline tests (§4) |
| Tests | `test/decision.test.js` (P1b tests superseded by F1/F3 rewritten, F1/F3 tests added); `test/ingest-clean.test.js` (+1 merge test) |
| `backend/package.json` | Service added to `check` and `test` |
| `docs/development/PREDICTION_SERVICE_RUNBOOK.md` (new) | Run/stop on the laptop, files, compare log, P3 gate |

## 2. Service design (`prediction-service.js`)

- **Start gate.** It needs `--device <id>` (validated) and `--i-approve-shadow-write`; otherwise it
  exits 2. Firebase is loaded only after the gate (tested by spawning the CLI with Firebase env vars
  removed).
- **Credentials.** It uses the existing `firebase.js` init and its env vars. If none is set, it uses
  the gitignored `backend/serviceAccountKey.json` (process-local env). An init failure prints only
  the error class name, never the path, URL or message.
- **Reads.** `onValue` listeners on `devices/<id>/sensors` and `devices/<id>/state`. Each event is
  stamped `received_at_ms = now()` and appended to `recordings/<id>-YYYY-MM-DD.jsonl` (UTC date) as
  `{received_at_ms, kind, sensors, state}`. Both latest snapshots are kept, so every line is
  self-contained.
- **Warm start.** On start it loads the last 30 min from today's and yesterday's file (corrupt lines
  skipped and counted), and reloads `recordings/<id>-policy-state.json`.
- **Every 5 s:**
  - `cleanSamples` (30 min history) → `tpf.evaluateParameter` for pm25, pm10, co2 (profile
    thresholds) → `decide`;
  - the policy state is persisted (atomic temp-file rename);
  - one comparison line is appended to `recordings/<id>-shadow-compare.jsonl`.
- **Write.** `set()` of `devices/<id>/forecast_shadow` at least every 30 s, and immediately when fan,
  mist or the alert set (type/parameter/status) changes. A failed write is retried at the next
  evaluation. The payload:
  `{fan, mist, aqi_10min, aqi_30min, calculated_at, tpf: {pm25|pm10|co2: {status, eta_s, confidence}},
  reasons, alerts, policy_version, profile, source: "shadow"}`.
  - `aqi_10min` / `aqi_30min` come from the existing `buildForecast`. Its input is the backend
    `calculateAqi` of the last 60 clean PM samples, excluding mist-contaminated and warm-up samples.
- **Write guard.** `ALLOWED_WRITE_PATHS = ['devices/<id>/forecast_shadow']`. `writeGuarded()` is the
  only caller of the adapter's `set()` and throws for every other path. No module code writes
  `forecast`.
- **Shutdown** (SIGINT/SIGTERM): listeners off, wait for an in-flight write, flush the policy state,
  then a final `{fan:false, mist:false, calculated_at, reasons:["service stopping"], policy_version,
  profile, source:"shadow"}`. A 10 s hard-exit guard covers a hung write.
- **Logging.** One start line, a status line every 30 s
  (`status device=fresh|stale|no-data last_counter=N fan=ON|OFF mist=ON|OFF write=ok|pending|fail(code)`),
  listener/evaluation errors as codes or names only, and one stop line. No payload dumps.

## 3. Amended policy (owner decisions)

- **F1.** Mist starts only with pm25 **and** pm10 CLEAR, at or below warn, and not rising.
  `mist_max_on_s` = 180. The blind window is mist ON plus `settle_s` + `pm_sense_s` (180 s), with
  reason "PM unmeasured (mist)". After it, the normal missing-data rules apply. `pm_refill_s` was
  removed.
- **F2.** The relaxed release is unchanged and remains the default.
- **F3.**
  - **Stale device** (no new counter for > `device_stale_s` = 120 s on receipt time, or no data):
    fan ON, mist OFF, "device data stale". This overrides min OFF.
  - **Fresh device, insufficient PM history:** hold the device's `state.fan`, mist OFF, "service
    warming up". A cold start with fresh device data never forces the fan ON (tested both
    hand-built and through the real pipeline).

## 4. Results (exact)

| Command | Before (HEAD `fe2d5bd`) | After |
| --- | --- | --- |
| `npm run check` | exit 0, 17 `node --check` targets | exit 0, 18 targets (+ `prediction-service.js`) |
| `npm test` | `tests 98 / pass 98 / fail 0` | `tests 116 / pass 116 / fail 0` |
| TPF shared vectors | — | regenerated output byte-identical to `firmware/test/fixtures/tpf_vectors.json` |

- **Where the +18 tests come from:** prediction service +14; decision +3 (15 → 18, with
  superseded tests rewritten); ingest-clean +1 (7 → 8).
- **Unchanged:** `tpf.test.js`, `forecast-eval.test.js`, `security.test.js`, `telemetry.test.js`
  and `sensor-recorder.test.js` are not edited.

**Service tests** (fake RTDB adapter, fake clock, temp directory, no network):

| # | Test |
| --- | --- |
| 1 | **Write guard:** 13 forbidden paths throw before I/O, including `forecast`, `controls`, `controls/mode`, `sensors`, `state`, `status`, `device_access/...`, `forecast_shadow/fan`, another device's shadow, the device root, `''` and a `..` traversal. Only `forecast_shadow` is written |
| 2 | **Source guard:** no `/forecast'`, `/forecast"` or `` /forecast` `` literal (the AQI module is required as `./forecast.js`); exactly two `.set(` (adapter + guarded call); one `rtdb.set(` call site; no update/remove/push/transaction/onDisconnect/Firestore; only `value` listeners on `sensors` and `state` |
| 3 | Requiring the module loads no Firebase |
| 4 | CLI refusals: four argument sets give exit 2, empty stdout |
| 5 | **30 s cadence:** writes at exactly 0, 30, …, 240 s with nothing changing. All payload keys and booleans checked; cold start reason "service warming up", fan never ON |
| 6 | **Immediate write on change:** stale device at 185 s written at 185 s (not 210 s), fan ON / mist OFF, "device data stale"; status line `device=stale last_counter=112 fan=ON mist=OFF write=ok` |
| 7 | **Immediate write when a CO2 ventilate alert appears:** not on a 30 s boundary; fan unchanged |
| 8 | **Warm start:** 40 min of recordings plus a corrupt line → exactly the 360 events of the last 30 min, `skipped_lines=1`, TPF CLEAR on the first evaluation, no warming-up |
| 9 | **Policy state persists across a restart** |
| 10 | **Reboot end to end:** warm-up zeros recorded but null in the compare log; the fan stays ON (PM 60) through the zeros; every event recorded (170 lines) |
| 11 | **Warming up holds the device fan** (ECO fan ON → shadow ON; SMART fan OFF → OFF); compare-line fields and order |
| 12 | **Failed write** reported as `fail(PERMISSION_DENIED)` and retried on the next evaluation |
| 13 | **Shutdown:** listeners removed; final payload exactly `{fan:false, mist:false, calculated_at, reasons:["service stopping"], policy_version, profile, source:"shadow"}`; state file written |
| 14 | **Logs** contain no URLs, keys or JSON |

**Synthetic closed loop** (`--tpf-synthetic` `actuation`, 5 seeds, SYNTHETIC ONLY, invented
model). Totals over 5 runs × 60 min:

| Family | TPF + decision (P2 policy) | Reactive baseline |
| --- | --- | --- |
| dry_clean | fan 0 min, mist 105 min, 0 fan activations, 1085 PM samples excluded | fan 273.33 min, mist 27.5 min, 165 activations |
| dry_cooking | fan 150.17 min, mist 50.67 min, 5 activations | fan 284.67, mist 16.17, 95 activations |
| humid_cooking | fan 180.17 min, no mist, 5 activations | fan 132.83, 8 activations |
| co2_occupancy | fan 0 min, 5 ventilate alerts | fan 0, no alerts |

The P1b policy gave 30 cold-start fan minutes in `dry_clean` and `co2_occupancy`; F3 removes them.
The TPF-versus-reactive block is unchanged.

## 5. Known limits and open points

- **Freshness on attach.** The first `value` event after attaching counts as a receipt. With no
  warm-start history, a dead device therefore looks fresh for up to 120 s after the service starts.
  With history, the earlier receipt time is kept and staleness is right.
- **Mist flag timing.** ESP1 writes `sensors` then `state` per upload. The service merges state into
  the same counter's sample, but a mist change that lands in a later upload is still at most one
  upload (about 5 s) late.
- **Null fields.** RTDB drops `null` children on `set()`, so readers of `forecast_shadow` must treat
  a missing `aqi_10min`, `aqi_30min` or `eta_s` as null.
- **mq135 is not evaluated.** Its TPF needs ≥ 1 h of baseline and the service keeps 30 min.
- **Recordings grow one file per UTC day** with no pruning. Test temp directories are left in the
  OS temp folder.
- **Admin credentials can write anywhere.** The single-path guarantee is code-level (guard plus
  tests).
- **Not proven:** real-data behaviour, every PLACEHOLDER value, and the production database
  URL/project match (runbook §2).
- **The P3 gate** for live `forecast` writes: dev1's OK, the ESP1 staleness patch flashed, a
  reviewed shadow run, owner-confirmed values (runbook §7).
