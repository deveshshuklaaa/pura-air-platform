# PURA AIR prediction service: runbook (P2b)

`backend/prediction-service.js` runs on the laptop. It reads the live unit (`TEST-001`), decides
fan/mist every 5 s, and publishes a small payload. It has two modes:

| Mode | Writes | Effect on the unit |
| --- | --- | --- |
| `--shadow` | `devices/<id>/forecast_shadow` only | **None.** The device never reads `forecast_shadow` |
| `--live` | `devices/<id>/forecast` **and** `devices/<id>/forecast_shadow` | In **SMART** mode the flashed ESP1 switches the real fan/mist relays from `forecast/fan` and `forecast/mist` (contract §2, §5). ECO and POWER ignore it |

**What the service never touches**:
- it never writes `controls`, `sensors`, `state`, `status`, `device_access`, Firestore or the rules;
- the write allow-list in the source (`WRITE_PATHS_BY_MODE`) throws for anything else.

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
  mist_enabled=false warm_start_events=N targets=forecast_shadow`.
- **Status line every 30 s:** `status mode=shadow device=<state> last_counter=N fan=ON|OFF
  mist=ON|OFF write=ok|pending|fail(code)`, where `<state>` is one of:
  - `waiting`: attached, but no `sensors.counter` change seen yet. The first snapshot is only a
    baseline.
  - `fresh`: the counter changes.
  - `stale`: no change for more than 120 s. The fail-safe sets fan ON, mist OFF.
- **What it never prints:** credentials, the database URL or payloads.

Let it run for **at least 1 hour with the unit online**, ideally including some SMART-mode time and
normal household activity.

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
| `reasons` | Histogram of the one-line reasons. Expected entries: `PM clear`, `fan on: pm25 EXCEEDED`, `fan on: release hold`, `service warming up`, `waiting for device update`, `device data stale`, `co2: ventilate` |
| `stale_periods`, `stale_periods_after_first_update` | Runs of "device data stale" |
| `smart_agreement` | While the device was in SMART: how often the service's fan matched the fan the device reported. A mismatch is expected when someone toggles the fan on the unit, or after a reboot |
| `acceptance` | The automatic part of the go-live criteria below |

**Go-live acceptance.** Every item must hold:
1. Shadow run of **≥ 1 hour** with the unit online (`acceptance.covered_at_least_1h`).
2. **0 stale periods after the first device update** (`acceptance.no_stale_after_first_update`).
3. **Fan switches ≤ 6 per hour** (`acceptance.fan_switches_ok`).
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
| `TEST-001-shadow-compare.jsonl` | One detailed line per evaluation (both modes): `t, mode, shadow_fan, shadow_mist, reason, device_mode, device_fan, device_mist, device_update_seen, pm25, co2, humidity, tpf{status, eta_s, confidence, current, samples_used}, alerts, reasons` |
| `TEST-001-policy-state.json` | The policy's timers, reloaded on restart |

These files contain raw sensor readings: keep them local, and don't commit or share them without
the owner's OK.

## 9. The published payload

The same payload goes to `forecast_shadow`, and in live mode also to `forecast`. It stays at or
below 700 bytes in the worst case (tested):

```
{ "fan": bool, "mist": bool, "aqi_10min": int|null, "aqi_30min": int|null, "calculated_at": <epoch ms>,
  "tpf": { "pm25": {"s": "...", "eta": <s>|null}, "pm10": {...}, "co2": {...} },
  "alerts": [<=3 of "DEVICE_STALE", "PM_EXCEEDED", "CO2_VENTILATE"], "reason": "<one short string>", "v": "p2b-1" }
```

- **`s`** is one of CLEAR, APPROACHING, EXCEEDED or NO_DATA.
- **`eta`** is given only when `s` is APPROACHING.
- **Null fields** are dropped by RTDB, so readers treat a missing `aqi_*` or `eta` as null.
- **What the device reads:** ESP1 reads only `fan` and `mist` (contract §2).
