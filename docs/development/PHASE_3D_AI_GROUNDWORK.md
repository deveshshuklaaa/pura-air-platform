# PURA AIR Phase 3D-AI: forecasting groundwork

Date: 1 December 2026. Branch: `wip/phase-3a-3c`. HEAD at entry: `4c38a9c`.

Scope: provenance audit, an offline evaluation harness, and a recorder design. No model was trained.
No accuracy claim is made. No commit, push, deploy, or production Firebase read or write was done.
`backend/forecast.js`, `durable-telemetry.js` and `server.js` are unchanged (`git diff --stat` is empty for all three).
The recorder was written but never run.

## 1. Honest status

- **No real dataset exists.** The repository has no recorded sensor time series. The only
  "history" anywhere is synthetic: emulator fixtures, `simulator.js` output, and placeholder keys
  in an old export (§2.4).
- **Today's forecast is a prototype linear trend.** `buildForecast()` fits a least-squares line
  through the last 60 v1 indicator points. It projects that line to +10 and +30 minutes and clips
  the result to 0–500. Nobody has measured how accurate it is on real air.
- **Legacy SMART mode has no known input.** The archived ESP1 firmware expects boolean
  `forecast/fan` and `forecast/mist`. No code found anywhere writes them (§2).
- The harness in §3 measures error against what the sensor itself reports later. Even on real data,
  its numbers would show forecast consistency, not that the sensor is accurate. Also, PM channel
  labels on the flashed firmware are still unresolved (Phase 3D-A finding N2).

## 2. Provenance audit: who writes `devices/*/forecast/fan` and `forecast/mist`?

**Finding: no writer was found.** Nothing in this repository, in any commit of its history, or in
the local legacy archives writes `fan` or `mist` under `forecast`. The archived firmware itself
says something called "the AI model" writes them. No such model, service or script was found.

### 2.1 What was searched

| Source | Method | Result |
| --- | --- | --- |
| Current tree (code, tests, scripts, docs, rules, Flutter `lib/`, `firmware/`) | `Grep forecast` (31 files), read every non-doc hit | Readers and fixtures only. No `fan`/`mist` under `forecast`. |
| Full history, all refs (10 commits, 4ea2868 → 4c38a9c) | `git log -p --all -S "mist"`; `git log -p --all -S "forecast"` (non-doc); `git grep` of every commit's tree for `forecast` within 80 chars of `fan`/`mist` | `mist` appears only as a **controls/state** field. The `git grep` across all commits returned no matches. |
| Every committed `database.rules.json` (e5ec5da, 410342f, 6359a2f, current) | read | `devices/$id/forecast` has `".write": false` in every version. So only rule-bypassing credentials (Admin SDK, legacy DB secret) can write it. These are the repo's rules; the **deployed** production rules were not read. |
| `firebase.json` | read | No `functions` section. This repo has never contained Cloud Functions. |
| `C:\Users\DEVESH SHUKLA\Downloads\esp1_codebase.zip` (SHA-256 7a034aa9…) | read in place with Python `zipfile` (no extraction, `config.h` and `.git/` contents skipped) | Reader only (§2.2). |
| `…\Downloads\AirMonitor.zip` (ESP2) | same | No `forecast` reference. ESP2 obeys `FAN:`/`MIST:` serial commands from ESP1. |
| `…\Downloads\PuraAir.zip` (2026-02-01, an older Kotlin Android app) | `.kt` sources grepped in place | Reads `prediction/risk`, `prediction/pm25_slope`, `prediction/co2_slope`, `control/mode`; writes only `history/*`. No `forecast` writes. |
| `…\Downloads\pura-air-default-rtdb-export.json` (file date 2026-03-05) | **key names and value types only**, no values printed (§2.4) | `forecast` exists without `fan`/`mist`. |
| Sibling folders under `C:\dev` and `Downloads` | filename search only (`*forecast*`, `*predict*`, `*.ipynb`, `*pura*`), depth 3 | Nothing PURA-related except the files above. Patent and search-report documents about a "predictive indoor air quality management system" exist but were not read. They are specifications, not code. |

### 2.2 The only consumer: archived ESP1 firmware

`esp1_codebase/cloud_client.cpp` `readForecastOutputs()`, called every 5 s in SMART mode:
it reads `/devices/<id>/forecast`, needs both `fan` and `mist` to be present, and otherwise prints
`Forecast has no fan/mist fields yet` and leaves outputs unchanged. Its header comment says the AI
model writes the forecast node and ESP1 never writes it. The comment's example payload is
`{aqi_10min, aqi_30min, calculated_at: 1771442810877, fan, mist}`.

`1771442810877` is **2026-02-18T19:26:50.877Z**. That is one day before commit `e5ec5da`
("ready for running on cloud", 2026-02-19). The `server.js` in that commit writes `forecast` as
exactly `{aqi_10min, aqi_30min, calculated_at}`. *Inference, not proof:* the example was probably
copied from this repo's backend output, with `fan`/`mist` added to describe an intended contract.
It does not show that any writer ever existed.

### 2.3 Every forecast writer this repo has had would erase `fan`/`mist`

- Legacy `server.js` (c0bf904 → 410342f): `rtdb.ref('devices/<id>').update({ state, forecast })`.
  A multi-key `update()` **replaces** the whole `forecast` child, so any third-party `fan`/`mist`
  would be deleted on the next ingest.
- Current `durable-telemetry.js`: the RTDB transaction returns `{...current, forecast: {...} | null}`.
  That also replaces the whole node, and it writes `null` until there are two distinct timestamps.
- So even if an external writer exists, it would conflict with this backend whenever both run.
  This adds to Phase 3D-A finding N7: if this backend owns `/forecast`, legacy SMART never actuates.

### 2.4 Local RTDB export (structure only)

I read only key names and value types from the local export. This is a file already on the laptop,
not a Firebase connection. Its contents are production-derived, so this is disclosed here.

- `devices/TEST-001`: children `controls, forecast, raw, state`. `forecast` keys are
  `aqi_10min, aqi_30min, calculated_at` (all ints). **No `fan`/`mist`.** There is no `sensors`
  node; the archived ESP1 writes `/sensors`, so at export time either that firmware was not
  running against this database or the export predates it.
- `devices/test-002`: same `forecast` shape, no `fan`/`mist`.
- `devices/device_001`: a **different schema**:
  - `control {authority, fan:bool, manual_mode, mist:bool}`
  - `prediction {co2_15min, pm25_15min, forecast_window_min}`
  - `decision_trace {authority, decision_type, explanation, inputs{…}, mode_selected, timestamp}`
  - `computed`, `realtime`, `thresholds`, `health`, `alerts`
  - `history` keyed `1700000001…`, which looks like a placeholder or seed.

  Something produced `device_001` with `fan`/`mist` booleans and a "decision trace". That
  something is the strongest lead, but it wrote `control/fan` and `control/mist`, **not**
  `forecast/fan` and `forecast/mist`.

### 2.5 Where the writer might live (unverified leads, in rough order)

1. Whatever produced `device_001` (`prediction`, `decision_trace`, `control/{fan,mist}`). This
   could be a Python or notebook "decision engine" run elsewhere with Admin credentials.
2. The ESP1 archive's git remote, `github.com/OnlyArnavHere/Pura-Air-ESP1`, or that account's
   other repositories. The archive's own history has one commit (Phase 3D-A §3.4). This was not
   fetched.
3. Cloud Functions deployed to the Firebase project from another source tree. `firebase.json`
   here has none. Checking would need a production read such as `firebase functions:list`;
   not done.
4. Manual edits in the Firebase console during demos.
5. Nothing at all. The 2026-03-05 export shows no `fan`/`mist`, which fits SMART mode having
   never actuated from the cloud.

**Needed from the team:** who wrote `device_001`, and whether `forecast/fan` and `forecast/mist`
were ever set by anything other than hand.

## 3. Evaluation harness: `backend/scripts/forecast-eval.js`

```
node scripts/forecast-eval.js --input <series.csv|series.json> [--history-limit 60] [--tolerance-ms 60000]
```

**Input.** Rows `{t_epoch_ms, pm25, pm10, aqi}`. CSV needs those four header names; extra
columns are ignored and a blank cell means missing. Rows without a finite timestamp are dropped
and counted. Rows are stably sorted by time. Only local files are read; Firebase is never touched.

**Models.**

| Name | Definition | Fields |
| --- | --- | --- |
| `persistence` | the last value at or before the origin | pm25, pm10, aqi |
| `moving_average_5min` / `_15min` | mean of values with t in (origin − W, origin] | pm25, pm10, aqi |
| `buildForecast` | production `buildForecast(points, origin, origin)`, **called unchanged**, with the last 60 points, as `durable-telemetry.js` does | aqi only (the function forecasts AQI only) |

**Walk-forward.** Each distinct timestamp is a forecast origin. Models get only observations with
`t <= origin`, and the input is sorted first, so shuffled input cannot leak the future.
Production differs here: `getRecentHistory` takes the 60 most recent records by timestamp, so a
late-arriving event in production can see "future" points. The harness deliberately does not
copy that.

**Targets and gaps.** The target is the observation nearest to `origin + 10 min` (or `+ 30 min`)
within ±60 s, inclusive; ties go to the earlier one. If no observation falls in that window, the
target is **skipped**, never interpolated. Note: with 1-minute data, ±60 s inclusive can match
the neighbouring sample exactly 60 s away. A test pins this behaviour.

**Paired comparison.** For each (field, horizon), a target counts only if every applicable model
gave a finite prediction for it. So all rows in a block share the same n.
`buildForecast` needs two distinct timestamps, which is why its blocks drop the first origin.
The output reports `origins`, `evaluated`, `skipped_no_target`, `skipped_no_prediction`, and, per
model, `n`, `mae`, `rmse`. Error sign is `predicted − actual`. `buildForecast` predictions are
integers (it rounds); the baselines are not rounded.

**Cost.** Targets are found by binary search, and models see a bounded lookback: 60 min, always
including the last 60 points. A test shows this gives results identical to unbounded history for
all built-in models. Timings: 20,000 rows ≈ 0.9 s; 241,920 rows (14 days at 5 s) ≈ 47 s.
The first version was quadratic (90 s for 20k rows) and was fixed before this report.

**Recorder CSV → harness input.** The two formats are deliberately separate. A later conversion
step will set `t_epoch_ms = received_at_ms` and pull PM fields out of `raw_json` under whatever
labels firmware identification confirms. It will compute `aqi` with `aqi.js calculateAqi()` (v1).
That step is not written yet, because the right PM mapping is not known.

## 4. Recorder design: `backend/scripts/sensor-recorder.js` (not executed)

```
node scripts/sensor-recorder.js --i-approve-read-only [--device TEST-001] [--out recordings/<file>.csv]
```

- **Refuses to start** without `--i-approve-read-only`: it exits with code 2 before loading
  Firebase.
- When approved, it uses `firebase.js` `initFirebase()` with the same env vars as the backend.
  It attaches a single `ref.on('value')` listener to `devices/<id>/sensors` and nothing else.
- On every event it appends a line. Columns:
  - `received_at_ms`: laptop `Date.now()` at receipt. The legacy device `timestamp` is
    `millis()` since boot, so this is the only absolute time.
  - `received_at_iso`
  - `device_id`
  - `snapshot_kind`: `initial` for the first, pre-existing snapshot, which is not a fresh upload;
    otherwise `change`.
  - `raw_json`: `JSON.stringify(snapshot.val())`, **unmodified**. No renaming, unit changes or
    label fixes, so PM labels can be corrected later. The legacy `counter` field is kept, which
    lets missed uploads be detected.
- Output must be a `.csv` inside `backend/recordings/`. That folder was added to
  `backend/.gitignore`. Header is written on first append. Writes use `fs.appendFileSync` only.
- **No database mutation calls.** `test/sensor-recorder.test.js` greps the source for
  `.set(`, `.update(`, `.remove(`, `.push(`, `.transaction(`, `setWithPriority`, `setPriority`,
  `onDisconnect`, `.delete(`, `write…(`, `.add(`, `create(`, `runTransaction` and `firestore`.
  It also asserts that the only `.ref(...)` is the sensors path and the only subscription is
  `.on('value'`.
- **Limitation:** admin credentials can write; the code is the only guard. A least-privilege
  option for later is `databaseAuthVariableOverride` with a dedicated uid, plus a rule granting
  only `.read` on `devices/<id>/sensors`.
- **Caveats for whoever runs it:**
  - Receipt time includes network latency and listener batching.
  - RTDB fires no event for an identical write. `counter` normally changes on every upload,
    so this should not hide uploads.
  - The laptop has to stay awake and online; gaps show up as missing rows, and the harness skips
    them.

## 5. Test evidence

Commands were run from `backend/`.

| Command | Result |
| --- | --- |
| `npm run check` | exit 0; **12** `node --check` targets: baseline 10 + `scripts/forecast-eval.js`, `scripts/sensor-recorder.js` |
| `npm test` | **tests 45 / pass 45 / fail 0**: baseline 30 + 10 forecast-eval + 5 sensor-recorder |
| `node --test test/security.test.js test/telemetry.test.js` (the baseline set alone) | tests 30 / pass 30 / fail 0 |
| `git diff --stat -- forecast.js durable-telemetry.js server.js` | empty |

The harness tests use synthetic series whose answers were worked out by hand. The derivations are
in the test comments.

- MAE/RMSE of errors {1, −1, 3} = 5/3 and √(11/3).
- Target matching:
  - ±60 s is inclusive, and 60,001 ms is rejected.
  - The nearest observation wins; ties go to the earlier one.
  - A missing field is not a target.
- Moving-average window boundary: a point exactly W old is excluded.
- Step series `[0×10, 10, 20, 40]`:
  - All models MAE 30, RMSE √1000 on the paired set (n = 2).
  - Persistence alone MAE 70/3, RMSE √700 (n = 3).
- Linear ramp, value = minute:
  - persistence MAE 10 at +10 and 30 at +30
  - `buildForecast` MAE 0
  - MA5 MAE 357/30 = 11.9
  - MA15 MAE 464.5/30
  - pm25 has no `buildForecast` row and keeps the first origin (n = 31).
- Gap series (2-minute cadence, a 10-minute hole): 5 evaluated, 10 skipped for missing target.
- Walk-forward: a spy model never sees `t > origin`. It does see the origin itself and the
  complete past. The input was reversed first.
- Adapter: gives the same result as calling `buildForecast(last 60, origin, origin)` directly.
- Input handling: unsorted rows are sorted, rows without a timestamp are dropped, and CSV blanks
  become missing.
- Bounded lookback: identical to unbounded on 3,000 irregular rows with a 2-hour gap.

These tests show the harness computes what it says. They say nothing about forecast quality.

## 6. Data needed before any model comparison means anything

These are working recommendations, not derived bounds.

1. **Fix the inputs first.**
   - Identify the flashed firmware. N2 means `pm10` might be a particle count.
   - Confirm the PMS model (F8).
   - Do not compare models on data whose PM labels are uncertain.
2. **Minimum for a baseline comparison: about 14 days** of continuous recording at the device
   cadence, with ≥ 80 % of 1-minute slots filled. Fourteen days at 5 s is about 242k rows,
   roughly 50 MB of CSV. A +30-minute error is strongly autocorrelated within a day, so the
   effective sample size is closer to the number of distinct pollution episodes than to the row
   count. Two weeks should include repeated cooking, cleaning, ventilation and quiet-night periods.
3. **Before training any model: 4–8 weeks**, covering different conditions (weekday and weekend,
   windows open and closed, weather changes). Evaluate on **later whole days**: train on weeks
   1..k, test on week k+1. Never split randomly by row.
4. **Log actuator state alongside readings**: mode, fan, mist, and the purifier's on/off times.
   The purifier changes the air it is forecasting, so a model trained without this learns the
   control policy, not the room.
5. **Decision rule:** report per-day MAE and RMSE. Call a model "better than persistence" only
   if a day-level block bootstrap of the paired error difference has a confidence interval that
   excludes zero. Persistence is a strong baseline at +10 min.
6. Any claim about **accuracy against true concentrations** additionally needs a co-located
   reference instrument. That is outside this phase.

## 7. Files

Created:
- `backend/scripts/forecast-eval.js`
- `backend/scripts/sensor-recorder.js`
- `backend/test/forecast-eval.test.js`
- `backend/test/sensor-recorder.test.js`
- this report

Modified:
- `backend/package.json`: the two scripts added to `check`, the two tests to `test`
- `backend/.gitignore`: `recordings/`

Not touched: `forecast.js`, `durable-telemetry.js`, `server.js`, the rules, and the archives,
which were read in place and not copied.

Observed but not mine: during this phase, `git status` also shows the following, made by someone
or something else working in this checkout at the same time. They were left alone.
- modified `lib/models/*.dart`, `lib/repositories/firestore_device_repository.dart`,
  `lib/screens/*.dart`, `lib/widgets/device_card.dart`
- new `lib/models/legacy_telemetry.dart`, `test/legacy_telemetry_test.dart`,
  `docs/development/PHASE_3D_APP_LEGACY_COMPAT.md`
