import json
import math
from pathlib import Path

from src.backend.sample_analytics import (
    _compute_advanced_stats,
    _compute_all_teams_analytics,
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
