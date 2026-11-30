import sys, numpy as np
from results import score
from gps import load
D='Z:/alpine-data/organizer-20261201/'; O=sys.argv[1]
G={'ADRSEJ':'AdrianSmiseth Sejersted','ERIARV':'ErikArvidsson','RYACOC':'Ryan Cochran-Siegle','KYLNEG':'KyleNegomir','RIVRAD':'RiverRadamus','SAMMOR':'SamMorse','ALEKIL':'AleksanderAamodt Kilde','BRYBEN':'BryceBennett','FREMOL':'FredrikMoeller'}
res={a:score(O+'/'+a+'.csv',load(D+n+'-Beaver Creek_251203_DH-Tr.2-2025-12-03-Runs.csv')) for a,n in G.items()}
print(' '.join('%s %.2f/%.1f'%(g,np.mean([res[a]['speed_mae_kmh'] for a in n]),np.mean([res[a]['distance_mae_m'] for a in n])) for g,n in (('cal',['ADRSEJ','ERIARV','RYACOC']),('first',['KYLNEG','RIVRAD','SAMMOR']),('final',['ALEKIL','BRYBEN','FREMOL']))))
