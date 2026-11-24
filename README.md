# Alpine Race Telemetry

Private source handoff for a reusable, local-first alpine video review prototype.

Open `site/index.html` to explore two **simulated** 15-second sequences: Downhill and Super-G. The vector scenes, subject tracks, speed values, reference times and coaching comparisons are fictional interface fixtures. They are not athlete measurements or interpolated race footage. A 240-tick presentation grid is available for inspection; it is not evidence of 240 fps video or display performance.

## Source handoff status

This import preserves the existing prototype's browser and model source. No footage, evidence files, private research links, credentials, environment files, machine-specific validation scripts or deployment state are included. Successful runtime validation is not claimed by this initial import. Public deployment and challenge submission are separate steps.

The viewer has no third-party JavaScript, analytics or network requests in its source. Frame-bundle files selected by the user are read locally. Do not include a user's footage or annotations in a public build.

## Quick start

Use a current desktop browser to open `site/index.html`. Play a sequence, switch discipline, scrub or step frames. The same scene remains available for inspection when playback ends. Only the decorative scrubber trail uses a blur filter.

The `demo/public-preview` branch prepares a more legible static preview, explicit simulation provenance, an example tracking gap, local-file loading and decode-retry states, and a missing-page view. Publish only the six allowlisted files inside `site/`; no compilation or dependency installation is required. Public deployment is held for copy review and runtime validation. The repository root, documentation, tests, media helper and user-selected bundles are not public deployment assets.

The dependency-free model controls can be run with an existing Node.js installation:

```sh
node --test tests/model.test.cjs
```

`tools/verify-demo.mjs` is a separate, explicitly headless UI control for the preview. It uses existing Playwright and browser installations supplied by environment variables, writes screenshots to a new private evidence folder, and uses only generated fixtures. It checks both simulations, a phone viewport, malformed-manifest handling, a controlled decoding failure and retry, and blank unmeasured values. Run it only after the host's memory/resource admission rules allow it. Its presence is not a claim that it has passed.

## Reuse with authorized footage

The optional Python helper requires an existing environment with PyAV and Pillow for extraction, OpenCV and NumPy for tracking proposals, and imageio-ffmpeg for the optical-flow baseline. It does not install or download dependencies, models or footage.

```sh
python tools/media.py probe path/to/source.mp4
python tools/media.py extract path/to/source.mp4 --seconds 12 --discipline DH --title 'Downhill / Selected shot' --out local-data/downhill
```

Select the generated folder in **Open frame bundle**. Each image retains its original presentation timestamp. Pause on an original frame, name the continuous shot and mark the subject. Use a new shot label after a cut and mark gaps during occlusion. Export annotations to keep them with their matching frame files.

Reference comparison needs at least two equivalent visible landmarks with reference elapsed times and written evidence. Opponent telemetry is not required. Delta between landmarks assumes proportional progress and is an estimate, not a reconstructed physical track. Missing speed or comparison evidence stays blank. Speed needs a visible reading or defensible calibration; moving-camera pixel displacement is not km/h.

An optional, separately rendered expanded clip can be attached after alignment review. Original pixels remain authoritative at coincident timestamps. Intermediate images are labeled **Synthesized pixels**. The basic optical-flow and tracking helpers are proposals requiring human review, not validated athlete tracking or reconstruction systems. Do not synthesize across camera cuts.

## Limits

Short, silent local image bundles only. No opponent-data feed, automatic OCR, automatic scene detection, cloud processing or accuracy guarantee. Device refresh rate limits full-speed presentation. Native, large-text, accessibility and real-race acceptance are not established by the source handoff. Local imports are intended for desktop Chromium browsers with directory selection support.

The media helper includes `probe`, `extract`, `interpolate`, `track` and `speed` subcommands. Use `--help` to see explicit inputs and bounds. Keep source media and generated output outside version control.
