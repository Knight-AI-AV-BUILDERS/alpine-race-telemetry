#!/bin/bash
# Grid over the gravity-drag shape and start speed with the 75% passage rule, tuning racers only.
cd "$(dirname "$0")"
for sr in 0.6 0.7 0.78 0.85 0.9; do for ss in 10 12.3 14.5; do
  echo -n "slopeResistance $sr startSpeed $ss: "
  python tune.py --draws Z:/alpine-data/lab-out/browser-all9-seeded,Z:/alpine-data/lab-out/browser-all9,Z:/alpine-data/lab-out/browser-all9-seed1001,Z:/alpine-data/lab-out/browser-all9-seed2002 --env ALPINE_FRAC=0.75 --env "ALPINE_CAL={\"slopeResistance\":$sr,\"startSpeed\":$ss}" | grep TUNE
done; done
