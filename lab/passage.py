"""Camera passage events: when the skier passes closest to a camera, and how fast.

At closest approach the skier moves perpendicular to the line of sight, so the camera's
pan rate in px/s divided by the skier's height in px equals speed / body height,
independent of zoom and range. Candidate moments are the strongest pan-rate peaks; the
chosen one has the skier large and near the frame centre (operators keep the skier
centred while following; whip-pans to find the skier have no centred skier).
"""
from __future__ import annotations

import av
import cv2
import numpy as np

from track import camera_motion

BODY_HEIGHT_M = 1.80   # effective skier height; calibrated on training athletes


def _decode_window(path: str, t0: float, t1: float, width: int = 960):
    out = []
    with av.open(path) as c:
        v = c.streams.video[0]
        c.seek(int(max(0, t0 - 1) / v.time_base), stream=v, backward=True)
        for f in c.decode(v):
            if f.time < t0:
                continue
            if f.time > t1:
                break
            img = f.to_ndarray(format="bgr24")
            hgt = int(round(img.shape[0] * width / img.shape[1]))
            out.append((float(f.time), cv2.resize(img, (width, hgt), interpolation=cv2.INTER_AREA)))
    return out


def skier_at(frames: list, i: int, gap: int = 3):
    """Skier box in frames[i] from motion against frames[i-gap] and frames[i+gap]."""
    t, cur = frames[i]
    g = cv2.cvtColor(cur, cv2.COLOR_BGR2GRAY)
    h, w = g.shape
    masks = []
    for j in (i - gap, i + gap):
        if not 0 <= j < len(frames):
            continue
        o = cv2.cvtColor(frames[j][1], cv2.COLOR_BGR2GRAY)
        M, _ = camera_motion(o, g, None)
        if M is None:
            continue
        warped = cv2.warpAffine(o, M, (w, h), borderMode=cv2.BORDER_REPLICATE)
        masks.append(cv2.absdiff(g, warped) > 20)
    if not masks:
        return None
    moving = np.logical_and.reduce(masks) if len(masks) > 1 else masks[0]
    dark = g < np.percentile(g, 30)
    m = (moving & dark).astype(np.uint8)
    m = cv2.morphologyEx(m, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
    n, lab, stats, cent = cv2.connectedComponentsWithStats(m, 8)
    best, score = None, -1e9
    for k in range(1, n):
        x, y, bw, bh, area = stats[k]
        if area < 30 or bh > 0.6 * h or bw > 0.4 * w:
            continue
        cx, cy = cent[k]
        if x <= 1 or y <= 1 or x + bw >= w - 1 or y + bh >= h - 1:
            continue                      # touches the frame edge: foreground object or cut-off
        if not 0.5 <= bw / max(bh, 1) <= 3.5:
            continue                      # a tucked skier with skis is wider than tall, not a pole
        pad = int(max(bw, bh))
        ring = g[max(0, y - pad):y + bh + pad, max(0, x - pad):x + bw + pad].astype(float)
        inner = np.zeros_like(ring, bool)
        inner[min(pad, y):min(pad, y) + bh, min(pad, x):min(pad, x) + bw] = True
        surround = ring[~inner]
        if surround.size == 0 or np.median(surround) < np.percentile(g, 55) or surround.std() > 40:
            continue                      # the skier sits on bright, smooth snow, not trees or fences
        off = np.hypot((cx - w / 2) / w, (cy - h / 2) / h)
        s = np.sqrt(area) - 120 * off
        if s > score:
            best, score = (float(x), float(y), float(bw), float(bh), float(off)), s
    return best


def passage(path: str, survey: dict, n_candidates: int = 3, half_window: float = 0.4) -> dict | None:
    t = survey["t"]
    fps = 1 / np.median(np.diff(t))
    m = survey["m"].reshape(-1, 2, 3)
    wd = float(survey["width"])
    c = np.array([wd / 2, wd * 9 / 32, 1.0])
    pan = np.hypot(*(np.einsum("nij,j->ni", np.nan_to_num(m), c) - c[:2]).T) * fps * (960 / wd)
    ps = np.convolve(pan, np.ones(int(fps / 2)) / int(fps / 2), "same")
    cands = []
    for j in np.argsort(ps)[::-1]:
        if all(abs(j - k) > fps for k in cands):
            cands.append(int(j))
        if len(cands) == n_candidates:
            break
    best = None
    for j in cands:
        fr = _decode_window(path, t[j] - half_window, t[j] + half_window)
        if len(fr) < 7:
            continue
        boxes = [skier_at(fr, i) for i in range(3, len(fr) - 3, 2)]
        boxes = [b for b in boxes if b is not None and b[4] < 0.25]
        if len(boxes) < 3:
            continue
        hs = np.array([b[3] for b in boxes])
        if np.median(np.abs(hs - np.median(hs))) > 0.25 * np.median(hs):
            continue                      # inconsistent size across the window: not one tracked skier
        hpx = float(np.median(hs))
        cand = dict(t=float(t[j]), pan=float(ps[j]), h=hpx, n=len(boxes),
                    speed=BODY_HEIGHT_M * float(ps[j]) / hpx)
        if best is None or hpx > best["h"]:
            best = cand
    return best
