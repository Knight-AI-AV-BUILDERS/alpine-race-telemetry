import json, os, sys, numpy as np
from skier2 import size_at
D='Z:/alpine-data/organizer-20261201/'; B='Z:/alpine-data/lab-out/browser2/'
P=json.load(open('Z:/alpine-data/lab-out/csv-browser2/passages.json'))
for f in sys.argv[1:]:
    r=json.load(open(B+f)); a=r['parsed']['athlete']; pos=r['parsed']['pos']; k=P['positions'].index(pos)+1; u=P['athletes'][a][k]
    if u is None: continue
    media=(u+37-r['intercept'])/r['slope']
    S=np.array(r['series'],dtype=float); t=S[:,0]; M=np.nan_to_num(S[:,1:7]).reshape(-1,2,3); c=np.array([240,135,1.0])
    pan=np.hypot(*(np.einsum('nij,j->ni',M,c)-c[:2]).T)/np.r_[np.diff(t)[:1],np.diff(t)]*2
    near=np.abs(t-media)<0.2; p=float(np.median(pan[near])) if near.any() else np.nan
    name=f.replace('.json','.MP4') if os.path.exists(D+f.replace('.json','.MP4')) else f.replace('.json','.mp4')
    s=size_at(D+name,media)
    print(json.dumps({'key':f'{a}:{pos}','u':u,'pan':p,'s':s}),flush=True)
