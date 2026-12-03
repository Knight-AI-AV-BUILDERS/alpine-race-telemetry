// WebM clock reconstruction uses the Opus track's original presentation timestamps.
import { AudioSampleSink, BlobSource, EncodedPacketSink, Input, WEBM } from '../vendor/mediabunny-webm.js';
import { clipClock } from './ltc.js';

// WebM normally stores timestamps with 1 ms precision. Allow rounding, while
// refusing shifted or missing audio packets before a decoder can hide the gap.
const TIMESTAMP_TOLERANCE = 0.003;
const badAudioClock = () => new Error('WebM audio timing is discontinuous. Export a continuous clip with its original left-channel LTC.');
const badContainer = () => new Error('This WebM video could not be read. Try the original camera clip or export a continuous H.264 MP4 with the LTC audio intact.');

// RFC 6716, sections 3.1 and 3.2. Packet duration is independent of the next
// container timestamp, which may include an edit or loss.
export function opusPacketSeconds(data) {
  if (!data.length) throw badAudioClock();
  const toc = data[0], config = toc >> 3, code = toc & 3;
  const milliseconds = config >= 16 ? [2.5, 5, 10, 20][config & 3]
    : config >= 12 ? [10, 20][config & 1] : [10, 20, 40, 60][config & 3];
  const frames = code === 0 ? 1 : code === 3 ? data[1] & 63 : 2;
  if (!frames || frames * milliseconds > 120) throw badAudioClock();
  return frames * milliseconds / 1000;
}

async function withWebm(file, read) {
  const input = new Input({ formats: [WEBM], source: new BlobSource(file) });
  try {
    let format, videos, audios;
    try {
      format = await input.getFormat();
      [videos, audios] = await Promise.all([input.getVideoTracks(), input.getAudioTracks()]);
    }
    catch { throw badContainer(); }
    if (format !== WEBM) throw badContainer();
    if (videos.length !== 1 || audios.length > 1) {
      throw new Error('WebM telemetry needs one picture track and one audio track. Export just the race camera and its LTC audio.');
    }
    return await read(videos[0], audios[0]);
  } finally { input.dispose(); }
}

export function webmClock(file) {
  return withWebm(file, async (_, audio) => {
    if (!audio || await audio.getCodec() !== 'opus') {
      throw new Error('WebM telemetry needs an Opus audio track carrying 25 fps LTC on the left channel.');
    }
    const config = await audio.getDecoderConfig();
    if (!config || !await audio.canDecode()) {
      throw new Error('This browser cannot decode the WebM audio. Use a current Chrome or Edge, or export an H.264 MP4 with the LTC audio intact.');
    }
    const description = config.description;
    const head = description && (ArrayBuffer.isView(description)
      ? new Uint8Array(description.buffer, description.byteOffset, description.byteLength) : new Uint8Array(description));
    if (!head || head.length < 19 || String.fromCharCode(...head.subarray(0, 8)) !== 'OpusHead') throw badAudioClock();
    const priming = (head[10] + 256 * head[11]) / 48000;
    let packetStart = null, seconds = 0;
    for await (const packet of new EncodedPacketSink(audio).packets()) {
      if (!Number.isFinite(packet.timestamp)) throw badAudioClock();
      packetStart ??= packet.timestamp;
      if (Math.abs(packet.timestamp - (packetStart + seconds)) > TIMESTAMP_TOLERANCE) throw badAudioClock();
      seconds += opusPacketSeconds(packet.data);
    }
    if (packetStart === null) throw badAudioClock();

    const expectedStart = packetStart + priming;
    let audioStart = null, count = 0;
    const samples = new Float32Array(Math.round(seconds * 48000));
    for await (const sample of new AudioSampleSink(audio).samples()) {
      try {
        if (sample.sampleRate !== 48000 || !Number.isFinite(sample.timestamp) || sample.numberOfChannels > 2) throw badAudioClock();
        audioStart ??= sample.timestamp;
        if (Math.abs(audioStart - expectedStart) > TIMESTAMP_TOLERANCE ||
            Math.abs(sample.timestamp - (audioStart + count / 48000)) > TIMESTAMP_TOLERANCE ||
            count + sample.numberOfFrames > samples.length) throw badAudioClock();
        // Planar copy preserves channel zero. Mixing stereo can obscure LTC.
        const end = count + sample.numberOfFrames;
        sample.copyTo(samples.subarray(count, end), { planeIndex: 0, format: 'f32-planar' });
        count = end;
      } finally { sample.close(); }
    }
    if (audioStart === null || !count) throw badAudioClock();
    return { ...clipClock(samples.subarray(0, count), 48000, audioStart), container: 'webm' };
  });
}

export function demuxWebm(file) {
  return withWebm(file, async (video) => {
    const config = await video.getDecoderConfig();
    if (!config) throw badContainer();
    const chunks = [];
    let first = Infinity, last = -Infinity;
    for await (const packet of new EncodedPacketSink(video).packets()) {
      if (!Number.isFinite(packet.timestamp) || !Number.isFinite(packet.duration)) throw badContainer();
      const ts = packet.microsecondTimestamp;
      chunks.push({ key: packet.type === 'key', ts, dur: packet.microsecondDuration, data: packet.data.slice().buffer });
      first = Math.min(first, ts);
      last = Math.max(last, ts);
    }
    if (!chunks[0]?.key || !(last > first)) throw badContainer();
    // Keep the movie's time origin even when the picture starts after audio.
    return { config, chunks, start: Math.max(0, first / 1e6), end: Infinity,
      frames: chunks.length, fps: (chunks.length - 1) * 1e6 / (last - first) };
  });
}
