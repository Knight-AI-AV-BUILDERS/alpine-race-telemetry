"""Engine check on the organizer GPS (needs the private data on Z:)."""
import numpy as np

from engine import athlete_curve, place_points
from gps import load

D = "Z:/alpine-data/organizer-20261201/"
FILES = ["AdrianSmiseth Sejersted-Beaver Creek_251203_DH-Tr.2-2025-12-03-Runs.csv",
         "ErikArvidsson-Beaver Creek_251203_DH-Tr.2-2025-12-03-Runs.csv",
         "Ryan Cochran-Siegle-Beaver Creek_251203_DH-Tr.2-2025-12-03-Runs.csv"]


def simulate(n_points=10, noise=0.10, scale_bias=1.3, seed=0):
    rng = np.random.default_rng(seed)
    runs = [load(D + f) for f in FILES]
    L = float(np.mean([g.distance[-1] for g in runs]))
    x_true = np.linspace(0, L, n_points)
    t = np.array([np.interp(x_true, g.distance, g.elapsed) for g in runs])
    v = np.array([np.interp(x_true, g.distance, g.speed_kmh) / 3.6 for g in runs])
    v = v * scale_bias * (1 + rng.normal(0, noise, v.shape))
    return runs, L, x_true, t, v


def test_points_recovered_and_scale_cancels():
    runs, L, x_true, t, v = simulate()
    x, s = place_points(t, v, L)
    assert abs(s * 1.3 - 1) < 0.1                       # the scale bias is absorbed
    assert np.mean(np.abs(x - x_true)) < 25             # metres


def test_speed_error_reasonable():
    runs, L, x_true, t, v = simulate()
    x, _ = place_points(t, v, L)
    errs = []
    for i, g in enumerate(runs):
        d, sp = athlete_curve(t[i], x)
        est = sp(g.elapsed) * 3.6
        ok = np.isfinite(est)
        errs.append(np.mean(np.abs(est[ok] - g.speed_kmh[ok])))
    assert np.mean(errs) < 9                            # km/h, 10 points, 10% vision noise


if __name__ == "__main__":
    runs, L, x_true, t, v = simulate()
    for n in (10, 20):
        for noise in (0.05, 0.10, 0.20):
            r = []
            for seed in range(20):
                runs, L, x_true, t, v = simulate(n, noise, 1.3, seed)
                x, s = place_points(t, v, L)
                se = []
                for i, g in enumerate(runs):
                    d, sp = athlete_curve(t[i], x)
                    est = sp(g.elapsed) * 3.6
                    ok = np.isfinite(est)
                    se.append(np.mean(np.abs(est[ok] - g.speed_kmh[ok])))
                r.append((np.mean(np.abs(x - x_true)), np.mean(se)))
            r = np.array(r)
            print(f"{n} points, {int(noise*100)}% noise, x1.3 scale bias: point error {r[:,0].mean():5.1f} m, speed MAE {r[:,1].mean():5.2f} km/h")
