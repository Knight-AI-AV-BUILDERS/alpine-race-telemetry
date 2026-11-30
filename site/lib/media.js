// Reading coaches' clips in the browser: timecode from the audio, camera motion from the video.
// Needs the global MP4Box (mp4box.js, loaded by the page) and WebCodecs (Chrome, Edge).
import { clipClock } from './ltc.js';
import { grayFromRGBA, pyramid, cameraMotion } from './flow.js';

export function parseClipName(name) {
  // ATHLETE_DATE_VENUE_EVENT_CODE_POSn.mp4, e.g. ADRSEJ_251203_BEAVERCREEK_DH_GJNKJ2_POS2.MP4
  const m = /^([A-Za-z]{3,8})_[A-Za-z0-9_-]*_POS(\d{1,2})\.(mp4|mov)$/i.exec(name);
  return m ? { athlete: m[1].toUpperCase(), pos: Number(m[2]) } : null;
}

export async function readTimecode(file) {
  const buf = await file.arrayBuffer();
  const ctx = new OfflineAudioContext(1, 1, 48000);
  const audio = await ctx.decodeAudioData(buf);
  // decodeAudioData resamples to the context rate; LTC survives resampling
  return clipClock(audio.getChannelData(0), audio.sampleRate, 0);
}

function decoderDescription(mp4, trackId) {
  const trak = mp4.getTrackById(trackId);
  for (const entry of trak.mdia.minf.stbl.stsd.entries) {
    const box = entry.avcC || entry.hvcC || entry.vpcC || entry.av1C;
    if (box) {
      const DS = globalThis.DataStream || MP4Box.DataStream;
      const stream = new DS(undefined, 0, DS.BIG_ENDIAN);
      box.write(stream);
      return new Uint8Array(stream.buffer, 8);
    }
  }
  return undefined;
}

// Calls onFrame(timeSeconds, VideoFrame) for every decoded frame; the callback must close the frame.
export async function decodeVideo(file, onFrame, { stride = 1 } = {}) {
  const buf = await file.arrayBuffer();
  buf.fileStart = 0;
  const mp4 = MP4Box.createFile();
  const samples = [];
  let info;
  await new Promise((resolve, reject) => {
    mp4.onError = reject;
    mp4.onReady = (i) => {
      info = i;
      const tr = i.videoTracks[0];
      mp4.setExtractionOptions(tr.id, null, { nbSamples: Infinity });
      mp4.start();
    };
    mp4.onSamples = (id, user, s) => { samples.push(...s); };
    mp4.appendBuffer(buf);
    mp4.flush();
    resolve();
  });
  const tr = info.videoTracks[0];
  let n = 0, err = null;
  const decoder = new VideoDecoder({
    output: (frame) => {
      const keep = n++ % stride === 0;
      if (keep) onFrame(frame.timestamp / 1e6, frame); else frame.close();
    },
    error: (e) => { err = e; },
  });
  decoder.configure({ codec: tr.codec, codedWidth: tr.video.width, codedHeight: tr.video.height,
    description: decoderDescription(mp4, tr.id), optimizeForLatency: false });
  for (const s of samples) {
    while (decoder.decodeQueueSize > 30) await new Promise((r) => setTimeout(r, 1));
    decoder.decode(new EncodedVideoChunk({ type: s.is_sync ? 'key' : 'delta',
      timestamp: (1e6 * s.cts) / s.timescale, duration: (1e6 * s.duration) / s.timescale, data: s.data }));
    if (err) throw err;
  }
  await decoder.flush();
  decoder.close();
  return { width: tr.video.width, height: tr.video.height, frames: samples.length,
    fps: samples.length / (tr.duration / tr.timescale) };
}

// Camera motion series at analysis width: [{ t, M:[6], inliers }]
export async function surveyClip(file, { width = 480, stride = 2, onProgress } = {}) {
  const canvas = new OffscreenCanvas(width, Math.round((width * 9) / 16));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const out = [];
  let prev = null, count = 0;
  const meta = await decodeVideo(file, (t, frame) => {
    const h = Math.round((frame.displayHeight * width) / frame.displayWidth);
    if (canvas.height !== h) canvas.height = h;
    ctx.drawImage(frame, 0, 0, width, h);
    frame.close();
    const pyr = pyramid(grayFromRGBA(ctx.getImageData(0, 0, width, h).data, width, h));
    if (prev) {
      const r = cameraMotion(prev, pyr);
      out.push({ t, M: r ? r.M : null, inliers: r ? r.inliers : 0 });
    }
    prev = pyr;
    if (onProgress && ++count % 25 === 0) onProgress(t);
  }, { stride });
  return { ...meta, width, series: out };
}
