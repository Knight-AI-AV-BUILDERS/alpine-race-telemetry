"""Organizer GPS files (about 10 Hz, UTC on the same clock as the clips' LTC)."""
from __future__ import annotations

import csv
from dataclasses import dataclass

import numpy as np


@dataclass
class GpsRun:
    athlete: str
    utc: np.ndarray        # seconds of day
    elapsed: np.ndarray    # run-elapsed_time[s]
    distance: np.ndarray   # m down the course
    speed_kmh: np.ndarray
    elevation: np.ndarray

    @property
    def start_utc(self) -> float:
        return float(self.utc[0] - self.elapsed[0])

    def at_utc(self, t: np.ndarray | float, field: str) -> np.ndarray:
        """Linear interpolation of a field at UTC seconds of day (NaN outside the run)."""
        v = getattr(self, field)
        return np.interp(t, self.utc, v, left=np.nan, right=np.nan)


def _sod(stamp: str) -> float:
    # 20251203T182321950 -> 18:23:21.950
    hms = stamp.split("T")[1]
    return int(hms[0:2]) * 3600 + int(hms[2:4]) * 60 + int(hms[4:6]) + int(hms[6:9]) / 1000


def load(path: str) -> GpsRun:
    with open(path, encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    rows = [r for r in rows if r["time[ISO-UTC]"] and r["distance[m]"] and r["speed[km/h]"]]
    col = lambda k: np.array([float(r[k]) for r in rows])  # noqa: E731
    return GpsRun(
        athlete=rows[0]["athlete"],
        utc=np.array([_sod(r["time[ISO-UTC]"]) for r in rows]),
        elapsed=col("run-elapsed_time[s]"),
        distance=col("distance[m]"),
        speed_kmh=col("speed[km/h]"),
        elevation=col("elevation[m]"),
    )
