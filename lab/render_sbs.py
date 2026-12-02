"""Render a side-by-side comparison video from the tool's own results (offline, for the submission).

Athlete A plays in real time through each camera; athlete B is shown at the same course
point (from the results CSVs), so the panels stay aligned by distance. Overlays: name,
speed, run time, distance, and the running gap at that point.

Usage: python render_sbs.py A B <browser survey dir> <results csv dir> <out.mp4>
"""
import csv
import json
import subprocess
import sys

import av
import cv2
import imageio_ffmpeg
import numpy as np

DATA = "Z:/alpine-data/organizer-20261201/"
OFFSET = 37.0
W, H, FPS = 960, 540, 25


def load_results(path):
    with open(path, encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    sod = lambda s: int(s[:2]) * 3600 + int(s[3:5]) * 60 + float(s[6:])  # noqa: E731
    u = np.array([sod(r["time_utc"]) for r in rows])
    return dict(u=u, d=np.array([float(r["distance_m"]) for r in rows]), v=np.array([float(r["speed_kmh"]) for r in rows]),
                e=np.array([float(r["run_elapsed_s"]) for r in rows]), c=np.array([float(r["confidence"]) for r in rows]))


def clip_name(code, pos):
    for ext in ("MP4", "mp4"):
        name = f"{code}_251203_BEAVERCREEK_DH_GJNKJ2_POS{pos}.{ext}"
        try:
            open(DATA + name).close()
            return name
        except OSError:
            pass
    return None


class Reader:
    """Sequential frame access by media time."""
    def __init__(self, path):
        self.c = av.open(path)
        self.s = self.c.streams.video[0]
        self.s.thread_type = "AUTO"
        self.it = self.c.decode(self.s)
        self.cur = None
        self.nxt = next(self.it, None)

    def at(self, t):
        while self.nxt is not None and self.nxt.time <= t:
            self.cur, self.nxt = self.nxt, next(self.it, None)
        f = self.cur or self.nxt
        return None if f is None else cv2.resize(f.to_ndarray(format="bgr24"), (W, H), interpolation=cv2.INTER_AREA)


def panel(img, code, v, e, d, conf, gap=None, color=(255, 197, 99)):
    if img is None:
        img = np.zeros((H, W, 3), np.uint8)
        cv2.putText(img, "no footage at this point", (W // 2 - 170, H // 2), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (200, 200, 200), 2)
    ov = img.copy()
    cv2.rectangle(ov, (12, H - 92), (470, H - 12), (0, 0, 0), -1)
    img = cv2.addWeighted(ov, 0.55, img, 0.45, 0)
    cv2.putText(img, code, (24, H - 62), cv2.FONT_HERSHEY_SIMPLEX, 0.8, color, 2)
    tag = "near a camera passage" if conf > 0.6 else "interpolated"
    cv2.putText(img, tag, (250, H - 62), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (156, 211, 89) if conf > 0.6 else (92, 179, 255), 1)
    cv2.putText(img, f"{v:5.0f} km/h  {e:6.2f} s  {d:5.0f} m", (24, H - 26), cv2.FONT_HERSHEY_DUPLEX, 0.85, (244, 238, 231), 1)
    if gap is not None:
        ov = img.copy()
        cv2.rectangle(ov, (W - 300, 12), (W - 12, 56), (0, 0, 0), -1)
        img = cv2.addWeighted(ov, 0.55, img, 0.45, 0)
        cv2.putText(img, gap, (W - 288, 44), cv2.FONT_HERSHEY_DUPLEX, 0.8, (244, 238, 231), 1)
    return img


def main(A, B, survey_dir, res_dir, out):
    ra, rb = load_results(f"{res_dir}/{A}.csv"), load_results(f"{res_dir}/{B}.csv")
    clocks = {}
    for code in (A, B):
        for pos in range(1, 9):
            name = clip_name(code, pos)
            if name:
                j = json.load(open(f"{survey_dir}/{name.rsplit('.', 1)[0]}.json"))
                clocks[(code, pos)] = (name, j["slope"], j["intercept"], j["series"][-1][0])
    passages = json.load(open(f"{res_dir}/passages.json"))
    ff = imageio_ffmpeg.get_ffmpeg_exe()
    proc = subprocess.Popen([ff, "-y", "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{2 * W}x{H + 60}", "-r", str(FPS), "-i", "-",
                             "-c:v", "libx264", "-preset", "medium", "-crf", "28", "-pix_fmt", "yuv420p", "-movflags", "+faststart", out],
                            stdin=subprocess.PIPE, stderr=subprocess.DEVNULL)
    frames = 0
    for pos in range(1, 9):
        if (A, pos) not in clocks or (B, pos) not in clocks:
            continue
        na, sa, ia, enda = clocks[(A, pos)]
        nb, sb, ib, endb = clocks[(B, pos)]
        rA, rB = Reader(DATA + na), Reader(DATA + nb)
        ua0 = ia - OFFSET
        u_start = max(ua0, ra["u"][0]); u_end = min(ia + sa * enda - OFFSET, ra["u"][-1])
        ks = [j + 1 for j, p in enumerate(passages["pointPos"]) if p == pos]
        pa = next((passages["athletes"][A][j] for j in ks if passages["athletes"][A][j] is not None), None)
        if pa is None:
            continue
        u_start, u_end = max(u_start, pa - 6.0), min(u_end, pa + 4.0)   # the skier is in frame around the passage
        for u in np.arange(u_start, u_end, 1 / FPS):
            d = float(np.interp(u, ra["u"], ra["d"]))
            ub = float(np.interp(d, rb["d"], rb["u"])) if rb["d"][0] <= d <= rb["d"][-1] else np.nan
            imgA = rA.at((u + OFFSET - ia) / sa)
            mb = (ub + OFFSET - ib) / sb if np.isfinite(ub) else np.nan
            if not (np.isfinite(mb) and 0 <= mb <= endb):
                continue                                                  # show only moments with both athletes on video
            imgB = rB.at(mb)
            eA, eB = float(np.interp(u, ra["u"], ra["e"])), float(np.interp(ub, rb["u"], rb["e"])) if np.isfinite(ub) else np.nan
            gap = None
            if np.isfinite(eB):
                dt = eB - eA
                gap = "level" if abs(dt) < 0.005 else f"{A if dt > 0 else B} +{abs(dt):.2f} s"
            left = panel(imgA, A, float(np.interp(u, ra["u"], ra["v"])), eA, d, float(np.interp(u, ra["u"], ra["c"])))
            right = panel(imgB, B, float(np.interp(ub, rb["u"], rb["v"])) if np.isfinite(ub) else 0, eB if np.isfinite(eB) else 0,
                          d, float(np.interp(ub, rb["u"], rb["c"])) if np.isfinite(ub) else 0, gap, color=(92, 179, 255))
            bar = np.full((60, 2 * W, 3), (24, 18, 11), np.uint8)
            cv2.putText(bar, f"Camera POS{pos}  |  both athletes shown at {d:5.0f} m  |  video-only estimate, not official timing",
                        (16, 38), cv2.FONT_HERSHEY_SIMPLEX, 0.75, (231, 238, 244), 1)
            proc.stdin.write(np.vstack([np.hstack([left, right]), bar]).tobytes())
            frames += 1
    proc.stdin.close()
    proc.wait()
    print("frames", frames, "seconds", frames / FPS)


if __name__ == "__main__":
    main(*sys.argv[1:6])
