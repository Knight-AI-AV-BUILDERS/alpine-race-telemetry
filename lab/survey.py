"""Per-clip survey: LTC clock and a fast camera-motion series (no skier detection).

Usage: python survey.py <clip filename> ...   (clips read from DATA, results to OUT/<clip>-survey.npz)
"""
import sys

import cv2
import numpy as np

from ltc import clip_clock
from track import camera_motion, frames

DATA = "Z:/alpine-data/organizer-20261201/"
OUT = "Z:/alpine-data/lab-out/"


def survey(name: str, width: int = 480) -> dict:
    k = clip_clock(DATA + name)
    ts, ms, inl = [], [], []
    prev = None
    for t, img in frames(DATA + name, width):
        g = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
        if prev is not None:
            M, n = camera_motion(prev, g, None)
            ms.append(M.ravel() if M is not None else np.full(6, np.nan))
            inl.append(n)
            ts.append(t)
        prev = g
    res = dict(t=np.array(ts), m=np.array(ms), inliers=np.array(inl), width=width,
               slope=k.slope, intercept=k.intercept, words=k.words, first=k.first, last=k.last)
    np.savez(OUT + name.rsplit(".", 1)[0] + "-survey.npz", **res)
    return res


if __name__ == "__main__":
    for n in sys.argv[1:]:
        r = survey(n)
        print(n, len(r["t"]), r["first"], r["last"], r["words"], flush=True)
