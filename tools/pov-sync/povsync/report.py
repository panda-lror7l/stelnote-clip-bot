"""검증한 결과만 원본 순서대로 게시한다."""

import json
import re
from collections import Counter

from .files import atomic, write_json

NAMES = ("pov-sync-result.json", "pov-events.patch.json", "summary.json", "Report.md")


def count_reasons(rows):
    return {
        "eventReasons": dict(Counter(r for e in rows for r in e["reasons"])),
        "viewReasons": dict(Counter(r for e in rows for v in e["views"] for r in v["reasons"])),
        "viewFailures": dict(Counter(r for e in rows for r in e["failures"].values())),
    }


def batch_stats(source, rows):
    indexes = [source.by_id[e["eventId"]] for e in rows]
    n = sum(e["status"] == "verified" for e in rows)
    return {"offsets": indexes, "events": len(rows), "verified": n, "skipped": len(rows) - n}


def report(folder, source, result, batches, *, attempts=None, budget=None, missing=()):
    rows = result["events"]
    counts = count_reasons(rows)
    info = {k: v for k, v in result.items() if k != "events"}
    info.update(counts, batches=batches, missingOffsets=list(missing), budget=budget)
    table = []
    lines = [
        "# 다른시점 검수",
        "",
        f"승격 {result['summary']['verified']}건 · 보류 {result['summary']['skipped']}건 · "
        f"미완료 {len(missing)}건 · 승격 영상 {result['summary']['promotedViews']}개",
        "",
        f"원본 SHA-256 `{source.sha}`",
        "",
    ]
    if budget:
        lines.append(f"누적 추정 ${budget['estimatedUsd']:.6f} / 유효 상한 ${budget['capUsd']:.6f}")
    if missing:
        lines.append("미완료 offset " + ", ".join(map(str, missing)))
    for label, values in zip(("이벤트 사유", "영상 사유", "수집·분석 실패"), counts.values()):
        lines += [
            "",
            label + "  " + (", ".join(f"{k} {n}" for k, n in sorted(values.items())) or "없음"),
        ]
    lines += [
        "",
        "## 배치별 결과",
        "",
        "|배치|offset 범위|처리|승격|보류|",
        "|---:|---|---:|---:|---:|",
    ]
    for i, b in enumerate(batches, 1):
        ix = b["offsets"]
        lines.append(f"|{i}|{min(ix)}–{max(ix)}|{len(ix)}|{b['verified']}|{b['skipped']}|")
    lines += [
        "",
        "## 이벤트별 결과",
        "",
        "|offset|이벤트|상태|신뢰도|쌍별 표/창|앵커 전→후|호출|사유|",
        "|---:|---|---|---:|---|---|---:|---|",
    ]
    for row in rows:
        name = row["eventId"]
        index = source.by_id[name]
        history = (attempts or {}).get(name, [])
        votes = [f"{e['votes']}/{len(e['windows'])}" for e in row["lags"]]
        shifts = [f"{v['oldAnchor']}→{v['newAnchor']}" for v in row["views"]]
        table.append(
            dict(
                offset=index,
                eventId=name,
                status=row["status"],
                confidence=row["confidence"],
                votes=votes,
                anchors=shifts,
                reasons=row["reasons"],
                attempts=history,
            )
        )
        safe_name = re.sub(r"[^\w.-]", "_", name)
        state = "승격" if row["status"] == "verified" else "보류"
        calls = len(history) if attempts is not None else "-"
        lines.append(
            f"|{index}|{safe_name}|{state}|{row['confidence']:.3f}|{', '.join(votes)}|"
            f"{', '.join(shifts)}|{calls}|{', '.join(row['reasons'])}|"
        )
    write_json(folder / NAMES[2], dict(info, events=table))
    atomic(folder / NAMES[3], ("\n".join(lines) + "\n").encode())


def publish(folder, source, result, patch, batches, **details):
    report(folder, source, result, batches, **details)
    for name, data in zip(NAMES, (result, patch)):
        write_json(folder / name, data)
    print(json.dumps(result["summary"], ensure_ascii=False))
