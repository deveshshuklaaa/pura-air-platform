"""Bridge to the real hardware (firmware 2.0.0) through Firebase Realtime Database. FIREBASE mode only.

Device writes (every 5 s)  devices/{id}/sensors {co2,temperature,humidity,pm1,pm25,pm10,mq135_raw,counter,timestamp}
                           devices/{id}/state {fan, mist, ...} (the relays as the device runs them)
Mode (both ways)           devices/{id}/state/mode (ECO|POWER|SMART). The device polls it every 3 s and switches;
                           a change on the device's own screen is written there too. It is the one shared mode.
Device reads in SMART      devices/{id}/forecast {fan, mist} (polled every 5 s)

Safety, because the firmware has no staleness check and keeps the last forecast it read:
- mist stays off in SMART and MANUAL unless ALLOW_MIST=true, and is then limited to MIST_MAX_ON at a time;
- forecast has one writer at a time. If another program (backend/prediction-service.js) is refreshing the node,
  this bridge leaves it alone until that program has been silent for OTHER_WRITER_S.

Rules: `timestamp` is millis() since boot, so readings get server time. A change of `counter` (any change,
including a reset after reboot) is the proof of life. The first observation after a server start is only a
baseline. status.online is never trusted.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
from datetime import datetime, timedelta
from typing import Any, Protocol

from pydantic import ValidationError

from pura_server.models import ReadingIn
from pura_server.services.container import KeyedLocks, Services
from pura_server.services.ingest import IngestService
from pura_server.timeutil import iso, to_ms

log = logging.getLogger("pura.bridge")
_UNSET = object()
_DEVICE_MODES = ("ECO", "POWER", "SMART")
WRITER = "pura-air-v2"  # forecast/writer: marks the node as ours
OTHER_WRITER_S = 90  # prediction-service.js refreshes the node at least every 25 s
MIST_MAX_ON = timedelta(minutes=3)
MIST_REST = timedelta(minutes=3)  # the PM sensor needs about 2 min to settle after mist
_FIELD_MAP = {
    "pm25": "pm25",
    "pm10": "pm10",
    "pm1": "pm1",
    "temperature": "temperature",
    "humidity": "humidity",
    "co2": "co2",
    "mq135_raw": "mq135_raw",
}


def _mode_out(mode: str) -> str:
    """The device mode for a server mode. MANUAL = SMART with the user's own fan/mist in the forecast node."""
    return "SMART" if mode in ("SMART", "MANUAL") else mode


class RtdbClient(Protocol):
    def get(self, path: str) -> Any: ...

    def update(self, path: str, values: dict[str, Any]) -> None: ...


class FirebaseRtdb:
    """Thin wrapper over firebase_admin.db (needs FIREBASE_DATABASE_URL at app init)."""

    def get(self, path: str) -> Any:
        from firebase_admin import db

        return db.reference(path).get()

    def update(self, path: str, values: dict[str, Any]) -> None:
        from firebase_admin import db

        db.reference(path).update(values)


def reading_from_sensors(sensors: dict[str, Any]) -> ReadingIn | None:
    """Map a sensors node to a reading. Invalid optional fields are dropped; invalid PM rejects the sample."""
    raw: dict[str, Any] = {dst: sensors[src] for src, dst in _FIELD_MAP.items() if sensors.get(src) is not None}
    counter = sensors.get("counter")
    if isinstance(counter, int) and not isinstance(counter, bool) and counter >= 0:
        raw["sequence"] = counter
    for _ in range(2):
        try:
            return ReadingIn.model_validate(raw)
        except ValidationError as exc:
            bad = {str(e["loc"][0]) for e in exc.errors() if e["loc"]}
            if bad & {"pm25", "pm10"}:
                return None
            for k in bad:
                raw.pop(k, None)
    return None


class RtdbBridge:
    def __init__(self, svc: Services, ingest: IngestService, rtdb: RtdbClient) -> None:
        self.svc = svc
        self.ingest = ingest
        self.rtdb = rtdb
        self._counter: dict[str, Any] = {}
        self._mode_written: dict[str, str] = {}  # last state/mode we wrote or adopted, per device
        self._mode_gen: dict[str, int] = {}  # bumped around each of our mode writes (poll race guard)
        self._forecast_written: set[str] = set()
        self._locks = KeyedLocks()  # one write sequence per device at a time, so an old value never lands last
        self._inflight: set[asyncio.Task[Any]] = set()
        self._mist_since: dict[str, datetime] = {}
        self._mist_rest_until: dict[str, datetime] = {}
        self._reported: dict[str, dict[str, Any]] = {}

    @property
    def mist_allowed(self) -> bool:
        return self.svc.settings.allow_mist

    def reported(self, device_id: str) -> dict[str, Any] | None:
        return self._reported.get(device_id)

    def _note_state(self, device_id: str, state: Any) -> None:
        """Remember the relays the device itself reports (devices/{id}/state). Only trusted while the device
        is alive (its counter moved), so this is never fresher than the latest reading."""
        if not isinstance(state, dict):
            return
        fan, mist = state.get("fan"), state.get("mist")
        if not isinstance(fan, bool) or not isinstance(mist, bool):
            return
        mode = state.get("mode")
        self._reported[device_id] = {
            "fan": fan,
            "mist": mist,
            "mode": mode if mode in _DEVICE_MODES else None,
            "at": iso(self.svc.clock()),
        }

    async def _rtdb(self, fn: Any, *args: Any) -> Any:
        # Cancelling the caller does not stop the thread, so close() waits for the calls still in _inflight.
        call = asyncio.create_task(asyncio.to_thread(fn, *args))
        self._inflight.add(call)
        call.add_done_callback(self._inflight.discard)
        return await asyncio.shield(call)

    # ------------------------------------------------------------ device -> server
    async def poll_once(self) -> int:
        ids = await self.svc.io(self.svc.store.list_device_ids, "device")
        n = 0
        for device_id in ids:
            try:
                if self._mist_overdue(device_id):
                    await self.push(device_id)  # also when no readings arrive, and again if a write failed
                n += await self._poll_device(device_id)
            except Exception as exc:
                log.warning("bridge poll failed", extra={"device_id": device_id, "error": type(exc).__name__})
        return n

    async def _poll_device(self, device_id: str) -> int:
        gen = self._mode_gen.get(device_id, 0)
        node = await self._rtdb(self.rtdb.get, f"devices/{device_id}")
        if not isinstance(node, dict):
            return 0
        sent = node.get("forecast") if device_id not in self._forecast_written else None
        if isinstance(sent, dict) and sent.get("writer") == WRITER and sent.get("mist") is True:
            # Left on by an earlier run that crashed: limit it, and switch it off on close().
            self._mist_since.setdefault(device_id, self.svc.clock())
            self._forecast_written.add(device_id)
        state = node.get("state")
        mode = state.get("mode") if isinstance(state, dict) else None
        if (
            mode in _DEVICE_MODES
            and self._mode_gen.get(device_id, 0) == gen  # no write of ours overlapped this read
            and mode != self._mode_written.get(device_id)
        ):
            # Changed on the device's screen or by another app: follow it, never fight it.
            self._mode_written[device_id] = mode
            rec = await self.svc.io(self.svc.store.get_device, device_id)
            if rec is not None and _mode_out(rec.controls["mode"]) != mode:
                await self.ingest.apply_device_mode(device_id, mode)
        sensors = node.get("sensors")
        if not isinstance(sensors, dict) or sensors.get("counter") is None:
            return 0
        counter = sensors["counter"]
        prev = self._counter.get(device_id, _UNSET)
        self._counter[device_id] = counter
        if prev is _UNSET or prev == counter:
            return 0  # baseline, or the device has not written since the last poll
        self._note_state(device_id, node.get("state"))
        body = reading_from_sensors(sensors)
        if body is None:
            log.warning("bridge sample rejected", extra={"device_id": device_id})
            return 0
        result = await self.ingest.process(device_id, body)
        return 0 if result.get("duplicate") else 1

    # ------------------------------------------------------------ server -> device
    async def push(self, device_id: str) -> None:
        try:
            async with self._locks.hold(device_id):
                await self._push(device_id)
        except Exception as exc:
            log.warning("bridge push failed", extra={"device_id": device_id, "error": type(exc).__name__})

    async def _push(self, device_id: str) -> None:
        rec = await self.svc.io(self.svc.store.get_device, device_id)
        if rec is None or rec.source != "device":
            return
        c = rec.controls
        mode_out = _mode_out(c["mode"])
        # In SMART the firmware drives the relays from forecast/fan and forecast/mist (polled every 5 s), so write
        # those first: the moment the device enters SMART it already finds the right values.
        # Leaving SMART with mist on also writes, so no old "mist on" waits there for the next SMART.
        if mode_out == "SMART" or device_id in self._mist_since:
            if await self._other_writer(device_id):
                self._forecast_written.discard(device_id)
                self._mist_since.pop(device_id, None)
                log.warning(
                    "another program is writing this forecast: fan and mist not sent", extra={"device_id": device_id}
                )
            else:
                live = await self.svc.io(self.svc.store.get_live, device_id) or {}
                node = self._forecast_node(c, live)
                node["mist"] = mode_out == "SMART" and node["mist"] and self._may_mist(device_id)
                self._forecast_written.add(device_id)  # before the write: close() must cover one cut short
                await self._rtdb(self.rtdb.update, f"devices/{device_id}/forecast", node)
                if not node["mist"] and device_id in self._mist_since:
                    del self._mist_since[device_id]
                    self._mist_rest_until[device_id] = self.svc.clock() + MIST_REST
        if self._mode_written.get(device_id) != mode_out:
            # The firmware polls state/mode every 3 s and switches to it (ESP1 "sync mode with app via state/mode").
            self._bump(device_id)
            try:
                await self._rtdb(self.rtdb.update, f"devices/{device_id}/state", {"mode": mode_out})
                self._mode_written[device_id] = mode_out
            finally:
                self._bump(device_id)

    async def _other_writer(self, device_id: str) -> bool:
        """True while a program other than this server keeps the forecast node fresh."""
        node = await self._rtdb(self.rtdb.get, f"devices/{device_id}/forecast")
        if not isinstance(node, dict) or node.get("writer") == WRITER:
            return False
        at = node.get("calculated_at")
        return isinstance(at, (int, float)) and abs(to_ms(self.svc.clock()) - at) < OTHER_WRITER_S * 1000

    def _may_mist(self, device_id: str) -> bool:
        """Last gate before the hardware: allowed at all, not resting, and not on for longer than MIST_MAX_ON."""
        now = self.svc.clock()
        if not self.mist_allowed or now < self._mist_rest_until.get(device_id, now):
            return False
        self._mist_since.setdefault(device_id, now)
        return not self._mist_overdue(device_id)

    def _mist_overdue(self, device_id: str) -> bool:
        since = self._mist_since.get(device_id)
        return since is not None and (not self.mist_allowed or self.svc.clock() - since >= MIST_MAX_ON)

    def _bump(self, device_id: str) -> None:
        self._mode_gen[device_id] = self._mode_gen.get(device_id, 0) + 1

    def _forecast_node(self, c: dict[str, Any], live: dict[str, Any]) -> dict[str, Any]:
        """forecast payload: fan/mist for the device, the rest for apps (format v "p3a-1", see the RTDB contract)."""
        node: dict[str, Any] = {
            "fan": bool(c["fan"]),
            "mist": bool(c["mist"]),
            "calculated_at": to_ms(self.svc.clock()),
            "reason": (c.get("reason") or "")[:120],
            "v": "p3a-1",
            "writer": WRITER,
        }
        fc = live.get("forecast") or {}
        pts = {p["horizon_min"]: p for p in (fc.get("points") or [])}
        current = (live.get("aqi") or {}).get("value")
        for key, h in (("aqi_10min", 10), ("aqi_30min", 30)):
            val = (pts.get(h) or {}).get("aqi", current)
            if val is not None:
                node[key] = int(val)

        def pm(h: int, field: str) -> int | None:
            v = (pts.get(h) or {}).get(field)
            return None if v is None else int(round(v))

        # RTDB drops nulls; readers treat a missing field as null.
        node["fc"] = (
            {
                k: v
                for k, v in {
                    "p10_10": pm(10, "pm25_low"),
                    "p50_10": pm(10, "pm25"),
                    "p50_30": pm(30, "pm25"),
                    "p90_30": pm(30, "pm25_high"),
                    "p50_60": pm(60, "pm25"),
                }.items()
                if v is not None
            }
            if pts
            else None
        )
        cause = live.get("cause") or {}
        named = cause.get("label") if cause and not cause.get("uncertain") and cause.get("label") != "normal" else None
        node["cause"] = named
        return node

    async def close(self) -> None:
        """Fail safe on shutdown (RTDB contract 5): the firmware has no staleness check, so leave fan and mist off
        rather than a stale decision that could keep the mist running."""
        if self._inflight:
            await asyncio.wait(set(self._inflight), timeout=5)  # a late "on" must not land after our "off"
        for device_id in list(self._forecast_written):
            async with self._locks.hold(device_id):
                for _ in range(2):  # one retry: nothing else will switch the relays off
                    try:
                        await self._write_off(device_id)
                        break
                    except Exception as exc:
                        log.warning("bridge close failed", extra={"device_id": device_id, "error": type(exc).__name__})

    async def _write_off(self, device_id: str) -> None:
        other = False
        with contextlib.suppress(Exception):  # cannot tell: switching off is the safe choice
            other = await self._other_writer(device_id)
        if not other:
            await self._rtdb(
                self.rtdb.update,
                f"devices/{device_id}/forecast",
                {"fan": False, "mist": False, "calculated_at": to_ms(self.svc.clock()), "reason": "server stopped"},
            )
