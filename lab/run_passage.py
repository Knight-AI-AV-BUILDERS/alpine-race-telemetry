import sys, json, numpy as np
from passage import passage
D='Z:/alpine-data/organizer-20261201/'; O='Z:/alpine-data/lab-out/'
for name in sys.argv[1:]:
    s=dict(np.load(O+name.rsplit('.',1)[0]+'-survey.npz'))
    p=passage(D+name,s)
    if p: p['utc_ltc']=float(s['intercept']+s['slope']*p['t'])
    print(json.dumps({'clip':name,'passage':p}),flush=True)
