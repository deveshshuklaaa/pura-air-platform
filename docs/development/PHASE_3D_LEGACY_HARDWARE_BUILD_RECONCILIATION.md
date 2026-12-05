# PURA AIR Phase 3D-A: legacy hardware build reconciliation

Date: 1 December 2026 (Asia/Calcutta).
Branch: `wip/phase-3a-3c`. HEAD: `efa749bd7b092444d5c5e467b0c309921ddb2d39`.
Scope: software build reconciliation and a hardware-validation handoff only.
No commit, push, stage, stash, reset, branch checkout, deploy, flash/upload, serial monitor,
production Firebase read/write, rules change or dependency install/upgrade was performed.
No physical validation was performed. Everything about the physical unit below is either a
source-derived expectation or an open question.

Companion document for the person holding the unit:
[`PURA_AIR_HARDWARE_VALIDATION_HANDOFF.md`](PURA_AIR_HARDWARE_VALIDATION_HANDOFF.md).

## 1. Entry baseline

| Check | Result |
| --- | --- |
| `git branch --show-current` | `wip/phase-3a-3c` |
| `git rev-parse HEAD` | `efa749bd7b092444d5c5e467b0c309921ddb2d39` (matches baseline) |
| `git status --short -uall` | Only the 8 untracked `output/divya-presentation/*` files (matches baseline; not read or touched) |
| `git -c core.autocrlf=true diff --check` | exit 0, no output |
| `git config --get core.autocrlf` | `true` (origin: system `C:/Program Files/Git/etc/gitconfig`) |
| Phase 3D-A reports present at entry | Neither existed |

## 2. Regression: exact commands and actual results

All commands were run from `C:\dev\PuraAir` as specified in the Phase 3C report.

| Command | Actual result | 3C expectation | Match |
| --- | --- | --- | --- |
| `Get-FileHash esp1_codebase.zip` | `7A034AA9…F8A49555` | `7a034aa9…f8a49555` | yes |
| `Get-FileHash AirMonitor.zip` | `82D9F395…EB93F2D4` | `82d9f395…eb93f2d4` | yes |
| `npm run check` (backend) | exit 0; all 10 `node --check` targets passed | 10 | yes |
| `npm test` (backend) | `tests 30 / pass 30 / fail 0` | 30 | yes |
| `npm run test:emulators` (1st and 2nd run, default env) | **exit 1**: `firestore: Fatal error occurred: Firestore Emulator has exited with code: 1`; wrapper printed `Emulator tests did not complete successfully; no pass claimed.` | 18 | **no, environment finding §8 N1** |
| `npm run test:emulators` with process-local `JAVA_TOOL_OPTIONS=-Djdk.net.unixdomain.tmpdir=C:\Windows\Temp` | exit 0; `tests 18 / pass 18 / fail 0`; project `demo-pura-security`, all emulators on `127.0.0.1`; `permission_denied` warnings are the suite's negative assertions | 18 | yes |
| `flutter analyze --no-pub` | `No issues found! (ran in 118.3s)` | clean | yes |
| `flutter test --no-pub` | `+26: All tests passed!` | 26 | yes |
| `python firmware/scripts/test_host.py --compiler C:\MinGW\bin\g++.exe --legacy-archive $zip` | `HOST_TESTS_PASS count=22`, `ACQUISITION_ADAPTER_PASS count=14`, `ADAPTER_JSON_MAPPING_PASS count=1`, `ADAPTER_BACKEND_CONTRACT_PASS count=1`, `CONFIG_TESTS_PASS count=17`, `LEGACY_WORKER_PASS count=15`, `LEGACY_WORKER_JSON_PASS count=1`, `LEGACY_WORKER_BACKEND_CONTRACT_PASS count=1`, `ADAPTER_DEFAULTS_PASS count=1`, `ADAPTER_FAILURE_ISOLATION_PASS count=3`; exit 0 | 22 / 14+2 / 17 / 15+2 / 1+3 | yes |
| `python firmware/scripts/test_legacy_worker.py …` | `LEGACY_WORKER_REFERENCE archive SHA256=7a034aa9…`, `LEGACY_WORKER_PASS count=15`, JSON 1, backend contract 1; exit 0 | 15+2 | yes |
| `python firmware/scripts/test_acquisition_adapter.py …` | `LEGACY_REFERENCE sensors.cpp SHA256=6eb9b152…c455f543`, `ACQUISITION_ADAPTER_PASS count=15`, JSON 1, backend contract 1; exit 0 | 15+2 | yes |
| `platformio run --project-dir firmware -e esp32_provisional` (with `PLATFORMIO_CORE_DIR=firmware\.platformio`, `PIP_CONSTRAINT=firmware\requirements-lock.txt`) | `espressif32@6.12.0`, `framework-arduinoespressif32 @ 3.20017.241212+sha.dcc1105b`, `toolchain-xtensa-esp32 @ 8.4.0+2021r2-patch5`; `RAM: 6.7% (used 22032 bytes from 327680 bytes)`; `Flash: 22.4% (used 293389 bytes from 1310720 bytes)`; `[SUCCESS] Took 26.26 seconds` | SUCCESS, 22,032 / 293,389 | yes |

The PIO "new version 6.2.0" notice was ignored. Nothing was upgraded.

**Tracked fixture:** `backend/test/telemetry-emulator.test.js:65` rewrote
`docs/development/artifacts/telemetry-fixture.json` during the successful emulator run (16
timestamp lines changed). It was restored with `git restore`. Afterwards,
`git diff --stat -- docs/development/artifacts/` is empty and `git status` shows no change. See
§8 N9 for its worktree line endings.

**What PlatformIO SUCCESS proves (fact 1, unchanged):** only that the **new**, default-disabled
firmware (`src/main.cpp` + SensorAcquisition) compiles. Its defaults are all pins -1, sensor I/O
off, PMS on UART2, ESP2 as reserved UART1 with `esp2Implemented=false`, a custom SCD driver and
MQ gated by 48 h uptime. It is **not** a legacy replacement and must never be flashed to ESP1:
it would also stop ESP2 from receiving data.

## 3. Legacy evidence audit (read-only)

Both SHA-256 values were verified by a standalone script that read the archives directly.
Sources were extracted to the session scratchpad, outside the repository, excluding `.git/` and
`config.h`. `config.h` was read in memory only. Its macro **names** were listed. **Values** were
printed only for an allowlist of pins, intervals, ID and version. `API_KEY`, `DATABASE_URL`,
`PRODUCT_NAME` and `DEVICE_TYPE` values were withheld. No credential value appears in any
output, file or this report.

### 3.1 Archive inventories

`esp1_codebase.zip` (50,765 bytes) contains `esp1_codebase/` with a full `.git/` directory
(index, 16 loose objects, logs, sample hooks, `config` with an `origin` remote and no credentials
in its URL) plus: `aqi.cpp` 2208, `aqi.h` 142, `cloud_client.cpp` 6533, `cloud_client.h` 405,
`config.h` 1360, `control.cpp` 1242, `control.h` 672, `device_id.cpp` 75, `device_id.h` 82,
`esp1_codebase.ino` 3366, `sensors.cpp` 3382, `sensors.h` 249, `structs.cpp` 72, `structs.h` 762,
`uart_manager.cpp` 3126, `uart_manager.h` 348, `wifi_manager.cpp` 3318, `wifi_manager.h` 154.

`AirMonitor.zip` (13,429 bytes) contains `AirMonitor/`: `AirMonitor.ino` 318, `buttons.cpp` 2225,
`buttons.h` 550, `data.cpp` 1914, `data.h` 1367, `display.cpp` 6296, `display.h` 921, `images.cpp`
41551, `images.h` 1118, `relays.cpp` 1111, `relays.h` 554, `screens.cpp` 7857, `screens.h` 486,
`uart.cpp` 4075, `uart.h` 324. It has no `.git`, no `config.h` and no TFT pin configuration.

`config.h` allowlisted values: `FIRMWARE_VERSION "2.0.0"`, `DEVICE_ID "TEST-001"`,
`PMS_RX_PIN 25`, `PMS_TX_PIN 26`, `MQ135_PIN 34`, `I2C_SDA_PIN 21`, `I2C_SCL_PIN 22`,
`ESP2_RX_PIN 16`, `ESP2_TX_PIN 17`, `UART_BAUDRATE 115200`, `SENSOR_READ_INTERVAL 1000UL`,
`FIREBASE_UPLOAD_INTERVAL 5000UL`, `UART_SEND_INTERVAL 5000UL`, `HEARTBEAT_INTERVAL 30000UL`.
No Wi-Fi SSID or password macro exists in `config.h`.

### 3.2 ESP1 behaviour (archive working tree, dated 31 Oct 2026)

- **`wifi_manager.cpp`**: tzapu-style `WiFiManager`, STA mode, **non-blocking** config portal,
  no portal timeout, 15 s connect timeout, auto-reconnect.
  - If there is no saved network or connecting fails, it opens the AP `PURA_AIR_SETUP`
    (192.168.4.1) and prints `Running Offline`.
  - While the portal is open it retries the saved network every 60 s, but only when no phone is
    connected to the AP.
  - If Wi-Fi is lost for 120 s after being online, it reopens the portal.
  - Wi-Fi credentials are stored by WiFiManager, not in source.
  - Serial lines: `Trying WiFi...`, `WiFi Connected`, `WiFi Connected: <SSID>`,
    `Retrying saved WiFi...`, `WiFi lost, waiting for it to come back...`,
    `WiFi setup page open: …`.
- **`cloud_client.cpp`**: Firebase-ESP32 client.
  - `config.api_key` and `database_url` come from `config.h` macros. `Firebase.signUp` is called
    with **two empty strings**, which is anonymous sign-up. `Firebase.reconnectWiFi(true)` and a
    BSSL buffer of 4096/1024 are set.
  - Stream: `/devices/TEST-001/controls/mode`. A value of `ECO`/`POWER`/`SMART` sets the mode,
    sends `MODE:<m>` to ESP2 and calls `applyModeOutputs()`.
  - **RTDB writes** (all `updateNode`):

    | Path | Fields |
    | --- | --- |
    | `/devices/TEST-001/sensors` | `co2, temperature, humidity, pm1, pm25, pm10, mq135_raw, counter` (uploads since boot), `timestamp` (`millis()`) |
    | `/devices/TEST-001/state` | `aqi, co2, temperature, humidity, pm1, pm25, pm10, dominant_pollutant, fan, mist, mode, last_updated` (`millis()`) |
    | `/devices/TEST-001/status` | `online=true, lastSeen` (`millis()`), `firmware, device_type` |
    | `/devices/TEST-001/controls` | `mode, source="device", updated_at` (`millis()`), only when the mode is changed from ESP2 |

  - **RTDB reads**: `/devices/TEST-001/forecast` every 5 s in SMART mode only. Its boolean
    `fan`/`mist` fields go to `updateForecastOutputs`.
- **`esp1_codebase.ino`**: banner (`Firmware : 2.0.0`, `Device    : TEST-001`), then
  `initSensors`, `initUART`, `initWiFi`, mode = SMART. Firebase starts once, the first time Wi-Fi
  is up.
  - Loop: `wifiLoop`, Firebase stream, UART receive, a 1 s sensor read plus local
    `calculateAQI(pm25, pm10)`.
  - Every 5 s: `pushSensorData`, `uploadState`, `uploadStatus` and the SMART forecast read.
  - Every 5 s: UART JSON to ESP2. Every 30 s: heartbeat (`uploadStatus`).
- **`sensors.cpp`**:
  - PMS: `HardwareSerial(1)` 9600 8N1, RX25/TX26.
  - SCD: SparkFun SCD4x on `Wire.begin(21,22)`, `startPeriodicMeasurement`.
  - MQ: `pinMode(34, INPUT)` and `analogRead(34)`.
  - PMS 30 s non-blocking warm-up discards bytes. Atmospheric PM is taken from `frame[8..13]`,
    with an additive checksum.
  - Serial lines: `CO2 : `, `Temp : `, `Humidity : `, `PM1 : `, `PM2.5 : `, `PM10 : `,
    `MQ135 : `, `PMS checksum failed`, `SCD40 initialization FAILED` / `SCD40 initialized`,
    `PMS7003 initialized`.
  - The warm-up line is exactly `PMS7003 warming up (30 s), PM values will follow`. Fact 2's
    shorthand `PMS7003 warming up (30 s)...` is that same line.
- **`uart_manager.cpp`**: `HardwareSerial(2)` at 115200 8N1, RX16/TX17.
  - **ESP1→ESP2:**
    `{"aqi":<int>,"co2":<f1>,"temp":<f1>,"hum":<f1>,"pm1":<u>,"pm25":<u>,"pm10":<u>,"mq":<int>,"mode":"ECO|POWER|SMART"}`
    every 5 s, plus `MODE:<m>`, `FAN:<0|1>` and `MIST:<0|1>`.
  - **ESP2→ESP1:** `MODE:<m>`, which updates `/controls` and applies outputs, and `FAN:`/`MIST:`,
    which only record state. Unknown lines are skipped.
- **`control.cpp`** (untracked in the archive repo): ECO = fan on, mist off. POWER = fan on, mist
  on. SMART = follow `/forecast` `fan`/`mist`, sent only on change. Mode entry resets
  "forecast known". Relay commands go out only on a mode or forecast change.
- **`device_id.cpp`**: `getDeviceID()` returns `DEVICE_ID` (`TEST-001`).
- **`aqi.cpp`**: PM2.5/PM10 piecewise AQI (the flashed build reports `state.aqi_scale: "NAQI"`; an earlier
  reading of it as US-EPA-style was wrong; the app and service ignore it). AQI = max of the two;
  `dominant_pollutant` is `pm25` or `pm10`.

### 3.3 ESP2 (`AirMonitor`) behaviour

- **Display:** `TFT_eSPI` (Bodmer), `tft.init()`, rotation 3, 320×240 layouts.
  - **Driver and pins are not in the archive.** `PIN_CONNECTIONS.txt` states ILI9341 via
    `TFT_eSPI/User_Setup_Select.h` → `Setup42_ILI9341_ESP32.h` on the original build PC:
    MOSI23, MISO19, SCLK18, CS15, DC2, RST4, TOUCH_CS 5 (unused); backlight on 3.3 V.
- **Screens:** HOME, MANUAL and STATUS, plus the detail pages CURRENT, PREDICTIVE and RAW.
  - HOME: AQI (`--` before data), status word (Waiting/Good/Moderate/Poor/V.Poor/Severe/Hazard),
    mode, fixed battery/tank art.
  - MANUAL: FAN/MIST ON/OFF rows.
  - CURRENT: AQI, status, temperature, humidity, mode, `ESP1 Linked/Waiting`.
  - RAW: CO2, PM1.0, PM2.5, PM10, MQ135, temperature, humidity.
  - PREDICTIVE: static "No prediction data on the device yet."
- **Buttons** (`INPUT`, pressed = HIGH, external pull-downs, 30 ms debounce, press-edge):
  - UP25 / DOWN26 move the highlight.
  - LEFT33 / RIGHT32 cycle HOME/MANUAL/STATUS.
  - SELECT35 activates. On HOME it cycles **SMART→ECO→POWER→SMART** and sends `MODE:`. On
    MANUAL it toggles the fan or mist relay and sends `FAN:`/`MIST:`.
- **Relays:** FAN GPIO27, MIST GPIO14, **active-high, both driven LOW in `initRelays()`**. ESP2
  never changes relays on mode alone. It obeys `FAN:`/`MIST:` from ESP1 and local MANUAL
  toggles.
- **UART:** `HardwareSerial(2)`, 115200 8N1, RX16/TX17.
  - Reads lines and logs `ESP1 -> <line>`.
  - `{…}` is parsed by key search (aqi, co2, temp, hum, pm1, pm25, pm10, mq, mode).
  - Also handles `MODE:`, `FAN:`, `MIST:` and `TANK:`. ESP1 never sends `TANK:`.
  - `ConnectedToESP1` latches true and is never cleared.
- **Local/manual mode:** ESP2 works without Wi-Fi. It has no network code. Manual toggles persist
  until ESP1's next mode or forecast change.

### 3.4 Includes and libraries

| Board | `#include` | Origin |
| --- | --- | --- |
| ESP1 | `Arduino.h`, `WiFi.h`, `Wire.h`, `HardwareSerial.h` | ESP32 Arduino core |
| ESP1 | `FirebaseESP32.h`, `addons/TokenHelper.h` | Mobizt *Firebase ESP32 Client* (third-party) |
| ESP1 | `WiFiManager.h` | tzapu *WiFiManager* (third-party) |
| ESP1 | `SparkFun_SCD4x_Arduino_Library.h` | SparkFun *SCD4x Arduino Library* (third-party) |
| ESP1 | `config.h`, `structs.h`, `device_id.h`, `wifi_manager.h`, `cloud_client.h`, `sensors.h`, `aqi.h`, `uart_manager.h`, `control.h` | local |
| ESP2 | `Arduino.h` (+ `HardwareSerial` via core) | ESP32 Arduino core |
| ESP2 | `TFT_eSPI.h` | Bodmer *TFT_eSPI* (third-party) + **external** `User_Setup` file |
| ESP2 | `display.h`, `buttons.h`, `uart.h`, `relays.h`, `data.h`, `screens.h`, `images.h` | local |

### 3.5 Archive-internal history (new evidence)

The archive's own `.git` has **one commit**: `Initial ESP1 firmware for Pura Air`, 4 Aug 2026
(+0530), then a branch rename to `main`. Comparing working-tree blobs (CRLF→LF normalized)
against that commit's index:

- **Unchanged since the commit:** `aqi.*`, `config.h`, `device_id.*`, `sensors.h`, `structs.cpp`.
- **Modified after the commit:** `cloud_client.cpp/.h`, `esp1_codebase.ino`, `sensors.cpp`,
  `structs.h`, `uart_manager.cpp/.h`, `wifi_manager.cpp/.h`.
- **Untracked:** `control.cpp/.h`.

The committed `sensors.cpp` had a **blocking** `delay(30000)` with the line
`Waiting 30 seconds for PMS7003...`. It read PM from `frame[10..15]`, which gives
pm1 = atmospheric PM2.5, pm25 = atmospheric PM10 and **pm10 = the >0.3 µm particle count**. The
committed code also had an `IDEAL` mode (`MODE_IDEAL`), written to `/state` and `/controls`.
`config.h` (pins, `TEST-001`, `2.0.0`) is identical in both versions. **So the firmware version
string cannot tell the versions apart; the PMS warm-up log line and the `IDEAL` mode can.**

## 4. Board/GPIO reconciliation

Evidence-strength key:

- **Source:** what archived code does. Strong for code, says nothing about wiring or the flashed
  binary.
- **Derived:** a document written from source.
- **Reported:** user statement.
- **Datasheet:** manufacturer document. Strong only once the module is identified.
- **Physical:** photos or measurements of the unit. **None exists yet.**

| Source | Pin | Claim | Evidence strength |
| --- | --- | --- | --- |
| Archive `config.h` / `sensors.cpp` | ESP1 GPIO25 | PMS TX → ESP1 RX, UART1 9600 | Source |
| Archive `config.h` | ESP1 GPIO26 | ESP1 TX → PMS RX | Source |
| Archive `config.h` | ESP1 GPIO21 / 22 | SCD40 SDA / SCL | Source |
| Archive `config.h` | ESP1 GPIO34 | MQ135 AO (`analogRead`) | Source |
| Archive `config.h` / `uart_manager.cpp` | ESP1 GPIO16 / 17 | ESP2 link RX / TX, UART2 115200 | Source |
| `AirMonitor/uart.cpp` | ESP2 GPIO16 / 17 | ESP1 link RX / TX, UART2 115200 | Source |
| `AirMonitor/relays.h/.cpp` | ESP2 GPIO27 / 14 | Fan / mist relay, active-high, LOW at init | Source |
| `AirMonitor/buttons.h` | ESP2 GPIO25, 26, 33, 32, 35 | UP, DOWN, LEFT, RIGHT, SELECT (pressed = HIGH) | Source |
| `PIN_CONNECTIONS.txt` (Downloads, 31 Oct 23:35) | ESP1 25/26/21/22/34/16/17 | Same as archive. Adds "5 V to PMS VCC and MQ135 VCC; use a divider so GPIO34 ≤ 3.3 V; SCD40 VDD from 3.3 V" | Derived (+ advice; fitted divider unknown) |
| `PIN_CONNECTIONS.txt` | ESP2 23/19/18/15/2/4/(5) | TFT MOSI/MISO/SCLK/CS/DC/RST/(TOUCH_CS) from an external TFT_eSPI setup | Derived from files **not in the archive** |
| Phase 2C addendum (`PHASE_2B_PREFLIGHT.md` §Phase 2C) | ESP1 25/26/21/22/34/16/17 | User-reported map; user-reported **ESP32-WROOM-DA** controller | Reported |
| Phase 2C addendum, citing WROOM-DA datasheet v0.7 Table 2 note 2 / Table 3 | GPIO2, GPIO25 | Internal RF-switch pins, not led out as module I/O | Datasheet (applies only if module is DA) |
| `firmware/include/board_config.h` | all -1 | Disabled defaults; `PURA_REPORTED_WROOM_DA` true; static assert rejects 2/25 with sensor I/O | Guard (not evidence of wiring) |
| `firmware/include/local_config.example.h` | 25/26/21/22/34/16/17 | Reported map recorded, enables off | Reported (copy) |
| `firmware/README.md` pin table | same | GPIO25 "blocked for reported WROOM-DA" | Derived |
| Phase 2A/2B historical candidate | ESP1 RX16 for PMS | Superseded candidate | Historical |

**The fact-7 contradiction.** Three things cannot all be true:

1. Firebase showed live PM/CO2/T/RH changes from the physical unit.
2. The archived firmware reads the PMS on **GPIO25**.
3. On a genuine ESP32‑WROOM‑DA, GPIO25 drives the internal RF switch and is not available as I/O.

At least one of these is false:

- **(a)** the module is not a WROOM-DA;
- **(b)** the PMS TX is not actually on GPIO25; or
- **(c)** the flashed firmware differs from the archive.

Repository evidence cannot decide which. Note on (c): the only other version in evidence (the
4 Aug commit) uses the **same** `config.h` pins, so (c) would need a third, unseen build. Two
further inferences are untested:

- ESP2 uses **GPIO2 (TFT DC) and GPIO25 (UP button)**. If ESP2's screen and UP button work,
  ESP2 is very unlikely to be a WROOM-DA as well.
- If the live PM10 values were large particle counts, that would point to the 4 Aug parser.

**Decision:** unresolved pending physical evidence. The decisive items are handoff photos
**P03/P06** (shield text) and **P13** (PMS TX header pin), and log line **L1c**. **No pin, guard
or `board_config.h` change was made.**

## 5. Legacy dependency reconstruction

Nothing was installed. Locations searched:

| Location | Finding |
| --- | --- |
| `%LOCALAPPDATA%\Arduino15` (incl. `packages\esp32\hardware\esp32\*`, `libraries`) | **Does not exist** |
| `$HOME\Documents\Arduino\libraries` | Does not exist |
| Sketchbook per `$HOME\.arduinoIDE\arduino-cli.yaml` (`user: …\OneDrive\Documents\Arduino`) | Exists, **empty** (no libraries, no sketches) |
| `$HOME\.arduinoIDE` | IDE settings/logs only; `board_manager.additional_urls` = Espressif index; `recentRoots` empty |
| `firmware\.pio\libdeps` | Does not exist |
| `firmware\.platformio\packages` | `framework-arduinoespressif32 3.20017.241212+sha.dcc1105b` (Arduino-ESP32 2.0.17 bundled libs: WiFi, Wire, SPI, …), toolchain, esptool, scons. This is the **provisional target's** toolchain, not evidence of the legacy build. |
| `$HOME\.platformio` | Only `contrib-piohome` |
| Recursive search of `AppData\Local`, `AppData\Roaming`, `OneDrive`, `Documents`, `Downloads`, `.platformio`, `C:\dev`, `C:\Program Files`, `C:\Program Files (x86)` for `FirebaseESP32.h`, `SparkFun_SCD4x_Arduino_Library.h`, `WiFiManager.h`, `TFT_eSPI.h`, `User_Setup_Select.h` (excluding repo host stubs) | **No matches** |

| Legacy include | Library (inferred from API use) | Found locally | Version |
| --- | --- | --- | --- |
| `Arduino.h`, `WiFi.h`, `Wire.h`, `HardwareSerial.h` | ESP32 Arduino core used to build the flashed firmware | No (Arduino15 absent) | **UNKNOWN** |
| `FirebaseESP32.h`, `addons/TokenHelper.h` | Mobizt Firebase ESP32 Client (`signUp`, `setBSSLBufferSize`, `beginStream` consistent with a 4.x-era API) | No | **UNKNOWN** |
| `WiFiManager.h` | tzapu WiFiManager (non-blocking portal API: `setConfigPortalBlocking`, `getWiFiIsSaved`, `process`) | No | **UNKNOWN** |
| `SparkFun_SCD4x_Arduino_Library.h` | SparkFun SCD4x Arduino Library | No (repo has only a host-test stub) | **UNKNOWN** |
| `TFT_eSPI.h` + `User_Setup_Select.h`/`Setup42_ILI9341_ESP32.h` | Bodmer TFT_eSPI with a locally edited setup | No | **UNKNOWN** |
| Board options (board name, flash size, partition scheme, CPU/flash frequency) | — | Not recorded anywhere (no `sketch.yaml`/build profile in archive) | **UNKNOWN** |

**Result: blocker.** The ESP32 core and all four third-party libraries are UNKNOWN, so, as
required, **no `firmware/legacy_build/` profile and no generator script were created.** To
unblock, the PC that last built and flashed the unit (where `PIN_CONNECTIONS.txt` says
`Documents/Arduino/libraries/TFT_eSPI` existed) must supply:

- The `esp32` core version from the Arduino IDE Boards Manager, and the selected board and
  options from Tools.
- `library.properties` `name`/`version` for Firebase ESP32 Client, WiFiManager, SparkFun SCD4x
  and TFT_eSPI.
- A copy of the TFT_eSPI `User_Setup_Select.h` and the selected setup file. These contain pins
  only, no secrets.

Pinning to guessed versions was rejected because it would not establish that the flashed binary
is reproducible.

## 6. Contract preservation and publication lock

- `firmware/legacy/esp1_phase3c.patch` (40 lines) touches only `sensors.cpp`, `sensors.h` and
  `esp1_codebase.ino`.
  - It has 12 zero-context hunks (`@@ -N,0 +M… @@`), **0 removed lines and 0 context lines**.
  - None of its added lines mention a pin macro, `esp2Serial`, `uart_manager`, an `*_INTERVAL`,
    `calculateAQI`/AQI, `pmsSerial.begin`, `Wire.begin`, 9600 or 115200.
  - `uart_manager.*` (ESP2 protocol), `config.h` (pins/intervals), `aqi.*` and all ESP2 files
    are untouched.
  - Its `.ino` hunk adds `#error` unless `PURA_NETWORK_HOST_TEST`, so it is host-only.
- **Lock:** `firmware/include/publication_policy.h` turns `PURA_NETWORK_PUBLISH_ENABLED=1` into
  `#error "Phase 3C production publishing is locked…"`, and rejects `PURA_NETWORK_HOST_TEST`
  together with `ARDUINO`.
  - `firmware/scripts/test_config.py` case **`production_publish_enable_blocked`** (line 51)
    compiles with that define. It fails the suite unless the compiler exits non-zero **and**
    stderr contains `Phase 3C production publishing is locked` (lines 77–79).
  - Case `host_injection_on_device_blocked` (line 52) covers the second guard.
  - Both printed `PASS` in this run, inside `CONFIG_TESTS_PASS count=17`. No separate throwaway
    compile was needed.
- Not re-verified at device level in this phase, and carried from 3C: `begin()`,
  `runtimeConfigured()` and `TimeSync::begin()` return early, and the ESP HTTP transport returns
  -1. Host case `legacy-worker actual ESP HTTP transport is locked even with production-shaped
  identity` passed.

## 7. Line-ending note

`lib/main.dart` is LF in the index and **CRLF in the worktree** (58 CRLF / 58 LF; `git ls-files
--eol` → `i/lf w/crlf`). `core.autocrlf=true` comes from the **system** gitconfig.

- `git -c core.autocrlf=true diff --check` passes (exit 0).
- With `core.autocrlf=false`, any CRLF worktree file whose stat cache is dirty reports
  `trailing whitespace` on every line. This was reproduced on the restored fixture (§8 N9).
- `diff --check` results are only comparable when run with `core.autocrlf=true`.

## 8. Discrepancies and findings

| # | Finding | Status |
| --- | --- | --- |
| F1 (fact 1) | `esp32_provisional` builds the new disabled firmware, not legacy. Its UART map (PMS UART2, ESP2 UART1 reserved) differs from legacy (PMS UART1, ESP2 UART2). Never flash it to ESP1. | Unchanged |
| F3 (fact 3) | Phase 3C integration is host-only. The patch is additions-only and `#error`-guarded, and is applied only by `test_legacy_worker.py` to ignored output. | Confirmed (§6) |
| F5 (fact 5) | New firmware never calls `EspWifi::begin()`/`reconnect()`; the worker only observes Wi-Fi. Even unlocked, it would never connect. **Deferred to Phase 3F; not fixed.** Legacy Wi-Fi ownership is WiFiManager plus `Firebase.reconnectWiFi(true)`. | Open (3F) |
| F6 (fact 6) | Archives live outside the repo and are required by the host tests. `esp1_codebase.zip` contains `config.h` with the Firebase API key and DB URL, and a `.git` directory. **Never commit or copy either archive.** Both SHAs are unchanged. | Confirmed |
| F7 (fact 7) | GPIO25 / WROOM-DA / live-data contradiction (§4). | Unresolved; physical evidence required |
| F8 (fact 8) | PMS model: archive code, logs and `PIN_CONNECTIONS.txt` say PMS7003; 2A/AQI docs say PMS5003; `board_config.h` model 0. | Unresolved; label photo P09 |
| N1 | **Emulator environment:** with the shell's JDK 24 (`C:\Program Files\Java\jdk-24`) the Firestore emulator jar fails at start-up: `java.io.IOException: Unable to establish loopback connection` / `java.net.SocketException: Invalid argument: connect` in `UnixDomainSockets.connect`. Setting `-Djdk.net.unixdomain.tmpdir=C:\Windows\Temp` for that one process fixes it (18/18). 3C used a different documented process-local Java runtime. `run-emulators.js` does not pin Java. My diagnostic direct launch left one emulator JVM on port 18080 (PID 13184, started 19:58:38 by this session). It was identified and stopped before the passing run. After the passing run, the CLI reported a SIGINT shutdown, but its Firestore (port 18080) and RTDB (port 19000) JVMs were still listening on loopback. Both were started by this session's run and were stopped at the end of the session. Orphaned emulator JVMs on Windows can make the next run fail with `port taken`. | Environment; not a code change |
| N2 | **Firmware-version ambiguity** (§3.5): two ESP1 variants exist in the archive with identical `config.h`/version string. The older one mislabels PM channels (pm10 = particle count) and has a blocking warm-up and an IDEAL mode. Which one (or neither) is flashed is unknown. Fingerprints: `L1c` warm-up line; RTDB `state/mode = IDEAL`; PM10 ≫ PM2.5. | Open; handoff L1c + §11 |
| N3 | `PIN_CONNECTIONS.txt` notes are **stale against the archived ESP2**. It says ESP2 parses only `AQI:/TEMP:/HUM:/TANK:` (the archive parses JSON), sends nothing back (the archive sends `MODE:/FAN:/MIST:`), and has SELECT commented out (the archive dispatches SELECT). Its mtime is later than the AirMonitor files. Whether the flashed ESP2 matches the archive is unknown. | Open; handoff §6 |
| N4 | ESP2 TFT pin configuration lives in an external TFT_eSPI setup file, not in the archive. ESP2 cannot be rebuilt from the archive alone. | Open (§5 blocker) |
| N5 | ESP2 also uses GPIO2 and GPIO25. The DA question applies to both boards. | Open; P06 |
| N6 | Legacy `timestamp`, `lastSeen`, `last_updated` and `updated_at` are `millis()` uptime, not UTC, and `counter` resets each boot. The new Telemetry v2 requires UTC event time, so a cutover must not reuse these as timestamps. This is useful for the read-only ownership check (reset on ESP1 restart). | Cutover note |
| N7 | Legacy SMART mode depends on `/devices/<id>/forecast` containing boolean `fan`/`mist`. The repo's emulator fixture forecast (`aqi_10min`, `aqi_30min`, `calculated_at`, `indicator_version`, `source_event_id`) has no such fields. If the new backend became the `/forecast` writer, legacy SMART would never actuate (`Forecast has no fan/mist fields yet`). Observed in the emulator fixture only; production was not read. | Cutover risk (3F) |
| N8 | Legacy writes `/controls` as `{mode, source, updated_at}` using anonymous auth. Whether the repo's strict RTDB rules (if deployed) accept legacy writes was **not evaluated**. The emulator suite contains strict-controls rejection cases. | Unknown (3F) |
| N9 | The fixture restored by `git restore` is CRLF in the worktree (`i/lf w/crlf`) because of the system `autocrlf=true`. Content equals HEAD (`git diff` empty, `status` clean). Writing the exact LF blob bytes was tried (SHA-256 equal to `HEAD:` blob), but `status` then showed `M` from the stale index stat size. Since the index must not be touched, the `git restore` state was kept. The pre-run worktree line ending was not captured. | Documented |
| N10 | Expected from source, not verified: ESP2 boots with both relays OFF, and ESP1 resends relay commands only on mode/forecast change. After an ESP2 restart the relays can stay OFF in ECO/POWER until the next change (fail-off). ESP1 boots in SMART without calling `applyModeOutputs()`. The GPIO14 boot pulse may click the mist relay. | Behaviour note |
| N11 | ESP2 `ConnectedToESP1` latches true and never shows a lost ESP1. | Behaviour note |
| N12 | MQ135 AO: `PIN_CONNECTIONS.txt` says a divider is needed; whether one is fitted is unknown. Handoff M5/M6 with a 3.3 V stop rule. | Open |

## 9. Explicit unknowns

- The ESP1 and ESP2 module identity (shield text), the carrier boards and the real header nets.
- Which firmware binaries are flashed on ESP1 and ESP2, and whether they match either archived
  variant.
- The PMS model (5003 vs 7003) and where its TX wire physically lands.
- MQ135 AO voltage at GPIO34 and any divider; SCD40 supply input (3V3 vs VIN).
- Actuator power (mains vs low-voltage), relay module type and isolation.
- The ESP32 Arduino core, the four library versions and the board options used for the legacy
  build.
- The TFT_eSPI setup actually used.
- Whether production RTDB rules or forecast content currently match the legacy expectations.
  Not read, by rule.
- Real Wi-Fi reconnect timing, offline behaviour, display/button behaviour and relay behaviour.
  Handoff §§6–7.

## 10. Files

Created in this phase (the only repository writes):

- `docs/development/PHASE_3D_LEGACY_HARDWARE_BUILD_RECONCILIATION.md`
- `docs/development/PURA_AIR_HARDWARE_VALIDATION_HANDOFF.md`

Touched and restored to HEAD content:

- `docs/development/artifacts/telemetry-fixture.json` (the test rewrote it; `git restore`; no
  diff)

Not created: `firmware/legacy_build/` (blocked, §5), `firmware/include/local_config.h`, any
generator script. Not modified: ESP2, legacy drivers, GPIO mappings, `board_config.h`,
`publication_policy.h`, backend, Flutter, Firebase rules, both archives. Scratch extraction and
helper scripts live only in the session temp directory, outside the repository.

## 11. Final status

**SOFTWARE BUILD-READY / PHYSICAL VALIDATION PENDING**

"Software build" here means:

- The repository regression and the default-disabled `esp32_provisional` build reproduce the
  Phase 3C results exactly.
- The emulator suite needed the process-local Java socket-directory setting in §8 N1.

Reproducing the **legacy** ESP1/ESP2 firmware as a compile-only build is **blocked**: the core
version, the library versions and the TFT setup are UNKNOWN on this PC (§5). Nothing here makes
any build flash-ready. Physical validation awaits the handoff evidence, especially
P03/P06/P13/P09, M5 and L1c.
