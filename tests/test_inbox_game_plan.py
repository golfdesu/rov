import json
import time
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace

import httpx
import pytest
from fastapi.testclient import TestClient

from src import api
from src.api import app
from src.config import config
from src.db import SESSION_COOKIE_NAME, RateLimiter, UserDatabase
from src.schemas import GamePlanResponse


def test_inbox_broadcasts_private_replies_and_read_state(tmp_path, monkeypatch):
    monkeypatch.setattr(config.paths, "app_db_path", tmp_path / "inbox.db")
    monkeypatch.setattr(config, "admin_usernames", ("inbox_owner",))
    monkeypatch.setattr(api, "_auth_rate_limiter", RateLimiter(max_attempts=20, window_seconds=60))
    monkeypatch.setattr(api, "_feedback_rate_limiter", RateLimiter(max_attempts=6, window_seconds=60))
    owner, member, other, guest = (TestClient(app) for _ in range(4))
    for client, username in ((owner, "inbox_owner"), (member, "inbox_member"), (other, "inbox_other")):
        registered = client.post("/auth/register", json={"username": username, "password": "inbox-test-password"})
        assert registered.status_code < 300, registered.text
    member_id = member.get("/auth/me").json()["user"]["id"]
    feedback = member.post("/feedback", json={"message": "Could you show a teamfight plan?"}).json()["id"]
    guest_feedback = guest.post("/feedback", json={"message": "A guest suggestion"}).json()["id"]
    path = "/admin/inbox/messages"
    broadcast = {"title": "Game plan update", "body": "Game plans are ready.", "category": "update"}

    for client in (guest, member, other):
        assert client.get(path).status_code == 404
        assert client.post(path, json=broadcast).status_code == 404
        assert client.get("/admin/feedback").status_code == 404
    assert guest.post("/inbox/read", json={}).status_code == 401
    assert member.get("/inbox", headers={"X-Expected-User": "inbox_other"}).status_code == 409
    assert owner.post(path, json={**broadcast, "title": " "}).status_code == 422
    assert owner.post(path, json={**broadcast, "body": "x" * 2001}).status_code == 422
    assert owner.post(path, json={**broadcast, "target_username": "missing_user"}).status_code == 404
    assert owner.post(path, json={**broadcast, "category": "direct"}).status_code == 422

    sent = owner.post(path, json=broadcast)
    assert sent.status_code == 201, sent.text
    broadcast_id = sent.json()["id"]
    reply = {"title": "Reply", "body": "Thanks for the idea.", "category": "direct"}
    assert (
        owner.post(
            path, json={**reply, "target_username": "@inbox_other", "reply_to_feedback_id": feedback}
        ).status_code
        == 422
    )
    assert (
        owner.post(
            path, json={**reply, "target_user_id": member_id, "reply_to_feedback_id": guest_feedback}
        ).status_code
        == 422
    )
    sent = owner.post(path, json={**reply, "target_user_id": member_id, "reply_to_feedback_id": feedback})
    assert sent.status_code == 201, sent.text
    reply_id = sent.json()["id"]
    sent = owner.post(path, json={**reply, "target_username": "@INBOX_OTHER", "title": "Private note"})
    assert sent.status_code == 201, sent.text
    other_id = sent.json()["id"]
    assert [item["id"] for item in owner.get(path).json()] == [other_id, reply_id, broadcast_id]

    guest_result = guest.get("/inbox")
    assert guest_result.headers["Cache-Control"] == "no-store"
    assert [item["id"] for item in guest_result.json()["messages"]] == [broadcast_id]
    assert [item["id"] for item in member.get("/inbox?guest=true").json()["messages"]] == [broadcast_id]
    member_feed = member.get("/inbox").json()
    assert member_feed["unread_count"] == 2
    assert [item["id"] for item in member_feed["messages"]] == [reply_id, broadcast_id]
    assert member_feed["messages"][0]["quoted_feedback"] == "Could you show a teamfight plan?"
    assert member_feed["messages"][1]["quoted_feedback"] is None

    assert other.post("/inbox/read", json={"message_ids": [reply_id]}).status_code == 204
    assert other.get("/inbox").json()["unread_count"] == 2
    assert other.post("/inbox/read", json={}).status_code == 204
    assert other.get("/inbox").json()["unread_count"] == 0
    for _ in range(2):
        assert member.post("/inbox/read", json={"message_ids": [reply_id]}).status_code == 204
    read_feed = member.get("/inbox").json()
    assert read_feed["unread_count"] == 1
    assert read_feed["messages"][0]["is_read"] is True
    assert read_feed["messages"][1]["is_read"] is False
    assert guest.get("/inbox").json()["messages"][0]["is_read"] is False

    owner_feedback = {item["id"]: item for item in owner.get("/admin/feedback").json()["items"]}
    assert owner_feedback[feedback]["user_id"] == member_id
    assert owner_feedback[feedback]["reply_count"] == 1
    assert owner_feedback[feedback]["last_replied_at"] == member_feed["messages"][0]["created_at"]
    assert owner_feedback[guest_feedback]["user_id"] is None
    assert owner_feedback[guest_feedback]["reply_count"] == 0


DRAFT = {
    "blue_picks": ["Airi", "Nakroth", "Krixi", "Violet", "Lumburr"],
    "red_picks": ["Maloch", "Kriknak", "Aleister", "Hayate", "Helen"],
    "blue_bans": ["Zip", "Rouie", "Paine", "Yue"],
    "red_bans": ["Bijan", "Yena", "Zata", "Florentino"],
    "pick_lanes": {
        "Airi": "DS_Lane",
        "Nakroth": "Jungle",
        "Krixi": "Mid",
        "Violet": "Dragon_Lane",
        "Lumburr": "Roam",
        "Maloch": "DS_Lane",
        "Kriknak": "Jungle",
        "Aleister": "Mid",
        "Hayate": "Dragon_Lane",
        "Helen": "Roam",
    },
}


def test_game_plan_is_deterministic_and_flips_roles_from_final_picks():
    client = TestClient(app)
    url = "/draft/game-plan"
    blue = client.post(url, json={**DRAFT, "perspective": "blue", "lang": "en"})
    assert blue.status_code == 200, blue.text
    assert blue.headers["Cache-Control"] == "no-store"
    assert blue.json() == client.post(url, json={**DRAFT, "perspective": "blue", "lang": "en"}).json()
    red = client.post(url, json={**DRAFT, "perspective": "red", "lang": "th"})
    assert red.status_code == 200, red.text
    b, r = blue.json(), red.json()
    assert [row["phase"] for row in b["tempo"]] == ["early", "mid", "late"]
    assert len(b["lanes"]) == 5
    assert b["lanes"][3]["ally"] == "Violet"
    assert r["lanes"][3]["ally"] == "Hayate"
    for ally, opposing in zip(b["lanes"], r["lanes"], strict=True):
        assert (ally["ally"], ally["enemy"]) == (opposing["enemy"], opposing["ally"])
        assert opposing["edge"] == {"strong": "weak", "weak": "strong", "even": "even"}[ally["edge"]]
    assert r["ally_archetype"] == b["enemy_archetype"]
    assert r["enemy_archetype"] == b["ally_archetype"]
    assert any("Aleister" in alert["heroes"] for alert in b["alerts"] if alert["kind"] == "suppress")
    assert any("Helen" in alert["heroes"] for alert in b["alerts"] if alert["kind"] == "anti_heal")
    assert not any("Aleister" in alert["heroes"] for alert in b["alerts"] if alert["kind"] == "cleanse")
    assert 1 <= len(b["combos"]) <= 2
    assert all(hero in DRAFT["blue_picks"] for pair in b["combos"] for hero in pair["heroes"])
    assert b["teamfight_plan"].isascii()
    assert not r["teamfight_plan"].isascii()


def test_game_plan_validation_keeps_legacy_bans_and_handles_lane_conflicts():
    client = TestClient(app)
    url = "/draft/game-plan"
    assert client.post(url, json={**DRAFT, "blue_picks": DRAFT["blue_picks"][:-1]}).status_code == 422
    assert client.post(url, json={**DRAFT, "red_picks": ["airi", *DRAFT["red_picks"][1:]]}).status_code == 422
    assert client.post(url, json={**DRAFT, "pick_lanes": {"Zip": "Mid"}}).status_code == 422
    assert client.post(url, json={**DRAFT, "blue_bans": ["Unknown hero"]}).status_code == 422
    response = client.post(
        url,
        json={**DRAFT, "blue_bans": ["Violet"], "pick_lanes": {**DRAFT["pick_lanes"], "Airi": "Mid"}},
    )
    assert response.status_code == 200, response.text
    mid = next(lane for lane in response.json()["lanes"] if lane["lane"] == "Mid")
    assert mid == {"lane": "Mid", "ally": None, "enemy": "Aleister", "edge": "unassigned"}


def _account_client(db: UserDatabase, name: str) -> tuple[int, TestClient]:
    user = db.register_user(name, "test-password")
    client = TestClient(app, cookies={SESSION_COOKIE_NAME: db.create_session(user.id)})
    return user.id, client


def _set_pass(db: UserDatabase, user_id: int, tier: str, expires_at: int) -> None:
    with db._connect() as conn:
        conn.execute(
            """
            INSERT INTO billing_passes (user_id, tier, expires_at) VALUES (?, ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET tier = excluded.tier, expires_at = excluded.expires_at
            """,
            (user_id, tier, expires_at),
        )


def test_billing_settlement_sends_one_private_notice(tmp_path, monkeypatch):
    monkeypatch.setattr(config.paths, "app_db_path", tmp_path / "billing-inbox.db")
    db = api.get_user_db()
    buyer_id, buyer = _account_client(db, "inbox_buyer")
    closed_id, other = _account_client(db, "inbox_other_buyer")
    order = db.reserve_billing_order(buyer_id, "pro", 30, 4900, "http://localhost")
    for _ in range(3):
        db.settle_billing_order(order["id"], "session-paid", 4900, "payment-paid")
    closed = db.reserve_billing_order(closed_id, "duo", 90, 10000, "http://localhost")
    db.settle_billing_order(closed["id"], "session-closed", 10000, None)

    messages = buyer.get("/inbox").json()["messages"]
    assert len(messages) == 1
    assert messages[0]["category"] == "billing"
    assert "30-day Pro" in messages[0]["body"]
    assert "UTC+7" in messages[0]["body"]
    assert "PromptPay" in messages[0]["title_th"]
    assert db.get_billing_order(buyer_id, order["id"])["status"] == "paid"
    assert other.get("/inbox").json()["messages"] == []
    assert TestClient(app).get("/inbox").json()["messages"] == []


def test_invite_notifies_once_per_active_invite_and_can_be_resent(tmp_path, monkeypatch):
    monkeypatch.setattr(config.paths, "app_db_path", tmp_path / "invite-inbox.db")
    db = api.get_user_db()
    owner_id, owner = _account_client(db, "inbox_team_owner")
    invitee_id, invitee = _account_client(db, "inbox_invitee")
    _set_pass(db, owner_id, "team_pro", int(time.time()) + 5 * 86400)
    db.invite_team_member(owner_id, "inbox_invitee")
    db.invite_team_member(owner_id, "inbox_invitee")
    messages = invitee.get("/inbox").json()["messages"]
    assert len(messages) == 1
    assert messages[0]["category"] == "direct"
    assert "@inbox_team_owner" in messages[0]["body"]
    assert "Business" in messages[0]["body"]
    assert "Manage Team" in messages[0]["body"]
    assert owner.get("/inbox").json()["messages"] == []
    db.manage_team_member(owner_id, invitee_id, revoke_invite=True)
    db.invite_team_member(owner_id, "inbox_invitee")
    assert len(invitee.get("/inbox").json()["messages"]) == 2


def test_expiry_reminder_window_promo_and_deduplication(tmp_path, monkeypatch):
    monkeypatch.setattr(config.paths, "app_db_path", tmp_path / "expiry-inbox.db")
    db = api.get_user_db()
    paid_id, paid = _account_client(db, "inbox_expiring")
    promo_id, promo = _account_client(db, "inbox_promo")
    now = int(time.time())
    _set_pass(db, paid_id, "pro", now + 3 * 86400 + 120)
    assert paid.get("/inbox").json()["messages"] == []
    _set_pass(db, paid_id, "pro", now + 3 * 86400)
    db.claim_free_pro_promo(promo_id, now + 3600)
    for client, category in ((paid, "billing"), (promo, "promo")):
        for _ in range(3):
            messages = client.get("/inbox").json()["messages"]
            assert len(messages) == 1
            assert messages[0]["category"] == category
            assert messages[0]["title"] == "Your pass expires soon"
    _set_pass(db, paid_id, "pro", now + 3 * 86400 - 60)
    assert len(paid.get("/inbox").json()["messages"]) == 2
    assert promo.get("/inbox?guest=true").json()["messages"] == []


def test_inbox_migration_preserves_existing_messages(tmp_path):
    db = UserDatabase(tmp_path / "inbox-migration.db")
    db.create_inbox_message(created_by_user_id=None, category="update", title="Existing", body="Message")
    with db._connect() as conn:
        conn.execute("DROP INDEX idx_inbox_dedupe")
        for column in ("dedupe_key", "title_th", "body_th"):
            conn.execute(f"ALTER TABLE inbox_messages DROP COLUMN {column}")
    reopened = UserDatabase(db.db_path)
    assert reopened.get_inbox_messages(None)["messages"][0]["title"] == "Existing"
    with reopened._connect() as conn:
        columns = {row["name"] for row in conn.execute("PRAGMA table_info(inbox_messages)")}
    assert {"dedupe_key", "title_th", "body_th"} <= columns


COACH_URL = "/draft/coach-brief"
MOCK_BRIEF = {
    "headline": "Fight around your timing",
    "win_condition": "Use your favorable lane to gain space.",
    "early_game": "Push the wave before moving into river.",
    "mid_late_game": "Group when key abilities are ready.",
    "teamfight_plan": "Watch for threats to your backline.",
    "counter_items": "Consider anti-heal.",
}


@pytest.fixture
def coach_setup(tmp_path, monkeypatch):
    monkeypatch.setattr(config.paths, "app_db_path", tmp_path / "coach.db")
    monkeypatch.setattr(config, "gemini_api_key", "mock-provider-key")
    monkeypatch.setattr(config, "gemini_model", "gemini-3.5-flash-lite")
    monkeypatch.setattr(config, "coach_brief_global_daily_cap", 500)
    monkeypatch.setattr(config, "admin_usernames", ("coach_admin",))
    db = api.get_user_db()
    clock = SimpleNamespace(now=int(time.time()))
    monkeypatch.setattr(api, "time", SimpleNamespace(time=lambda: clock.now))
    http_calls = []
    mock = SimpleNamespace(timeout=False)

    def provider(request):
        http_calls.append(request)
        if mock.timeout:
            raise httpx.ReadTimeout("Mock network timeout", request=request)
        return httpx.Response(
            200,
            json={"candidates": [{"finishReason": "STOP", "content": {"parts": [{"text": json.dumps(MOCK_BRIEF)}]}}]},
        )

    client_type = httpx.AsyncClient
    monkeypatch.setattr(
        httpx, "AsyncClient", lambda **kwargs: client_type(transport=httpx.MockTransport(provider), **kwargs)
    )
    return db, clock, http_calls, mock


def test_coach_access_grounding_and_cache(coach_setup, monkeypatch):
    db, clock, calls, _ = coach_setup
    pro_id, pro = _account_client(db, "coach_pro")
    duo_id, duo = _account_client(db, "coach_duo")
    team_id, _ = _account_client(db, "coach_team_owner")
    member_id, member = _account_client(db, "coach_team_member")
    _, free = _account_client(db, "coach_free")
    _, admin = _account_client(db, "coach_admin")
    for user_id, tier in ((pro_id, "pro"), (duo_id, "duo"), (team_id, "team_pro")):
        _set_pass(db, user_id, tier, clock.now + 86400)
    db.invite_team_member(team_id, "coach_team_member")
    db.respond_to_team_invite(member_id, team_id, True)

    with monkeypatch.context() as disabled:
        disabled.setattr(config, "gemini_api_key", "")
        assert pro.post(COACH_URL, json=DRAFT).status_code == 503
        assert pro.post("/draft/game-plan", json=DRAFT).json()["coach_brief"] is None
    assert TestClient(app).post(COACH_URL, json=DRAFT).status_code == 401
    assert free.post(COACH_URL, json=DRAFT).status_code == 403
    assert pro.post(COACH_URL, json=DRAFT, headers={"X-Expected-User": "coach_other"}).status_code == 409
    for client, limit in ((pro, 15), (duo, 15), (member, 25), (admin, 15), (free, 0)):
        assert client.post("/draft/game-plan", json=DRAFT).json()["coach_brief"]["daily_limit"] == limit
    assert calls == []

    response = pro.post(COACH_URL, json={**DRAFT, "lang": "en"})
    assert response.status_code == 200, response.text
    assert response.headers["Cache-Control"] == "no-store"
    assert response.json()["brief"] == MOCK_BRIEF
    assert response.json()["remaining_today"] == 14
    assert response.json()["cached"] is False
    outbound = calls[0]
    assert outbound.url.host == "generativelanguage.googleapis.com"
    assert outbound.url.path.endswith("/gemini-3.5-flash-lite:generateContent")
    assert outbound.headers["x-goog-api-key"] == "mock-provider-key"
    body = json.loads(outbound.content)
    assert body["generationConfig"]["responseMimeType"] == "application/json"
    assert body["generationConfig"]["thinkingConfig"] == {"thinkingLevel": "minimal"}
    assert "English" in body["systemInstruction"]["parts"][0]["text"]
    sent_facts = json.loads(body["contents"][0]["parts"][0]["text"])
    assert set(sent_facts) == set(GamePlanResponse.model_fields)
    assert "coach_pro" not in outbound.content.decode()

    swapped_order = {
        **DRAFT,
        "lang": "en",
        "blue_picks": DRAFT["blue_picks"][::-1],
        "red_picks": DRAFT["red_picks"][::-1],
    }
    cached = pro.post(COACH_URL, json=swapped_order).json()
    assert cached["cached"] is True and cached["remaining_today"] == 14
    assert duo.post(COACH_URL, json=swapped_order).json()["remaining_today"] == 15
    assert free.post(COACH_URL, json=swapped_order).status_code == 403
    assert len(calls) == 1


def test_coach_cooldown_caps_timeout_and_fallback(coach_setup, monkeypatch):
    db, clock, calls, mock = coach_setup
    a_id, a = _account_client(db, "coach_a")
    b_id, b = _account_client(db, "coach_b")
    for user_id in (a_id, b_id):
        _set_pass(db, user_id, "pro", clock.now + 86400)

    mock.timeout = True
    timeout = a.post(COACH_URL, json=DRAFT)
    assert timeout.status_code == 503
    assert timeout.json()["detail"]["code"] == "provider_timeout"
    assert timeout.json()["detail"]["remaining_today"] == 14
    assert a.post("/draft/game-plan", json=DRAFT).status_code == 200
    cooldown = a.post(COACH_URL, json=DRAFT)
    assert cooldown.status_code == 429 and cooldown.headers["Retry-After"] == "20"
    assert cooldown.json()["detail"]["code"] == "cooldown"
    assert len(calls) == 1

    mock.timeout = False
    clock.now += 20
    retry = a.post(COACH_URL, json=DRAFT)
    assert retry.status_code == 200 and retry.json()["remaining_today"] == 13
    monkeypatch.setattr(config, "coach_brief_global_daily_cap", 2)
    cap = b.post(COACH_URL, json={**DRAFT, "perspective": "red"})
    assert cap.status_code == 503 and cap.json()["detail"]["code"] == "global_limit"
    assert b.post(COACH_URL, json=DRAFT).json()["cached"] is True
    assert len(calls) == 2


def test_coach_daily_user_limit_and_expired_cache_leases(coach_setup):
    db, clock, calls, _ = coach_setup
    user_id, client = _account_client(db, "coach_quota")
    now = clock.now
    _set_pass(db, user_id, "pro", now + 86400)
    # Seed an existing day's usage through the same atomic reservation path.
    start = now // 86400 * 86400 + 60
    for i in range(15):
        reservation = db.reserve_coach_brief(user_id, f"key-{i}", 15, 500, start + i * 20)
        assert reservation.status == "reserved"
    clock.now = start + 14 * 20
    capped = client.post(COACH_URL, json=DRAFT)
    assert capped.status_code == 429
    assert capped.json()["detail"]["code"] == "user_limit"
    assert capped.json()["detail"]["remaining_today"] == 0
    assert capped.json()["detail"]["reset_at"] == (clock.now // 86400 + 1) * 86400
    assert calls == []

    next_day = (clock.now // 86400 + 1) * 86400 + 20
    recovered = db.reserve_coach_brief(user_id, "key-0", 15, 500, next_day)
    assert recovered.status == "reserved"
    db.finish_coach_brief("key-0", start, json.dumps(MOCK_BRIEF))
    assert db.reserve_coach_brief(user_id, "key-0", 15, 500, next_day).status == "in_progress"


def test_coach_cache_lease_serializes_across_workers(tmp_path):
    first = UserDatabase(tmp_path / "coach_workers.db")
    a = first.register_user("coach_worker_a", "worker-password")
    b = first.register_user("coach_worker_b", "worker-password")
    second = UserDatabase(first.db_path)
    now = int(time.time()) // 86400 * 86400 + 120
    with ThreadPoolExecutor(max_workers=2) as pool:
        future_a = pool.submit(first.reserve_coach_brief, a.id, "same-draft", 15, 1, now)
        future_b = pool.submit(second.reserve_coach_brief, b.id, "same-draft", 15, 1, now)
    assert {future_a.result().status, future_b.result().status} == {"reserved", "in_progress"}
    assert first.reserve_coach_brief(b.id, "different-draft", 15, 1, now + 20).status == "global_limit"
