import json, sys, numpy as np, glob, os
from passage import _decode_window, skier_at
D='Z:/alpine-data/organizer-20261201/'; B='Z:/alpine-data/lab-out/browser/'
P=json.load(open('Z:/alpine-data/lab-out/csv-browser/passages.json'))
pos_list=P['positions']; out={}
for f in sys.argv[1:]:
    r=json.load(open(B+f)); a=r['parsed']['athlete']; pos=r['parsed']['pos']; k=pos_list.index(pos)+1
    u=P['athletes'][a][k]
    if u is None: continue
    media=(u+37-r['intercept'])/r['slope']
    S=np.array(r['series'],dtype=float); t=S[:,0]; M=S[:,1:7].reshape(-1,2,3); c=np.array([240,135,1.0])
    disp=np.hypot(*(np.einsum('nij,j->ni',np.nan_to_num(M),c)-c[:2]).T); dt=np.r_[np.diff(t)[:1],np.diff(t)]
    pan=disp/dt*2; w=int(0.5/np.median(dt)); ps=np.convolve(pan,np.ones(w)/w,'same')
    i=int(np.argmin(np.abs(t-media)))
    name=f.replace('.json','')+('.MP4' if os.path.exists(D+f.replace('.json','.MP4')) else '.mp4')
    fr=_decode_window(D+name,media-0.4,media+0.4)
    boxes=[skier_at(fr,j) for j in range(3,len(fr)-3,2)]; boxes=[b for b in boxes if b is not None and b[4]<0.3]
    hs=[b[3] for b in boxes]; ws=[b[2] for b in boxes]
    out[f'{a}:{pos}']=dict(u=u,pan=float(ps[i]),h=float(np.median(hs)) if hs else None,w=float(np.median(ws)) if ws else None,n=len(hs))
    print(json.dumps({f'{a}:{pos}':out[f'{a}:{pos}']}),flush=True)
