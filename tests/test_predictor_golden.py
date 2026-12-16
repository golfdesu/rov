"""Golden snapshot test for /predict on the Rust server.

Freezes the predictor output for a set of real pro-game draft states. If you change the predictor or
search code on purpose, regenerate the snapshot from the Rust server (cargo build --release first):
    python -c "from tests.test_predictor_golden import regenerate; regenerate()"
Lane rules called directly (pick lane assignment, saved-game lanes) are Rust tests in
server/rov-core/tests/lanes.rs; the saved-game shownLanes default is a rov-server schemas test.
"""

import json
from pathlib import Path

import pytest

from tests.golden_scenarios import golden_payloads
from tests.rust_backend import RustServer, fresh_ip

GOLDEN_PATH = Path(__file__).parent / "fixtures" / "predict_golden.json"
FLOAT_TOL = 0.05  # Cross-platform CPU BLAS tolerance (Linux glibc/OneDNN vs Windows CRT float32 rounding)


def regenerate() -> None:
    import tempfile

    with tempfile.TemporaryDirectory() as tmp, RustServer(Path(tmp) / "app.db") as server:
        client = server.client()
        gold = {}
        for name, payload in golden_payloads():
            reply = client.post("/predict", json=payload, headers=fresh_ip())
            reply.raise_for_status()
            gold[name] = reply.json()
        client.close()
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
def predict(shared_backend):
    client, _ = shared_backend

    def call(payload: dict) -> dict:
        reply = client.post("/predict", json=payload, headers=fresh_ip())
        assert reply.status_code == 200, reply.text
        return reply.json()

    return call


def _lanes(client, picks: list[str], manual: dict) -> dict:
    reply = client.post(
        "/draft/lanes", json={"games": [{"blue_picks": picks, "pick_lanes": manual}]}, headers=fresh_ip()
    )
    assert reply.status_code == 200, reply.text
    return reply.json()["lanes"][0]


def test_predict_matches_golden(predict):
    gold = json.loads(GOLDEN_PATH.read_text(encoding="utf-8"))
    for name, payload in golden_payloads():
        _assert_same(gold[name], predict(payload), name)


def test_a_repeated_board_gets_the_cached_answer_unchanged(predict):
    # rov-server keeps recent answers (server/rov-server/src/answer_cache.rs); field order must not matter.
    for _name, payload in golden_payloads()[:8]:
        first = predict(payload)
        assert predict(dict(reversed(list(payload.items())))) == first
        assert predict(payload) == first


def test_next_pick_forecasts_agree_with_the_recommendations_and_each_other(predict):
    for name, request in golden_payloads():
        result = predict(request)
        forecasts = {"blue": result["blue_next_picks"], "red": result["red_next_picks"]}
        if request["mode"] == "pick" and forecasts[request["side"]]:
            assert forecasts[request["side"]][0]["hero_name"] == result["recommendations"][0]["hero_name"], name
        heroes = [rec["hero_name"] for recs in forecasts.values() for rec in recs]
        assert len(heroes) == len(set(heroes)), f"{name}: one hero is forecast twice"
        for recs in forecasts.values():
            lanes = [rec["primary_lane"] for rec in recs]
            assert len(lanes) == len(set(lanes)), f"{name}: both forecast picks play the same lane"


def _card_lane(rec, missing_ally_lanes: list[str]) -> str | None:
    """Lane on a recommendation card, like ``matchingHeroLane`` in draftLanes.ts."""
    missing = [label.split(" ")[0] for label in missing_ally_lanes]
    return next((lane for lane in rec["flex_lanes"] if lane in missing), None)


def test_a_pick_keeps_the_lane_its_recommendation_named(predict):
    # Owner report, BRU vs FS game 2: Taara was taken as DSL, so the team missed a jungler and Murad was
    # recommended as JGL, but the board then showed him as a second DSL.
    board = {
        "side": "red",
        "mode": "pick",
        "phase": 2,
        "ally_picks": ["Baldum", "Edras", "Annette", "Taara"],
        "enemy_picks": ["Y'bneth", "Sinestrea", "Hayate", "Iggy", "Airi"],
        "ally_pick_lanes": {"Edras": "Dragon_Lane"},
    }
    before = predict(board)
    assert [label.split(" ")[0] for label in before["missing_ally_lanes"]] == ["Jungle"]
    murad = next(rec for rec in before["recommendations"] if rec["hero_name"] == "Murad")
    assert _card_lane(murad, before["missing_ally_lanes"]) == "Jungle"
    after = predict({**board, "ally_picks": [*board["ally_picks"], "Murad"]})
    assert after["red_pick_lanes"] == {
        "Baldum": "Roam",
        "Edras": "Dragon_Lane",
        "Annette": "Mid",
        "Taara": "DS_Lane",
        "Murad": "Jungle",
    }
    assert before["red_pick_lanes"] == {h: lane for h, lane in after["red_pick_lanes"].items() if h != "Murad"}


def test_every_recommended_pick_gets_its_card_lane(predict, shared_backend):
    client, _ = shared_backend
    checked = 0
    for name, request in golden_payloads():
        if request["mode"] != "pick" or len(request["ally_picks"]) >= 5:
            continue
        result = predict(request)
        for rec in result["recommendations"][:5]:
            lane = _card_lane(rec, result["missing_ally_lanes"])
            if lane is not None:
                checked += 1
                lanes = _lanes(client, [*request["ally_picks"], rec["hero_name"]], {})
                assert lanes[rec["hero_name"]] == lane, f"{name}: {rec['hero_name']}"
    assert checked > 50


def test_saved_game_lanes_endpoint(shared_backend):
    client, _ = shared_backend
    game = {"blue_picks": ["Taara", "Murad"], "red_picks": ["Liliana"], "pick_lanes": {"Murad": "DS_Lane"}}
    reply = client.post("/draft/lanes", json={"games": [game, {}]}, headers=fresh_ip())
    assert reply.status_code == 200, reply.text
    assert reply.json() == {"lanes": [{"Taara": "Jungle", "Murad": "DS_Lane", "Liliana": "Mid"}, {}]}
    assert client.post("/draft/lanes", json={"games": [game] * 201}, headers=fresh_ip()).status_code == 422


@pytest.mark.parametrize("teammate", [None, "Baldum", "Taara", "Florentino"])
def test_a_hero_pool_lane_is_kept_and_counts_as_filled(predict, teammate):
    # Murad plays DSL far more often than JGL, so statistics used to pull him out of his pool lane.
    result = predict(
        {
            "side": "blue",
            "mode": "pick",
            "phase": 1,
            "ally_picks": ["Murad", *([teammate] if teammate else [])],
            "enemy_picks": ["Iggy"],
            "ally_pool_lanes": {"Jungle": ["Murad"]},
        }
    )
    assert result["blue_pick_lanes"]["Murad"] == "Jungle"
    assert "Jungle" not in [label.split(" ")[0] for label in result["missing_ally_lanes"]]
