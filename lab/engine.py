"""Landmark-timing engine: shared course points -> per-athlete distance and speed curves.

Inputs per athlete i: UTC passage times t[i, k] at K shared course points (start = point 0,
finish = point K-1, NaN where a clip does not cover it) and a rough speed v[i, k] at each
passage from vision (NaN where unknown). Course length L is given.

Point distances x[k] are shared by every athlete. For each athlete and each pair of
consecutive covered points, the segment length should equal the mean of the two speeds
times the time between them, times one global scale s (vision speeds carry an unknown
scale; the course length fixes it). With x[0] = 0 and x[K-1] = L this is linear least
squares in (x[1..K-2], s). A small smoothness term on segment speeds handles points
without a speed reading.
"""
from __future__ import annotations

import numpy as np
from scipy.interpolate import PchipInterpolator


def place_points(t: np.ndarray, v: np.ndarray, L: float, smooth: float = 0.05) -> tuple[np.ndarray, float]:
    n_ath, K = t.shape
    unk = K - 2                      # x[1..K-2]
    rows, rhs, w = [], [], []

    def xcoef(k: int) -> tuple[np.ndarray, float]:
        """Row coefficients for x[k] over the unknowns, plus its constant part."""
        c = np.zeros(unk + 1)
        if k == 0:
            return c, 0.0
        if k == K - 1:
            return c, L
        c[k - 1] = 1.0
        return c, 0.0

    for i in range(n_ath):
        ks = [k for k in range(K) if np.isfinite(t[i, k])]
        for a, b in zip(ks, ks[1:]):
            dt = t[i, b] - t[i, a]
            if dt <= 0:
                continue
            sp = np.nanmean([v[i, a], v[i, b]]) if np.isfinite(v[i, [a, b]]).any() else np.nan
            if not np.isfinite(sp):
                continue
            ca, ka = xcoef(a)
            cb, kb = xcoef(b)
            row = cb - ca
            row[-1] = -dt * sp          # minus s * dt * speed
            rows.append(row)
            rhs.append(ka - kb)
            w.append(1.0 / max(dt, 0.5))  # equalise segments of different length
        # smoothness: consecutive segment average speeds of this athlete should be similar
        for a, b, c in zip(ks, ks[1:], ks[2:]):
            d1, d2 = t[i, b] - t[i, a], t[i, c] - t[i, b]
            if d1 <= 0 or d2 <= 0:
                continue
            ca, ka = xcoef(a)
            cb, kb = xcoef(b)
            cc, kc = xcoef(c)
            row = (cc - cb) / d2 - (cb - ca) / d1
            rows.append(row * smooth * 10)
            rhs.append(-((kc - kb) / d2 - (kb - ka) / d1) * smooth * 10)
            w.append(1.0)
    A = np.array(rows) * np.array(w)[:, None]
    y = np.array(rhs) * np.array(w)
    sol, *_ = np.linalg.lstsq(A, y, rcond=None)
    x = np.r_[0.0, sol[:-1], L]
    return np.maximum.accumulate(np.clip(x, 0, L)), float(sol[-1])


def athlete_curve(t_pass: np.ndarray, x: np.ndarray):
    """Monotone distance(t) through the athlete's covered points; returns (d(t), v(t)) callables."""
    ok = np.isfinite(t_pass)
    tt, xx = t_pass[ok], x[ok]
    order = np.argsort(tt)
    f = PchipInterpolator(tt[order], xx[order], extrapolate=False)
    return f, f.derivative()
