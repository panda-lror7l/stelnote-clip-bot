import math
from dataclasses import asdict, dataclass


class CheckError(ValueError):
    """입력 원문을 포함하지 않는 검증 안내."""


def safe_error(exc):
    if isinstance(exc, CheckError):
        return str(exc)
    if isinstance(exc, FileExistsError | BlockingIOError):
        return "파일이 사용 중이거나 이미 존재합니다"
    if isinstance(exc, FileNotFoundError):
        return "입력 파일 또는 설정 경로 확인 필요"
    return type(exc).__name__


def check(ok, message):
    if not ok:
        raise CheckError(message)


def number(x):
    return type(x) in (float, int) and math.isfinite(x)


def integer(x):
    return type(x) is int and x >= 0


@dataclass(frozen=True)
class Config:
    rate: int = 8000
    window: int = 120
    radius: int = 180
    windows: int = 3
    min_votes: int = 3
    hop_ms: int = 20
    low_hz: int = 150
    high_hz: int = 3400
    gate_db: float = -48.0
    active: float = 0.15
    min_psr: float = 1.6
    min_snr: float = 12.0
    min_margin: float = 0.35
    min_ncc: float = 0.055
    feature_corr: float = 0.20
    max_spread: float = 0.35
    max_mad: float = 0.15
    threshold: float = 0.88
    timeout: int = 240
    pause: float = 0.5

    def __post_init__(self):
        for key, x in asdict(self).items():
            check(
                number(x) and (type(getattr(type(self), key)) is float or type(x) is int),
                "config: " + key,
            )
        check(
            self.rate in (8000, 16000) and 60 <= self.window <= 300 and 2 <= self.radius <= 600,
            "rate/window/radius",
        )
        check(
            2 <= self.min_votes <= self.windows <= 12 and self.hop_ms in (10, 20, 25),
            "votes/windows/hop",
        )
        check(
            0 < self.low_hz < self.high_hz < self.rate / 2 and -95 <= self.gate_db < 0,
            "filter/gate",
        )
        check(
            all(
                0 < x <= 1
                for x in [
                    self.threshold,
                    self.active,
                    self.min_margin,
                    self.min_ncc,
                    self.feature_corr,
                ]
            ),
            "confidence",
        )
        check(
            self.min_psr > 1 and self.min_snr > 1 and 0 <= self.max_mad <= self.max_spread < 1,
            "peak/consistency",
        )
        check(5 <= self.timeout <= 3600 and 0 <= self.pause <= 60, "timeout/pause")

    @property
    def span(self):
        return self.window + 2 * self.radius


def starts(items, cfg):
    """기존 앵커를 기준으로 비교할 구간을 고른다."""
    left = max(-v["anchor"] for v in items)
    right = min(v["duration"] - v["anchor"] for v in items) - cfg.span
    count = min(cfg.windows, (right - left) // cfg.span + 1)
    if count < cfg.min_votes:
        return []
    if count == 1:
        return [left + (right - left) // 2]
    # 도입부와 끝부분을 피해 겹치는 구간의 안쪽에 배치한다.
    margin = (right - left) * 10 // 100
    low, high = left + margin, right - margin
    if high < low:
        low, high = left, right
    return [low + (high - low) * i // (count - 1) for i in range(count)]
