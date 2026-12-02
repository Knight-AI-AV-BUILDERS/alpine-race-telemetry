"""Hand-built skier finder v2 (no learned models), measured at camera passages.

Cues: motion that survives camera compensation against frames before AND after; dark or
saturated pixels against snow; compact blob shape (not a thin pole, not touching the frame
edge); bright low-texture surround (snow, not trees or netting); temporal consistency near
the frame centre. Size is sqrt(blob area), which thin poles and skis barely change.
"""
import cv2
import numpy as np

from passage import _decode_window
from track import camera_motion


def _moving(frames, i, gap):
    g = cv2.cvtColor(frames[i][1], cv2.COLOR_BGR2GRAY)
    h, w = g.shape
    masks = []
    for j in (i - gap, i + gap):
        o = cv2.cvtColor(frames[j][1], cv2.COLOR_BGR2GRAY)
        M, _ = camera_motion(o, g, None)
        if M is None:
            return None, g
        warped = cv2.warpAffine(o, M, (w, h), borderMode=cv2.BORDER_REPLICATE)
        masks.append(cv2.absdiff(g, warped) > 16)
    return masks[0] & masks[1], g


def candidates(frame_bgr, moving, g):
    h, w = g.shape
    hsv = cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2HSV)
    snow = np.percentile(g, 75)
    dark_or_colour = (g < 0.72 * snow) | (hsv[..., 1] > 80)
    m = (moving & dark_or_colour).astype(np.uint8)
    m = cv2.morphologyEx(m, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
    n, lab, stats, cent = cv2.connectedComponentsWithStats(m, 8)
    lap = cv2.Laplacian(g, cv2.CV_32F)
    out = []
    for k in range(1, n):
        x, y, bw, bh, area = stats[k]
        if area < 20 or x <= 1 or y <= 1 or x + bw >= w - 1 or y + bh >= h - 1:
            continue
        if bh > 0.5 * h or bw > 0.5 * w or not 0.3 <= bw / max(bh, 1) <= 4.0:
            continue
        fill = area / float(bw * bh)
        if fill < 0.15:
            continue                                   # netting and branches are sparse
        pad = int(max(bw, bh))
        y0, y1, x0, x1 = max(0, y - pad), min(h, y + bh + pad), max(0, x - pad), min(w, x + bw + pad)
        ring = np.ones((y1 - y0, x1 - x0), bool)
        ring[y - y0:y - y0 + bh, x - x0:x - x0 + bw] = False
        sur, tex = g[y0:y1, x0:x1][ring], np.abs(lap[y0:y1, x0:x1][ring])
        if np.median(sur) < 0.85 * snow or np.median(tex) > 6:
            continue                                   # skier sits on bright, smooth snow
        cx, cy = cent[k]
        out.append(dict(cx=cx, cy=cy, size=float(np.sqrt(area)), area=int(area),
                        off=float(np.hypot((cx - w / 2) / w, (cy - h / 2) / h))))
    return out


def size_at(path, media_t, half=0.5, gap=4, step=2):
    fr = _decode_window(path, media_t - half, media_t + half)
    sizes, track = [], None
    for i in range(gap, len(fr) - gap, step):
        mv, g = _moving(fr, i, gap)
        if mv is None:
            continue
        cs = candidates(fr[i][1], mv, g)
        if not cs:
            continue
        if track is None:
            c = min(cs, key=lambda c: c["off"] - 0.002 * c["size"])
            if c["off"] > 0.3:
                continue
        else:
            c = min(cs, key=lambda c: np.hypot(c["cx"] - track["cx"], c["cy"] - track["cy"]))
            if np.hypot(c["cx"] - track["cx"], c["cy"] - track["cy"]) > 4 * track["size"] + 30:
                continue
            if not 0.6 < c["size"] / track["size"] < 1.6:
                continue                               # size changes smoothly between frames
        track = c
        sizes.append(c["size"])
    if len(sizes) < 4:
        return None
    s = np.array(sizes)
    return dict(size=float(np.median(s)), n=len(s), spread=float(np.median(np.abs(s - np.median(s))) / np.median(s)))
