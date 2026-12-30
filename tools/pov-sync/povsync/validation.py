"""측정 근거를 다시 계산하고 파일 하나만 교체한다."""

import hashlib
import os
import stat
from pathlib import Path

from .batch import assess, bundle, metadata, part_at, valid_date
from .config import check
from .files import Source, atomic, coverage, disjoint, exclusive, same


def validate(source, result, patch, cfg, *, expected_ids=None):
    check(
        result["sourceSha256"] == source.sha and patch["sourceSha256"] == source.sha,
        "source hash mismatch",
    )
    check(same(result["config"], vars(cfg)) and same(patch["config"], vars(cfg)), "policy mismatch")
    check(result["mode"] in ("public", "local"), "bad mode")
    valid_date(result["generatedAt"])
    check(type(result["events"]) is list and type(patch["changes"]) is list, "missing lists")
    coverage(source, (r["eventId"] for r in result["events"]), expected_ids)
    order = -1
    records = []
    for row in result["events"]:
        i = source.by_id[row["eventId"]]
        check(i > order, "duplicate or unordered eventId")
        order = i
        check(type(row["lags"]) is list, "invalid lags")
        evidence = [{k: edge[k] for k in ("left", "right", "windows")} for edge in row["lags"]]
        records.append(assess(source.events[i], row["failures"], evidence, cfg))
    expected_result, expected_patch = bundle(
        source, cfg, records, result["mode"], result["generatedAt"]
    )
    check(same(result, expected_result), "result evidence, schema or summary mismatch")
    check(same(patch, expected_patch), "patch inconsistent with source or evidence")
    indexes = {e["eventId"]: e for e in result["events"]}
    for c in patch["changes"]:
        orig = source.events[source.by_id[c["eventId"]]]
        check(
            c["confidence"] >= cfg.threshold and same(c["before"]["scenes"], c["after"]["scenes"]),
            "policy/scenes",
        )
        metadata({**orig, **c["after"]})
        for v in indexes[c["eventId"]]["views"]:
            old, new = [part_at(c[side]["views"], v["key"]) for side in ("before", "after")]
            if same(old, new):
                continue
            check(
                old["published"] is True
                and old["status"] == "estimated"
                and new["status"] == "verified"
                and v["confidence"] >= cfg.threshold
                and same({**old, "status": "verified", "anchor": v["newAnchor"]}, new),
                "invalid transition",
            )
    return result["summary"]


def backup_copy(path, data, digest):
    base = path.name + "." + digest[:12] + ".bak"
    for n in range(10000):
        name = path.with_name(base if n == 0 else f"{base}.{n}")
        try:
            handle = name.open("xb")
        except FileExistsError:
            continue
        with handle:
            os.fchmod(handle.fileno(), 0o600)
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        check(name.read_bytes() == data, "백업 확인 실패")
        return name
    raise ValueError("백업 이름 소진")


def regular(path):
    check(not path.is_symlink() and path.is_file() and path.stat().st_nlink == 1, "일반 파일 필요")
    return path.read_bytes()


def replace_checked(path, before, after, restore=None):
    path = Path(path)
    lock = path.with_name(path.name + ".pov.lock")
    with exclusive(lock):
        check(regular(path) == before, "검토 후 원본 변경")
        mode = stat.S_IMODE(path.stat().st_mode)
        backup = backup_copy(path, before, hashlib.sha256(before).hexdigest())
        if restore:
            check(regular(restore) == after, "복원 파일 변경")
        check(regular(path) == before, "백업 중 원본 변경")
        atomic(path, after, mode)
        check(regular(path) == after, "교체 후 확인 실패")
        return backup


def review(path, source, result, patch, cfg, *, rollback=None, write=False, allow_local=False):
    path = Path(path)
    if rollback:
        rollback = Path(rollback)
        disjoint(path, rollback)
        check(rollback.parent.resolve() == path.parent.resolve(), "같은 폴더의 백업 필요")
        original = Source(regular(rollback))
        prefix = path.name + "." + original.sha[:12] + ".bak"
        check(
            rollback.name == prefix
            or (
                rollback.name.startswith(prefix + ".")
                and rollback.name[len(prefix) + 1 :].isdigit()
            ),
            "백업 이름 불일치",
        )
    else:
        original = source
    stats = validate(original, result, patch, cfg)
    for event in original.events:
        metadata(event)
    rendered = original.render(patch["changes"])
    before, after = (rendered, original.raw) if rollback else (original.raw, rendered)
    check(source.raw == before and regular(path) == before, "부분 적용 또는 원본 변경")
    changes = []
    for row in result["events"]:
        for v in row["views"]:
            key = v["key"]
            old = part_at(original.events[original.by_id[row["eventId"]]]["views"], key)
            if old["status"] == v["status"]:
                continue
            pair = [[old["status"], old["anchor"]], [v["status"], v["newAnchor"]]]
            if rollback:
                pair.reverse()
            changes.append(
                dict(
                    eventId=row["eventId"],
                    member=v["member"],
                    part=v["part"],
                    before=pair[0],
                    after=pair[1],
                )
            )
    check(len(changes) == stats["promotedViews"], "승격 건수 불일치")
    backup = None
    if write and changes:
        check(result["mode"] == "public" or allow_local, "합성 자료는 --allow-local-apply 필요")
        backup = replace_checked(path, before, after, rollback)
    return dict(
        operation="rollback" if rollback else "apply",
        dryRun=not write,
        written=bool(backup),
        backup=backup.name if backup else None,
        beforeSha256=hashlib.sha256(before).hexdigest(),
        afterSha256=hashlib.sha256(after).hexdigest(),
        changedEvents=stats["verified"],
        promotedViews=0 if rollback else len(changes),
        restoredViews=len(changes) if rollback else 0,
        changes=changes,
    )


def apply_checked(path, source, result, patch, cfg, allow_local=False):
    info = review(path, source, result, patch, cfg, write=True, allow_local=allow_local)
    return Path(path).with_name(info["backup"]) if info["backup"] else None
