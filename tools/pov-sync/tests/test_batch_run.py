import json
import sqlite3
from urllib.error import HTTPError

import pytest
from conftest import event, metric

import modal_sync_pov
from povsync import media
from povsync.checkpoint import FILE
from povsync.cost import RATE, RESERVE, UNIT, BudgetStop, ceiling, forecast
from povsync.files import Source, batch_lock, strict_json
from povsync.media import fetch as fetch_with_stub_transport
from povsync.presets import load_preset
from povsync.runner import delay, run, task
from povsync.validation import validate


def sample(count=2):
    rows = []
    for i in range(count):
        item = {**event(), "eventId": f"e-{i}"}
        for j, v in enumerate(item["views"]):
            v["videoId"] = str(1000 + 2 * i + j)
        rows.append(item)
    return Source(("export default " + json.dumps(rows) + ";").encode())


def good(nodes, jobs, settings):
    assert all(set(v) == {"anchor", "duration", "videoId"} for v in nodes.values())
    return {}, [
        {
            "left": a,
            "right": b,
            "windows": [{"start": t, "observation": {"wave": metric(3)}} for t in times],
        }
        for a, b, times in jobs
    ]


def dispatch(src, folder, call=good, **kwargs):
    opts = dict(sleep=lambda _: None, jitter=lambda: 0.5)
    opts.update(kwargs)
    return run(src, src.events, load_preset(), folder, call, **opts)


def report(path):
    return strict_json((path / "summary.json").read_bytes())


def test_presets_and_path(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    cfg = load_preset()
    assert (
        cfg.window,
        cfg.radius,
        cfg.windows,
        cfg.min_votes,
        cfg.max_spread,
        cfg.max_mad,
        cfg.threshold,
    ) == (60, 60, 12, 2, 0.9, 0.35, 0.84)
    assert load_preset("strict-2x12").threshold == 0.88
    p = tmp_path / "custom.json"
    p.write_text('{"threshold":0.991}')
    assert load_preset(str(p)).threshold == 0.991


@pytest.mark.parametrize(
    "bad",
    [
        '{"threshold":0}',
        '{"threshold":true}',
        '{"unknown":4}',
        '{"rate":8000,"rate":16000}',
        "[]",
        '{"windows":NaN}',
    ],
)
def test_reject_preset(tmp_path, bad):
    p = tmp_path / "p.json"
    p.write_text(bad)
    with pytest.raises(ValueError):
        load_preset(p)


def test_cli_local_plan(tmp_path, capsys):
    path = tmp_path / "e.js"
    path.write_bytes(sample().raw)
    out = tmp_path / "out"
    args = ["--events", str(path), "--output-dir", str(out)]
    assert modal_sync_pov.entry(args, lambda *_: pytest.fail()) == 0
    assert not out.exists() and "0.84" in capsys.readouterr().out
    assert modal_sync_pov.entry(args + ["--execute", "--limit", "1", "--offset", "1"], good) == 0
    assert report(out)["events"][0]["eventId"] == "e-1"


def test_190_synthetic_checkpoint_and_report(tmp_path):
    src = sample(190)
    calls = []

    def remote(n, j, c):
        calls.append(n["0"]["videoId"])
        return good(n, j, c)

    r, p = dispatch(src, tmp_path, remote)
    assert len(set(calls)) == 190
    assert validate(src, r, p, load_preset())["verified"] == 190
    r2, p2 = dispatch(src, tmp_path, remote)
    assert len(calls) == 190 and p2["changes"] == p["changes"]
    info = report(tmp_path)
    assert info["budget"]["attempts"] == 190
    assert len(info["batches"]) == 19 and len(info["events"]) == 190
    assert "12/12" in (tmp_path / "Report.md").read_text()
    assert r2["summary"]["promotedViews"] == 380


def test_abort_resume_and_unknown_charge(tmp_path):
    src = sample(3)
    called = []

    def remote(n, j, c):
        called.append(n["0"]["videoId"])
        if len(called) == 2:
            raise KeyboardInterrupt
        return good(n, j, c)

    with pytest.raises(KeyboardInterrupt):
        dispatch(src, tmp_path, remote)
    assert report(tmp_path)["missingOffsets"] == [1, 2]
    assert not (tmp_path / "pov-events.patch.json").exists()
    dispatch(src, tmp_path, remote)
    assert called == ["1000", "1002", "1002", "1004"]
    assert report(tmp_path)["budget"]["seconds"] == RESERVE + 3


@pytest.mark.parametrize(
    "kind", ["source", "order", "config", "retries", "mode", "corrupt", "missing"]
)
def test_resume_mismatch(tmp_path, kind):
    src = sample()
    dispatch(src, tmp_path)
    cfg = load_preset("strict-2x12" if kind == "config" else "balanced-2x12")
    if kind == "source":
        src = Source(src.raw + b"\n")
    if kind in {"mode", "corrupt", "missing"}:
        with sqlite3.connect(tmp_path / FILE) as db:
            if kind == "mode":
                db.execute("UPDATE policy SET data=replace(data,'public','local')")
            if kind == "corrupt":
                db.execute("UPDATE events SET data='{}'")
            if kind == "missing":
                db.execute("DELETE FROM events WHERE id='e-1'")
    rows = src.events[::-1] if kind == "order" else src.events
    with pytest.raises(ValueError):
        run(
            src,
            rows,
            cfg,
            tmp_path,
            lambda *_: pytest.fail(),
            retries=1 if kind == "retries" else 2,
        )


def test_concurrent_checkpoint_blocked(tmp_path):
    with batch_lock(tmp_path), pytest.raises(BlockingIOError):
        dispatch(sample(), tmp_path)


@pytest.mark.parametrize(
    "code,expected",
    [(429, "rate_limited"), (500, "server_error"), (503, "server_error"), (403, "http_denied")],
)
def test_fetch_codes(monkeypatch, code, expected):
    class Fake:
        def open(self, *a, **kw):
            raise HTTPError("https://test.naver.com/", code, "", {}, None)

    monkeypatch.setattr(media, "build_opener", lambda *_: Fake())
    with pytest.raises(media.MediaError, match=expected):
        fetch_with_stub_transport("https://test.naver.com/")


def test_actual_view_failure_then_success(tmp_path):
    waits = []
    calls = []

    def call(n, j, c):
        calls.append(1)
        if len(calls) == 1:
            return {"0": "rate_limited"}, []
        if len(calls) == 2:
            return {"1": "server_error"}, []
        return good(n, j, c)

    r, _ = dispatch(sample(1), tmp_path, call, sleep=waits.append)
    assert waits == [3, 6] and r["summary"]["verified"] == 1
    assert report(tmp_path)["budget"]["attemptFailures"] == {"rate_limited": 1, "server_error": 1}
    assert delay(5, lambda: 0.99) == 30


def test_permanent_failure_no_retry_and_no_leak(tmp_path, capsys):
    calls = []

    def bad(*_):
        calls.append(1)
        raise HTTPError("https://test.naver.com/?key=do_not_print", 403, "do_not_print", {}, None)

    r, p = dispatch(sample(1), tmp_path, bad)
    assert len(calls) == 1 and not p["changes"]
    counts = report(tmp_path)
    assert (
        counts["viewFailures"] == {"http_denied": 2} and counts["eventReasons"]["http_denied"] == 1
    )
    assert r["events"][0]["status"] == "skipped"
    assert "do_not_print" not in str(capsys.readouterr())
    assert all(b"do_not_print" not in f.read_bytes() for f in tmp_path.iterdir())


def test_retry_exhausted_then_manual_once(tmp_path):
    src = sample()
    calls = []

    def flaky(n, j, c):
        calls.append(n["0"]["videoId"])
        if calls[-1] == "1000" and len(calls) <= 3:
            raise TimeoutError()
        return good(n, j, c)

    r, _ = dispatch(src, tmp_path, flaky)
    assert r["summary"]["skipped"] == 1 and len(calls) == 4
    dispatch(src, tmp_path, flaky)
    assert len(calls) == 4
    r, _ = dispatch(src, tmp_path, flaky, retry_round=1)
    dispatch(src, tmp_path, flaky, retry_round=1)
    assert calls == ["1000"] * 3 + ["1002", "1000"] and r["summary"]["verified"] == 2


@pytest.mark.parametrize(
    "cap,used", [("NaN", 0), ("Infinity", 0), (-1, 0), (30, 0), (1, 29), (0, 0), (1, -1)]
)
def test_reject_unsafe_budget(cap, used):
    with pytest.raises(ValueError):
        ceiling(cap, used)


def test_forecast_and_month_guard(tmp_path):
    cfg = load_preset()
    assert forecast([([0] * 562, [0] * 694)], cfg) == (23400, 27000)
    assert ceiling(2, "28.5") == UNIT // 2
    with pytest.raises(BudgetStop):
        dispatch(sample(), tmp_path, lambda *_: pytest.fail(), other_usd="28.99")


def test_guard_midway_and_resume(tmp_path):
    calls = []
    src = sample()

    def remote(*args):
        calls.append(1)
        return good(*args)

    cap = RESERVE * RATE / UNIT
    with pytest.raises(BudgetStop):
        dispatch(src, tmp_path, remote, max_usd=cap)
    assert len(calls) == 1 and report(tmp_path)["missingOffsets"] == [1]
    with pytest.raises(BudgetStop):
        dispatch(src, tmp_path, remote, max_usd=cap)
    dispatch(src, tmp_path, remote)
    assert len(calls) == 2 and report(tmp_path)["budget"]["attempts"] == 2


def test_budget_stops_retry(tmp_path):
    src = sample(1)

    def timeout(*_):
        raise TimeoutError

    with pytest.raises(BudgetStop):
        dispatch(src, tmp_path, timeout, max_usd="0.1")
    assert report(tmp_path)["budget"]["attempts"] == 1
    dispatch(src, tmp_path, good)
    assert report(tmp_path)["budget"]["attempts"] == 2


def test_invalid_worker_fields_are_never_stored(tmp_path):
    def fake(*args):
        failed, pairs = good(*args)
        pairs[0]["unexpected"] = "do_not_store"
        return failed, pairs

    with pytest.raises(ValueError):
        dispatch(sample(), tmp_path, fake)
    assert b"do_not_store" not in (tmp_path / FILE).read_bytes()
    assert not (tmp_path / "pov-sync-result.json").exists()


def test_remote_payload_and_private_exclusion():
    e = event(3)
    e["views"][2]["published"] = False
    e["views"][1]["extra"] = "hidden"
    nodes, jobs = task(e, load_preset())
    assert set(nodes) == {"0", "1"} and "hidden" not in str(nodes)
    assert len(jobs) == 1 and "title" not in str(nodes)


def test_public_holds_partial(tmp_path):
    src = Source(("export default " + json.dumps([event(3)]) + ";").encode())

    def partial(n, j, c):
        return {"2": "deleted"}, good(n, j[:1], c)[1]

    r, p = dispatch(src, tmp_path, partial)
    assert not p["changes"] and "partial" in r["events"][0]["reasons"]
    assert all(v["status"] == "estimated" for v in r["events"][0]["views"])


def test_preflight_before_connect_and_noop_resume(tmp_path):
    src = sample()
    connects = []

    def get_remote():
        connects.append(1)
        return good

    with pytest.raises(BudgetStop):
        dispatch(src, tmp_path, None, connect=get_remote, max_usd="0.01")
    assert not connects
    dispatch(src, tmp_path, None, connect=get_remote)
    dispatch(src, tmp_path, None, connect=get_remote)
    assert len(connects) == 1


def test_interrupt_with_no_retry_quota(tmp_path):
    src = sample(1)

    def stop(*_):
        raise KeyboardInterrupt

    with pytest.raises(KeyboardInterrupt):
        dispatch(src, tmp_path, stop, retries=0)
    result, _ = dispatch(src, tmp_path, retries=0)
    assert result["summary"]["verified"] == 1
    assert report(tmp_path)["budget"]["seconds"] == RESERVE + 1


def test_no_retry_on_429_fallback(monkeypatch):
    urls = []

    def limit(url):
        urls.append(url)
        raise media.MediaError("rate_limited")

    monkeypatch.setattr(media, "document", limit)
    with pytest.raises(media.MediaError, match="rate_limited"):
        media.video_metadata("100")
    assert len(urls) == 1


def test_elapsed_charge_over_cap_stops(tmp_path):
    src = sample(2)
    clock = iter([0, 4100])
    with pytest.raises(BudgetStop):
        dispatch(src, tmp_path, clock=lambda: next(clock), max_usd="0.07")
    assert report(tmp_path)["budget"]["seconds"] == 4100
    assert report(tmp_path)["missingOffsets"] == [1]
    assert not (tmp_path / "pov-events.patch.json").exists()
