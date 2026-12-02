import json, glob, numpy as np
from gps import load
D='Z:/alpine-data/organizer-20261201/'
G={'ADRSEJ':'AdrianSmiseth Sejersted','ERIARV':'ErikArvidsson','RYACOC':'Ryan Cochran-Siegle'}
gps={a:load(D+n+'-Beaver Creek_251203_DH-Tr.2-2025-12-03-Runs.csv') for a,n in G.items()}
R=[json.loads(l) for f in glob.glob('Z:/alpine-data/lab-out/skier2-*.jsonl') for l in open(f)]
H=[]
for r in sorted(R,key=lambda r:(int(r['key'].split(':')[1]),r['key'])):
    a=r['key'].split(':')[0]; vg=float(gps[a].at_utc(r['u'],'speed_kmh'))/3.6; s=r['s']
    h=vg/(r['pan']/s['size']) if s else np.nan; H.append(h)
    print(f"{r['key']:9s} v {vg*3.6:6.1f} pan {r['pan']:6.0f} size {s['size'] if s else 0:5.1f} n {s['n'] if s else 0:2d} spread {s['spread'] if s else 0:.2f} | implied {h:5.2f} m")
H=np.array(H); ok=np.isfinite(H); m=np.median(H[ok]); print('found',ok.sum(),'of',len(H),'| implied scale median',m.round(3),'MAD rel',(np.median(np.abs(H[ok]-m))/m).round(3))
