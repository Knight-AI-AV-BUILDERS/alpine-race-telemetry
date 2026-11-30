"""Skier angular motion at passages: detector box centre motion minus background motion (lab)."""
import json, os, sys, av, cv2, numpy as np
from yolox_eval import detect, D
from track import camera_motion
P = json.load(open("Z:/alpine-data/lab-out/csv-browser2/passages.json"))
for f in sys.argv[1:]:
    r = json.load(open("Z:/alpine-data/lab-out/browser2/" + f)); a, pos = r["parsed"]["athlete"], r["parsed"]["pos"]
    u = P["athletes"][a][P["positions"].index(pos) + 1]
    if u is None: continue
    media = (u + 37 - r["intercept"]) / r["slope"]
    name = f.replace(".json", ".MP4") if os.path.exists(D + f.replace(".json", ".MP4")) else f.replace(".json", ".mp4")
    recs = []; prev = None
    with av.open(D + name) as c:
        v = c.streams.video[0]; c.seek(int(max(0, media - 1.4) / v.time_base), stream=v, backward=True)
        for i, fr in enumerate(c.decode(v)):
            if fr.time < media - 0.4: continue
            if fr.time > media + 0.4: break
            if i % 2: continue
            img = fr.to_ndarray(format="bgr24"); H, W = img.shape[:2]
            g = cv2.cvtColor(cv2.resize(img, (960, 540)), cv2.COLOR_BGR2GRAY)
            cw, ch = 960, 540; x0, y0 = (W - cw) // 2, (H - ch) // 2
            dets = [d for d in detect(img[y0:y0 + ch, x0:x0 + cw]) if d[0] > 0.3]
            box = max(dets, key=lambda d: d[0]) if dets else None
            if prev is not None and box is not None and prev[2] is not None:
                M, _ = camera_motion(prev[1], g, None)
                if M is not None:
                    cprev = (prev[2][1] + prev[2][2] / 2 + [x0, y0]) / 2.0     # full res -> 960 scale
                    ccur = (box[1] + box[2] / 2 + [x0, y0]) / 2.0
                    bg = M @ np.r_[cprev, 1.0]                                  # where a static point at the skier went
                    rel = np.hypot(*(ccur - bg)) * 2 / (fr.time - prev[0])     # px/s at full res
                    recs.append((rel, float(box[2][1])))
            prev = (fr.time, g, box)
    if len(recs) >= 3:
        rel = np.array(recs)
        print(json.dumps({"key": f"{a}:{pos}", "u": u, "rate": float(np.median(rel[:, 0] / rel[:, 1])), "n": len(recs)}), flush=True)
