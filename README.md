# Kineticus: AI Telemetry

Estimate speed, distance and time gained or lost from coaches' race video. Enter the course length and endpoint elevations, add timecoded footage, and compare two racers at the same estimated point on the course. Kineticus exports 10 Hz results wherever the videos cover a reconstructed run.

Built for the Cloudflare x U.S. Ski & Snowboard Challenge (Alpine Race Telemetry) by Knight AI+AV. It is a coaching estimate, not official timing, and not an official product of Cloudflare or U.S. Ski & Snowboard.

Live: https://alpine-race-telemetry.pages.dev (Cloudflare Pages, with a Pages Function for the AI step).

## Samples

[`samples/`](samples/) holds what Kineticus produced from the Beaver Creek videos: a results file for each of the nine racers with organizer GPS (`<CODE>_results.csv`), and `kineticus-demo.mp4`, a three-minute film of the tool from first visit to two racers compared, with their lines drawn on the snow, every stat for each run and clip, and how Kineticus works. The film contains the organizers' footage. `SHA256SUMS.txt` lists the file hashes.

## Run it on new video

1. Open the site in a current desktop Chrome or Edge (WebCodecs is required).
2. Enter the course length, start altitude and finish altitude. Exact camera distances and GPS are optional and can stay empty for judging.
3. Add original MP4, MOV or WebM clips with 25 fps LTC on the left audio channel. WebM requires one video track and one continuous Opus audio track. Videos with organizer names such as `ADRSEJ_251203_BEAVERCREEK_DH_GJNKJ2_POS2.MP4` are assigned automatically. For other names, open **Clip assignments** and enter a racer and camera number. Use camera 1 for the start and camera 8 for the finish. If the course has a different camera layout, set **Finish camera number** under **Advanced** to the camera that recorded the finish.
4. For new organizer footage, the default follows the starter pack's UTC specification. Choose **Known offset** if your event clock differs, or **Unknown** to leave UTC blank. The Beaver Creek files use their own 37-second correction. Select **Analyse the race**.
5. Pick two racers, press play or scrub to a course point. The video overlay shows estimated speed and elapsed time, the chart shows both speeds and the running gap, and the coaching summary highlights supported sections. Per-racer CSVs and applied assumptions are under **For judges and analysts**.

Kineticus checks organizer filenames for dated event conflicts within each racer. Separate clips from different events or correct the racer assignment in Clip assignments.

Enter a distance in **Course point** or choose a split under **Stats** to review both racers at that point. When the course line has focus, the arrow keys move one metre at a time.

Use **Watch the demo** for the recorded run, or **Use Beaver Creek demo** to process the published clips with the local tracker and no AI calls.

## What a coach sees

- **Their lines on the snow.** The optional vision step suggests where to find the racer. The tracker draws a path where it has a usable track. Speed and elapsed overlays also work when the race model has a result and the subject track is unavailable.
- **Side by side at the same point on the course.** The second racer's video is held at the same course point as the first while it plays.
- **The course line.** Start to finish with a mark for each camera and both racers' positions at the same race time; drag it to move both videos.
- **The gap**, live and large, and a speed and gap chart along the course with stretches without footage shaded.
- **Where the race was won**: who leads at the end, the sections where most time changed hands and the speed behind it, and where the estimate is less certain.
- **Results files** contain `athlete, time_utc, run_elapsed_s, distance_m, speed_kmh`, plus `confidence`, `source` and `time_video_tc`. Confidence is a heuristic about the model's evidence. Speed and distance are estimates throughout.
- **Theme** follows your system initially. Light and Dark stay selected on this browser until you switch back to System.

## When an input is missing

| Missing | What Kineticus does |
|---|---|
| Course length | Estimates it from the median run time at a typical Downhill average of 90 km/h, and labels every distance as estimated. |
| Start and finish heights | Assumes a typical Downhill gradient of 26%, and says speeds between cameras are less certain. |
| Timecode on a video | Keeps it available for local preview when the browser can play it. Race alignment excludes that clip. |
| UTC basis for the audio | Unknown leaves UTC blank. Relative timing still requires all contributing cameras to share the same clock. |
| Start or finish footage | The racer needs a usable start and finish clip to export run telemetry. Other racers in the same batch can still finish. |
| Unsupported container or codec | Browser-decodable clips can be previewed. To calculate telemetry, use a continuous H.264 MP4 export with the original LTC audio preserved. |
| Gaps in WebM audio timing | Preview the clip or export a continuous version with the original left-channel LTC. WebM telemetry uses only picture that overlaps usable timecode. |
| A steady camera | Flags shaky footage per camera and says estimates there are less certain. |
| Claude (switched off, offline, or the monthly AI budget reached) | Finds the racer from motion instead (the patch that does not move with the background) and says so on screen. |
| Camera distances | Estimated from the race times; enter them under Advanced if you know them to about 10 m. |
| GPS | Nothing; GPS is optional, only used to check the clock and the accuracy. |

## How Claude and Cloudflare are used

- The whole analysis runs in the browser; videos are never uploaded.
- With AI on for your footage, selected still frames go to `POST /api/identify`, a Cloudflare Pages Function. The vision model suggests boxes for the tracker. The API key is a Pages secret.
- The provider workspace has a 50 USD monthly hard limit. The Function also accounts for estimated cost in Workers KV and applies per-connection and per-minute ceilings.
- The Function accepts only the site's own origin and JSON requests.
- The tracking, camera motion, timecode and race analysis are plain JavaScript in Web Workers, so moving the AI step to Cloudflare Workers AI later is a change to one Function.

## Approach

1. **Timecode.** Each video's left audio channel carries SMPTE linear timecode at 25 frames per second. A biphase-mark decoder written for this project reads it and fits media time to timecode with sub-millisecond residuals.
2. **Camera motion.** Corner features are tracked between frames (pyramidal Lucas-Kanade) and a similarity transform is fitted with RANSAC: pan, tilt, roll and zoom. It uses 1,000 seeded RANSAC draws, enough to converge, so the same videos always give the same answer.
3. **Camera passages.** A camera pans fastest when the racer passes closest to it, and every racer passes that same spot, so each camera gives a shared course point with an exact time. Pan peaks are grouped across racers by their fraction of the run; the group most racers share wins (near-ties go to the tighter group, then the stronger pan), which rejects whip-pans to find the racer.
4. **Start and finish.** The highest camera holds on the start until the push-off; the run start is a fixed lag after its first pan, cross-checked against its passage. The finish is a fixed lag after the lowest camera's video ends. Both lags were measured on the training racers.
5. **Placing the shared points.** A gravity and drag model built from the course length and vertical drop gives speeds at the passages, normalised by each racer's own average speed; the points are solved by least squares so every racer's segment lengths agree, with the course length fixed as the last point.
6. **Curves.** Each racer's distance over time is a monotone cubic curve through their own passage times. Speed is its derivative. Racers are compared at equal distance, never at equal time.
7. **Following the racer.** When AI is on, up to eight keyframes per request go to Claude to locate the skier. A second request can check gaps in the track. The local tracker uses motion and appearance to follow a proposed box, with short gaps shown as faint interpolated paths. The identity marker appears only between accepted AI keyframes in the same uninterrupted footage. Check the video when a path crosses a net, follows another person or continues after the skier leaves view.
8. **The path.** Every past foot position is kept in the first frame's coordinates and mapped into the current frame through the camera motion, so the line stays on the snow while the camera pans.

## Accuracy against GPS

Scored with the organizers' GPS on Beaver Creek training run 2 (December 3, 2025), joining each results row to GPS at the same time. GPS was used for calibration and scoring. The original public sample files use the converged submission baseline below.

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

### Kineticus 0.2.0 replay

The same two cached camera-motion draws and GPS splits were replayed after mapping each clip to its presentation timestamps, re-decoding LTC and excluding one first-holdout clip whose LTC ended before most of its video. Neighbouring cameras covered the missing clip's stretch. No model constants were tuned on the final holdout.

| Split | Version | Speed MAE | Distance MAE | Run-elapsed MAE | Equal-distance time MAE | GPS-matched coverage |
|---|---|---|---|---|---|---|
| Calibration | Baseline | 6.48 km/h | 12.12 m | 0.07 s | 0.47 s | 283.3 s |
| Calibration | 0.2.0 | 6.35 km/h | 11.53 m | 0.07 s | 0.45 s | 283.2 s |
| First holdout | Baseline | 9.92 km/h | 21.52 m | 0.19 s | 0.84 s | 288.9 s |
| First holdout | 0.2.0 | 9.66 km/h | 21.37 m | 0.21 s | 0.84 s | 288.9 s |
| Final holdout | Baseline | 7.49 km/h | 15.34 m | 0.20 s | 0.60 s | 283.0 s |
| Final holdout | 0.2.0 | 7.27 km/h | 14.61 m | 0.21 s | 0.58 s | 282.9 s |

Each draw exported 2,836 rows for the final three racers in both versions. Mean elapsed-time error rose by about 0.01 s on that split. These results characterize the cached Beaver Creek replay. New courses and camera layouts still need independent evaluation. The offline scoring entry point is `lab/tune.py --final --draws <surveys>` with the organizers' GPS CSVs available locally. The submitted sample film and CSVs remain available in [Samples](#samples).

## If you know where the cameras are

You can enter measured camera distances under Advanced. Kineticus checks that each distance agrees with a single video course point to within 2% of the course length. It keeps the video estimate when a distance conflicts or there is no matching point. Accepted distances adjust the spacing of the neighbouring estimates. Check the results notice to see which entries need review. The video-only benchmark uses course length and endpoint heights.

## Timecode clock

Beaver Creek audio timecode is 37 seconds ahead of the GPS clock. The offset matches TAI minus UTC. Kineticus applies that correction for the demo and when the entire batch uses the matching organizer filenames. Pick **Beaver Creek demo offset** for renamed Beaver Creek footage. For other organizer footage, the app follows the starter pack's UTC clock specification. The CSV retains the raw audio time-of-day value in `time_video_tc`.

Auto leaves UTC blank when recognized Beaver Creek filenames are mixed with other clips. If the clips share a confirmed clock, choose its known offset. If the clocks differ, run the groups separately.

Optional GPS checks use the selected clock. The recorded GPS start and finish both need to be within two seconds of the video estimates for that athlete before their GPS can refine the offset. With Unknown selected, the CSV leaves UTC blank.

## Known limitations

- Between camera passages, speed comes from the course-level model, so short local changes (a turn, a jump landing) are smoothed out.
- A camera that sees a racer twice can produce two plausible passage times. The app flags competing passages and lowers confidence nearby. Camera spacing and section speeds can still move materially.
- The start and finish detector uses video cues calibrated at Beaver Creek. A clip that starts late, ends early, or has a camera operator who pans at a different time can shift those estimates.
- The audio clock can stay accurate when picture frames are dropped. Widely spaced frames near a timing cue lower confidence in nearby estimates. Use an original export with more frames if available.
- Playback and CSV coverage skip gaps of more than 0.35 seconds between decoded pictures. If another camera covers the same time, its footage can fill the gap.
- A near-identical picture held for more than 0.35 seconds is also treated as a possible freeze. Fine detail or very faint movement can fall below the detector's resolution.
- The estimated speed curve can miss brief peaks between camera passages.
- GPS accuracy has been evaluated on one course and one training session. The final holdout is three athletes from that session, with 24 clips. Accuracy on another race or slope profile remains unmeasured.
- Processing needs desktop Chrome or Edge with WebCodecs and codecs the device can decode. The supported LTC is continuous 25 fps left-channel audio, independent of the video frame rate. Per-camera clock offsets, complex edits and unsupported codecs require a synchronized source export.
- WebM playback support depends on the browser codec. VP8 and VP9 with Opus were tested. A single intact Opus track is required for WebM telemetry, and missing audio packets cause the clip to be skipped.

## Repository

- `site/`: the deployed page and its modules (`site/lib/`: timecode, camera motion, analysis, tracking, path drawing, results, coaching summary).
- `functions/api/identify.js`: the Pages Function that asks Claude where the racer is, with the spending guard.
- `tests/`: unit tests (`npm test`) and headless-browser checks on real videos.
- To reproduce the synthetic timing fixtures, run `node tests/browser/run-webm-clock.mjs <output-directory>` with Chrome, FFmpeg and Playwright installed. Use `FFMPEG_PATH` and `PLAYWRIGHT_CORE` to point to local installations when needed.
- `site/vendor/`: locally served WebM demuxer built with `npm run build:webm`. The bundled Mediabunny code is covered by the included MPL-2.0 license. [Exact Mediabunny source package](https://registry.npmjs.org/mediabunny/-/mediabunny-1.66.5.tgz)
- `lab/`: the offline Python prototypes used to develop and score the method. Organizer footage and GPS are not included.
- `BRANDING.md`: sources and rules for the Knight AI+AV, Cloudflare and U.S. Ski & Snowboard names and marks.
