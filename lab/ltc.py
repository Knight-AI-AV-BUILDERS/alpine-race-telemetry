"""SMPTE linear timecode (LTC) decoding for the coaches' clips.

The clips carry LTC on the left audio channel (25 fps, UTC time of day). LTC is
biphase-mark coded: every bit cell starts with a level transition, and a 1 adds
one more transition in the middle of the cell. Each 80-bit word ends with the
sync pattern 0011111111111101 (bits 64-79), which also tells us the direction.

decode_samples() works on a plain mono float array so it can be unit-tested
with a synthetic signal; decode_file() reads the audio with PyAV.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

SYNC = (0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1)


@dataclass(frozen=True)
class LtcWord:
    hours: int
    minutes: int
    seconds: int
    frames: int
    start_sample: int  # sample index where bit 0 of this word begins

    def seconds_of_day(self, fps: int = 25) -> float:
        return self.hours * 3600 + self.minutes * 60 + self.seconds + self.frames / fps

    def label(self) -> str:
        return f"{self.hours:02d}:{self.minutes:02d}:{self.seconds:02d}:{self.frames:02d}"


def _bcd(bits: list[int], start: int, count: int) -> int:
    return sum(bits[start + i] << i for i in range(count))


def _word_from_bits(bits: list[int], start_sample: int) -> LtcWord | None:
    frames = _bcd(bits, 0, 4) + 10 * _bcd(bits, 8, 2)
    seconds = _bcd(bits, 16, 4) + 10 * _bcd(bits, 24, 3)
    minutes = _bcd(bits, 32, 4) + 10 * _bcd(bits, 40, 3)
    hours = _bcd(bits, 48, 4) + 10 * _bcd(bits, 56, 2)
    if frames > 29 or seconds > 59 or minutes > 59 or hours > 23:
        return None
    return LtcWord(hours, minutes, seconds, frames, start_sample)


def _transitions(x: np.ndarray, hysteresis: float) -> np.ndarray:
    """Sample indices where the signal changes level, with a Schmitt trigger."""
    hi, lo = hysteresis, -hysteresis
    state = 1 if x[0] >= 0 else -1
    idx = []
    # Vectorised pre-filter: only samples that cross a threshold can flip the state.
    candidates = np.flatnonzero((x > hi) | (x < lo))
    for i in candidates:
        v = x[i]
        if state < 0 and v > hi:
            state = 1
            idx.append(i)
        elif state > 0 and v < lo:
            state = -1
            idx.append(i)
    return np.asarray(idx, dtype=np.int64)


def decode_samples(x: np.ndarray, sample_rate: int, fps: int = 25) -> list[LtcWord]:
    """Decode every complete forward LTC word in a mono signal."""
    x = np.asarray(x, dtype=np.float64)
    lo, hi = np.percentile(x, [1, 99])
    x = x - (lo + hi) / 2  # midpoint, not median: the median of a square wave is one of its levels
    peak = (hi - lo) / 2
    if peak <= 0:
        return []
    edges = _transitions(x, hysteresis=0.25 * peak)
    if len(edges) < 200:
        return []
    gaps = np.diff(edges)
    bit_period = sample_rate / (80 * fps)  # samples per bit cell (24 at 48 kHz, 25 fps)

    bits: list[int] = []
    bit_starts: list[int] = []
    i = 0
    while i < len(gaps):
        g = gaps[i]
        if 0.75 * bit_period <= g <= 1.3 * bit_period:  # full cell: 0
            bits.append(0)
            bit_starts.append(int(edges[i]))
            i += 1
        elif 0.3 * bit_period <= g < 0.75 * bit_period and i + 1 < len(gaps) \
                and 0.3 * bit_period <= gaps[i + 1] < 0.75 * bit_period:  # two half cells: 1
            bits.append(1)
            bit_starts.append(int(edges[i]))
            i += 2
        else:  # noise or a dropout: break the bit stream
            bits.append(-1)
            bit_starts.append(int(edges[i]))
            i += 1

    words: list[LtcWord] = []
    n = len(bits)
    k = 79
    while k < n:
        if tuple(bits[k - 15:k + 1]) == SYNC:
            start = k - 79
            payload = bits[start:start + 64]
            if start >= 0 and -1 not in payload:
                w = _word_from_bits(bits[start:start + 80], bit_starts[start])
                if w is not None:
                    words.append(w)
            k += 80
        else:
            k += 1
    return words


def encode_samples(labels: list[tuple[int, int, int, int]], sample_rate: int = 48000,
                   fps: int = 25, amplitude: float = 0.5) -> np.ndarray:
    """Synthesize an LTC signal for tests (biphase mark, square wave)."""
    cell = sample_rate / (80 * fps)
    level = 1.0
    out: list[float] = []
    pos = 0.0
    for h, m, s, f in labels:
        bits = [0] * 80
        def put(v: int, start: int, count: int) -> None:
            for j in range(count):
                bits[start + j] = (v >> j) & 1
        put(f % 10, 0, 4); put(f // 10, 8, 2)
        put(s % 10, 16, 4); put(s // 10, 24, 3)
        put(m % 10, 32, 4); put(m // 10, 40, 3)
        put(h % 10, 48, 4); put(h // 10, 56, 2)
        bits[64:80] = SYNC
        for b in bits:
            level = -level  # transition at every cell start
            a, mid, end = pos, pos + cell / 2, pos + cell
            if b:
                out.extend([level] * (int(round(mid)) - int(round(a))))
                level = -level
                out.extend([level] * (int(round(end)) - int(round(mid))))
            else:
                out.extend([level] * (int(round(end)) - int(round(a))))
            pos = end
    return amplitude * np.asarray(out, dtype=np.float64)


def read_left_channel(path: str) -> tuple[np.ndarray, int, float]:
    """Return (left channel float samples, sample rate, audio stream start time in s)."""
    import av  # imported lazily so the unit tests need only numpy

    with av.open(path) as container:
        stream = container.streams.audio[0]
        start = float(stream.start_time * stream.time_base) if stream.start_time is not None else 0.0
        chunks = []
        for frame in container.decode(stream):
            arr = frame.to_ndarray()
            if arr.ndim == 2 and arr.shape[0] >= 1 and frame.format.is_planar:
                chunks.append(arr[0].astype(np.float64))
            elif arr.ndim == 2:  # packed: interleaved channels in one row
                chunks.append(arr[0, 0::len(frame.layout.channels)].astype(np.float64))
            else:
                chunks.append(arr.astype(np.float64))
        return np.concatenate(chunks), stream.rate, start


@dataclass(frozen=True)
class ClipClock:
    """Maps the clip's media time (seconds) to UTC seconds of day."""
    slope: float
    intercept: float
    words: int
    residual_ms: float
    first: str
    last: str

    def utc(self, media_time_s: float) -> float:
        return self.intercept + self.slope * media_time_s


def clip_clock(path: str, fps: int = 25) -> ClipClock:
    x, sr, audio_start = read_left_channel(path)
    words = decode_samples(x, sr, fps)
    if len(words) < 10:
        raise ValueError(f"only {len(words)} LTC words decoded from {path}")
    t_media = np.array([audio_start + w.start_sample / sr for w in words])
    t_utc = np.array([w.seconds_of_day(fps) for w in words])
    # Robust line fit: drop words that disagree with the median step (decode glitches).
    slope, intercept = np.polyfit(t_media, t_utc, 1)
    resid = t_utc - (slope * t_media + intercept)
    keep = np.abs(resid) < 0.5 / fps
    slope, intercept = np.polyfit(t_media[keep], t_utc[keep], 1)
    resid = t_utc[keep] - (slope * t_media[keep] + intercept)
    return ClipClock(float(slope), float(intercept), int(keep.sum()),
                     float(np.max(np.abs(resid)) * 1000), words[0].label(), words[-1].label())


def fmt_utc(seconds_of_day: float) -> str:
    h = int(seconds_of_day // 3600)
    m = int(seconds_of_day % 3600 // 60)
    s = seconds_of_day % 60
    return f"{h:02d}:{m:02d}:{s:06.3f}"
