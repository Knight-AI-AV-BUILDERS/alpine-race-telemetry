// A longer interval between decoded pictures is a break in usable video, even with continuous LTC.
export const MAX_PICTURE_STEP_S = 0.35;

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
