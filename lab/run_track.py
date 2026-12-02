import sys, numpy as np
from track import track_clip, to_arrays
name=sys.argv[1]
r=to_arrays(track_clip('Z:/alpine-data/organizer-20261201/'+name, width=960))
np.savez('Z:/alpine-data/lab-out/'+name.split('.')[0]+'-track.npz', **r)
print(name, len(r['t']), int(r['found'].sum()))
