import { parseClipName } from './media.js';

export function assignment(athlete, pos) {
  const name = athlete.trim().replace(/\s+/g, ' ').toUpperCase();
  if (!name || name.length > 40 || /[\p{Cc}\p{Cf}]/u.test(name)) return null;
  if (!/^\d{1,2}$/.test(pos) || Number(pos) < 1) return null;
  return { athlete: name, pos: Number(pos) };
}

export async function fileKind(file) {
  if (file.size < 12) return 'invalid';
  const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const box = String.fromCharCode(...head.subarray(4, 8));
  if (['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip'].includes(box)) return 'movie';
  if (/\.(mp4|m4v|mov)$/i.test(file.name)) return 'invalid';
  return 'other';
}

export function clipEntry(file, kind) {
  const guess = parseClipName(file.name);
  return { file, kind, nameInput: guess?.athlete || '', posInput: guess ? String(guess.pos) : '' };
}

export async function sameFile(a, b) {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  // Compare all bytes only for equal-length files. Chunk reads cap memory for large originals.
  for (let offset = 0; offset < a.size; offset += 1024 * 1024) {
    const [left, right] = await Promise.all([a, b].map(async (file) =>
      new Uint8Array(await file.slice(offset, offset + 1024 * 1024).arrayBuffer())));
    if (left.some((byte, i) => byte !== right[i])) return false;
  }
  return true;
}

export const isBeaverCreekName = (name) =>
  /^[A-Z]{6}_251203_BEAVERCREEK_DH_GJNKJ2_POS[1-8]\.(mp4|mov)$/i.test(name);

export function placeClocks(clips) {
  // Unwrap midnight per racer in camera order. LTC alone cannot identify the recording date.
  let previous = null;
  return [...clips].sort((a, b) => a.pos - b.pos).map((c) => {
    const day = 86400, { clock, survey } = c;
    const first = survey.series[0].t, last = survey.series.at(-1).t;
    const raw = clock.intercept + clock.slope * (first + last) / 2;
    const shift = previous === null ? 0 : day * Math.round((previous - raw) / day);
    previous = raw + shift;
    return { clip: c, intercept: clock.intercept + shift, start: clock.intercept + shift + clock.slope * first,
      end: clock.intercept + shift + clock.slope * last };
  });
}
