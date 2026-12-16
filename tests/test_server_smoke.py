"""Smoke tests that drive the real binaries (rov-server and rov-cli). Everything the app does in-process is tested in
server/rov-server/tests/api/."""

import os
import subprocess
import time

import pytest

from tests.golden_scenarios import golden_payloads
from tests.rust_backend import CLI_BIN

SESSION_COOKIE_NAME = "rov_session"

BUILD = {"X-Client-Build": "abc123", "User-Agent": "Mozilla/5.0 (iPhone) Mobile"}
DAY = 86_400


def _game(number, series="S1", game_id=None, **changes):
    return {
        "id": game_id or f"{series}-{number}",
        "gameNumber": number,
        "seriesName": series,
        "seriesId": series,
        "timestamp": "2026-12-12 13:00:00",
        "blueTeamName": "A",
        "redTeamName": "B",
        "bluePicks": ["Murad"],
        "redPicks": ["Iggy"],
        **changes,
    }


@pytest.fixture
def site_config():
    """Server settings for `site`; billing tests override it with PAID."""
    return {}


@pytest.fixture
def site(rust_backend, site_config):
    client, database = rust_backend("history.db", **site_config)
    user = database.register_user("log_user", "test-password")
    client.cookies.set(SESSION_COOKIE_NAME, database.create_session(user.id))
    return database, client, user


def _restore_games(database, *args):
    env = {**os.environ, "ROV_DB_PATH": str(database.path)}
    run = subprocess.run([str(CLI_BIN), "restore-games", *args], capture_output=True, text=True, env=env)
    return run.returncode, run.stdout


def _save(client, games, *, headers=BUILD, **extra):
    version = getattr(_save, "version", int(time.time() * 1000)) + 1
    _save.version = version
    return client.put("/draft/session", json={"seriesGames": games, "updatedAt": version, **extra}, headers=headers)


def _events(database):
    return [(e["action"], e["cause"], e["game_count"]) for e in reversed(database.get_history_events()["items"])]


def test_restore_puts_back_the_same_games_and_nothing_else(site):
    database, client, user = site
    _save(client, [_game(1, winner="A", shownLanes={"Murad": "Jungle"}), _game(2), _game(3)], stepIndex=2)
    original = client.get("/draft/session").json()
    _save(client, [_game(3), _game(4)], stepIndex=2, removedGames={"S1-1": "game", "S1-2": "game"})
    code, listed = _restore_games(database, "list", "@Log_User")
    assert code == 0
    assert "S1 G1" in listed and "delete_game" in listed
    ids = [str(row["id"]) for row in database.list_deleted_games("log_user")]
    code, out = _restore_games(database, "restore", "log_user", *ids)
    assert code == 0 and "Restored 2 game(s)" in out

    now = client.get("/draft/session").json()
    by_id = {game["id"]: game for game in now["seriesGames"]}
    assert sorted(by_id) == ["S1-1", "S1-2", "S1-3", "S1-4"]
    assert [by_id[g["id"]] for g in original["seriesGames"]] == original["seriesGames"]
    assert now["stepIndex"] == 2 and now["updatedAt"] > _save.version
    assert _events(database)[-1] == ("restored", "support", 2)
    # A second restore changes nothing, and other accounts cannot receive the games.
    code, out = _restore_games(database, "restore", "log_user", *ids)
    assert code == 0 and "Restored 0 game(s)" in out
    database.register_user("someone_else", "test-password")
    assert _restore_games(database, "restore", "someone_else", ids[0])[0] == 1
    assert _restore_games(database, "restore", "nobody", ids[0])[0] == 1


def test_sample_analytics_and_candidate_order_do_not_change_between_server_starts(rust_backend):
    """Two separate server processes (new hash seeds) answer byte for byte the same."""
    board = {**dict(golden_payloads())["g1000_s9"], "top_k": 50}
    seen = set()
    for n in range(2):
        client, _db = rust_backend(f"start{n}.db")
        sample = client.get("/analytics/sample")
        team = sample.json()["teamNames"][0]
        by_team = client.get("/analytics/sample", params={"team": team})
        picks = [r["hero_name"] for r in client.post("/predict", json=board).json()["recommendations"]]
        seen.add((sample.content, by_team.content, tuple(picks)))
    assert len(seen) == 1
