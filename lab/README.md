# Lab (offline, not deployed)

Python prototypes for the Downhill pipeline. Organizer clips and GPS stay outside the repo (`Z:\alpine-data\`), never committed or published.

- `ltc.py`: SMPTE LTC decoder (left audio channel, 25 fps, UTC) and a per-clip media-time to UTC fit. `test_ltc.py` round-trips synthetic LTC.
- `gps.py`: loads the organizer GPS CSVs (about 10 Hz, same UTC clock).

Run the tests with `python -c "import test_ltc as t; [getattr(t,n)() for n in dir(t) if n.startswith('test_')]"` from this folder.
