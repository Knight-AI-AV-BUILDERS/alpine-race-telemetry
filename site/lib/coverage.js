// A longer interval between decoded pictures is a break in usable video, even with continuous LTC.
export const MAX_PICTURE_STEP_S = 0.35;

// Guard small moving subjects as well as the scene as a whole. An anchor comparison
// prevents a series of individually small changes from hiding slow movement.
function samePicture(a, b, width) {
  const changedLimit = Math.max(1, a.length / (4 * 300));
  let changed = 0;
  for (let y = 0; y < a.length; y += width * 4) {
    let strongRun = 0;
    for (let i = y; i < y + width * 4; i += 4) {
      const delta = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
      strongRun = delta > 10 ? strongRun + 1 : 0;
      if (delta > 20 || strongRun === 4 || (delta > 4 && ++changed > changedLimit)) return false;
    }
  }
  return true;
}

export function watchFrozenPictures() {
  let anchor = null, anchorAt = 0, widthAtAnchor = 0, last = 0;
  const closed = (end) => last - anchorAt > MAX_PICTURE_STEP_S ? [anchorAt, end] : null;
  return {
    observe(t, rgba, width) {
      const continuous = t - last <= MAX_PICTURE_STEP_S;
      const matchingSize = anchor && widthAtAnchor === width && anchor.length === rgba.length;
      if (continuous && matchingSize && samePicture(anchor, rgba, width)) {
        last = t;
        return null;
      }
      const gap = closed(continuous ? t : last);
      anchor = rgba;
      anchorAt = last = t;
      widthAtAnchor = width;
      return gap;
    },
    finish: () => closed(last),
  };
}

export function joinPictureGaps(gaps) {
  const merged = [];
  for (const [from, to] of [...gaps].sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  return merged;
}

export function surveySpans({ series, pictureGaps = [] }) {
  if (!series.length) return [];
  const end = series.at(-1).t, spans = [];
  let start = series[0].t;
  for (const [before, after] of pictureGaps) {
    if (after <= start) continue;
    if (before >= end) break;
    if (before > start) spans.push([start, before]);
    start = after;
  }
  if (end > start) spans.push([start, end]);
  return spans;
}
