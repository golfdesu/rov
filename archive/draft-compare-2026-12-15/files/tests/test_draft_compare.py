"""Two-pick comparison: POST /draft/compare and src/backend/draft_compare.py."""

import time

import pytest
from fastapi.testclient import TestClient

from src.backend import api
from src.backend.api import app
from src.backend.config import config
from src.backend.db import RateLimiter
from src.backend.draft_compare import compare_picks, plan_steps
from src.backend.schemas_draft_compare import DraftCompareRequest
from src.backend.search.draft_mcts import DRAFT_STEPS
from tests.test_inbox_game_plan import _account_client, _set_pass

PICK_STEPS = [step for step, _, action, _ in DRAFT_STEPS if action == 1]
# One complete draft in tournament order.
DRAFT = (
    "Sinestrea Rouie Dolia Y'bneth Tamyn Astrid Violet Evita Thane Baldum "
    "Florentino Marja Edras Maloch Iggy Hayate Airi Biron"
).split()


def board(step: int, **extra) -> dict:
    """The request of that step's team, with everything before it already played."""
    _, phase, action, side = DRAFT_STEPS[step]
    played = list(zip(DRAFT_STEPS[:step], DRAFT, strict=False))

    def heroes(act: int, team: int) -> list[str]:
        return [hero for (_, _, a, s), hero in played if (a, s) == (act, team)]

    return {
        "mode": "pick" if action else "ban",
        "side": "blue" if side == 0 else "red",
        "phase": phase,
        "ally_picks": heroes(1, side),
        "enemy_picks": heroes(1, 1 - side),
        "ally_bans": heroes(0, side),
        "enemy_bans": heroes(0, 1 - side),
        "candidate_a": "Ryoma",
        "candidate_b": "Aya",
        **extra,
    }


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(type(config), "billing_enabled", False)
    return TestClient(app)


def post(client: TestClient, payload: dict):
    return client.post("/draft/compare", json=payload)


def lines(body: dict):
    for key in ("candidate_a", "candidate_b"):
        branch = body[key]
        for line in (branch["likely"], branch["threat"]):
            if line is not None:
                yield branch, line


def test_plan_follows_the_tournament_order():
    roles = {step: [role for _, role in plan_steps(step)] for step in PICK_STEPS}
    assert roles[4] == ["response", "response", "reply", "reply"]  # B1: R1 R2, then B2 B3
    assert roles[5] == ["partner", "response", "response", "reply"]  # R1 picks R2 before Blue answers
    assert roles[8] == ["response", *["ban"] * 4, "follow_up", "reply", "reply"]  # B3: across the second bans
    assert roles[15] == ["partner", "response"]  # B4: nothing left for Blue after R5
    assert roles[17] == []
    for step in PICK_STEPS:
        planned = [s for s, _ in plan_steps(step)]
        assert planned == list(range(step + 1, step + 1 + len(planned)))


@pytest.mark.parametrize("step", PICK_STEPS)
def test_every_pick_turn_returns_only_legal_heroes(client, step):
    # Global Bans differ per team: each hero is free for the other side.
    payload = board(step, global_bans=["Murad"], blue_global_bans=["Toro"], red_global_bans=["Cresht"])
    response = post(client, payload)
    assert response.status_code == 200, response.text
    body = response.json()
    used_up = {"blue": {"Toro", "Murad"}, "red": {"Cresht", "Murad"}}
    on_board = {h for k in ("ally_picks", "enemy_picks", "ally_bans", "enemy_bans") for h in payload[k]}
    for branch, line in lines(body):
        assert [s["step_idx"] for s in line["steps"]] == [s for s, _ in plan_steps(step)]
        heroes = [branch["hero_name"], *(s["hero_name"] for s in line["steps"])]
        assert len(set(heroes)) == len(heroes)
        assert not on_board.intersection(heroes)
        for s in line["steps"]:
            assert s["side"] == ("blue" if DRAFT_STEPS[s["step_idx"]][3] == 0 else "red")
            if s["role"] != "ban":
                assert s["hero_name"] not in used_up[s["side"]]
        assert 0 <= line["win_rate_pct"] <= 100
    for key in ("candidate_a", "candidate_b"):
        branch = body[key]
        if branch["threat"]:
            assert branch["threat"]["win_rate_pct"] <= branch["likely"]["win_rate_pct"]
        assert branch["lane"] not in branch["open_lanes"]
    deltas = (body["likely_delta_pct"], body["threat_delta_pct"])
    expected = "a" if min(deltas) >= 3 else "b" if max(deltas) <= -3 else "even"
    assert body["verdict"] == expected


def test_swapping_the_candidates_swaps_the_answer(client):
    one = post(client, board(8)).json()
    two = post(client, board(8, candidate_a="Aya", candidate_b="Ryoma")).json()
    assert one["candidate_a"] == two["candidate_b"] and one["candidate_b"] == two["candidate_a"]
    assert one["likely_delta_pct"] == -two["likely_delta_pct"]


def test_simulated_picks_take_different_lanes(client):
    for step in (4, 7, 14):
        for _, line in lines(post(client, board(step)).json()):
            for side in ("blue", "red"):
                picks = [s["lane"] for s in line["steps"] if s["side"] == side and s["role"] != "ban"]
                assert None not in picks and len(set(picks)) == len(picks)


def test_chosen_opponent_picks_replace_the_prediction(client):
    body = post(client, board(4, opponent_override_picks=["Murad", "Toro"])).json()
    assert body["opponent_slots"] == 2
    for key in ("candidate_a", "candidate_b"):
        branch = body[key]
        assert branch["threat"] is None  # one response only, so there is no worse one
        assert [s["hero_name"] for s in branch["likely"]["steps"] if s["role"] == "response"] == ["Murad", "Toro"]
    # One chosen pick leaves the second to the model; across the bans the second one is the later pick.
    one = post(client, board(4, opponent_override_picks=["Murad"])).json()
    assert all(line["steps"][0]["hero_name"] == "Murad" for _, line in lines(one))
    late = post(client, board(8, opponent_override_picks=["Murad", "Toro"])).json()
    for _, line in lines(late):
        assert [s["hero_name"] for s in line["steps"] if s["side"] == "red" and s["role"] != "ban"] == ["Murad", "Toro"]
        assert "Murad" not in [s["hero_name"] for s in line["steps"] if s["role"] == "ban"]


@pytest.mark.parametrize(
    ("step", "extra"),
    [
        (8, {"opponent_override_picks": ["Tamyn"]}),  # already picked
        (8, {"opponent_override_picks": ["Sinestrea"]}),  # banned
        (8, {"opponent_override_picks": ["Ryoma"]}),  # a candidate
        (8, {"opponent_override_picks": ["Murad", "Murad"]}),
        (8, {"opponent_override_picks": ["Murad"], "red_global_bans": ["Murad"]}),
        (8, {"opponent_override_picks": ["Murad", "Toro", "Cresht"]}),
        (16, {"opponent_override_picks": ["Murad", "Toro"]}),  # only R5 is left
        (17, {"opponent_override_picks": ["Murad"]}),  # nothing is left
        (8, {"candidate_b": "Ryoma"}),
        (8, {"candidate_a": "Arthur", "candidate_b": "Mortos"}),  # one hero, two names
        (8, {"candidate_a": "Tamyn"}),
        (8, {"candidate_a": "Rouie"}),
        (8, {"candidate_a": "Murad", "global_bans": ["Murad"]}),
        (8, {"candidate_a": "Murad", "blue_global_bans": ["Murad"]}),
        (8, {"candidate_a": "NotAHero"}),
        (8, {"candidate_a": ""}),
        (8, {"candidate_a": "x" * 65}),
        (8, {"mode": "ban"}),
        (8, {"phase": 2}),
        (8, {"side": "red"}),
        (8, {"phase": 1 << 70}),
        (8, {"global_bans": [f"Hero {i}" for i in range(61)]}),
    ],
)
def test_invalid_requests_are_rejected(client, step, extra):
    assert post(client, board(step, **extra)).status_code == 422


def test_ban_turns_and_a_full_board_are_rejected(client):
    assert post(client, board(10)).status_code == 422
    full = board(17)
    full["ally_picks"] = [*full["ally_picks"], "Biron"]
    assert post(client, full).status_code == 422


def test_missing_bans_do_not_block_a_pick_turn(client):
    # /predict accepts a board whose bans were not entered, so the comparison does too.
    assert post(client, board(8, ally_bans=[], enemy_bans=["Rouie"])).status_code == 200
    assert post(client, board(8, ally_bans=["Sinestrea", "Dolia", "Murad"])).status_code == 422


def test_hero_free_for_one_team_can_still_be_compared(client):
    # Red used Ryoma in an earlier game; Blue may pick it.
    assert post(client, board(8, red_global_bans=["Ryoma"])).status_code == 200


def test_hero_pools_guide_both_teams_and_show_what_is_left(client):
    pool = {"Roam": ["Toro", "Cresht"], "DS_Lane": ["Skud", "Ryoma"], "Dragon_Lane": ["Stuart", "Fennik"]}
    payload = board(
        8,
        candidate_a="Stuart",
        candidate_b="Cresht",
        ally_pool_lanes=pool,
        ally_pool=[h for heroes in pool.values() for h in heroes],
        enemy_pool=["Krixi"],
        enemy_pool_lanes={"Mid": ["Krixi"]},
        pool_mode="high",
        blue_global_bans=["Toro"],
    )
    body = post(client, payload).json()
    assert body["candidate_a"]["pool_left"] == {"count": 1, "heroes": ["Fennik"]}
    assert body["candidate_b"]["pool_left"] == {"count": 0, "heroes": []}
    for _, line in lines(body):
        assert line["steps"][0]["hero_name"] == "Krixi"
        replies = [s["hero_name"] for s in line["steps"] if s["role"] == "reply"]
        assert replies and set(replies) <= {"Skud", "Ryoma", "Stuart", "Fennik", "Cresht"}
    assert post(client, board(8)).json()["candidate_a"]["pool_left"] is None


def test_manual_lanes_decide_what_the_candidate_fills(client):
    body = post(client, board(8, ally_pick_lanes={"Tamyn": "Roam", "Evita": "Mid"}, candidate_a="Stuart")).json()
    branch = body["candidate_a"]
    assert branch["lane"] == "Dragon_Lane"
    assert set(branch["open_lanes"]) == {"DS_Lane", "Jungle"}


def test_only_paid_accounts_can_compare(tmp_path, monkeypatch):
    monkeypatch.setattr(config.paths, "app_db_path", tmp_path / "compare.db")
    monkeypatch.setattr(type(config), "billing_enabled", True)
    monkeypatch.setattr(config, "admin_usernames", ("compare_owner",))
    db = api.get_user_db()
    accounts = {
        name: _account_client(db, f"compare_{name}") for name in ("free", "pro", "duo", "business", "member", "owner")
    }
    ids = {name: account[0] for name, account in accounts.items()}
    clients = {name: account[1] for name, account in accounts.items()}
    later = int(time.time()) + 5 * 86400
    for name, tier in (("pro", "pro"), ("duo", "duo"), ("business", "team_pro")):
        _set_pass(db, ids[name], tier, later)
    db.invite_team_member(ids["business"], "compare_member")
    db.respond_to_team_invite(ids["member"], ids["business"], True)

    for denied in (TestClient(app), clients["free"]):
        response = post(denied, board(8))
        assert response.status_code == 403
        assert response.json() == {"detail": "pro_required"}
    for name in ("pro", "duo", "business", "member", "owner"):
        assert post(clients[name], board(8)).status_code == 200, name
    _set_pass(db, ids["pro"], "pro", int(time.time()) - 60)
    assert post(clients["pro"], board(8)).status_code == 403


def test_requests_are_limited_per_address(client, monkeypatch):
    from src.backend.routes import predict

    monkeypatch.setattr(predict, "_game_plan_rate_limiter", RateLimiter(max_attempts=2, window_seconds=60))
    assert [post(client, board(17)).status_code for _ in range(3)] == [200, 200, 429]


def test_comparison_is_fast_enough():
    compare_picks(api.predictor, DraftCompareRequest(**board(7)))  # warm up
    for step in (4, 7, 9):  # the widest and the longest walks
        request = DraftCompareRequest(**board(step))
        times = []
        for _ in range(5):
            start = time.perf_counter()
            compare_picks(api.predictor, request)
            times.append((time.perf_counter() - start) * 1000)
        assert min(times) < 250, f"step {step}: {times}"
