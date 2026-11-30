# Alpine Race Telemetry

GPS-style Downhill analysis from coaches' video alone. Drop in timecoded clips of any racer, enter the course length and the start and finish altitudes, and get live speed and run time on the video, a side-by-side of two athletes lined up at the same point on the course, the running time gain or loss, a coaching summary, and a results CSV per athlete.

It is a coaching estimate, not an official timing system.

Live tool: https://alpine-race-telemetry.pages.dev (Cloudflare Pages). Everything runs in your browser; clips are never uploaded.

## Run it on new video

1. Open the tool in a current desktop Chrome or Edge (WebCodecs is required).
2. Enter the course length in metres and the start and finish altitudes.
3. Choose or drop the clips. Name them `ATHLETE_DATE_VENUE_EVENT_CODE_POSn.mp4` (for example `ADRSEJ_251203_BEAVERCREEK_DH_GJNKJ2_POS2.MP4`); the athlete code and camera position are read from the name. Include the highest and lowest camera positions for each athlete: they anchor the run start and finish.
4. Press **Analyse**. Clips are processed three at a time; about 15 to 20 seconds per clip on a typical laptop.
5. Pick athlete A, athlete B and a camera, then press **Play**. Download the results CSVs under **Results files**.

The timecode setting under **Timecode clock** is explained below.

## What it produces

- **Live overlays** on each clip: speed, run time, distance down the course, and whether the value is near a camera passage or interpolated.
- **Side-by-side**: athlete B's clip is kept at the same course point as athlete A while A plays, with the running gap shown.
- **Speed and gap chart** along the course, with stretches that have no footage shaded.
- **Coaching summary**: who leads at the end, the sections where most time changed hands and the speed difference behind it, where the runs were level, and where the estimate is less certain.
- **Results CSV per athlete**, 10 rows per second over the covered part of the run: `athlete, time_utc, run_elapsed_s, distance_m, speed_kmh`, plus `confidence`, `source` (measured or estimated) and `time_video_tc` (the raw audio timecode).

## Approach

1. **Timecode.** Each clip's left audio channel carries SMPTE linear timecode at 25 frames per second. The tool decodes it in the browser (a biphase-mark decoder written for this project) and fits media time to timecode with sub-millisecond residuals.
2. **Camera motion.** For every second frame, the tool tracks corner features between frames (pyramidal Lucas-Kanade) and fits a similarity transform with RANSAC: pan, tilt, roll and zoom.
3. **Camera passages.** A handheld camera pans fastest when the skier passes closest to it. Every athlete passes that same spot, so each camera gives one shared course point per athlete with an exact time. Pan peaks are grouped across athletes by their fraction of the run; the group most athletes share becomes the point (near-ties go to the stronger pan), which rejects whip-pans to find the skier.
4. **Start and finish.** The highest camera holds still on the start until the skier pushes off; the run start is a fixed lag after its first pan, cross-checked against that camera's passage. The finish is a fixed lag after the lowest camera's clip ends. Both lags were measured on the training athletes.
5. **Placing the shared points.** Each point's distance down the course is shared by every athlete. A gravity and drag model built from the course length and vertical drop supplies speeds at the passages, normalised by each athlete's own average speed. The points are then solved by least squares so that each athlete's segment lengths agree, with the course length fixed as the last point.
6. **Curves.** Each athlete's distance over time is a monotone cubic curve through their own passage times at the shared points. Speed is its derivative. Gaps between athletes are compared at equal distance, never at equal time.

## Accuracy against GPS

Scored with the organizers' GPS on Beaver Creek training run 2 (December 3, 2025), joining each CSV row to GPS at the same time. Video only; GPS was used for calibration and scoring, never as an input.

| Athletes | Role | Speed MAE | Distance MAE | Run time error | Time error at equal distance |
|---|---|---|---|---|---|
| ADRSEJ, ERIARV, RYACOC | calibration | 7.5 km/h | 16 m | 0.07 s | 0.59 s |
| KYLNEG, RIVRAD, SAMMOR | first holdout | 8.7 km/h | 19 m | 0.19 s | 0.76 s |
| ALEKIL, BRYBEN, FREMOL | final holdout, untouched | 6.6 km/h | 14 m | 0.20 s | 0.57 s |

All nine GPS athletes were analysed together, as the tool would be used, and every result row covers the full run. The first holdout exposed two failure modes, an operator who pans before the push-off and a camera with two pan peaks, which were fixed with structural rules (no constants refit); because those fixes were found on it, it is not fully independent. The method was then frozen (git tag `method-freeze-20261201`) before the final holdout was downloaded, and that holdout was scored once.

Calibrated values: the timecode offset, the start and finish lags, the starting speed, and one shape parameter of the gravity and drag model.

## Inputs and assumptions

- Inputs: the clips with athlete code and camera position in the file name, the course length, and the start and finish altitudes. No GPS, split times or camera locations.
- Cameras are at fixed positions and the same position films every athlete.
- The highest and lowest camera positions are included for each athlete.
- **Timecode clock.** On the Beaver Creek clips the audio timecode runs 37 seconds ahead of the organizers' GPS clock. That is exactly the difference between TAI and UTC, so the timecode generator was most likely set to TAI. The evidence: with the offset, every athlete's lowest-camera clip ends 0.3 to 0.8 s after their GPS finish, the highest camera shows the start house just before the GPS start, and each camera's passage lands at the same course distance for every athlete; without it, none of that holds. `time_utc` is the timecode minus this offset (37 s by default, editable); the raw timecode stays in `time_video_tc`. If you add your own athletes' GPS files (optional), the tool measures the offset from their start and finish times and applies it; on Beaver Creek it measures 37.01 s starting from no assumption.

## Known limitations

- Between camera passages, speed comes from the course-level model, so short local changes (a turn, a jump landing) are smoothed out.
- Accuracy depends on clean passages; a camera that never shows the skier passing close loses its point.
- The model was calibrated on one course; a course with a very different profile may need recalibration.
- Processing needs Chrome or Edge with WebCodecs; Safari and Firefox are not supported yet.

## Repository

- `site/`: the deployed tool (static files on Cloudflare Pages). `site/lib/` holds the timecode decoder, camera motion, analysis engine, results writer and coaching summary.
- `tests/`: unit tests (`npm test`) and headless-browser checks on real clips.
- `lab/`: the offline Python prototypes used to develop and score the method. Organizer footage and GPS are not included.
- `site/simulation.html`: the earlier interface prototype with fictional data.
