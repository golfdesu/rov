"""Sandbox checkout, authenticated order ownership, and atomic fulfillment."""

import hashlib
import hmac
import json
import sqlite3
import time
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace

import pytest
import stripe
from fastapi.testclient import TestClient

from src.backend import api
from src.backend import db as database_module
from src.backend.db import SESSION_COOKIE_NAME, RateLimiter, UserDatabase
from tests.rust_backend import DbError, RustDb
from tests.stripe_stand_in import StripeStandIn, make_session

ORIGIN = {"Origin": "http://localhost:3000"}
WEBHOOK_SECRET = "whsec_local_test_fixture"
USERNAME = "billing_tester"
TEAM_HISTORY_LIMIT = 500


class FakeCheckout:
    def __init__(self):
        self.by_id = {}
        self.by_key = {}
        self.last_params = None

    def create(self, params, options):
        self.last_params = params
        key = options["idempotency_key"]
        if key not in self.by_key:
            session_id = f"cs_test_example{len(self.by_key)}"
            data = make_session(
                params["client_reference_id"], session_id, params["line_items"][0]["price_data"]["unit_amount"]
            )
            self.by_key[key] = session_id
            self.by_id[session_id] = data
        return self.retrieve(self.by_key[key])

    def retrieve(self, session_id):
        return stripe.checkout.Session.construct_from(self.by_id[session_id], None)

    def expire(self, session_id):
        self.by_id[session_id]["status"] = "expired"
        return self.retrieve(session_id)


@pytest.fixture
def py_sandbox(tmp_path, monkeypatch):
    monkeypatch.setattr(api.config, "env", "development")
    monkeypatch.setattr(api.config, "stripe_secret_key", "sk_test_fixture")
    monkeypatch.setattr(api.config, "stripe_webhook_secret", WEBHOOK_SECRET)
    monkeypatch.setattr(api.config.paths, "app_db_path", tmp_path / "billing.db")
    monkeypatch.setattr(api, "_billing_rate_limiter", RateLimiter(max_attempts=12))
    monkeypatch.setattr(api, "_team_rate_limiter", RateLimiter(max_attempts=40, window_seconds=60))
    fake = FakeCheckout()
    monkeypatch.setattr(
        api,
        "make_stripe_client",
        lambda _key: SimpleNamespace(v1=SimpleNamespace(checkout=SimpleNamespace(sessions=fake))),
    )
    db = api.get_user_db()
    user = db.register_user(USERNAME, "test-password", display_name="Billing Tester")
    with TestClient(api.app, base_url="http://localhost:8000") as client:
        client.cookies.set(SESSION_COOKIE_NAME, db.create_session(user.id))
        yield client, fake, db, user


@pytest.fixture
def sandbox(rust_backend):
    """The Rust server with sandbox billing against a local Stripe stand-in: `client, stripe, db, user`."""
    stand_in = StripeStandIn()
    client, db = rust_backend(
        "billing.db",
        stripe_secret_key="sk_test_fixture",
        stripe_webhook_secret=WEBHOOK_SECRET,
        stripe_api_base=stand_in.url,
    )
    user = db.register_user(USERNAME, "test-password", display_name="Billing Tester")
    client.cookies.set("rov_session", db.create_session(user.id))
    yield client, stand_in, db, user
    stand_in.close()


def create_checkout(client, tier="pro", days=30, **extra):
    return client.post(
        "/billing/checkout",
        headers=ORIGIN,
        json={"tier": tier, "days": days, "expected_username": USERNAME, **extra},
    )


def event(client, session, event_type="checkout.session.completed", secret=WEBHOOK_SECRET):
    payload = json.dumps({"id": "evt_example", "object": "event", "type": event_type, "data": {"object": session}})
    timestamp = int(time.time())
    signature = hmac.new(secret.encode(), f"{timestamp}.{payload}".encode(), hashlib.sha256).hexdigest()
    return client.post(
        "/billing/webhook", content=payload, headers={"Stripe-Signature": f"t={timestamp},v1={signature}"}
    )


def test_checkout_uses_server_price_and_keeps_one_open_order(sandbox):
    client, stripe, _, _ = sandbox
    assert create_checkout(client, amount=1).status_code == 200
    params = stripe.last_params
    assert (params["mode"], params["locale"]) == ("payment", "th")
    assert "customer_email" not in params
    assert params["allowed_payment_method_types"] == ["promptpay"]
    assert params["line_items"][0]["price_data"]["unit_amount"] == 5900
    assert params["success_url"] == "http://localhost:3000/profile"
    assert create_checkout(client).status_code == 200
    assert len(stripe.by_id) == 1
    assert create_checkout(client, days=90).json()["detail"] == "pending_order"
    order = client.get("/billing").json()["orders"][0]
    assert order["status"] == "pending"
    closed = client.post(f"/billing/orders/{order['id']}/cancel", headers=ORIGIN, json={"expected_username": USERNAME})
    assert closed.status_code == 204
    assert create_checkout(client, days=90).status_code == 200
    assert stripe.last_params["line_items"][0]["price_data"]["unit_amount"] == 13900


def test_cancel_before_checkout_attachment_never_returns_payment_link(sandbox):
    client, stripe, db, user = sandbox

    def cancel_meanwhile(params):
        assert db.close_uncreated_billing_order(params["client_reference_id"])

    stripe.after_create = cancel_meanwhile
    response = create_checkout(client)
    assert response.status_code == 409
    assert response.json() == {"detail": "checkout_closed"}
    assert stripe.by_id["cs_test_example0"]["status"] == "expired"
    assert db.user_pass_status(user.id) is None


def test_paid_webhook_validates_payment_and_grants_access_once(sandbox):
    client, stripe, db, user = sandbox
    assert create_checkout(client).status_code == 200
    session = stripe.by_id["cs_test_example0"]
    complete = {**session, "status": "complete", "payment_status": "paid", "payment_intent": "pi_example0"}
    assert event(client, complete, secret="wrong_key").status_code == 400
    for change in ({"amount_total": 1}, {"currency": "usd"}, {"livemode": True}, {"payment_method_types": ["card"]}):
        assert event(client, {**complete, **change}).status_code == 400
    assert event(client, {**complete, "payment_status": "unpaid"}).status_code == 204
    assert client.get("/billing").json()["active_pass"] is None
    assert event(client, complete).status_code == 204
    state = client.get("/billing").json()
    assert state["active_pass"]["tier"] == "pro"
    assert [(package["tier"], package["days"]) for package in state["packages"]] == [
        ("duo", 30),
        ("duo", 90),
        ("team_pro", 30),
        ("team_pro", 90),
    ]
    assert state["orders"][0]["status"] == "paid"
    expires_at = state["active_pass"]["expires_at"]
    assert expires_at == state["orders"][0]["paid_at"] + 30 * 86400
    assert event(client, complete, event_type="checkout.session.async_payment_succeeded").status_code == 204
    assert client.get("/billing").json()["active_pass"]["expires_at"] == expires_at

    # Active Pro users cannot repurchase Pro until expiry, but can upgrade to Duo (with bonus days) or Business.
    for days in (30, 90):
        response = create_checkout(client, days=days)
        assert response.status_code == 409
        assert response.json()["detail"] == "pass_active"
    assert len(stripe.by_id) == 1
    assert len(client.get("/billing").json()["orders"]) == 1

    assert create_checkout(client, tier="duo", days=30).status_code == 200
    duo_upgrade = {**stripe.by_id["cs_test_example1"], "status": "complete", "payment_status": "paid"}
    assert event(client, {**duo_upgrade, "payment_intent": "pi_example1"}).status_code == 204
    state = client.get("/billing").json()
    duo_order = next(order for order in state["orders"] if order["tier"] == "duo")
    duo_credit_days = (expires_at - duo_order["paid_at"]) // 86400 // 2
    assert state["active_pass"]["tier"] == "duo"
    assert state["active_pass"]["expires_at"] == duo_order["paid_at"] + (30 + duo_credit_days) * 86400

    with db.connect() as conn:
        conn.execute("UPDATE billing_passes SET expires_at = ? WHERE user_id = ?", (int(time.time()) - 1, user.id))
    state = client.get("/billing").json()
    assert state["active_pass"] is None
    assert len(state["packages"]) == 7
    assert create_checkout(client, days=90).status_code == 200
    renewal = {**stripe.by_id["cs_test_example2"], "status": "complete", "payment_status": "paid"}
    assert event(client, {**renewal, "payment_intent": "pi_example2"}).status_code == 204
    state = client.get("/billing").json()
    renewal_order = next(order for order in state["orders"] if order["days"] == 90)
    assert state["active_pass"]["expires_at"] == renewal_order["paid_at"] + 90 * 86400


def test_order_ownership_origin_and_production_gate(sandbox, rust_backend):
    client, stripe, db, _ = sandbox
    assert create_checkout(client, expected_username="another_user").status_code == 409
    response = client.post(
        "/billing/checkout",
        headers={"Origin": "https://elsewhere.example"},
        json={"tier": "pro", "days": 30, "expected_username": USERNAME},
    )
    assert response.status_code == 403
    assert create_checkout(client).status_code == 200
    order = client.get("/billing").json()["orders"][0]
    other = db.register_user("another_user", "test-password", display_name="Another User")
    client.cookies.set("rov_session", db.create_session(other.id))
    assert client.get("/billing").json()["orders"] == []
    cancel = client.post(
        f"/billing/orders/{order['id']}/cancel", headers=ORIGIN, json={"expected_username": "another_user"}
    )
    assert cancel.status_code == 404
    client.cookies.clear()
    assert client.get("/billing").status_code == 401

    # Sandbox billing never runs in production.
    prod, prod_db = rust_backend(
        "prod.db",
        env="production",
        stripe_secret_key="sk_test_fixture",
        stripe_webhook_secret=WEBHOOK_SECRET,
        stripe_api_base=stripe.url,
    )
    user = prod_db.register_user(USERNAME, "test-password")
    prod.cookies.set("rov_session", prod_db.create_session(user.id))
    for path in ("/billing", "/billing/team", "/billing/hero-pools"):
        assert prod.get(path).status_code == 404
    assert create_checkout(prod).status_code == 404
    assert len(stripe.by_id) == 1


def test_concurrent_webhooks_and_team_upgrade(sandbox):
    client, stripe, db, user = sandbox
    pro = db.reserve_billing_order(user.id, "pro", 90, 13900, ORIGIN["Origin"])
    workers = [RustDb(db.path) for _ in range(4)]  # separate processes, like separate server workers

    def fulfill(n):
        workers[n % 4].settle_billing_order(pro["id"], "cs_test_pro", 13900, "pi_pro")

    try:
        with ThreadPoolExecutor(max_workers=4) as pool:
            list(pool.map(fulfill, range(4)))
    finally:
        for worker in workers:
            worker.close()
    for _ in range(4):
        db.settle_billing_order(pro["id"], "cs_test_pro", 13900, "pi_pro")
    active, orders = db.billing_summary(user.id)
    assert active["expires_at"] == orders[0]["paid_at"] + 90 * 86400
    team = db.reserve_billing_order(user.id, "team_pro", 30, 23900, ORIGIN["Origin"])
    db.settle_billing_order(team["id"], "cs_test_team", 23900, "pi_team")
    team_active, orders = db.billing_summary(user.id)
    paid_at = next(order["paid_at"] for order in orders if order["id"] == team["id"])
    credit_days = (active["expires_at"] - paid_at) // 86400 // 3
    assert team_active["tier"] == "team_pro"
    assert team_active["expires_at"] == paid_at + (30 + credit_days) * 86400
    assert client.get("/billing").json()["packages"] == []
    for tier, reason in (("team_pro", "pass_active"), ("pro", "team_active")):
        for days in (30, 90):
            response = create_checkout(client, tier=tier, days=days)
            assert response.status_code == 409
            assert response.json()["detail"] == reason
    assert not stripe.by_id
    assert len(client.get("/billing").json()["orders"]) == 2


def draft_game(source_id: str) -> dict:
    return {
        "id": source_id,
        "seriesName": f"Series {source_id}",
        "timestamp": "12:00:00",
        "blueTeamName": "Blue",
        "redTeamName": "Red",
    }


def test_duo_checkout_invitation_and_shared_history(sandbox):
    client, stripe, db, owner = sandbox
    member = db.register_user("duo_friend", "test-password", display_name="Friend")
    outsider = db.register_user("duo_other", "test-password", display_name="Other")
    assert create_checkout(client, "duo", 30).status_code == 200
    assert stripe.last_params["line_items"][0]["price_data"]["unit_amount"] == 10900
    assert (
        event(
            client,
            {
                **stripe.by_id["cs_test_example0"],
                "status": "complete",
                "payment_status": "paid",
                "payment_intent": "pi_duo",
            },
        ).status_code
        == 204
    )
    own = client.get("/billing/team").json()["team"]
    assert own["capacity"] == 2 and own["is_owner"]
    assert create_checkout(client, "team_pro", 30).json()["detail"] == "duo_transition"
    assert client.post("/billing/team/invite", headers=ORIGIN, json={"username": "duo_friend"}).status_code == 204
    assert (
        client.post("/billing/team/invite", headers=ORIGIN, json={"username": "duo_other"}).json()["detail"]
        == "team_full"
    )

    def sign_in(account):
        client.cookies.set("rov_session", db.create_session(account.id))

    sign_in(outsider)
    assert client.get("/billing/team").json() == {"team": None, "received": []}
    assert client.post(f"/billing/team/accept/{owner.id}", headers=ORIGIN).status_code == 404
    assert client.get("/billing/team/history").status_code == 403
    sign_in(member)
    assert client.get("/billing/team").json()["received"][0]["owner_username"] == USERNAME
    assert client.post(f"/billing/team/accept/{owner.id}", headers=ORIGIN).status_code == 204
    assert client.post(f"/billing/team/accept/{owner.id}", headers=ORIGIN).status_code == 204
    assert client.get("/billing").json()["active_pass"]["is_owner"] is False
    assert client.get("/billing").json()["packages"] == []
    assert client.get("/auth/me").json()["user"]["draft_history_limit"] == 500
    assert client.post("/billing/team/invite", headers=ORIGIN, json={"username": "duo_other"}).status_code == 403

    copied_bans = {
        "teamAUsed": ["Omen", "Liliana"],
        "teamBUsed": ["Zip", "Aoi"],
        "universalBans": ["Toro"],
    }
    game = {**draft_game("personal-game"), "gameNumber": 3, "blueSideTeam": "B", "globalBans": copied_bans}
    legacy_game = draft_game("legacy-game")
    assert (
        client.put(
            "/draft/session",
            json={"globalBans": {"universalBans": ["Alice"]}, "seriesGames": [game, legacy_game]},
        ).status_code
        == 200
    )
    body = {"owner_id": owner.id, "tier": "duo", "source_id": game["id"]}
    assert client.post("/billing/team/history", headers=ORIGIN, json=body).status_code == 403
    assert client.get("/billing/team/history").status_code == 403
    assert (
        client.post(
            "/billing/team/history/batch",
            headers=ORIGIN,
            json={"owner_id": owner.id, "tier": "duo", "source_ids": [game["id"]]},
        ).status_code
        == 403
    )
    assert client.delete("/billing/team/history/1", headers=ORIGIN).status_code == 403
    assert len(client.get("/draft/session").json()["seriesGames"]) == 2
    sign_in(owner)
    assert client.get("/billing/team/history").status_code == 403
    assert client.post("/billing/team/history", headers=ORIGIN, json=body).status_code == 403
    assert (
        client.post(
            "/billing/team/history",
            headers=ORIGIN,
            json={
                **body,
                "source_id": "shared-game",
                "tier": "team_pro",
                "game": {**draft_game("shared-game"), "globalBans": copied_bans},
            },
        ).status_code
        == 403
    )
    assert client.post(f"/billing/team/remove/{member.id}", headers=ORIGIN).status_code == 204
    sign_in(member)
    assert client.get("/billing/team/history").status_code == 403
    assert client.post("/billing/team/history", headers=ORIGIN, json=body).status_code == 403
    assert client.get("/draft/session").json()["seriesGames"][0]["id"] == game["id"]
    assert client.get("/auth/me").json()["user"]["draft_history_limit"] == 7


def test_team_pro_seats_capacity_and_expiry(sandbox):
    client, _, db, owner = sandbox
    order = db.reserve_billing_order(owner.id, "team_pro", 90, 56900, ORIGIN["Origin"])
    db.settle_billing_order(order["id"], "cs_test_team", 56900, "pi_team")
    members = [db.register_user(f"team_member_{number}", "test-password", display_name="Member") for number in range(5)]
    for member in members[:4]:
        db.invite_team_member(owner.id, member.username)
    with pytest.raises(DbError, match="team_full"):
        db.invite_team_member(owner.id, members[4].username)
    workers = [RustDb(db.path) for _ in range(4)]
    try:
        with ThreadPoolExecutor(max_workers=4) as pool:
            list(pool.map(lambda w, m: w.respond_to_team_invite(m.id, owner.id, True), workers, members[:4]))
    finally:
        for worker in workers:
            worker.close()
    assert len(client.get("/billing/team").json()["team"]["members"]) == 5

    # Fill the shared history to one below its limit, so the next new game is the last one that fits.
    filler = [draft_game(f"filler-{n}") for n in range(TEAM_HISTORY_LIMIT - 1)]
    db.save_team_games(owner.id, owner.id, "team_pro", [g["id"] for g in filler], filler)
    first = draft_game("team-game-1")
    second = draft_game("team-game-2")
    game_id = db.save_team_game(owner.id, owner.id, "team_pro", first["id"], first)
    assert db.save_team_game(owner.id, owner.id, "team_pro", first["id"], first) == game_id
    with pytest.raises(DbError, match="history_full"):
        db.save_team_game(owner.id, owner.id, "team_pro", second["id"], second)
    db.delete_team_game(owner.id, game_id)
    db.save_team_game(owner.id, owner.id, "team_pro", second["id"], second)
    with db.connect() as conn:
        conn.execute("UPDATE billing_passes SET expires_at = ? WHERE user_id = ?", (int(time.time()), owner.id))
    assert db.team_overview(members[0].id)["team"] is None
    assert client.get("/billing/team/history").status_code == 403


def test_duo_schema_migrates_existing_billing_rows(tmp_path):
    path = tmp_path / "legacy-billing.db"
    legacy = RustDb(path)
    user = legacy.register_user("team_owner", "test-password", display_name="Owner")
    order = legacy.reserve_billing_order(user.id, "team_pro", 30, 23900, ORIGIN["Origin"])
    legacy.settle_billing_order(order["id"], "cs_test_legacy", 23900, "pi_legacy")
    legacy.close()
    # Put the billing tables back to their shape from before Duo existed.
    with sqlite3.connect(path) as conn:
        conn.execute("PRAGMA writable_schema = ON")
        conn.execute(
            "UPDATE sqlite_master SET sql = replace(sql, ?, ?) WHERE type = 'table'",
            ("'pro', 'duo', 'team_pro'", "'pro', 'team_pro'"),
        )
        conn.execute("PRAGMA writable_schema = OFF")
    with sqlite3.connect(path) as conn:
        assert "'duo'" not in conn.execute("SELECT sql FROM sqlite_master WHERE name = 'billing_passes'").fetchone()[0]
    db = RustDb(path)
    try:
        assert db.team_overview(user.id)["team"]["capacity"] == 5
        assert db.get_billing_order(user.id, order["id"])["stripe_payment_id"] == "pi_legacy"
        another = db.register_user("duo_owner", "test-password", display_name="Duo Owner")
        assert db.reserve_billing_order(another.id, "duo", 90, 25900, ORIGIN["Origin"])["tier"] == "duo"
    finally:
        db.close()


def test_sandbox_personal_history_preserves_existing_games_at_capacity(sandbox):
    client, _, db, user = sandbox
    games = [draft_game(str(number)) for number in range(8)]
    assert client.put("/draft/session", json={"seriesGames": games[:7], "updatedAt": 1}).status_code == 200
    full = client.put("/draft/session", json={"seriesGames": games, "updatedAt": 2})
    assert full.status_code == 422 and full.json()["detail"] == "history_full"
    assert len(client.get("/draft/session").json()["seriesGames"]) == 7
    order = db.reserve_billing_order(user.id, "pro", 30, 5900, ORIGIN["Origin"])
    db.settle_billing_order(order["id"], "cs_test_pro", 5900, "pi_pro")
    assert client.put("/draft/session", json={"seriesGames": games, "updatedAt": 3}).status_code == 200
    with db.connect() as conn:
        conn.execute("UPDATE billing_passes SET expires_at = ? WHERE user_id = ?", (int(time.time()), user.id))
    updated = client.put("/draft/session", json={"seriesGames": games, "updatedAt": 4, "stepIndex": 1})
    assert updated.status_code == 200 and len(updated.json()["seriesGames"]) == 8
    again = client.put("/draft/session", json={"seriesGames": [*games, draft_game("new")], "updatedAt": 5})
    assert again.status_code == 422
    assert client.put("/draft/session", json={"seriesGames": games[1:], "updatedAt": 6}).status_code == 200


def test_free_history_limit_change_preserves_games_saved_under_old_limit(sandbox):
    client, _, db, user = sandbox
    legacy_games = [draft_game(f"legacy-{number}") for number in range(14)]
    # Saved when the free limit was 14.
    with db.connect() as conn:
        conn.execute(
            "INSERT INTO user_draft_states (user_id, payload_json, updated_at) VALUES (?, ?, 1)",
            (user.id, json.dumps({"seriesGames": legacy_games, "updatedAt": 1})),
        )

    def saved_ids():
        return [game["id"] for game in client.get("/draft/session").json()["seriesGames"]]

    assert client.get("/auth/me").json()["user"]["draft_history_limit"] == 7
    assert saved_ids() == [game["id"] for game in legacy_games]
    edited = [{**legacy_games[0], "gameName": "Edited game"}, *legacy_games[1:]]
    assert client.put("/draft/session", json={"seriesGames": edited, "updatedAt": 2}).status_code == 200
    assert client.get("/draft/session").json()["seriesGames"][0]["gameName"] == "Edited game"

    new_game = draft_game("new-game")
    blocked = client.put("/draft/session", json={"seriesGames": [*edited, new_game], "updatedAt": 3})
    assert blocked.status_code == 422 and blocked.json()["detail"] == "history_full"
    assert saved_ids() == [game["id"] for game in legacy_games]
    assert client.put("/draft/session", json={"seriesGames": edited[:7], "updatedAt": 4}).status_code == 200
    still_full = client.put("/draft/session", json={"seriesGames": [*edited[:7], new_game], "updatedAt": 5})
    assert still_full.status_code == 422 and still_full.json()["detail"] == "history_full"
    assert client.put("/draft/session", json={"seriesGames": edited[:6], "updatedAt": 6}).status_code == 200
    assert (
        client.put("/draft/session", json={"seriesGames": [*edited[:6], new_game], "updatedAt": 7}).status_code == 200
    )
    assert saved_ids() == [game["id"] for game in edited[:6]] + ["new-game"]


def test_hero_pools_limits_and_team_sharing(sandbox):
    client, _, db, owner = sandbox
    member = db.register_user("pool_member", "test-password", display_name="Pool Member")
    free_res = client.put(
        "/billing/hero-pools",
        headers=ORIGIN,
        json={"scope": "personal", "team_name": "BRU", "lanes": {"Jungle": ["Nakroth", "Nakroth", "Aoi"]}},
    )
    assert free_res.status_code == 200
    assert free_res.json()["lanes"]["Jungle"] == ["Nakroth", "Aoi"]
    # Case-insensitive update of existing team pool stays within the 1-pool Free limit
    upd_res = client.put(
        "/billing/hero-pools",
        headers=ORIGIN,
        json={"scope": "personal", "team_name": "bru", "lanes": {"Mid": ["Liliana"]}},
    )
    assert upd_res.status_code == 200 and upd_res.json()["id"] == free_res.json()["id"]
    # Second distinct team pool succeeds within the 2-pool Free limit; third is blocked
    second_free = client.put(
        "/billing/hero-pools",
        headers=ORIGIN,
        json={"scope": "personal", "team_name": "FS", "lanes": {"Mid": ["Krixi"]}},
    )
    assert second_free.status_code == 200
    third_free = client.put(
        "/billing/hero-pools",
        headers=ORIGIN,
        json={"scope": "personal", "team_name": "HD", "lanes": {"Mid": ["Tulen"]}},
    )
    assert third_free.status_code == 409 and third_free.json()["detail"] == "pool_limit_reached"
    assert (
        client.put(
            "/billing/hero-pools",
            headers=ORIGIN,
            json={"scope": "team", "team_name": "BRU", "lanes": {"Mid": ["Krixi"]}},
        ).status_code
        == 403
    )

    # Upgrade owner to Duo and invite member (personal 50 pools each, no shared team pools)
    order = db.reserve_billing_order(owner.id, "duo", 30, 10900, ORIGIN["Origin"])
    db.settle_billing_order(order["id"], "cs_test_duo_pool", 10900, "pi_duo_pool")
    db.invite_team_member(owner.id, member.username)
    db.respond_to_team_invite(member.id, owner.id, True)
    assert client.get("/auth/me").json()["user"]["is_paid"] is True
    paid_overview = client.get("/billing/hero-pools").json()
    assert paid_overview["personal_limit"] == 50
    assert paid_overview["team_limit"] == 0
    assert paid_overview["team_tier"] is None
    assert (
        client.put(
            "/billing/hero-pools",
            headers=ORIGIN,
            json={"scope": "personal", "team_name": "FS", "lanes": {"Roam": ["Toro"]}},
        ).status_code
        == 200
    )
    assert (
        client.put(
            "/billing/hero-pools",
            headers=ORIGIN,
            json={"scope": "team", "team_name": "Team A", "lanes": {"DS_Lane": ["Florentino"]}},
        ).status_code
        == 403
    )
    client.cookies.set("rov_session", db.create_session(member.id))
    assert client.get("/billing/hero-pools").json()["personal_limit"] == 50
    assert client.get("/billing/hero-pools").json()["team_limit"] == 0
    assert (
        client.put(
            "/billing/hero-pools",
            headers=ORIGIN,
            json={"scope": "team", "team_name": "Team A", "lanes": {"DS_Lane": ["Omen"]}},
        ).status_code
        == 403
    )

    # Business grants 50 shared team Hero Pools across the team owner and accepted members
    team_owner = db.register_user("team_pool_owner", "test-password", display_name="Team Owner")
    team_member = db.register_user("team_pool_member", "test-password", display_name="Team Member")
    t_order = db.reserve_billing_order(team_owner.id, "team_pro", 30, 23900, ORIGIN["Origin"])
    db.settle_billing_order(t_order["id"], "cs_test_team_pool", 23900, "pi_team_pool")
    db.invite_team_member(team_owner.id, team_member.username)
    db.respond_to_team_invite(team_member.id, team_owner.id, True)

    client.cookies.set("rov_session", db.create_session(team_owner.id))
    assert (
        client.put(
            "/billing/hero-pools",
            headers=ORIGIN,
            json={"scope": "personal", "team_name": "FS", "lanes": {"Roam": ["Toro"]}},
        ).status_code
        == 200
    )
    team_overview = client.get("/billing/hero-pools").json()
    assert team_overview["personal_limit"] == 50
    assert team_overview["team_limit"] == 50
    assert team_overview["team_tier"] == "team_pro"
    shared = client.put(
        "/billing/hero-pools",
        headers=ORIGIN,
        json={"scope": "team", "team_name": "Team A", "lanes": {"DS_Lane": ["Florentino"]}},
    )
    assert shared.status_code == 200
    pool_id = shared.json()["id"]

    # Creating a new pool with a duplicate case-insensitive name must fail without overwriting
    dup = client.put(
        "/billing/hero-pools",
        headers=ORIGIN,
        json={"scope": "team", "team_name": "team a", "lanes": {"DS_Lane": ["Omen"]}, "create_only": True},
    )
    assert dup.status_code == 409 and dup.json()["detail"] == "duplicate_team_name"
    assert client.get("/billing/hero-pools").json()["team"][0]["lanes"]["DS_Lane"] == ["Florentino"]

    # Renaming an existing personal pool via pool_id updates in place without creating a second row
    personal_list = client.get("/billing/hero-pools").json()["personal"]
    fs_pool = next(item for item in personal_list if item["team_name"] == "FS")
    renamed = client.put(
        "/billing/hero-pools",
        headers=ORIGIN,
        json={
            "scope": "personal",
            "team_name": "FS2",
            "lanes": {"Roam": ["Toro", "Zip"]},
            "pool_id": fs_pool["id"],
        },
    )
    assert renamed.status_code == 200
    assert renamed.json()["id"] == fs_pool["id"]
    assert renamed.json()["team_name"] == "FS2"
    after_rename = client.get("/billing/hero-pools").json()["personal"]
    assert len(after_rename) == len(personal_list)
    assert all(item["team_name"] != "FS" for item in after_rename)

    # Renaming onto another existing pool name in the same scope must fail with 409
    other = client.put(
        "/billing/hero-pools",
        headers=ORIGIN,
        json={"scope": "personal", "team_name": "BAC", "lanes": {"Mid": ["Liliana"]}, "create_only": True},
    )
    assert other.status_code == 200
    rename_conflict = client.put(
        "/billing/hero-pools",
        headers=ORIGIN,
        json={
            "scope": "personal",
            "team_name": "bac",
            "lanes": {"Roam": ["Toro"]},
            "pool_id": fs_pool["id"],
        },
    )
    assert rename_conflict.status_code == 409 and rename_conflict.json()["detail"] == "duplicate_team_name"

    # Member can read & update shared team pool, and loses access when removed
    client.cookies.set("rov_session", db.create_session(team_member.id))
    assert client.get("/billing/hero-pools").json()["team"][0]["team_name"] == "Team A"
    assert (
        client.put(
            "/billing/hero-pools",
            headers=ORIGIN,
            json={"scope": "team", "team_name": "Team A", "lanes": {"DS_Lane": ["Omen"]}},
        ).status_code
        == 200
    )
    db.manage_team_member(team_owner.id, team_member.id, revoke_invite=False)
    assert client.get("/billing/hero-pools").json()["team"] == []
    assert client.delete(f"/billing/hero-pools/{pool_id}", headers=ORIGIN).status_code == 403


def test_tournament_assignment_preserves_series_identity_and_team_permissions(sandbox):
    client, _, db, owner = sandbox
    order = db.reserve_billing_order(owner.id, "team_pro", 30, 23900, ORIGIN["Origin"])
    db.settle_billing_order(order["id"], "cs_test_tournament", 23900, "pi_tournament")
    member = db.register_user("tournament_friend", "test-password", display_name="Friend")
    db.invite_team_member(owner.id, member.username)
    db.respond_to_team_invite(member.id, owner.id, True)
    cup = {"id": "cup-one", "name": "MiniDraft Cup"}
    legacy = {**draft_game("before-tournaments"), "seriesName": "Shared matchup", "winner": "A"}
    first = {**draft_game("first-series-game"), "seriesName": "Shared matchup", "seriesId": "series-one"}
    second = {
        **draft_game("second-series-game"),
        "seriesName": "Shared matchup",
        "seriesId": "series-two",
        "tournament": cup,
    }
    assert client.put("/draft/session", json={"seriesGames": [legacy, first, second]}).status_code == 200
    personal = client.get("/draft/session").json()["seriesGames"]
    assert personal[0]["seriesId"] is None and personal[0]["tournament"] is None
    assert personal[2]["seriesId"] == second["seriesId"] and personal[2]["tournament"] == cup

    team = {"owner_id": owner.id, "tier": "team_pro"}
    assert (
        client.post(
            "/billing/team/history/batch",
            headers=ORIGIN,
            json={**team, "source_ids": [item["id"] for item in personal]},
        ).status_code
        == 200
    )
    entries = {row["game"]["id"]: row for row in client.get("/billing/team/history").json()}
    assert entries[second["id"]]["game"]["tournament"] == cup

    def assign(game_id: int, tournament: dict | None):
        return client.put(
            f"/billing/team/history/{game_id}/tournament", headers=ORIGIN, json={"tournament": tournament}
        )

    client.cookies.set("rov_session", db.create_session(member.id))
    assert assign(entries[legacy["id"]]["id"], cup).status_code == 403
    client.cookies.set("rov_session", db.create_session(owner.id))
    assert assign(entries[legacy["id"]]["id"], cup).status_code == 204
    assert assign(entries[first["id"]]["id"], {"id": "bad id", "name": "Invalid"}).status_code == 422

    # A later unassigned save in the legacy series inherits its shared tournament.
    another = {**legacy, "id": "another-legacy", "gameNumber": 2}
    assert (
        client.post(
            "/billing/team/history", headers=ORIGIN, json={**team, "source_id": another["id"], "game": another}
        ).status_code
        == 204
    )
    shared = {row["game"]["id"]: row["game"] for row in client.get("/billing/team/history").json()}
    assert shared[legacy["id"]]["winner"] == "A"
    assert shared[legacy["id"]]["tournament"] == shared[another["id"]]["tournament"] == cup
    assert shared[first["id"]]["tournament"] is None
    assert shared[second["id"]]["tournament"] == cup
    assert assign(entries[legacy["id"]]["id"], None).status_code == 204
    shared = {row["game"]["id"]: row["game"] for row in client.get("/billing/team/history").json()}
    assert shared[legacy["id"]]["tournament"] is None and shared[another["id"]]["tournament"] is None
    assert shared[second["id"]]["tournament"] == cup

    member_game = {**draft_game("member-tournament-game"), "seriesId": "member-series"}
    client.cookies.set("rov_session", db.create_session(member.id))
    assert (
        client.post(
            "/billing/team/history",
            headers=ORIGIN,
            json={**team, "source_id": member_game["id"], "game": member_game},
        ).status_code
        == 204
    )
    rows = {row["game"]["id"]: row for row in client.get("/billing/team/history").json()}
    anchors = [rows[member_game["id"]]["id"], rows[legacy["id"]]["id"]]
    retrospective = {"id": "old-cup", "name": "Old Cup"}
    endpoint = "/billing/team/history/tournament"
    params = {"game_ids": anchors, "tournament": retrospective}
    assert client.put(endpoint, headers=ORIGIN, json=params).status_code == 403
    assert client.get("/billing/team/history").json() == list(rows.values())
    client.cookies.set("rov_session", db.create_session(owner.id))
    assert client.put(endpoint, headers=ORIGIN, json={**params, "game_ids": [*anchors, 99999]}).status_code == 404
    assert client.get("/billing/team/history").json() == list(rows.values())
    assert client.put(endpoint, headers=ORIGIN, json={**params, "game_ids": []}).status_code == 422
    assert client.put(endpoint, headers=ORIGIN, json=params).status_code == 204
    after = {row["game"]["id"]: row for row in client.get("/billing/team/history").json()}
    for game in (member_game, legacy, another):
        original = rows[game["id"]]
        assert after[game["id"]] == {**original, "game": {**original["game"], "tournament": retrospective}}
    assert after[first["id"]] == rows[first["id"]] and after[second["id"]] == rows[second["id"]]
    assert client.get("/draft/session").json()["seriesGames"] == personal


def test_team_history_rename_keeps_group_identity_and_scope(sandbox):
    client, _, db, owner = sandbox
    order = db.reserve_billing_order(owner.id, "team_pro", 30, 23900, ORIGIN["Origin"])
    db.settle_billing_order(order["id"], "cs_test_rename", 23900, "pi_rename")
    member = db.register_user("rename_member", "test-password", display_name="Member")
    db.invite_team_member(owner.id, member.username)
    db.respond_to_team_invite(member.id, owner.id, True)
    cup = {"id": "cup-one", "name": "Old Cup"}
    legacy = {**draft_game("old-rename-game"), "seriesName": "Original name", "tournament": cup, "winner": "A"}
    rematch = {**draft_game("other-rename-game"), "seriesName": "Final", "seriesId": "other-match", "tournament": cup}
    team = {"owner_id": owner.id, "tier": "team_pro"}
    assert client.put("/draft/session", json={"seriesGames": [legacy, rematch]}).status_code == 200
    personal = client.get("/draft/session").json()["seriesGames"]

    def add(game):
        return client.post(
            "/billing/team/history", headers=ORIGIN, json={**team, "source_id": game["id"], "game": game}
        )

    def history():
        return {row["game"]["id"]: row for row in client.get("/billing/team/history").json()}

    def rename(game_id, target, name):
        return client.put(
            f"/billing/team/history/{game_id}/name", headers=ORIGIN, json={"target": target, "name": name}
        )

    assert add(legacy).status_code == add(rematch).status_code == 204
    legacy_next = {**legacy, "id": "old-rename-g2", "gameNumber": 2}
    client.cookies.set("rov_session", db.create_session(member.id))
    assert add(legacy_next).status_code == 204
    before = history()
    member_row = before[legacy_next["id"]]["id"]
    owner_row = before[legacy["id"]]["id"]
    assert rename(member_row, "series", "Final").status_code == 403
    assert rename(member_row, "tournament", "New Cup").status_code == 403
    assert rename(member_row, "game", "Rematch notes").status_code == 403
    assert rename(owner_row, "game", "Opening").status_code == 403
    assert history() == before

    client.cookies.set("rov_session", db.create_session(owner.id))
    assert rename(owner_row, "series", None).status_code == 422
    assert rename(owner_row, "game", "x" * 65).status_code == 422
    assert rename(owner_row, "tournament", "New Cup").status_code == 204
    assert rename(owner_row, "series", "Final").status_code == 204
    assert rename(owner_row, "game", "  Opening  ").status_code == 204
    names = {**cup, "name": "New Cup"}
    after = history()
    assert after[legacy["id"]]["game"] == {
        **before[legacy["id"]]["game"],
        "tournament": names,
        "seriesTitle": "Final",
        "gameName": "Opening",
        "gameNameShared": True,
    }
    assert after[legacy_next["id"]]["game"] == {
        **before[legacy_next["id"]]["game"],
        "tournament": names,
        "seriesTitle": "Final",
        "gameName": "Opening",
        "gameNameShared": True,
    }
    assert after[rematch["id"]]["game"] == {**before[rematch["id"]]["game"], "tournament": names}
    assert client.get("/draft/session").json()["seriesGames"] == personal

    stale = {**legacy, "id": "old-rename-g3", "gameNumber": 3}
    another_series = {**legacy, "id": "new-rename-match", "seriesId": "more-match"}
    assert add(stale).status_code == add(another_series).status_code == 204
    current = history()
    assert current[stale["id"]]["game"]["seriesTitle"] == "Final"
    assert current[stale["id"]]["game"]["gameName"] == "Opening"
    assert current[another_series["id"]]["game"]["tournament"] == names
    assert current[another_series["id"]]["game"]["gameName"] is None

    assert rename(owner_row, "game", None).status_code == 204
    g4 = {**legacy, "id": "old-rename-g4", "gameNumber": 4, "gameName": "Stale name", "gameNameShared": True}
    assert add(g4).status_code == 204
    current = history()
    for game in (legacy, legacy_next, stale, g4):
        assert current[game["id"]]["game"]["gameName"] is None
        assert current[game["id"]]["game"]["gameNameShared"] is True


def test_team_history_series_edit_keeps_side_mapping_and_legacy_identity(sandbox):
    client, _, db, owner = sandbox
    order = db.reserve_billing_order(owner.id, "team_pro", 30, 23900, ORIGIN["Origin"])
    db.settle_billing_order(order["id"], "cs_test_series_edit", 23900, "pi_series_edit")
    member = db.register_user("series_editor", "test-password", display_name="Member")
    db.invite_team_member(owner.id, member.username)
    db.respond_to_team_invite(member.id, owner.id, True)
    group = {"owner_id": owner.id, "tier": "team_pro"}
    g1 = {
        **draft_game("legacy-side-g1"),
        "seriesName": "",
        "blueTeamName": "Owls",
        "redTeamName": "Falcons",
        "blueSideTeam": "A",
        "winner": "A",
    }
    g2 = {
        **g1,
        "id": "legacy-side-g2",
        "gameNumber": 2,
        "blueTeamName": "Falcons",
        "redTeamName": "Owls",
        "blueSideTeam": "B",
        "winner": "B",
    }
    tournament = {"id": "winter-cup", "name": "Winter Cup"}
    rematch = {**g1, "id": "side-rematch", "seriesId": "same-teams-new-series", "tournament": tournament}

    def share(game):
        return client.post(
            "/billing/team/history", headers=ORIGIN, json={**group, "source_id": game["id"], "game": game}
        )

    def history():
        return {row["game"]["id"]: row for row in client.get("/billing/team/history").json()}

    assert share(g1).status_code == share(rematch).status_code == 204
    client.cookies.set("rov_session", db.create_session(member.id))
    assert share(g2).status_code == 204
    before = history()
    endpoint = f"/billing/team/history/{before[g2['id']]['id']}/series"
    edits = {
        "seriesTitle": "  Decider  ",
        "gameName": "Finals",
        "teams": {"teamAName": "New Owls", "teamBName": "New Falcons"},
        "tournament": {**tournament, "name": "Stale name"},
    }
    assert client.put(endpoint, headers=ORIGIN, json=edits).status_code == 403
    assert history() == before
    client.cookies.set("rov_session", db.create_session(owner.id))
    assert client.put(endpoint, headers=ORIGIN, json={"teams": {"teamAName": "Incomplete"}}).status_code == 422
    assert client.put(endpoint, headers=ORIGIN, json=edits).status_code == 204
    after = history()
    for game in (g1, g2):
        blue, red = ("New Owls", "New Falcons") if game["blueSideTeam"] == "A" else ("New Falcons", "New Owls")
        assert after[game["id"]]["game"] == {
            **before[game["id"]]["game"],
            "seriesName": "Owls vs Falcons",
            "seriesTitle": "Decider",
            "gameName": "Finals",
            "gameNameShared": True,
            "teamNamesShared": True,
            "blueTeamName": blue,
            "redTeamName": red,
            "tournament": tournament,
        }
    assert after[rematch["id"]] == before[rematch["id"]]

    g3 = {**g2, "id": "legacy-side-g3", "gameNumber": 3}
    assert share(g3).status_code == 204
    new_game = history()[g3["id"]]["game"]
    assert new_game["blueTeamName"] == "New Falcons" and new_game["redTeamName"] == "New Owls"
    assert new_game["seriesName"] == "Owls vs Falcons" and new_game["gameName"] == "Finals"
    assert new_game["tournament"] == tournament
    assert client.put(endpoint, headers=ORIGIN, json={"seriesTitle": "Decider 2"}).status_code == 204
    assert history()[g3["id"]]["game"]["gameName"] == "Finals"
    assert history()[g3["id"]]["game"]["tournament"] == tournament

    assert client.put(endpoint, headers=ORIGIN, json={"tournament": None}).status_code == 204
    final = history()
    assert all(final[game["id"]]["game"]["tournament"] is None for game in (g1, g2, g3))
    assert final[rematch["id"]] == before[rematch["id"]]


def test_draft_sync_keeps_legacy_duplicate_heroes_without_sharing_invalid_games(sandbox):
    client, _, db, owner = sandbox
    legacy = {
        **draft_game("legacy-duplicate"),
        "seriesName": "Older series",
        "blueBans": ["Toro"],
        "bluePicks": ["Toro"],
        "gameNumber": 4,
        "winner": "A",
        "pickLanes": {"Toro": "Roam"},
    }
    edited = {**draft_game("continued-series"), "seriesId": "next-series", "seriesName": "Scrim"}
    db.save_user_draft_state(owner.id, {"updatedAt": 100, "seriesGames": [edited, legacy]}, 100)
    loaded = client.get("/draft/session")
    assert loaded.status_code == 200
    existing, previous = loaded.json()["seriesGames"]
    assert previous["blueBans"] == previous["bluePicks"] == ["Toro"]

    saved = client.put(
        "/draft/session",
        json={
            "updatedAt": 200,
            "blueBans": ["Zip"],
            "globalBans": {"seriesId": "next-series", "seriesTitle": "Renamed scrim", "gameNumber": 2},
            "seriesGames": [{**existing, "seriesTitle": "Renamed scrim"}, previous],
        },
    )
    assert saved.status_code == 200
    reloaded = client.get("/draft/session").json()
    assert reloaded["seriesGames"][1] == previous
    assert reloaded["seriesGames"][0]["seriesTitle"] == "Renamed scrim"
    assert reloaded["blueBans"] == ["Zip"] and reloaded["globalBans"]["gameNumber"] == 2

    order = db.reserve_billing_order(owner.id, "team_pro", 30, 23900, ORIGIN["Origin"])
    db.settle_billing_order(order["id"], "cs_test_legacy_draft", 23900, "pi_legacy_draft")
    team = {"owner_id": owner.id, "tier": "team_pro"}
    rejected = client.post(
        "/billing/team/history/batch", headers=ORIGIN, json={**team, "source_ids": [edited["id"], legacy["id"]]}
    )
    assert rejected.status_code == 422 and rejected.json()["detail"] == "invalid_team_game"
    rejected = client.post("/billing/team/history", headers=ORIGIN, json={**team, "source_id": legacy["id"]})
    assert rejected.status_code == 422 and rejected.json()["detail"] == "invalid_team_game"
    assert client.get("/billing/team/history").json() == []


def test_team_history_batch_series_copy_idempotent_and_atomic(sandbox):
    client, _, db, owner = sandbox
    order = db.reserve_billing_order(owner.id, "team_pro", 30, 23900, ORIGIN["Origin"])
    db.settle_billing_order(order["id"], "cs_test_batch", 23900, "pi_batch")

    g1 = {**draft_game("series-g1"), "gameNumber": 1}
    g2 = {**draft_game("series-g2"), "gameNumber": 2}
    g3 = {**draft_game("series-g3"), "gameNumber": 3}
    g4 = {**draft_game("series-g4"), "gameNumber": 4}
    assert client.put("/draft/session", json={"seriesGames": [g1, g2, g3, g4], "updatedAt": 1}).status_code == 200

    # Copy 3 games of the series in chronological order -> 200 copied=3, skipped=0
    res = client.post(
        "/billing/team/history/batch",
        headers=ORIGIN,
        json={"owner_id": owner.id, "tier": "team_pro", "source_ids": [g1["id"], g2["id"], g3["id"]]},
    )
    assert res.status_code == 200
    assert res.json() == {"copied": 3, "skipped": 0}
    history = client.get("/billing/team/history").json()
    assert [entry["game"]["id"] for entry in history] == [g3["id"], g2["id"], g1["id"]]

    # Re-copying the same series is idempotent
    res_dup = client.post(
        "/billing/team/history/batch",
        headers=ORIGIN,
        json={"owner_id": owner.id, "tier": "team_pro", "source_ids": [g1["id"], g2["id"], g3["id"]]},
    )
    assert res_dup.status_code == 200
    assert res_dup.json() == {"copied": 0, "skipped": 3}

    # Partial overlap: g3 already exists, g4 is new
    res_partial = client.post(
        "/billing/team/history/batch",
        headers=ORIGIN,
        json={"owner_id": owner.id, "tier": "team_pro", "source_ids": [g3["id"], g4["id"]]},
    )
    assert res_partial.status_code == 200
    assert res_partial.json() == {"copied": 1, "skipped": 1}
    assert len(client.get("/billing/team/history").json()) == 4

    # Atomic rollback on history_full: 5 slots total, 4 used -> inserting 2 new games fails with 409 & 0 inserts
    filler = [draft_game(f"filler-{n}") for n in range(TEAM_HISTORY_LIMIT - 5)]
    db.save_team_games(owner.id, owner.id, "team_pro", [g["id"] for g in filler], filler)
    g5 = {**draft_game("series-g5"), "gameNumber": 5}
    g6 = {**draft_game("series-g6"), "gameNumber": 6}
    assert (
        client.put("/draft/session", json={"seriesGames": [g1, g2, g3, g4, g5, g6], "updatedAt": 2}).status_code == 200
    )
    full = client.post(
        "/billing/team/history/batch",
        headers=ORIGIN,
        json={"owner_id": owner.id, "tier": "team_pro", "source_ids": [g5["id"], g6["id"]]},
    )
    assert full.status_code == 409 and full.json()["detail"] == "history_full"
    assert len(client.get("/billing/team/history").json()) == TEAM_HISTORY_LIMIT - 1

    # Atomic rollback on game_not_found: 1 valid + 1 missing -> 404 & 0 inserts (with room for both)
    filler_entry = next(e for e in client.get("/billing/team/history").json() if e["game"]["id"] == "filler-0")
    assert client.delete(f"/billing/team/history/{filler_entry['id']}", headers=ORIGIN).status_code == 204
    missing = client.post(
        "/billing/team/history/batch",
        headers=ORIGIN,
        json={"owner_id": owner.id, "tier": "team_pro", "source_ids": [g5["id"], "nonexistent-game"]},
    )
    assert missing.status_code == 404 and missing.json()["detail"] == "game_not_found"
    assert len(client.get("/billing/team/history").json()) == TEAM_HISTORY_LIMIT - 2

    # Fallback snapshot payload succeeds even before PUT /draft/session syncs g7 to user_draft_states
    g7 = {**draft_game("series-g7-unsynced"), "gameNumber": 7}
    unsynced = client.post(
        "/billing/team/history/batch",
        headers=ORIGIN,
        json={
            "owner_id": owner.id,
            "tier": "team_pro",
            "source_ids": [g7["id"]],
            "games": [g7],
        },
    )
    assert unsynced.status_code == 200
    assert unsynced.json() == {"copied": 1, "skipped": 0}
    assert len(client.get("/billing/team/history").json()) == TEAM_HISTORY_LIMIT - 1

    # Reject malformed draft game payloads with duplicate in-game heroes or > 5 picks
    dup_hero = {**draft_game("dup-hero-game"), "bluePicks": ["Violet"], "redPicks": ["Violet"]}
    assert (
        client.post(
            "/billing/team/history/batch",
            headers=ORIGIN,
            json={"owner_id": owner.id, "tier": "team_pro", "source_ids": [dup_hero["id"]], "games": [dup_hero]},
        ).status_code
        == 422
    )
    too_many_picks = {
        **draft_game("too-many-picks"),
        "bluePicks": ["Violet", "Tulen", "Thane", "Aoi", "Omen", "Florentino"],
    }
    assert (
        client.post(
            "/billing/team/history/batch",
            headers=ORIGIN,
            json={
                "owner_id": owner.id,
                "tier": "team_pro",
                "source_ids": [too_many_picks["id"]],
                "games": [too_many_picks],
            },
        ).status_code
        == 422
    )


def test_live_billing_mode_uses_https_production_origins_and_rejects_test_events(tmp_path, monkeypatch):
    from src.backend.billing import apply_checkout_result, hosted_checkout_url
    from src.backend.config import Config

    live_cfg = Config(env="production")
    assert not live_cfg.billing_enabled
    monkeypatch.setattr(live_cfg, "stripe_secret_key", "rk_live_fixture")
    monkeypatch.setattr(live_cfg, "stripe_webhook_secret", WEBHOOK_SECRET)
    assert live_cfg.stripe_livemode and live_cfg.billing_enabled

    # Test key in production or live key in development must never enable billing
    prod_with_test = Config(env="production")
    monkeypatch.setattr(prod_with_test, "stripe_secret_key", "sk_test_fixture")
    monkeypatch.setattr(prod_with_test, "stripe_webhook_secret", WEBHOOK_SECRET)
    assert not prod_with_test.billing_enabled and not prod_with_test.stripe_livemode

    dev_with_live = Config(env="development")
    monkeypatch.setattr(dev_with_live, "stripe_secret_key", "rk_live_fixture")
    monkeypatch.setattr(dev_with_live, "stripe_webhook_secret", WEBHOOK_SECRET)
    assert not dev_with_live.billing_enabled and not dev_with_live.stripe_livemode

    # Kill-switch disables live mode even when live keys exist
    monkeypatch.setattr(live_cfg, "stripe_live_enabled", False)
    assert not live_cfg.billing_enabled and not live_cfg.stripe_livemode
    monkeypatch.setattr(live_cfg, "stripe_live_enabled", True)

    # Full production API flow over https://minidraft.app
    monkeypatch.setattr(api.config, "env", "production")
    monkeypatch.setattr(api.config, "cors_origins", ["https://minidraft.app", "https://www.minidraft.app"])
    monkeypatch.setattr(api.config, "stripe_secret_key", "rk_live_fixture")
    monkeypatch.setattr(api.config, "stripe_webhook_secret", WEBHOOK_SECRET)
    monkeypatch.setattr(api.config, "stripe_live_enabled", True)
    monkeypatch.setattr(api.config.paths, "app_db_path", tmp_path / "live_billing.db")
    monkeypatch.setattr(api, "_billing_rate_limiter", RateLimiter(max_attempts=12))
    monkeypatch.setattr(api, "_team_rate_limiter", RateLimiter(max_attempts=40, window_seconds=60))

    class LiveFakeCheckout(FakeCheckout):
        def create(self, params, options):
            self.last_params = params
            key = options["idempotency_key"]
            assert key.startswith("minidraft-live-")
            if key not in self.by_key:
                session_id = f"cs_live_example{len(self.by_key)}"
                data = make_session(
                    params["client_reference_id"],
                    session_id,
                    params["line_items"][0]["price_data"]["unit_amount"],
                    livemode=True,
                )
                self.by_key[key] = session_id
                self.by_id[session_id] = data
            return self.retrieve(self.by_key[key])

    fake = LiveFakeCheckout()
    monkeypatch.setattr(
        api,
        "make_stripe_client",
        lambda _key: SimpleNamespace(v1=SimpleNamespace(checkout=SimpleNamespace(sessions=fake))),
    )
    db = api.get_user_db()
    user = db.register_user(USERNAME, "test-password", display_name="Live Tester")
    prod_origin = {"Origin": "https://minidraft.app"}

    with TestClient(api.app, base_url="https://minidraft.app") as client:
        client.cookies.set(SESSION_COOKIE_NAME, db.create_session(user.id))
        me = client.get("/auth/me").json()
        assert me["stripe_sandbox_enabled"] is True
        assert me["stripe_livemode"] is True
        assert me["user"]["stripe_livemode"] is True

        # Loopback origin must be rejected in production
        bad_origin = client.post(
            "/billing/checkout",
            headers=ORIGIN,
            json={"tier": "pro", "days": 30, "expected_username": USERNAME},
        )
        assert bad_origin.status_code == 403

        ok = client.post(
            "/billing/checkout",
            headers=prod_origin,
            json={"tier": "pro", "days": 30, "expected_username": USERNAME},
        )
        assert ok.status_code == 200
        assert ok.json()["url"] == "https://checkout.stripe.com/c/pay/example"

        live_session = fake.by_id["cs_live_example0"]
        # Test session / non-live event must be rejected in live mode
        test_event = {
            **live_session,
            "id": "cs_test_spoofed",
            "livemode": False,
            "status": "complete",
            "payment_status": "paid",
            "payment_intent": "pi_spoof",
        }
        assert event(client, test_event).status_code == 400
        with pytest.raises(ValueError, match="checkout_unavailable"):
            hosted_checkout_url(stripe.checkout.Session.construct_from(test_event, None), expected_livemode=True)
        with pytest.raises(ValueError, match="checkout_session_mismatch"):
            apply_checkout_result(
                db,
                stripe.checkout.Session.construct_from(test_event, None),
                "checkout.session.completed",
                expected_livemode=True,
            )

        complete = {
            **live_session,
            "status": "complete",
            "payment_status": "paid",
            "payment_intent": "pi_live_0",
        }
        assert event(client, complete).status_code == 204
        assert client.get("/billing").json()["active_pass"]["tier"] == "pro"


def test_cancel_uncreated_order_and_normalized_cors_origin(tmp_path, monkeypatch):
    monkeypatch.setattr(api.config, "env", "production")
    monkeypatch.setattr(api.config, "cors_origins", ["https://MINIDRAFT.APP/"])
    monkeypatch.setattr(api.config, "stripe_secret_key", "rk_live_fixture")
    monkeypatch.setattr(api.config, "stripe_webhook_secret", WEBHOOK_SECRET)
    monkeypatch.setattr(api.config, "stripe_live_enabled", True)
    monkeypatch.setattr(api.config.paths, "app_db_path", tmp_path / "cancel_uncreated.db")
    monkeypatch.setattr(api, "_billing_rate_limiter", RateLimiter(max_attempts=12))

    class FailingCheckout(FakeCheckout):
        def create(self, params, options):
            raise stripe.APIConnectionError("network down")

    fake = FailingCheckout()
    monkeypatch.setattr(
        api,
        "make_stripe_client",
        lambda _key: SimpleNamespace(v1=SimpleNamespace(checkout=SimpleNamespace(sessions=fake))),
    )
    db = api.get_user_db()
    user = db.register_user(USERNAME, "test-password", display_name="Cancel Tester")

    with TestClient(api.app, base_url="https://minidraft.app") as client:
        client.cookies.set(SESSION_COOKIE_NAME, db.create_session(user.id))
        # Trailing-slash / case-insensitive CORS origin must be accepted
        headers = {"Origin": "https://minidraft.app"}
        err = client.post(
            "/billing/checkout",
            headers=headers,
            json={"tier": "pro", "days": 30, "expected_username": USERNAME},
        )
        assert err.status_code == 502

        summary = client.get("/billing").json()
        assert len(summary["orders"]) == 1
        pending = summary["orders"][0]
        assert pending["status"] == "pending"

        # Cancelling an uncreated order (stripe_session_id is None) must succeed cleanly via DB without calling Stripe
        cancel_res = client.post(
            f"/billing/orders/{pending['id']}/cancel",
            headers=headers,
            json={"expected_username": USERNAME},
        )
        assert cancel_res.status_code == 204
        after = client.get("/billing").json()
        assert after["orders"][0]["status"] == "closed"


def test_free_pro_promo_claim_and_expiry(py_sandbox, monkeypatch):
    client, _, db, user = py_sandbox
    future_ts = int(time.time()) + 5 * 86400
    monkeypatch.setattr(api.config, "free_promo_until", str(future_ts))

    me = client.get("/auth/me").json()
    assert me["free_promo_until"] == future_ts
    assert me["user"]["is_paid"] is False
    assert me["user"]["draft_history_limit"] == 7

    summary = client.get("/billing").json()
    assert summary["promo_claimable"] is True
    assert summary["promo_expires_at"] == future_ts

    claimed = client.post("/billing/promo/claim", headers=ORIGIN, json={"expected_username": USERNAME})
    assert claimed.status_code == 200
    assert claimed.json()["tier"] == "pro"
    assert claimed.json()["expires_at"] == future_ts

    after_me_status = client.get("/auth/me").json()
    assert after_me_status["free_promo_until"] is None
    after_me = after_me_status["user"]
    assert after_me["is_paid"] is True
    assert after_me["draft_history_limit"] == 500
    assert client.get("/billing").json()["promo_claimable"] is False

    # Cannot claim twice
    dup = client.post("/billing/promo/claim", headers=ORIGIN, json={"expected_username": USERNAME})
    assert dup.status_code == 409 and dup.json()["detail"] == "promo_already_claimed"

    # Paid user cannot claim over existing active pass
    paid_user = db.register_user("already_paid", "test-password", display_name="Paid")
    order = db.reserve_billing_order(paid_user.id, "pro", 30, 5900, ORIGIN["Origin"])
    db.settle_billing_order(order["id"], "cs_test_paid_promo", 5900, "pi_paid_promo")
    client.cookies.set(SESSION_COOKIE_NAME, db.create_session(paid_user.id))
    assert client.get("/billing").json()["promo_claimable"] is False
    over = client.post("/billing/promo/claim", headers=ORIGIN, json={"expected_username": "already_paid"})
    assert over.status_code == 409 and over.json()["detail"] == "pass_active"

    # Save above both Free limits on the promo account, then expire promo and verify the data stays intact.
    client.cookies.set(SESSION_COOKIE_NAME, db.create_session(user.id))
    games = [draft_game(f"promo-g-{i}") for i in range(16)]
    assert client.put("/draft/session", json={"seriesGames": games, "updatedAt": 1}).status_code == 200
    for idx in range(3):
        db.upsert_hero_pool(user.id, "personal", f"Team-{idx}", {"DS_Lane": ["Florentino"]})

    monkeypatch.setattr(api.config, "free_promo_until", str(int(time.time()) - 10))
    with db._connect() as conn:
        conn.execute("UPDATE billing_passes SET expires_at = ? WHERE user_id = ?", (int(time.time()) - 10, user.id))

    expired_me = client.get("/auth/me").json()
    assert expired_me["free_promo_until"] is None
    assert expired_me["user"]["is_paid"] is False
    assert expired_me["user"]["draft_history_limit"] == 7
    assert len(client.get("/draft/session").json()["seriesGames"]) == 16
    assert len(db.list_hero_pools(user.id)["personal"]) == 3

    ended = client.post("/billing/promo/claim", headers=ORIGIN, json={"expected_username": USERNAME})
    assert ended.status_code == 410 and ended.json()["detail"] == "promo_ended"


def test_admin_stats_and_users_include_paid_and_promo_passes(py_sandbox, monkeypatch):
    client, _, db, promo_user = py_sandbox
    future_ts = int(time.time()) + 10 * 86400
    monkeypatch.setattr(api.config, "free_promo_until", str(future_ts))
    monkeypatch.setattr(api.config, "admin_usernames", frozenset({USERNAME}))

    # Paid Duo owner + Business owner + Business team member + Free Pro promo user
    paid_user = db.register_user("paid_duo_buyer", "test-password", display_name="Paid Buyer")
    order = db.reserve_billing_order(paid_user.id, "duo", 30, 10900, ORIGIN["Origin"])
    db.settle_billing_order(order["id"], "cs_test_admin_duo", 10900, "pi_admin_duo")

    biz_owner = db.register_user("biz_owner_admin", "test-password", display_name="Biz Owner")
    biz_member = db.register_user("biz_member_admin", "test-password", display_name="Biz Member")
    biz_order = db.reserve_billing_order(biz_owner.id, "team_pro", 30, 23900, ORIGIN["Origin"])
    db.settle_billing_order(biz_order["id"], "cs_test_admin_biz", 23900, "pi_admin_biz")
    db.invite_team_member(biz_owner.id, biz_member.username)
    db.respond_to_team_invite(biz_member.id, biz_owner.id, True)

    promo_holder = db.register_user("promo_claim_user", "test-password", display_name="Promo Holder")
    client.cookies.set(SESSION_COOKIE_NAME, db.create_session(promo_holder.id))
    claim_res = client.post("/billing/promo/claim", headers=ORIGIN, json={"expected_username": "promo_claim_user"})
    assert claim_res.status_code == 200
    client.cookies.set(SESSION_COOKIE_NAME, db.create_session(promo_user.id))

    stats_res = client.get("/admin/stats")
    assert stats_res.status_code == 200
    billing = stats_res.json()["billing"]
    assert billing["active_total"] == 4
    assert billing["active_paid_users"] == 2
    assert billing["active_team_members"] == 1
    assert billing["active_promo_users"] == 1
    assert billing["active_paid_by_tier"]["duo"] == 1
    assert billing["active_paid_by_tier"]["team_pro"] == 1
    assert billing["active_by_tier"]["team_pro"] == 2
    assert billing["total_promo_claims"] == 1
    assert billing["total_paid_orders"] == 2
    assert billing["total_revenue_thb"] == 348.0

    by_name = {item["username"]: item for item in billing["active_passes"]}
    assert by_name["paid_duo_buyer"]["tier"] == "duo"
    assert by_name["paid_duo_buyer"]["source"] == "paid"
    assert by_name["paid_duo_buyer"]["paid_amount_thb"] == 109.0
    assert by_name["paid_duo_buyer"]["days_left"] >= 29
    assert by_name["paid_duo_buyer"]["acquired_at_th"]
    assert by_name["biz_member_admin"]["tier"] == "team_pro"
    assert by_name["biz_member_admin"]["source"] == "team_member"
    assert by_name["biz_member_admin"]["team_owner_username"] == "biz_owner_admin"
    assert by_name["biz_member_admin"]["paid_amount_thb"] == 0.0
    assert by_name["biz_member_admin"]["acquired_at_th"] is None
    assert by_name["promo_claim_user"]["tier"] == "pro"
    assert by_name["promo_claim_user"]["source"] == "promo_free"
    assert by_name["promo_claim_user"]["days_left"] >= 9
    assert by_name["promo_claim_user"]["acquired_at_th"]

    users_res = client.get("/admin/users")
    assert users_res.status_code == 200
    users_by_name = {u["username"]: u for u in users_res.json()["users"]}
    assert users_by_name["paid_duo_buyer"]["pass_tier"] == "duo"
    assert users_by_name["paid_duo_buyer"]["pass_source"] == "paid"
    assert users_by_name["paid_duo_buyer"]["pass_expires_at_th"]
    assert users_by_name["biz_member_admin"]["pass_tier"] == "team_pro"
    assert users_by_name["biz_member_admin"]["pass_source"] == "team_member"
    assert users_by_name["biz_member_admin"]["pass_team_owner"] == "biz_owner_admin"
    assert users_by_name["promo_claim_user"]["pass_tier"] == "pro"
    assert users_by_name["promo_claim_user"]["pass_source"] == "promo_free"
    assert users_by_name["promo_claim_user"]["pass_expires_at_th"]


def test_admin_stats_separates_admin_test_orders_and_promo_status(py_sandbox, monkeypatch):
    client, _, db, promo_user = py_sandbox
    future_ts = int(time.time()) + 2 * 86400
    monkeypatch.setattr(api.config, "free_promo_until", str(future_ts))
    monkeypatch.setattr(api.config, "admin_usernames", frozenset({USERNAME}))

    # Admin owner account purchases Pro (test order) while real customer buys Business
    admin_order = db.reserve_billing_order(promo_user.id, "pro", 30, 5900, ORIGIN["Origin"])
    db.settle_billing_order(admin_order["id"], "cs_test_admin_self", 5900, "pi_admin_self")

    customer = db.register_user("real_biz_cust", "test-password", display_name="Real Biz")
    cust_order = db.reserve_billing_order(customer.id, "team_pro", 90, 56900, ORIGIN["Origin"])
    db.settle_billing_order(cust_order["id"], "cs_test_real_biz", 56900, "pi_real_biz")

    promo_tester = db.register_user("promo_expiring_u", "test-password", display_name="Promo Expiring")
    client.cookies.set(SESSION_COOKIE_NAME, db.create_session(promo_tester.id))
    assert (
        client.post("/billing/promo/claim", headers=ORIGIN, json={"expected_username": "promo_expiring_u"}).status_code
        == 200
    )
    me_promo = client.get("/auth/me").json()
    assert me_promo["user"]["pass_source"] == "promo_free"
    assert me_promo["user"]["pass_tier"] == "pro"
    assert me_promo["user"]["pass_expires_at"] == future_ts

    billing_promo = client.get("/billing").json()
    assert billing_promo["active_pass"]["source"] == "promo_free"
    assert billing_promo["is_owner_account"] is False

    client.cookies.set(SESSION_COOKIE_NAME, db.create_session(promo_user.id))
    me_admin = client.get("/auth/me").json()
    assert me_admin["is_admin"] is True
    assert me_admin["user"]["pass_source"] == "paid"
    assert client.get("/billing").json()["is_owner_account"] is True

    stats_res = client.get("/admin/stats")
    assert stats_res.status_code == 200
    billing = stats_res.json()["billing"]
    assert billing["active_paid_users"] == 1
    assert billing["total_paid_orders"] == 1
    assert billing["total_revenue_thb"] == 569.0
    assert billing["active_promo_users"] == 1
    assert billing["active_total"] == 2
    assert billing["active_admin_passes"] == 1
    assert billing["admin_test_orders"] == 1
    assert billing["admin_test_revenue_thb"] == 59.0
    by_name = {item["username"]: item for item in billing["active_passes"]}
    assert by_name[USERNAME]["is_admin"] is True
    assert by_name["real_biz_cust"]["is_admin"] is False
    assert len(billing["recent_orders"]) == 2
    orders_by_user = {o["username"]: o for o in billing["recent_orders"]}
    assert orders_by_user[USERNAME]["is_admin"] is True and orders_by_user[USERNAME]["amount_thb"] == 59.0
    assert (
        orders_by_user["real_biz_cust"]["is_admin"] is False and orders_by_user["real_biz_cust"]["amount_thb"] == 569.0
    )


def test_admin_growth_report_funnel_promo_winback_and_ranked(py_sandbox, monkeypatch):
    client, _, db, admin_user = py_sandbox
    monkeypatch.setattr(api.config, "admin_usernames", frozenset({USERNAME}))
    now = int(time.time())
    expired_key = f"free_pro_{now - 2 * 86400}"

    returner = db.register_user("promo_returner", "test-password", display_name="Returner")
    gone = db.register_user("promo_gone", "test-password", display_name="Gone")
    buyer = db.register_user("promo_buyer", "test-password", display_name="Buyer")
    with db._connect() as conn:
        for uid in (returner.id, gone.id, buyer.id, admin_user.id):
            conn.execute(
                "INSERT INTO promo_claims(user_id, promo_key, claimed_at) VALUES (?, ?, ?)",
                (uid, expired_key, now - 9 * 86400),
            )
        conn.execute(
            "INSERT INTO promo_claims(user_id, promo_key, claimed_at) VALUES (?, ?, ?)",
            (gone.id, f"free_pro_{now + 86400}", now),
        )
    db.record_daily_visit(client_id="client-returner", user_id=returner.id)
    db.record_daily_visit(client_id="client-guest-01", user_id=None)
    db.record_daily_visit(client_id="client-owner-01", user_id=admin_user.id)
    db.record_site_events({"tab_plans": 3, "tab_rank": 2, "draft_completed_18": 4, "practice_started": 1})

    paid = db.reserve_billing_order(buyer.id, "pro", 30, 5900, ORIGIN["Origin"])
    db.settle_billing_order(paid["id"], "cs_growth_paid", 5900, "pi_growth_paid")
    db.reserve_billing_order(returner.id, "pro", 7, 1900, ORIGIN["Origin"])
    owner_order = db.reserve_billing_order(admin_user.id, "pro", 30, 5900, ORIGIN["Origin"])
    db.settle_billing_order(owner_order["id"], "cs_growth_owner", 5900, "pi_growth_owner")
    db.save_user_ranked_pool(returner.id, "Mid", "boost", {"Mid": ["Tulen"]})
    db.save_user_ranked_pool(gone.id, "Mid", "boost", {})

    guest = TestClient(api.app, base_url="http://localhost:8000")
    assert guest.get("/admin/growth").status_code == 404

    res = client.get("/admin/growth")
    assert res.status_code == 200
    body = res.json()

    assert len(body["trend"]) == 30
    today = body["trend"][-1]
    # The owner's browser is left out of visit counts, so only the returner and the guest remain.
    assert today["dau"] == 2 and today["new_clients"] == 2
    assert today["plans_views"] == 3 and today["rank_opens"] == 2
    assert today["games_completed"] == 4 and today["sessions_started"] == 1
    assert today["orders_created"] == 2 and today["orders_paid"] == 1 and today["revenue_thb"] == 59.0

    funnel = body["funnel"]
    assert funnel["visitor_clients"] == 2
    assert funnel["active_members"] == 1  # owner visit excluded
    assert funnel["checkout_users"] == 2 and funnel["paid_users"] == 1 and funnel["revenue_thb"] == 59.0

    promo = body["promo_expired"]
    by_name = {u["username"]: u for u in promo["users"]}
    assert set(by_name) == {"promo_returner", "promo_gone", "promo_buyer"}  # owner and unexpired claim excluded
    assert by_name["promo_returner"]["returned_after_expiry"] is True
    assert by_name["promo_returner"]["days_since_active"] == 0
    assert by_name["promo_gone"]["last_active_date"] is None
    assert by_name["promo_buyer"]["paid"] is True and by_name["promo_buyer"]["has_active_pass"] is True
    assert promo["total"] == 3 and promo["converted_paid"] == 1
    assert promo["win_back_targets"] == 1
    assert promo["users"][0]["username"] == "promo_returner"

    ranked = body["ranked"]
    assert ranked["pool_users"] == 1 and ranked["pool_users_updated_7d"] == 1
    assert ranked["opens_7d"] == 2


def test_member_practice_counter_and_unique_page_usage(py_sandbox, monkeypatch):
    client, _, db, admin_user = py_sandbox
    monkeypatch.setattr(api.config, "admin_usernames", frozenset({USERNAME}))
    member = db.register_user("practice_member", "test-password", display_name="Practice Member")
    member_session = db.create_session(member.id)
    admin_session = client.cookies.get(SESSION_COOKIE_NAME)

    # Signed-in member: Draft vs AI completions feed the per-user counter; page visits dedupe per client/day/page.
    client.cookies.set(SESSION_COOKIE_NAME, member_session)
    assert client.post("/telemetry/event", json={"events": {"practice_completed_18": 2}}).status_code == 200
    assert (
        client.post("/telemetry/event", json={"events": {"practice_completed_18": 1, "tab_practice": 1}}).status_code
        == 200
    )
    assert client.post("/telemetry/event", json={"events": {"rank_game_started": 2}}).status_code == 200
    for page in ("practice", "practice", "rank"):
        assert client.post("/telemetry/page", json={"client_id": "member-client-1", "page": page}).status_code == 200
    assert client.post("/telemetry/page", json={"client_id": "member-client-1", "page": "admin"}).status_code == 422

    # Guest completions only reach aggregate counters; guest page visits count as clients, not members.
    client.cookies.clear()
    assert client.post("/telemetry/event", json={"events": {"practice_completed_18": 5}}).status_code == 200
    assert client.post("/telemetry/page", json={"client_id": "guest-client-01", "page": "practice"}).status_code == 200

    # Owner traffic is excluded from page usage.
    client.cookies.set(SESSION_COOKIE_NAME, admin_session)
    assert client.post("/telemetry/page", json={"client_id": "owner-client-1", "page": "rank"}).status_code == 200

    users = {u["username"]: u for u in client.get("/admin/users").json()["users"]}
    assert users["practice_member"]["practice_games"] == 3
    assert users["practice_member"]["rank_games"] == 2
    assert users[USERNAME]["rank_games"] == 0

    pages = {p["page"]: p for p in client.get("/admin/growth").json()["pages_7d"]["pages"]}
    assert pages["practice"] == {"page": "practice", "clients": 2, "members": 1}
    assert pages["rank"] == {"page": "rank", "clients": 1, "members": 1}
    growth = client.get("/admin/growth").json()
    assert growth["ranked"]["games_7d"] == 2 and growth["trend"][-1]["rank_games"] == 2


def test_practice_history_limit_free_100_and_paid_1000(py_sandbox):
    client, _, db, free_user = py_sandbox

    def make_practice_entry(idx: int) -> dict:
        return {
            "id": f"p-{idx:04d}",
            "signature": f"sig-{idx:04d}",
            "recordedAt": f"2026-11-26T{idx // 3600:02d}:{(idx // 60) % 60:02d}:{idx % 60:02d}Z",
            "gameNumber": 1,
            "gameCount": 1,
            "startingSide": "blue",
            "playerSide": "blue",
            "bluePicks": ["Florentino", "Nakroth", "Tulen", "Violet", "Zip"],
            "redPicks": ["Riktor", "Keera", "Liliana", "Hayate", "Thane"],
            "blueBans": ["Aoi"],
            "redBans": ["Dolia"],
            "playerEstimate": 52.5,
        }

    me_free = client.get("/auth/me").json()
    assert me_free["user"]["is_paid"] is False
    assert me_free["user"]["practice_history_limit"] == 100

    res_free = client.put(
        "/draft/practice-history",
        json={"entries": [make_practice_entry(i) for i in range(105)], "updatedAt": 1000},
    )
    assert res_free.status_code == 200
    assert len(res_free.json()["entries"]) == 100
    assert res_free.json()["entries"][0]["id"] == "p-0104"

    order = db.reserve_billing_order(free_user.id, "pro", 30, 5900, ORIGIN["Origin"])
    db.settle_billing_order(order["id"], "cs_test_practice_1000", 5900, "pi_practice_1000")

    me_paid = client.get("/auth/me").json()
    assert me_paid["user"]["is_paid"] is True
    assert me_paid["user"]["pass_source"] == "paid"
    assert me_paid["user"]["pass_tier"] == "pro"
    assert me_paid["user"]["practice_history_limit"] == 1000

    res_paid = client.put(
        "/draft/practice-history",
        json={"entries": [make_practice_entry(i) for i in range(120)], "updatedAt": 2000},
    )
    assert res_paid.status_code == 200
    assert len(res_paid.json()["entries"]) == 120
    assert res_paid.json()["entries"][0]["id"] == "p-0119"

    db_capped = db.save_user_practice_history(
        free_user.id,
        {"entries": [make_practice_entry(i) for i in range(1010)], "updatedAt": 3000},
        3000,
    )
    assert len(db_capped["entries"]) == 1000
    assert db_capped["entries"][0]["id"] == "p-1009"
    assert db_capped["entries"][-1]["id"] == "p-0010"


def test_checkout_prefills_verified_email_and_omits_blank_or_invalid_email(py_sandbox):
    client, fake, db, user = py_sandbox
    with db._connect() as conn:
        conn.execute("UPDATE users SET email = ? WHERE id = ?", ("  player@example.com  ", user.id))
    assert create_checkout(client).status_code == 200
    assert fake.last_params["locale"] == "th"
    assert fake.last_params["customer_email"] == "player@example.com"

    order = client.get("/billing").json()["orders"][0]
    assert (
        client.post(
            f"/billing/orders/{order['id']}/cancel", headers=ORIGIN, json={"expected_username": USERNAME}
        ).status_code
        == 204
    )

    with db._connect() as conn:
        conn.execute("UPDATE users SET email = ? WHERE id = ?", ("not-an-email", user.id))
    assert create_checkout(client, days=90).status_code == 200
    assert fake.last_params["locale"] == "th"
    assert "customer_email" not in fake.last_params


def test_pro_7_day_pass_checkout_settlement_and_validation(py_sandbox):
    client, fake, _, _ = py_sandbox
    summary = client.get("/billing").json()
    packages = {(pkg["tier"], pkg["days"]): pkg["amount"] for pkg in summary["packages"]}
    assert packages[("pro", 7)] == 1900
    assert ("duo", 7) not in packages
    assert ("team_pro", 7) not in packages

    assert create_checkout(client, tier="duo", days=7).status_code == 422
    assert create_checkout(client, tier="team_pro", days=7).status_code == 422

    res = create_checkout(client, tier="pro", days=7)
    assert res.status_code == 200
    assert fake.last_params["line_items"][0]["price_data"]["unit_amount"] == 1900
    assert fake.last_params["line_items"][0]["price_data"]["product_data"]["name"] == "MiniDraft Pro · 7 days"

    order_id = fake.last_params["client_reference_id"]
    session = dict(fake.by_id["cs_test_example0"], payment_status="paid", status="complete", payment_intent="pi_pro_7")
    assert event(client, session).status_code == 204
    after = client.get("/billing").json()
    assert after["active_pass"]["tier"] == "pro"
    assert after["active_pass"]["source"] == "paid"
    assert after["orders"][0]["id"] == order_id
    assert after["orders"][0]["days"] == 7
    assert after["orders"][0]["status"] == "paid"


def test_billing_orders_schema_migrates_to_allow_7_day_orders(tmp_path, monkeypatch):
    path = tmp_path / "legacy-30-90-billing.db"
    with monkeypatch.context() as context:
        context.setattr(
            database_module,
            "BILLING_TABLES",
            {
                table: definition.replace("CHECK(days IN (7, 30, 90))", "CHECK(days IN (30, 90))")
                for table, definition in database_module.BILLING_TABLES.items()
            },
        )
        legacy = UserDatabase(path)
        user = legacy.register_user("pro_player", "test-password", display_name="Player")
        old_order = legacy.reserve_billing_order(user.id, "pro", 30, 5900, ORIGIN["Origin"])
        legacy.settle_billing_order(old_order["id"], "cs_test_old30", 5900, "pi_old30")
    db = UserDatabase(path)
    assert db.get_billing_order(user.id, old_order["id"])["stripe_payment_id"] == "pi_old30"
    another = db.register_user("trial_player", "test-password", display_name="Trial")
    new_order = db.reserve_billing_order(another.id, "pro", 7, 1900, ORIGIN["Origin"])
    assert (new_order["tier"], new_order["days"], new_order["amount"]) == ("pro", 7, 1900)


def test_ranked_predict_gates_pro_matchup_tips_for_free_vs_paid(py_sandbox):
    client, fake, _, _ = py_sandbox
    payload = {
        "position": "Mid",
        "enemy_picks": ["Bonnie"],
        "enemy_pick_lanes": {"Bonnie": "Mid"},
        "ally_picks": [],
        "excluded_heroes": [],
        "pool_heroes": [],
        "pool_mode": "boost",
        "top_k": 5,
    }
    free_res = client.post("/predict/ranked", json=payload)
    assert free_res.status_code == 200
    free_recs = free_res.json()["recommendations"]
    assert len(free_recs) == 5
    assert not free_recs[0]["hero_name"].startswith("__PRO_LOCKED_")
    assert free_recs[3]["hero_name"] == "__PRO_LOCKED_4__"
    assert free_recs[4]["hero_name"] == "__PRO_LOCKED_5__"
    assert free_recs[3]["strong_against"] == []
    assert free_recs[3]["synergizes_with"] == []
    assert any(rec["has_pro_matchup_tips"] for rec in free_recs)
    assert all(rec["power_curve"] is None and rec["counter_items"] == [] for rec in free_recs)
    assert all(rec["enemy_matchups"] == [] and rec["team_power_curve"] is None for rec in free_recs)

    assert create_checkout(client, tier="pro", days=7).status_code == 200
    session = dict(
        fake.by_id["cs_test_example0"], payment_status="paid", status="complete", payment_intent="pi_ranked_pro7"
    )
    assert event(client, session).status_code == 204

    paid_res = client.post("/predict/ranked", json=payload)
    assert paid_res.status_code == 200
    paid_recs = paid_res.json()["recommendations"]
    assert all(not rec["hero_name"].startswith("__PRO_LOCKED_") for rec in paid_recs)
    with_curve = [rec for rec in paid_recs if rec["power_curve"] is not None]
    assert len(with_curve) >= 1
    assert with_curve[0]["power_curve"]["lv4"] in {"advantage", "even", "disadvantage"}
    assert with_curve[0]["power_curve"]["lv10"] in {"advantage", "even", "disadvantage"}
    assert with_curve[0]["power_curve"]["lv15"] in {"advantage", "even", "disadvantage"}
    assert any(rec["enemy_matchups"] for rec in paid_recs)


def test_practice_weekly_window_starts_2026_12_15_and_resets_mondays():
    from datetime import datetime

    from src.backend.db import THAILAND_TZ
    from src.backend.userdb.billing import _practice_weekly_window

    tue_launch = int(datetime(2026, 12, 15, 10, 0, tzinfo=THAILAND_TZ).timestamp())
    start_date, next_mon = _practice_weekly_window(tue_launch)
    assert start_date == "2026-12-15"
    assert next_mon == int(datetime(2026, 12, 21, 0, 0, tzinfo=THAILAND_TZ).timestamp())

    next_week_tue = int(datetime(2026, 12, 22, 12, 0, tzinfo=THAILAND_TZ).timestamp())
    start_date_2, next_mon_2 = _practice_weekly_window(next_week_tue)
    assert start_date_2 == "2026-12-21"
    assert next_mon_2 == int(datetime(2026, 12, 28, 0, 0, tzinfo=THAILAND_TZ).timestamp())


def test_practice_weekly_quota_counts_from_start_date_and_unlocks_on_paid(py_sandbox, monkeypatch):
    from datetime import datetime

    from src.backend import api as api_module
    from src.backend.db import FREE_WEEKLY_PRACTICE_LIMIT, THAILAND_TZ

    client, fake, _, user = py_sandbox
    db = api_module.get_user_db()
    mon_ts = int(datetime(2026, 12, 14, 12, 0, tzinfo=THAILAND_TZ).timestamp())
    tue_ts = int(datetime(2026, 12, 15, 12, 0, tzinfo=THAILAND_TZ).timestamp())

    # Pre-launch Monday games (whether telemetry or quota) must not count against the first week's quota.
    monkeypatch.setattr("src.backend.db.time.time", lambda: mon_ts)
    assert client.post("/practice/start").status_code == 200
    with db._connect() as conn:
        conn.execute(
            "UPDATE user_usage_daily SET practice_quota_count = 25 WHERE user_id = ? AND usage_date = '2026-12-14'",
            (user.id,),
        )

    monkeypatch.setattr("src.backend.db.time.time", lambda: tue_ts)
    for expected_used in range(1, FREE_WEEKLY_PRACTICE_LIMIT + 1):
        res = client.post("/practice/start")
        assert res.status_code == 200
        assert res.json()["used"] == expected_used
        assert res.json()["limit"] == FREE_WEEKLY_PRACTICE_LIMIT

    # Game 36 in the same week must be blocked with 403 for Free users.
    blocked = client.post("/practice/start")
    assert blocked.status_code == 403
    assert blocked.json()["detail"] == "practice_quota_exhausted"

    me_free = client.get("/auth/me")
    assert me_free.status_code == 200
    free_user = me_free.json()["user"]
    assert free_user["is_paid"] is False
    assert free_user["practice_weekly_limit"] == FREE_WEEKLY_PRACTICE_LIMIT == 35
    assert free_user["practice_weekly_used"] == FREE_WEEKLY_PRACTICE_LIMIT
    assert free_user["practice_weekly_reset_at"] == int(datetime(2026, 12, 21, 0, 0, tzinfo=THAILAND_TZ).timestamp())

    assert create_checkout(client, tier="pro", days=7).status_code == 200
    session = dict(
        fake.by_id["cs_test_example0"], payment_status="paid", status="complete", payment_intent="pi_quota_pro7"
    )
    assert event(client, session).status_code == 204

    me_paid = client.get("/auth/me")
    assert me_paid.status_code == 200
    paid_user = me_paid.json()["user"]
    assert paid_user["is_paid"] is True
    assert paid_user["practice_weekly_limit"] is None
    paid_start = client.post("/practice/start")
    assert paid_start.status_code == 200
    assert paid_start.json()["limit"] is None
    assert api_module.config.billing_enabled is True


def test_plans_page_prices_match_backend_catalog():
    """The static prices shown on /plans (guests, owner) must equal what checkout charges."""
    import re
    from pathlib import Path

    from src.backend.billing import PRICE_SATANG

    source = (Path(__file__).resolve().parents[1] / "src/frontend/src/components/BillingSandbox.tsx").read_text(
        encoding="utf-8"
    )
    shown = {
        (tier, int(days)): int(amount)
        for tier, days, amount in re.findall(r'\{ tier: "(\w+)", days: (\d+), amount: (\d+) \}', source)
    }
    assert shown == PRICE_SATANG
