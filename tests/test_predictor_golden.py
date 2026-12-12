"""Pins RoVDraftPredictor.predict output so performance refactors cannot change recommendations.

Regenerate tests/fixtures/predict_golden.json only for an intended behaviour change
(new checkpoint, data or scoring rules), never to make a refactor pass:

    python -c "from tests.test_predictor_golden import regenerate; regenerate()"
"""

import json
from pathlib import Path

import pytest

from src.backend.config import config
from src.backend.schemas import DraftStateRequest
from tests.golden_scenarios import golden_requests

GOLDEN_PATH = Path(__file__).parent / "fixtures" / "predict_golden.json"
FLOAT_TOL = 0.05  # Cross-platform CPU BLAS tolerance (Linux glibc/OneDNN vs Windows CRT float32 rounding)


def _predictor():
    from src.backend.predictor import RoVDraftPredictor

    return RoVDraftPredictor()


def regenerate() -> None:
    p = _predictor()
    gold = {name: p.predict(req).model_dump() for name, req in golden_requests()}
    GOLDEN_PATH.write_text(json.dumps(gold, ensure_ascii=False, indent=1), encoding="utf-8")


def _assert_same(expected, actual, path: str) -> None:
    if isinstance(expected, dict):
        if "hero_name" in expected and "flex_lanes" not in expected:
            # Keep the original scores and rankings pinned. New lane metadata has its own API test.
            actual = {k: v for k, v in actual.items() if k != "flex_lanes"}
        assert expected.keys() == actual.keys(), path
        for k in expected:
            _assert_same(expected[k], actual[k], f"{path}.{k}")
    elif isinstance(expected, list):
        assert len(expected) == len(actual), f"{path}: length {len(expected)} != {len(actual)}"
        for i, (e, a) in enumerate(zip(expected, actual, strict=True)):
            _assert_same(e, a, f"{path}[{i}]")
    elif isinstance(expected, float):
        assert actual == pytest.approx(expected, abs=FLOAT_TOL), path
    else:
        assert expected == actual, path


@pytest.fixture(scope="module")
def predictor():
    if not config.paths.sota_model_path.exists():
        pytest.skip("No model checkpoint present")
    return _predictor()


def test_predict_matches_golden(predictor):
    gold = json.loads(GOLDEN_PATH.read_text(encoding="utf-8"))
    scenarios = golden_requests()
    assert set(gold) == {name for name, _ in scenarios}
    for name, req in scenarios:
        _assert_same(gold[name], predictor.predict(req).model_dump(), name)


def test_next_pick_forecasts_agree_with_the_recommendations_and_each_other(predictor):
    for name, request in golden_requests():
        result = predictor.predict(request)
        forecasts = {"blue": result.blue_next_picks, "red": result.red_next_picks}
        if request.mode == "pick" and forecasts[request.side]:
            assert forecasts[request.side][0].hero_name == result.recommendations[0].hero_name, name
        heroes = [rec.hero_name for recs in forecasts.values() for rec in recs]
        assert len(heroes) == len(set(heroes)), f"{name}: one hero is forecast twice"
        for recs in forecasts.values():
            lanes = [rec.primary_lane for rec in recs]
            assert len(lanes) == len(set(lanes)), f"{name}: both forecast picks play the same lane"


def _card_lane(rec, missing_ally_lanes: list[str]) -> str | None:
    """Lane on a recommendation card, like ``matchingHeroLane`` in draftLanes.ts."""
    missing = [label.split(" ")[0] for label in missing_ally_lanes]
    return next((lane for lane in rec.flex_lanes if lane in missing), None)


def test_a_pick_keeps_the_lane_its_recommendation_named(predictor):
    # Owner report, BRU vs FS game 2: Taara was taken as DSL, so the team missed a jungler and Murad was
    # recommended as JGL, but the board then showed him as a second DSL.
    board = DraftStateRequest(
        side="red",
        mode="pick",
        phase=2,
        ally_picks=["Baldum", "Edras", "Annette", "Taara"],
        enemy_picks=["Y'bneth", "Sinestrea", "Hayate", "Iggy", "Airi"],
        ally_pick_lanes={"Edras": "Dragon_Lane"},
    )
    before = predictor.predict(board)
    assert [label.split(" ")[0] for label in before.missing_ally_lanes] == ["Jungle"]
    murad = next(rec for rec in before.recommendations if rec.hero_name == "Murad")
    assert _card_lane(murad, before.missing_ally_lanes) == "Jungle"
    after = predictor.predict(board.model_copy(update={"ally_picks": [*board.ally_picks, "Murad"]}))
    assert after.red_pick_lanes == {
        "Baldum": "Roam",
        "Edras": "Dragon_Lane",
        "Annette": "Mid",
        "Taara": "DS_Lane",
        "Murad": "Jungle",
    }
    assert before.red_pick_lanes == {h: lane for h, lane in after.red_pick_lanes.items() if h != "Murad"}


def test_every_recommended_pick_gets_its_card_lane(predictor):
    checked = 0
    for name, request in golden_requests():
        if request.mode != "pick" or len(request.ally_picks) >= 5:
            continue
        result = predictor.predict(request)
        for rec in result.recommendations[:5]:
            lane = _card_lane(rec, result.missing_ally_lanes)
            picks = [*request.ally_picks, rec.hero_name]
            lanes = predictor._assign_pick_lanes(picks, request.ally_pick_lanes)
            assert len(set(lanes.values())) == len(lanes), f"{name}: two picks share a lane"
            if lane is not None:
                checked += 1
                assert lanes[rec.hero_name] == lane, f"{name}: {rec.hero_name}"
    assert checked > 50


def test_pick_lanes_respect_manual_lanes_pools_and_heroes_that_fit_nowhere(predictor):
    assign = predictor._assign_pick_lanes
    # A lane set by hand wins even over an earlier pick.
    assert assign(["Taara", "Murad"], {"Murad": "DS_Lane"}) == {"Taara": "Jungle", "Murad": "DS_Lane"}
    # The team's own Hero Pool decides the lane before statistics do.
    assert assign(["Murad"], {}, {"Murad": {"Jungle"}}) == {"Murad": "Jungle"}
    # Florentino only plays DSL, so Taara makes room for him.
    assert assign(["Taara", "Florentino"]) == {"Taara": "Jungle", "Florentino": "DS_Lane"}
    # Two mid-only heroes cannot both fit: the second one is left out and the board warns about it.
    assert assign(["Liliana", "Yue"]) == {"Liliana": "Mid"}


def test_saved_game_lanes_match_the_board_and_skip_broken_slots(predictor):
    picks = ["Baldum", "Edras", "Annette", "Taara", "Murad"]
    lanes = predictor.saved_game_lanes(picks, {"Edras": "Dragon_Lane"})
    assert lanes == predictor._assign_pick_lanes(picks, {"Edras": "Dragon_Lane"})
    # Saves from before a rename keep their names; empty slots and removed heroes are skipped.
    assert predictor.saved_game_lanes(["Arthur", "", "Nobody"], {}) == {"Arthur": "Roam"}
    # A second mid-only hero shows its main lane, like the board.
    assert predictor.saved_game_lanes(["Liliana", "Yue"], {}) == {"Liliana": "Mid", "Yue": "Mid"}


def test_saved_game_lanes_endpoint():
    from fastapi.testclient import TestClient

    from src.backend.api import app

    client = TestClient(app)
    game = {"blue_picks": ["Taara", "Murad"], "red_picks": ["Liliana"], "pick_lanes": {"Murad": "DS_Lane"}}
    reply = client.post("/draft/lanes", json={"games": [game, {}]})
    assert reply.status_code == 200, reply.text
    assert reply.json() == {"lanes": [{"Taara": "Jungle", "Murad": "DS_Lane", "Liliana": "Mid"}, {}]}
    assert client.post("/draft/lanes", json={"games": [game] * 201}).status_code == 422


@pytest.mark.parametrize("teammate", [None, "Baldum", "Taara", "Florentino"])
def test_a_hero_pool_lane_is_kept_and_counts_as_filled(predictor, teammate):
    # Murad plays DSL far more often than JGL, so statistics used to pull him out of his pool lane.
    result = predictor.predict(
        DraftStateRequest(
            side="blue",
            mode="pick",
            phase=1,
            ally_picks=["Murad", *([teammate] if teammate else [])],
            enemy_picks=["Iggy"],
            ally_pool_lanes={"Jungle": ["Murad"]},
        )
    )
    assert result.blue_pick_lanes["Murad"] == "Jungle"
    assert "Jungle" not in [label.split(" ")[0] for label in result.missing_ally_lanes]


def test_a_hero_leaves_its_pool_lane_only_when_the_team_needs_it(predictor):
    # Murad and Nakroth are both pooled as junglers; Murad can also play DSL.
    pool = {"Murad": {"Jungle"}, "Nakroth": {"Jungle"}}
    lanes = predictor._assign_pick_lanes(["Murad", "Nakroth"], {}, pool)
    assert set(lanes) == {"Murad", "Nakroth"} and "Jungle" in lanes.values() and len(set(lanes.values())) == 2


def test_saved_games_keep_shown_lanes_and_old_games_stay_unset():
    from src.backend.schemas import ArchivedDraftGameSchema

    game = {"id": "1", "timestamp": "", "blueTeamName": "A", "redTeamName": "B", "bluePicks": ["Murad"]}
    assert ArchivedDraftGameSchema(**game).model_dump()["shownLanes"] is None
    saved = ArchivedDraftGameSchema(**game, shownLanes={"Murad": "Jungle"}).model_dump()
    assert saved["shownLanes"] == {"Murad": "Jungle"} and saved["pickLanes"] == {}
