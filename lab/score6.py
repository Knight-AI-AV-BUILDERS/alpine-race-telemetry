import sys, numpy as np
from results import score
from gps import load
D='Z:/alpine-data/organizer-20261201/'; O=sys.argv[1]
G={'ADRSEJ':'AdrianSmiseth Sejersted','ERIARV':'ErikArvidsson','RYACOC':'Ryan Cochran-Siegle','KYLNEG':'KyleNegomir','RIVRAD':'RiverRadamus','SAMMOR':'SamMorse'}
res={a:score(O+'/'+a+'.csv',load(D+n+'-Beaver Creek_251203_DH-Tr.2-2025-12-03-Runs.csv')) for a,n in G.items()}
for a,s in res.items(): print(a,'speed %.1f dist %.1f elapsed %.2f'%(s['speed_mae_kmh'],s['distance_mae_m'],s['elapsed_mae_s']))
for grp,names in (('calibration',['ADRSEJ','ERIARV','RYACOC']),('holdout',['KYLNEG','RIVRAD','SAMMOR'])):
    S=[res[a] for a in names]; print(grp,'speed MAE %.2f km/h, distance MAE %.1f m, run-time MAE %.3f s'%(np.mean([s['speed_mae_kmh'] for s in S]),np.mean([s['distance_mae_m'] for s in S]),np.mean([s['elapsed_mae_s'] for s in S])))
