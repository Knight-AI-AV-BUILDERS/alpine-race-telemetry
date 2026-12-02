import numpy as np

from ltc import decode_samples, encode_samples


def labels(start=(18, 24, 5, 17), n=60, fps=25):
    h, m, s, f = start
    out = []
    for _ in range(n):
        out.append((h, m, s, f))
        f += 1
        if f == fps:
            f, s = 0, s + 1
            if s == 60:
                s, m = 0, m + 1
    return out


def test_round_trip_clean():
    lab = labels()
    words = decode_samples(encode_samples(lab), 48000)
    got = [(w.hours, w.minutes, w.seconds, w.frames) for w in words]
    assert len(got) >= len(lab) - 2  # first word lacks its leading edge, last its closing edge
    first = lab.index(got[0])
    assert got == lab[first:first + len(got)]


def test_round_trip_noisy_inverted_with_offset():
    rng = np.random.default_rng(1)
    lab = labels((7, 15, 58, 20), 40)
    sig = -encode_samples(lab, amplitude=0.05) + 0.01 + rng.normal(0, 0.006, len(encode_samples(lab)))
    words = decode_samples(sig, 48000)
    got = [(w.hours, w.minutes, w.seconds, w.frames) for w in words]
    assert len(got) >= len(lab) - 2
    assert all(g in lab for g in got)


def test_word_start_positions_are_one_frame_apart():
    words = decode_samples(encode_samples(labels()), 48000)
    assert len(words) > 50
    steps = np.diff([w.start_sample for w in words])
    assert np.all(np.abs(steps - 48000 / 25) <= 2)
