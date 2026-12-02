# Kineticus: AI Telemetry

Speed, distance and time won or lost for every racer, from coaches' race video. Drop in timecoded Downhill videos, tell it the course length and heights (or skip what you don't know), and watch two racers side by side with their lines drawn on the snow, the live gap between them, and plain sentences on where the race was won. Results files come out at 10 rows per second for every racer.

Built for the Cloudflare x U.S. Ski & Snowboard Challenge (Alpine Race Telemetry) by Knight AI+AV. It is a coaching estimate, not official timing, and not an official product of Cloudflare or U.S. Ski & Snowboard.

Live: https://alpine-race-telemetry.pages.dev (Cloudflare Pages, with a Pages Function for the AI step).

## Samples

[`samples/`](samples/) holds what Kineticus produced from the Beaver Creek videos: a results file for each of the nine racers with organizer GPS (`<CODE>_results.csv`), and `kineticus-demo.mp4`, a three-minute film of the tool from first visit to two racers compared, with their lines drawn on the snow, every stat for each run and clip, and how Kineticus works. The film contains the organizers' footage. `SHA256SUMS.txt` lists the file hashes.

## Run it on new video

1. Open the site in a current desktop Chrome or Edge (WebCodecs is required).
2. Answer three short questions: course length, start and finish heights, then add the videos. Every answer has an "I don't know" option (see below).
3. Name the videos `ATHLETE_DATE_VENUE_EVENT_CODE_POSn.mp4`, for example `ADRSEJ_251203_BEAVERCREEK_DH_GJNKJ2_POS2.MP4`; the racer and the camera come from the name. Include the highest and lowest camera for each racer: they anchor the run start and finish.
4. Press **Analyse the race**. Videos are read three at a time in the browser, about 15 to 20 seconds each on a typical laptop.
5. Pick two racers and press play, or drag along the course line. While the two racers' videos are being followed, the page says "Powered by Claude, soon to be Cloudflare". Results files are under **For judges and analysts**.

## What a coach sees

- **Their lines on the snow.** Claude points out the racer in four still frames of each video; a tracker then follows them every frame. The path is drawn at the racer's feet and stays fixed to the snow while the camera pans, smoothed and redrawn at the screen's refresh rate, wider where the racer is closer to the camera, with a ring under the skis and a name and speed tag.
- **Side by side at the same point on the course.** The second racer's video is held at the same course point as the first while it plays.
- **The course line.** Start to finish with a mark for each camera and both racers' positions at the same race time; drag it to move both videos.
- **The gap**, live and large, and a speed and gap chart along the course with stretches without footage shaded.
- **Where the race was won**: who leads at the end, the sections where most time changed hands and the speed behind it, and where the estimate is less certain.
- **Results files** per racer: `athlete, time_utc, run_elapsed_s, distance_m, speed_kmh`, plus `confidence`, `source` (measured or estimated) and `time_video_tc` (the raw audio timecode).
- Light and dark themes, keyboard support, phone layout.

## When an input is missing

| Missing | What Kineticus does |
|---|---|
| Course length | Estimates it from the median run time at a typical Downhill average of 90 km/h, and labels every distance as estimated. |
| Start and finish heights | Assumes a typical Downhill gradient of 26%, and says speeds between cameras are less certain. |
| Timecode on a video | Flags that video and leaves it out; if no video has timecode, it explains that race cameras' audio timecode is needed. |
| A steady camera | Flags shaky footage per camera and says estimates there are less certain. |
| Claude (switched off, offline, or the monthly AI budget reached) | Finds the racer from motion instead (the patch that does not move with the background) and says so on screen. |
| Camera distances | Estimated from the race times; enter them under Advanced if you know them to about 10 m. |
| GPS | Nothing; GPS is optional, only used to check the clock and the accuracy. |

## How Claude and Cloudflare are used

- The whole analysis runs in the browser; videos are never uploaded.
- With AI on (the default), four still frames per video, 640 pixels wide, go to `POST /api/identify`, a Cloudflare Pages Function. It calls Claude (`claude-opus-5-5`, structured output) to box the racer, and returns the boxes. The API key is a Pages secret.
- Spending is capped twice: the Anthropic workspace behind the key has a 50 USD monthly limit, and the Function keeps its own counter in Workers KV that reserves the worst-case cost before each call and settles the real cost after, with per-connection and per-minute ceilings. A typical video costs about 0.012 USD.
- The Function accepts only the site's own origin and JSON requests.
- The tracking, camera motion, timecode and race analysis are plain JavaScript in Web Workers, so moving the AI step to Cloudflare Workers AI later is a change to one Function.

## Approach

1. **Timecode.** Each video's left audio channel carries SMPTE linear timecode at 25 frames per second. A biphase-mark decoder written for this project reads it and fits media time to timecode with sub-millisecond residuals.
2. **Camera motion.** Corner features are tracked between frames (pyramidal Lucas-Kanade) and a similarity transform is fitted with RANSAC: pan, tilt, roll and zoom. It uses 1,000 seeded RANSAC draws, enough to converge, so the same videos always give the same answer.
3. **Camera passages.** A camera pans fastest when the racer passes closest to it, and every racer passes that same spot, so each camera gives a shared course point with an exact time. Pan peaks are grouped across racers by their fraction of the run; the group most racers share wins (near-ties go to the tighter group, then the stronger pan), which rejects whip-pans to find the racer.
4. **Start and finish.** The highest camera holds on the start until the push-off; the run start is a fixed lag after its first pan, cross-checked against its passage. The finish is a fixed lag after the lowest camera's video ends. Both lags were measured on the training racers.
5. **Placing the shared points.** A gravity and drag model built from the course length and vertical drop gives speeds at the passages, normalised by each racer's own average speed; the points are solved by least squares so every racer's segment lengths agree, with the course length fixed as the last point.
6. **Curves.** Each racer's distance over time is a monotone cubic curve through their own passage times. Speed is its derivative. Racers are compared at equal distance, never at equal time.
7. **Following the racer.** In the stretch where a camera follows someone, four keyframes go to Claude. From each confident box (0.6 or more), a median-flow tracker follows the racer frame by frame: a grid of points tracked forward and back, the median shift and scale of the points that agree, with the racer's appearance as a check. A box that starts moving exactly with the background is rejected, so gate poles and fence posts are not mistaken for the racer; through a short occlusion the box coasts and is found again only where the patch moves like the racer. Stretches before each keyframe are filled by tracking backward from it.
8. **The path.** Every past foot position is kept in the first frame's coordinates and mapped into the current frame through the camera motion, so the line stays on the snow while the camera pans.

## Accuracy against GPS

Scored with the organizers' GPS on Beaver Creek training run 2 (December 3, 2025), joining each results row to GPS at the same time. Video only; GPS was used for calibration and scoring, never as an input. Numbers are for the shipped code, whose camera-motion fit has converged: it gives the same answer every time, whatever its random seed.

| Racers | Role | Speed error | Distance error | Run time error | Time error at equal distance |
|---|---|---|---|---|---|
| ADRSEJ, ERIARV, RYACOC | calibration | 6.5 km/h | 12 m | 0.07 s | 0.47 s |
| KYLNEG, RIVRAD, SAMMOR | first holdout | 9.9 km/h | 22 m | 0.19 s | 0.84 s |
| ALEKIL, BRYBEN, FREMOL | final holdout | 7.5 km/h | 15 m | 0.20 s | 0.60 s |
| All nine | | 8.0 km/h | 16 m | 0.15 s | 0.64 s |

Errors are mean absolute errors over every row of every run, at 10 rows per second. All nine GPS racers were analysed together, as a coach would use the tool. The first holdout exposed two failure modes (an operator who pans before the push-off, and a camera with two pan peaks), which were fixed with structural rules rather than refitted constants; because those fixes were found on it, it is not fully independent. The method was then frozen (git tag `method-freeze-20261201`) before the final holdout was downloaded.

The final holdout was first scored once with the frozen method on December 1, giving 6.6 km/h, 14 m and 0.20 s. That run used a camera-motion fit with 200 random draws, and its answer depended on the draw: one camera sees the racers pass twice, about 190 m apart, and which passage it used flipped from run to run, moving the shared course points for everyone. Over four different draws the final holdout ranged from 6.6 to 7.5 km/h. With 1,000 draws the fit converges and every seed gives the same answer, 7.5 km/h, which is the figure above; the 6.6 was a favourable draw, not a better method.

What we tried after the freeze, choosing only on the calibration and first-holdout racers: a passage rule that keeps that camera's choice fixed (better on those six racers, worse on the final holdout, so not shipped); using every tight passage as a course point; a speed curve shaped by the gravity and drag model; and speed measured from the tracked racer's size and motion at each camera. None lowered the error. The remaining error comes from where each camera sits on the course (up to about 35 m off), which passage times alone cannot pin down.

Calibrated values: the timecode offset, the start and finish lags, the starting speed, and one shape parameter of the gravity and drag model.

## If you know where the cameras are

Under Advanced you can enter each camera's distance from the start, for example from the course map or a GPS watch. Kineticus then uses those distances instead of estimating them, which is where most of its remaining error comes from. On the six calibration and first-holdout racers, exact camera distances lower the speed error from 8.2 to 6.2 km/h, and distances known to about 10 m give 6.6 km/h. Distances off by 25 m make it much worse (14 km/h), so leave the field empty if unsure. The Beaver Creek accuracy above does not use this: it is video only.

## Timecode clock

On the Beaver Creek videos the audio timecode runs 37 seconds ahead of the organizers' GPS clock: exactly the difference between TAI and UTC, so the timecode generator was most likely set to TAI. With the offset, every racer's lowest-camera video ends 0.3 to 0.8 s after their GPS finish and each camera's passage lands at the same course distance for every racer; without it, none of that holds. `time_utc` is the timecode minus this offset (37 s by default, editable under Advanced); the raw timecode stays in `time_video_tc`. Add your own racers' GPS files (optional) and Kineticus measures the offset; on Beaver Creek it measures 37.01 s starting from no assumption.

## Known limitations

- Between camera passages, speed comes from the course-level model, so short local changes (a turn, a jump landing) are smoothed out.
- A camera that never shows the racer passing close loses its point.
- The model was calibrated on one course; a very different profile may need recalibration.
- Processing needs Chrome or Edge with WebCodecs.
- The path is drawn only where the racer is visible; behind trees or safety nets it fades and resumes.

## Repository

- `site/`: the deployed page and its modules (`site/lib/`: timecode, camera motion, analysis, tracking, path drawing, results, coaching summary).
- `functions/api/identify.js`: the Pages Function that asks Claude where the racer is, with the spending guard.
- `tests/`: unit tests (`npm test`) and headless-browser checks on real videos.
- `lab/`: the offline Python prototypes used to develop and score the method. Organizer footage and GPS are not included.
- `BRANDING.md`: sources and rules for the Knight AI+AV, Cloudflare and U.S. Ski & Snowboard names and marks.
