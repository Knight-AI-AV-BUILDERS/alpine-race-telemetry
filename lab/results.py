"""Results CSV in the organizers' format, and a scorer against GPS (what the judges will do).

Required columns: athlete, time_utc (HH:MM:SS.fff), run_elapsed_s, distance_m, speed_kmh.
We add confidence (0-1) and source (measured / estimated / interpolated). One row per
0.1 s, only for spans the clips cover.
"""
from __future__ import annotations

import csv

import numpy as np

from gps import GpsRun
from ltc import fmt_utc

COLUMNS = ["athlete", "time_utc", "run_elapsed_s", "distance_m", "speed_kmh", "confidence", "source"]


def write_csv(path: str, athlete: str, start_utc: float, spans: list[tuple[float, float]],
              distance, speed_ms, confidence=None, source=None, step: float = 0.1) -> int:
    """distance/speed_ms/confidence/source are callables of UTC seconds of day."""
    rows = 0
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(COLUMNS)
        for a, b in sorted(spans):
            for t in np.arange(np.ceil(a / step) * step, b + 1e-9, step):
                d, v = float(distance(t)), float(speed_ms(t))
                if not (np.isfinite(d) and np.isfinite(v)):
                    continue
                w.writerow([athlete, fmt_utc(t), f"{t - start_utc:.2f}", f"{d:.1f}", f"{v * 3.6:.1f}",
                            f"{confidence(t) if confidence else 0.5:.2f}", source(t) if source else "estimated"])
                rows += 1
    return rows


def _parse_utc(s: str) -> float:
    h, m, sec = s.split(":")
    return int(h) * 3600 + int(m) * 60 + float(sec)


def score(path: str, gps: GpsRun) -> dict:
    with open(path, encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    t = np.array([_parse_utc(r["time_utc"]) for r in rows])
    d = np.array([float(r["distance_m"]) for r in rows])
    v = np.array([float(r["speed_kmh"]) for r in rows])
    e = np.array([float(r["run_elapsed_s"]) for r in rows])
    gd, gv = gps.at_utc(t, "distance"), gps.at_utc(t, "speed_kmh")
    ge = t - gps.start_utc
    ok = np.isfinite(gd) & np.isfinite(gv)
    # time error at matched distance: when GPS reached our estimated distance vs our time
    t_at_d = np.interp(d[ok], gps.distance, gps.utc)
    return {
        "rows": int(len(rows)),
        "coverage_s": float(ok.sum() * 0.1),
        "speed_mae_kmh": float(np.mean(np.abs(v[ok] - gv[ok]))),
        "speed_bias_kmh": float(np.mean(v[ok] - gv[ok])),
        "distance_mae_m": float(np.mean(np.abs(d[ok] - gd[ok]))),
        "elapsed_mae_s": float(np.mean(np.abs(e[ok] - ge[ok]))),
        "time_at_distance_mae_s": float(np.mean(np.abs(t[ok] - t_at_d))),
    }
