// Module worker: camera-motion survey of one clip, off the page's main thread.
import { surveyDemuxed } from './survey-core.js';

self.onmessage = async (e) => {
  try {
    const { demuxed, width, stride, seed, iters } = e.data;
    const result = await surveyDemuxed(demuxed, { width, stride, seed, iters, onProgress: (t) => self.postMessage({ progress: t }) });
    self.postMessage({ result });
  } catch (err) {
    self.postMessage({ error: String(err && err.message || err) });
  }
};
