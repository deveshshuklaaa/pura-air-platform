# PURA AIR Phase 3C: minimal legacy metadata and worker integration

Date: 1 November 2026 (Asia/Calcutta).
Branch: `feat/pura-air-stabilization`.
HEAD: `6359a2fe7288b0b5a29354f5c4892eb9e62dd4d6`.
Pre-production, host integration only. No commit, push, deployment, hardware access
or production Firebase write was performed.

## Scope and source boundary

The user identifies the uploaded legacy ESP1/ESP2 as the working implementation.
This milestone accepts that reference and preserves its acquisition implementation.
It does not infer electrical measurements or repeat the previous live audit.

Authoritative inputs, read only:

- `C:\Users\DEVESH SHUKLA\Downloads\esp1_codebase.zip`, SHA-256
  `7a034aa90f7f241f1a72bccb38f143b237d52a6d2c3d66fb42519f01a8f49555`.
- `C:\Users\DEVESH SHUKLA\Downloads\AirMonitor.zip`, SHA-256
  `82d9f395e67c6dbd598e4fda241abe18f2ebe8da3f28aa22b3ea08ea6b93f2d4`.

The repository's current PlatformIO entrypoint uses a provisional acquisition
implementation, not the uploaded legacy source. In particular, it uses PMS UART2
and a custom SCD state machine; legacy uses PMS UART1 and SparkFun SCD4x. Its MQ
warm-up policy also differs. Replacing those drivers or repurposing their UARTs
would exceed the requested boundary. They were not changed.

Instead, `firmware/legacy/esp1_phase3c.patch` contains **additions only** against
the uploaded `sensors.cpp`, `sensors.h` and `esp1_codebase.ino`. The host runner
checks the entire archive hash and every patch context before applying it to
ignored `.pio/phase3c/legacy/` build output. No original file is patched in place.
The patch is the concrete, reviewable legacy integration artifact, not an enabled
hardware build. Its entrypoint refuses compilation without host-test injection;
that injection separately refuses compilation with `ARDUINO` defined.

Only acquisition/loop sources, unchanged `aqi.cpp`/`structs.cpp` and their required
declaration headers are copied. `config.h` is read in memory solely to verify a
small allowlist of pins, intervals, `TEST-001` and version `2.0.0`; a new test-only
header contains only those public constants. No original configuration, Git
metadata, Firebase client implementation, WiFiManager implementation, passwords,
tokens or private keys are extracted. No `local_config.h` is created.

## Acquisition and freshness

The patch retains every original parser statement, SparkFun call, raw ADC call,
GPIO macro, warm-up check, sensor interval, local AQI assignment and local/global
value. It adds a separate `LegacyMetadata` value handoff:

| Channel | Success hook | Retained acquisition |
| --- | --- | --- |
| PMS7003 | Immediately after all three assignments in the checksum-success branch | UART1, RX25/TX26, 9600 8N1, atmospheric PM offsets, 30-second warm-up |
| SCD40 | Inside existing `readMeasurement()` success branch, after getters | SparkFun SCD4x, SDA21/SCL22, no conversion/calibration changes |
| MQ135 | Immediately after existing `analogRead(MQ135_PIN)` | GPIO34, integer raw counts, existing one-second polling |

Each channel has explicit `Startup`, `Fresh`, `Cached` or `Invalid` state. A new
poll changes Fresh to Cached; it never changes a last-success timestamp. An empty
PMS poll or false SCD `readMeasurement()` retains cached success metadata. The
SparkFun Boolean cannot distinguish "not ready" from every possible device error;
no such distinction is invented. Checksum failure marks PM invalid. Nonfinite or
out-of-contract SCD numbers and ADC codes outside 0..4095 mark optional metadata
invalid and do not renew last-success times. The original local sensor globals
are not overwritten by metadata validation.

ADC numeric validity is **not** proof of MQ heater readiness, calibration, voltage
safety, gas concentration or sensor presence. AO must not be directly connected to
GPIO34 without verified output range and protection/scaling. One SCD40 breakout
power input may be powered at a time. The WROOM-DA/GPIO25 guard and unresolved
module/carrier identity remain; no alternative pin is selected.

Success times use the existing `uptimeMs()` abstraction (`esp_timer` monotonic ms
on ESP32; a deterministic host substitute here), never the legacy Firebase uptime
field or upload counter. The adapter remains the only Telemetry v2 conversion.
Its existing freshness windows and optional omission rules are unchanged.

## Worker integration and local independence

`NetworkWorker::Session` extracts the processing state of the **existing worker**:
one existing `Outbox`, the Phase 3B adapter, anchored clock wrapper, existing boot
identity implementation and sequence counter. The RTOS task now uses this state
instead of `TelemetryPipeline`; no parallel admission path, task or queue is added.
The older portable pipeline remains for its existing tests, not runtime admission.
Session is noncopyable so its reference-owning adapter cannot be copied away from
its owning outbox. The previous warm-up and event cadence remain in the worker.

The existing single-slot, zero-wait FreeRTOS mailbox is retained. The legacy patch
submits its value-only snapshot after the existing one-second acquisition/local AQI
update. It does not call HTTP, wait on an outbox or alter the five-second ESP2 send
schedule. Only the worker calls transport. Its Wi-Fi object observes connection
state; Wi-Fi initialization/reconnect calls were removed from this worker so a
later legacy integration cannot compete with the existing WiFiManager owner.
No new Wi-Fi owner is introduced. Default firmware starts no Wi-Fi or SNTP.

Host builds inject a latest-snapshot mailbox substitute into the same worker
class and explicitly tick the same Session. This is test injection, not an
additional runtime queue/worker. The actual uploaded `loop()`, patched only with
the submission/setup additions and host-only guard, runs with unchanged local AQI
code. Tests count its local UART/control and Wi-Fi callbacks during offline,
unsynchronized-clock, auth failure, serialization rejection and full-queue cases.
Those callbacks are substitutes: this does not validate real ESP2 serial parsing,
relay actions, display rendering, scheduling latency or peripheral timing.

## Time, identity and serialized payload

No Phase 3B adapter, identity, sequence, Clock, serializer or Outbox implementation
was changed in Phase 3C. A clock without synchronized UTC admits nothing. Existing
UTC/monotonic anchoring and bounded holdover apply. Events before the clock anchor
are rejected; later events use measurement UTC, not send time or uptime. Existing
event ID, sequence, UTC timestamp and serialized bytes remain immutable on retry,
including across a later clock resynchronization. Only successful enqueue advances
the sequence. Full/invalid/auth-blocked events do not consume identities.

The integration fixture uses the trusted `TEST-001` identity, a clearly synthetic
boot nonce and synthetic sensor inputs. Its payload exercises `source=hardware`
to verify the eventual acquisition wire format; that field is not evidence of a
physical read in a host test. PM1/PM2.5/PM10 come from the actual legacy atmospheric
parser offsets. SCD floats and raw ADC counts retain their supplied values.
`pm25_raw`, `gas_index`, `voc_index` and legacy `counter` are never generated.

## Compile-time publication lock

`publication_policy.h` fixes publication false. Setting
`PURA_NETWORK_PUBLISH_ENABLED=1` is a compile error, not a runtime opt-in. Device
builds reject `PURA_NETWORK_HOST_TEST`. `NetworkWorker::begin()` returns before
task/mailbox creation, `runtimeConfigured()` returns false, and SNTP begin returns
before registering callbacks or calling `configTime`. The actual ESP HTTP transport
compiles as a negative return without including or constructing network clients;
the previous verified-TLS transport code is retained behind the locked compile
branch. No credentials can override this policy.

The host executable links no Firebase SDK, Wi-Fi implementation or socket code.
Its HTTP dependency is a memory mock; a separate case calls the actual disabled
ESP transport. Old cloud functions referenced by the uploaded loop resolve only
to host no-ops. These substitutes do not change or take over production ownership
of `/state`, `/controls`, `/forecast` or `/status`. No provisioning, Firebase rules,
backend, Flutter, ESP2 or production data were modified by this milestone.

## Evidence and remaining boundary

Host evidence covers the real legacy source's success branches and loop handoff,
the real adapter/serializer/outbox and the existing worker's portable processing.
PlatformIO evidence covers only the default-disabled provisional target, including
the RTOS wrapper. It does not compile SparkFun/legacy WiFiManager into a hardware
profile, exercise RTOS concurrency, synchronize real SNTP, verify real TLS or
validate sensors electrically. No new hardware dependency version was guessed.

The software integration is suitable for review before a separate hardware-build
and cutover plan. **It is not yet a flashable legacy replacement.** A later approved
phase must establish the exact installed SparkFun/legacy library versions and
board build, reconcile the carrier/module identification and electrical evidence,
then define the cloud ownership cutover. The provisional UART2/UART1 assignments
must never silently replace legacy UART1/UART2. The locked host-only patch cannot
be enabled merely by supplying local credentials or a runtime flag.


## Executed checks and actual outcomes

All commands below completed with exit code 0. No suite failed. The final firmware
run followed the review correction that invalid optional reads must retain the
previous last-success time, plus the Session copy-prevention change. The first
smoke run had 14 integration cases; the final run has 15 with the added regression.

| Command / component | Actual result |
| --- | --- |
| `npm run check` in `backend/` | 10 JavaScript syntax checks passed |
| `npm test` in `backend/` | 30 passed, 0 failed |
| `npm run test:emulators` in `backend/` | 18 passed, 0 failed; wrapper receipt and shutdown completed |
| `flutter analyze --no-pub` | No issues; 81.3 seconds |
| `flutter test --no-pub` | 26 passed, 0 failed |
| Complete firmware host command below | Core 22; canonical adapter 14; adapter JSON 1 + offline backend contract 1; config guards 17; legacy integration 15; legacy JSON 1 + offline backend contract 1; default acquisition 1 + failure-isolation 3; all passed |
| Archived Phase 3B adapter command below | 15 cases + JSON 1 + offline backend contract 1 passed |
| PlatformIO command below | SUCCESS; first rebuild 109.92 seconds, final incremental rebuild 26.84 seconds |
| `git diff --check` | Passed; no whitespace errors |
| Additional changed/new-file whitespace and credential-pattern scan | No findings; values were never printed |

Exact firmware commands executed from `C:\dev\PuraAir`:

```powershell
python firmware/scripts/test_legacy_worker.py --compiler C:\MinGW\bin\g++.exe --legacy-archive 'C:\Users\DEVESH SHUKLA\Downloads\esp1_codebase.zip'
python firmware/scripts/test_host.py --compiler C:\MinGW\bin\g++.exe --legacy-archive 'C:\Users\DEVESH SHUKLA\Downloads\esp1_codebase.zip'
python firmware/scripts/test_acquisition_adapter.py --compiler C:\MinGW\bin\g++.exe --legacy-archive 'C:\Users\DEVESH SHUKLA\Downloads\esp1_codebase.zip'
firmware\.venv\Scripts\python.exe -m platformio run --project-dir firmware -e esp32_provisional
```

The complete host command was run twice; the final pass includes all final source
changes. PlatformIO used process-local `PLATFORMIO_CORE_DIR=firmware/.platformio`
and `PIP_CONSTRAINT=firmware/requirements-lock.txt`, with inherited build override
flags removed and `local_config.h` confirmed absent. No dependencies were upgraded.
Default build size: RAM **22,032 / 327,680 bytes**; flash **293,389 / 1,310,720 bytes**.
This is compile/size evidence only. No upload, monitor, reset or serial command ran.

The emulator runner explicitly selected `demo-pura-security` and loopback Auth,
Firestore and RTDB. Production credential/project/database environment variables
and physical-device flags were removed from that child process. It used the
already documented process-local Android Studio Java runtime and absent
`.java-unix-sockets-disabled` workaround path; no firewall settings were changed.
Expected permission-denied warnings were negative security assertions, not failed
tests. The test-generated tracked telemetry fixture was restored byte-for-byte
in a `finally` block and checked against its entry backup. These are emulator
results, never production Firebase or physical sensor results.

## Phase 3C file inventory and preservation

The following inventory is relative to this task's entry, not relative to the
older checkpoint commit. Some changed files were already untracked at entry.
Eight existing files changed, six were created. The other **150 of 158 entry
project files** match their entry SHA-256 exactly, including backend, Flutter,
Firebase rules, provisional acquisition/configuration, the Phase 3B adapter/core,
existing fixtures and prior reports. Both original ZIP hashes are unchanged.
Nothing was staged. The eight unrelated presentation assets remain untracked,
excluded and untouched. Generated host sources/binaries, emulator logs and build
products remain ignored; no local credentials or private configuration were added.

Changed existing files:

- `firmware/src/network_worker.cpp`
- `firmware/src/network_worker.h`
- `firmware/test/legacy_stubs/Arduino.h`
- `firmware/README.md`
- `firmware/scripts/test_config.py`
- `firmware/scripts/test_host.py`
- `firmware/src/connectivity.cpp`
- `firmware/src/http_transport.cpp`

Created files:

- `docs/development/PHASE_3C_LEGACY_WORKER_INTEGRATION.md`
- `firmware/include/publication_policy.h`
- `firmware/legacy/esp1_phase3c.patch`
- `firmware/lib/PuraCore/src/legacy_metadata.h`
- `firmware/scripts/test_legacy_worker.py`
- `firmware/test/legacy_worker_tests.cpp`

## Checkpoint and next safe boundary

Phase 3C host software integration and requested regressions pass. The strict
publication lock remains. A later hardware build/cutover is blocked by:

1. No reviewed legacy hardware build profile or confirmed installed SparkFun and
   legacy dependency versions. The host-only patch is intentionally not flashable;
   the provisional target is not the working board replacement.
2. Module/carrier identification, GPIO25/WROOM-DA reconciliation, MQ AO protection
   and SCD power-input electrical evidence remain separate prerequisites. Existing
   user-confirmed working behavior does not supply those measurements.
3. Production provisioning and legacy/new state/control/forecast ownership cutover
   remain deferred. No mode conversion or relay/mist migration was attempted.

Next safe step: review this metadata/worker diff and prepare a separate, explicitly
scoped legacy compile-only build/cutover plan using the installed dependency
versions. Preserve UART1 PMS / UART2 ESP2 and every current electrical safety gate.
Do not enable transport, flash or replace the working firmware as part of that
review. No commit or push was created.

Exact final repository status (`git status --short --branch --untracked-files=all`):

```text
## feat/pura-air-stabilization...origin/feat/pura-air-stabilization
 M backend/test/telemetry-emulator.test.js
 M firmware/README.md
 M firmware/include/board_config.h
 M firmware/include/local_config.example.h
 M firmware/lib/PuraCore/src/pura_core.cpp
 M firmware/lib/PuraCore/src/pura_core.h
 M firmware/scripts/test_config.py
 M firmware/scripts/test_host.py
 M firmware/src/connectivity.cpp
 M firmware/src/http_transport.cpp
 M firmware/src/main.cpp
 M firmware/src/sensor_acquisition.cpp
 M firmware/src/sensor_acquisition.h
 M firmware/test/host_tests.cpp
 M integration_test/telemetry_e2e_test.dart
 M lib/main.dart
 M lib/models/device_snapshot.dart
 M lib/models/telemetry_reading.dart
 M lib/screens/device_dashboard_screen.dart
 M lib/state/device_state.dart
 M test/telemetry_test.dart
?? docs/development/PHASE_3A_REALTIME_TELEMETRY.md
?? docs/development/PHASE_3B_ACQUISITION_ADAPTER.md
?? docs/development/PHASE_3C_LEGACY_WORKER_INTEGRATION.md
?? firmware/include/publication_policy.h
?? firmware/legacy/esp1_phase3c.patch
?? firmware/lib/PuraCore/src/acquisition_telemetry.cpp
?? firmware/lib/PuraCore/src/acquisition_telemetry.h
?? firmware/lib/PuraCore/src/legacy_metadata.h
?? firmware/scripts/test_acquisition_adapter.py
?? firmware/scripts/test_legacy_worker.py
?? firmware/src/network_worker.cpp
?? firmware/src/network_worker.h
?? firmware/test/acquisition_telemetry_tests.cpp
?? firmware/test/adapter_tests.cpp
?? firmware/test/legacy_stubs/Arduino.h
?? firmware/test/legacy_stubs/HardwareSerial.h
?? firmware/test/legacy_stubs/SparkFun_SCD4x_Arduino_Library.h
?? firmware/test/legacy_stubs/Wire.h
?? firmware/test/legacy_stubs/legacy_io.h
?? firmware/test/legacy_worker_tests.cpp
?? firmware/test/stubs/Arduino.h
?? firmware/test/stubs/Wire.h
?? firmware/test/stubs/driver/uart.h
?? firmware/test/stubs/fake_io.h
?? lib/repositories/unavailable_device_repository.dart
?? output/divya-presentation/Glowing_Waters_of_Kerala_Divya_Shukla.pptx
?? output/divya-presentation/Glowing_Waters_of_Kerala_Divya_Shukla_Animated.pptx
?? output/divya-presentation/add_animations.py
?? output/divya-presentation/kerala-backwaters.png
?? output/divya-presentation/plankton.png
?? output/divya-presentation/revised-draft.pptx
?? output/divya-presentation/village-day.png
?? output/divya-presentation/village-food.png
```
