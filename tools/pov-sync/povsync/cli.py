import argparse
import json
import sys
from dataclasses import asdict
from pathlib import Path

from .batch import assess, bundle, measurements
from .config import Config, check, safe_error
from .files import Source, disjoint, strict_json, write_json
from .presets import DEFAULT, load_preset, preset_path
from .validation import review, validate


def parser(operation):
    p = argparse.ArgumentParser(description=operation)
    p.add_argument("--events", type=Path, default=Path("src/data/pov-events.js"))
    p.add_argument("--out", "--result", dest="out", type=Path, default=Path("pov-sync-result.json"))
    p.add_argument("--patch", type=Path, default=Path("pov-events.patch.json"))
    policy = p.add_mutually_exclusive_group()
    policy.add_argument("--config", type=Path)
    policy.add_argument("--preset", help="balanced-2x12, strict-2x12 또는 JSON 경로")
    for key, val in asdict(Config()).items():
        p.add_argument(
            "--" + key.replace("_", "-"), type=type(val), default=None, help="설정값 덮어쓰기"
        )
    if operation != "validate":
        g = p.add_mutually_exclusive_group()
        g.add_argument("--dry-run", action="store_true", help="기본값. 원본 수정 안 함")
        g.add_argument("--apply", action="store_true", help="검증 직후 로컬 복사본만 수정")
        p.add_argument("--allow-local-apply", action="store_true")
    if operation == "apply":
        p.add_argument("--rollback", type=Path, help="복원할 백업 경로. 기본은 미리보기")
    if operation == "sync":
        p.add_argument("--cache-dir", type=Path, default=Path(".pov-cache"))
        p.add_argument(
            "--audio-dir", type=Path, help="테스트용 <videoId>.wav 또는 .flac. 네트워크 차단"
        )
    if operation != "apply":
        p.add_argument("--limit", type=int)
        p.add_argument("--only-event")
        p.add_argument("--offset", type=int, default=0)
    return p


def options(a):
    overrides = {k: getattr(a, k) for k in vars(Config()) if getattr(a, k, None) is not None}
    return load_preset(a.config or a.preset or DEFAULT, **overrides)


def select(source, limit=None, only=None, offset=0):
    check((limit is None or limit > 0) and offset >= 0, "limit/offset")
    rows = [e for e in source.events if only is None or e["eventId"] == only]
    rows = rows[offset:][:limit]
    check(bool(rows), "선택한 이벤트가 없습니다")
    return rows


def process(source, events, audio, cfg):
    records = []
    for idx, e in enumerate(events, 1):
        failed, pairs = measurements(e, audio, cfg)
        row, change = assess(e, failed, pairs, cfg)
        records.append((row, change))
        print(
            f"[{idx}/{len(events)}] {row['status']} score={row['confidence']:.3f} "
            f"reasons={','.join(row['reasons'])} cache={audio.hits}/{audio.hits + audio.misses}",
            file=sys.stderr,
            flush=True,
        )
    return bundle(source, cfg, records, "local" if audio.local else "public")


def command(operation, argv=None):
    a = parser(operation).parse_args(argv)
    rollback = getattr(a, "rollback", None)
    disjoint(
        a.events,
        a.out,
        a.patch,
        preset_path(a.config or a.preset or DEFAULT),
        *([rollback] if rollback else []),
    )
    src = Source(a.events.read_bytes())
    cfg = options(a)
    expected = None
    if operation != "apply":
        rows = select(src, a.limit, a.only_event, a.offset)
        expected = [e["eventId"] for e in rows]
    if operation == "sync":
        from .media import Audio

        check(
            all(".bak" not in x.name and not x.name.endswith(".lock") for x in (a.out, a.patch)),
            "백업·잠금 경로 사용 금지",
        )
        if a.audio_dir:
            check(a.audio_dir.is_dir(), "missing audio directory")
        audio = Audio(a.cache_dir, cfg, a.audio_dir)
        result, patch = process(src, rows, audio, cfg)
        validate(src, result, patch, cfg, expected_ids=expected)
        write_json(a.out, result)
        write_json(a.patch, patch)
    result, patch = [strict_json(p.read_bytes()) for p in (a.out, a.patch)]
    if operation == "apply" or getattr(a, "apply", False):
        stats = review(
            a.events,
            src,
            result,
            patch,
            cfg,
            rollback=rollback,
            write=a.apply,
            allow_local=a.allow_local_apply,
        )
    else:
        stats = validate(src, result, patch, cfg, expected_ids=expected)
    print(json.dumps(stats, ensure_ascii=False))
    return 0


def entry(operation, argv=None):
    try:
        return command(operation, argv)
    except (
        OSError,
        ValueError,
        TypeError,
        LookupError,
        ArithmeticError,
        AttributeError,
        RecursionError,
    ) as exc:
        print("검증 또는 파일 처리 실패", safe_error(exc), file=sys.stderr)
        return 1
