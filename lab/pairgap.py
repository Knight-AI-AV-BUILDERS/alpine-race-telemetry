import csv, sys, numpy as np
from gps import load
D='Z:/alpine-data/organizer-20261201/'; O=sys.argv[1]
def rd(p):
    r=list(csv.DictReader(open(p))); return np.array([float(x['run_elapsed_s']) for x in r]), np.array([float(x['distance_m']) for x in r])
eR,dR=rd(O+'/RYACOC.csv'); eE,dE=rd(O+'/ERIARV.csv')
gR=load(D+'Ryan Cochran-Siegle-Beaver Creek_251203_DH-Tr.2-2025-12-03-Runs.csv'); gE=load(D+'ErikArvidsson-Beaver Creek_251203_DH-Tr.2-2025-12-03-Runs.csv')
e=[(np.interp(d,dE,eE)-np.interp(d,dR,eR))-(np.interp(d,gE.distance,gE.elapsed)-np.interp(d,gR.distance,gR.elapsed)) for d in range(50,2340,50)]
print('pair gap |err| mean %.2f max %.2f'%(np.mean(np.abs(e)),np.max(np.abs(e))), end=' | ')
