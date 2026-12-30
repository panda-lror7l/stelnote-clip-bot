"""호출 측에서 이벤트 하나씩 측정하고 근거를 재검산한다."""

import math
import random
import time
from collections import Counter
from pathlib import Path
from urllib.error import HTTPError

from .batch import assess, bundle, invalid, layout, plan
from .checkpoint import FILE, checkpoint, put
from .config import check, integer
from .cost import RATE, RESERVE, UNIT, BudgetStop, ceiling, preflight
from .files import batch_lock, disjoint
from .media import MediaError
from .report import NAMES, batch_stats, publish, report
from .validation import validate

TRANSIENT = {
    "rate_limited",
    "server_error",
    "network_error",
    "media_timeout",
    "remote_timeout",
    "remote_unavailable",
}
MANUAL = TRANSIENT | {
    "ffmpeg_error",
    "cache_error",
    "remote_error",
    "truncated_audio",
    "analysis_error",
    "media_error",
    "missing_metadata",
    "missing_inkey",
}


def delay(retry, random_value=random.random):
    return min(30.0, 2**retry * (1 + random_value()))


def failure_code(exc):
    if isinstance(exc, MediaError) and str(exc) in TRANSIENT:
        return str(exc)
    if isinstance(exc, HTTPError):
        if exc.code == 429:
            return "rate_limited"
        return "server_error" if 500 <= exc.code < 600 else "http_denied"
    if isinstance(exc, TimeoutError) or type(exc).__name__ in {
        "FunctionTimeoutError",
        "TimeoutError",
    }:
        return "remote_timeout"
    if isinstance(exc, ConnectionError) or type(exc).__name__ in {
        "ConnectionError",
        "ServiceError",
        "InternalError",
        "InternalFailure",
        "ResourceExhaustedError",
    }:
        return "remote_unavailable"
    return "remote_error"


def task(event, cfg):
    if invalid(event):
        return {}, []
    nodes, groups, _ = layout(event)
    jobs = plan(nodes, groups, cfg)
    keys = {k for i, j, _ in jobs for k in (i, j)}
    # 제목·멤버명·메모·재생 주소 등은 보내지 않는다.
    return {
        k: {field: nodes[k][field] for field in ("videoId", "duration", "anchor")}
        for k in sorted(keys)
    }, jobs


def failed(nodes, code):
    return {k: code for k in nodes}, []


def replay(event, evidence, cfg):
    failures, pairs = evidence
    check(
        all(type(pair) is dict and set(pair) == {"left", "right", "windows"} for pair in pairs),
        "측정 필드 오류",
    )
    return assess(event, failures, pairs, cfg)


def execute_one(db, event, job, state, cfg, call, retries, limit, spent, sleep, clock, jitter):
    name = event["eventId"]
    nodes, jobs = job
    history = state["history"]
    turn = state["round"]
    prior = sum(t["round"] == turn and "interrupted" not in t["failures"] for t in history)
    if not jobs:
        state["evidence"] = [{}, []]
        put(db, name, state)
        return spent
    check(prior <= retries, "재시도 기록 불일치")
    for attempt in range(prior, retries + 1):
        if spent + RESERVE * RATE > limit:
            raise BudgetStop("다음 호출의 예약액 부족")
        if attempt:
            sleep(delay(attempt, jitter))
        entry = {"round": turn, "seconds": RESERVE, "failures": {"interrupted": 1}}
        history.append(entry)
        put(db, name, state)
        start = clock()
        try:
            evidence = call(nodes, jobs, vars(cfg).copy())
        except Exception as exc:
            if type(exc).__name__ in {
                "AuthError",
                "PermissionDeniedError",
                "ImageBuildError",
                "InvalidError",
                "SerializationError",
                "ModuleNotFoundError",
            }:
                raise RuntimeError("원격 실행 환경 확인 필요") from None
            evidence = failed(nodes, failure_code(exc))
        seconds = max(1, math.ceil(clock() - start))
        # 원격 응답은 검증을 통과해야 체크포인트에 들어간다.
        row, _ = replay(event, evidence, cfg)
        reasons = Counter(row["failures"].values())
        if {"remote_timeout", "remote_unavailable", "remote_error"} & reasons.keys():
            seconds = max(seconds, RESERVE)
        spent += seconds * RATE
        entry.update(seconds=seconds, failures=dict(reasons))
        retry = bool(TRANSIENT & reasons.keys()) and attempt < retries
        if not retry:
            state["evidence"] = evidence
        put(db, name, state)
        if spent > limit:
            raise BudgetStop("누적 추정액 초과")
        if not retry:
            break
    return spent


def prepare(state, rows, cfg, retry_round):
    pending = {}
    spent = 0
    for e in rows:
        name = e["eventId"]
        item = state[name]
        for attempt in item["history"]:
            check(integer(attempt["seconds"]) and attempt["seconds"] > 0, "사용량 오류")
            spent += attempt["seconds"] * RATE
        if item["evidence"] is not None:
            row, _ = replay(e, item["evidence"], cfg)
            if retry_round <= item["round"] or not MANUAL.intersection(row["failures"].values()):
                continue
            item.update(round=retry_round, evidence=None)
        pending[name] = task(e, cfg)
    return pending, spent


def finish(folder, source, rows, cfg, state, limit, batch_size, complete):
    records, missing, history = [], [], {}
    for e in rows:
        name = e["eventId"]
        item = state[name]
        history[name] = item["history"]
        if item["evidence"] is None:
            missing.append(source.by_id[name])
        else:
            records.append(replay(e, item["evidence"], cfg))
    result, patch = bundle(source, cfg, records, "public")
    data = result["events"]
    if data:
        expected = [e["eventId"] for e in (rows if complete else data)]
        validate(source, result, patch, cfg, expected_ids=expected)
    seconds = sum(t["seconds"] for h in history.values() for t in h)
    budget = dict(
        estimatedUsd=seconds * RATE / UNIT,
        capUsd=limit / UNIT,
        seconds=seconds,
        attempts=sum(map(len, history.values())),
        attemptFailures=dict(
            sum((Counter(t["failures"]) for h in history.values() for t in h), Counter())
        ),
    )
    batches = [
        batch_stats(source, data[i : i + batch_size]) for i in range(0, len(data), batch_size)
    ]
    if not complete:
        report(folder, source, result, batches, attempts=history, budget=budget, missing=missing)
        return
    check(not missing and data, "미완료 이벤트")
    publish(folder, source, result, patch, batches, attempts=history, budget=budget)
    return result, patch


def run(
    source,
    rows,
    cfg,
    folder,
    call,
    *,
    max_usd="1",
    other_usd="0",
    retries=2,
    retry_round=0,
    batch_size=10,
    inputs=(),
    sleep=time.sleep,
    clock=time.monotonic,
    jitter=random.random,
    connect=None,
):
    check(integer(retries) and retries <= 5 and integer(retry_round), "재시도 범위 오류")
    check(integer(batch_size) and batch_size > 0 and rows, "배치 크기 오류")
    limit = ceiling(max_usd, other_usd)
    folder = Path(folder)
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    paths = [folder / n for n in (*NAMES, FILE, ".pov.lock")]
    check(not any(p.is_symlink() for p in paths), "출력 링크 금지")
    disjoint(*inputs, *paths)
    policy = dict(
        version=1,
        mode="public",
        sourceSha256=source.sha,
        config=vars(cfg),
        ids=[r["eventId"] for r in rows],
        rate=RATE,
        reserve=RESERVE,
        retries=retries,
    )
    with batch_lock(folder):
        check(
            (folder / FILE).exists() or not any((folder / n).exists() for n in NAMES),
            "기존 결과 폴더와 충돌",
        )
        with checkpoint(folder / FILE, policy) as (db, state):
            pending, spent = prepare(state, rows, cfg, retry_round)
            preflight(list(pending.values()), cfg, spent, limit)
            if call is None and any(jobs for _, jobs in pending.values()):
                call = connect()
            if pending:
                for n in NAMES:
                    (folder / n).unlink(missing_ok=True)
                for name in pending:
                    put(db, name, state[name])
            try:
                for i, e in enumerate(rows, 1):
                    name = e["eventId"]
                    if name not in pending:
                        continue
                    spent = execute_one(
                        db,
                        e,
                        pending[name],
                        state[name],
                        cfg,
                        call,
                        retries,
                        limit,
                        spent,
                        sleep,
                        clock,
                        jitter,
                    )
                    print(f"[{i}/{len(rows)}] 완료 · 누적 추정 ${spent / UNIT:.6f}", flush=True)
                if inputs:
                    check(Path(inputs[0]).read_bytes() == source.raw, "실행 중 원본 변경")
            except (KeyboardInterrupt, ValueError, RuntimeError, TypeError, LookupError):
                finish(folder, source, rows, cfg, state, limit, batch_size, False)
                raise
            return finish(folder, source, rows, cfg, state, limit, batch_size, True)
