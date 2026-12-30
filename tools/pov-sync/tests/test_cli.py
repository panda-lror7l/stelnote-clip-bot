import json
from pathlib import Path

from examples.make_demo import make
from povsync.cli import entry, select
from povsync.files import Source


def test_offline_ffmpeg_resume_and_apply(tmp_path, monkeypatch):
    demo = tmp_path / "local"
    make(demo)
    f = demo / "events.js"
    original = f.read_bytes()
    cache = tmp_path / "cache"
    args = [
        "--events",
        str(f),
        "--out",
        str(tmp_path / "r.json"),
        "--patch",
        str(tmp_path / "p.json"),
        "--config",
        str(demo / "config.json"),
    ]
    more = [
        "--audio-dir",
        str(demo),
        "--cache-dir",
        str(cache),
        "--only-event",
        "offline-demo",
        "--limit",
        "1",
    ]
    assert entry("sync", args + more) == 0 and f.read_bytes() == original
    assert entry("validate", args) == 0
    r = json.loads((tmp_path / "r.json").read_bytes())
    assert r["events"][0]["lags"][0]["residual"] == 37
    assert r["events"][0]["anchors"] == {"0": 0, "1": 41}
    assert len(list(cache.glob("*.s16"))) == 6

    def deny(*a, **kw):
        raise AssertionError("cache miss")

    monkeypatch.setattr("povsync.media.decode", deny)
    assert entry("sync", args + more) == 0
    assert entry("validate", args) == 0
    assert json.loads((tmp_path / "p.json").read_bytes())["summary"]["verified"] == 1
    assert entry("apply", args + ["--dry-run"]) == 0 and f.read_bytes() == original
    assert entry("apply", args + ["--apply", "--allow-local-apply"]) == 0
    assert Source(f.read_bytes()).events[0]["views"][1]["anchor"] == 41
    assert entry("validate", args) == 1


def test_brief_input_and_selection():
    s = Source((Path(__file__).parents[1] / "examples/brief-events.js").read_bytes())
    assert len(select(s, 1)[0]["views"]) == 2
    assert len(select(s, 1, offset=1)[0]["views"]) == 5


def test_bulk_synthetic_shape_isolation(tmp_path):
    from conftest import event

    rows = [{**event(2 if i < 8 else 3), "eventId": f"fixture-{i}"} for i in range(190)]
    f = tmp_path / "batch.js"
    f.write_text("export default " + json.dumps(rows) + ";")
    result = tmp_path / "r.json"
    args = ["--events", str(f), "--out", str(result), "--patch", str(tmp_path / "p.json")]
    assert (
        entry("sync", args + ["--audio-dir", str(tmp_path), "--cache-dir", str(tmp_path / "cache")])
        == 0
    )
    assert entry("validate", args) == 0
    summary = json.loads(result.read_bytes())["summary"]
    assert summary["skipped"] == 190 and summary["views"] == 562 and summary["promotedViews"] == 0


def test_merge_and_overlap_rejection():
    import pytest
    from conftest import event, fixture

    from merge_batches import merge
    from povsync.config import Config

    rows = [event(), {**event(), "eventId": "z"}]
    src = Source(("export default " + json.dumps(rows) + ";").encode())
    inputs = []
    for e in rows[::-1]:
        _, r, p = fixture(e, [10])
        r["sourceSha256"] = p["sourceSha256"] = src.sha
        inputs.append((r, p))
    result, patch = merge(src, Config(), inputs)
    assert result["summary"]["promotedViews"] == 4
    assert [c["eventId"] for c in patch["changes"]] == ["e", "z"]
    with pytest.raises(ValueError):
        merge(src, Config(), inputs * 2)
