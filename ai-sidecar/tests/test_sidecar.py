"""Sidecar protocol: start-up line, request/response shape, error handling, clean stdout.

Runs the real sidecar.py as a subprocess with the vendored models (load takes ~10-15 s, once per module).
"""
import json
import math
import subprocess
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parents[1]
NOW_MS = 1796385600000  # 2026-12-04 10:00:00 UTC


def history(minutes=120, every_s=5, rise_from_min=None, base=12.0, slope_per_min=4.0, **override):
    """Cleaned samples as the backend sends them (receipt time, null = rejected by the cleaner)."""
    rows = []
    n = minutes * 60 // every_s
    for i in range(n):
        ts = NOW_MS - (n - 1 - i) * every_s * 1000
        m = (ts - NOW_MS) / 60000 + minutes  # minutes since the start
        pm = base + (max(0.0, m - rise_from_min) * slope_per_min if rise_from_min is not None else 0.0)
        row = {"ts_ms": ts, "pm25": round(pm), "pm10": round(pm * 1.4), "pm1": round(pm * 0.7),
               "co2": 600.0, "temperature": 27.0, "humidity": 55.0}
        row.update(override)
        rows.append(row)
    return rows


@pytest.fixture(scope="module")
def sidecar():
    p = subprocess.Popen([sys.executable, str(HERE / "sidecar.py")], cwd=str(HERE), stdin=subprocess.PIPE,
                         stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, encoding="utf-8", bufsize=1)
    ready = json.loads(p.stdout.readline())

    def ask(obj):
        p.stdin.write((obj if isinstance(obj, str) else json.dumps(obj)) + "\n")
        p.stdin.flush()
        line = p.stdout.readline()
        return json.loads(line)  # every stdout line must be one JSON object

    yield ready, ask
    p.stdin.close()
    p.wait(timeout=10)
    assert p.returncode == 0


def test_ready_line(sidecar):
    ready, _ = sidecar
    assert ready == {"ok": True, "ready": True, "model_versions": {"forecast": "fc-1.0.0", "cause": "cz-1.0.0"}}


def test_forecast_shape_and_order(sidecar):
    _, ask = sidecar
    r = ask({"id": "a1", "history": history(), "now_ms": NOW_MS, "alert_aqi": 100})
    assert r["ok"] is True and r["id"] == "a1"
    f = r["forecast"]
    assert set(f) == {"h10", "h30", "h60", "minutes_to_alert", "trend"}
    for h in ("h10", "h30", "h60"):
        q = f[h]
        assert set(q) == {"p10", "p50", "p90"}
        assert all(isinstance(v, float) and math.isfinite(v) and 0 <= v <= 999 for v in q.values())
        assert q["p10"] <= q["p50"] <= q["p90"]
    assert f["trend"] in ("rising", "steady", "falling")
    # Steady clean air (PM2.5 12): no alert within the hour, a calm forecast, no cause.
    assert f["minutes_to_alert"] is None
    assert f["h30"]["p50"] < 30
    assert r["cause"] == {"label": "normal", "uncertain": False}


def test_rising_air_reaches_the_alert(sidecar):
    _, ask = sidecar
    r = ask({"id": 2, "history": history(rise_from_min=100), "now_ms": NOW_MS, "alert_aqi": 100})
    assert r["ok"] is True
    # PM2.5 rose from 12 to ~92 over the last 20 min: already above AQI 100.
    assert r["forecast"]["minutes_to_alert"] == 0
    assert r["cause"]["label"] in ("normal", "cooking", "smoke", "dust")


def test_too_little_history_gives_no_forecast(sidecar):
    _, ask = sidecar
    r = ask({"id": 3, "history": history(minutes=5), "now_ms": NOW_MS})
    assert r == {"ok": True, "id": 3, "forecast": None, "cause": None,
                 "model_versions": {"forecast": "fc-1.0.0", "cause": "cz-1.0.0"}}
    assert ask({"id": 4, "history": [], "now_ms": NOW_MS})["forecast"] is None


def test_null_pm_from_the_cleaner_is_missing_not_clean(sidecar):
    _, ask = sidecar
    rows = history()
    for row in rows[-12:]:  # the last minute flagged by the cleaner (mist / warm-up)
        row.update(pm25=None, pm10=None, pm1=None)
    r = ask({"id": 5, "history": rows, "now_ms": NOW_MS})
    assert r["ok"] is True and r["forecast"] is None  # no current PM: nothing is predicted


def test_stale_history_gives_no_forecast(sidecar):
    _, ask = sidecar
    r = ask({"id": 6, "history": history(), "now_ms": NOW_MS + 30 * 60000})
    assert r["ok"] is True and r["forecast"] is None


def test_bad_requests_are_answered_not_fatal(sidecar):
    _, ask = sidecar
    assert ask("{not json")["ok"] is False
    assert ask("[1, 2]")["ok"] is False
    r = ask({"id": 7, "history": "nope", "now_ms": NOW_MS})
    assert r["ok"] is False and r["id"] == 7 and "history" in r["error"]
    assert ask({"id": 8, "history": []})["ok"] is False  # now_ms required
    # Still serving after the errors.
    assert ask({"id": 9, "history": history(), "now_ms": NOW_MS})["ok"] is True
