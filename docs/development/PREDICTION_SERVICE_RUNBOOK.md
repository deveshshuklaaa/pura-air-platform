# PURA AIR prediction service: runbook (P3a)

`backend/prediction-service.js` runs on the laptop. It reads the live unit (`TEST-001`), decides
fan/mist every 5 s, and publishes a small payload. It also writes one Firestore history doc per
completed minute (§10) and asks the AI sidecar for a PM2.5 forecast and cause (§11). It has two modes:

| Mode | Writes | Effect on the unit |
| --- | --- | --- |
| `--shadow` | `devices/<id>/forecast_shadow` only | **None.** The device never reads `forecast_shadow` |
| `--live` | `devices/<id>/forecast` **and** `devices/<id>/forecast_shadow` | In **SMART** mode the flashed ESP1 switches the real fan/mist relays from `forecast/fan` and `forecast/mist` (contract §2, §5). ECO and POWER ignore it |

**What the service never touches**:
- it never writes `controls`, `sensors`, `state`, `status`, `device_access`, the rules, or any
  Firestore doc other than `devices/<id>/history/<numeric id>`;
- the write allow-lists in the source (`WRITE_PATHS_BY_MODE`, `history.js` `HISTORY_WRITE_PATH`)
  throw for anything else.

Admin credentials could technically write anywhere, so the guarantee is code-level: run only this
reviewed file.

Current profile (`backend/config/tpf-profiles.json`, `home`):

| Setting | Value | Status |
| --- | --- | --- |
| PM2.5 warn / action | 36 / 60 µg/m³ | India NAAQS 24-h limit applied to instantaneous values (documented simplification) |
| PM10 warn / action | 60 / 100 µg/m³ | Same as PM2.5 |
| CO2 warn / action | 1000 / 1500 ppm | Owner decision; raises a ventilate alert only, never the fan |
| `mist_enabled` | **false** | Owner decision: mist always OFF |
| `rh_low` / `rh_high` | 35 / 60 % | Owner decision |
| Timing values | — | PLACEHOLDER |

## 1. Before the first run (once)

1. Use Node 20 or later and the backend dependencies already in the repo. Don't run `npm install`
   as part of this runbook.
2. **Credentials.** The Admin service-account key stays where it is, `backend\serviceAccountKey.json`
   (gitignored). Never paste it into a terminal, chat or commit. Check that it belongs to the same
   Firebase project as the unit.
3. **Database URL.** If the URL can't be inferred from the key's project id, set it in the same
   terminal before starting (use your real URL; don't share it):

```powershell
$env:FIREBASE_DATABASE_URL = "https://<your-project>-default-rtdb.<region>.firebasedatabase.app"
```

## 2. Shadow run (always first)

```powershell
cd C:\dev\PuraAir\backend
```

```powershell
node prediction-service.js --device TEST-001 --shadow --i-approve-shadow-write
```

- **Start line:** `prediction service starting mode=shadow device=TEST-001 profile=home
  mist_enabled=false warm_start_events=N targets=forecast_shadow history=on`.
- **Status line every 30 s:** `status mode=shadow device=<state> last_counter=N fan=ON|OFF
  mist=ON|OFF write=ok|pending|fail(code) history=none|ok|pending(N)|off model=fresh|stale|off`
  (`model` is the sidecar process, §11), where `<state>` is one of:
  - `waiting`: attached, but no `sensors.counter` change seen yet. The first snapshot is only a
    baseline.
  - `fresh`: the counter changes.
  - `stale`: no change for more than 120 s. The fail-safe sets fan ON, mist OFF.
- **Warm-up (`service warming up`):** until TPF has enough PM history the service holds **its own
  last published fan** (none yet → OFF), never the fan the device reports. Minimum ON/OFF times apply
  to every fan change except the stale fail-safe OFF → ON. (The 2 Dec live run used the older rule,
  hold the device's fan, which echoed against SMART's ~5 s follow lag: ~36 relay switches in ~3 min.)
- **What it never prints:** credentials, the database URL or payloads.

Let it run for **at least 1 hour with the unit online**, ideally including some SMART-mode time and
normal household activity.

**Shadow runs do not write history**: add `--no-history`, so the only write is `forecast_shadow`
(history is for live runs the owner approves). Without the flag the start line says `history=on`;
stop at once if that was not intended (a stop still flushes the current minute).

**Keep the laptop awake** for the whole run (power settings, lid open). On 4 Dec a 30-min check
was lost to sleep: no lines for 2.2 h, then a stale line and a hard exit on wake. After any exit other
than `stopped ... write=ok`, check for a leftover `recordings\STOP-<id>` and delete it before the next
start, or the next run stops on its first tick.

## 3. Summarise the shadow run

Stop the service with **Ctrl+C** (see §5), or run this from a second PowerShell window while it
keeps running:

```powershell
cd C:\dev\PuraAir\backend
```

```powershell
node scripts\compare-summary.js recordings\TEST-001-shadow-compare.jsonl
```

The summary reports these fields (JSON):

| Field | Meaning |
| --- | --- |
| `covered_h` | Hours of evaluations. Gaps over 60 s are excluded and listed in `gap_list` |
| `fan_switches_per_h`, `fan_on_pct`, `mist_on_pct` | How often and how long the service would run the fan and mist |
| `max_fan_switches_any_10min` | Most fan switches inside any 10-minute window (the 2 Dec live log gives `37`) |
| `reasons` | Histogram of the one-line reasons. Expected entries: `PM clear`, `fan on: pm25 EXCEEDED`, `fan on: release hold`, `service warming up`, `waiting for device update`, `device data stale`, `co2: ventilate` |
| `stale_periods`, `stale_periods_after_first_update` | Runs of "device data stale" |
| `smart_agreement` | While the device was in SMART: how often the service's fan matched the fan the device reported. A mismatch is expected when someone toggles the fan on the unit, or after a reboot |
| `acceptance` | The automatic part of the go-live criteria below |

**Go-live acceptance.** Every item must hold:
1. Shadow run of **≥ 1 hour** with the unit online (`acceptance.covered_at_least_1h`).
2. **0 stale periods after the first device update** (`acceptance.no_stale_after_first_update`).
3. **Fan switches ≤ 6 per hour** (`acceptance.fan_switches_ok`) **and ≤ 6 in any 10 minutes**
   (`acceptance.fan_switches_10min_ok`). During a live run, more than 6 switches in 10 minutes is an
   abort: stop the service (§5) and set the unit to ECO (§6).
4. **The reasons make sense** to the owner for what happened in the room (manual check).
5. The P3 gate in §7 is satisfied.

## 4. Live run (only after §3 passes and §7 is satisfied)

1. Stop any running shadow service (Ctrl+C).
2. In the app, set the unit to **SMART**. In ECO or POWER the unit ignores the service.
3. Start live mode:

```powershell
cd C:\dev\PuraAir\backend
```

```powershell
node prediction-service.js --device TEST-001 --live --i-approve-shadow-write --i-approve-live-forecast
```

**Live-mode refusals**:
- Without `--i-approve-live-forecast` it refuses (exit 2).
- With `mist_enabled: true` in the profile it also needs `--i-approve-live-mist`. Leave mist disabled
  for the first live run.

**While it runs**:
- It writes `forecast` and `forecast_shadow` with identical payloads, at least every 25 s and
  immediately on any fan/mist/alert change.
- Watch the status lines and the unit itself. Re-run the summary (§3) at any time.

## 5. Stop

Press **Ctrl+C** in the service window, or (when running in the background on Windows where Ctrl+C cannot be delivered) create the stop file `backend\recordings\STOP-<id>`:

```powershell
New-Item -ItemType File backend\recordings\STOP-TEST-001
```

On the next 5 s tick, the service detects the stop file (or handles Ctrl+C) and:
- removes its listeners;
- writes `{fan:false, mist:false, reason:"service stopping"}` to **every active path** (`forecast`
  and `forecast_shadow` in live mode);
- saves its policy state;
- deletes the stop file (if present);
- prints `prediction service stopped mode=<mode> write=ok` and exits 0.

If the network hangs it exits by itself after 10 s.

## 6. Rollback (live)

1. **Stop the service** (Ctrl+C). The final write sets `forecast` to fan OFF, mist OFF, so a unit in
   SMART turns both relays OFF.
2. **In the app, set the unit to ECO** (fan ON, mist OFF; contract §3). From then on the unit
   ignores `forecast`.

**Known risk until dev1 flashes the ESP1 staleness patch (contract §7):** if the service crashes,
loses power or loses network without the final write, the unit in SMART keeps the **last**
`forecast` booleans indefinitely.
- With `mist_enabled: false` that means at worst the fan stays in its last state (ON or OFF). This
  is harmless, but nobody is purifying for you if it stuck OFF.
- Rollback step 2 (ECO) fixes it at any time.

## 7. Gate before the first live run

1. **dev1's explicit OK** for the service to drive the relays in SMART mode.
2. **The ESP1 forecast staleness patch flashed** (contract §7), or the owner explicitly accepting the
   §6 risk for a supervised run with mist disabled.
3. **A shadow run passing §3**, reviewed by the owner.
4. **Owner confirmation of the remaining PLACEHOLDER timing values**: trigger count, release hold,
   minimum ON/OFF times, `device_stale_s`.
5. **Live-mode requirements** (contract §5, §7):
   - `calculated_at` is refreshed at least every 30 s: the service refreshes every 25 s.
   - Writes use the Admin SDK.
   - A fail-safe write is sent on shutdown.

## 8. Files (all in `backend\recordings\`, gitignored)

| File | Content |
| --- | --- |
| `TEST-001-YYYY-MM-DD.jsonl` (UTC date) | Every received event `{received_at_ms, kind: "sensors"\|"state", sensors, state}`, as read. On start the last 30 min are reloaded |
| `TEST-001-shadow-compare.jsonl` | One detailed line per evaluation (both modes): `t, mode, shadow_fan, shadow_mist, reason, device_mode, device_fan, device_mist, device_update_seen, pm25, co2, humidity, tpf{status, eta_s, confidence, current, samples_used}, alerts, reasons, model{status: fresh\|unavailable\|off, fc, cause}` |
| `TEST-001-policy-state.json` | The policy's timers and last published fan, reloaded on restart |

These files contain raw sensor readings: keep them local, and don't commit or share them without
the owner's OK.

## 9. The published payload

The same payload goes to `forecast_shadow`, and in live mode also to `forecast`. It stays at or
below 700 bytes in the worst case (tested):

```
{ "fan": bool, "mist": bool, "aqi_10min": int|null, "aqi_30min": int|null, "calculated_at": <epoch ms>,
  "tpf": { "pm25": {"s": "...", "eta": <s>|null}, "pm10": {...}, "co2": {...} },
  "alerts": [<=3 of "DEVICE_STALE", "PM_EXCEEDED", "CO2_VENTILATE"],
  "fc": { "p10_10", "p50_10", "p50_30", "p90_30", "p50_60": int µg/m³|null, "tta_min": int|null } | null,
  "cause": "<label>" | null, "reason": "<one short string>", "v": "p3a-1" }
```

- **`s`** is one of CLEAR, APPROACHING, EXCEEDED or NO_DATA.
- **`eta`** is given only when `s` is APPROACHING.
- **Null fields** are dropped by RTDB, so readers treat a missing `aqi_*` or `eta` as null.
- **What the device reads:** ESP1 reads only `fan` and `mist` (contract §2).
- **`fc`** (since `p3a-1`): the model's PM2.5 percentiles at 10 / 30 / 60 min (p10 and p90 only where
  listed) and `tta_min`, minutes until CPCB AQI 100 (PM2.5 60), or null. `fc` is null when there is no
  fresh model answer. **`cause`**: a named cause (for example `cooking`) only when the model is sure,
  otherwise null.
- **`aqi_10min` / `aqi_30min`** are trend estimates on the **Indian AQI (CPCB breakpoints)** of clean
  PM samples (`cpcb-aqi.js`). The app does not display them.

## 10. Firestore history

- **Path:** `devices/<id>/history/<bucket_start_ms>`, one doc per completed UTC minute, written
  5 s after the minute ends (Admin SDK). The id is the bucket start, so a re-write replaces the same
  doc. Fields: averages of clean samples (`pm1`, `pm25`, `pm10`, `co2`, `temperature`, `humidity`),
  `pm25_max`, `pm10_max`, `aqi_in` / `aqi_in_category` (CPCB), `fan_on_fraction`,
  `mist_on_fraction`, `pm_excluded_fraction`, `samples`, `source: "prediction-service"`.
- **History accrues only while this service runs** (it is the only writer for legacy units).
- **Failures:** a failed write is retried on later ticks and logged once per failure as
  `history_write_fail bucket=<id> code=<code>`; the status line shows `history=pending(N)`.
  On stop the last partial minute is written.
- **Backfill** from the local recordings (`backend\recordings\<id>-YYYY-MM-DD.jsonl`). Always dry-run
  first; the write needs the owner's OK:

```powershell
node scripts\backfill-history.js --device TEST-001 --dry-run
```

```powershell
node scripts\backfill-history.js --device TEST-001 --i-approve-history-write
```

  It prints `backfill done written=N failed=F`. On 2 Dec 2026 it wrote `109` docs (`0` failed).
- **App reads** need the Firestore rules to allow the signed-in owner (see report §7.4: the deployed
  rules differ from the repo's `firestore.rules`).

## 11. Forecast model (AI sidecar)

- **What:** Dhruv Sharma's PM2.5 forecast (LightGBM quantiles + ONNX blend) and cause models, vendored
  unchanged in `ai-sidecar/` (`PROVENANCE.md`). `backend/ai-client.js` starts `ai-sidecar/sidecar.py`
  as a JSON-lines child process. Set-up: `ai-sidecar/README.md` (Python 3.11 venv).
- **Requests:** at most one in flight and at most one per 60 s, each with the last 180 min of cleaned
  samples (mist-contaminated and reboot PM sent as null). Timeout 3 s (the process is restarted with
  backoff). An answer older than 120 s counts as unavailable.
- **Warm-up:** the model answers only after **20 minutes of recent data** (75% coverage). On start the
  service reloads recent recordings, so a restart soon after a run can forecast at once; after a gap
  expect about 14–20 minutes with `fc` null.
- **How it affects the fan:** only as an extra trigger. A fresh forecast whose p50 PM2.5 at 10 (else
  30) min is at or above the PM2.5 action level and above the current value counts like one
  APPROACHING evaluation toward the K = 3 trigger (`decision.js`); while it holds, PM is not calm, so
  the fan is not released. It never switches the fan by itself, never shortens a hold, never touches
  mist, and is consulted only after the stale, waiting, warm-up and mist checks. With no fresh answer the service runs on TPF only
  (reason `model unavailable: TPF only` in `reasons`).
- **Flags:** `--no-model` runs without the sidecar (exactly the pre-model behaviour); `--no-history`
  turns off Firestore history.
- **Evidence so far:** `docs/development/MODEL_EVAL_2DEC.md` (offline, weak, slightly worse than
  persistence in clean air) and `docs/development/INTEGRATION_RUNS_5DEC.md` (50-min shadow pass,
  20-min live demo with no pollution event). The model trained on the DALTON dataset (AGPL-3.0,
  non-commercial research); see `docs/CREDITS.md`.
