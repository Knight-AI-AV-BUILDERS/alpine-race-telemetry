# Alpine Race Telemetry — design pass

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
