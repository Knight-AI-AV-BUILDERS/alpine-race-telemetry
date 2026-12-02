# Alpine Race Telemetry — design pass

## Public preview pass

Keep the original scene, timeline and evidence model. The memorable element is the snow-blue instrument view, not a new landing-page hero. Use the existing midnight, instrument blue, snow, ice, gain and loss tokens; reserve monospace for measurements and use the system sans for explanation. Keep controls directly beneath the scene, align the run notebook to its top edge, and move the notebook below on narrow screens. Make simulation provenance persistent and separate from changing frame status. Add a purposeful gap shortcut and actionable import/decode states. Avoid extra decorative cards, inflated performance claims, external fonts or public media assets.

Review: the original dark dashboard could read as a generic data grid. The revision keeps one continuous instrument, lightens the snow scene's surrounding frame, strengthens the transport hierarchy and gives the notebook quieter rules. The added copy explains evidence and limits at the place where the viewer needs them.

**Direction:** a race engineer’s instrument plate on top of a short downhill shot. The scene is the hero. Tracking geometry, current measurements and uncertainty belong in the view; the right rail is a quiet coaching readout.

- **Palette:** midnight `#071420`, instrument blue `#102539`, snow `#e4f4ff`, ice `#82deff`, gain `#77efc3`, loss `#ff997f`.
- **Type:** Bahnschrift/system sans for headings and controls; Consolas/monospace with tabular figures for timing.
- **Layout:** left-aligned title and discipline controls, a wide stage with pinned speed/time/delta instruments, a continuous scrubber and two synchronized strips, then the evidence and coaching readout. The rail moves below the stage on a phone.

```
 ALPINE / Race telemetry                         Downhill  Super-G
 ┌────────────────────── scene ──────────────────────┬── coaching ──┐
 │                      ○ skier                      │  gain / loss │
 │     speed                 elapsed       vs ref    │  evidence    │
 ├────────────── scrubber / transport ────────────────┤              │
 │     speed trace       │ frame cursor              │  annotate    │
 │     time delta        │                           │  load clip   │
 └───────────────────────────────────────────────────┴──────────────┘
```

The first pass could have become a grid of interchangeable cards. The revised layout keeps the shot and its analysis in one continuous surface. Gate-like brackets, the skier trail, and matching section marks have specific analytical jobs. Only the decorative scrubber afterimage blurs. Data and selected-frame pixels resolve immediately to the same index. Missing evidence stays visible as a gap, with words as well as color distinguishing gained and lost time.
