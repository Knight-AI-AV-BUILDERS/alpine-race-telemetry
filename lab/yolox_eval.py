"""YOLOX person detection at camera passages (lab check, OpenCV DNN, no extra packages).

Runs on a centre crop of the full-resolution frame (operators keep the skier centred).
Output: per passage, median person-box height in full-resolution pixels.
"""
import json
import os
import sys

import av
import cv2
import numpy as np

D = "Z:/alpine-data/organizer-20261201/"
MODEL = os.environ.get("YOLOX", "Z:/alpine-data/models/yolox_tiny.onnx")
IN = 416
net = cv2.dnn.readNetFromONNX(MODEL)


def grids():
    gs, ss = [], []
    for s in (8, 16, 32):
        n = IN // s
        yv, xv = np.meshgrid(np.arange(n), np.arange(n), indexing="ij")
        gs.append(np.stack([xv, yv], -1).reshape(-1, 2))
        ss.append(np.full((n * n, 1), s))
    return np.concatenate(gs), np.concatenate(ss)


G, S = grids()


def detect(crop, rgb=False):
    h, w = crop.shape[:2]
    r = min(IN / h, IN / w)
    pad = np.full((IN, IN, 3), 114, np.uint8)
    pad[: int(h * r), : int(w * r)] = cv2.resize(crop, (int(w * r), int(h * r)))
    if rgb:
        pad = pad[:, :, ::-1]
    blob = pad.transpose(2, 0, 1)[None].astype(np.float32)
    net.setInput(blob)
    out = net.forward()[0]
    xy = (out[:, :2] + G) * S
    wh = np.exp(out[:, 2:4]) * S
    score = out[:, 4] * out[:, 5]          # objectness x person
    k = np.argsort(score)[::-1][:5]
    return [(float(score[i]), (xy[i] - wh[i] / 2) / r, wh[i] / r) for i in k]


def heights(path, media_t, half=0.4, crop_w=960, rgb=False):
    out = []
    with av.open(path) as c:
        v = c.streams.video[0]
        c.seek(int(max(0, media_t - half - 1) / v.time_base), stream=v, backward=True)
        for i, f in enumerate(c.decode(v)):
            if f.time < media_t - half:
                continue
            if f.time > media_t + half:
                break
            if i % 2:
                continue
            img = f.to_ndarray(format="bgr24")
            H, W = img.shape[:2]
            cw, ch = crop_w, crop_w * 9 // 16
            x0, y0 = (W - cw) // 2, (H - ch) // 2
            dets = detect(img[y0:y0 + ch, x0:x0 + cw], rgb)
            best = [d for d in dets if d[0] > 0.3]
            if best:
                s, xy, wh = max(best, key=lambda d: d[0])
                out.append((float(wh[1]), s))
    return out


if __name__ == "__main__":
    P = json.load(open("Z:/alpine-data/lab-out/csv-browser2/passages.json"))
    rgb = os.environ.get("RGB") == "1"
    for f in sys.argv[1:]:
        r = json.load(open("Z:/alpine-data/lab-out/browser2/" + f))
        a, pos = r["parsed"]["athlete"], r["parsed"]["pos"]
        u = P["athletes"][a][P["positions"].index(pos) + 1]
        if u is None:
            continue
        media = (u + 37 - r["intercept"]) / r["slope"]
        St = np.array(r["series"], dtype=float)
        t = St[:, 0]
        M = np.nan_to_num(St[:, 1:7]).reshape(-1, 2, 3)
        c = np.array([240, 135, 1.0])
        pan = np.hypot(*(np.einsum("nij,j->ni", M, c) - c[:2]).T) / np.r_[np.diff(t)[:1], np.diff(t)] * 2
        near = np.abs(t - media) < 0.2
        name = f.replace(".json", ".MP4") if os.path.exists(D + f.replace(".json", ".MP4")) else f.replace(".json", ".mp4")
        hs = heights(D + name, media, rgb=rgb)
        hh = [h for h, s in hs]
        print(json.dumps({"key": f"{a}:{pos}", "u": u, "pan": float(np.median(pan[near])) if near.any() else None,
                          "h_full": float(np.median(hh)) if len(hh) >= 3 else None, "n": len(hh),
                          "score": float(np.median([s for h, s in hs])) if hs else 0}), flush=True)
