// Decode encoded frames with WebCodecs and estimate camera motion (runs in a worker or the page).
import { grayFromRGBA, pyramid, cameraMotion, seededRng } from './flow.js';
import { MAX_PICTURE_STEP_S, joinPictureGaps, watchFrozenPictures } from './coverage.js';

export async function surveyDemuxed(d, { width = 480, stride = 2, seed = 0, iters = 1000, onProgress } = {}) {   // 1,000 RANSAC draws: converged, so the seed no longer matters
  const canvas = new OffscreenCanvas(width, Math.round((width * 9) / 16));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const series = [], pictureGaps = [];
  const frozen = watchFrozenPictures();
  let prev = null, lastPicture = null, n = 0, count = 0, err = null;
  const handle = (frame) => {
    const t = frame.timestamp / 1e6;
    if (t < d.start || t >= d.end) { frame.close(); return; }
    if (lastPicture !== null && t - lastPicture > MAX_PICTURE_STEP_S) {
      pictureGaps.push([lastPicture, t]);
      prev = null;
    }
    lastPicture = t;
    const keep = n++ % stride === 0;
    if (!keep) { frame.close(); return; }
    const h = Math.round((frame.displayHeight * width) / frame.displayWidth);
    if (canvas.height !== h) canvas.height = h;
    ctx.drawImage(frame, 0, 0, width, h);
    frame.close();
    const pixels = ctx.getImageData(0, 0, width, h).data;
    const freeze = frozen.observe(t, pixels, width);
    if (freeze) {
      pictureGaps.push(freeze);
      prev = null;
    }
    const pyr = pyramid(grayFromRGBA(pixels, width, h));
    if (prev) {
      const r = cameraMotion(prev, pyr, { rng: seededRng(n + seed), iters });   // seed: 0 in the app; tests vary it
      series.push({ t, M: r ? r.M : null, inliers: r ? r.inliers : 0 });
    } else if (n > 1) series.push({ t, M: null, inliers: 0 });
    prev = pyr;
    if (onProgress && ++count % 25 === 0) onProgress(t);
  };
  const decoder = new VideoDecoder({ output: handle, error: (e) => { err = e; } });
  try {
    decoder.configure({ ...d.config, optimizeForLatency: false });
    for (const c of d.chunks) {
      while (decoder.decodeQueueSize > 30 && !err) await new Promise((r) => setTimeout(r, 1));
      if (err) throw err;
      decoder.decode(new EncodedVideoChunk({ type: c.key ? 'key' : 'delta', timestamp: c.ts, duration: c.dur, data: c.data }));
    }
    await decoder.flush();
    if (err) throw err;
  } finally {
    if (decoder.state !== 'closed') decoder.close();
  }
  const trailingFreeze = frozen.finish();
  if (trailingFreeze) pictureGaps.push(trailingFreeze);
  return { width, series, pictureGaps: joinPictureGaps(pictureGaps) };
}
