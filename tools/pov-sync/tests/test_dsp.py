import numpy as np
import pytest
from conftest import metric

from povsync.config import Config
from povsync.decision import decide, vote
from povsync.dsp import observe

CFG = Config(window=60, radius=45)


@pytest.mark.parametrize("lag", [37, -19])
def test_lag_and_background(lag):
    rng = np.random.default_rng(43)
    n = CFG.span * CFG.rate
    x = rng.normal(0, 0.06, n).astype("f")
    y = rng.normal(0, 0.075, n).astype("f")
    offset = lag * CFG.rate
    if offset > 0:
        y[offset:] += x[:-offset]
    else:
        y[:offset] += x[-offset:]
    if lag < 0:
        # 고정된 간섭음 하나와 음량이 바뀌는 배경 잡음.
        t = np.arange(n) / CFG.rate
        y += 0.16 * np.sin(t * 2 * np.pi * 365)
        x += rng.normal(0, 0.035, n) * (1 + 0.5 * np.sin(0.3 * t))
    obs = observe(x, y, CFG)
    assert vote(obs, CFG)[0][0] == lag
    assert set(obs) == {"wave"}


def test_independent_noise_silence_held():
    rng = np.random.default_rng(19)

    def noise():
        return rng.normal(0, 0.04, CFG.span * CFG.rate).astype("f")

    windows = [{"observation": observe(noise(), noise(), CFG)} for _ in range(3)]
    edge = decide("a", "b", windows, CFG)
    assert edge["residual"] is None and "insufficient_votes" in edge["reasons"]
    assert observe(noise(), np.zeros(CFG.span * CFG.rate), CFG) == {"error": "low_energy"}


def test_repeated_noise_has_no_unique_peak():
    x = np.tile(np.random.default_rng(2).normal(0, 0.05, CFG.rate).astype("f"), CFG.span)
    assert vote(observe(x, x, CFG), CFG)[0] is None


def test_independent_phase_fallback():
    cfg = Config(window=60, radius=15)
    rng = np.random.default_rng(73)
    spectral = rng.lognormal(0, 1.7, (cfg.span * 10, 40)).repeat(10, axis=1)

    def synth():
        z = (rng.normal(size=spectral.shape) + 1j * rng.normal(size=spectral.shape)) * spectral
        y = np.fft.irfft(z, n=800)
        return (y / y.std(axis=1, keepdims=True) * 0.08).astype("f").ravel()

    obs = observe(synth(), np.roll(synth(), cfg.rate * 7), cfg)
    v, _ = vote(obs, cfg)
    assert v[0] == 7 and v[2] == "mfcc+chroma"
    obs["chroma"]["lag"] = 8
    assert vote(obs, cfg) == (None, "feature_disagreement")


def test_weak_signal_threshold_exact():
    obs = {"wave": {**metric(0), "support": 0}, "mfcc": metric(4), "chroma": metric(4)}
    assert vote(obs, Config(threshold=0.96))[0][1] == 0.96
    assert vote(obs, Config(threshold=0.960001))[0] is None
