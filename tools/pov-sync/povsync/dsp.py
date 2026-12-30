"""잔차가 양수면 두 번째 영상에서 같은 소리가 늦게 들린다."""

from functools import lru_cache

import numpy as np
from scipy import fft, signal

from .decision import passes, score


def prepare(samples, cfg):
    x = np.array(samples, dtype=np.float32, copy=True)
    if x.shape != (cfg.rate * cfg.span,) or not np.all(np.isfinite(x)):
        raise ValueError("bad PCM")
    sos = signal.butter(4, [cfg.low_hz, cfg.high_hz], fs=cfg.rate, btype="bandpass", output="sos")
    x = signal.sosfilt(sos.astype("f"), x)
    blocks = x.reshape(-1, cfg.rate // 20)
    rms = np.sqrt(np.mean(blocks**2, axis=1))
    floor = max(10 ** (cfg.gate_db / 20), float(np.percentile(rms, 90)) * 0.04)
    blocks[rms < floor] = 0
    # 큰 효과음 하나에 치우치지 않게 음량을 완만하게 조절한다.
    blocks /= np.sqrt(np.maximum(rms, floor))[:, None]
    return x / (float(np.std(x)) + 1e-9)


def active(x, fs):
    return float(np.mean(np.any(x.reshape(-1, fs // 20) != 0, axis=1)))


def metrics(curve, fs, cfg, similarity):
    center = cfg.radius * fs
    i = int(np.argmax(curve))
    lag = i - center
    peak = max(float(curve[i]), 0.0)
    sides = np.abs(curve).copy()
    guard = max(1, round(0.25 * fs))
    sides[max(0, i - guard) : i + guard + 1] = 0
    second = float(sides.max())
    median = float(np.median(sides))
    ncc, support = similarity(i)
    return {
        "lag": round(lag / fs, 6),
        "psr": round(peak / max(second, 1e-10), 6),
        "snr": round(peak / max(median, 1e-10), 6),
        "margin": round(max(0.0, (peak - second) / max(peak, 1e-10)), 6),
        "ncc": round(float(np.clip(ncc, 0, 1)), 6),
        "support": int(support),
    }


def cos(x, y):
    return float(np.sum(x * y)) / (np.sqrt(float(np.sum(x * x)) * float(np.sum(y * y))) + 1e-9)


def waveform(x, y, cfg):
    fs = cfg.rate
    # 검색 구간에 기준 파형 전체가 들어가는 위치만 비교한다.
    n = fft.next_fast_len(len(y) + len(x) - 1, real=True)
    p = fft.rfft(y, n) * np.conj(fft.rfft(x, n))
    p /= np.maximum(np.abs(p), max(float(np.max(np.abs(p))) * 1e-6, 1e-9))
    p[: int(cfg.low_hz * n / fs)] = 0
    p[int(cfg.high_hz * n / fs) + 1 :] = 0
    curve = np.abs(fft.irfft(p, n)[: len(y) - len(x) + 1])

    def evidence(i):
        b = y[i : i + len(x)]
        corr = cos(x, b)
        sign = 1 if corr >= 0 else -1
        votes = sum(
            sign * cos(a, d) >= cfg.min_ncc * 0.55
            for a, d in zip(np.array_split(x, 4), np.array_split(b, 4))
        )
        return abs(corr), votes

    return metrics(curve, fs, cfg, evidence)


@lru_cache(maxsize=8)
def banks(fs, size, lo, hi):
    hz = np.fft.rfftfreq(size, 1 / fs)
    centers = 700 * (np.exp(np.linspace(np.log1p(lo / 700), np.log1p(hi / 700), 34)) - 1)
    mel = np.array(
        [
            np.maximum(0, np.minimum((hz - a) / (b - a), (c - hz) / (c - b)))
            for a, b, c in zip(centers, centers[1:], centers[2:])
        ]
    )
    pitch = np.rint(69 + 12 * np.log2(np.maximum(hz, 1) / 440)).astype(int) % 12
    chroma = np.array([(pitch == i) & (hz >= lo) & (hz <= hi) for i in range(12)])
    return np.vstack([mel, chroma]).astype("f")


def features(y, cfg):
    hop = cfg.rate * cfg.hop_ms // 1000
    size = cfg.rate * 40 // 1000
    win = np.hanning(size).astype("f")
    frames = np.lib.stride_tricks.sliding_window_view(np.pad(y, (0, size - hop)), size)[::hop]
    bank = banks(cfg.rate, size, cfg.low_hz, cfg.high_hz)
    pieces = []
    for j in range(0, len(frames), 512):
        power = np.abs(fft.rfft(frames[j : j + 512] * win, axis=1)) ** 2
        pieces.append(power @ bank.T)
    bands = np.vstack(pieces)
    logged = np.log1p(bands)
    # 음량에 해당하는 첫 계수를 빼고 크로마의 프레임별 평균을 제거한다.
    mfcc = fft.dct(logged[:, :32], axis=1, norm="ortho")[:, 1:14]
    chroma = logged[:, 32:] - logged[:, 32:].mean(axis=1, keepdims=True)
    for data in (mfcc, chroma):
        data -= data.mean(axis=0)
        data /= np.maximum(data.std(axis=0), 0.08)
        np.clip(data, -4, 4, out=data)
    return mfcc, chroma


def feature_peak(x, y, cfg):
    fs = 1000 // cfg.hop_ms
    # 두 번째 영상의 이동 구간 에너지로 상관도를 정규화한다.
    dots = signal.fftconvolve(y, x[::-1], axes=0, mode="valid").sum(axis=1)
    energy = np.r_[0.0, np.cumsum(np.sum(y * y, axis=1), dtype="d")]
    denom = np.sqrt(np.maximum(0, energy[len(x) :] - energy[: -len(x)]) * np.sum(x * x))
    curve = np.divide(dots, denom, out=np.zeros_like(dots), where=denom > 1e-5)

    def evidence(i):
        b = y[i : i + len(x)]
        votes = sum(
            cos(a, d) >= cfg.feature_corr * 0.45
            for a, d in zip(np.array_split(x, 4), np.array_split(b, 4))
        )
        return curve[i], votes

    return metrics(curve, fs, cfg, evidence)


def observe(a, b, cfg):
    x, y = prepare(a, cfg), prepare(b, cfg)
    pad = cfg.rate * cfg.radius
    query = x[pad:-pad]
    if min(active(query, cfg.rate), active(y, cfg.rate)) < cfg.active:
        return {"error": "low_energy"}
    wave = waveform(query, y, cfg)
    obs = {"wave": wave}
    if not passes(wave, cfg, False) or score(wave, cfg, False) < cfg.threshold:
        for name, f, g in zip(("mfcc", "chroma"), features(query, cfg), features(y, cfg)):
            obs[name] = feature_peak(f, g, cfg)
    return obs
