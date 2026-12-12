"""Saved-game change log, 30-day copies of deleted games and the request log."""

import json
import time

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from src.backend import api, restore_games
from src.backend.config import config
from src.backend.db import SESSION_COOKIE_NAME, UserDatabase
from src.backend.request_log import RequestLogMiddleware, create_request_logger, note_request_user
from src.backend.schemas import DraftSessionStateSchema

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
def site(tmp_path, monkeypatch):
    database = UserDatabase(tmp_path / "history.db")
    monkeypatch.setattr(api, "get_user_db", lambda: database)
    user = database.register_user("log_user", "test-password")
    client = TestClient(api.app)
    client.cookies.set(SESSION_COOKIE_NAME, database.create_session(user.id))
    yield database, client, user
    database.close()


def _save(client, games, *, headers=BUILD, **extra):
    version = getattr(_save, "version", int(time.time() * 1000)) + 1
    _save.version = version
    return client.put("/draft/session", json={"seriesGames": games, "updatedAt": version, **extra}, headers=headers)


def _events(database):
    return [(e["action"], e["cause"], e["game_count"]) for e in reversed(database.get_history_events()["items"])]


def test_each_way_to_lose_a_game_has_its_own_cause(site):
    database, client, _ = site
    games = [_game(n) for n in (1, 2, 3, 4)] + [_game(n, "S2") for n in (1, 2)]
    assert _save(client, games).status_code == 200
    assert _save(client, games, stepIndex=3).status_code == 200  # the board moved, the games did not
    _save(client, games[1:], removedGames={"S1-1": "game"})
    _save(client, games[1:4], removedGames={"S2-1": "series", "S2-2": "series"})
    _save(client, games[2:4])
    _save(client, games[3:4], headers={"User-Agent": "Mozilla/5.0"})
    client.request("DELETE", "/draft/session", headers=BUILD)
    assert _events(database) == [
        ("added", "save", 6),
        ("removed", "delete_game", 1),
        ("removed", "delete_series", 2),
        ("removed", "unknown", 1),
        ("removed", "old_client", 1),
        ("removed", "clear_all", 1),
    ]
    report = database.get_history_events(only_unknown=True)
    assert report["unknown_7d"] == 1
    (event,) = report["items"]
    assert (event["games_before"], event["games_after"]) == (3, 2)
    assert (event["client_build"], event["device"], event["username"]) == ("abc123", "mobile", "log_user")
    assert event["games"] == [{"id": "S1-2", "label": "S1 G2"}]
    assert len(database.list_deleted_games("log_user")) == 6


def test_edits_and_saving_a_game_number_again_are_not_deletions(site):
    database, client, _ = site
    _save(client, [_game(1), _game(2)])
    _save(client, [_game(1, winner="A"), _game(2)])
    _save(client, [_game(1, winner="A"), _game(2, game_id="again")])
    _save(client, [_game(1, winner="A"), _game(2, game_id="changed", bluePicks=["Taara"])])
    assert _events(database)[1:] == [("edited", "save", 1), ("replaced", "save", 1), ("replaced", "save", 1)]
    assert database.get_history_events()["items"][2]["games"][0]["fields"] == ["winner"]
    # Only the version whose heroes changed is worth keeping.
    assert [row["source_id"] for row in database.list_deleted_games("log_user")] == ["again"]


def test_a_bad_removal_note_never_blocks_the_save(site):
    database, client, _ = site
    assert _save(client, [_game(1)], removedGames=["nonsense"]).status_code == 200
    assert _save(client, [], removedGames={"S1-1": "hacked"}).status_code == 200
    assert _events(database)[-1] == ("removed", "unknown", 1)


def test_refused_saves_are_logged_once_per_ten_minutes(site):
    database, client, _ = site
    _save(client, [_game(1), _game(2)])
    for _ in range(3):
        assert _save(client, [], baseUpdatedAt=1).status_code == 409
    assert _events(database)[1:] == [("rejected", "newer_version", 0)]
    event = database.get_history_events()["items"][0]
    assert (event["games_before"], event["games_after"]) == (2, 0)


def test_restore_puts_back_the_same_games_and_nothing_else(site, monkeypatch, capsys):
    database, client, user = site
    _save(client, [_game(1, winner="A", shownLanes={"Murad": "Jungle"}), _game(2), _game(3)], stepIndex=2)
    original = client.get("/draft/session").json()
    _save(client, [_game(3), _game(4)], stepIndex=2, removedGames={"S1-1": "game", "S1-2": "game"})
    monkeypatch.setattr(config.paths, "app_db_path", database.db_path)
    assert restore_games.main(["list", "@Log_User"]) == 0
    listed = capsys.readouterr().out
    assert "S1 G1" in listed and "delete_game" in listed
    ids = [str(row["id"]) for row in database.list_deleted_games("log_user")]
    assert restore_games.main(["restore", "log_user", *ids]) == 0
    assert "Restored 2 game(s)" in capsys.readouterr().out

    now = client.get("/draft/session").json()
    by_id = {game["id"]: game for game in now["seriesGames"]}
    assert sorted(by_id) == ["S1-1", "S1-2", "S1-3", "S1-4"]
    assert [by_id[g["id"]] for g in original["seriesGames"]] == original["seriesGames"]
    assert now["stepIndex"] == 2 and now["updatedAt"] > _save.version
    assert _events(database)[-1] == ("restored", "support", 2)
    # A second restore changes nothing, and other accounts cannot receive the games.
    assert restore_games.main(["restore", "log_user", *ids]) == 0
    assert "Restored 0 game(s)" in capsys.readouterr().out
    database.register_user("someone_else", "test-password")
    assert restore_games.main(["restore", "someone_else", ids[0]]) == 1
    assert restore_games.main(["restore", "nobody", ids[0]]) == 1


def test_team_history_changes_are_logged_for_the_owner_with_the_actor(site):
    database, client, owner = site
    member = database.register_user("log_member", "test-password")
    with database._connect() as conn:
        conn.execute(
            "INSERT INTO billing_passes (user_id, tier, expires_at) VALUES (?, 'team_pro', ?)",
            (owner.id, int(time.time()) + DAY),
        )
    database.invite_team_member(owner.id, member.username)
    database.respond_to_team_invite(member.id, owner.id, True)
    game = DraftSessionStateSchema.model_validate({"seriesGames": [_game(1)]}).model_dump()["seriesGames"][0]
    row_id = database.save_team_game(member.id, owner.id, "team_pro", "S1-1", game)
    database.delete_team_game(member.id, row_id)
    added, removed = reversed(database.get_history_events("log_user")["items"])
    assert (added["scope"], added["action"], added["games_before"], added["games_after"]) == ("team", "added", 0, 1)
    assert (removed["cause"], removed["actor"], removed["games_after"]) == ("delete_game", "log_member", 0)
    (kept,) = database.list_deleted_games("log_user")
    assert database.restore_deleted_games("log_user", [kept["id"]]) == ["S1 G1"]
    with database._connect() as conn:
        (back,) = conn.execute("SELECT author_id, source_id, game_json FROM team_history").fetchall()
    assert (back["author_id"], back["source_id"]) == (member.id, "S1-1")
    assert json.loads(back["game_json"])["bluePicks"] == ["Murad"]


def test_old_rows_expire_and_deleting_the_account_removes_the_rest(site, monkeypatch):
    database, client, user = site
    real = time.time
    _save(client, [_game(1), _game(2)])
    monkeypatch.setattr("src.backend.db.time.time", lambda: real() - 31 * DAY)
    database._history_pruned_day = None
    with database._connect() as conn:
        database._keep_deleted_game(conn, user.id, "old", "delete_game", "{}")
        database._add_history_event(conn, user.id, "removed", "delete_game", [])
    monkeypatch.setattr("src.backend.db.time.time", lambda: real() - 91 * DAY)
    with database._connect() as conn:
        database._add_history_event(conn, user.id, "removed", "delete_game", [])
    monkeypatch.setattr("src.backend.db.time.time", real)
    database._history_pruned_day = None
    _save(client, [_game(1)], removedGames={"S1-2": "game"})
    assert [row["source_id"] for row in database.list_deleted_games("log_user")] == ["S1-2"]
    assert len(database.get_history_events()["items"]) == 3  # added, 31 days old, and the new deletion
    with database._connect() as conn:
        conn.execute("DELETE FROM users WHERE id = ?", (user.id,))
        for table in ("history_events", "deleted_games"):
            assert conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] == 0


def test_the_log_is_for_the_owner_only(site, monkeypatch):
    database, client, _ = site
    _save(client, [_game(1)])
    assert client.get("/admin/history-events").status_code == 404
    monkeypatch.setattr(config, "admin_usernames", frozenset({"log_user"}))
    body = client.get("/admin/history-events", params={"username": "@Log_User"}).json()
    assert body["unknown_7d"] == 0 and body["items"][0]["games"][0]["label"] == "S1 G1"
    assert client.get("/admin/history-events", params={"username": "not valid !"}).json()["items"] == []


def test_request_log_has_time_and_account_but_no_secrets(tmp_path):
    app = FastAPI()

    @app.get("/auth/callback")
    def callback():
        note_request_user(42)
        return {}

    logger = create_request_logger(tmp_path / "logs")
    app.add_middleware(RequestLogMiddleware, logger=logger)
    client = TestClient(app)
    client.get("/auth/callback?code=secret-code", headers={"X-Client-Build": "abc123", "Cookie": "rov_session=token"})
    client.get("/health")
    client.get("/assets/index-x.js")
    client.get("/bad%0Auser=1")
    for handler in logger.handlers:
        handler.close()
    lines = (tmp_path / "logs" / "requests.log").read_text(encoding="utf-8").splitlines()
    assert len(lines) == 2
    assert "+07:00 GET /auth/callback 200" in lines[0] and lines[0].endswith("user=42 build=abc123")
    assert "/bad?user=1 404" in lines[1] and lines[1].endswith("user=- build=-")
    assert not any(word in "".join(lines) for word in ("secret-code", "token", "testclient"))


def test_an_unwritable_log_folder_does_not_stop_the_site(tmp_path):
    blocked = tmp_path / "file"
    blocked.write_text("", encoding="utf-8")
    assert create_request_logger(blocked / "logs") is None


@pytest.fixture
def paid_site(site, monkeypatch):
    """Billing is on, as on the live site. Returns a function that gives an account a pass."""
    monkeypatch.setattr(config, "stripe_secret_key", "sk_test_fixture")
    monkeypatch.setattr(config, "stripe_webhook_secret", "whsec_fixture")
    assert config.billing_enabled

    def give_pass(user_id, tier="pro"):
        with site[0]._connect() as conn:
            conn.execute(
                "INSERT INTO billing_passes (user_id, tier, expires_at) VALUES (?, ?, ?)",
                (user_id, tier, int(time.time()) + DAY),
            )

    return give_pass


def _trash(client, scope="personal"):
    return client.get(f"/draft/session/trash?scope={scope}").json()


def _restore(client, ids, scope="personal"):
    return client.put("/draft/session/trash", json={"scope": scope, "ids": ids}, headers=BUILD)


def _saved_ids(client):
    return sorted(game["id"] for game in client.get("/draft/session").json()["seriesGames"])


def test_free_account_sees_deleted_games_but_restores_only_lost_ones(site, paid_site):
    database, client, user = site
    _save(client, [_game(1), _game(2), _game(3)])
    _save(client, [_game(2), _game(3)], removedGames={"S1-1": "game"})
    _save(client, [_game(3)])  # no button: a fault lost game 2
    lost, deleted = _trash(client)
    assert (lost["game_number"], lost["lost"], lost["status"]) == (2, True, "ready")
    assert (deleted["game_number"], deleted["lost"], deleted["status"]) == (1, False, "pass_required")
    for ids in ([deleted["id"]], [lost["id"], deleted["id"]]):
        refused = _restore(client, ids)
        assert (refused.status_code, refused.json()["detail"]) == (403, "pass_required")
    assert _saved_ids(client) == ["S1-3"]
    assert _restore(client, [lost["id"]]).json()["restored"] == ["S1-2"]
    assert _saved_ids(client) == ["S1-2", "S1-3"]
    # A pass bought within the 30 days opens the rest.
    paid_site(user.id)
    assert _restore(client, [deleted["id"]]).json()["restored"] == ["S1-1"]
    assert _trash(client) == []


def test_restore_from_trash_returns_the_new_session_and_is_logged(site, paid_site):
    database, client, user = site
    paid_site(user.id)
    _save(client, [_game(1, winner="A"), _game(2)], stepIndex=2)
    original = client.get("/draft/session").json()["seriesGames"]
    _save(client, [], stepIndex=2, removedGames={"S1-1": "series", "S1-2": "series"})
    ids = [game["id"] for game in _trash(client)]
    result = _restore(client, ids).json()
    assert result["skipped"] == 0 and result["session"]["stepIndex"] == 2
    assert sorted(result["session"]["seriesGames"], key=lambda g: g["id"]) == original
    assert result["session"]["updatedAt"] > _save.version
    event = database.get_history_events()["items"][0]
    assert (event["action"], event["cause"], event["actor"], event["device"]) == (
        "restored",
        "user",
        "log_user",
        "mobile",
    )
    assert (event["games_before"], event["games_after"]) == (0, 2)
    again = _restore(client, ids).json()
    assert (again["restored"], again["skipped"], again["session"]) == ([], 2, None)


def test_restored_game_takes_the_current_names_and_never_doubles_a_number(site, paid_site):
    database, client, user = site
    paid_site(user.id)
    _save(client, [_game(1), _game(2)])
    _save(client, [_game(2)], removedGames={"S1-1": "game"})
    _save(client, [_game(2, seriesTitle="Finals"), _game(1, game_id="new-1")])
    (row,) = _trash(client)
    assert row["status"] == "number_taken"
    assert _restore(client, [row["id"]]).json() == {"restored": [], "skipped": 1, "session": None}
    # Both versions of game 1 are in the trash now; only the one deleted last comes back.
    _save(client, [_game(2, seriesTitle="Finals")], removedGames={"new-1": "game"})
    result = _restore(client, [item["id"] for item in _trash(client)]).json()
    assert (result["restored"], result["skipped"]) == (["new-1"], 1)
    assert {game["seriesTitle"] for game in result["session"]["seriesGames"]} == {"Finals"}


def test_saved_over_and_expired_games_stay_out_of_the_trash(site, paid_site, monkeypatch):
    database, client, user = site
    paid_site(user.id)
    _save(client, [_game(1), _game(2)])
    _save(client, [_game(1, game_id="again", bluePicks=["Taara"]), _game(2)])
    assert _trash(client) == []
    _save(client, [_game(1, game_id="again", bluePicks=["Taara"])], removedGames={"S1-2": "game"})
    (row,) = _trash(client)
    with database._connect() as conn:
        conn.execute("UPDATE deleted_games SET deleted_at = deleted_at - ?", (31 * DAY * 1000,))
    assert _trash(client) == []
    assert _restore(client, [row["id"]]).json()["restored"] == []


def test_restore_respects_the_free_limit(site, paid_site):
    database, client, _ = site
    games = [_game(n) for n in range(1, 8)]
    _save(client, games)
    _save(client, games[1:])
    _save(client, [*games[1:], _game(1, "S2")])
    (row,) = _trash(client)
    full = _restore(client, [row["id"]])
    assert (full.status_code, full.json()["detail"]) == (409, "history_full")
    assert len(_saved_ids(client)) == 7 and len(_trash(client)) == 1


def test_team_trash_follows_the_delete_permissions(site, paid_site):
    database, client, owner = site
    paid_site(owner.id, "team_pro")
    clients = {}
    for name in ("member_one", "member_two", "outsider"):
        account = database.register_user(name, "test-password")
        if name != "outsider":
            database.invite_team_member(owner.id, account.username)
            database.respond_to_team_invite(account.id, owner.id, True)
            number = 1 if name == "member_one" else 2
            game = DraftSessionStateSchema.model_validate({"seriesGames": [_game(number)]}).model_dump()
            row_id = database.save_team_game(account.id, owner.id, "team_pro", f"S1-{number}", game["seriesGames"][0])
            database.delete_team_game(account.id, row_id)
        clients[name] = TestClient(api.app)
        clients[name].cookies.set(SESSION_COOKIE_NAME, database.create_session(account.id))
    rows = _trash(client, "team")
    assert sorted(row["game_number"] for row in rows) == [1, 2]
    (own,) = _trash(clients["member_one"], "team")
    assert own["game_number"] == 1
    other = next(row["id"] for row in rows if row["game_number"] == 2)
    assert _restore(clients["member_one"], [other], "team").json()["restored"] == []
    assert _restore(clients["outsider"], [other], "team").status_code == 403
    assert clients["outsider"].get("/draft/session/trash?scope=team").status_code == 403
    assert _restore(clients["outsider"], [other]).json()["restored"] == []
    assert _restore(clients["member_one"], [own["id"]], "team").json()["restored"] == ["S1-1"]
    assert _restore(client, [other], "team").json()["restored"] == ["S1-2"]
    assert sorted(item["author"] for item in database.team_history(owner.id)) == ["member_one", "member_two"]
    event = database.get_history_events()["items"][0]
    assert (event["scope"], event["cause"], event["games_before"], event["games_after"]) == ("team", "user", 1, 2)


def test_trash_needs_a_signed_in_account(site):
    anonymous = TestClient(api.app)
    assert anonymous.get("/draft/session/trash").status_code == 401
    assert _restore(anonymous, [1]).status_code == 401
