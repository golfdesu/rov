import json
import math
from pathlib import Path

from src.backend.sample_analytics import (
    _compute_advanced_stats,
    _compute_all_teams_analytics,
    _compute_period_diff,
    _compute_scrim_analytics,
)

FIXTURES = Path(__file__).with_name("fixtures")


def assert_matches_projection(expected, actual, path="scrim"):
    """Check the shared fields with exact counts and absolute float tolerance."""
    if isinstance(expected, dict):
        assert isinstance(actual, dict), path
        assert expected.keys() <= actual.keys(), (path, expected.keys() - actual.keys())
        for key, value in expected.items():
            assert_matches_projection(value, actual[key], f"{path}.{key}")
    elif isinstance(expected, list):
        assert isinstance(actual, list) and len(expected) == len(actual), path
        for index, (left, right) in enumerate(zip(expected, actual, strict=True)):
            assert_matches_projection(left, right, f"{path}[{index}]")
    elif type(expected) in (int, float):
        assert type(actual) in (int, float), path
        assert math.isclose(expected, actual, rel_tol=0, abs_tol=1e-9), (path, expected, actual)
    else:
        assert type(expected) is type(actual) and expected == actual, (path, expected, actual)


def test_typescript_and_python_scrim_analytics_agree():
    fixture = json.loads((FIXTURES / "scrim_parity_games.json").read_text(encoding="utf-8"))
    expected = json.loads((FIXTURES / "scrim_parity_expected.json").read_text(encoding="utf-8"))
    games, roles = fixture["games"], fixture["roles"]

    assert_matches_projection(expected["allTeams"], _compute_all_teams_analytics(games), "allTeams")
    for opponent, stats in expected["teamScopes"].items():
        assert_matches_projection(stats, _compute_scrim_analytics(games, "Falcons", opponent), f"teamScopes.{opponent}")
    for scope, stats in expected["advancedScopes"].items():
        team = "" if scope == "allTeams" else scope
        assert_matches_projection(stats, _compute_advanced_stats(games, roles, team, "ALL"), f"advancedScopes.{scope}")


def _wide_pool_games(count=12):
    lanes = ["DS_Lane", "Jungle", "Mid", "Dragon_Lane", "Roam"]
    games = []
    for i in range(count):
        blue = [f"B{lane}{i}" for lane in lanes]
        red = [f"R{lane}{i % 3}" for lane in lanes]
        games.append(
            {
                "id": f"wide-{i}",
                "gameNumber": i % 5 + 1,
                "timestamp": f"2026-11-{i + 1:02d}",
                "daysAgo": 30 - i,
                "seriesName": f"Falcons vs Owls {i // 3}",
                "blueTeamName": "Falcons",
                "redTeamName": "Owls",
                "blueSideTeam": "A",
                "blueBans": [],
                "redBans": [],
                "bluePicks": blue,
                "redPicks": red,
                "pickLanes": {**dict(zip(blue, lanes, strict=True)), **dict(zip(red, lanes, strict=True))},
                "blueWinRate": 50,
                "winner": "A" if i % 2 else "B",
            }
        )
    return games


def test_lane_pools_and_draft_slots_keep_every_hero():
    """The cards page through these lists, so the calculator must not cut them short."""
    stats = _compute_advanced_stats(_wide_pool_games(), {}, "Falcons", "ALL")
    for pool in stats["positionalPools"]:
        assert pool["uniqueHeroes"] == 12
        assert len(pool["topHeroes"]) == pool["uniqueHeroes"]
    slot_heroes = {hero["hero"] for slot in stats["draftSlots"] for hero in slot["topHeroes"]}
    picked = {hero for game in _wide_pool_games() for hero in game["bluePicks"]}
    assert slot_heroes == picked


def test_period_diff_breaks_ties_by_hero_name():
    """Tied deltas must list in a fixed order: Python set order changes per process, and the TS side matches."""
    games = _wide_pool_games(4)
    old_pool, new_pool = (
        ["Yorn", "Arum", "Lauriel", "Krixi", "Butterfly"],
        ["Zata", "Aleister", "Natalya", "Errol", "Mina"],
    )
    for i, game in enumerate(games):
        game["bluePicks"] = list(old_pool if i < 2 else new_pool)
        game["pickLanes"] = {}
    diff = _compute_period_diff(games, "Falcons", "ALL", "split_half")
    for key, sign in (("risingHeroes", -1), ("fallingHeroes", 1)):
        rows = diff[key]
        assert rows, key
        games_key = "gamesB" if key == "risingHeroes" else "gamesA"
        expected = sorted(rows, key=lambda d: (sign * d["deltaPct"], -d[games_key], d["hero"]))
        assert [d["hero"] for d in rows] == [d["hero"] for d in expected]
        assert len({(d["deltaPct"], d[games_key]) for d in rows}) < len(rows), "fixture must contain ties"
