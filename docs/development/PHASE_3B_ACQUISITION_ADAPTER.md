# PURA AIR acquisition → telemetry v2 integration boundary

Date: 1 November 2026 (Asia/Calcutta).
Branch: `feat/pura-air-stabilization`.
HEAD: `6359a2fe7288b0b5a29354f5c4892eb9e62dd4d6`.
No commit, push, merge, deployment, hardware connection or production write.

## Scope and evidence

The user confirms the uploaded ESP1/ESP2 codebases are the working reference.
The previous read-only audit observed changing real Firebase records and automatic
physical-phone updates through direct Firebase subscriptions. This milestone does
not repeat that hardware audit or claim that the new adapter has run on a board.
Its acceptance evidence is host software tests and a default-disabled compilation.

The working reference retains PMS7003 on UART1 RX25/TX26 at 9600 8N1, SparkFun
SCD40 on SDA21/SCL22, MQ-135 raw ADC on GPIO34, and ESP2 on UART2 RX16/TX17 at
115200 8N1. Acquisition is scheduled every second; publishing every five seconds.
Both original archives remain untouched. Their SHA-256 values are:

- ESP1: `7a034aa90f7f241f1a72bccb38f143b237d52a6d2c3d66fb42519f01a8f49555`.
- ESP2: `82d9f395e67c6dbd598e4fda241abe18f2ebe8da3f28aa22b3ea08ea6b93f2d4`.

No working driver, GPIO, UART owner, cadence, calibration, ESP2 message or relay
policy was changed. The repository's provisional UART2 PMS / UART1 ESP2 reservation
and its tests remain unchanged; they are not the legacy board configuration. Its
disabled defaults and GPIO25/WROOM-DA guard remain. Changing those assignments or
bypassing that guard is outside this milestone.

## Implemented boundary

`firmware/lib/PuraCore/src/acquisition_telemetry.h/.cpp` provides a portable
`AcquisitionTelemetryAdapter`. Its dependencies are explicit references to:

- `MeasurementClock`, including an adapter around the existing synchronized `Clock`;
- `EventIdentity`, with a boot-identity implementation;
- `EventSequence`, with an admission counter implementation;
- the existing caller-owned `Outbox`.

It owns no transport, GPIO, driver, Wi-Fi instance or independent queue. The caller
must choose it as the sole admission path for that outbox. Production worker wiring
is intentionally not activated: the existing runtime/provisional main loop is
unchanged. Do not run two admission paths or copy snapshots from Firebase as if
they were newly successful acquisitions.

The input is the existing value-only `SensorSnapshot`. `pm.valid` represents a
successful complete PMS frame; all three PM values arrive together. `scd.valid`
represents one successful SCD measurement. MQ has explicit availability. Every
sample timestamp is the 64-bit monotonic time of successful acquisition. It is
never the legacy Firebase `timestamp`, upload counter, poll time or send time.

The original `readSensors()` retains values and does not return these success
indicators. A later authorized integration must expose metadata at the existing
checksum-success and `readMeasurement()`-success branches, preserving the parser
and SparkFun calls. Analog acquisition needs the same explicit sample-time handoff;
`analogRead()` alone cannot prove wiring/protection or detect all invalid inputs.
This adapter does not infer successful sampling from changed or unchanged values.

## Mapping and freshness

| Successful acquisition | Telemetry v2 |
| --- | --- |
| PMS atmospheric PM1 / PM2.5 / PM10 | `pm1` / `pm25` / `pm10`, unchanged numeric values |
| SCD CO2 / temperature / humidity | `co2` / `temperature` / `humidity` |
| MQ raw ADC | `mq135_raw`, integer counts only |
| Trusted device configuration | `device_id` |
| Injected identity + counter | `event_id`, `sequence` |
| Synchronized acquisition time | UTC Unix-ms `timestamp` |
| Explicit acquisition provenance | `hardware` or `simulator` |

PM must be valid, no more than 10 seconds old, nonfuture, in contract range, and
newer than the adapter's last admitted PM sample. Polling the same successful frame
again does not create another event. Missing/invalid required PM creates no event.
SCD channels are omitted together when invalid or older than 15 seconds. MQ is
omitted when unavailable, invalid or older than two seconds. Actual zero counts
remain zero. Optional failure never manufactures a zero or blocks otherwise valid
PM. These are adapter freshness policies, not changed sensor acquisition timing.

No `pm25_raw`, `gas_index`, `voc_index`, legacy `counter`, mode or output field is
generated. The source of the changing legacy `pm25_raw` field remains unresolved.
No canonical replacement or calibration formula is inferred.

The existing serializer/outbox is reused. SCD formatting now uses round-trip
numeric precision rather than rounding CO2 to an integer and temperature/humidity
to four decimals. This preserves supplied measurements; it does not change units,
calibration or the backend contract. Existing historical fixtures are unchanged.

## UTC, identity, sequence and retries

The installed provisional framework is Arduino ESP32 2.0.17 / ESP-IDF 4.4.7.
Existing `TimeSync` uses its supported SNTP callback, `configTime()` and
`gettimeofday()`; `uptimeMs()` uses `esp_timer_get_time()/1000`. The new clock
interface wraps the existing monotonic/UTC anchor rather than introducing a second
time service or Wi-Fi owner. No SNTP API from a newer IDF release is copied.

The existing anchor requires a plausible epoch (minimum 1 January 2025), rejects
pre-anchor/future sample times and expires after 24 hours without synchronization.
The adapter refuses event creation until this clock is valid, including an injected
clock that incorrectly returns a small uptime value. It does not backfill old
samples. Event UTC follows the successful PM acquisition time, not HTTP send time.
Optional SCD/MQ readings are recent asynchronous samples; no simultaneous-sampling
claim or per-field timestamp extension is made.

Local sensing, ESP2 and controls remain outside this cloud adapter and must keep
running when the clock, network or outbox is unavailable. After holdover expires,
new admission stops until synchronization recovers. Existing queued event bytes
are not retimestamped on resynchronization.

`BootEventIdentity` formats the supplied boot nonce with the next event counter.
The existing network worker obtains 128 bits through `esp_fill_random()` after
Wi-Fi initialization; the installed `WiFi.mode(WIFI_STA)` path starts the ESP32
Wi-Fi driver. No alternative RNG or ADC entropy initialization is introduced.
Host tests inject explicitly synthetic identities. Neither nonce nor sequence is
globally monotonic or durable across power loss; random uniqueness is probabilistic.

Sequence advances only after the existing outbox accepts/serializes the event.
Full queues, invalid data/time/identity and the authorization latch do not consume
sequence or mark a PM frame admitted. Retry performs no identity/sequence allocation.
The existing four-record RAM FIFO owns one frozen serialization per event. It is
bounded, not lossless or persistent offline storage. Backend durability begins at
durable HTTP acceptance, not at device enqueue.

## Backend coexistence boundary — STOPPED, not solved

No backend, Firebase rule, credential, telemetry contract or Flutter source changed.
`POST /ingest/{id}` retains active-device validation, private device credentials,
constant-time comparison, durable receipts, idempotency and HTTP status behavior.
The adapter's synthetic payload is checked by the actual backend validator offline.

The current backend persistence transaction replaces `/state` and `/forecast`.
It does not preserve legacy forecast `fan`/`mist` or every reported state field;
normal startup also writes authorization and echoes controls into state. Therefore
this implementation stops before any runtime ingestion/cutover for `TEST-001`.
No `/ingest/TEST-001` request, backend worker startup or production write occurred.
The legacy system retains ownership of its five existing paths, including the
existing forecast/control arrangement. No second Firebase writer is introduced.

The later ownership milestone must define commands versus reports, preserve
ECO/POWER/SMART, binary fan/mist capabilities and UART feedback, and coordinate
anonymous-device Firebase access with backend authentication. No mode translation,
device control API or new prediction/AI implementation is added here.

Flutter keeps its direct RTDB compatibility path unchanged. Legacy uptime causing
1970 receipt dates/offline warnings, missing MQ in `/state`, missing PM1 dashboard
support, indicator metadata and history remain documented migration work. No
warning is hidden and no measurement is copied to a new owner implicitly.

## Verification

`test_host.py` includes 14 new adapter cases plus JSON numeric/exact-field and
offline backend validation. `test_acquisition_adapter.py --legacy-archive ...`
adds a fifteenth case: byte-identical archived `sensors.cpp` is compiled under host
stubs, fed a synthetic PMS frame with deliberately different CF=1/atmospheric
values, and its actual atmospheric output is passed to the adapter. A second read
without a packet retains globals but cannot renew admission metadata.

Only archived `sensors.cpp` and credential-free `sensors.h` enter ignored `.pio`
test output. A five-pin host configuration is generated from verified allowlisted
constants; archive `config.h`, API keys, Git metadata and ESP2 source are not copied.
SparkFun/Arduino/UART/I2C/ADC are stubbed: this proves software wiring of the parser,
not sensor behavior, scheduling, calibration, voltage or physical continuity.

Final regression command outcomes and preservation checks follow below.

## Final commands and actual outcomes

| Command | Actual outcome |
| --- | --- |
| `npm run check` (backend) | Exit 0; all ten configured syntax checks passed. |
| `npm test` (backend) | Exit 0; 30 passed, 0 failed/cancelled/skipped. |
| `npm run test:emulators` (backend) | Exit 0; 18 passed, 0 failed/cancelled/skipped; completion receipt observed; normal emulator shutdown. |
| `flutter analyze --no-pub` | Exit 0; no issues found (73.8 seconds). |
| `flutter test --no-pub` | Exit 0; 26 passed. |
| `python firmware/scripts/test_host.py --compiler C:\MinGW\bin\g++.exe` | Exit 0; 22 existing core cases, 14 new adapter cases, JSON mapping + offline backend contract checks, 15 configuration probes and 4 existing stub-adapter checks passed. |
| `python firmware/scripts/test_acquisition_adapter.py --compiler C:\MinGW\bin\g++.exe --legacy-archive <working-archive>` | Exit 0; 15 cases including the unmodified archived parser, plus JSON mapping and offline backend contract checks passed. |
| `firmware\.venv\Scripts\python.exe -m platformio run --project-dir firmware -e esp32_provisional` | Exit 0; SUCCESS, 102.25 seconds. Default-disabled RAM 22,032/327,680 bytes; app flash 294,917/1,310,720 bytes. New adapter translation unit compiled. No enabled-target size or runtime claim. |
| `git diff --check` | Exit 0; existing line-ending notices only. New authored files also checked for trailing whitespace. |

The emulator process removed inherited production credentials/project/endpoint and
phone flags and ran only the existing `demo-pura-security` loopback Auth,
Firestore and RTDB services. The existing documented Java runtime and process-only
nonexistent Unix-socket-directory workaround were used; no dependency or machine
setting changed. Expected permission-denied assertions passed. The suite's
temporary exported synthetic fixture was restored byte-for-byte to its entry
contents before Flutter tests. Neither fixed firmware fixture nor physical-phone
fixture was regenerated. No test assertion was weakened or existing provisional
UART test changed.

There were no failing regression tests. An initial README patch had a mismatched
heading and was rejected without writing; it was reapplied against the actual
heading. No product change was made in response to a test failure.

## File inventory and preservation

Modified during this milestone (in addition to pre-existing Phase 3A edits):
- `firmware/README.md`
- `firmware/lib/PuraCore/src/pura_core.cpp`
- `firmware/lib/PuraCore/src/pura_core.h`
- `firmware/scripts/test_host.py`

Created during this milestone:
- `docs/development/PHASE_3B_ACQUISITION_ADAPTER.md`
- `firmware/lib/PuraCore/src/acquisition_telemetry.cpp`
- `firmware/lib/PuraCore/src/acquisition_telemetry.h`
- `firmware/scripts/test_acquisition_adapter.py`
- `firmware/test/acquisition_telemetry_tests.cpp`
- `firmware/test/legacy_stubs/Arduino.h`
- `firmware/test/legacy_stubs/HardwareSerial.h`
- `firmware/test/legacy_stubs/SparkFun_SCD4x_Arduino_Library.h`
- `firmware/test/legacy_stubs/Wire.h`
- `firmware/test/legacy_stubs/legacy_io.h`

All other **144 entry project files** matched their entry SHA-256 hashes.
In particular, backend/Flutter/rules/contracts, board configuration, main loop,
network worker, acquisition drivers, earlier tests/reports and saved fixtures
remain unchanged from task entry. Both archive hashes match the values above.
No local_config.h, production key, new credential or endpoint was created.
No staging, commit, push, merge or deployment occurred. The eight unrelated
presentation assets were neither opened nor changed.

Generated host binaries/reference copies, default firmware artifacts and local
emulator/build caches remain ignored. Do not stage generated artifacts or the
unrelated presentation assets.

Final Git status:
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
?? firmware/lib/PuraCore/src/acquisition_telemetry.cpp
?? firmware/lib/PuraCore/src/acquisition_telemetry.h
?? firmware/scripts/test_acquisition_adapter.py
?? firmware/src/network_worker.cpp
?? firmware/src/network_worker.h
?? firmware/test/acquisition_telemetry_tests.cpp
?? firmware/test/adapter_tests.cpp
?? firmware/test/legacy_stubs/
?? firmware/test/stubs/
?? lib/repositories/unavailable_device_repository.dart
?? output/
```

## Remaining blockers and next safe step

1. Runtime success metadata and the worker admission seam have not been wired into
   the working legacy application. That is deliberately separate from this
   host-proven boundary; retain its acquisition and WiFiManager ownership.
2. TEST-001 projection/control ownership and compatible device authentication must
   be designed before any real ingestion or worker activation. Current backend
   projection would compete with legacy state/forecast. No speculative fix is made.
3. The pm25_raw writer, exact fitted board/module and MQ electrical documentation
   remain unresolved. Host tests cannot establish hardware calibration or safety.

Next safe step: review this portable adapter and the explicitly stopped ownership
boundary. Then authorize a minimal metadata/worker integration plan on a
credential-sanitized copy of the working ESP1 source, with the same single outbox,
no driver/UART rewrites and production publishing still disabled. Physical cutover,
controls, Flutter compatibility fixes and any live migration require separate scope.

