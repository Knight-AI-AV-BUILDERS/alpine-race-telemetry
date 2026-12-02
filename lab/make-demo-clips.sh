#!/bin/bash
# Builds the demo set served at /demo-clips/ (not in git: it is the organizers' footage).
# ERIARV and RYACOC, all eight cameras, re-encoded to 720p50 H.264 with a keyframe every second;
# the audio (which carries the timecode) is copied untouched. Every file stays under Pages' 25 MB.
#   bash lab/make-demo-clips.sh <organizer clip dir> <repo>/site/demo-clips
SRC="$1"; OUT="$2"; FFMPEG="${FFMPEG:-ffmpeg}"; mkdir -p "$OUT"
for f in "$SRC"/ERIARV_*_POS*.* "$SRC"/RYACOC_*_POS*.*; do
  b=$(basename "$f"); b="${b%.*}"
  "$FFMPEG" -v error -y -i "$f" -map 0:v:0 -map 0:a:0 -vf scale=-2:720:flags=lanczos -c:v libx264 -preset slow -crf 25 \
    -pix_fmt yuv420p -g 50 -keyint_min 50 -c:a copy -movflags +faststart "$OUT/$b.mp4"
done
# The three explainer clips (site/explainer/slide1-3.mp4) come from the same footage: slide 1 is the start
# camera untouched, slides 2-3 are rendered with tests/browser/render-clip.mjs (the real tracker overlay),
# 800 px or two 480 px halves side by side, 25 fps, CRF 27, no audio.
