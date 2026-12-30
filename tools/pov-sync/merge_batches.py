"""배치별 근거를 다시 계산하고 원본 순서로 합친다."""

import argparse
import sys
from pathlib import Path

from povsync.batch import bundle
from povsync.cli import select
from povsync.config import check, safe_error
from povsync.files import Source, batch_lock, disjoint, strict_json
from povsync.presets import DEFAULT, load_preset, preset_path
from povsync.report import NAMES, batch_stats, publish
from povsync.validation import validate


def merge(source, cfg, inputs, *, expected_ids=None):
    records = {}
    mode = None
    for result, patch in inputs:
        ids = [r["eventId"] for r in result["events"]]
        validate(source, result, patch, cfg, expected_ids=ids)
        if mode is None:
            mode = result["mode"]
        check(mode == result["mode"], "mixed modes")
        changes = {c["eventId"]: c for c in patch["changes"]}
        for row in result["events"]:
            name = row["eventId"]
            check(name not in records, "overlapping batches")
            records[name] = row, changes.get(name)
    check(records, "empty batches")
    ordered = [records[k] for k in source.by_id if k in records]
    result, patch = bundle(source, cfg, ordered, mode)
    validate(source, result, patch, cfg, expected_ids=expected_ids)
    return result, patch


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--events", type=Path, required=True)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--config", type=Path)
    group.add_argument("--preset")
    parser.add_argument("--offset", type=int, default=0)
    parser.add_argument("--limit", type=int)
    parser.add_argument("--output-dir", type=Path, default=Path("merged"))
    parser.add_argument("batches", type=Path, nargs="+")
    a = parser.parse_args(argv)
    src = Source(a.events.read_bytes())
    policy = a.config or a.preset or DEFAULT
    cfg = load_preset(policy)
    expected = [e["eventId"] for e in select(src, a.limit, offset=a.offset)]
    out = a.output_dir
    disjoint(
        a.events,
        preset_path(policy),
        *(out / n for n in NAMES),
        *(folder / n for folder in a.batches for n in NAMES[:2]),
    )
    inputs = [[strict_json((folder / n).read_bytes()) for n in NAMES[:2]] for folder in a.batches]
    r, p = merge(src, cfg, inputs, expected_ids=expected)
    batches = [batch_stats(src, pair[0]["events"]) for pair in inputs]
    out.mkdir(parents=True, exist_ok=True)
    with batch_lock(out):
        check(not (out / "checkpoint.sqlite3").exists(), "체크포인트 폴더 사용 금지")
        check(a.events.read_bytes() == src.raw, "원본 변경")
        publish(out, src, r, p, batches)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        print("병합 실패", safe_error(exc), file=sys.stderr)
        sys.exit(1)
