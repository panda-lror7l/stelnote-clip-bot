import pytest
from conftest import metric

from povsync.config import Config, starts
from povsync.decision import decide, vote

CFG = Config(
    window=60,
    radius=60,
    windows=5,
    min_votes=2,
    max_spread=0.9,
    max_mad=0.35,
    threshold=0.84,
)


def test_starts_spread_over_inner_90_percent():
    items = [{"anchor": 0, "duration": 5000}, {"anchor": 0, "duration": 6000}]
    cfg = Config(window=60, radius=60, windows=5, min_votes=2)
    times = starts(items, cfg)
    left, right = 0, 5000 - cfg.span  # 전체 구간 180초
    margin = (right - left) * 10 // 100
    low, high = left + margin, right - margin
    assert times == [low + (high - low) * i // 4 for i in range(5)]
    assert times[0] > left and times[-1] < right


def test_vote_strong_peak_with_partial_support():
    # 파형 피크가 뚜렷하면 부분 구간 하나만 일치해도 유효하다.
    obs = {"wave": {**metric(-0.2), "psr": 4.0, "support": 1, "ncc": 0.12}}
    v, why = vote(obs, CFG)
    assert why == "ok" and v[0] == -0.2 and v[2] == "gcc-phat" and v[1] >= 0.84


def test_vote_rejects_modest_peak_with_low_support():
    obs = {
        "wave": metric(0.0) | {"psr": 1.4, "snr": 15.0, "margin": 0.4, "ncc": 0.06, "support": 2},
        "mfcc": metric(0.0) | {"psr": 1.05, "ncc": 0.05, "support": 0, "snr": 6.0},
        "chroma": metric(0.0) | {"psr": 1.05, "ncc": 0.05, "support": 0, "snr": 6.0},
    }
    v, why = vote(obs, CFG)
    assert v is None and why == "weak_peak"


def test_vote_feature_broad_peak_with_strong_correlation():
    wave = {**metric(-1.3), "psr": 1.05, "snr": 20.0, "margin": 0.1, "ncc": 0.01, "support": 0}
    mfcc = {**metric(-1.3), "psr": 1.4, "snr": 45.0, "margin": 0.3, "ncc": 0.45, "support": 4}
    chroma = {**metric(-1.3), "psr": 1.35, "snr": 43.0, "margin": 0.26, "ncc": 0.38, "support": 4}
    v, why = vote({"wave": wave, "mfcc": mfcc, "chroma": chroma}, CFG)
    assert why == "ok" and v[2] == "mfcc+chroma" and abs(v[0] + 1.3) < 1e-9 and v[1] >= 0.84
    weak = {**mfcc, "psr": 1.2}
    assert vote({"wave": wave, "mfcc": weak, "chroma": chroma}, CFG)[0] is None


def _windows(lags):
    out = []
    for lag in lags:
        if lag is None:
            out.append({"start": 0, "observation": {"error": "low_energy"}})
        else:
            out.append({"start": 0, "observation": {"wave": metric(lag)}})
    return out


def test_decide_accepts_two_votes_agreeing_within_one_second():
    edge = decide("a", "b", _windows([4.2, 4.4, None, None, None]), CFG)
    assert edge["votes"] == 2 and edge["residual"] == 4
    assert edge["confidence"] >= 0.84 and edge["reasons"] == ["low_energy"]


def test_decide_holds_spread_conflict_and_rounding_ambiguity():
    conflict = decide("a", "b", _windows([3.0, 4.5, None, None, None]), CFG)
    assert conflict["residual"] is None and "lag_conflict" in conflict["reasons"]
    amb = decide("a", "b", _windows([7.3, 7.7, None, None, None]), CFG)
    assert amb["residual"] is None and "rounding_ambiguous" in amb["reasons"]


def test_decide_requires_at_least_two_votes():
    edge = decide("a", "b", _windows([4.2, None, None, None, None]), CFG)
    assert (
        edge["votes"] == 1 and edge["residual"] is None and "insufficient_votes" in edge["reasons"]
    )


@pytest.mark.parametrize("bad", [{"window": 30}, {"radius": 1}, {"min_votes": 1}])
def test_preset_config_boundaries(bad):
    with pytest.raises(ValueError):
        Config(**bad)
