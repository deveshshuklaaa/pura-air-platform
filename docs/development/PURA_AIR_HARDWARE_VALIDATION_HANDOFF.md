# PURA AIR — Hardware documentation checklist (for the person holding the unit)

Prepared: 1 December 2026, Phase 3D-A. Written for a non-developer.

## 0. Read this first

The PURA AIR unit in front of you is **already built and already running its original
("legacy") software**. It has sent live air readings to the cloud before. **Your job is only to
document it exactly as it is.** You are a careful observer with a camera, a multimeter and a
laptop. You do not fix, improve, rewire or reprogram anything.

The unit has two small computer boards (both are ESP32 boards):

- **ESP1, the sensor board.** Reads the dust sensor (PMS), the CO2/temperature/humidity sensor
  (SCD40) and the gas sensor (MQ135), and talks to Wi-Fi and the cloud.
- **ESP2, the display board.** Drives the colour screen and the buttons, and switches the fan
  relay and the mist relay.

Throughout this document:

> **[Expected from source, not verified]** means: "this is what the software we have *should*
> do, according to its code". Nobody has checked it on the real unit yet. If you see something
> different, **that is a useful finding, not a mistake on your part.** Write down what you
> actually saw.

You need:

- A phone camera, preferably with a macro or close-up mode
- A digital multimeter that can measure DC volts
- A Windows laptop with the **Arduino IDE 2** installed (only its Serial Monitor is used). PuTTY
  also works.
- A USB data cable that fits each ESP board
- 2–3 hours, and access to the Wi-Fi router's power switch for one 5-minute test
- Devesh available by phone or chat during sections 4, 6 and 7 (see section 11)

---

## 1. Safety first (do this before anything else)

1. **Find out how the fan, the mist maker and any pump are powered.** Look at their plugs and
   cables. Do not open anything to find out.
   - If anything plugs into a **wall socket (230 V / 110 V mains)**, or the relay module has
     mains wires on its screw terminals, then **do not open, touch or probe that part at all.
     Photos only, with the unit unplugged from the wall.**
   - If everything runs from a low-voltage adapter (for example 5 V or 12 V DC), write down the
     voltage and current printed on the adapter label.
2. **Unplug the whole unit before taking any close-up wiring photo where a wire must be moved
   aside.** It is better still to **move no wires at all**. Photograph from different angles
   instead.
3. Use the multimeter **only in DC volts mode** (section 3). Never use continuity (beep),
   resistance (Ω) or current (A) modes on a powered unit.
4. **Stop immediately, unplug at the wall, and call Devesh if you notice any of these:**
   - A hot component (too hot to keep a finger on), or any burning or "electrical" smell
   - Smoke, sparks, crackling, or a melted or discoloured part
   - A loose or fallen wire, a wire touching a different pin, bare copper touching metal
   - Water from the mist maker near the boards or wiring
   - A relay clicking continuously on and off, or the fan or mist turning on and off by itself
     repeatedly
   - Any measurement in section 3 that tells you to stop

| # | Safety check | Answer (write it in) |
| --- | --- | --- |
| S1 | Fan power source (mains plug / adapter V and A / from board) | |
| S2 | Mist maker power source | |
| S3 | Pump power source (or "no pump") | |
| S4 | Any mains wiring visible inside the unit? (yes/no) | |
| S5 | How ESP1 is powered (USB from charger / USB from laptop / wires to its 5V or VIN pin / unknown) | |
| S6 | How ESP2 is powered (same choices) | |
| S7 | Any abort condition seen during the whole session? (describe) | |

---

## 2. Photos

Take photos in good light, in focus, filling the frame. For any text, take one photo far
enough away to show *where* it is, then one close-up where the text is **readable**. If the
text is too small, use the phone's 2× zoom or macro mode, or a magnifying glass in front of the
lens.

**The single most important photo is P03: the writing on ESP1's metal shield.** The software
uses ESP1 pin "25" for the dust sensor. On one specific chip type (ESP32‑WROOM‑**DA**), pin 25
is used internally for the antenna and is not available. The shield text tells us which chip
type is fitted. Photo P13 (where the dust sensor's TX wire lands) is the second half of that
check.

1. Unplug the unit if you need to tilt or turn it to see the boards. Otherwise photograph it as
   it is.
2. Take the photos below. Name them as in the table, or keep a list of which photo is which.
3. Do not peel off stickers, remove screws, de-solder or pull connectors to get a better view.

| Photo | What to photograph | Taken? |
| --- | --- | --- |
| P01 | Whole unit, outside, all sides | |
| P02 | Inside overview showing both boards, sensors, relays and power supplies together | |
| P03 | **ESP1 metal shield (the silver rectangle on the board), readable close-up of ALL the text** (for example "ESP32-WROOM-32E", "ESP32-WROOM-DA", plus any code lines) | |
| P04 | ESP1 board front, whole board, with header pin labels (the printed text next to the pins) readable | |
| P05 | ESP1 board back (only if visible without moving wires) | |
| P06 | ESP2 metal shield, readable close-up of all the text | |
| P07 | ESP2 board front with header labels readable | |
| P08 | ESP2 board back (only if visible without moving wires) | |
| P09 | Dust sensor (PMS) label. **Does it say PMS5003 or PMS7003?** Plus any sticker or date code. | |
| P10 | SCD40 breakout board, both sides if visible. **Show which power pin is wired: "3V3"/"3.3V" or "VIN"/"5V".** | |
| P11 | MQ135 gas sensor module, front (sensor can) and back (small components and pin labels AO / DO / VCC / GND) | |
| P12 | **Where the MQ135 "AO" wire ends on ESP1.** Is there a resistor or small board between AO and ESP1? | |
| P13 | **Where the dust sensor's TX wire ends on ESP1**: the header pin and its printed label | |
| P14 | Wires between ESP1 and ESP2 (expected: two signal wires and a ground) | |
| P15 | Relay module(s) or driver boards, front with labels; terminal side showing what is connected (photo only) | |
| P16 | Every power supply / adapter label (voltage, current, model) | |
| P17 | ESP2 button wiring and the five buttons | |
| P18 | The screen showing the HOME page, in focus | |

---

## 3. Voltage measurements (DC volts only)

Rules:

1. Set the multimeter to **DC volts (V⎓)**, range 20 V if it is not auto-ranging.
2. The unit is **powered and idle**: running normally, nobody pressing buttons.
3. **Black probe on an ESP1 GND pin**, for every measurement. Clip it if you have a clip lead.
4. Touch the red probe only to the **top of a header pin or solder joint** that you can reach
   without moving wires. Hold it steady. **Never let the probe tip bridge two neighbouring pins.**
5. **No continuity (beep), no resistance (Ω), no current (A) measurements.** Do not measure
   anything on the relay or mains side.
6. If a point is hard to reach, write "not reachable" and skip it. Do not move wires to get
   there.

**Stop rule:** if the MQ135 AO voltage at ESP1 (M5) is **ever above 3.3 V**, stop
measuring, write the value down, and tell Devesh. That is more than the ESP32 input is rated
for.

| # | Measure (red probe at…) | Expected [Expected from source, not verified] | Measured value | Notes |
| --- | --- | --- | --- | --- |
| M1 | ESP1 pin labelled **3V3** | about 3.3 V (roughly 3.2–3.4 V) | | |
| M2 | ESP1 pin labelled **5V** or **VIN** (if present) | about 5 V if powered by USB or 5 V | | |
| M3 | Dust sensor (PMS) VCC wire / pin | about 5 V (its fan needs 5 V) | | |
| M4 | SCD40 power pin that is wired (3V3 or VIN, see P10) | 3.3 V if on 3V3; about 5 V if on VIN | | |
| M5 | **ESP1 pin that the MQ135 AO wire connects to (labelled 34 / D34 / IO34)** | **must be below 3.3 V**; value unknown | | **Stop if above 3.3 V** |
| M6 | MQ135 module's own **AO** pin | unknown (can be up to ~5 V if MQ135 runs on 5 V) | | |
| M7 | MQ135 module **VCC** pin | about 5 V (or 3.3 V) | | |
| M8 | ESP2 pin labelled **3V3** (black probe still on ESP1 GND) | about 3.3 V; also shows that the grounds are shared | | |
| M9 | Is there a resistor or divider between MQ135 AO and ESP1? (from looking, not measuring) | PIN_CONNECTIONS notes say a divider is needed; unknown whether it was fitted | | |

If M5 and M6 differ a lot (for example M6 = 4.2 V but M5 = 2.1 V), there is probably a divider
in between. Photograph it (P12).

---

## 4. Serial logs (the text each board prints)

Each board prints a running text log over its USB cable at **115200 baud**. You will record
**10 minutes from ESP1, then 10 minutes from ESP2**, and save each as a `.txt` file.

**Before you plug in a laptop:**

- If the ESP board is **already powered through its USB socket** (from a phone charger, for
  example), unplug that cable and plug the board into the laptop instead. The board will
  restart. That is fine.
- If the board is **powered by wires to its 5V/VIN pin** (answer S5/S6), **stop and send Devesh
  a photo before plugging a USB cable in.** Two power sources at once can be harmful on some
  boards.
- **Do not press "Upload" (→ arrow), "Verify" or anything in the Tools → "Burn Bootloader" or
  "Erase" menus.** You only open the Serial Monitor. If the IDE asks to install or update
  boards or libraries, click **No / Later**.

Steps (Arduino IDE 2):

1. Plug ESP1 into the laptop. In **Tools → Port**, note the new COM port (for example COM5).
2. Open **Tools → Serial Monitor**. Set the speed box (bottom right) to **115200 baud**. Turn
   on the **timestamp** option (clock icon) if your version has it.
3. **Opening the Serial Monitor restarts the board. This is expected.** You should see a start
   banner.
4. Note the **clock time on your phone** when the banner appears (write it in L-table below).
5. Let it run for **at least 10 minutes**. Do not press buttons during the first 10 minutes on
   ESP1.
6. Select all the text in the monitor (click in it, Ctrl+A, Ctrl+C), paste it into Notepad and
   save it as `L1_ESP1_serial.txt`. If the monitor seems to drop old lines, copy and paste into
   the same Notepad file every 3 minutes.
7. Unplug, and restore ESP1's original power exactly as it was. Repeat steps 1–6 for ESP2 and
   save `L2_ESP2_serial.txt`. During ESP2's log you will do section 6 (buttons).

**What ESP1 should print** [Expected from source, not verified]:

```text
========================================
        PURA AIR ESP1 FIRMWARE
========================================
Firmware : 2.0.0
Device    : TEST-001

SCD40 initialized
PMS7003 initialized
PMS7003 warming up (30 s), PM values will follow
UART Initialized
Trying WiFi...
WiFi Connected
WiFi up, starting Firebase...
Signing in...
Firebase Authentication Success
SignUp finished
Firebase ready: 1
Firebase Ready
Control Stream Started

ESP1 Boot Complete
```

Then, **once per second**, a block like this:

```text
CO2 : 612.00
Temp : 24.50
Humidity : 58.00
PM1 : 10
PM2.5 : 18
PM10 : 25
MQ135 : 1840
------------------------------
```

(The numbers above are only examples.) Notes:

- **PM1 / PM2.5 / PM10 stay at 0 for about the first 30 seconds.** The dust sensor is warming
  up. That is expected.
- CO2/Temp/Humidity start at 0.00 and update about every 5 seconds. The same value repeating
  for 5 lines is normal.
- You may also see lines like `Stream path:`, `Stream value:`, `SMART: waiting for forecast
  fan/mist`, `Forecast: fan=1 mist=0`, `-> ESP2 FAN:1 MIST:0`,
  `Forecast has no fan/mist fields yet`.
- **The exact warm-up line is important.** Copy whichever of these you see, word for word:
  - `PMS7003 warming up (30 s), PM values will follow`
  - `Waiting 30 seconds for PMS7003...` (an older version of the software prints this one)
  - something else

**What failures look like** (write down if you see them; do not try to fix them):

| Log line | Meaning [Expected from source, not verified] |
| --- | --- |
| `SCD40 initialization FAILED` | CO2/temperature/humidity sensor not answering; CO2/Temp/Humidity stay 0.00 |
| `PMS checksum failed` (repeating) | Dust sensor data is corrupted on the wire |
| PM values stay 0 long after 1 minute | No dust sensor data arriving at ESP1 |
| `MQ135 : 0` or `MQ135 : 4095` all the time | Gas sensor input at the bottom or top of the range |
| `Running Offline` / `WiFi setup page open: join 'PURA_AIR_SETUP' …` | ESP1 could not join Wi-Fi. **Do not join that network or enter anything.** |
| `Firebase Auth Failed`, `Error code:` … | Cloud sign-in failed. Copy the lines; do not share any passwords. |
| Text that is unreadable garbage | Wrong baud rate. Check 115200. |

**What ESP2 should print** [Expected from source, not verified]:

```text
UART Initialized
ESP1 -> {"aqi":95,"co2":612.0,"temp":24.5,"hum":58.0,"pm1":10,"pm25":18,"pm10":25,"mq":1840,"mode":"SMART"}
```

About every 5 seconds there is a new `ESP1 -> {...}` line. There may also be `ESP1 -> MODE:ECO`,
`ESP1 -> FAN:1`, `ESP1 -> MIST:0`. When you press a button, ESP2 prints its name: `UP`, `DOWN`,
`LEFT`, `RIGHT`, `SELECT`.

| # | Log item | Value / answer |
| --- | --- | --- |
| L1 | ESP1 log file saved, length in minutes, COM port | |
| L1a | Phone clock time when ESP1 banner appeared | |
| L1b | Firmware and Device lines from banner (copy exactly) | |
| L1c | Exact PMS warm-up line (copy exactly) | |
| L1d | `SCD40 initialized` or `FAILED`? | |
| L1e | Any `PMS checksum failed`? (how many) | |
| L1f | Wi-Fi/Firebase lines seen (copy; **never** include any password) | |
| L2 | ESP2 log file saved, length in minutes, COM port | |
| L2a | Phone clock time when ESP2 log started | |
| L2b | Are `ESP1 -> {…}` lines arriving about every 5 s? | |
| L2c | Anything unexpected in either log | |

**Important side effects** [Expected from source, not verified]:

- Restarting ESP1 resets its mode to **SMART**. A few seconds later the screen should also show
  SMART.
- Restarting ESP2 switches **both relays OFF** at start-up. ESP1 only sends relay commands when
  the mode or the cloud forecast *changes*, so the fan/mist may stay OFF after ESP2 restarts
  until the next change. Note what happens; do not try to correct it.
- The mist relay may **click briefly** when ESP2 powers up (a known property of its GPIO14 pin).

---

## 5. Readings to copy out

From `L1_ESP1_serial.txt`, after the first minute (once warm-up is over), copy **10
consecutive blocks** into this table. A reference reading is optional, for example a room
thermometer or the phone's weather app for outdoor temperature/humidity.

| Block | Time | PM1 | PM2.5 | PM10 | CO2 | Temp | Humidity | MQ135 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | | | | | | | | |
| 2 | | | | | | | | |
| 3 | | | | | | | | |
| 4 | | | | | | | | |
| 5 | | | | | | | | |
| 6 | | | | | | | | |
| 7 | | | | | | | | |
| 8 | | | | | | | | |
| 9 | | | | | | | | |
| 10 | | | | | | | | |
| Ref (optional) | | — | — | — | — | | | — |

Plausibility notes [Expected from source, not verified]: PM1 ≤ PM2.5 ≤ PM10 is normal. Indoor
CO2 is usually 400–2000. MQ135 is a raw number between 0 and 4095, not a gas concentration. If
**PM10 is much larger than PM2.5 all the time** (for example PM10 in the hundreds or thousands
while PM2.5 is small), say so. That pattern would point to the older software version.

---

## 6. Display board (ESP2): screen, buttons, fan and mist

How the software says it works [Expected from source, not verified]:

- **Screens:** HOME → (RIGHT) → MANUAL → (RIGHT) → STATUS → (RIGHT) → HOME. LEFT goes the other
  way.
  - **HOME** shows a big AQI number ("--" until data arrives), an air-quality word (Waiting /
    Good / Moderate / Poor / V.Poor / Severe / Hazard), the current mode (SMART / ECO / POWER),
    a battery/tank picture and a gear icon. The tank and battery are **not measured**; they are
    fixed pictures.
  - **MANUAL** shows a FAN row and a MIST row, each ON or OFF.
  - **STATUS** has a menu: Current, Predictive, Raw Readings. "Current" shows AQI, Status, Temp,
    Humidity, Mode and "ESP1 Linked/Waiting". "Raw" shows CO2, PM1.0, PM2.5, PM10, MQ135, Temp
    and Hum. "Predictive" only says "No prediction data on the device yet."
- **Buttons:** UP / DOWN move the yellow highlight. SELECT activates the highlighted item. LEFT /
  RIGHT change screens. On a detail page, SELECT or LEFT goes back.
- **Modes:** on HOME, highlight the mode box and press SELECT. It steps
  **SMART → ECO → POWER → SMART**. ESP2 tells ESP1, ESP1 records the mode in the cloud and then
  decides the relays:
  - **ECO:** fan ON, mist OFF
  - **POWER:** fan ON, mist ON
  - **SMART:** fan and mist follow the cloud forecast's fan/mist values, checked every 5 seconds
    while online. With no forecast, the relays stay as they were.
- **Manual toggle:** on MANUAL, highlight FAN or MIST and press SELECT to flip that relay. ESP1 is
  told but does not override it. The next mode change or forecast change will override it.

**Caution:** if the fan or mist does something you do not expect (for example it stays on with
water near electronics), unplug at the wall. Do not keep pressing buttons.

Steps (do these while ESP2's log is recording, so each press appears in the log):

1. Film a short video (10–20 s) of each screen: HOME, MANUAL, STATUS → Current, STATUS → Raw.
2. Press each button once on HOME and write down what happened. Film it.
3. Change the mode with SELECT to ECO, wait 10 s, then POWER, wait 10 s, then SMART, wait 30 s.
   Each time, note what the fan and the mist do, and film it.
4. On MANUAL, toggle FAN once and MIST once (and back again). Note the result.
5. Check that "Raw" values on the screen roughly match the latest ESP1 log values.

| # | Check | Expected [Expected from source, not verified] | What actually happened (+ video file) |
| --- | --- | --- | --- |
| D1 | HOME shows AQI, status word, mode | AQI number, word, SMART | |
| D2 | UP button | highlight moves | |
| D3 | DOWN button | highlight moves | |
| D4 | LEFT button | goes to STATUS (from HOME) | |
| D5 | RIGHT button | goes to MANUAL (from HOME) | |
| D6 | SELECT button (mode box highlighted) | mode changes to the next one | |
| D7 | Mode ECO: fan / mist | fan ON, mist OFF | |
| D8 | Mode POWER: fan / mist | fan ON, mist ON | |
| D9 | Mode SMART: fan / mist | follows cloud forecast; may stay as before | |
| D10 | MANUAL FAN toggle | fan relay flips, row shows ON/OFF | |
| D11 | MANUAL MIST toggle | mist relay flips, row shows ON/OFF | |
| D12 | Raw screen matches ESP1 log? | roughly the same values | |
| D13 | Any button that does nothing, or acts on its own | none | |

---

## 7. Offline test (Wi-Fi router off for 5 minutes)

Purpose: see whether the unit keeps working locally when the internet is gone.

1. Make sure ESP1's log is recording (Serial Monitor open on ESP1, timestamp on). Note the mode
   shown on the screen.
2. Note the phone clock time and **switch the Wi-Fi router off** (power button or plug).
3. Watch for **5 minutes**:
   - Do the ESP1 sensor blocks keep printing every second?
   - Does the ESP2 screen keep updating (Raw page values change)?
   - Do the fan and mist stay steady, without chattering?
4. **Do not join or touch the `PURA_AIR_SETUP` Wi-Fi network if it appears on your phone.** After
   about 2 minutes offline, ESP1 is expected to open that setup network by itself. Leave it alone.
5. Note the time and **switch the router back on**. Keep logging until a `WiFi Connected` line
   appears, or 10 minutes pass.
6. Save the log as `L3_ESP1_offline_test.txt`.

Expected [Expected from source, not verified]: sensor lines and the ESP2 screen continue. The
relays keep their last state; in SMART mode nothing changes while offline. ESP1 prints
`WiFi lost, waiting for it to come back...` and, after about 2 minutes, `WiFi setup page open:
join 'PURA_AIR_SETUP' …`. After the router is back, ESP1 retries the saved network about every
60 seconds and prints `Retrying saved WiFi...` and then `WiFi Connected: <network name>`. So
expect reconnection within roughly 1–2 minutes of the router being fully up. Router start-up
time is extra.

| # | Check | Result |
| --- | --- | --- |
| O1 | Time router OFF / time router ON / time `WiFi Connected` seen | |
| O2 | ESP1 sensor lines kept printing every second while offline? | |
| O3 | ESP2 screen kept updating while offline? | |
| O4 | Fan / mist behaviour while offline (steady / changed / chattering) | |
| O5 | Messages seen (`WiFi lost…`, `setup page open…`, `Retrying saved WiFi...`) | |
| O6 | Reconnect time (router fully on → `WiFi Connected`), in seconds | |
| O7 | Did the `PURA_AIR_SETUP` network appear on your phone? (look only, do not join) | |

---

## 8. Network facts

Write down **only** the items below. **Never write, photograph or send the Wi-Fi password or
any cloud password, key or console screenshot.**

| # | Item | Answer |
| --- | --- | --- |
| N1 | Wi-Fi network **name** the unit uses (from `WiFi Connected: <name>` in the log, or ask the owner) | |
| N2 | Signal strength (RSSI) if the log shows it [Expected from source: the legacy software does not print RSSI] | |
| N3 | Router distance from the unit / walls in between | |
| N4 | 2.4 GHz network? (ESP32 only supports 2.4 GHz) | |
| N5 | Reconnect behaviour summary (from section 7) | |

---

## 9. What NOT to do

- **No flashing / uploading / "Upload" button**, no "Erase Flash", no "Burn Bootloader", no
  board or library installs or updates.
- **No code edits**, no opening or changing sketch files.
- **No factory reset**, no holding the BOOT/EN buttons, no joining `PURA_AIR_SETUP` and no
  entering anything on its setup page.
- **No rewiring "to fix" something**, no unplugging sensor connectors, no adding resistors.
- **No continuity, resistance or current measurements** on the powered unit. Never measure on
  the mains side.
- **No sharing of the Wi-Fi password, cloud keys or the Firebase console.** No screenshots of
  account pages.
- If something looks wrong, **document it and tell Devesh**. Do not try to fix it.

---

## 10. How to send the evidence back

Make one folder named `PURA_AIR_EVIDENCE_<YYYY-MM-DD>_<your initials>`, with:

```text
PURA_AIR_EVIDENCE_2026-12-05_AB/
  01_photos/        P01_whole_unit.jpg … P18_home_screen.jpg
  02_measurements/  M_table.txt (or a photo of the filled table) + photos of the meter on M1, M5
  03_logs/          L1_ESP1_serial.txt  L2_ESP2_serial.txt  L3_ESP1_offline_test.txt
  04_videos/        D1_home.mp4 … D9_smart.mp4  O_offline.mp4 (optional)
  EVIDENCE_SUMMARY.txt   (the table below, filled in)
```

Before sending, open each `.txt` log and check that it contains no password. The legacy
software is not expected to print one, but check anyway. Share the folder privately with Devesh
only.

**EVIDENCE_SUMMARY (copy and fill in):**

| Item | Answer |
| --- | --- |
| Date, start and end time | |
| Your name | |
| ESP1 shield text (exact, from P03) | |
| ESP2 shield text (exact, from P06) | |
| Dust sensor label: PMS5003 / PMS7003 / other | |
| PMS TX wire lands on ESP1 header label … | |
| MQ135 AO lands on ESP1 header label … ; divider fitted? | |
| SCD40 powered from 3V3 or VIN? | |
| M1 (ESP1 3V3) / M5 (AO at ESP1) / M6 (AO at module) volts | |
| Fan / mist / pump power: mains or low-voltage? | |
| ESP1 banner Firmware/Device lines | |
| Exact PMS warm-up line | |
| SCD40 initialized or FAILED | |
| Mode test results (ECO / POWER / SMART) | |
| Offline: sensors continued? screen continued? relays steady? reconnect seconds | |
| Any abort condition or surprise | |

---

## 11. Developer-side parallel check (Devesh)

While the friend runs sections 4 and 7, Devesh watches the cloud database **read-only**:

1. Open the Firebase console → Realtime Database → `devices/TEST-001`. **Look only.** Do not
   edit, add, delete, import or export. **Never touch `devices/TEST-001/controls/mode`**: changing
   it is expected to switch the real fan/mist relays [Expected from source, not verified].
2. Record a few rows every minute into a table: your clock time,
   `sensors/pm1, pm25, pm10, co2, temperature, humidity, mq135_raw, counter, timestamp`,
   `state/mode, fan, mist`, `status/online, lastSeen, firmware, device_type`.
3. **Ownership check:** the legacy `timestamp`, `lastSeen` and `last_updated` fields are the
   board's **uptime in milliseconds**, not clock time, and `counter` counts uploads since boot.
   When the friend opens ESP1's Serial Monitor (which restarts ESP1), these should **drop back to
   small values** within about 5–10 s, and `counter` should restart from 1. Note the exact
   time. If they do not reset, the board on the bench is not the one writing `TEST-001`.
4. **Value check:** compare one `sensors/pm25` and `co2` value with the friend's log line of the
   same minute. They should match exactly or very closely.
5. **Version check:** `status/firmware` should read `2.0.0` [Expected from source, not
   verified]. **Both known software versions report `2.0.0`, so this field cannot tell them
   apart.** The friend's warm-up log line (L1c) can. A `state/mode` of `IDEAL` points to the
   older 4 Aug 2026 version, which had an IDEAL mode.
6. During the offline test, note when updates stop and when they resume.

| Clock time | Event (ESP1 restart / router off / on) | counter | timestamp (ms) | pm25 | co2 | mode | fan | mist | firmware |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| | | | | | | | | | |
| | | | | | | | | | |
| | | | | | | | | | |

This is the developer's only cloud action during the session. No rules, data or settings are
changed.
