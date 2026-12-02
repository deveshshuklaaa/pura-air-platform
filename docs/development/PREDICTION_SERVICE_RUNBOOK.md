# PURA AIR prediction service: runbook (P2, SHADOW MODE)

`backend/prediction-service.js` runs on the laptop. It reads the live unit (`TEST-001`) and publishes
what the fan/mist policy **would** do. It changes nothing on the unit.

## 1. What "shadow" means

The flashed ESP1 obeys `devices/<id>/forecast` (`fan`/`mist`) **in SMART mode only** (contract §2, §5).
The service never writes that node:

| Path | Service access |
| --- | --- |
| `devices/<id>/sensors`, `devices/<id>/state` | **read** (value listeners) |
| `devices/<id>/forecast_shadow` | **write** (`set()`, owner-approved), the only writable path |
| `forecast`, `controls`, `sensors`, `state`, `status`, `device_access`, Firestore, rules | never written |

- **The device never reads `forecast_shadow`.** Running the service cannot switch a relay, whatever
  mode the unit is in.
- **Write guard.** The `ALLOWED_WRITE_PATHS` constant in the source is the single allow-list, and the
  writer throws for any other path. A test also checks the source for a live `forecast` write target.
- **Admin credentials can write anything.** The guarantee above is code-level only, so run only this
  reviewed file.

## 2. Before the first run (once)

1. Use Node 20 or later and the backend dependencies already in the repo. Don't run `npm install` as
   part of this runbook.
2. Credentials: the Admin service-account key stays where it already is, `backend\serviceAccountKey.json`
   (gitignored). Never paste it into a terminal, chat or commit.
3. Check that the key belongs to the **same Firebase project as the unit**. If the database URL can't
   be inferred from the key's project id, set it in the same terminal (example form, use your real
   URL; don't share it):

```powershell
$env:FIREBASE_DATABASE_URL = "https://<your-project>-default-rtdb.<region>.firebasedatabase.app"
```

## 3. Start

From the repository root, in its own PowerShell window:

```powershell
cd C:\dev\PuraAir\backend
```

```powershell
node prediction-service.js --device TEST-001 --i-approve-shadow-write
```

- **Profile.** Optional: `--profile home|classroom|office`; the default is `home`. Every threshold and
  policy setting is a PLACEHOLDER (`backend/config/tpf-profiles.json`).
- **Refusals.** Without `--device` or `--i-approve-shadow-write`, the service exits with code 2 and
  never connects.
- **On start** it prints one line: `shadow service starting device=TEST-001 profile=home
  warm_start_events=N target=forecast_shadow`.
- **Every 30 s** it prints one status line, for example
  `status device=fresh last_counter=1234 fan=OFF mist=OFF write=ok`.
  - `device=` is `fresh`, `stale` (no new upload for more than 120 s) or `no-data`.
  - `write=` is `ok`, `pending` or `fail(<code>)`. A failure is retried on the next evaluation (every 5 s).
- It never prints credentials, the database URL or payloads.

## 4. Stop

Press **Ctrl+C** in that window. On `Ctrl+C` or `SIGTERM` the service:
- removes its listeners;
- writes a final `forecast_shadow` `{fan:false, mist:false, calculated_at, reasons:["service stopping"]}`;
- saves its policy state;
- prints `shadow service stopped write=ok` and exits.

If it hangs (for example no network), it exits by itself after 10 s.

## 5. Files (all in `backend\recordings\`, gitignored)

| File | Content |
| --- | --- |
| `TEST-001-YYYY-MM-DD.jsonl` (UTC date) | Every received event: `{received_at_ms, kind: "sensors"\|"state", sensors, state}`, exactly as read. On start the last 30 min are reloaded (warm start) |
| `TEST-001-shadow-compare.jsonl` | One line per evaluation (every 5 s), see §6 |
| `TEST-001-policy-state.json` | The policy's memory (fan/mist timers), reloaded on restart |

These files contain raw sensor readings: keep them local, and don't commit or share them without
the owner's OK.

## 6. Reading the comparison log

Each line in `TEST-001-shadow-compare.jsonl` has these fields:

```
{"t": <epoch ms>, "shadow_fan": bool, "shadow_mist": bool,
 "device_mode": "ECO"|"POWER"|"SMART"|null, "device_fan": bool|null, "device_mist": bool|null,
 "pm25": number|null, "co2": number|null, "humidity": number|null, "reasons": [ ... ]}
```

- **`shadow_*`** is what the policy would command.
- **`device_*`** is what ESP1 reports it commanded (contract §1: a belief, not an electrical
  confirmation). Disagreement is expected in ECO and POWER, because those modes ignore any forecast.
  The useful comparison is SMART periods and the `reasons` text.
- **`null` readings** are cleaned-out values: post-reboot warm-up zeros, out-of-range values, or
  missing data.
- **Reasons to look for:**
  - "device data stale"
  - "service warming up"
  - "PM unmeasured (mist)"
  - "… for 3 consecutive evaluations: fan ON"
  - "ventilate alert"

Quick summary in PowerShell (counts of shadow fan/mist ON evaluations):

```powershell
Get-Content C:\dev\PuraAir\backend\recordings\TEST-001-shadow-compare.jsonl | ForEach-Object { $_ | ConvertFrom-Json } | Group-Object shadow_fan, shadow_mist | Select-Object Name, Count
```

## 7. Gate to P3 (live `forecast` writes)

P3 is a **separate change**; this service has no code path for live writes. All of these are
required before any service writes `devices/<id>/forecast`:

1. **dev1's explicit OK** for the service to drive the relays in SMART mode.
2. **The ESP1 forecast staleness patch flashed** (contract §7). Without it, a stale `forecast` keeps
   driving the relays forever.
3. **A reviewed shadow run** on the real unit. Its comparison log and reasons must be reviewed by
   the owner. It must cover SMART periods, a reboot, a mist cycle and a stale-data period.
4. **Owner confirmation of the PLACEHOLDER values** that matter for actuation: thresholds,
   `rh_low`/`rh_high`, `mist_max_on_s`, `settle_s` and the minimum times.
5. **The P3 requirements of contract §5 and §7:** refresh `calculated_at` at least every 30 s, fail
   safe on shutdown, and use the Admin SDK only.
