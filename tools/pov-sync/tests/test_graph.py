from conftest import event, fixture

from povsync.batch import assess
from povsync.config import Config
from povsync.validation import validate


def test_three_members_and_negative_residual():
    e = event(3)
    _, r, p = fixture(e, [-7, 5, 12])
    row = r["events"][0]
    assert row["anchors"] == {"0": 7, "1": 0, "2": 12} and row["groups"][0]["matrix"]["1"]["0"] == 7
    assert p["changes"][0]["after"]["scenes"] == e["scenes"]


def test_cycle_contradiction_no_guess():
    _, r, p = fixture(event(3), [7, 12, 9])
    assert r["events"][0]["groups"][0]["cycles"][0]["error"] == 4
    assert p["changes"] == [] and "cycle_conflict" in r["events"][0]["reasons"]


def test_unique_core_with_outlier():
    s, r, p = fixture(event(4), [3, 8, 11, 5, 14, 7])
    assert r["events"][0]["groups"][0]["kept"] == ["0", "1", "2"]
    assert r["events"][0]["views"][3]["reasons"] == ["outlier"]
    assert p["changes"][0]["after"]["views"][3] == s.events[0]["views"][3]
    assert validate(s, r, p, Config())["promotedViews"] == 3


def test_three_one_unrelated():
    s, r, p = fixture(event(3), [12, None, None])
    assert r["events"][0]["views"][2]["status"] == "estimated"
    assert validate(s, r, p, Config())["promotedViews"] == 2


def test_drift_and_ambiguous_rounding():
    for lags in [[7, 7, 9], [7.49] * 3, [7.3, 7.0, 7.4]]:
        _, r, p = fixture(event(), [lags])
        assert r["events"][0]["status"] == "skipped" and not p["changes"]


def test_pending_deleted_and_private_immutable():
    e = event(7)
    e["views"][2]["published"] = False
    e["views"][3]["status"] = "pending"
    e["views"][4]["status"] = "verified"
    e["views"][5]["deleted"] = True
    s, r, p = fixture(e, [5, 0, 11, -5, 6, 11], failures={"6": "region_block"})
    assert p["changes"][0]["after"]["views"][2:] == e["views"][2:]
    assert validate(s, r, p, Config())["promotedViews"] == 2


def test_parts_are_independent():
    e = event()
    for i, v in enumerate(e["views"]):
        v["segments"] = [
            {**v, "part": part, "videoId": str(200 + 10 * i + part)} for part in (1, 2)
        ]
    s, r, p = fixture(e, [5, -8])
    views = p["changes"][0]["after"]["views"]
    assert views[0]["segments"][1]["anchor"] == 8 and views[1]["segments"][0]["anchor"] == 5
    assert views[0]["status"] == "estimated"
    assert validate(s, r, p, Config())["promotedViews"] == 4
    assert s.render(p["changes"]) != s.raw


def test_part_with_single_unsplit_reference():
    e = event()
    v = e["views"][1]
    v["segments"] = [{**v, "part": 1, "videoId": "10001"}]
    s, r, p = fixture(e, [12])
    assert r["events"][0]["anchors"] == {"0": 0, "1.0": 12}
    assert validate(s, r, p, Config())["verified"] == 1


def test_invalid_range_or_short():
    for anchor in (3200, 1.5, -1, True):
        e = event()
        e["views"][1]["anchor"] = anchor
        row, patch = assess(e, {}, [], Config())
        assert not patch and "invalid_anchor_duration" in row["reasons"]
    e = event()
    e["views"][0]["duration"] = 300
    _, r, p = fixture(e, [None])
    assert not p["changes"] and "short_overlap" in r["events"][0]["reasons"]


def test_verified_reference_locked_or_abort():
    e = event(3)
    e["views"][1].update(status="verified", anchor=70)
    s, r, p = fixture(e, [-3, 7, 10])
    assert r["events"][0]["anchors"] == {"0": 3, "1": 70, "2": 10}
    assert validate(s, r, p, Config())["promotedViews"] == 2
    e["views"][0]["status"] = "verified"
    s, r, p = fixture(e, [-3, 7, 10])
    assert not p["changes"] and "fixed_reference_conflict" in r["events"][0]["reasons"]


def test_multiple_unsplit_bridge():
    e = event(3)
    v = e["views"][2]
    v["segments"] = [{**v, "part": 1, "videoId": "10001"}]
    s, r, p = fixture(e, [-4, 12])
    assert r["events"][0]["anchors"] == {"0": 4, "1": 0, "2.0": 16}
    assert validate(s, r, p, Config())["promotedViews"] == 3


def test_all_nine_pair_matrix():
    from itertools import combinations

    offsets = [22, 32, 13, 5, 1, 0, 33, 7, 42]
    s, r, p = fixture(event(9), [b - a for a, b in combinations(offsets, 2)])
    assert len(r["events"][0]["lags"]) == 36
    assert list(r["events"][0]["anchors"].values()) == offsets
    assert validate(s, r, p, Config())["promotedViews"] == 9
