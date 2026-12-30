import json
import os

import pytest
from conftest import event, fixture

from merge_batches import main as merge_cli
from merge_batches import merge
from povsync.batch import bundle
from povsync.cli import entry
from povsync.files import Source, strict_json, write_json
from povsync.presets import load_preset
from povsync.validation import apply_checked, review, validate


def proposal(tmp_path):
    cfg = load_preset()
    src, r, p = fixture(event(), [6], cfg)
    r["mode"] = p["mode"] = "public"
    dst = tmp_path / "copy.js"
    dst.write_bytes(src.raw)
    return dst, src, r, p, cfg


def test_cli_reports_and_no_clobber(tmp_path, capsys):
    f, s, r, p, cfg = proposal(tmp_path)
    for i in ["", ".1"]:
        (tmp_path / f"copy.js.{s.sha[:12]}.bak{i}").write_text("보존")
    args = ["--events", str(f), "--out", str(tmp_path / "r"), "--patch", str(tmp_path / "p")]
    write_json(tmp_path / "r", r)
    write_json(tmp_path / "p", p)

    def cli(*args2):
        assert entry("apply", args + list(args2)) == 0
        return json.loads(capsys.readouterr().out)

    dry = cli()
    assert dry["dryRun"] and dry["promotedViews"] == 2 and dry["backup"] is None
    assert dry["changes"][1]["after"] == ["verified", 6] and f.read_bytes() == s.raw
    applied = cli("--apply")
    assert applied["written"] and applied["afterSha256"] == Source(f.read_bytes()).sha
    bak = tmp_path / applied["backup"]
    assert bak.name.endswith(".bak.2") and bak.read_bytes() == s.raw
    for i in ["", ".1"]:
        assert (tmp_path / f"copy.js.{s.sha[:12]}.bak{i}").read_text() == "보존"
    preview = cli("--rollback", str(bak))
    assert preview["restoredViews"] == 2 and preview["afterSha256"] == s.sha
    assert preview["changes"][1]["before"] == ["verified", 6] and f.read_bytes() != s.raw
    rollback = cli("--rollback", str(bak), "--apply")
    assert rollback["written"] and rollback["restoredViews"] == 2
    assert (tmp_path / rollback["backup"]).read_bytes() == s.render(p["changes"])
    assert bak.read_bytes() == f.read_bytes() == s.raw


@pytest.mark.parametrize(
    "case", ["edit", "partial", "backup", "unrelated", "double", "symlink", "hardlink"]
)
def test_rollback_rejects_mismatches(tmp_path, case):
    f, s, r, p, cfg = proposal(tmp_path)
    bak = apply_checked(f, s, r, p, cfg)
    if case == "edit":
        f.write_bytes(f.read_bytes() + b"\n")
    if case == "partial":
        f.write_bytes(f.read_bytes().replace(b"verified", b"estimated", 1))
    if case == "backup":
        bak.write_bytes(s.raw + b"\n")
    if case == "unrelated":
        bak = tmp_path / "other.bak"
        bak.write_bytes(s.raw)
    if case == "double":
        f.write_bytes(s.raw)
    if case == "symlink":
        bak.unlink()
        bak.symlink_to(f)
    if case == "hardlink":
        os.link(bak, tmp_path / "hard")
    prev = f.read_bytes()
    with pytest.raises(ValueError):
        review(f, Source(prev), r, p, cfg, rollback=bak, write=True)
    assert f.read_bytes() == prev


def test_file_lock_and_failed_replace(tmp_path, monkeypatch):
    f, s, r, p, cfg = proposal(tmp_path)
    lock = tmp_path / "copy.js.pov.lock"
    lock.touch()
    with pytest.raises(FileExistsError):
        apply_checked(f, s, r, p, cfg)
    assert lock.exists() and f.read_bytes() == s.raw
    lock.unlink()

    def broken(tmp, dest):
        assert f.parent == dest.parent and os.path.dirname(tmp) == str(f.parent)
        raise OSError("교체 불가")

    monkeypatch.setattr("povsync.files.os.replace", broken)
    with pytest.raises(OSError):
        apply_checked(f, s, r, p, cfg)
    assert f.read_bytes() == s.raw and not lock.exists()
    assert len(list(tmp_path.iterdir())) == 2


@pytest.mark.parametrize(
    "case", ["source", "result", "patch", "views", "events", "groups", "duplicate"]
)
def test_reject_partial_or_corrupt_apply(tmp_path, case):
    f, s, r, p, cfg = proposal(tmp_path)
    if case == "source":
        f.write_bytes(s.raw + b" ")
    if case == "result":
        r["sourceSha256"] = "0" * 64
    if case == "patch":
        p["sourceSha256"] = "0" * 64
    if case == "views":
        p["changes"][0]["after"]["views"][0]["status"] = "estimated"
    if case == "events":
        p["changes"].clear()
    if case == "groups":
        r["events"][0]["groups"][0]["kept"].pop()
    if case == "duplicate":
        p["changes"] *= 2
    old = f.read_bytes()
    with pytest.raises(ValueError):
        apply_checked(f, s, r, p, cfg)
    assert f.read_bytes() == old and list(tmp_path.iterdir()) == [f]


def chunks(n=4):
    cfg = load_preset()
    events = [{**event(), "eventId": f"case-{i}"} for i in range(n)]
    src = Source(("export default " + json.dumps(events) + ";").encode())
    parts = []
    for e in events:
        _, r, p = fixture(e, [1], cfg)
        r["sourceSha256"] = p["sourceSha256"] = src.sha
        parts.append((r, p))
    return src, cfg, parts


def test_merge_missing_range_and_complete_coverage_required(tmp_path):
    src, cfg, parts = chunks()
    f = tmp_path / "e.js"
    f.write_bytes(src.raw)
    with pytest.raises(ValueError, match="offset 1-2"):
        merge(src, cfg, [parts[0], parts[-1]])
    with pytest.raises(ValueError):
        apply_checked(f, src, *parts[0], cfg, True)
    assert f.read_bytes() == src.raw
    result, patch = merge(src, cfg, parts[::-1])
    assert validate(src, result, patch, cfg)["events"] == 4
    assert [r["eventId"] for r in result["events"]] == list(src.by_id)


@pytest.mark.parametrize("kind", ["mode", "source", "config", "duplicate", "missing", "extra"])
def test_merge_boundaries(kind):
    src, cfg, parts = chunks()
    if kind == "duplicate":
        parts.extend(parts[:1])
    if kind == "missing":
        parts.pop()
    if kind == "extra":
        parts[2][1]["junk"] = True
    for doc in parts[1]:
        if kind == "mode":
            doc["mode"] = "public"
        if kind == "source":
            doc["sourceSha256"] = "0" * 64
        if kind == "config":
            doc["config"]["threshold"] = 0.12
    with pytest.raises(ValueError):
        merge(src, cfg, parts)


def test_merge_directories_and_partial_validation(tmp_path):
    src, cfg, parts = chunks(2)
    path = tmp_path / "data.js"
    path.write_bytes(src.raw)
    dirs = []
    out = tmp_path / "combined"
    for i, (r, p) in enumerate(parts):
        folder = tmp_path / str(i)
        write_json(folder / "pov-sync-result.json", r)
        write_json(folder / "pov-events.patch.json", p)
        dirs.append(str(folder))
    common = ["--events", str(path), "--output-dir", str(out)]
    with pytest.raises(ValueError):
        merge_cli(common + dirs[:1])
    assert not out.exists()
    assert merge_cli(common + dirs[::-1]) == 0
    stats = strict_json((out / "summary.json").read_bytes())
    assert len(stats["batches"]) == 2 and stats["summary"]["verified"] == 2
    args = [
        "--events",
        str(path),
        "--out",
        dirs[0] + "/pov-sync-result.json",
        "--patch",
        dirs[0] + "/pov-events.patch.json",
    ]
    assert entry("validate", args) == 1
    assert entry("validate", args + ["--limit", "1"]) == 0


def test_no_changes_no_backup(tmp_path):
    f, s, r, p, cfg = proposal(tmp_path)
    from povsync.batch import assess

    record = assess(s.events[0], {"0": "not_public"}, [], cfg)
    r, p = bundle(s, cfg, [record], "public")
    assert not review(f, s, r, p, cfg, write=True)["written"]
    assert list(tmp_path.iterdir()) == [f]


def test_shipped_demo_valid():
    from pathlib import Path

    base = Path(__file__).resolve().parents[1] / "examples" / "demo-output"
    src = Source((base / "events.js").read_bytes())
    r, p = [
        strict_json((base / name).read_bytes())
        for name in ["pov-sync-result.json", "pov-events.patch.json"]
    ]
    assert validate(src, r, p, load_preset(base / "config.json"))["promotedViews"] == 2
    assert r["events"][0]["anchors"] == {"0": 0, "1": 41}
