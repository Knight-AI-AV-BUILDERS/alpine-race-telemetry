// Reading coaches' clips in the browser: timecode from the audio, camera motion from the video.
// MP4/MOV uses MP4Box. WebM uses a separate, locally served demuxer.
import { clipClock } from './ltc.js';
import { surveyDemuxed } from './survey-core.js';

export function parseClipName(name) {
  // ATHLETE_DATE_VENUE_EVENT_CODE_POSn.mp4, e.g. ADRSEJ_251203_BEAVERCREEK_DH_GJNKJ2_POS2.MP4
  const m = /^([A-Za-z]{3,8})_([A-Za-z0-9_-]*)_POS(\d{1,2})\.(mp4|m4v|mov|webm)$/i.exec(name);
  if (m && Number(m[3]) > 0) {
    const parsed = { athlete: m[1].toUpperCase(), pos: Number(m[3]) };
    const stamp = /^(\d{2})(\d{2})(\d{2})_[a-z0-9-]+(?:_[a-z0-9-]+){2,}$/i.exec(m[2]);
    if (stamp) {
      const [, year, month, day] = stamp.map(Number);
      const date = new Date(Date.UTC(2000 + year, month - 1, day));
      if (date.getUTCMonth() === month - 1 && date.getUTCDate() === day) parsed.raceKey = m[2].toUpperCase();
    }
    return parsed;
  }
  const simple = /^([A-Za-z0-9][A-Za-z0-9 -]{0,39}?)[ _-]+(?:POS|CAM)[ _-]*(\d{1,2})(?:\.[^.]+)?$/i.exec(name);
  return simple && Number(simple[2]) > 0 ? { athlete: simple[1].trim().toUpperCase(), pos: Number(simple[2]) } : null;
}

export async function videoContainer(file) {
  const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  if (head.length < 12) return null;
  if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return 'webm';
  const box = String.fromCharCode(...head.subarray(4, 8));
  return ['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip'].includes(box) ? 'mp4' : null;
}

export async function readTimecode(file) {
  if (await videoContainer(file) === 'webm') {
    const { webmClock } = await import('./webm.js');
    return webmClock(file);
  }
  const buf = await file.arrayBuffer();
  const ctx = new OfflineAudioContext(1, 1, 48000);
  let audio;
  try { audio = await ctx.decodeAudioData(buf); }
  catch { throw new Error('The browser could not read an audio track. Try the original camera clip with left-channel LTC.'); }
  // decodeAudioData resamples to the context rate; LTC survives resampling
  return clipClock(audio.getChannelData(0), audio.sampleRate, 0);
}

// WebCodecs yields track timestamps; <video> and decoded audio use the movie timeline.
function presentationEdit(mp4, track, movieScale) {
  const entries = mp4.getTrackById(track.id).edts?.elst?.entries || [];
  if (!entries.length) return { lead: 0, trim: 0, end: Infinity };
  const leading = entries[0].media_time === -1;
  const edit = entries[Number(leading)];
  if (entries.length !== 1 + Number(leading) || !edit || edit.media_time < 0 ||
      edit.media_rate_integer !== 1 || edit.media_rate_fraction !== 0) {
    throw new Error('This clip contains a complex edit list. Export a continuous clip with its original LTC audio.');
  }
  const lead = leading ? entries[0].segment_duration / movieScale : 0;
  return { lead, trim: edit.media_time / track.timescale, end: lead + edit.segment_duration / movieScale };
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
  if (await videoContainer(file) === 'webm') {
    const { demuxWebm } = await import('./webm.js');
    return demuxWebm(file);
  }
  if (!globalThis.MP4Box) throw new Error('The video reader could not load. Check your connection and reload Kineticus.');
  const buf = await file.arrayBuffer();
  buf.fileStart = 0;
  const mp4 = MP4Box.createFile();
  const samples = [];
  let info;
  await new Promise((resolve, reject) => {
    mp4.onError = () => reject(new Error('The video container is damaged or incomplete. Try the original export.'));
    mp4.onReady = (i) => {
      info = i;
      if (!i.videoTracks.length) return;
      mp4.setExtractionOptions(i.videoTracks[0].id, null, { nbSamples: Infinity });
      mp4.start();
    };
    mp4.onSamples = (id, user, s) => { samples.push(...s); };
    mp4.appendBuffer(buf);
    mp4.flush();
    resolve();
  });
  const tr = info?.videoTracks[0];
  if (!tr || !samples.length || (tr.nb_samples > samples.length)) {
    throw new Error('No complete video track found. Try the original MP4 or MOV export.');
  }
  const edit = presentationEdit(mp4, tr, info.timescale);
  if (info.audioTracks[0] && presentationEdit(mp4, info.audioTracks[0], info.timescale).lead > 0) {
    throw new Error('The audio track has a leading edit. Export with picture and LTC starting together to preserve sync.');
  }
  const chunks = samples.map((s) => ({ key: s.is_sync, ts: Math.round(1e6 * (s.cts / s.timescale + edit.lead - edit.trim)), dur: Math.round(1e6 * s.duration / s.timescale),
    data: s.data.buffer.slice(s.data.byteOffset, s.data.byteOffset + s.data.byteLength) }));
  return { config: { codec: tr.codec, codedWidth: tr.video.width, codedHeight: tr.video.height, description: decoderDescription(mp4, tr.id) },
    chunks, start: edit.lead, end: edit.end, frames: samples.length, fps: samples.length / (tr.duration / tr.timescale) };
}

// Camera motion series [{ t, M, inliers }] at analysis width, in a Web Worker when possible.
export async function surveyClip(file, { width = 480, stride = 2, seed = 0, iters = 1000, onProgress } = {}) {
  const d = await demux(file);
  if (!globalThis.VideoDecoder || !(await VideoDecoder.isConfigSupported(d.config)).supported) {
    throw new Error('This browser cannot decode the video codec. Export H.264 MP4 with the original LTC audio intact.');
  }
  const meta = { width: d.config.codedWidth, height: d.config.codedHeight, frames: d.frames, fps: d.fps };
  if (typeof Worker === 'undefined') return { ...meta, ...(await surveyDemuxed(d, { width, stride, seed, iters, onProgress })) };
  const worker = new Worker(new URL('./survey-worker.js', import.meta.url), { type: 'module' });
  try {
    return await new Promise((resolve, reject) => {
      worker.onmessage = (e) => {
        if (e.data.progress !== undefined) { if (onProgress) onProgress(e.data.progress); }
        else if (e.data.error) reject(new Error(e.data.error));
        else if (e.data.result.series.length < 3) reject(new Error('Too few video frames to estimate camera motion.'));
        else resolve({ ...meta, ...e.data.result });
      };
      worker.onerror = (e) => reject(new Error(e.message || 'survey worker failed'));
      worker.postMessage({ demuxed: d, width, stride, seed, iters }, d.chunks.map((c) => c.data));
    });
  } finally { worker.terminate(); }
}
