import codecs
from copy import deepcopy

import pytest
from conftest import event, fixture

from povsync.cli import entry
from povsync.config import Config
from povsync.files import Source, strict_json, write_json
from povsync.validation import apply_checked, validate


@pytest.mark.parametrize(
    "field,value",
    [
        ("status", "pending"),
        ("status", "estimated"),
        ("anchor", 3200),
        ("anchor", -1),
        ("anchor", True),
        ("anchor", 1.2),
        ("anchor", 5.0),
        ("member", "m9"),
        ("duration", 3201),
        ("published", False),
        ("videoId", "987"),
        ("videoId", 1001),
        ("deleted", True),
    ],
)
def test_forbidden_after(field, value):
    src, r, p = fixture(event(), [5])
    p["changes"][0]["after"]["views"][1][field] = value
    with pytest.raises(ValueError):
        validate(src, r, p, Config())


@pytest.mark.parametrize(
    "bad",
    [
        "duplicate",
        "nan",
        "scene",
        "title",
        "start",
        "end",
        "before",
        "lag",
        "summary",
        "duplicate_result",
        "extra",
        "threshold",
        "missing",
        "negative",
    ],
)
def test_malformed(bad):
    s, r, p = fixture(event(), [5])
    c = p["changes"][0]
    row = r["events"][0]
    if bad == "duplicate":
        p["changes"] *= 2
    if bad == "duplicate_result":
        r["events"] *= 2
    if bad == "nan":
        c["confidence"] = float("nan")
    if bad == "scene":
        c["after"]["scenes"][0]["delta"] = 1
    if bad in ("title", "start", "end"):
        c["after"][bad] = "injected"
    if bad == "before":
        c["before"]["views"][0]["videoId"] = "9999"
    if bad == "lag":
        row["lags"][0]["windows"][0]["observation"]["wave"]["lag"] = 57
    if bad == "summary":
        p["summary"]["verified"] = 0
    if bad == "extra":
        row["unexpected"] = True
    if bad == "threshold":
        p["config"]["threshold"] = 0
    if bad == "missing":
        r["events"] = []
    if bad == "negative":
        row["lags"][0]["windows"][0]["observation"]["wave"]["psr"] = -1
    with pytest.raises(ValueError):
        validate(s, r, p, Config())


def test_threshold_equal_and_subthreshold():
    cfg = Config(threshold=1.0)
    s, r, p = fixture(event(), [5], cfg)
    assert validate(s, r, p, cfg)["verified"] == 1
    p["changes"][0]["confidence"] = 0.999999
    with pytest.raises(ValueError):
        validate(s, r, p, cfg)


def test_malformed_segment():
    e = event()
    for i, v in enumerate(e["views"]):
        v["segments"] = [{**v, "part": 1, "videoId": str(220 + i)}]
    s, r, p = fixture(e, [8])
    p["changes"][0]["after"]["views"][1]["segments"][0]["anchor"] = 3200
    with pytest.raises(ValueError):
        validate(s, r, p, Config())


def test_bom_crlf_exact_patch_backup_and_stale_guard(tmp_path):
    s, r, p = fixture(event(), [5])
    raw = (
        codecs.BOM_UTF8
        + b"// intro\r\n"
        + s.raw.replace(b"export default", b"export /*ok*/ default")
        .replace(b'"anchor": 0', b"anchor: 0 /*x*/")
        .replace(b'"estimated"', b"'estimated'")
        .replace(b"];", b",];\r\n// tail\r\n")
    )
    src = Source(raw)
    r["sourceSha256"] = p["sourceSha256"] = src.sha
    f = tmp_path / "copy.js"
    f.write_bytes(raw)
    with pytest.raises(ValueError):
        apply_checked(f, src, r, p, Config())
    backup = apply_checked(f, src, r, p, Config(), True)
    expected = raw.replace(b"'estimated'", b"'verified'")
    a = expected.rindex(b"anchor: 0")
    expected = expected[:a] + expected[a:].replace(b"anchor: 0", b"anchor: 5")
    assert backup.read_bytes() == raw and f.read_bytes() == expected
    with pytest.raises(ValueError):
        apply_checked(f, src, r, p, Config(), True)
    with pytest.raises(ValueError):
        validate(Source(f.read_bytes()), r, p, Config())


def test_no_execution_or_duplicates():
    for raw in [
        b"export default []; exec()",
        b"export default [{eventId:'x',eventId:'y'}]",
        b"export default [{eventId:'x'},{eventId:'x'}]",
        b"export default [foo()]",
    ]:
        with pytest.raises(ValueError):
            Source(raw)
    for raw in ('{"x":NaN}', '{"x":1e999}', '{"x":0,"x":1}'):
        with pytest.raises(ValueError):
            strict_json(raw)


def test_exit_code_and_no_write(tmp_path):
    src, r, p = fixture(event(), [5])
    f = tmp_path / "e.js"
    f.write_bytes(src.raw)
    write_json(tmp_path / "r.json", r)
    bad = deepcopy(p)
    bad["changes"][0]["after"]["views"][0]["status"] = "pending"
    write_json(tmp_path / "p.json", bad)
    args = [
        "--events",
        str(f),
        "--out",
        str(tmp_path / "r.json"),
        "--patch",
        str(tmp_path / "p.json"),
    ]
    assert entry("validate", args) == 1
    assert (
        entry("apply", args + ["--apply", "--allow-local-apply"]) == 1 and f.read_bytes() == src.raw
    )
