"""Regression tests for validation, pass precedence, telemetry, stale writes and gating, on the Rust server.

Rules that need a settable clock or a small user cap live in server/rov-db/tests/billing_rules.rs (paid_until
backfill, win-back list, prune keeps paying accounts); the retention chain is a unit test in
rov-db/src/analytics_stats.rs; duel stasis, matchup runes and wall edges are in rov-core/tests/combat_rules.rs; the
matchup CSV reader is in rov-core/tests/ranked_rules.rs; a dropped coach request releasing its cache lease is in
rov-server/tests/coach.rs.
"""

from __future__ import annotations

import json
import sqlite3
import time
from datetime import datetime, timedelta, timezone

import pytest

from tests.golden_scenarios import golden_payloads
from tests.rust_backend import DbError, RustDb, RustServer, fresh_ip

MAX_EPOCH_MS = 32_503_680_000_000
FREE_RANK_HIDE_ALLOWANCE = 2
FREE_RANKED_POOL_LANE_LIMIT = 5
RANKED_POOL_LANE_LIMIT = 10
USER_DAILY_CAP = 100
ORIGIN = {"Origin": "http://localhost:8000"}
ADMINS = ("ranked_admin", "owner_admin")


@pytest.fixture
def db(tmp_path):
    database = RustDb(tmp_path / "app.db")
    yield database
    database.close()


@pytest.fixture(scope="module")
def backend(tmp_path_factory):
    """One server with billing on and two admin accounts: `server, db = backend`."""
    path = tmp_path_factory.mktemp("bugfix") / "app.db"
    server = RustServer(
        path, admin_usernames=ADMINS, stripe_secret_key="sk_test_fixture", stripe_webhook_secret="whsec_fixture"
    )
    database = RustDb(path)
    yield server, database
    database.close()
    server.close()


def _create_user(db: RustDb, username: str) -> int:
    return db.register_user(username, "secret1234")["id"]


def _pay(db: RustDb, user_id: int, tier: str, days: int = 30) -> None:
    order = db.reserve_billing_order(user_id, tier, days, 5900, "http://localhost:3000")
    db.settle_billing_order(order["id"], f"cs_{order['id']}", 5900, f"pi_{order['id']}")


def _expire_pass(db: RustDb, user_id: int) -> None:
    with db.connect() as conn:
        conn.execute(
            "UPDATE billing_passes SET expires_at = ?, paid_until = ? WHERE user_id = ?",
            (int(time.time()) - 10, int(time.time()) - 10, user_id),
        )


def _signed_in(server: RustServer, db: RustDb, name: str, tier: str | None = None):
    """A client signed in as a new account (with a paid pass of `tier`), from its own address."""
    user_id = _create_user(db, name)
    if tier:
        _pay(db, user_id, tier)
    client = server.client(headers=fresh_ip(), cookies={"rov_session": db.create_session(user_id)})
    return client, user_id


def _raw(client, method: str, path: str, body, **headers):
    """Send `body` as JSON text, NaN and Infinity included (httpx refuses to encode them)."""
    content = json.dumps(body).encode()
    return client.request(method, path, content=content, headers={"Content-Type": "application/json", **headers})


# --- Request validation ---


def test_sync_schemas_reject_updated_at_above_max_epoch_ms(backend) -> None:
    server, db = backend
    client, _ = _signed_in(server, db, "epoch_bounds", "pro")
    huge = 9223372036854775807
    for method, path, body in (
        ("PUT", "/draft/session", {"updatedAt": huge}),
        ("PUT", "/combat/builds", {"updatedAt": huge}),
        ("PUT", "/draft/practice-history", {"updatedAt": huge}),
        ("PUT", "/draft/practice-history", {"clearedAt": huge}),
        ("PUT", "/draft/ranked-pool", {"updated_at": huge}),
    ):
        assert client.request(method, path, json=body, headers=ORIGIN).status_code == 422, (path, body)
    assert client.put("/draft/session", json={"updatedAt": MAX_EPOCH_MS}, headers=ORIGIN).status_code == 200


def test_combat_and_billing_input_bounds_reject_nan_and_oversized(backend) -> None:
    server, db = backend
    client, _ = _signed_in(server, db, "input_bounds", "pro")
    for build in (
        {"hero": "Yena", "skill_charges": {"Skill 3": float("nan")}},
        {"hero": "Yena", "arcana": {"Onslaught": -1}},
        {"hero": "Yena", "skill_levels": {"Skill 1": 11}},
        {"hero": "Yena", "skill_hits": {"Skill 1": 0}},
    ):
        assert _raw(client, "POST", "/combat/stats", {"build": build}).status_code == 422, build
    pool = {"scope": "personal", "team_name": "Team", "lanes": {"Mid": ["x" * 65]}}
    assert client.put("/billing/hero-pools", json=pool, headers=ORIGIN).status_code == 422
    assert client.post("/billing/promo/claim", json={"expected_username": "a"}, headers=ORIGIN).status_code == 422
    assert _raw(client, "POST", "/combat/stats", {"build": {"hero": "Yena"}}).status_code == 200


def test_combat_scenario_and_restore_bounds(backend) -> None:
    server, db = backend
    client, _ = _signed_in(server, db, "scenario_bounds", "pro")
    duel = {"a": {"hero": "Yena"}, "b": {"hero": "Toro"}}
    wall = {"x_min": float("nan"), "y_min": 0.0, "x_max": 1.0, "y_max": 1.0}
    for scenario in ({"walls": [wall]}, {"pos_a": [float("inf"), 0.0]}):
        assert _raw(client, "POST", "/combat/duel", {**duel, "scenario": scenario}).status_code == 422
    restore = {"scope": "personal", "ids": [2**63]}
    assert client.put("/draft/session/trash", json=restore, headers=ORIGIN).status_code == 422


def test_draft_session_retains_explicit_undo_lane_overrides(backend) -> None:
    server, db = backend
    client, _ = _signed_in(server, db, "undo_lanes")
    history = [
        {"stepIndex": 5, "bluePicks": ["Violet"]},
        {"stepIndex": 5, "bluePicks": ["Violet"], "pickLanes": {}},
        {"stepIndex": 5, "bluePicks": ["Violet"], "pickLanes": {"Violet": "Mid"}},
    ]
    assert client.put("/draft/session", json={"history": history, "updatedAt": 1}, headers=ORIGIN).status_code == 200
    restored = client.get("/draft/session").json()["history"]
    assert [entry.get("pickLanes") for entry in restored] == [None, {}, {"Violet": "Mid"}]


def test_validation_error_with_a_broken_character_is_a_422(backend) -> None:
    server, _db = backend
    client = server.client(headers=fresh_ip())
    body = b'{"mode": "pick", "side": "\\ud800", "phase": 1}'
    response = client.post("/predict", content=body, headers={"Content-Type": "application/json"})
    # Python failed while printing the lone surrogate back (a 500); here the body is not valid JSON text at all.
    assert response.status_code == 422
    assert isinstance(response.json()["detail"], list)


def test_deeply_nested_body_is_a_400_and_the_server_stays_up(backend) -> None:
    server, _db = backend
    client = server.client(headers=fresh_ip())
    headers = {"Content-Type": "application/json"}
    # Once overflowed the worker's stack and killed the process; FastAPI answered 400 here.
    response = client.post("/predict", content=b"[" * 200_000, headers=headers)
    assert response.status_code == 400
    assert response.json() == {"detail": "There was an error parsing the body"}
    assert client.post("/predict", content=b"[" * 50, headers=headers).status_code == 422
    assert client.get("/health").status_code == 200


def test_over_64bit_ids_return_422_not_500_on_sqlite_endpoints(backend) -> None:
    server, db = backend
    client, _ = _signed_in(server, db, "owner_admin", "duo")  # an admin, so the inbox route is reached
    too_big = 2**63
    assert client.delete(f"/billing/team/history/{too_big}", headers=ORIGIN).status_code == 422
    assert client.post(f"/billing/team/remove/{too_big}", headers=ORIGIN).status_code == 422
    assert client.delete(f"/billing/hero-pools/{too_big}", headers=ORIGIN).status_code == 422
    assert client.delete(f"/admin/inbox/messages/{too_big}", headers=ORIGIN).status_code == 422
    pool = {"scope": "personal", "team_name": "Main", "lanes": {}, "pool_id": too_big}
    assert client.put("/billing/hero-pools", json=pool, headers=ORIGIN).status_code == 422
    game = {"owner_id": too_big, "tier": "duo", "source_id": "g1"}
    assert client.post("/billing/team/history", json=game, headers=ORIGIN).status_code == 422


def test_coach_brief_shares_the_game_plan_rate_limit(backend) -> None:
    """120 requests a minute from one address; the free account's 403s still count."""
    server, db = backend
    client, _ = _signed_in(server, db, "coach_flood")
    payload = {
        "blue_picks": ["Florentino", "Nakroth", "Liliana", "Stuart", "Thane"],
        "red_picks": ["Omen", "Aoi", "Krixi", "Capheny", "Lumburr"],
        "blue_bans": ["Aya", "Zip", "Dolia", "Helen"],
        "red_bans": ["Murad", "Tulen", "Hayate", "Kaine"],
        "perspective": "blue",
        "lang": "th",
    }
    codes = [client.post("/draft/coach-brief", json=payload, headers=ORIGIN).status_code for _ in range(121)]
    assert set(codes[:120]) == {403}
    assert codes[120] == 429


# --- Passes, orders and promos ---


def test_fmt_epoch_handles_extreme_timestamps_in_admin_users_report(db) -> None:
    uid = _create_user(db, "extreme_ts_user")
    db.save_user_draft_state(uid, {"stepIndex": 0}, updated_at=9223372036854775807)
    report = db.get_admin_users_report()
    row = next(item for item in report["users"] if item["username"] == "extreme_ts_user")
    assert row["last_draft_save_th"] is None


def test_claim_promo_source_and_team_pass_precedence(db) -> None:
    now = int(time.time())
    owner_id = _create_user(db, "team_owner")
    member_id = _create_user(db, "pro_member")
    promo_res = db.claim_free_pro_promo(member_id, now + 86400)
    assert (promo_res["tier"], promo_res["source"]) == ("pro", "promo_free")

    with db.connect() as conn:
        conn.execute(
            "INSERT INTO billing_passes(user_id, tier, expires_at) VALUES (?, 'team_pro', ?)",
            (owner_id, now + 86400 * 30),
        )
        conn.execute(
            "INSERT INTO team_memberships(owner_id, user_id, tier) VALUES (?, ?, 'team_pro')", (owner_id, member_id)
        )
    active_pass, _orders, snap_status, _promo = db.get_billing_snapshot(member_id, None)
    assert active_pass["tier"] == "team_pro" and active_pass["is_owner"] == 0
    assert tuple(snap_status[:2]) == ("team_pro", "team_member")
    assert tuple(db.user_pass_status(member_id)[:2]) == ("team_pro", "team_member")
    # The owner keeps the manual source rather than being counted as a team member.
    assert tuple(db.user_pass_status(owner_id)[:2]) == ("team_pro", "manual")


def test_pass_source_uses_current_promo_after_paid_pass_expires(db) -> None:
    uid = _create_user(db, "returning_pro")
    order = db.reserve_billing_order(uid, "pro", 30, 5900, "http://localhost:8000")
    db.settle_billing_order(order["id"], "cs_test_expired_pass", 5900, "pi_test_expired_pass")
    with db.connect() as conn:
        conn.execute("UPDATE billing_passes SET expires_at = ? WHERE user_id = ?", (int(time.time()) - 1, uid))

    expiry = int(time.time()) + 86400
    db.claim_free_pro_promo(uid, expiry)
    expected = ("pro", "promo_free", expiry)
    assert tuple(db.get_auth_user_context(uid, expiry, True)["pass_status"]) == expected
    assert tuple(db.get_billing_snapshot(uid, expiry)[2]) == expected

    # A later purchase must not inherit the earlier promo source.
    with db.connect() as conn:
        conn.execute("UPDATE billing_passes SET expires_at = ? WHERE user_id = ?", (int(time.time()) - 1, uid))
    order = db.reserve_billing_order(uid, "pro", 30, 5900, "http://localhost:8000")
    db.settle_billing_order(order["id"], "cs_test_current_pass", 5900, "pi_test_current_pass")
    renewed = tuple(db.user_pass_status(uid))
    assert renewed[:2] == ("pro", "paid") and renewed[2] > expiry
    assert tuple(db.get_auth_user_context(uid, expiry, True)["pass_status"]) == renewed
    assert tuple(db.get_billing_snapshot(uid, expiry)[2]) == renewed


def test_closed_uncreated_checkout_does_not_accept_new_session(db) -> None:
    uid = _create_user(db, "checkout_cancelled")
    order = db.reserve_billing_order(uid, "pro", 30, 5900, "http://localhost:8000")
    assert db.close_uncreated_billing_order(order["id"])
    with pytest.raises(DbError, match="checkout_closed"):
        db.attach_billing_session(order["id"], "cs_test_closed")
    closed = db.get_billing_order(uid, order["id"])
    assert closed["status"] == "closed" and closed["stripe_session_id"] is None


def test_settlement_never_fails_when_a_higher_pass_appears_after_checkout(db) -> None:
    user_id = _create_user(db, "paying_user")
    order = db.reserve_billing_order(user_id, "pro", 30, 5900, "http://localhost:3000")
    with db.connect() as conn:  # an owner grants Business by hand while PromptPay is pending
        conn.execute(
            "INSERT INTO billing_passes (user_id, tier, expires_at) VALUES (?, 'team_pro', ?)",
            (user_id, int(time.time()) + 3 * 86400),
        )
    db.settle_billing_order(order["id"], "cs_test_late", 5900, "pi_late")
    active, orders = db.billing_summary(user_id)
    paid = next(o for o in orders if o["id"] == order["id"])
    assert paid["status"] == "paid"
    assert active["tier"] == "team_pro"
    assert active["expires_at"] == paid["paid_at"] + 30 * 86400  # at least what was paid for


def test_buying_a_group_pass_frees_the_old_seat_in_another_group(db) -> None:
    owner, member, friend = (_create_user(db, name) for name in ("duo_owner", "duo_member", "duo_friend"))
    _pay(db, owner, "duo")
    db.invite_team_member(owner, "duo_member")
    db.respond_to_team_invite(member, owner, True)
    _expire_pass(db, owner)
    _pay(db, member, "duo")
    _pay(db, owner, "duo")
    db.invite_team_member(owner, "duo_friend")  # raised team_full while the old seat was still held
    db.respond_to_team_invite(friend, owner, True)
    assert tuple(db.user_pass_status(friend)[:2]) == ("duo", "team_member")
    assert tuple(db.user_pass_status(member)[:2]) == ("duo", "paid")


def test_pass_source_follows_the_paid_period_not_old_orders(db) -> None:
    uid = _create_user(db, "former_buyer")
    _pay(db, uid, "pro")
    assert db.user_pass_status(uid)[1] == "paid"

    def admin_source() -> tuple[str, str]:
        stats = db.get_admin_stats()["billing"]["active_passes"]
        users = db.get_admin_users_report()["users"]
        return stats[0]["source"], users[0]["pass_source"]

    assert admin_source() == ("paid", "paid")
    _expire_pass(db, uid)
    with db.connect() as conn:  # a pass granted by hand after the paid one ran out
        conn.execute("UPDATE billing_passes SET expires_at = ? WHERE user_id = ?", (int(time.time()) + 86400, uid))
    assert db.user_pass_status(uid)[1] == "manual"
    assert admin_source() == ("manual", "manual")


# --- Saved state ---


def test_clear_practice_history_tombstone_is_monotonic(db) -> None:
    uid = _create_user(db, "clock_skew_user")
    future_client_ts = int(time.time() * 1000) + 3_600_000  # 1 hour ahead
    entry = {
        "id": "p1",
        "signature": "sig1",
        "recordedAt": "2026-11-27T10:00:00Z",
        "gameNumber": 1,
        "gameCount": 1,
        "startingSide": "blue",
        "playerSide": "blue",
        "bluePicks": ["Valhein", "Krixi", "Thane", "Fennik", "Alice"],
        "redPicks": ["Violet", "Tulen", "Lumburr", "Nakroth", "Zephys"],
    }
    db.save_user_practice_history(uid, {"entries": [entry], "updatedAt": future_client_ts}, updated_at=future_client_ts)
    tomb = db.clear_user_practice_history(uid)
    assert tomb > future_client_ts
    stored = db.get_user_practice_history(uid)
    assert (stored["updatedAt"], stored["clearedAt"], stored["entries"]) == (tomb, tomb, [])


def test_stale_shared_hero_pool_save_is_refused(db) -> None:
    uid = _create_user(db, "pool_owner")
    first = db.upsert_hero_pool(uid, "personal", "Buriram", {"Mid": ["Liliana"]}, create_only=True)
    base = {"pool_id": first["id"], "base_updated_at": first["updated_at"]}
    second = db.upsert_hero_pool(uid, "personal", "Buriram", {"Mid": ["Liliana", "Tulen"]}, **base)
    assert second["updated_at"] > first["updated_at"]  # even when both saves land in the same second
    with pytest.raises(DbError, match="stale_hero_pool"):
        db.upsert_hero_pool(uid, "personal", "Buriram", {"Mid": ["Yena"]}, **base)
    assert db.list_hero_pools(uid)["personal"][0]["lanes"]["Mid"] == ["Liliana", "Tulen"]
    # Bundles from before this field still save.
    db.upsert_hero_pool(uid, "personal", "Buriram", {"Mid": ["Yena"]}, pool_id=first["id"])
    assert db.list_hero_pools(uid)["personal"][0]["lanes"]["Mid"] == ["Yena"]


def test_tier_list_sync_optimistic_lock_clock_skew_and_no_store(backend) -> None:
    server, db = backend
    client, uid = _signed_in(server, db, "tier_subscriber", "pro")
    row = {"id": "s", "label": "S", "color": "gold", "heroes": ["Zanis"]}
    payload_v1 = {
        "lists": [{"id": "tl-1", "title": "V1", "subtitle": "", "rows": [row], "updatedAt": 5000}],
        "activeId": "tl-1",
        "updatedAt": 5000,
    }
    assert db.save_user_tier_lists(uid, payload_v1, 5000)["updatedAt"] == 5000
    # A save without base_updated_at over an existing row fails closed.
    with pytest.raises(DbError) as conflict:
        db.save_user_tier_lists(uid, payload_v1, 6000, base_updated_at=None)
    assert conflict.value.kind == "DraftStateConflict"
    # A lagging client clock still saves, and the stored stamp keeps increasing.
    stored_v2 = db.save_user_tier_lists(uid, {**payload_v1, "updatedAt": 4000}, 4000, base_updated_at=5000)
    assert stored_v2["updatedAt"] > 5000
    assert db.get_user_tier_lists(uid)["updatedAt"] == stored_v2["updatedAt"]
    res = client.get("/tier-lists")
    assert res.status_code == 200
    assert "no-store" in res.headers.get("cache-control", "")


def test_stale_draft_session_write_is_refused_and_returns_the_stored_version(backend) -> None:
    server, db = backend
    client, _ = _signed_in(server, db, "two_devices")

    def save(hero: str, updated_at: int, **extra):
        body = {"blueBans": [hero], "updatedAt": updated_at, **extra}
        return client.put("/draft/session", json=body, headers=ORIGIN)

    assert save("Keera", 1000, baseUpdatedAt=0).status_code == 200
    assert save("Aoi", 2000, baseUpdatedAt=1000).status_code == 200
    stale = save("Yena", 3000, baseUpdatedAt=1000)
    assert stale.status_code == 409
    detail = stale.json()["detail"]
    assert detail["code"] == "stale_draft_session"
    assert (detail["current"]["blueBans"], detail["current"]["updatedAt"]) == (["Aoi"], 2000)
    assert client.get("/draft/session").json()["blueBans"] == ["Aoi"]
    assert save("Yena", 3000, baseUpdatedAt=2000).status_code == 200
    # Bundles from before this field keep last-write-wins, and the field itself is never stored.
    assert save("Tulen", 4000).status_code == 200
    stored = client.get("/draft/session").json()
    assert stored["blueBans"] == ["Tulen"]
    assert "baseUpdatedAt" not in stored

    # Quick picks drop the reply of the save before: the browser's own save is not a conflict.
    assert save("Aoi", 5000, baseUpdatedAt=4000, sentVersions=[5000]).status_code == 200
    assert save("Yena", 6000, baseUpdatedAt=4000, sentVersions=[5000, 6000]).status_code == 200
    # That older save arriving late, a save from another device, and a cleared board still are.
    assert save("Aoi", 5000, baseUpdatedAt=4000, sentVersions=[5000]).status_code == 409
    assert save("Keera", 6500, baseUpdatedAt=6000, sentVersions=[6500]).status_code == 200
    assert save("Tulen", 7000, baseUpdatedAt=4000, sentVersions=[5000, 6000, 7000]).status_code == 409
    assert client.delete("/draft/session", headers=ORIGIN).is_success
    assert save("Tulen", 8000, baseUpdatedAt=6500, sentVersions=[8000]).status_code == 409
    stored = client.get("/draft/session").json()
    assert stored["blueBans"] == []
    assert "sentVersions" not in stored
    assert save("Tulen", 9000, sentVersions=list(range(21))).status_code == 422


# --- Ranked Assistant gating ---

_RANKED_PAYLOAD = {
    "position": "Mid",
    "enemy_picks": ["Bonnie"],
    "enemy_pick_lanes": {"Bonnie": "Mid"},
    "ally_picks": [],
    "excluded_heroes": [],
    "pool_heroes": [],
    "pool_mode": "boost",
    "top_k": 5,
}


def _is_locked(rec: dict) -> bool:
    return rec["hero_name"].startswith("__PRO_LOCKED_")


@pytest.fixture(scope="module")
def ranked(backend):
    """(free client, admin client, ranking): the admin sees the ungated ranking."""
    server, db = backend
    free, _ = _signed_in(server, db, "ranked_free_user")
    admin, _ = _signed_in(server, db, "ranked_admin")

    def ranking(**patch) -> list[dict]:
        response = admin.post("/predict/ranked", json={**_RANKED_PAYLOAD, **patch}, headers=fresh_ip())
        assert response.status_code == 200, response.text
        return response.json()["recommendations"]

    return free, admin, ranking


def _names(recs: list[dict]) -> list[str]:
    return [rec["hero_name"] for rec in recs if not _is_locked(rec)]


def test_ranked_free_tier_hides_promote_only_within_allowance(ranked) -> None:
    free, _admin, ranking = ranked
    full = _names(ranking())
    base = free.post("/predict/ranked", json=_RANKED_PAYLOAD, headers=fresh_ip()).json()["recommendations"]
    assert [rec["hero_name"] for rec in base[:3]] == full[:3]
    assert all(_is_locked(rec) for rec in base[3:])

    def visible(hidden: list[str]) -> list[str]:
        body = {**_RANKED_PAYLOAD, "excluded_heroes": hidden}
        return _names(free.post("/predict/ranked", json=body, headers=fresh_ip()).json()["recommendations"])

    # Hides within the allowance promote the next picks, so free users still see 3.
    for hidden in (full[:1], full[:FREE_RANK_HIDE_ALLOWANCE]):
        assert visible(hidden) == _names(ranking(excluded_heroes=hidden))[:3]
    # Further hides never reveal anything beyond the allowance window (the picks shown after two hides).
    allowed_top3 = set(_names(ranking(excluded_heroes=full[:2]))[:3])
    for hidden in (full[:3], full[:5]):
        assert set(visible(hidden)) == allowed_top3 - set(hidden)


def test_ranked_unlocks_everything_for_admins_and_when_billing_is_off(ranked, rust_backend) -> None:
    _free, admin, _ranking = ranked
    recs = admin.post("/predict/ranked", json=_RANKED_PAYLOAD, headers=fresh_ip()).json()["recommendations"]
    assert not any(_is_locked(rec) for rec in recs)
    guest, _db = rust_backend("billing_off.db")
    recs = guest.post("/predict/ranked", json=_RANKED_PAYLOAD).json()["recommendations"]
    assert not any(_is_locked(rec) for rec in recs)


def test_ranked_free_tier_comfort_pool_cannot_reveal_locked_picks(ranked, backend) -> None:
    """A free 'comfort pool' covering the whole lane must not surface the locked #4+ picks."""
    server, _db = backend
    free, _admin, ranking = ranked
    full = _names(ranking(top_k=12))
    hero_names = sorted(server.client().get("/heroes").json()["heroes"])
    lane_pool = list(dict.fromkeys(n for n in full[3:] + hero_names if n not in full[:3]))[:60]
    for mode in ("only", "boost"):
        body = {**_RANKED_PAYLOAD, "pool_heroes": lane_pool, "pool_mode": mode}
        visible = set(_names(free.post("/predict/ranked", json=body, headers=fresh_ip()).json()["recommendations"]))
        # Only the first FREE_RANKED_POOL_LANE_LIMIT pool heroes may influence a free answer.
        assert visible <= set(full[:3]) | set(lane_pool[:FREE_RANKED_POOL_LANE_LIMIT]), mode
        assert not visible & set(lane_pool[FREE_RANKED_POOL_LANE_LIMIT:]), mode


def test_ranked_comfort_pool_free_uses_5_per_lane_and_pro_uses_10(ranked) -> None:
    free, admin, ranking = ranked
    full = _names(ranking(top_k=12))
    pool = full[2 : 2 + RANKED_POOL_LANE_LIMIT]  # 10 lane-fit heroes, all outside the free top 2
    patch = {"pool_heroes": pool, "pool_mode": "only", "top_k": 12}
    free_names = _names(
        free.post("/predict/ranked", json={**_RANKED_PAYLOAD, **patch}, headers=fresh_ip()).json()["recommendations"]
    )
    assert free_names == _names(ranking(**{**patch, "pool_heroes": pool[:FREE_RANKED_POOL_LANE_LIMIT]}))[:3]
    assert set(free_names) <= set(pool[:FREE_RANKED_POOL_LANE_LIMIT])
    pro_names = _names(ranking(**patch))
    assert set(pro_names) & set(pool[FREE_RANKED_POOL_LANE_LIMIT:])  # picks 6-10 count for Pro


def test_auth_me_reports_admin_as_paid_like_predict_ranked(ranked) -> None:
    free, admin, _ranking = ranked
    assert free.get("/auth/me").json()["user"]["is_paid"] is False
    assert admin.get("/auth/me").json()["user"]["is_paid"] is True


def test_ranked_matchups_do_not_depend_on_enemy_entry_order(ranked) -> None:
    """The ranked cache ignores enemy order, so the focus opponent and matchup list must too."""
    _free, _admin, ranking = ranked
    base = {"enemy_picks": ["Valhein", "Bonnie"], "enemy_pick_lanes": {}}
    assert ranking(**base) == ranking(**{**base, "enemy_picks": ["Bonnie", "Valhein"]})


def test_ranked_matchup_tips_resolve_enemy_name_aliases(ranked) -> None:
    _free, _admin, ranking = ranked
    canonical = ranking()
    aliased = ranking(enemy_picks=["bonnie"], enemy_pick_lanes={"bonnie": "Mid"})
    assert any(rec.get("power_curve") is not None for rec in canonical)
    assert [rec.get("power_curve") for rec in aliased] == [rec.get("power_curve") for rec in canonical]


def test_ranked_pool_rejects_stale_writes(ranked) -> None:
    """An old tab (or old bundle without base_updated_at) must not overwrite a newer pool."""
    free, _admin, _ranking = ranked
    first = free.put("/draft/ranked-pool", json={"position": "Mid", "mode": "boost", "lanes": {"Mid": ["Krixi"]}})
    assert first.status_code == 200
    v1 = first.json()["updated_at"]
    newer = free.put(
        "/draft/ranked-pool",
        json={"position": "Mid", "mode": "boost", "lanes": {"Mid": ["Krixi", "Liliana"]}, "base_updated_at": v1},
    )
    assert newer.status_code == 200
    v2 = newer.json()["updated_at"]
    assert v2 > v1 > 10**12  # strictly increasing milliseconds
    for stale in ({"base_updated_at": v1}, {}):
        resp = free.put(
            "/draft/ranked-pool", json={"position": "Mid", "mode": "boost", "lanes": {"Mid": ["Krixi"]}, **stale}
        )
        assert resp.status_code == 409
        detail = resp.json()["detail"]
        assert detail["code"] == "stale_ranked_pool"
        assert (detail["current"]["lanes"]["Mid"], detail["current"]["updated_at"]) == (["Krixi", "Liliana"], v2)
    assert free.get("/draft/ranked-pool").json()["lanes"]["Mid"] == ["Krixi", "Liliana"]


# --- Usage counters, visits and admin reports ---


def test_predict_before_visit_preserves_first_seen_and_device_count(db) -> None:
    cid = "guest_client_123456"
    db.record_daily_visit(client_id=cid, user_id=None, device_type="mobile", visit_date_override="2026-11-20")
    # On a later day, predict telemetry runs before visit telemetry.
    db.record_predict_telemetry(user_id=None, client_id=cid, elapsed_ms=12)
    today_str = db.record_daily_visit(client_id=cid, user_id=None, device_type="mobile")
    with db.connect() as conn:
        visit = conn.execute(
            "SELECT first_seen_date, device_type FROM daily_visits WHERE client_id = ? AND visit_date = ?",
            (cid, today_str),
        ).fetchone()
        dev_cnt = conn.execute(
            "SELECT count FROM site_events_daily WHERE event_date = ? AND metric_key = 'device_mobile'", (today_str,)
        ).fetchone()
    assert (visit["first_seen_date"], visit["device_type"]) == ("2026-11-20", "mobile")
    assert int(dev_cnt["count"]) == 1


def test_user_game_counters_are_capped_per_day(db) -> None:
    user_id = _create_user(db, "counter_user")
    for _ in range(80):
        db.record_user_usage(user_id, practice_complete_delta=50, rank_game_delta=50)
    with db.connect() as conn:
        row = conn.execute(
            "SELECT practice_complete_count, rank_game_count FROM user_usage_daily WHERE user_id = ?", (user_id,)
        ).fetchone()
    assert (row["practice_complete_count"], row["rank_game_count"]) == (USER_DAILY_CAP, USER_DAILY_CAP)


def test_page_visits_count_each_member_on_a_shared_browser_and_migrate(tmp_path) -> None:
    path = tmp_path / "pages.db"
    db = RustDb(path)
    first, second = _create_user(db, "first_member"), _create_user(db, "second_member")
    db.close()
    # Rebuild the table in its pre-migration shape with one legacy row, then reopen to migrate it.
    with sqlite3.connect(path) as conn:
        conn.execute("DROP TABLE page_visits_daily")
        conn.execute(
            """
            CREATE TABLE page_visits_daily (
                client_id TEXT NOT NULL, visit_date TEXT NOT NULL, page TEXT NOT NULL,
                user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
                PRIMARY KEY (client_id, visit_date, page)
            )
            """
        )
        conn.execute("INSERT INTO page_visits_daily VALUES ('legacy-client', '2026-12-01', 'rank', ?)", (first,))
    db = RustDb(path)
    try:
        for user_id in (first, second, None, first):
            db.record_page_visit(client_id="shared-browser", user_id=user_id, page="rank")
        with db.connect() as conn:
            rows = [
                tuple(r)
                for r in conn.execute(
                    "SELECT client_id, user_id, user_key FROM page_visits_daily ORDER BY client_id, user_key"
                ).fetchall()
            ]
        assert ("legacy-client", first, first) in rows
        assert sorted(r[2] for r in rows if r[0] == "shared-browser") == [0, first, second]
        rank = next(p for p in db.get_admin_growth_report()["pages_7d"]["pages"] if p["page"] == "rank")
        assert (rank["members"], rank["clients"]) == (2, 1)
    finally:
        db.close()


def test_page_visits_migration_failure_restores_the_original_table(tmp_path) -> None:
    path = tmp_path / "failed_migration.db"
    db = RustDb(path)
    db.ensure_schema()
    db.close()
    with sqlite3.connect(path) as conn:
        conn.execute("DROP TABLE page_visits_daily")
        # Legacy shape without NOT NULL, holding a row the new table rejects: the copy step fails mid-migration.
        conn.execute("CREATE TABLE page_visits_daily (client_id TEXT, visit_date TEXT, page TEXT, user_id INTEGER)")
        conn.execute("INSERT INTO page_visits_daily VALUES ('kept-client', '2026-12-01', 'rank', NULL)")
        conn.execute("INSERT INTO page_visits_daily VALUES ('bad-client', '2026-12-01', NULL, NULL)")
    db = RustDb(path)
    try:
        with pytest.raises(DbError) as failed:
            db.ensure_schema()
        assert failed.value.kind == "sqlite" and "NOT NULL" in str(failed.value)  # sqlite3.IntegrityError
    finally:
        db.close()
    conn = sqlite3.connect(path)
    cols = [r[1] for r in conn.execute("PRAGMA table_info(page_visits_daily)").fetchall()]
    tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall()}
    count = conn.execute("SELECT COUNT(*) FROM page_visits_daily").fetchone()[0]
    conn.close()
    assert "user_key" not in cols
    assert "page_visits_daily_previous" not in tables
    assert count == 2


def test_growth_report_leaves_out_browsers_admins_signed_in_on(db) -> None:
    owner = _create_user(db, "owner_admin")
    member = _create_user(db, "regular_member")
    db.record_daily_visit(client_id="owner-browser", user_id=owner, device_type="desktop")
    db.record_daily_visit(client_id="owner-phone", user_id=None, device_type="mobile")
    db.record_page_visit(client_id="owner-phone", user_id=owner, page="rank")
    db.record_daily_visit(client_id="member-browser", user_id=member, device_type="desktop")
    db.record_daily_visit(client_id="guest-browser", user_id=None, device_type="mobile")
    report = db.get_admin_growth_report(["owner_admin"])
    assert report["trend"][-1]["dau"] == 2
    assert report["funnel"]["visitor_clients"] == 2
    assert all(p["clients"] == 0 for p in report["pages_7d"]["pages"] if p["page"] == "rank")


def test_growth_report_reads_legacy_second_ranked_pool_stamps(db) -> None:
    legacy, current, stale = (_create_user(db, name) for name in ("legacy_secs", "current_ms", "stale_secs"))
    now = int(time.time())
    with db.connect() as conn:
        for user_id, stamp in ((legacy, now - 86400), (current, (now - 86400) * 1000), (stale, now - 30 * 86400)):
            conn.execute(
                "INSERT INTO user_ranked_pools (user_id, lanes_json, updated_at) VALUES (?, ?, ?)",
                (user_id, '{"Mid": ["Tulen"]}', stamp),
            )
    ranked = db.get_admin_growth_report()["ranked"]
    assert (ranked["pool_users"], ranked["pool_users_updated_7d"]) == (3, 2)


def test_owner_accounts_are_left_out_of_every_admin_figure(db) -> None:
    owner, member = _create_user(db, "the_owner"), _create_user(db, "a_member")
    admins = ["The_Owner"]
    for uid, client in ((owner, "owner_browser"), (member, "member_browser")):
        db.record_daily_visit(client_id=client, user_id=uid)
        db.save_user_draft_state(uid, {"stepIndex": 1}, updated_at=1)
    with db.connect() as conn:
        for uid, client in ((owner, None), (None, "owner_browser"), (member, None), (None, "guest_browser")):
            conn.execute(
                "INSERT INTO pricing_survey_responses (user_id, client_id, choice, is_guest, created_at, updated_at) "
                "VALUES (?, ?, 'willing', ?, 1, 1)",
                (uid, client, int(uid is None)),
            )
            conn.execute(
                "INSERT INTO user_feedback (user_id, client_id, message, is_guest, created_at) VALUES (?, ?, 'hi', ?, ?)",
                (uid, client, int(uid is None), int(time.time())),
            )
    stats = db.get_admin_stats(admins)
    assert (stats["users"]["total"], stats["users"]["new_today"], stats["users"]["saved_draft_states"]) == (1, 1, 1)
    assert (stats["survey"]["willing_member"], stats["survey"]["willing_guest"]) == (1, 1)
    assert len(stats["survey"]["recent"]) == 2
    assert stats["feedback"] == {"total": 2, "today": 2}
    assert (stats["retention"]["today_dau"], stats["retention"]["total_tracked_clients"]) == (1, 1)
    feedback = db.get_admin_feedback(admin_usernames=admins)
    # The inbox still lists the owner's test messages; only the counts leave them out.
    assert (feedback["total"], len(feedback["items"])) == (4, 4)
    assert (feedback["today"], feedback["member_total"], feedback["guest_total"]) == (2, 1, 1)
    assert list(db.get_admin_statistical_analytics(admins)["user_btyd_scores"]) == [str(member)]


def test_load_forecast_uses_only_the_last_seven_full_days(db) -> None:
    db.ensure_schema()
    today = datetime.now(timezone(timedelta(hours=7))).date()
    # A launch peak of 40 visitors a day, then 10 a day for a week, and an unfinished today.
    per_day = {**dict.fromkeys(range(8, 15), 40), **dict.fromkeys(range(1, 8), 10), 0: 1}
    with db.connect() as conn:
        for days_ago, visitors in per_day.items():
            day = (today - timedelta(days=days_ago)).isoformat()
            conn.executemany(
                "INSERT INTO daily_visits (client_id, visit_date, first_seen_date, created_at) VALUES (?, ?, ?, 1)",
                [(f"c{days_ago}_{n}", day, day) for n in range(visitors)],
            )
    forecast = db.get_admin_statistical_analytics()["load_forecast"]["dau_next_day"]
    assert forecast["observed_days"] == 7
    assert 9.5 <= forecast["expected_next_day"] <= 10.5


def test_demo_account_is_left_out_of_owner_reports_without_admin_rights(rust_backend) -> None:
    client, db = rust_backend(admin_usernames=("the_owner",))
    names = ("the_owner", "MiniDraft", "a_member")
    uid = {name: _create_user(db, name) for name in names}
    for name in names:
        _pay(db, uid[name], "pro", 7)
        db.record_daily_visit(client_id=f"{name}_browser", user_id=uid[name])

    stats = db.get_admin_stats(["the_owner"], ["minidraft"])
    billing = stats["billing"]
    assert stats["users"]["total"] == stats["retention"]["today_dau"] == 1
    assert (billing["active_total"], billing["active_paid_users"], billing["total_paid_orders"]) == (1, 1, 1)
    # The owner's own pass and order stay listed and marked; the demo account's are not listed at all.
    assert (billing["active_admin_passes"], billing["admin_test_orders"]) == (1, 1)
    for rows in (billing["active_passes"], billing["recent_orders"]):
        assert {row["username"].lower(): row["is_admin"] for row in rows} == {"a_member": False, "the_owner": True}

    demo = rust_backend.client(cookies={"rov_session": db.create_session(uid["MiniDraft"])})
    for path in ("/admin/stats", "/admin/users", "/admin/growth", "/admin/analytics", "/admin/feedback"):
        assert demo.get(path).status_code == 404
    owner = rust_backend.client(cookies={"rov_session": db.create_session(uid["the_owner"])})
    body = owner.get("/admin/stats").json()
    assert (body["users"]["total"], len(body["billing"]["active_passes"])) == (1, 2)


# --- Telemetry ---


def test_telemetry_events_from_admins_and_their_browsers_are_dropped(rust_backend) -> None:
    client, db = rust_backend(admin_usernames=("owner_admin",))
    owner = _create_user(db, "owner_admin")
    db.record_daily_visit(client_id="owner-phone-01", user_id=owner, device_type="mobile")
    events = {"rank_game_started": 1}
    for cid in ("owner-phone-01", "guest-browser-01"):
        assert client.post("/telemetry/event", json={"events": events, "client_id": cid}).status_code == 200
    with db.connect() as conn:
        row = conn.execute("SELECT SUM(count) FROM site_events_daily WHERE metric_key = 'rank_game_started'").fetchone()
    assert row[0] == 1  # only the guest browser's event is counted


def test_demo_account_excluded_from_site_events_telemetry(rust_backend) -> None:
    guest, db = rust_backend(admin_usernames=("the_owner",))
    demo_id, member_id = _create_user(db, "MiniDraft"), _create_user(db, "a_member")
    db.record_daily_visit(client_id="demo-browser", user_id=demo_id)
    demo = rust_backend.client(cookies={"rov_session": db.create_session(demo_id)})
    member = rust_backend.client(cookies={"rov_session": db.create_session(member_id)})
    # The demo account, a guest on a browser it signed in on, and a regular member.
    for client, cid, count in ((demo, "other-browser", 1), (guest, "demo-browser", 2), (member, "member-browser", 1)):
        body = {"client_id": cid, "events": {"draft_started": count}}
        assert client.post("/telemetry/event", json=body).status_code == 200
    with db.connect() as conn:
        total = conn.execute(
            "SELECT COALESCE(SUM(count), 0) FROM site_events_daily WHERE metric_key = 'draft_started'"
        ).fetchone()[0]
    assert int(total) == 1


def test_tier_page_telemetry_recorded_and_reported_in_admin_growth(rust_backend) -> None:
    client, db = rust_backend(admin_usernames=("owner_admin",))
    _create_user(db, "owner_admin")
    res = client.post("/telemetry/page", headers=ORIGIN, json={"client_id": "client_tier_1234", "page": "tier"})
    assert res.status_code == 200
    assert res.json()["recorded"] is True
    pages = {row["page"]: row for row in db.get_admin_growth_report()["pages_7d"]["pages"]}
    assert pages["tier"]["clients"] == 1


# --- Sign-in and determinism ---


@pytest.mark.parametrize("provider", ["google", "discord"])
def test_oauth_callback_rejects_non_ascii_state_and_cookie_without_a_server_error(rust_backend, provider) -> None:
    config = {
        f"{name}_{part}": f"fixture-{part}" for name in ("google", "discord") for part in ("client_id", "client_secret")
    }
    client, _db = rust_backend(**config)
    login = client.get(f"/auth/{provider}/login")
    signed = login.cookies["rov_oauth_state"]
    for cookie, state in ((signed, "é"), ("abc.é", "abc"), ("é.abc", "abc")):
        fresh = rust_backend.client()
        response = fresh.get(
            f"/auth/{provider}/callback",
            params={"code": "x", "state": state},
            headers={"Cookie": f"rov_oauth_state={cookie}".encode()},
        )
        assert response.status_code == 302
        assert "invalid_state" in response.headers["location"]


def test_sample_analytics_and_candidate_order_do_not_change_between_server_starts(rust_backend) -> None:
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
