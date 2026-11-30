"""End-to-end v0: clips -> passages -> shared points -> per-athlete curves -> results CSVs.

Uses only video-derived inputs (timecode, passages, clip extents) plus course length.
Calibration constants (clock offset, start/finish lags, body height) come from the
training athletes and are listed in CAL.
"""
from __future__ import annotations

import json
import glob

import numpy as np

from engine import athlete_curve, place_points
from results import write_csv

CAL = dict(
    clock_offset_s=37.0,      # LTC minus GPS clock (TAI-UTC); see CL-ALPINE-20261130-CLOCK-OFFSET
    finish_after_pos8_end=-0.55,  # finish = last POS8 frame + this
    start_before_pos1_pass=2.8,   # run start = POS1 passage - this
    tau_tolerance=0.04,       # passage rejected if its run fraction is this far from the camera median
)


def load_passages(out_dir: str) -> dict:
    rows = [json.loads(l) for f in glob.glob(out_dir + "passage-*.jsonl") for l in open(f)]
    P = {}
    for r in rows:
        a = r["clip"][:6]
        pos = int(r["clip"].split("_POS")[1][0])
        P[(a, pos)] = r["passage"]
    return P


def load_windows(out_dir: str) -> dict:
    W = {}
    for f in glob.glob(out_dir + "*-survey.npz"):
        s = dict(np.load(f))
        name = f.replace("\\", "/").split("/")[-1]
        a = name[:6]
        pos = int(name.split("_POS")[1][0])
        u = s["intercept"] + s["slope"] * s["t"]
        W[(a, pos)] = (float(u[0]), float(u[-1]))
    return W


def run(athletes: list[str], L: float, out_dir: str, csv_dir: str, cal: dict = CAL) -> dict:
    off = cal["clock_offset_s"]
    P, W = load_passages(out_dir), load_windows(out_dir)
    n_pos = 8
    start, finish = {}, {}
    for a in athletes:
        p1 = P.get((a, 1))
        start[a] = (p1["utc_ltc"] - off - cal["start_before_pos1_pass"]) if p1 else np.nan
        finish[a] = W[(a, 8)][1] - off + cal["finish_after_pos8_end"] if (a, 8) in W else np.nan
    # passage times and speeds; K = start + 8 cameras + finish
    t = np.full((len(athletes), n_pos + 2), np.nan)
    v = np.full_like(t, np.nan)
    for i, a in enumerate(athletes):
        t[i, 0], t[i, -1] = start[a], finish[a]
        for pos in range(1, n_pos + 1):
            p = P.get((a, pos))
            if p:
                t[i, pos], v[i, pos] = p["utc_ltc"] - off, p["speed"]
    # reject passages whose run fraction disagrees with the other athletes at that camera
    T = t[:, -1] - t[:, 0]
    tau = (t - t[:, :1]) / T[:, None]
    for k in range(1, n_pos + 1):
        med = np.nanmedian(tau[:, k])
        bad = np.abs(tau[:, k] - med) > cal["tau_tolerance"]
        t[bad, k], v[bad, k] = np.nan, np.nan
    # robust speeds: per camera, median across athletes of speed normalised by athlete mean speed
    mean_speed = L / T
    vn = v / mean_speed[:, None]
    vn_med = np.nanmedian(vn, axis=0)
    v_robust = vn_med[None, :] * mean_speed[:, None]
    # start and finish speeds unknown: leave NaN (smoothness carries them)
    x, s = place_points(t, v_robust, L)
    report = dict(points=x.tolist(), scale=s, start=start, finish=finish)
    for i, a in enumerate(athletes):
        d, sp = athlete_curve(t[i], x)
        spans = []
        for pos in range(1, n_pos + 1):
            if (a, pos) in W:
                u0, u1 = W[(a, pos)]
                spans.append((max(u0 - off, start[a]), min(u1 - off, finish[a])))
        spans = [(p, q) for p, q in spans if q > p]
        merged = []
        for p, q in sorted(spans):
            if merged and p <= merged[-1][1]:
                merged[-1] = (merged[-1][0], max(q, merged[-1][1]))
            else:
                merged.append((p, q))
        n = write_csv(f"{csv_dir}/{a}.csv", a, start[a], merged, d, sp)
        report[a] = dict(rows=n, spans=merged)
    return report
