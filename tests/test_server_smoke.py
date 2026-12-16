"""Smoke tests that drive the real binaries (rov-server and rov-cli). Everything the app does in-process is tested in
server/rov-server/tests/api/. The Google sign-in flow is here because its stand-in signs RS256 ID tokens at test time
(tests/oauth_stand_in.py); the Rust tests have no RSA signer."""

import os
import subprocess
import time
from urllib.parse import parse_qs, urlparse

import pytest

from tests.golden_scenarios import golden_payloads
from tests.oauth_stand_in import OAuthStandIn
from tests.rust_backend import CLI_BIN

SESSION_COOKIE_NAME = "rov_session"

BUILD = {"X-Client-Build": "abc123", "User-Agent": "Mozilla/5.0 (iPhone) Mobile"}
DAY = 86_400
GOOGLE_CLIENT_ID = "test-client-id.apps.googleusercontent.com"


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


@pytest.fixture
def oauth():
    stand_in = OAuthStandIn(GOOGLE_CLIENT_ID)
    yield stand_in
    stand_in.close()


def test_privacy_policy_and_google_oauth_flow(rust_backend, oauth):
    client, _db = rust_backend("google_off.db")

    # 1. Privacy policy page is publicly accessible
    priv = client.get("/privacy")
    assert priv.status_code == 200
    assert "Privacy Policy" in priv.text

    # 2. Unconfigured Google login reports disabled in /auth/me and 503 on /auth/google/login
    assert client.get("/auth/me").json()["google_login_enabled"] is False
    assert client.get("/auth/google/login", follow_redirects=False).status_code == 503

    # 3. Configure Google OAuth against the local stand-in (real RS256 ID tokens)
    client, _db = rust_backend(
        "google_auth.db",
        google_client_id=GOOGLE_CLIENT_ID,
        google_client_secret="test-client-secret-value",
        google_redirect_uri="http://testserver/auth/google/callback",
        **oauth.config,
    )
    assert client.get("/auth/me").json()["google_login_enabled"] is True

    login_res = client.get("/auth/google/login", follow_redirects=False)
    assert login_res.status_code == 302
    loc = urlparse(login_res.headers["location"])
    assert loc.netloc == "accounts.google.com"
    qs = parse_qs(loc.query)
    assert qs["client_id"] == [GOOGLE_CLIENT_ID]
    assert qs["code_challenge_method"] == ["S256"]
    oauth_state = qs["state"][0]
    assert len(oauth_state) >= 16

    # Tampered state must fail cleanly without creating session
    bad_cb = client.get(
        "/auth/google/callback?code=abc&state=wrong-state",
        follow_redirects=False,
    )
    assert bad_cb.status_code == 302
    assert "auth_error=invalid_state" in bad_cb.headers["location"]

    oauth.google_claims = {
        "sub": "google-sub-12345",
        "email": "Coach.Alpha@gmail.com",
        "email_verified": True,
        "name": "Coach Alpha",
    }

    # Re-issue login to refresh state cookie after invalid_state cleared it
    login_res2 = client.get("/auth/google/login", follow_redirects=False)
    oauth_state2 = parse_qs(urlparse(login_res2.headers["location"]).query)["state"][0]

    cb_res = client.get(
        f"/auth/google/callback?code=auth-code-xyz&state={oauth_state2}",
        follow_redirects=False,
    )
    assert cb_res.status_code == 302
    assert cb_res.headers["location"] == "/"
    assert oauth.token_posts[-1]["code"] == "auth-code-xyz"
    assert len(oauth.token_posts[-1]["code_verifier"]) > 20

    me = client.get("/auth/me").json()
    assert me["authenticated"] is True
    assert me["user"]["username"] == "coach.alpha"
    assert me["user"]["display_name"] == "Coach Alpha"
    assert me["user"]["email"] == "coach.alpha@gmail.com"
    assert me["user"]["auth_provider"] == "google"
    assert me["user"]["display_label"] == "Coach"

    # Password login must never work against a Google-only account
    assert client.post("/auth/login", json={"username": "coach.alpha", "password": "!google-oauth"}).status_code == 401

    profile = {"user_id": me["user"]["id"], "display_name": "Coach"}
    assert client.put("/auth/profile", json=profile).json()["user"] == me["user"]
    profile["display_name"] = "Coach Mini Draft"
    assert client.put("/auth/profile", json=profile).status_code == 200
    client.post("/auth/logout")
    login_again = client.get("/auth/google/login", follow_redirects=False)
    state_again = parse_qs(urlparse(login_again.headers["location"]).query)["state"][0]
    assert (
        client.get(f"/auth/google/callback?code=again&state={state_again}", follow_redirects=False).status_code == 302
    )
    signed_in_again = client.get("/auth/me").json()["user"]
    assert signed_in_again == {
        **me["user"],
        "display_name": profile["display_name"],
        "display_name_is_custom": True,
        "display_label": profile["display_name"],
        "display_name_changes_remaining": 2,
    }

    # Unverified email must be rejected
    oauth.google_claims = {"sub": "google-sub-999", "email": "unverified@gmail.com", "email_verified": False}
    unauth_client = rust_backend.client()
    r3 = unauth_client.get("/auth/google/login", follow_redirects=False)
    s3 = parse_qs(urlparse(r3.headers["location"]).query)["state"][0]
    cb_unverified = unauth_client.get(f"/auth/google/callback?code=c&state={s3}", follow_redirects=False)
    assert cb_unverified.status_code == 302
    assert "auth_error=email_unverified" in cb_unverified.headers["location"]
    assert unauth_client.get("/auth/me").json()["authenticated"] is False
