"""Local checks for the AIC screenshot utility and its linkage to archived matches."""

import importlib
from pathlib import Path

import pytest

EDITOR = Path(__file__).resolve().parents[1] / "tools" / "aic_runes"
pytestmark = pytest.mark.skipif(not (EDITOR / "capture.py").exists(), reason="Local broadcast tool is not installed")


@pytest.fixture
def pipeline(monkeypatch):
    monkeypatch.syspath_prepend(str(EDITOR))
    return importlib.import_module("manifest")


def test_aic_windows_and_archive_are_one_to_one(pipeline):
    games = pipeline.schedule()
    assert len(games) == 96
    assert sum(g.day == 9 for g in games) == 13
    links = pipeline.draft_links(games)
    keys = {(v["series_id"], v["game_number"]) for v in links.values()}
    assert len(keys) == 96
    assert len({k[0] for k in keys}) == 33
    assert links[games[0].key]["red_team"] == "BOOM"
    assert games[0].captured(0) == "00:52:27"
    assert games[0].captured(44) == "00:53:55"
    for g in games:
        if g.day == 9:
            assert g.rune_cue_ts
        assert g.captured(0) < g.captured(44) < g.game_start_ts


def test_aic_slots_follow_blue_red_and_lane_order(pipeline):
    games = pipeline.schedule()
    links = pipeline.draft_links(games)
    for g in games:
        m = links[g.key]
        slots = pipeline.assign(m)
        assert len(slots) == 10
        for i, p in enumerate(slots):
            row, col = divmod(i, 5)
            side = ["blue", "red"][row]
            assert p["team"] == m[side + "_team"]
            assert p["hero"] == m[side + "_picks"][col]
            assert p["position"] == ["DSL", "JGL", "MID", "ADL", "SUP"][col]
            assert (p["row"], p["column"]) == (row + 1, col + 1)
            x, y, w, h = p["bbox_xywh"]
            assert 0 <= x < x + w <= 1920 and 0 <= y < y + h <= 1080
    with pytest.raises(ValueError):
        pipeline.assign({"blue_picks": ["A"] * 5, "red_picks": ["B"] * 5})


def test_aic_review_does_not_accept_wrong_or_changed_board(pipeline, monkeypatch, tmp_path):
    game = pipeline.schedule()[0]
    match = pipeline.draft_links([game])[game.key]
    ordered = match["blue_picks"] + match["red_picks"]
    path = tmp_path / "Runes.png"
    path.write_bytes(b"revision 1")
    monkeypatch.setattr(pipeline, "ROOT", tmp_path)
    monkeypatch.setattr(pipeline, "target", lambda g, k: path)
    monkeypatch.setattr(pipeline, "read", lambda path: {"Runes": [2]})
    monkeypatch.setattr(pipeline, "faces", lambda p, k: ordered)
    monkeypatch.setattr(pipeline, "locate", lambda hero, bank: hero)
    receipts = {}

    def check(confirm):
        return pipeline.image_entry(game, match, "Runes", {}, receipts, confirm)

    assert check([])["status"] == "needs_review"
    assert check([1])["status"] == "success"
    assert check([])["status"] == "success"
    path.write_bytes(b"revision 2")
    assert check([])["status"] == "needs_review"
    ordered[0], ordered[1] = ordered[1], ordered[0]
    result = check([1])
    assert result["status"] == "needs_review"
    assert [c["position"] for c in result["conflicts"]] == ["DSL", "JGL"]
    monkeypatch.setattr(pipeline, "read", lambda path: {"Runes": []})
    absent = check([1])
    assert absent["status"] == "needs_review" and absent["image_path"] is None
    assert absent["captured_ts"] is None
