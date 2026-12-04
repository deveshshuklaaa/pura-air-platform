"""PURA AIR AI sidecar: a long-running JSON-lines process (stdin -> stdout).

It wraps the vendored forecast and cause models (pura_ai/, models/; see PROVENANCE.md) without editing
them. The Engine is loaded once at start-up. backend/ai-client.js starts this process and talks to it.

Protocol (one JSON object per line, UTF-8):
  start-up   -> {"ok": true, "ready": true, "model_versions": {...}}   or {"ok": false, "error": "..."} and exit 1
  request    <- {"id": any, "history": [{"ts_ms", "pm25", "pm10", "pm1", "co2", "temperature", "humidity"}],
                 "now_ms": int, "alert_aqi": int}
  response   -> {"ok": true, "id": ..., "forecast": {...} | null, "cause": {...} | null, "model_versions": {...}}
                 or {"ok": false, "id": ..., "error": "..."}
  forecast   = {"h10": {"p10", "p50", "p90"}, "h30": {...}, "h60": {...}, "minutes_to_alert": int | null,
                "trend": "rising" | "steady" | "falling"}   (PM2.5 in ug/m3, one decimal)
  cause      = {"label": "normal" | "cooking" | "smoke" | "dust", "uncertain": bool}

history holds the backend's CLEANED samples on the receipt clock (ingest-clean.js): values the cleaner
rejected (reboot warm-up zeros, mist-contaminated PM, out of range) arrive as null. The Engine does its own
1-minute gridding. "forecast": null means the Engine had too little recent data to predict.

Only protocol lines go to stdout. Anything a library prints (including from native code) is sent to stderr.
"""
from __future__ import annotations

import json
import math
import os
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

# Keep the protocol channel clean: duplicate the real stdout for our own lines, then point fd 1 (and
# sys.stdout) at stderr so stray prints from Python or native libraries cannot corrupt the protocol.
_proto = os.fdopen(os.dup(sys.stdout.fileno()), "w", encoding="utf-8", newline="\n", buffering=1)
os.dup2(sys.stderr.fileno(), sys.stdout.fileno())
sys.stdout = sys.stderr

FIELDS = {  # request field -> Engine channel
    "pm1": "pm1",
    "pm25": "pm25",
    "pm10": "pm10",
    "temperature": "temperature_c",
    "humidity": "humidity_pct",
    "co2": "co2_ppm",
}
MAX_HISTORY_ROWS = 20000  # 180 min of 1 s data with margin; the service sends 5 s samples
DEFAULT_ALERT_AQI = 100   # CPCB AQI 100 = PM2.5 60 ug/m3, the service's pm25 action level


def send(obj: dict[str, Any]) -> None:
    _proto.write(json.dumps(obj, separators=(",", ":"), allow_nan=False) + "\n")
    _proto.flush()


def _num(v: Any) -> float | None:
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    f = float(v)
    return f if math.isfinite(f) else None


def _round(v: Any) -> float | None:
    f = _num(v)
    return None if f is None else round(f, 1)


def to_history(raw: Any) -> list[dict[str, Any]]:
    if not isinstance(raw, list):
        raise ValueError("history must be a list")
    if len(raw) > MAX_HISTORY_ROWS:
        raise ValueError("history too long")
    rows = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        ts = _num(item.get("ts_ms"))
        if ts is None:
            continue
        row: dict[str, Any] = {"ts": datetime.fromtimestamp(ts / 1000.0, tz=timezone.utc)}
        for src, dst in FIELDS.items():
            row[dst] = _num(item.get(src))
        rows.append(row)
    return rows


def shape(result: dict[str, Any]) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
    fc = result.get("forecast")
    forecast = None
    if fc:
        by_h = {p["horizon_min"]: p for p in fc.get("points", [])}
        forecast = {
            f"h{h}": ({"p10": _round(by_h[h]["pm25_low"]), "p50": _round(by_h[h]["pm25"]), "p90": _round(by_h[h]["pm25_high"])}
                      if h in by_h else None)
            for h in (10, 30, 60)
        }
        eta = (fc.get("threshold") or {}).get("eta_min")
        forecast["minutes_to_alert"] = int(eta) if _num(eta) is not None else None
        forecast["trend"] = fc.get("trend")
    cz = result.get("cause")
    cause = {"label": cz.get("label"), "uncertain": bool(cz.get("uncertain"))} if cz else None
    return forecast, cause


def handle(engine: Any, line: str) -> dict[str, Any]:
    req_id = None
    try:
        req = json.loads(line)
        if not isinstance(req, dict):
            raise ValueError("request must be an object")
        req_id = req.get("id")
        now_ms = _num(req.get("now_ms"))
        if now_ms is None:
            raise ValueError("now_ms is required")
        alert = req.get("alert_aqi", DEFAULT_ALERT_AQI)
        alert = int(alert) if _num(alert) is not None else DEFAULT_ALERT_AQI
        history = to_history(req.get("history"))
        if not history:
            return {"ok": True, "id": req_id, "forecast": None, "cause": None, "model_versions": engine.version}
        now = datetime.fromtimestamp(now_ms / 1000.0, tz=timezone.utc)
        forecast, cause = shape(engine.infer(history, now, alert_aqi=alert))
        return {"ok": True, "id": req_id, "forecast": forecast, "cause": cause, "model_versions": engine.version}
    except Exception as e:  # one bad request must never stop the process
        return {"ok": False, "id": req_id, "error": f"{type(e).__name__}: {str(e)[:200]}"}


def main() -> int:
    t0 = time.monotonic()
    try:
        from pura_ai.runtime import Engine
        engine = Engine.load(HERE / "models")
    except Exception as e:
        send({"ok": False, "error": f"model load failed: {type(e).__name__}: {str(e)[:200]}"})
        return 1
    print(f"sidecar ready in {time.monotonic() - t0:.1f} s", file=sys.stderr, flush=True)
    send({"ok": True, "ready": True, "model_versions": engine.version})
    sys.stdin.reconfigure(encoding="utf-8")
    for line in sys.stdin:
        if not line.strip():
            continue
        send(handle(engine, line))
    return 0


if __name__ == "__main__":
    sys.exit(main())
