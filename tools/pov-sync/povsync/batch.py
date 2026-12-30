import re
from collections import Counter
from copy import deepcopy
from dataclasses import asdict
from datetime import UTC, datetime
from http.client import HTTPException
from itertools import combinations

from .config import check, integer, starts
from .decision import decide
from .files import same
from .graph import anchors, solve
from .media import FAILURES, MediaError


def valid_date(s):
    v = datetime.fromisoformat(s)
    check(v.tzinfo is not None, "timezone")
    return v


def metadata(e):
    check(
        type(e.get("title")) is str and valid_date(e["start"]) < valid_date(e["end"]),
        "event metadata",
    )
    check(
        type(e.get("scenes")) is list
        and all(
            type(s) is dict and type(s.get("title")) is str and integer(s.get("delta"))
            for s in e["scenes"]
        ),
        "scenes",
    )
    check(type(e.get("views")) is list and 2 <= len(e["views"]) <= 9, "views")
    vset = set()
    videos = set()

    def validate(v):
        check(
            type(v) is dict
            and type(v.get("videoId")) is str
            and re.fullmatch(r"[0-9]{1,20}", v["videoId"]),
            "videoId",
        )
        check(v["videoId"] not in videos, "duplicate video")
        videos.add(v["videoId"])
        check(
            integer(v.get("duration")) and integer(v.get("anchor")) and v["anchor"] < v["duration"],
            "invalid_anchor_duration",
        )
        check(
            v.get("status") in ("pending", "verified", "estimated")
            and type(v.get("published")) is bool,
            "status/published",
        )

    for v in e["views"]:
        check(
            type(v) is dict
            and type(v.get("member")) is str
            and v["member"]
            and v["member"] not in vset,
            "member",
        )
        vset.add(v["member"])
        parts = v.get("segments", [])
        check(type(parts) is list, "segments")
        if not parts or any(k in v for k in ["videoId", "duration", "anchor"]):
            validate(v)
            if parts:
                videos.remove(v["videoId"])  # 상위 영상과 첫 회차의 ID는 같을 수 있다.
        else:
            check(
                v.get("status", "estimated") in ("estimated", "verified", "pending")
                and type(v.get("published", True)) is bool,
                "parent",
            )
        labels = set()
        for p in parts:
            validate(p)
            check(integer(p.get("part")) and p["part"] > 0 and p["part"] not in labels, "part")
            labels.add(p["part"])


def invalid(e):
    try:
        metadata(e)
        return None
    except (KeyError, TypeError, ValueError, AttributeError, OverflowError) as exc:
        return (
            "invalid_anchor_duration" if str(exc) == "invalid_anchor_duration" else "invalid_schema"
        )


def exclusion(v):
    if v.get("deleted") or v.get("isDeleted") or v.get("removed"):
        return "deleted"
    if not v.get("published", True) or v.get("private") or v.get("isPrivate"):
        return "not_public"
    if v.get("status") == "pending":
        return "pending"
    if v.get("status") == "verified":
        return "already_verified"
    return None


def layout(e):
    nodes = {}
    blocks = {}
    skipped = {}
    for i, v in enumerate(e["views"]):
        pieces = v.get("segments") or [v]
        for j, part in enumerate(pieces):
            split = part is not v
            k = f"{i}.{j}" if split else str(i)
            nodes[k] = {**part, "member": v["member"]}
            reason = exclusion(v) or exclusion(part)
            if (
                reason == "already_verified"
                and part["status"] == "verified"
                and exclusion(part) == "already_verified"
            ):
                reason = None
            if reason:
                skipped[k] = reason
            else:
                blocks.setdefault(part["part"] if split else None, []).append(k)
    plain = blocks.pop(None, [])
    groups = []

    def pending(keys):
        return any(nodes[k]["status"] == "estimated" for k in keys)

    if len(plain) > 1 and pending(plain):
        groups.append((None, plain, None))
    for label, keys in sorted(blocks.items()):
        # 같은 회차끼리 맞추고 단일 영상을 공통 기준으로 쓴다.
        pin = next(
            (k for k in plain if nodes[k]["status"] == "verified"), plain[0] if plain else None
        )
        group = ([pin] if pin else []) + keys
        if pending(group):
            groups.append((label, group, pin))
    for k, v in nodes.items():
        if v["status"] == "verified" and not any(k in group for _, group, _ in groups):
            skipped.setdefault(k, "already_verified")
    if not groups:
        groups = [(None, [], None)]
    return nodes, groups, skipped


def plan(nodes, groups, cfg):
    jobs = []
    for _, keys, _ in groups:
        if len(keys) < 2:
            continue
        shared = starts([nodes[k] for k in keys], cfg)
        for i, j in combinations(keys, 2):
            jobs.append((i, j, shared or starts([nodes[i], nodes[j]], cfg)))
    return jobs


def measurements(e, audio, cfg):
    if invalid(e):
        return {}, []
    nodes, groups, _ = layout(e)
    return measure_jobs(nodes, plan(nodes, groups, cfg), audio, cfg)


def measure_jobs(nodes, jobs, audio, cfg):
    from .dsp import observe

    failures = {}
    pairs = []
    for i, j, times in jobs:
        windows = []
        for start in times:
            samples = []
            for k in (i, j):
                if k in failures:
                    break
                try:
                    samples.append(audio.get(nodes[k], nodes[k]["anchor"] + start))
                except MediaError as err:
                    failures[k] = str(err) if str(err) in FAILURES else "media_error"
                    break
                except (TimeoutError, ConnectionError, HTTPException):
                    failures[k] = "network_error"
                    break
                except (
                    OSError,
                    ValueError,
                    TypeError,
                    LookupError,
                    ArithmeticError,
                    AttributeError,
                    RuntimeError,
                ):
                    failures[k] = "media_error"
                    break
            if len(samples) != 2:
                break
            try:
                obs = observe(*samples, cfg)
            except (
                OSError,
                HTTPException,
                ValueError,
                TypeError,
                LookupError,
                ArithmeticError,
                AttributeError,
                RuntimeError,
            ):
                failures[i] = failures[j] = "analysis_error"
                break
            windows.append({"start": start, "observation": obs})
        pairs.append({"left": i, "right": j, "windows": windows})
    return failures, [p for p in pairs if not {p["left"], p["right"]}.intersection(failures)]


def part_at(views, key):
    index, *sub = map(int, key.split("."))
    return views[index]["segments"][sub[0]] if sub else views[index]


def assess(e, failures, pairs, cfg):
    result = {
        "eventId": e["eventId"],
        "status": "skipped",
        "confidence": 0.0,
        "method": [],
        "lags": [],
        "anchors": {},
        "reasons": [],
        "views": [],
        "failures": failures,
        "groups": [],
    }
    error = invalid(e)
    if error:
        check(same(failures, {}) and same(pairs, []), "invalid event with measurements")
        result["reasons"] = [error]
        return result, None
    nodes, groups, excluded = layout(e)
    check(
        type(failures) is dict
        and all(k in nodes and k not in excluded and v in FAILURES for k, v in failures.items()),
        "invalid failure",
    )
    jobs = [j for j in plan(nodes, groups, cfg) if not set(j[:2]).intersection(failures)]
    check(type(pairs) is list and len(jobs) == len(pairs), "missing pair")
    edges = []
    for (i, j, times), pair in zip(jobs, pairs):
        windows = pair["windows"]
        check(
            same([i, j], [pair["left"], pair["right"]])
            and type(windows) is list
            and same([w["start"] for w in windows], times)
            and all(set(w) == {"start", "observation"} for w in windows),
            "lag window mismatch",
        )
        edge = decide(i, j, windows, cfg)
        d = edge["residual"]
        edge["anchorDifference"] = (
            None if d is None else nodes[j]["anchor"] - nodes[i]["anchor"] + d
        )
        edges.append(edge)
    result["lags"] = edges
    why = {k: set() for k in nodes}
    for k, reason in {**excluded, **failures}.items():
        why[k].add(reason)
    reasons = {r for edge in edges for r in edge["reasons"]}
    methods = set()
    promoted = {}
    for label, keys, pin in groups:
        available = [k for k in keys if k not in failures]
        block = [edge for edge in edges if edge["left"] in available and edge["right"] in available]
        keep, matrix, cycles, problem = solve(available, block)
        locked = {k: nodes[k]["anchor"] for k in keys if nodes[k]["status"] == "verified"}
        if pin:
            locked[pin] = promoted[pin][0] if pin in promoted else nodes[pin]["anchor"]
            if (
                label is not None
                and any(p is None and pin in g for p, g, _ in groups)
                and pin not in promoted
                and nodes[pin]["status"] != "verified"
            ):
                problem = "missing_reference"
                keep = []
        fixed = next(iter(locked.items()), None)
        new = anchors(keep, matrix, nodes, fixed)
        if keep and (
            any(new.get(k) != t for k, t in locked.items())
            or all(nodes[k]["status"] == "verified" for k in keep)
        ):
            problem = "fixed_reference_conflict"
            keep = []
        if keep and not new:
            problem = "anchor_out_of_range"
            keep = []
        if problem:
            reasons.add(problem)
        if cycles:
            reasons.add("cycle_conflict")
        for k in available:
            if k not in keep:
                why[k].add(problem or "outlier")
        if keep:
            for edge in block:
                if edge["left"] in keep and edge["right"] in keep:
                    methods.update(edge["method"])
            for k in keep:
                if nodes[k]["status"] == "verified":
                    continue
                conf = min(
                    edge["confidence"]
                    for edge in block
                    if k in (edge["left"], edge["right"])
                    and edge["left"] in keep
                    and edge["right"] in keep
                )
                promoted[k] = (new[k], min(promoted.get(k, (0, 1.0))[1], conf))
        result["groups"].append(
            {
                "part": label,
                "reference": (fixed[0] if fixed else keep[0]) if keep else None,
                "matrix": matrix,
                "cycles": cycles,
                "kept": keep,
                "excluded": [k for k in keys if k not in keep],
            }
        )
    before = {k: e[k] for k in ("views", "scenes")}
    after = deepcopy(before)
    for k, v in nodes.items():
        anchor, quality = promoted.get(k, (v["anchor"], 0.0))
        if k in promoted:
            part_at(after["views"], k).update(anchor=anchor, status="verified")
        elif v["status"] == "verified" and not why[k]:
            why[k].add("already_verified")
        elif not why[k]:
            why[k].add("insufficient_views")
        reasons.update(why[k])
        result["anchors"][k] = anchor
        result["views"].append(
            {
                "key": k,
                "member": v["member"],
                "videoId": v["videoId"],
                "part": v.get("part"),
                "oldAnchor": v["anchor"],
                "newAnchor": anchor,
                "confidence": quality,
                "status": part_at(after["views"], k)["status"],
                "reasons": sorted(why[k]),
            }
        )
    result.update(reasons=sorted(reasons), method=sorted(methods))
    if not promoted:
        return result, None
    if any(k not in promoted and v["status"] != "verified" for k, v in nodes.items()):
        result["reasons"] = sorted(reasons | {"partial"})
    confidence = min(x[1] for x in promoted.values())
    result.update(status="verified", confidence=confidence)
    return result, {
        "eventId": e["eventId"],
        "before": before,
        "after": after,
        "confidence": confidence,
        "reasons": result["reasons"],
    }


def summary(results, changes):
    shifts = []
    ids = {c["eventId"]: c for c in changes}
    total = sum(len(e["views"]) for e in results)
    for e in results:
        if e["eventId"] not in ids:
            continue
        before = ids[e["eventId"]]["before"]["views"]
        for v in e["views"]:
            if v["status"] == "verified" and part_at(before, v["key"])["status"] == "estimated":
                shifts.append(v["newAnchor"] - v["oldAnchor"])
    return {
        "events": len(results),
        "verified": len(changes),
        "skipped": len(results) - len(changes),
        "views": total,
        "promotedViews": len(shifts),
        "unchangedViews": total - len(shifts),
        "changedAnchors": sum(x != 0 for x in shifts),
        "maxAbsShift": max(map(abs, shifts), default=0),
        "sumAbsShift": sum(map(abs, shifts)),
        "reasons": dict(Counter(r for e in results for r in e["reasons"])),
    }


def hold_partial(row, change):
    if not change or "partial" not in row["reasons"]:
        return row, change
    row = deepcopy(row)
    row.update(status="skipped", confidence=0.0)
    for v in row["views"]:
        key = v["key"]
        status = part_at(change["before"]["views"], key)["status"]
        if status != v["status"]:
            v.update(status=status, confidence=0.0, newAnchor=v["oldAnchor"], reasons=["partial"])
            row["anchors"][key] = v["oldAnchor"]
    return row, None


def bundle(source, cfg, records, mode, timestamp=None):
    # 공개 데이터에서는 일부 멤버만 맞으면 이벤트 전체를 보류한다.
    if mode == "public":
        records = [hold_partial(row, change) for row, change in records]
    results = [x for x, _ in records]
    changes = [y for _, y in records if y]
    common = {
        "schemaVersion": 1,
        "sourceSha256": source.sha,
        "mode": mode,
        "config": asdict(cfg),
        "generatedAt": timestamp or datetime.now(UTC).isoformat(),
        "summary": summary(results, changes),
    }
    return dict(**common, events=results), dict(**common, changes=changes)
