// Reading coaches' clips in the browser: timecode from the audio, camera motion from the video.
// Needs the global MP4Box (mp4box.js, loaded by the page) and WebCodecs (Chrome, Edge).
import { clipClock } from './ltc.js';
import { surveyDemuxed } from './survey-core.js';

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

// Demux on the main thread (mp4box is a classic script): decoder config plus encoded frames.
export async function demux(file) {
  const buf = await file.arrayBuffer();
  buf.fileStart = 0;
  const mp4 = MP4Box.createFile();
  const samples = [];
  let info;
  await new Promise((resolve, reject) => {
    mp4.onError = reject;
    mp4.onReady = (i) => {
      info = i;
      mp4.setExtractionOptions(i.videoTracks[0].id, null, { nbSamples: Infinity });
      mp4.start();
    };
    mp4.onSamples = (id, user, s) => { samples.push(...s); };
    mp4.appendBuffer(buf);
    mp4.flush();
    resolve();
  });
  const tr = info.videoTracks[0];
  const chunks = samples.map((s) => ({ key: s.is_sync, ts: (1e6 * s.cts) / s.timescale, dur: (1e6 * s.duration) / s.timescale,
    data: s.data.buffer.slice(s.data.byteOffset, s.data.byteOffset + s.data.byteLength) }));
  return { config: { codec: tr.codec, codedWidth: tr.video.width, codedHeight: tr.video.height, description: decoderDescription(mp4, tr.id) },
    chunks, frames: samples.length, fps: samples.length / (tr.duration / tr.timescale) };
}

// Camera motion series [{ t, M, inliers }] at analysis width, in a Web Worker when possible.
export async function surveyClip(file, { width = 480, stride = 2, seed = 0, iters = 1000, onProgress } = {}) {
  const d = await demux(file);
  const meta = { width: d.config.codedWidth, height: d.config.codedHeight, frames: d.frames, fps: d.fps };
  if (typeof Worker === 'undefined') return { ...meta, ...(await surveyDemuxed(d, { width, stride, seed, iters, onProgress })) };
  const worker = new Worker(new URL('./survey-worker.js', import.meta.url), { type: 'module' });
  try {
    return await new Promise((resolve, reject) => {
      worker.onmessage = (e) => {
        if (e.data.progress !== undefined) { if (onProgress) onProgress(e.data.progress); }
        else if (e.data.error) reject(new Error(e.data.error));
        else resolve({ ...meta, ...e.data.result });
      };
      worker.onerror = (e) => reject(new Error(e.message || 'survey worker failed'));
      worker.postMessage({ demuxed: d, width, stride, seed, iters }, d.chunks.map((c) => c.data));
    });
  } finally { worker.terminate(); }
}
