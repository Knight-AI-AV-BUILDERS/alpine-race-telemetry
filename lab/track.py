"""Camera motion and skier tracking on handheld coaches' clips (lab prototype).

Per frame pair:
  * camera motion: a similarity transform (pan, tilt, roll, zoom) fitted with RANSAC
    to Lucas-Kanade tracks of corner features, skier box masked out;
  * skier: the previous frame is warped by the camera motion and subtracted, so
    only things moving in the world remain; the skier is the dark compact blob
    in that residual, gated by the previous position.
Outputs one record per frame for the speed estimator.
"""
from __future__ import annotations

from dataclasses import dataclass, asdict

import av
import cv2
import numpy as np


@dataclass
class FrameRec:
    t: float            # media time, s
    ok_cam: bool
    dx: float           # camera-induced image motion at the skier, px (prev -> cur)
    dy: float
    zoom: float         # camera scale change prev -> cur
    inliers: int
    found: bool
    cx: float           # skier box centre, px (analysis resolution)
    cy: float
    w: float
    h: float
    m: tuple = (1.0, 0.0, 0.0, 0.0, 1.0, 0.0)  # prev->cur similarity, row-major 2x3


def frames(path: str, width: int = 960):
    with av.open(path) as c:
        v = c.streams.video[0]
        v.thread_type = "AUTO"
        for f in c.decode(v):
            img = f.to_ndarray(format="bgr24")
            hgt = int(round(img.shape[0] * width / img.shape[1]))
            img = cv2.resize(img, (width, hgt), interpolation=cv2.INTER_AREA)
            yield float(f.time), img


def camera_motion(prev: np.ndarray, cur: np.ndarray, box: tuple | None):
    mask = np.full(prev.shape, 255, np.uint8)
    if box is not None:
        x, y, w, h = (int(v) for v in box)
        cv2.rectangle(mask, (x - w, y - h), (x + 2 * w, y + 2 * h), 0, -1)
    pts = cv2.goodFeaturesToTrack(prev, maxCorners=600, qualityLevel=0.005, minDistance=8, mask=mask)
    if pts is None or len(pts) < 12:
        return None, 0
    nxt, st, _ = cv2.calcOpticalFlowPyrLK(prev, cur, pts, None, winSize=(21, 21), maxLevel=3)
    good = st.ravel() == 1
    if good.sum() < 12:
        return None, 0
    M, inl = cv2.estimateAffinePartial2D(pts[good], nxt[good], method=cv2.RANSAC, ransacReprojThreshold=1.5)
    if M is None:
        return None, 0
    return M, int(inl.sum())


def find_skier(prev_bgr, cur_bgr, M, last: tuple | None):
    """Dark compact blob that moved relative to the background."""
    h, w = cur_bgr.shape[:2]
    warped = cv2.warpAffine(prev_bgr, M, (w, h), borderMode=cv2.BORDER_REPLICATE)
    g_cur = cv2.cvtColor(cur_bgr, cv2.COLOR_BGR2GRAY)
    g_w = cv2.cvtColor(warped, cv2.COLOR_BGR2GRAY)
    diff = cv2.absdiff(g_cur, g_w)
    # The skier is darker than snow; falling snow is bright and tiny.
    dark = (g_cur < np.percentile(g_cur, 35)).astype(np.uint8)
    moving = (diff > 18).astype(np.uint8)
    blob = cv2.dilate(moving & cv2.dilate(dark, None, iterations=1), None, iterations=3)
    n, lab, stats, cent = cv2.connectedComponentsWithStats(blob, 8)
    best, best_score = None, -1e9
    for i in range(1, n):
        x, y, bw, bh, area = stats[i]
        if area < 25 or bw > w * 0.25 or bh > h * 0.4:
            continue
        cx, cy = cent[i]
        score = float(area)
        if last is not None:
            lx, ly, lw, lh = last
            dist = np.hypot(cx - (lx + lw / 2), cy - (ly + lh / 2))
            gate = 3 * max(lw, lh) + 40
            if dist > gate:
                continue
            score -= 4 * dist
        if score > best_score:
            best, best_score = (float(x), float(y), float(bw), float(bh)), score
    return best


def track_clip(path: str, width: int = 960, max_frames: int | None = None) -> list[FrameRec]:
    recs: list[FrameRec] = []
    prev = prev_g = None
    box = None
    for k, (t, img) in enumerate(frames(path, width)):
        g = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
        if prev is None:
            recs.append(FrameRec(t, False, 0, 0, 1, 0, False, np.nan, np.nan, np.nan, np.nan))
        else:
            M, inl = camera_motion(prev_g, g, box)
            if M is None:
                recs.append(FrameRec(t, False, 0, 0, 1, inl, False, np.nan, np.nan, np.nan, np.nan))
                box = None
            else:
                nb = find_skier(prev, img, M, box)
                zoom = float(np.hypot(M[0, 0], M[1, 0]))
                if nb is not None:
                    cx, cy = nb[0] + nb[2] / 2, nb[1] + nb[3] / 2
                    # camera-induced displacement of a static point at the skier's position
                    px, py = cx, cy
                    sx = M[0, 0] * px + M[0, 1] * py + M[0, 2] - px
                    sy = M[1, 0] * px + M[1, 1] * py + M[1, 2] - py
                    recs.append(FrameRec(t, True, float(sx), float(sy), zoom, inl, True, cx, cy, nb[2], nb[3], tuple(M.ravel())))
                else:
                    recs.append(FrameRec(t, True, float(M[0, 2]), float(M[1, 2]), zoom, inl, False,
                                         np.nan, np.nan, np.nan, np.nan, tuple(M.ravel())))
                box = nb
        prev, prev_g = img, g
        if max_frames and k + 1 >= max_frames:
            break
    return recs


def to_arrays(recs: list[FrameRec]) -> dict[str, np.ndarray]:
    keys = asdict(recs[0]).keys()
    return {k: np.array([getattr(r, k) for r in recs], dtype=float) for k in keys}


def mosaic_positions(a: dict[str, np.ndarray]) -> np.ndarray:
    """Skier centre in frame-0 coordinates by chaining inverse camera transforms."""
    C = np.eye(3)
    out = np.full((len(a['t']), 2), np.nan)
    for i in range(len(a['t'])):
        if i > 0:
            M = np.vstack([np.asarray(a['m'][i]).reshape(2, 3), [0, 0, 1]])
            C = C @ np.linalg.inv(M)
        if a['found'][i]:
            p = C @ np.array([a['cx'][i], a['cy'][i], 1.0])
            out[i] = p[:2] / p[2]
    return out
