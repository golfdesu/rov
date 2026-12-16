"""Inbox, pass reminders, the game plan and coach-brief quotas on the Rust server.

The coach brief route itself (provider calls, cooldown, caps, timeouts, trimming, midnight refunds) needs a
settable clock and a provider stand-in, so it is tested in server/rov-server/tests/coach.rs. Macro scoring and
the knowledge file are checked in server/rov-core/tests/game_plan_rules.rs.
"""

import json
import sqlite3
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

from tests.rust_backend import RustDb, fresh_ip

LANES = ["DS_Lane", "Jungle", "Mid", "Dragon_Lane", "Roam"]
PRICE_SATANG = {("pro", 7): 1900, ("pro", 30): 5900, ("pro", 90): 13900, ("duo", 30): 10900, ("duo", 90): 25900}
PRICE_SATANG |= {("team_pro", 30): 23900, ("team_pro", 90): 56900}
COACH_BRIEF_CACHE_TTL_SECONDS = 30 * 86400
MOCK_BRIEF = {
    "headline": "Fight around your timing",
    "win_condition": "Use your favorable lane to gain space.",
    "early_game": "Push the wave before moving into river.",
    "mid_late_game": "Group when key abilities are ready.",
    "teamfight_plan": "Watch for threats to your backline.",
    "counter_items": "Consider anti-heal.",
}


def _account_client(rust_backend, db, name: str):
    user = db.register_user(name, "test-password")
    client = rust_backend.client(cookies={"rov_session": db.create_session(user.id, None)}, headers=fresh_ip())
    return user.id, client


def _set_pass(db, user_id: int, tier: str, expires_at: int) -> None:
    with db.connect() as conn:
        conn.execute(
            """
            INSERT INTO billing_passes (user_id, tier, expires_at) VALUES (?, ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET tier = excluded.tier, expires_at = excluded.expires_at
            """,
            (user_id, tier, expires_at),
        )


def test_inbox_broadcasts_private_replies_and_read_state(rust_backend):
    owner, _ = rust_backend("inbox.db", admin_usernames="inbox_owner")
    owner.headers.update(fresh_ip())
    member, other, guest = (rust_backend.client(headers=fresh_ip()) for _ in range(3))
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
    assert read_feed["messages"][0]["is_broadcast"] is False
    assert read_feed["messages"][1]["is_broadcast"] is True


def test_inbox_announcement_delete_and_pre_signup_unread_cap(rust_backend):
    owner, db = rust_backend("inbox_ann.db", admin_usernames="ann_owner")
    owner.headers.update(fresh_ip())
    member, late_user, guest = (rust_backend.client(headers=fresh_ip()) for _ in range(3))
    assert (
        owner.post("/auth/register", json={"username": "ann_owner", "password": "inbox-test-password"}).status_code
        < 300
    )
    assert (
        member.post("/auth/register", json={"username": "ann_member", "password": "inbox-test-password"}).status_code
        < 300
    )

    first = owner.post(
        "/admin/inbox/messages", json={"title": "Patch 1", "body": "Older note", "category": "update"}
    ).json()
    second = owner.post(
        "/admin/inbox/messages", json={"title": "Patch 2", "body": "Latest note", "category": "promo"}
    ).json()

    # Existing member sees both broadcasts as unread.
    member_feed = member.get("/inbox").json()
    assert len(member_feed["messages"]) == 2
    assert member_feed["unread_count"] == 2
    assert all(m["is_broadcast"] for m in member_feed["messages"])

    # Guest sees both announcements but only 1 unread badge.
    guest_feed = guest.get("/inbox").json()
    assert len(guest_feed["messages"]) == 2
    assert guest_feed["unread_count"] == 1
    assert guest_feed["messages"][0]["is_read"] is False and guest_feed["messages"][1]["is_read"] is True

    # A user who signs up after announcements sees both pinned announcements, but unread_count is capped at 1.
    assert (
        late_user.post("/auth/register", json={"username": "ann_late", "password": "inbox-test-password"}).status_code
        < 300
    )
    late_id = late_user.get("/auth/me").json()["user"]["id"]
    with db.connect() as conn:
        conn.execute("UPDATE users SET created_at = ? WHERE id = ?", (int(time.time()) + 10, late_id))
    late_feed = late_user.get("/inbox").json()
    assert [m["id"] for m in late_feed["messages"]] == [second["id"], first["id"]]
    assert late_feed["unread_count"] == 1
    assert late_feed["messages"][0]["is_read"] is False and late_feed["messages"][1]["is_read"] is True

    # Non-admin cannot delete; admin can delete an announcement and it disappears from everyone's inbox.
    assert member.delete(f"/admin/inbox/messages/{first['id']}").status_code == 404
    assert owner.delete(f"/admin/inbox/messages/{first['id']}").status_code == 200
    assert owner.delete(f"/admin/inbox/messages/{first['id']}").status_code == 404
    assert [m["id"] for m in member.get("/inbox").json()["messages"]] == [second["id"]]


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


def test_game_plan_is_deterministic_and_flips_roles_from_final_picks(shared_backend):
    client, _ = shared_backend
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


def test_game_plan_validation_keeps_legacy_bans_and_handles_lane_conflicts(shared_backend):
    client, _ = shared_backend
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


def test_game_plan_assigns_flex_picks_to_open_lanes_and_preserves_manual_picks(shared_backend):
    client, _ = shared_backend
    payload = {
        **DRAFT,
        "blue_picks": ["Airi", "Yena", "Krixi", "Violet", "Lumburr"],
        "pick_lanes": {hero: DRAFT["pick_lanes"][hero] for hero in DRAFT["red_picks"]},
    }
    # Airi and Yena both play DS_Lane first.
    inferred = client.post("/draft/game-plan", json=payload)
    assert inferred.status_code == 200, inferred.text
    assert {row["lane"]: row["ally"] for row in inferred.json()["lanes"]} == {
        "DS_Lane": "Yena",
        "Jungle": "Airi",
        "Mid": "Krixi",
        "Dragon_Lane": "Violet",
        "Roam": "Lumburr",
    }
    reversed_picks = {**payload, "blue_picks": payload["blue_picks"][::-1]}
    assert client.post("/draft/game-plan", json=reversed_picks).json() == inferred.json()

    manual = client.post(
        "/draft/game-plan", json={**payload, "pick_lanes": {**payload["pick_lanes"], "Airi": "DS_Lane"}}
    )
    assert manual.status_code == 200, manual.text
    assert [row["ally"] for row in manual.json()["lanes"]] == ["Airi", "Yena", "Krixi", "Violet", "Lumburr"]


def test_early_macro_calls_flip_for_a_late_jungle_matchup(shared_backend):
    blue_picks = ["Airi", "Ryoma", "Krixi", "Violet", "Ormarr"]
    red_picks = ["Maloch", "Zill", "Aleister", "Hayate", "Helen"]
    payload = {
        "blue_picks": blue_picks,
        "red_picks": red_picks,
        "pick_lanes": dict(zip(blue_picks + red_picks, LANES * 2, strict=True)),
        "lang": "en",
    }
    client, _ = shared_backend
    expected_kinds = ["mid_prio", "river_control", "jungle_invade", "first_objective"]
    for side, expected in (("blue", "advantage"), ("red", "caution")):
        result = client.post("/draft/game-plan", json={**payload, "perspective": side})
        assert result.status_code == 200, result.text
        calls = result.json()["early_macro"]
        assert [call["kind"] for call in calls] == expected_kinds
        for call in calls:
            assert call["status"] in {"advantage", "caution", "even"}
            assert call["headline"] and call["detail"]
            assert call["heroes"] and set(call["heroes"]) <= set(blue_picks + red_picks)
        assert all(call["status"] == expected for call in calls if call["kind"] in {"river_control", "jungle_invade"})
        assert calls[1]["heroes"] == (["Krixi", "Ryoma", "Ormarr"] if side == "blue" else ["Aleister", "Zill", "Helen"])

    conflicting = {**payload, "pick_lanes": {**payload["pick_lanes"], "Airi": "Mid"}}
    result = client.post("/draft/game-plan", json=conflicting)
    assert result.status_code == 200, result.text
    assert all(
        call["status"] == "caution" and "unclear lane" in call["detail"] for call in result.json()["early_macro"]
    )


def test_game_plan_avoids_false_sustain_alerts_and_includes_mid_late_macro(shared_backend):
    client, _ = shared_backend
    blue_picks = ["Yena", "Aoi", "Ignis", "Valhein", "Rouie"]
    red_picks = ["Florentino", "Nakroth", "Krixi", "Hayate", "Thane"]
    lanes = dict(zip(blue_picks + red_picks, LANES * 2, strict=True))
    res = client.post(
        "/draft/game-plan",
        json={
            "blue_picks": blue_picks,
            "red_picks": red_picks,
            "pick_lanes": lanes,
            "perspective": "blue",
            "lang": "en",
        },
    )
    assert res.status_code == 200, res.text
    plan = res.json()
    assert plan["enemy_archetype"] != "hyper_sustain"
    anti_heal = next((a["heroes"] for a in plan["alerts"] if a["kind"] == "anti_heal"), [])
    assert anti_heal == ["Florentino"]
    mid_late = plan["mid_late_macro"]
    assert [c["kind"] for c in mid_late] == ["split_push", "objective_setup", "global_pressure"]
    for call in mid_late:
        assert call["status"] in {"advantage", "caution", "even"}
        assert call["headline"] and call["detail"]
    global_call = mid_late[2]
    assert global_call["status"] == "advantage"
    assert "Rouie" in global_call["heroes"] and "Rouie" in global_call["detail"]

    healer_res = client.post(
        "/draft/game-plan",
        json={
            "blue_picks": blue_picks,
            "red_picks": ["Florentino", "Nakroth", "Krixi", "Hayate", "Helen"],
            "pick_lanes": dict(
                zip(blue_picks + ["Florentino", "Nakroth", "Krixi", "Hayate", "Helen"], LANES * 2, strict=True)
            ),
            "perspective": "blue",
            "lang": "en",
        },
    )
    assert healer_res.status_code == 200, healer_res.text
    healer_plan = healer_res.json()
    assert healer_plan["enemy_archetype"] == "hyper_sustain"
    healer_anti_heal = next((a["heroes"] for a in healer_plan["alerts"] if a["kind"] == "anti_heal"), [])
    assert set(healer_anti_heal) == {"Florentino", "Helen"}


def test_macro_knowledge_powers_playbooks_buff_calls_and_patch_timers(shared_backend):
    client, _ = shared_backend
    blue_picks = ["Airi", "Ryoma", "Krixi", "Valhein", "Rouie"]
    red_picks = ["Maloch", "Nakroth", "Veera", "Hayate", "Alice"]
    lanes = dict(zip(blue_picks + red_picks, LANES * 2, strict=True))

    en_plan = client.post(
        "/draft/game-plan",
        json={
            "blue_picks": blue_picks,
            "red_picks": red_picks,
            "pick_lanes": lanes,
            "perspective": "blue",
            "lang": "en",
        },
    ).json()
    assert any(
        set(combo["heroes"]) == {"Rouie", "Valhein"} and combo.get("note") and "Rouie" in combo["note"]
        for combo in en_plan["combos"]
    )
    invade_en = next(call for call in en_plan["early_macro"] if call["kind"] == "jungle_invade")
    assert invade_en["status"] == "advantage" and "Blue" in invade_en["detail"]
    first_obj_en = next(call for call in en_plan["early_macro"] if call["kind"] == "first_objective")
    assert "2:00" in first_obj_en["detail"]
    caution_bp = ["Ryoma", "Ormarr", "Dirak", "Valhein", "TeeMee"]
    caution_rp = ["Marja", "Murad", "Lauriel", "Hayate", "Alice"]
    caution_lanes = dict(zip(caution_bp + caution_rp, LANES * 2, strict=True))
    caution_th = client.post(
        "/draft/game-plan",
        json={
            "blue_picks": caution_bp,
            "red_picks": caution_rp,
            "pick_lanes": caution_lanes,
            "perspective": "red",
            "lang": "th",
        },
    ).json()
    caution_obj = next(call for call in caution_th["early_macro"] if call["kind"] == "first_objective")
    assert caution_obj["status"] == "caution"
    assert "4:00" in caution_obj["detail"] and "3:00" not in caution_obj["detail"]
    late_obj_en = next(call for call in en_plan["mid_late_macro"] if call["kind"] == "objective_setup")
    assert "8:00" in late_obj_en["detail"]

    red_th_plan = client.post(
        "/draft/game-plan",
        json={
            "blue_picks": blue_picks,
            "red_picks": red_picks,
            "pick_lanes": lanes,
            "perspective": "red",
            "lang": "th",
        },
    ).json()
    invade_th = next(call for call in red_th_plan["early_macro"] if call["kind"] == "jungle_invade")
    assert invade_th["status"] == "caution" and "บัฟฟ้า" in invade_th["detail"]


def test_lane_tempo_and_macro_calls_flip_with_perspective(shared_backend):
    client, _ = shared_backend
    blue_picks = ["Ryoma", "Keera", "Lorion", "Capheny", "TeeMee"]
    red_picks = ["Marja", "Billow", "Rouie", "Hayate", "Toro"]
    lanes = dict(zip(blue_picks + red_picks, LANES * 2, strict=True))
    blue_plan = client.post(
        "/draft/game-plan",
        json={"blue_picks": blue_picks, "red_picks": red_picks, "pick_lanes": lanes, "perspective": "blue"},
    ).json()
    red_plan = client.post(
        "/draft/game-plan",
        json={"blue_picks": blue_picks, "red_picks": red_picks, "pick_lanes": lanes, "perspective": "red"},
    ).json()

    edge_flip = {"strong": "weak", "weak": "strong", "even": "even", "unassigned": "unassigned"}
    assert [edge_flip[row["edge"]] for row in blue_plan["lanes"]] == [row["edge"] for row in red_plan["lanes"]]
    adv_flip = {"ally": "enemy", "enemy": "ally", "even": "even"}
    assert [adv_flip[t["advantage"]] for t in blue_plan["tempo"]] == [t["advantage"] for t in red_plan["tempo"]]
    macro_flip = {"advantage": "caution", "caution": "advantage", "even": "even"}
    for call_key in ("early_macro", "mid_late_macro"):
        assert [macro_flip[c["status"]] for c in blue_plan[call_key]] == [c["status"] for c in red_plan[call_key]]

    # Eland'orr in Dragon Lane surfaces Roar early-trade & Dragon burn call while preserving symmetry.
    el_blue = ["Ryoma", "Ormarr", "Dirak", "Eland'orr", "Aya"]
    el_red = ["Marja", "Murad", "Lauriel", "Yorn", "Alice"]
    el_lanes = dict(zip(el_blue + el_red, LANES * 2, strict=True))
    el_ally = client.post(
        "/draft/game-plan",
        json={"blue_picks": el_blue, "red_picks": el_red, "pick_lanes": el_lanes, "perspective": "blue", "lang": "th"},
    ).json()
    el_enemy = client.post(
        "/draft/game-plan",
        json={"blue_picks": el_blue, "red_picks": el_red, "pick_lanes": el_lanes, "perspective": "red", "lang": "en"},
    ).json()
    el_ally_obj = next(call for call in el_ally["early_macro"] if call["kind"] == "first_objective")
    el_enemy_obj = next(call for call in el_enemy["early_macro"] if call["kind"] == "first_objective")
    assert "Eland'orr" in el_ally_obj["detail"] and "หัวร้อน" in el_ally_obj["detail"]
    assert "Eland'orr" in el_enemy_obj["detail"] and "Roar" in el_enemy_obj["detail"]
    assert macro_flip[el_ally_obj["status"]] == el_enemy_obj["status"]


def test_billing_settlement_sends_one_private_notice(rust_backend):
    _, db = rust_backend("billing-inbox.db")
    buyer_id, buyer = _account_client(rust_backend, db, "inbox_buyer")
    closed_id, other = _account_client(rust_backend, db, "inbox_other_buyer")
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
    assert rust_backend.client(headers=fresh_ip()).get("/inbox").json()["messages"] == []


def test_invite_notifies_once_per_active_invite_and_can_be_resent(rust_backend):
    _, db = rust_backend("invite-inbox.db")
    owner_id, owner = _account_client(rust_backend, db, "inbox_team_owner")
    invitee_id, invitee = _account_client(rust_backend, db, "inbox_invitee")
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
    assert invitee.get("/inbox").json() == {"messages": [], "unread_count": 0}
    db.invite_team_member(owner_id, "inbox_invitee")
    resent = invitee.get("/inbox").json()["messages"]
    assert len(resent) == 1 and resent[0]["id"] != messages[0]["id"]
    with db.connect() as conn:
        conn.execute("UPDATE team_invites SET expires_at = ? WHERE user_id = ?", (int(time.time()) - 1, invitee_id))
    assert invitee.get("/inbox").json()["messages"] == []

    db.invite_team_member(owner_id, "inbox_invitee")
    db.respond_to_team_invite(invitee_id, owner_id, True)
    assert len(invitee.get("/inbox").json()["messages"]) == 1


def test_expiry_reminder_window_promo_and_deduplication(rust_backend):
    _, db = rust_backend("expiry-inbox.db")
    paid_id, paid = _account_client(rust_backend, db, "inbox_expiring")
    promo_id, promo = _account_client(rust_backend, db, "inbox_promo")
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


def test_paid_pass_reminder_shows_real_usage_prices_and_renewal_rule(rust_backend):

    # The text says "after it expires" (a pass cannot be renewed early). If that rule changes, update the text.
    _, db = rust_backend("paid-expiry-inbox.db")
    real_now = int(time.time())

    def reminder(name: str, tier: str, days: int, games: dict[int, int]) -> dict:
        user_id, client = _account_client(rust_backend, db, name)
        amount = PRICE_SATANG[(tier, days)]
        order = db.reserve_billing_order(user_id, tier, days, amount, "http://localhost:3000")
        db.settle_billing_order(order["id"], f"cs_{name}", amount, f"pi_{name}")
        expires_at = real_now + 2 * 86400
        with db.connect() as conn:
            conn.execute(
                "UPDATE billing_passes SET expires_at = ?, paid_until = ? WHERE user_id = ?",
                (expires_at, expires_at, user_id),
            )
            for days_ago, count in games.items():
                day = datetime.fromtimestamp(real_now - days_ago * 86400, timezone(timedelta(hours=7)))
                conn.execute(
                    "INSERT INTO user_usage_daily (user_id, usage_date, last_seen_at, rank_game_count) "
                    "VALUES (?, ?, ?, ?)",
                    (user_id, day.strftime("%Y-%m-%d"), real_now, count),
                )
        found = [m for m in client.get("/inbox").json()["messages"] if "expires soon" in m["title"]]
        assert len(found) == 1
        return found[0]

    active = reminder("weekly_active", "pro", 7, {0: 5, 6: 7, 7: 90})
    assert active["title_th"] == "Pro ของคุณใกล้หมดอายุ"
    for part in ("คุณใช้หน้าแรงค์ไป 12 เกม", "หลังหมดอายุ ต่อได้ที่หน้าแพ็กเกจ", "30 วัน 59 บาท", "วันละไม่เกิน 2 บาท", "7 วัน 19 บาท"):
        assert part in active["body_th"]
    for part in (
        "for 12 games",
        "after it expires",
        "30 days cost 59 baht",
        "at most 2 baht a day",
        "7 days cost 19 baht",
    ):
        assert part in active["body"]
    quiet = reminder("weekly_quiet", "pro", 7, {0: 2})
    assert "เกม" not in quiet["body_th"] and "59 บาท" in quiet["body_th"]
    monthly = reminder("monthly_buyer", "pro", 30, {0: 9})
    assert "บาท" not in monthly["body_th"] and "หลังหมดอายุ" in monthly["body_th"]
    assert reminder("business_buyer", "team_pro", 90, {})["title"] == "Your Business pass expires soon"


def test_team_member_gets_one_expiry_reminder_for_owners_pass(rust_backend):
    _, db = rust_backend("team-expiry-inbox.db")
    owner_id, _ = _account_client(rust_backend, db, "inbox_pass_owner")
    member_id, member = _account_client(rust_backend, db, "inbox_pass_member")
    now = int(time.time())
    _set_pass(db, owner_id, "duo", now + 5 * 86400)
    db.invite_team_member(owner_id, "inbox_pass_member")
    db.respond_to_team_invite(member_id, owner_id, True)
    assert [m["category"] for m in member.get("/inbox").json()["messages"]] == ["direct"]

    _set_pass(db, owner_id, "duo", now + 3600)
    _set_pass(db, member_id, "pro", now + 5 * 86400)
    assert [m["category"] for m in member.get("/inbox").json()["messages"]] == ["direct"]
    _set_pass(db, member_id, "pro", now - 1)
    for _ in range(3):
        reminders = [m for m in member.get("/inbox").json()["messages"] if m["category"] == "billing"]
        assert len(reminders) == 1
        assert "Duo access via @inbox_pass_owner" in reminders[0]["body"]
        assert "สิทธิ์ทีม Duo จาก @inbox_pass_owner" in reminders[0]["body_th"]


def test_inbox_migration_preserves_existing_messages(tmp_path):
    path = tmp_path / "inbox-migration.db"
    db = RustDb(path)
    db.create_inbox_message(created_by_user_id=None, category="update", title="Existing", body="Message")
    db.close()
    conn = sqlite3.connect(path)
    with conn:
        conn.execute("DROP INDEX idx_inbox_dedupe")
        for column in ("dedupe_key", "title_th", "body_th"):
            conn.execute(f"ALTER TABLE inbox_messages DROP COLUMN {column}")
    conn.close()
    reopened = RustDb(path)
    assert reopened.get_inbox_messages(None)["messages"][0]["title"] == "Existing"
    with reopened.connect() as conn:
        columns = {row["name"] for row in conn.execute("PRAGMA table_info(inbox_messages)")}
    assert {"dedupe_key", "title_th", "body_th"} <= columns


def test_coach_quota_windows_reset_at_midnight_bangkok_and_keep_cooldown(tmp_path):
    db = RustDb(tmp_path / "bangkok-quota.db")
    first = db.register_user("bangkok_first", "worker-password")
    second = db.register_user("bangkok_second", "worker-password")
    midnight = int(datetime(2026, 12, 1, 17, tzinfo=timezone.utc).timestamp())

    last = db.reserve_coach_brief(first.id, "before-midnight", 1, 1, midnight - 5)
    assert last.status == "reserved" and last.reset_at == midnight and last.remaining == 0
    assert tuple(db.get_coach_brief_quota(first.id, 1, midnight)) == (1, midnight + 86400)
    cooldown = db.reserve_coach_brief(first.id, "after-midnight", 1, 1, midnight)
    assert cooldown.status == "cooldown" and cooldown.retry_after == 15
    assert db.reserve_coach_brief(second.id, "second-user", 1, 1, midnight).status == "reserved"


def test_coach_cache_lease_serializes_across_workers(tmp_path):
    first = RustDb(tmp_path / "coach_workers.db")
    a = first.register_user("coach_worker_a", "worker-password")
    b = first.register_user("coach_worker_b", "worker-password")
    second = RustDb(first.path)
    now = int(time.time()) // 86400 * 86400 + 120
    with ThreadPoolExecutor(max_workers=2) as pool:
        future_a = pool.submit(first.reserve_coach_brief, a.id, "same-draft", 15, 1, now)
        future_b = pool.submit(second.reserve_coach_brief, b.id, "same-draft", 15, 1, now)
    assert {future_a.result().status, future_b.result().status} == {"reserved", "in_progress"}
    assert first.reserve_coach_brief(b.id, "different-draft", 15, 1, now + 20).status == "global_limit"


def test_coach_cache_prunes_expired_rows_at_most_hourly(tmp_path):
    db = RustDb(tmp_path / "coach-cache.db")
    user = db.register_user("coach_cache_owner", "worker-password")
    now = int(time.time())
    cutoff = now - COACH_BRIEF_CACHE_TTL_SECONDS
    with db.connect() as conn:
        conn.executemany(
            "INSERT INTO coach_brief_cache (cache_key, brief_json, reserved_at) VALUES (?, ?, ?)",
            [
                (key, json.dumps(MOCK_BRIEF), cutoff + skew)
                for key, skew in (("expired", -1), ("retry", 5), ("aging", 10))
            ],
        )

    assert db.reserve_coach_brief(user.id, "retry", 15, 500, now).status == "cached"
    retry = db.reserve_coach_brief(user.id, "retry", 15, 500, now + 20)
    assert retry.status == "reserved" and retry.reserved_at == now + 20
    db.finish_coach_brief("retry", now + 20, json.dumps(MOCK_BRIEF))
    with db.connect() as conn:
        assert {row[0] for row in conn.execute("SELECT cache_key FROM coach_brief_cache")} == {"retry", "aging"}

    assert db.reserve_coach_brief(user.id, "retry", 15, 500, now + 3600).status == "cached"
    with db.connect() as conn:
        assert {row[0] for row in conn.execute("SELECT cache_key FROM coach_brief_cache")} == {"retry"}
