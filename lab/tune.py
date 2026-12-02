"""Score an analysis variant on the tuning racers (calibration + first holdout) across survey draws.

The final holdout (ALEKIL, BRYBEN, FREMOL) is never printed unless --final is passed, so method choices
are made without it. Variants are set through the same environment switches run-analysis.mjs reads.

  python tune.py [--final] [--env KEY=VALUE ...] [--draws dir1,dir2,...]
"""
import os, sys, subprocess, tempfile, numpy as np
from results import score
from gps import load

HERE = os.path.dirname(os.path.abspath(__file__))
D = 'Z:/alpine-data/organizer-20261201/'
G = {'ADRSEJ': 'AdrianSmiseth Sejersted', 'ERIARV': 'ErikArvidsson', 'RYACOC': 'Ryan Cochran-Siegle', 'KYLNEG': 'KyleNegomir', 'RIVRAD': 'RiverRadamus',
     'SAMMOR': 'SamMorse', 'ALEKIL': 'AleksanderAamodt Kilde', 'BRYBEN': 'BryceBennett', 'FREMOL': 'FredrikMoeller'}
TUNE = ['ADRSEJ', 'ERIARV', 'RYACOC', 'KYLNEG', 'RIVRAD', 'SAMMOR']
FINAL = ['ALEKIL', 'BRYBEN', 'FREMOL']
DEFAULT_DRAWS = ['Z:/alpine-data/lab-out/browser-all9-seeded', 'Z:/alpine-data/lab-out/browser-all9-seed1001', 'Z:/alpine-data/lab-out/browser-all9-seed2002']
KEYS = ['speed_mae_kmh', 'distance_mae_m', 'time_at_distance_mae_s', 'elapsed_mae_s']

def run(argv):
    final = '--final' in argv
    env = dict(os.environ)
    draws = DEFAULT_DRAWS
    for i, a in enumerate(argv):
        if a == '--env': k, v = argv[i + 1].split('=', 1); env[k] = v
        if a == '--draws': draws = argv[i + 1].split(',')
    draws = [d for d in draws if os.path.isdir(d) and len(os.listdir(d)) >= 72]
    gps = {a: load(D + n + '-Beaver Creek_251203_DH-Tr.2-2025-12-03-Runs.csv') for a, n in G.items()}
    per = []
    for d in draws:
        out = tempfile.mkdtemp(prefix='tune-')
        r = subprocess.run(['node', os.path.join(HERE, '..', 'tests', 'browser', 'run-analysis.mjs'), d, out, '2349', '3459', '2846'], env=env, capture_output=True, text=True)
        points = (r.stdout.splitlines() or ['?'])[0]
        per.append(({a: score(os.path.join(out, a + '.csv'), gps[a]) for a in G}, points))
    def line(names):
        vals = {k: [np.mean([p[0][a][k] for a in names]) for p in per] for k in KEYS}
        return '  '.join('%s %.2f [%.2f-%.2f]' % (k.split('_mae')[0], np.mean(v), min(v), max(v)) for k, v in vals.items())
    print('draws', len(per))
    for _, pts in per: print('  ', pts[:110])
    print('TUNE  ', line(TUNE))
    for a in TUNE: print('   %s %s' % (a, ' '.join('%.2f' % p[0][a]['speed_mae_kmh'] for p in per)))
    if final: print('FINAL ', line(FINAL)); print('ALL9  ', line(list(G)))

if __name__ == '__main__':
    run(sys.argv[1:])
