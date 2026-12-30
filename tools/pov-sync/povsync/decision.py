"""측정한 피크로 판정을 반복할 수 있게 한다."""

from statistics import median

from .config import check, integer, number


def score(m, cfg, feature):
    floor = cfg.feature_corr if feature else cfg.min_ncc
    if feature:
        # 짧은 구간에서는 특징량 상관도와 부분 구간의 일치에 더 높은 비중을 둔다.
        return round(
            0.10 * min(1, m["psr"] / 2.5)
            + 0.15 * min(1, m["snr"] / 20)
            + 0.05 * min(1, m["margin"] / 0.60)
            + 0.50 * min(1, m["ncc"] / (1.6 * floor))
            + 0.20 * m["support"] / 4,
            6,
        )
    return round(
        0.25 * min(1, m["psr"] / 2.5)
        + 0.20 * min(1, m["snr"] / 20)
        + 0.15 * min(1, m["margin"] / 0.60)
        + 0.25 * min(1, m["ncc"] / (1.6 * floor))
        + 0.15 * m["support"] / 4,
        6,
    )


def passes(m, cfg, feature):
    if (
        abs(m["lag"]) >= cfg.radius - 0.25
        or m["snr"] < cfg.min_snr
        or m["ncc"] < (cfg.feature_corr if feature else cfg.min_ncc)
    ):
        return False
    if feature:
        if m["support"] < 3:
            return False
        if m["psr"] >= cfg.min_psr and m["margin"] >= cfg.min_margin:
            return True
        # 넓은 피크도 네 구간이 모두 강하게 일치하면 인정한다.
        return (
            m["psr"] >= 0.8 * cfg.min_psr
            and m["ncc"] >= 1.5 * cfg.feature_corr
            and m["support"] >= 4
            and m["margin"] >= 0.05
        )
    if m["psr"] >= cfg.min_psr and m["margin"] >= cfg.min_margin and m["support"] >= 3:
        return True
    # 파형 피크가 뚜렷하면 일부 구간만 일치해도 후보에 넣는다.
    return m["psr"] >= 2 * cfg.min_psr and m["support"] >= 1


def validate_metric(m, cfg):
    check(
        type(m) is dict and set(m) == {"lag", "psr", "snr", "margin", "ncc", "support"},
        "metric keys",
    )
    check(all(number(v) for v in m.values()) and abs(m["lag"]) <= cfg.radius, "metric range")
    check(
        min(m["psr"], m["snr"]) >= 0
        and 0 <= m["ncc"] <= 1
        and 0 <= m["margin"] <= 1
        and integer(m["support"])
        and m["support"] <= 4,
        "invalid peak",
    )


def vote(obs, cfg):
    if obs == {"error": "low_energy"}:
        return None, "low_energy"
    check(type(obs) is dict and "wave" in obs, "wave missing")
    for m in obs.values():
        validate_metric(m, cfg)
    w = obs["wave"]
    primary = score(w, cfg, False)
    if passes(w, cfg, False) and primary >= cfg.threshold:
        check(set(obs) == {"wave"}, "unexpected fallback")
        return (w["lag"], primary, "gcc-phat"), "ok"
    check(set(obs) == {"wave", "mfcc", "chroma"}, "missing fallback")
    m, c = obs["mfcc"], obs["chroma"]
    if not all(passes(t, cfg, True) for t in (m, c)):
        return None, "weak_peak"
    if abs(m["lag"] - c["lag"]) > 0.10 or (
        passes(w, cfg, False) and abs(w["lag"] - m["lag"]) > 0.25
    ):
        return None, "feature_disagreement"
    quality = round(0.96 * min(score(t, cfg, True) for t in (m, c)), 6)
    if quality < cfg.threshold:
        return None, "low_confidence"
    return (round((m["lag"] + c["lag"]) / 2, 6), quality, "mfcc+chroma"), "ok"


def decide(left, right, windows, cfg):
    reasons = set()
    votes = []
    for row in windows:
        v, why = vote(row["observation"], cfg)
        if v:
            votes.append(v)
        else:
            reasons.add(why)
    n = len(votes)
    lags = [x[0] for x in votes]
    center = median(lags) if n else None
    mad = median([abs(t - center) for t in lags]) if n else None
    spread = max(lags) - min(lags) if n else None
    conf = 0.0
    residual = None
    hard = False
    if n:
        quality = sum(x[1] for x in votes) / n
        conf = round(quality * max(0.0, 1 - 0.25 * mad - 0.10 * spread), 6)
        if spread > cfg.max_spread or mad > cfg.max_mad:
            hard = True
            reasons.add("lag_conflict")
        if abs(center - round(center)) > 0.48:
            hard = True
            reasons.add("rounding_ambiguous")
    if n < cfg.min_votes:
        reasons.add("insufficient_votes" if windows else "short_overlap")
    elif conf < cfg.threshold:
        reasons.add("low_confidence")
    elif not hard and "feature_disagreement" not in reasons:
        residual = round(center)
    return {
        "left": left,
        "right": right,
        "windows": windows,
        "votes": n,
        "method": sorted({x[2] for x in votes}),
        "confidence": conf,
        "median": center,
        "mad": mad,
        "spread": spread,
        "residual": residual,
        "reasons": sorted(reasons),
    }
