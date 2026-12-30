"""금액은 10억분의 1 달러 단위로 비교한다."""

import math
from decimal import Decimal, InvalidOperation

from .config import check

UNIT = 10**9
# 코어 1개, 메모리 2 GiB. 초당 각각 0.0000131, 0.00000222 달러.
RATE = 13100 + 2 * 2220
TIMEOUT = 3600
RESERVE = TIMEOUT + 15
MAX_USD = 29


class BudgetStop(ValueError):
    pass


def amount(value):
    try:
        v = Decimal(str(value))
    except InvalidOperation:
        raise ValueError("금액 오류") from None
    check(v.is_finite() and 0 <= v <= MAX_USD, "금액 범위 오류")
    return int(v * UNIT)


def ceiling(max_usd, other_usd):
    limit = min(amount(max_usd), MAX_USD * UNIT - amount(other_usd))
    check(limit > 0, "남은 예산 없음")
    return limit


def forecast(tasks, cfg):
    # 영상 수와 쌍 수를 기준으로 190건의 시간을 배분한다.
    views = sum(len(n) for n, jobs in tasks if jobs)
    pairs = sum(len(jobs) for _, jobs in tasks)
    weight = (0.65 * views / 562 + 0.35 * pairs / 694) * cfg.windows / 12 * cfg.span / 180
    return tuple(math.ceil(weight * h * 3600) for h in (6.5, 7.5))


def preflight(tasks, cfg, spent, limit):
    low, high = forecast(tasks, cfg)
    print(
        f"남은 {len(tasks)}건 · {low / 3600:.2f}~{high / 3600:.2f}시간 · "
        f"추정 ${low * RATE / UNIT:.4f}~${high * RATE / UNIT:.4f} · "
        f"누적 ${spent / UNIT:.6f} · 유효 상한 ${limit / UNIT:.6f}",
        flush=True,
    )
    if high and spent + max(high, RESERVE) * RATE > limit:
        raise BudgetStop("남은 작업의 추정 비용이 상한을 넘습니다")
