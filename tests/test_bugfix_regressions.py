"""Regression tests for backend validation, billing pass precedence, telemetry races, and tombstones."""

from __future__ import annotations

import os
import subprocess
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from pydantic import ValidationError

from src.backend.billing import HeroPoolUpsertRequest, PromoClaimRequest
from src.backend.db import UserDatabase
from src.backend.schemas import (
    MAX_EPOCH_MS,
    CombatBuildRequest,
    CombatBuildsSyncSchema,
    DraftSessionStateSchema,
    PracticeHistorySyncSchema,
    RankedPoolSyncSchema,
)


def _create_user(db: UserDatabase, username: str) -> int:
    user = db.register_user(username, "secret1234")
    return user.id


def test_sync_schemas_reject_updated_at_above_max_epoch_ms() -> None:
    huge = 9223372036854775807
    with pytest.raises(ValidationError):
        DraftSessionStateSchema(updatedAt=huge)
    with pytest.raises(ValidationError):
        CombatBuildsSyncSchema(updatedAt=huge)
    with pytest.raises(ValidationError):
        PracticeHistorySyncSchema(updatedAt=huge)
    with pytest.raises(ValidationError):
        PracticeHistorySyncSchema(clearedAt=huge)
    with pytest.raises(ValidationError):
        RankedPoolSyncSchema(updated_at=huge)


def test_combat_and_billing_input_bounds_reject_nan_and_oversized() -> None:
    with pytest.raises(ValidationError):
        CombatBuildRequest(hero="Yena", skill_charges={"Skill 3": float("nan")})
    with pytest.raises(ValidationError):
        CombatBuildRequest(hero="Yena", arcana={"Onslaught": -1})
    with pytest.raises(ValidationError):
        CombatBuildRequest(hero="Yena", skill_levels={"Skill 1": 11})
    with pytest.raises(ValidationError):
        CombatBuildRequest(hero="Yena", skill_hits={"Skill 1": 0})
    with pytest.raises(ValidationError):
        HeroPoolUpsertRequest(team_name="Team", lanes={"Mid": ["x" * 65]})
    with pytest.raises(ValidationError):
        PromoClaimRequest(expected_username="a")

    ok_state = DraftSessionStateSchema(updatedAt=MAX_EPOCH_MS)
    assert ok_state.updatedAt == MAX_EPOCH_MS


def test_draft_session_retains_explicit_undo_lane_overrides() -> None:
    history = [
        {"stepIndex": 5, "bluePicks": ["Violet"]},
        {"stepIndex": 5, "bluePicks": ["Violet"], "pickLanes": {}},
        {"stepIndex": 5, "bluePicks": ["Violet"], "pickLanes": {"Violet": "Mid"}},
    ]
    saved = DraftSessionStateSchema(history=history).model_dump_json()
    restored = DraftSessionStateSchema.model_validate_json(saved)
    assert [entry.pickLanes for entry in restored.history] == [None, {}, {"Violet": "Mid"}]


def test_fmt_epoch_handles_extreme_timestamps_in_admin_users_report(tmp_path: Path) -> None:
    db = UserDatabase(tmp_path / "app.db")
    uid = _create_user(db, "extreme_ts_user")
    db.save_user_draft_state(uid, {"stepIndex": 0}, updated_at=9223372036854775807)

    report = db.get_admin_users_report()
    row = next(item for item in report["users"] if item["username"] == "extreme_ts_user")
    assert row["last_draft_save_th"] is None


def test_claim_promo_source_and_team_pass_precedence(tmp_path: Path) -> None:
    db = UserDatabase(tmp_path / "app.db")
    now = int(time.time())
    owner_id = _create_user(db, "team_owner")
    member_id = _create_user(db, "pro_member")

    # Member claims Free Pro promo first -> returned dict must include source="promo_free"
    promo_res = db.claim_free_pro_promo(member_id, now + 86400)
    assert promo_res["tier"] == "pro"
    assert promo_res["source"] == "promo_free"

    # Owner gets active team_pro pass and invites member
    with db._connect() as conn:
        conn.execute(
            "INSERT INTO billing_passes(user_id, tier, expires_at) VALUES (?, 'team_pro', ?)",
            (owner_id, now + 86400 * 30),
        )
        conn.execute(
            "INSERT INTO team_memberships(owner_id, user_id, tier) VALUES (?, ?, 'team_pro')",
            (owner_id, member_id),
        )

    active_pass, _orders, snap_status, _promo = db.get_billing_snapshot(member_id, None)
    auth_status = db.user_pass_status(member_id)

    assert active_pass is not None
    assert active_pass["tier"] == "team_pro"
    assert active_pass["is_owner"] == 0
    assert snap_status is not None and snap_status[:2] == ("team_pro", "team_member")
    assert auth_status is not None and auth_status[:2] == ("team_pro", "team_member")

    # Owner still preserves paid/manual source rather than being misclassified as team_member
    owner_status = db.user_pass_status(owner_id)
    assert owner_status is not None and owner_status[:2] == ("team_pro", "manual")


def test_pass_source_uses_current_promo_after_paid_pass_expires(tmp_path: Path) -> None:
    db = UserDatabase(tmp_path / "app.db")
    uid = _create_user(db, "returning_pro")
    order = db.reserve_billing_order(uid, "pro", 30, 5900, "http://localhost:8000")
    db.settle_billing_order(order["id"], "cs_test_expired_pass", 5900, "pi_test_expired_pass")
    with db._connect() as conn:
        conn.execute("UPDATE billing_passes SET expires_at = ? WHERE user_id = ?", (int(time.time()) - 1, uid))

    expiry = int(time.time()) + 86400
    db.claim_free_pro_promo(uid, expiry)
    expected = ("pro", "promo_free", expiry)
    assert db.get_auth_user_context(uid, expiry, True)["pass_status"] == expected
    assert db.get_billing_snapshot(uid, expiry)[2] == expected

    # A later purchase must not inherit the earlier promo source.
    with db._connect() as conn:
        conn.execute("UPDATE billing_passes SET expires_at = ? WHERE user_id = ?", (int(time.time()) - 1, uid))
    order = db.reserve_billing_order(uid, "pro", 30, 5900, "http://localhost:8000")
    db.settle_billing_order(order["id"], "cs_test_current_pass", 5900, "pi_test_current_pass")
    renewed = db.user_pass_status(uid)
    assert renewed is not None and renewed[:2] == ("pro", "paid") and renewed[2] > expiry
    assert db.get_auth_user_context(uid, expiry, True)["pass_status"] == renewed
    assert db.get_billing_snapshot(uid, expiry)[2] == renewed


def test_closed_uncreated_checkout_does_not_accept_new_session(tmp_path: Path) -> None:
    db = UserDatabase(tmp_path / "app.db")
    uid = _create_user(db, "checkout_cancelled")
    order = db.reserve_billing_order(uid, "pro", 30, 5900, "http://localhost:8000")
    assert db.close_uncreated_billing_order(order["id"])
    with pytest.raises(ValueError, match="checkout_closed"):
        db.attach_billing_session(order["id"], "cs_test_closed")
    closed = db.get_billing_order(uid, order["id"])
    assert closed is not None and closed["status"] == "closed" and closed["stripe_session_id"] is None


def test_predict_before_visit_preserves_first_seen_and_device_count(tmp_path: Path) -> None:
    db = UserDatabase(tmp_path / "app.db")
    cid = "guest_client_123456"

    # Simulate an earlier visit on 2026-11-20
    db.record_daily_visit(client_id=cid, user_id=None, device_type="mobile", visit_date_override="2026-11-20")

    # On a later day, predict telemetry runs before visit telemetry
    db.record_predict_telemetry(user_id=None, client_id=cid, elapsed_ms=12, use_lookahead=False)
    today_str = db.record_daily_visit(client_id=cid, user_id=None, device_type="mobile")

    with db._connect() as conn:
        visit = conn.execute(
            "SELECT first_seen_date, device_type FROM daily_visits WHERE client_id = ? AND visit_date = ?",
            (cid, today_str),
        ).fetchone()
        dev_cnt = conn.execute(
            "SELECT count FROM site_events_daily WHERE event_date = ? AND metric_key = 'device_mobile'",
            (today_str,),
        ).fetchone()

    assert visit is not None
    assert visit["first_seen_date"] == "2026-11-20"
    assert visit["device_type"] == "mobile"
    assert dev_cnt is not None and int(dev_cnt["count"]) == 1


def test_clear_practice_history_tombstone_is_monotonic(tmp_path: Path) -> None:
    db = UserDatabase(tmp_path / "app.db")
    uid = _create_user(db, "clock_skew_user")
    future_client_ts = int(time.time() * 1000) + 3_600_000  # 1 hour ahead

    db.save_user_practice_history(
        uid,
        {
            "entries": [
                {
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
            ],
            "updatedAt": future_client_ts,
        },
        updated_at=future_client_ts,
    )

    tomb = db.clear_user_practice_history(uid)
    assert tomb > future_client_ts
    stored = db.get_user_practice_history(uid)
    assert stored is not None
    assert stored["updatedAt"] == tomb
    assert stored["clearedAt"] == tomb
    assert stored["entries"] == []


def test_compute_markov_retention_matches_reference_implementation() -> None:
    from datetime import date, timedelta

    from src.backend.analytics import _compute_markov_retention

    client_dates = {
        "c_d0_only": {"2026-11-27"},
        "c_retained_streak": {"2026-11-20", "2026-11-21", "2026-11-22", "2026-11-25"},
        "c_resurrect": {"2026-11-18", "2026-11-22", "2026-11-27"},
        "c_same_day": {"2026-11-24"},
    }
    first_seen = {cid: min(days) for cid, days in client_dates.items()}
    today_dt = date(2026, 11, 27)

    got = _compute_markov_retention(client_dates, "2026-11-27")

    # Brute-force reference calculation
    new_stay = new_leave = ret_stay = ret_leave = dorm_res = dorm_stay = 0
    for cid, days in client_dates.items():
        fs = date.fromisoformat(first_seen[cid])
        age = (today_dt - fs).days
        for off in range(age):
            d_cur = (fs + timedelta(days=off)).isoformat()
            d_next = (fs + timedelta(days=off + 1)).isoformat()
            cur_a, next_a = d_cur in days, d_next in days
            if off == 0:
                if next_a:
                    new_stay += 1
                else:
                    new_leave += 1
            elif cur_a:
                if next_a:
                    ret_stay += 1
                else:
                    ret_leave += 1
            else:
                if next_a:
                    dorm_res += 1
                else:
                    dorm_stay += 1

    assert got["transitions"]["new_sample"] == new_stay + new_leave
    assert got["transitions"]["retained_sample"] == ret_stay + ret_leave
    assert got["transitions"]["dormant_sample"] == dorm_res + dorm_stay
    assert got["survival_curve"][0]["eligible"] == 4
    assert got["survival_curve"][3]["survived"] == 2


def test_combat_stasis_blocks_skill_casts_and_rune_recommender_works() -> None:
    from src.backend.combat_calculator import Build, CombatEngine, simulate_duel

    engine = CombatEngine()
    stats_a = engine.build_stats(Build(hero="Arum", level=4))
    stats_b = engine.build_stats(Build(hero="Toro", level=15))
    skills_a = engine.skill_damage(stats_a, stats_b, Build(hero="Arum", level=4))
    skills_b = engine.skill_damage(stats_b, stats_a, Build(hero="Toro", level=15))

    # Ultimate puts Arum in self-stasis at t=0. Skill 1 becomes ready at t=1.0 with cooldown=99s:
    # if Skill 1 mistakenly cast during self-stasis it would deal 0 dmg and burn its 99s CD.
    test_skills_a = []
    for sk in skills_a:
        copy = dict(sk)
        if sk["slot"] == "Ultimate":
            copy["cooldown"] = 99.0
            test_skills_a.append(copy)
        elif sk["slot"] == "Skill 1":
            copy["ready"] = 1.0
            copy["cooldown"] = 99.0
            copy["raw_damage"] = 500.0
            test_skills_a.append(copy)

    skill1_name = next(sk["name"] for sk in test_skills_a if sk["slot"] == "Skill 1")
    sim = simulate_duel(
        (stats_a, test_skills_a, engine.basic_attack(stats_a, stats_b), []),
        (stats_b, skills_b, engine.basic_attack(stats_b, stats_a), []),
    )
    assert sim["a"]["damage_breakdown"].get(skill1_name, 0) > 0

    rec = engine.recommend_matchup_runes("Florentino", "Omen", level=1)
    assert "recommended_preset" in rec
    assert rec["recommended_preset"]["name"]
    assert len(rec["recommended_preset"]["runes"]) >= 1


def test_coach_brief_rate_limit_cache_fast_path_and_cancel_cleanup(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import asyncio
    import json

    from fastapi import Request
    from fastapi.testclient import TestClient

    from src.backend import api, game_plan
    from src.backend.config import config
    from src.backend.db import SESSION_COOKIE_NAME
    from src.backend.schemas import GamePlanRequest

    monkeypatch.setattr(config.paths, "app_db_path", tmp_path / "coach_reg.db")
    monkeypatch.setattr(config, "gemini_api_key", "mock-provider-key")
    monkeypatch.setattr(config, "gemini_model", "gemini-3.5-flash-lite")

    db = api.get_user_db()
    user = db.register_user("coach_reg_pro", "secret1234")
    now = int(time.time())
    with db._connect() as conn:
        conn.execute(
            "INSERT INTO billing_passes (user_id, tier, expires_at) VALUES (?, 'pro', ?)", (user.id, now + 86400)
        )
    token = db.create_session(user.id)

    draft_payload = {
        "blue_picks": ["Florentino", "Nakroth", "Liliana", "Stuart", "Thane"],
        "red_picks": ["Omen", "Aoi", "Krixi", "Capheny", "Lumburr"],
        "blue_bans": ["Aya", "Zip", "Dolia", "Helen"],
        "red_bans": ["Murad", "Tulen", "Hayate", "Kaine"],
        "perspective": "blue",
        "lang": "th",
    }

    # 1. Verify reserve_coach_brief cache hit fast path skips BEGIN IMMEDIATE when cleanup is not due.
    t0 = now - 60
    assert db.reserve_coach_brief(user.id, "cached-key", 15, 500, t0).status == "reserved"
    db.finish_coach_brief("cached-key", t0, json.dumps({"headline": "ok"}))
    db._coach_cache_cleanup_after = t0 + 1000
    statements: list[str] = []
    orig_connect = db._connect

    def traced_connect():
        ctx = orig_connect()
        conn = ctx.__enter__()
        conn.set_trace_callback(statements.append)

        class Wrapper:
            def __enter__(self):
                return conn

            def __exit__(self, *args):
                conn.set_trace_callback(None)
                return ctx.__exit__(*args)

        return Wrapper()

    monkeypatch.setattr(db, "_connect", traced_connect)
    fast = db.reserve_coach_brief(user.id, "cached-key", 15, 500, t0 + 1)
    assert fast.status == "cached"
    assert not any("BEGIN IMMEDIATE" in sql for sql in statements)
    monkeypatch.setattr(db, "_connect", orig_connect)

    # 2. Verify cancellation while awaiting provider releases the coach_brief_cache lease cleanly.
    async def cancelled_provider(*_args, **_kwargs):
        raise asyncio.CancelledError

    monkeypatch.setattr(api, "generate_coach_brief", cancelled_provider)
    scope = {
        "type": "http",
        "method": "POST",
        "path": "/draft/coach-brief",
        "headers": [],
        "client": ("10.0.0.1", 12345),
    }
    with pytest.raises(asyncio.CancelledError):
        asyncio.run(api.get_coach_brief(GamePlanRequest(**draft_payload), Request(scope), user, None))
    with db._connect() as conn:
        pending_leases = conn.execute("SELECT COUNT(*) FROM coach_brief_cache WHERE brief_json IS NULL").fetchone()[0]
    assert pending_leases == 0

    # 3. Verify POST /draft/coach-brief enforces _game_plan_rate_limiter -> 429.
    monkeypatch.setattr(api._game_plan_rate_limiter, "check_and_record", lambda _ip: False)
    client = TestClient(api.app)
    client.cookies.set(SESSION_COOKIE_NAME, token)
    res = client.post("/draft/coach-brief", json=draft_payload, headers={"Origin": "http://localhost:8000"})
    assert res.status_code == 429
    assert game_plan is not None


# --- Ranked Helper Pro gating & matchup tips (2026-12-08) ---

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


@pytest.fixture
def ranked_client(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient

    from src.backend import api
    from src.backend.db import SESSION_COOKIE_NAME, RateLimiter

    monkeypatch.setattr(api.config, "env", "development")
    monkeypatch.setattr(api.config, "stripe_secret_key", "sk_test_fixture")
    monkeypatch.setattr(api.config, "stripe_webhook_secret", "whsec_fixture")
    monkeypatch.setattr(api.config.paths, "app_db_path", tmp_path / "ranked.db")
    monkeypatch.setattr(api, "_predict_rate_limiter", RateLimiter(max_attempts=100))
    db = api.get_user_db()
    user = db.register_user("ranked_free_user", "test-password")
    with TestClient(api.app, base_url="http://localhost:8000") as client:
        client.cookies.set(SESSION_COOKIE_NAME, db.create_session(user.id))
        yield client, api


def _is_locked(rec: dict) -> bool:
    return rec["hero_name"].startswith("__PRO_LOCKED_")


def test_ranked_free_tier_hides_promote_only_within_allowance(ranked_client) -> None:
    from src.backend.schemas import RankedPredictRequest

    client, api = ranked_client
    assert api.config.billing_enabled
    allowance = api.FREE_RANK_HIDE_ALLOWANCE
    assert allowance == 2
    full = [r.hero_name for r in api.predictor.predict_ranked(RankedPredictRequest(**_RANKED_PAYLOAD)).recommendations]
    base = client.post("/predict/ranked", json=_RANKED_PAYLOAD).json()["recommendations"]
    assert [rec["hero_name"] for rec in base[:3]] == full[:3]
    assert all(_is_locked(rec) for rec in base[3:])

    def visible(hidden: list[str]) -> list[str]:
        recs = client.post("/predict/ranked", json={**_RANKED_PAYLOAD, "excluded_heroes": hidden}).json()
        return [rec["hero_name"] for rec in recs["recommendations"] if not _is_locked(rec)]

    # Hides within the allowance promote the next picks, so free users still see 3.
    # Hiding a hero scores the rest again, so the order comes from the ranking without them.
    for hidden in (full[:1], full[:2]):
        ranking = api.predictor.predict_ranked(RankedPredictRequest(**{**_RANKED_PAYLOAD, "excluded_heroes": hidden}))
        assert visible(hidden) == [r.hero_name for r in ranking.recommendations[:3]]
    # Further hides never reveal anything beyond the allowance window (the picks shown after two hides).
    allowed = api.predictor.predict_ranked(RankedPredictRequest(**{**_RANKED_PAYLOAD, "excluded_heroes": full[:2]}))
    allowed_top3 = {r.hero_name for r in allowed.recommendations[:3]}
    for hidden in (full[:3], full[:5]):
        assert set(visible(hidden)) == allowed_top3 - set(hidden)


def test_ranked_unlocks_everything_when_billing_disabled_or_admin(ranked_client, monkeypatch) -> None:
    client, api = ranked_client
    monkeypatch.setattr(api.config, "admin_usernames", ("ranked_free_user",))
    recs = client.post("/predict/ranked", json=_RANKED_PAYLOAD).json()["recommendations"]
    assert not any(_is_locked(rec) for rec in recs)

    monkeypatch.setattr(api.config, "admin_usernames", ())
    monkeypatch.setattr(api.config, "stripe_secret_key", "")
    assert not api.config.billing_enabled
    client.cookies.clear()
    recs = client.post("/predict/ranked", json=_RANKED_PAYLOAD).json()["recommendations"]
    assert not any(_is_locked(rec) for rec in recs)


def test_ranked_free_tier_comfort_pool_cannot_reveal_locked_picks(ranked_client) -> None:
    """A free 'comfort pool' covering the whole lane must not surface the locked #4+ picks."""
    from src.backend.schemas import RankedPredictRequest

    client, api = ranked_client
    limit = api.FREE_RANKED_POOL_LANE_LIMIT
    assert limit == 5
    full = [
        r.hero_name
        for r in api.predictor.predict_ranked(RankedPredictRequest(**{**_RANKED_PAYLOAD, "top_k": 12})).recommendations
    ]
    lane_pool = [name for name in full[3:] + sorted(api.predictor.hero_names) if name not in full[:3]]
    lane_pool = list(dict.fromkeys(lane_pool))[:60]
    for mode in ("only", "boost"):
        recs = client.post(
            "/predict/ranked", json={**_RANKED_PAYLOAD, "pool_heroes": lane_pool, "pool_mode": mode}
        ).json()["recommendations"]
        visible = {rec["hero_name"] for rec in recs if not _is_locked(rec)}
        # Only the first FREE_RANKED_POOL_LANE_LIMIT pool heroes may influence a free answer.
        assert visible <= set(full[:3]) | set(lane_pool[:limit]), mode
        assert not visible & set(lane_pool[limit:]), mode


def test_ranked_comfort_pool_free_uses_5_per_lane_and_pro_uses_10(ranked_client, monkeypatch) -> None:
    from src.backend.schemas import RANKED_POOL_LANE_LIMIT, RankedPredictRequest

    client, api = ranked_client
    full = [
        r.hero_name
        for r in api.predictor.predict_ranked(RankedPredictRequest(**{**_RANKED_PAYLOAD, "top_k": 12})).recommendations
    ]
    pool = full[2 : 2 + RANKED_POOL_LANE_LIMIT]  # 10 lane-fit heroes, all outside the free top 2
    payload = {**_RANKED_PAYLOAD, "pool_heroes": pool, "pool_mode": "only", "top_k": 12}

    def names(resp_json: dict) -> list[str]:
        return [rec["hero_name"] for rec in resp_json["recommendations"] if not _is_locked(rec)]

    free_expected = api.predictor.predict_ranked(
        RankedPredictRequest(**{**payload, "pool_heroes": pool[: api.FREE_RANKED_POOL_LANE_LIMIT]})
    )
    free = names(client.post("/predict/ranked", json=payload).json())
    assert free == [r.hero_name for r in free_expected.recommendations[:3]]
    assert set(free) <= set(pool[: api.FREE_RANKED_POOL_LANE_LIMIT])

    monkeypatch.setattr(api.config, "admin_usernames", ("ranked_free_user",))
    pro_expected = api.predictor.predict_ranked(RankedPredictRequest(**payload))
    pro = names(client.post("/predict/ranked", json=payload).json())
    assert pro == [r.hero_name for r in pro_expected.recommendations]
    assert set(pro) & set(pool[api.FREE_RANKED_POOL_LANE_LIMIT :])  # Pro picks 6-10 count


def test_auth_me_reports_admin_as_paid_like_predict_ranked(ranked_client, monkeypatch) -> None:
    client, api = ranked_client
    assert client.get("/auth/me").json()["user"]["is_paid"] is False
    monkeypatch.setattr(api.config, "admin_usernames", ("ranked_free_user",))
    assert client.get("/auth/me").json()["user"]["is_paid"] is True


def test_ranked_matchups_do_not_depend_on_enemy_entry_order() -> None:
    """The ranked cache ignores enemy order, so the focus opponent and matchup list must too."""
    from src.backend import api
    from src.backend.schemas import RankedPredictRequest

    base = {**_RANKED_PAYLOAD, "enemy_picks": ["Valhein", "Bonnie"], "enemy_pick_lanes": {}}
    first = api.predictor._ranked_scorer.predict(RankedPredictRequest(**base))
    swapped = api.predictor._ranked_scorer.predict(
        RankedPredictRequest(**{**base, "enemy_picks": ["Bonnie", "Valhein"]})
    )
    assert first == swapped


def test_ranked_pool_rejects_stale_writes(ranked_client) -> None:
    """An old tab (or old bundle without base_updated_at) must not overwrite a newer pool."""
    client, _api = ranked_client
    first = client.put("/draft/ranked-pool", json={"position": "Mid", "mode": "boost", "lanes": {"Mid": ["Krixi"]}})
    assert first.status_code == 200
    v1 = first.json()["updated_at"]
    newer = client.put(
        "/draft/ranked-pool",
        json={"position": "Mid", "mode": "boost", "lanes": {"Mid": ["Krixi", "Liliana"]}, "base_updated_at": v1},
    )
    assert newer.status_code == 200
    v2 = newer.json()["updated_at"]
    assert v2 > v1 > 10**12  # strictly increasing milliseconds

    for stale in ({"base_updated_at": v1}, {}):
        resp = client.put(
            "/draft/ranked-pool", json={"position": "Mid", "mode": "boost", "lanes": {"Mid": ["Krixi"]}, **stale}
        )
        assert resp.status_code == 409
        detail = resp.json()["detail"]
        assert detail["code"] == "stale_ranked_pool"
        assert detail["current"]["lanes"]["Mid"] == ["Krixi", "Liliana"]
        assert detail["current"]["updated_at"] == v2
    assert client.get("/draft/ranked-pool").json()["lanes"]["Mid"] == ["Krixi", "Liliana"]


def test_ranked_matchup_tips_resolve_enemy_name_aliases() -> None:
    from src.backend import api
    from src.backend.schemas import RankedPredictRequest

    canonical = api.predictor.predict_ranked(RankedPredictRequest(**_RANKED_PAYLOAD))
    aliased = api.predictor.predict_ranked(
        RankedPredictRequest(**{**_RANKED_PAYLOAD, "enemy_picks": ["bonnie"], "enemy_pick_lanes": {"bonnie": "Mid"}})
    )
    assert any(rec.power_curve is not None for rec in canonical.recommendations)
    assert [rec.power_curve for rec in aliased.recommendations] == [
        rec.power_curve for rec in canonical.recommendations
    ]


def test_mechanical_matchup_index_reloads_when_csv_changes(tmp_path, monkeypatch) -> None:
    from src.backend import ranked_assistant

    monkeypatch.setattr(ranked_assistant.config.paths, "data_dir", tmp_path)
    monkeypatch.setattr(ranked_assistant, "_matchup_index_cache", None)
    header = "hero,opponent,margin_lv4,margin_lv10,margin_lv15,same_main_lane\n"
    csv_path = tmp_path / "mechanical_matchups_130x130.csv"

    margins, flips = ranked_assistant._load_mechanical_matchup_index()
    assert margins == {} and flips == {}

    csv_path.write_text(header + "Alpha,Beta,0.1,0.2,0.3,true\n", encoding="utf-8")
    margins, _ = ranked_assistant._load_mechanical_matchup_index()
    assert margins[("Alpha", "Beta")] == (0.1, 0.2, 0.3, True)

    csv_path.write_text(header + "Alpha,Beta,-0.5,0.0,0.5,false\nAlpha,Gamma,0,0,0,false\n", encoding="utf-8")
    margins, _ = ranked_assistant._load_mechanical_matchup_index()
    assert margins[("Alpha", "Beta")] == (-0.5, 0.0, 0.5, False)
    assert ("Alpha", "Gamma") in margins


def _age_account(db: UserDatabase, user_id: int, days: int = 60) -> None:
    with db._connect() as conn:
        conn.execute("UPDATE users SET created_at = ? WHERE id = ?", (int(time.time()) - days * 86400, user_id))
        conn.execute("DELETE FROM auth_sessions WHERE user_id = ?", (user_id,))


def test_full_server_prune_keeps_accounts_with_passes_promos_or_pools(tmp_path: Path) -> None:
    db = UserDatabase(tmp_path / "prune.db", max_users=6)
    stale = _create_user(db, "stale_user")
    kept = {name: _create_user(db, name) for name in ("pass_user", "promo_user", "ranked_user", "pool_user")}
    now = int(time.time())
    with db._connect() as conn:
        conn.execute(
            "INSERT INTO billing_passes (user_id, tier, expires_at) VALUES (?, 'pro', ?)",
            (kept["pass_user"], now + 86400),
        )
        conn.execute(
            "INSERT INTO promo_claims (user_id, promo_key, claimed_at) VALUES (?, 'free_pro_1', ?)",
            (kept["promo_user"], now),
        )
        conn.execute(
            'INSERT INTO user_ranked_pools (user_id, lanes_json, updated_at) VALUES (?, \'{"Jungle": ["Keera"]}\', 1)',
            (kept["ranked_user"],),
        )
        conn.execute(
            """
            INSERT INTO hero_pools (owner_id, scope, tier, team_name, normalized_name, lanes_json, updated_at)
            VALUES (?, 'personal', '', 'Team', 'team', '{}', 1)
            """,
            (kept["pool_user"],),
        )
    for user_id in (stale, *kept.values()):
        _age_account(db, user_id)
    _create_user(db, "fills_the_cap")
    _create_user(db, "signup_after_cap")  # triggers the prune

    with db._connect() as conn:
        remaining = {int(r[0]) for r in conn.execute("SELECT id FROM users").fetchall()}
    assert stale not in remaining
    assert set(kept.values()) <= remaining


def test_settlement_never_fails_when_a_higher_pass_appears_after_checkout(tmp_path: Path) -> None:
    db = UserDatabase(tmp_path / "settle.db")
    user_id = _create_user(db, "paying_user")
    order = db.reserve_billing_order(user_id, "pro", 30, 5900, "http://localhost:3000")
    granted_until = int(time.time()) + 3 * 86400
    with db._connect() as conn:  # an owner grants Business by hand while PromptPay is pending
        conn.execute(
            "INSERT INTO billing_passes (user_id, tier, expires_at) VALUES (?, 'team_pro', ?)",
            (user_id, granted_until),
        )

    db.settle_billing_order(order["id"], "cs_test_late", 5900, "pi_late")

    active, orders = db.billing_summary(user_id)
    paid = next(o for o in orders if o["id"] == order["id"])
    assert paid["status"] == "paid"
    assert active["tier"] == "team_pro"
    assert active["expires_at"] == paid["paid_at"] + 30 * 86400  # at least what was paid for


def test_user_game_counters_are_capped_per_day(tmp_path: Path) -> None:
    from src.backend.db import USER_DAILY_PRACTICE_COMPLETE_CAP, USER_DAILY_RANK_GAME_CAP

    db = UserDatabase(tmp_path / "usage.db")
    user_id = _create_user(db, "counter_user")
    for _ in range(80):
        db.record_user_usage(user_id, practice_complete_delta=50, rank_game_delta=50)
    with db._connect() as conn:
        row = conn.execute(
            "SELECT practice_complete_count, rank_game_count FROM user_usage_daily WHERE user_id = ?", (user_id,)
        ).fetchone()
    assert row["practice_complete_count"] == USER_DAILY_PRACTICE_COMPLETE_CAP
    assert row["rank_game_count"] == USER_DAILY_RANK_GAME_CAP


def test_page_visits_count_each_member_on_a_shared_browser_and_migrate(tmp_path: Path) -> None:
    import sqlite3

    path = tmp_path / "pages.db"
    db = UserDatabase(path)
    first, second = _create_user(db, "first_member"), _create_user(db, "second_member")
    # Rebuild the table in its pre-migration shape with one legacy row, then reopen to migrate it.
    with db._connect() as conn:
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
        conn.execute(
            "INSERT INTO page_visits_daily VALUES ('legacy-client', '2026-12-01', 'rank', ?)",
            (first,),
        )
    db = UserDatabase(path)
    for user_id in (first, second, None, first):
        db.record_page_visit(client_id="shared-browser", user_id=user_id, page="rank")

    conn = sqlite3.connect(path)
    rows = conn.execute(
        "SELECT client_id, user_id, user_key FROM page_visits_daily ORDER BY client_id, user_key"
    ).fetchall()
    conn.close()
    assert ("legacy-client", first, first) in rows
    shared = [r for r in rows if r[0] == "shared-browser"]
    assert sorted(r[2] for r in shared) == [0, first, second]
    report = db.get_admin_growth_report()
    rank = next(p for p in report["pages_7d"]["pages"] if p["page"] == "rank")
    assert rank["members"] == 2 and rank["clients"] == 1


def test_growth_report_leaves_out_browsers_admins_signed_in_on(tmp_path: Path) -> None:
    db = UserDatabase(tmp_path / "growth.db")
    owner = _create_user(db, "owner_admin")
    member = _create_user(db, "regular_member")
    db.record_daily_visit(client_id="owner-browser", user_id=owner, device_type="desktop")
    db.record_daily_visit(client_id="owner-phone", user_id=None, device_type="mobile")
    db.record_page_visit(client_id="owner-phone", user_id=owner, page="rank")
    db.record_daily_visit(client_id="member-browser", user_id=member, device_type="desktop")
    db.record_daily_visit(client_id="guest-browser", user_id=None, device_type="mobile")

    report = db.get_admin_growth_report(frozenset({"owner_admin"}))

    assert report["trend"][-1]["dau"] == 2
    assert report["funnel"]["visitor_clients"] == 2
    assert all(p["clients"] == 0 for p in report["pages_7d"]["pages"] if p["page"] == "rank")


def test_page_visits_migration_failure_restores_the_original_table(tmp_path: Path) -> None:
    import sqlite3

    path = tmp_path / "failed_migration.db"
    UserDatabase(path).ensure_schema()
    conn = sqlite3.connect(path)
    conn.execute("DROP TABLE page_visits_daily")
    # Legacy shape without NOT NULL, holding a row the new table rejects: the copy step fails mid-migration.
    conn.execute("CREATE TABLE page_visits_daily (client_id TEXT, visit_date TEXT, page TEXT, user_id INTEGER)")
    conn.execute("INSERT INTO page_visits_daily VALUES ('kept-client', '2026-12-01', 'rank', NULL)")
    conn.execute("INSERT INTO page_visits_daily VALUES ('bad-client', '2026-12-01', NULL, NULL)")
    conn.commit()
    conn.close()

    with pytest.raises(sqlite3.IntegrityError):
        UserDatabase(path).ensure_schema()

    conn = sqlite3.connect(path)
    cols = [r[1] for r in conn.execute("PRAGMA table_info(page_visits_daily)").fetchall()]
    tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall()}
    count = conn.execute("SELECT COUNT(*) FROM page_visits_daily").fetchone()[0]
    conn.close()
    assert "user_key" not in cols
    assert "page_visits_daily_previous" not in tables
    assert count == 2


def test_growth_report_reads_legacy_second_ranked_pool_stamps(tmp_path: Path) -> None:
    db = UserDatabase(tmp_path / "pool_stamps.db")
    legacy, current, stale = (_create_user(db, name) for name in ("legacy_secs", "current_ms", "stale_secs"))
    now = int(time.time())
    with db._connect() as conn:
        for user_id, stamp in ((legacy, now - 86400), (current, (now - 86400) * 1000), (stale, now - 30 * 86400)):
            conn.execute(
                "INSERT INTO user_ranked_pools (user_id, lanes_json, updated_at) VALUES (?, ?, ?)",
                (user_id, '{"Mid": ["Tulen"]}', stamp),
            )
    ranked = db.get_admin_growth_report()["ranked"]
    assert ranked["pool_users"] == 3
    assert ranked["pool_users_updated_7d"] == 2


def test_telemetry_events_from_admins_and_their_browsers_are_dropped(tmp_path: Path, monkeypatch) -> None:
    from fastapi.testclient import TestClient

    import src.backend.api as api

    db = UserDatabase(tmp_path / "admin_events.db")
    monkeypatch.setattr(api, "get_user_db", lambda: db)
    monkeypatch.setattr(api.config, "admin_usernames", ("owner_admin",))
    api._admin_client_cache.clear()
    owner = _create_user(db, "owner_admin")
    db.record_daily_visit(client_id="owner-phone-01", user_id=owner, device_type="mobile")

    client = TestClient(api.app, base_url="http://localhost:8000")
    events = {"rank_game_started": 1}
    assert client.post("/telemetry/event", json={"events": events, "client_id": "owner-phone-01"}).status_code == 200
    assert client.post("/telemetry/event", json={"events": events, "client_id": "guest-browser-01"}).status_code == 200

    with db._connect() as conn:
        row = conn.execute("SELECT SUM(count) FROM site_events_daily WHERE metric_key = 'rank_game_started'").fetchone()
    assert row[0] == 1  # only the guest browser's event is counted
    api._admin_client_cache.clear()


def test_checkout_retry_after_a_lost_stripe_reply_starts_a_new_order(tmp_path: Path, monkeypatch) -> None:
    """A late retry changes `expires_at`, so Stripe refuses the old key for good: the order must not stay stuck."""
    from types import SimpleNamespace

    import stripe

    from src.backend import billing

    db = UserDatabase(tmp_path / "checkout_retry.db")
    user_id = _create_user(db, "late_payer")
    params_by_key: dict[str, dict] = {}

    class Sessions:
        replies_lost = 1

        def create(self, params, options):
            key = options["idempotency_key"]
            if params_by_key.setdefault(key, params) != params:
                raise stripe.IdempotencyError("Keys can only be used with the same parameters", http_status=400)
            if self.replies_lost:
                self.replies_lost -= 1
                raise stripe.APIConnectionError("reply lost")
            return SimpleNamespace(id="cs_test_new", status="open")

    client = SimpleNamespace(v1=SimpleNamespace(checkout=SimpleNamespace(sessions=Sessions())))
    started = int(time.time())

    def attempt(minutes: int):
        monkeypatch.setattr(billing, "time", SimpleNamespace(time=lambda: started + minutes * 60))
        order = db.reserve_billing_order(user_id, "pro", 30, 5900, "http://localhost:3000")
        return order["id"], lambda: billing.checkout_session(client, db, order)

    first_id, checkout = attempt(0)
    with pytest.raises(stripe.APIConnectionError):
        checkout()
    retry_id, checkout = attempt(40)
    assert retry_id == first_id  # a lost reply keeps the order, so a quick retry reuses the same session
    with pytest.raises(stripe.IdempotencyError):
        checkout()
    assert db.get_billing_order(user_id, first_id)["status"] == "closed"
    new_id, checkout = attempt(41)
    assert new_id != first_id
    assert checkout().id == "cs_test_new"


@pytest.mark.parametrize("provider", ["google", "discord"])
def test_oauth_callback_rejects_non_ascii_state_and_cookie_without_a_server_error(monkeypatch, provider: str) -> None:
    from fastapi.testclient import TestClient

    import src.backend.api as api
    from src.backend.routes.auth import _sign_oauth_state

    for name in ("google", "discord"):
        monkeypatch.setattr(api.config, f"{name}_client_id", "fixture-client-id")
        monkeypatch.setattr(api.config, f"{name}_client_secret", "fixture-client-secret")
    signed = _sign_oauth_state(provider, {"provider": provider, "state": "abc", "exp": int(time.time()) + 600})
    for cookie, state in ((signed, "\u00e9"), ("abc.\u00e9", "abc"), ("\u00e9.abc", "abc")):
        client = TestClient(api.app, base_url="http://localhost:8000", raise_server_exceptions=False)
        response = client.get(
            f"/auth/{provider}/callback",
            params={"code": "x", "state": state},
            headers={"Cookie": f"{api._OAUTH_STATE_COOKIE_NAME}={cookie}".encode()},
            follow_redirects=False,
        )
        assert response.status_code == 302
        assert "invalid_state" in response.headers["location"]


def test_stale_draft_session_write_is_refused_and_returns_the_stored_version(tmp_path, monkeypatch) -> None:
    from fastapi.testclient import TestClient

    import src.backend.api as api

    monkeypatch.setattr(api, "_user_db", UserDatabase(tmp_path / "app.db"), raising=False)
    monkeypatch.setattr(api, "get_user_db", lambda: api._user_db)
    monkeypatch.setattr(api, "_auth_rate_limiter", api.RateLimiter(max_attempts=20, window_seconds=60))
    client = TestClient(api.app, base_url="http://localhost:8000")
    headers = {"Origin": "http://localhost:8000"}
    created = client.post("/auth/register", json={"username": "two_devices", "password": "secret1234"}, headers=headers)
    assert created.status_code == 201

    def save(hero: str, updated_at: int, **extra):
        body = {"blueBans": [hero], "updatedAt": updated_at, **extra}
        return client.put("/draft/session", json=body, headers=headers)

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
    assert client.delete("/draft/session", headers=headers).is_success
    assert save("Tulen", 8000, baseUpdatedAt=6500, sentVersions=[8000]).status_code == 409
    stored = client.get("/draft/session").json()
    assert stored["blueBans"] == []
    assert "sentVersions" not in stored
    assert save("Tulen", 9000, sentVersions=list(range(21))).status_code == 422


def test_stale_shared_hero_pool_save_is_refused(tmp_path) -> None:
    db = UserDatabase(tmp_path / "app.db")
    uid = _create_user(db, "pool_owner")
    first = db.upsert_hero_pool(uid, "personal", "Buriram", {"Mid": ["Liliana"]}, create_only=True)
    base = {"pool_id": first["id"], "base_updated_at": first["updated_at"]}
    second = db.upsert_hero_pool(uid, "personal", "Buriram", {"Mid": ["Liliana", "Tulen"]}, **base)
    assert second["updated_at"] > first["updated_at"]  # even when both saves land in the same second
    with pytest.raises(ValueError, match="stale_hero_pool"):
        db.upsert_hero_pool(uid, "personal", "Buriram", {"Mid": ["Yena"]}, **base)
    assert db.list_hero_pools(uid)["personal"][0]["lanes"]["Mid"] == ["Liliana", "Tulen"]
    # Bundles from before this field still save.
    db.upsert_hero_pool(uid, "personal", "Buriram", {"Mid": ["Yena"]}, pool_id=first["id"])
    assert db.list_hero_pools(uid)["personal"][0]["lanes"]["Mid"] == ["Yena"]


def test_validation_error_with_a_broken_character_is_a_422() -> None:
    from fastapi.testclient import TestClient

    from src.backend.api import app

    client = TestClient(app, raise_server_exceptions=False)
    body = b'{"mode": "pick", "side": "\\ud800", "phase": 1}'
    response = client.post("/predict", content=body, headers={"Content-Type": "application/json"})
    assert response.status_code == 422
    assert response.json()["detail"][0]["input"] == "?"


def _pay(db: UserDatabase, user_id: int, tier: str, days: int = 30) -> None:
    order = db.reserve_billing_order(user_id, tier, days, 5900, "http://localhost:3000")
    db.settle_billing_order(order["id"], f"cs_{order['id']}", 5900, f"pi_{order['id']}")


def _expire_pass(db: UserDatabase, user_id: int) -> None:
    with db._connect() as conn:
        conn.execute(
            "UPDATE billing_passes SET expires_at = ?, paid_until = ? WHERE user_id = ?",
            (int(time.time()) - 10, int(time.time()) - 10, user_id),
        )


def test_buying_a_group_pass_frees_the_old_seat_in_another_group(tmp_path) -> None:
    db = UserDatabase(tmp_path / "app.db")
    owner, member, friend = (_create_user(db, name) for name in ("duo_owner", "duo_member", "duo_friend"))
    _pay(db, owner, "duo")
    db.invite_team_member(owner, "duo_member")
    db.respond_to_team_invite(member, owner, True)
    _expire_pass(db, owner)
    _pay(db, member, "duo")
    _pay(db, owner, "duo")
    db.invite_team_member(owner, "duo_friend")  # raised team_full while the old seat was still held
    db.respond_to_team_invite(friend, owner, True)
    assert db.user_pass_status(friend)[:2] == ("duo", "team_member")
    assert db.user_pass_status(member)[:2] == ("duo", "paid")


def test_pass_source_follows_the_paid_period_not_old_orders(tmp_path) -> None:
    db = UserDatabase(tmp_path / "app.db")
    uid = _create_user(db, "former_buyer")
    _pay(db, uid, "pro")
    assert db.user_pass_status(uid)[1] == "paid"

    def admin_source() -> tuple[str, str]:
        stats = db.get_admin_stats()["billing"]["active_passes"]
        users = db.get_admin_users_report()["users"]
        return stats[0]["source"], users[0]["pass_source"]

    assert admin_source() == ("paid", "paid")
    _expire_pass(db, uid)
    with db._connect() as conn:  # a pass granted by hand after the paid one ran out
        conn.execute("UPDATE billing_passes SET expires_at = ? WHERE user_id = ?", (int(time.time()) + 86400, uid))
    assert db.user_pass_status(uid)[1] == "manual"
    assert admin_source() == ("manual", "manual")


def test_paid_until_is_filled_for_passes_from_before_the_column(tmp_path, monkeypatch) -> None:
    db = UserDatabase(tmp_path / "app.db")
    now, day = int(time.time()), 86400
    names = ("promo_then_paid", "upgraded", "only_promo", "by_hand", "lapsed")
    uid = {name: _create_user(db, name) for name in names}
    clock = [now]
    monkeypatch.setattr("src.backend.db.time.time", lambda: clock[0])
    promo_end = now - 5 * day
    clock[0] = now - 40 * day
    for name in ("promo_then_paid", "only_promo"):
        db.claim_free_pro_promo(uid[name], promo_end)
    _pay(db, uid["lapsed"], "pro", 30)
    clock[0] = now - 33 * day
    _pay(db, uid["promo_then_paid"], "duo", 30)  # alone this would have ended 3 days ago; the promo carries it on
    clock[0] = now - 20 * day
    _pay(db, uid["upgraded"], "pro", 30)
    _pay(db, uid["upgraded"], "duo", 30)
    clock[0] = now
    with db._connect() as conn:
        conn.execute("UPDATE billing_passes SET expires_at = ? WHERE user_id = ?", (now + day, uid["lapsed"]))
        conn.execute(
            "INSERT INTO billing_passes (user_id, tier, expires_at) VALUES (?, 'pro', ?)", (uid["by_hand"], now + day)
        )
        before = dict(conn.execute("SELECT user_id, paid_until FROM billing_passes").fetchall())
        conn.execute("ALTER TABLE billing_passes DROP COLUMN paid_until")
    upgraded = UserDatabase(tmp_path / "app.db")
    upgraded.ensure_schema()
    with upgraded._connect() as conn:
        assert dict(conn.execute("SELECT user_id, paid_until FROM billing_passes").fetchall()) == before
    sources = {name: (upgraded.user_pass_status(user_id) or (None, None))[1] for name, user_id in uid.items()}
    assert sources == {
        "promo_then_paid": "paid",
        "upgraded": "paid",
        "only_promo": None,
        "by_hand": "manual",
        "lapsed": "manual",
    }


def test_owner_accounts_are_left_out_of_every_admin_figure(tmp_path) -> None:
    db = UserDatabase(tmp_path / "app.db")
    owner, member = _create_user(db, "the_owner"), _create_user(db, "a_member")
    admins = ("The_Owner",)
    for uid, client in ((owner, "owner_browser"), (member, "member_browser")):
        db.record_daily_visit(client_id=client, user_id=uid)
        db.save_user_draft_state(uid, {"stepIndex": 1}, updated_at=1)
    with db._connect() as conn:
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


def test_demo_account_is_left_out_of_owner_reports_without_admin_rights(tmp_path, monkeypatch) -> None:
    import src.backend.api as api

    config = api.config
    monkeypatch.setattr(config, "admin_usernames", ("the_owner",))
    assert config.unreported_usernames == ("the_owner", "minidraft")
    assert not config.is_admin_username("MiniDraft")

    db = UserDatabase(tmp_path / "app.db")
    names = ("the_owner", "MiniDraft", "a_member")
    uid = {name: _create_user(db, name) for name in names}
    for name in names:
        _pay(db, uid[name], "pro", 7)
        db.record_daily_visit(client_id=f"{name}_browser", user_id=uid[name])

    stats = db.get_admin_stats(config.admin_usernames, config.test_usernames)
    billing = stats["billing"]
    assert stats["users"]["total"] == stats["retention"]["today_dau"] == 1
    assert (billing["active_total"], billing["active_paid_users"], billing["total_paid_orders"]) == (1, 1, 1)
    # The owner's own pass and order stay listed and marked; the demo account's are not listed at all.
    assert (billing["active_admin_passes"], billing["admin_test_orders"]) == (1, 1)
    for rows in (billing["active_passes"], billing["recent_orders"]):
        assert {row["username"].lower(): row["is_admin"] for row in rows} == {"a_member": False, "the_owner": True}

    monkeypatch.setattr(api, "get_user_db", lambda: db)
    from fastapi.testclient import TestClient

    from src.backend.db import AuthUser

    client = TestClient(api.app, base_url="http://localhost:8000")
    demo = AuthUser(id=uid["MiniDraft"], username="MiniDraft", display_name="MiniDraft", created_at=1)
    monkeypatch.setitem(api.app.dependency_overrides, api.get_optional_user, lambda: demo)
    for path in ("/admin/stats", "/admin/users", "/admin/growth", "/admin/analytics", "/admin/feedback"):
        assert client.get(path).status_code == 404

    owner = AuthUser(id=uid["the_owner"], username="the_owner", display_name="Owner", created_at=1)
    monkeypatch.setitem(api.app.dependency_overrides, api.get_optional_user, lambda: owner)
    monkeypatch.setattr("src.backend.routes.admin._fetch_cloudflare_stats", lambda: None)
    body = client.get("/admin/stats").json()
    assert (body["users"]["total"], len(body["billing"]["active_passes"])) == (1, 2)


def test_load_forecast_uses_only_the_last_seven_full_days(tmp_path) -> None:
    db = UserDatabase(tmp_path / "app.db")
    db.ensure_schema()
    today = datetime.now(timezone(timedelta(hours=7))).date()
    # A launch peak of 40 visitors a day, then 10 a day for a week, and an unfinished today.
    per_day = {**dict.fromkeys(range(8, 15), 40), **dict.fromkeys(range(1, 8), 10), 0: 1}
    with db._connect() as conn:
        for days_ago, visitors in per_day.items():
            day = (today - timedelta(days=days_ago)).isoformat()
            conn.executemany(
                "INSERT INTO daily_visits (client_id, visit_date, first_seen_date, created_at) VALUES (?, ?, ?, 1)",
                [(f"c{days_ago}_{n}", day, day) for n in range(visitors)],
            )
    forecast = db.get_admin_statistical_analytics()["load_forecast"]["dau_next_day"]
    assert forecast["observed_days"] == 7
    assert 9.5 <= forecast["expected_next_day"] <= 10.5


def test_win_back_list_skips_team_seats_and_payments_made_before_the_promo(tmp_path, monkeypatch) -> None:
    db = UserDatabase(tmp_path / "app.db")
    now, day = int(time.time()), 86400
    clock = [now - 60 * day]
    monkeypatch.setattr("src.backend.db.time.time", lambda: clock[0])
    names = ("seat_owner", "has_seat", "paid_before", "paid_after")
    uid = {name: _create_user(db, name) for name in names}
    _pay(db, uid["paid_before"], "pro", 7)
    clock[0] = now - 20 * day
    for name in names[1:]:
        db.claim_free_pro_promo(uid[name], now - 10 * day)
    clock[0] = now - 5 * day
    _pay(db, uid["paid_after"], "pro", 7)
    _pay(db, uid["seat_owner"], "duo", 30)
    db.invite_team_member(uid["seat_owner"], "has_seat")
    db.respond_to_team_invite(uid["has_seat"], uid["seat_owner"], True)
    clock[0] = now
    for name in names:
        db.record_daily_visit(client_id=f"browser_{name}", user_id=uid[name])
    report = db.get_admin_growth_report()["promo_expired"]
    flags = {u["username"]: (u["paid"], u["has_active_pass"]) for u in report["users"]}
    assert flags == {"has_seat": (False, True), "paid_before": (False, False), "paid_after": (True, True)}
    assert (report["converted_paid"], report["win_back_targets"]) == (1, 1)


def test_sample_analytics_order_does_not_change_between_server_starts() -> None:
    code = (
        "import hashlib, json; from src.backend.sample_analytics import get_sample_analytics as g; "
        "print(hashlib.sha256(json.dumps([g(), g(team=g()['teamNames'][0])]).encode()).hexdigest())"
    )
    digests = {
        subprocess.run(
            [sys.executable, "-c", code],
            env={**os.environ, "PYTHONHASHSEED": seed},
            cwd=Path(__file__).parents[1],
            capture_output=True,
            text=True,
            check=True,
        ).stdout
        for seed in ("1", "2", "3")
    }
    assert len(digests) == 1


def test_candidate_order_does_not_change_between_server_starts() -> None:
    code = (
        "from src.backend.predictor import RoVDraftPredictor; from tests.golden_scenarios import golden_requests; "
        "board = dict(golden_requests())['g1000_s9_nola'].model_copy(update={'top_k': 50}); "
        "print([x.hero_name for x in RoVDraftPredictor().predict(board).recommendations])"
    )
    orders = {
        subprocess.run(
            [sys.executable, "-c", code],
            env={**os.environ, "PYTHONHASHSEED": seed},
            cwd=Path(__file__).parents[1],
            capture_output=True,
            text=True,
            encoding="utf-8",
            check=True,
        ).stdout
        for seed in ("1", "2", "3")
    }
    assert len(orders) == 1


def test_demo_account_excluded_from_site_events_telemetry(tmp_path, monkeypatch) -> None:
    from fastapi.testclient import TestClient

    import src.backend.api as api
    from src.backend.db import AuthUser

    config = api.config
    monkeypatch.setattr(config, "admin_usernames", ("the_owner",))
    db = UserDatabase(tmp_path / "app.db")
    demo_id = _create_user(db, "MiniDraft")
    member_id = _create_user(db, "a_member")
    db.record_daily_visit(client_id="demo-browser", user_id=demo_id)
    monkeypatch.setattr(api, "get_user_db", lambda: db)

    client = TestClient(api.app, base_url="http://localhost:8000")
    demo = AuthUser(id=demo_id, username="MiniDraft", display_name="MiniDraft", created_at=1)
    monkeypatch.setitem(api.app.dependency_overrides, api.get_optional_user, lambda: demo)
    assert (
        client.post(
            "/telemetry/event",
            json={"client_id": "other-browser", "events": {"draft_started": 1}},
        ).status_code
        == 200
    )

    # Guest on a browser where @minidraft previously signed in is also excluded.
    monkeypatch.setitem(api.app.dependency_overrides, api.get_optional_user, lambda: None)
    assert (
        client.post(
            "/telemetry/event",
            json={"client_id": "demo-browser", "events": {"draft_started": 2}},
        ).status_code
        == 200
    )

    # Regular member is recorded normally.
    member = AuthUser(id=member_id, username="a_member", display_name="Member", created_at=1)
    monkeypatch.setitem(api.app.dependency_overrides, api.get_optional_user, lambda: member)
    assert (
        client.post(
            "/telemetry/event",
            json={"client_id": "member-browser", "events": {"draft_started": 1}},
        ).status_code
        == 200
    )

    with db._connect() as conn:
        total = conn.execute(
            "SELECT COALESCE(SUM(count), 0) FROM site_events_daily WHERE metric_key = 'draft_started'"
        ).fetchone()[0]
    assert int(total) == 1


def test_over_64bit_ids_return_422_not_500_on_sqlite_endpoints(tmp_path, monkeypatch) -> None:
    from fastapi.testclient import TestClient

    import src.backend.api as api
    from src.backend.db import AuthUser

    config = api.config
    monkeypatch.setattr(config, "admin_usernames", ("the_owner",))
    db = UserDatabase(tmp_path / "app.db")
    owner_id = _create_user(db, "the_owner")
    _pay(db, owner_id, "duo", 30)
    monkeypatch.setattr(api, "get_user_db", lambda: db)

    client = TestClient(api.app, base_url="http://localhost:8000")
    owner = AuthUser(id=owner_id, username="the_owner", display_name="Owner", created_at=1)
    monkeypatch.setitem(api.app.dependency_overrides, api.get_required_user, lambda: owner)
    monkeypatch.setitem(api.app.dependency_overrides, api.get_optional_user, lambda: owner)

    too_big = 2**63
    headers = {"Origin": "http://localhost:8000"}
    assert client.delete(f"/billing/team/history/{too_big}", headers=headers).status_code == 422
    assert client.post(f"/billing/team/remove/{too_big}", headers=headers).status_code == 422
    assert client.delete(f"/billing/hero-pools/{too_big}", headers=headers).status_code == 422
    assert client.delete(f"/admin/inbox/messages/{too_big}", headers=headers).status_code == 422
    assert (
        client.put(
            "/billing/hero-pools",
            json={"scope": "personal", "team_name": "Main", "lanes": {}, "pool_id": too_big},
            headers=headers,
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/billing/team/history",
            json={"owner_id": too_big, "tier": "duo", "source_id": "g1"},
            headers=headers,
        ).status_code
        == 422
    )


def test_settle_next_picks_unblocks_displaced_rank1_hero_for_rank2() -> None:
    import numpy as np

    from src.backend.predictor_common import TeamDraft
    from src.backend.predictor_forecast import ForecastMixin
    from src.backend.schemas import HeroRecommendation

    class _StubPredictor(ForecastMixin):
        def __init__(self) -> None:
            self.hero_names = ["HeroA", "HeroB", "HeroC"]
            self.hero_to_id = {h: i for i, h in enumerate(self.hero_names)}
            self.seen_ap: list[np.ndarray] = []

        def _choose_next_pick(
            self,
            team,
            sim_picks,
            rank,
            probs,
            win_probs,
            ap_row,
            ep_row,
            unavail_row,
            explicit_lanes=None,
        ):
            self.seen_ap.append(ap_row.copy())
            best_idx = int(np.argmax(np.where(unavail_row, -1.0, probs)))
            return HeroRecommendation(
                rank=rank,
                hero_name=self.hero_names[best_idx],
                probability_pct=round(float(probs[best_idx]) * 100, 2),
                predicted_win_rate_pct=50.0,
                primary_lane="DS_Lane",
                primary_role="Fighter",
                synergy_edge_pct=0.0,
                counter_edge_pct=0.0,
                capabilities=[],
            )

    stub = _StubPredictor()
    team = TeamDraft(side="blue", picks=[], opp_picks=[], bans=[], opp_bans=[])
    probs_r1 = np.array([0.7, 0.2, 0.1])
    # Rank 2 model pass assumed HeroA was picked at rank 1, so probs_r2[HeroA] == 0 and ap_r2[HeroA] == 1.
    probs_r2 = np.array([0.0, 0.6, 0.4])
    ap_r1 = np.array([0.0, 0.0, 0.0])
    ap_r2 = np.array([1.0, 0.0, 0.0])
    unavail_r1 = np.array([False, False, False])
    unavail_r2 = np.array([True, False, False])
    ep = np.zeros(3)
    win = np.full(3, 0.5)

    def _rec(rank: int, name: str) -> HeroRecommendation:
        return HeroRecommendation(
            rank=rank,
            hero_name=name,
            probability_pct=50.0,
            predicted_win_rate_pct=50.0,
            primary_lane="DS_Lane",
            primary_role="Fighter",
            synergy_edge_pct=0.0,
            counter_edge_pct=0.0,
            capabilities=[],
        )

    forecasts = {
        "blue_next_picks": [_rec(1, "HeroA"), _rec(2, "HeroB")],
        "red_next_picks": [],
    }
    pick_rows = {
        ("blue", 1): (team, probs_r1, win, ap_r1, ep, unavail_r1, None),
        ("blue", 2): (team, probs_r2, win, ap_r2, ep, unavail_r2, None),
    }
    # Override rank 1 to HeroB: rank 2 should now pick displaced HeroA and see ap_row=[0, 1, 0].
    stub._settle_next_picks(forecasts, pick_rows, first_side="blue", top_pick=_rec(1, "HeroB"))
    assert [r.hero_name for r in forecasts["blue_next_picks"]] == ["HeroB", "HeroA"]
    assert np.array_equal(stub.seen_ap[0], np.array([0.0, 1.0, 0.0]))


def test_tier_page_telemetry_recorded_and_reported_in_admin_growth(tmp_path: Path, monkeypatch) -> None:
    from fastapi.testclient import TestClient

    import src.backend.api as api

    monkeypatch.setattr(api.config, "admin_usernames", ("owner_admin",))
    db = UserDatabase(tmp_path / "tier_telemetry.db")
    monkeypatch.setattr(api, "get_user_db", lambda: db)
    _create_user(db, "owner_admin")
    client = TestClient(api.app, base_url="http://localhost:8000")

    res = client.post(
        "/telemetry/page",
        headers={"Origin": "http://localhost:8000"},
        json={"client_id": "client_tier_1234", "page": "tier"},
    )
    assert res.status_code == 200
    assert res.json()["recorded"] is True

    report = db.get_admin_growth_report()
    pages = {row["page"]: row for row in report["pages_7d"]["pages"]}
    assert pages["tier"]["clients"] == 1


def test_tier_list_sync_optimistic_lock_clock_skew_and_no_store(tmp_path: Path, monkeypatch) -> None:
    from fastapi.testclient import TestClient

    import src.backend.api as api
    from src.backend.db import DraftStateConflict

    db = UserDatabase(tmp_path / "tier_lock.db")
    uid = _create_user(db, "tier_subscriber")
    _pay(db, uid, "pro", 30)
    payload_v1 = {
        "lists": [
            {
                "id": "tl-1",
                "title": "V1",
                "subtitle": "",
                "rows": [{"id": "s", "label": "S", "color": "gold", "heroes": ["Zanis"]}],
                "updatedAt": 5000,
            }
        ],
        "activeId": "tl-1",
        "updatedAt": 5000,
    }
    stored_v1 = db.save_user_tier_lists(uid, payload_v1, 5000)
    assert stored_v1["updatedAt"] == 5000

    # Omitted base_updated_at on existing row must fail closed with DraftStateConflict
    with pytest.raises(DraftStateConflict):
        db.save_user_tier_lists(uid, {**payload_v1, "activeId": "tl-1"}, 6000, base_updated_at=None)

    # Valid base_updated_at with lagging client clock still saves and issues monotonic timestamp
    payload_v2 = {**payload_v1, "updatedAt": 4000}
    stored_v2 = db.save_user_tier_lists(uid, payload_v2, 4000, base_updated_at=5000)
    assert stored_v2["updatedAt"] > 5000
    assert db.get_user_tier_lists(uid)["updatedAt"] == stored_v2["updatedAt"]

    monkeypatch.setattr(api, "get_user_db", lambda: db)
    client = TestClient(api.app, base_url="http://localhost:8000")
    client.cookies.set("rov_session", db.create_session(uid))
    res = client.get("/tier-lists")
    assert res.status_code == 200
    assert "no-store" in res.headers.get("cache-control", "")


def test_combat_terrain_edge_and_schema_bounds_and_trash_max_int() -> None:
    from pydantic import ValidationError

    from src.backend.combat_terrain import WallSegment, resolve_dash_across_walls
    from src.backend.schemas_combat import CombatScenarioRequest, WallSegmentSchema
    from src.backend.schemas_history import RestoreGamesRequest

    # Edge-case rounding near wall boundary never raises AssertionError
    wall = WallSegment(x_min=5.0, y_min=-2.0, x_max=3.0, y_max=2.0, label="rev")
    assert wall.x_min <= wall.x_max
    out = resolve_dash_across_walls((0.0, 0.0), (5.0, 0.0), 3.00001, 2.0, [wall])
    assert out["outcome"] in ("blocked_landing", "crossed_wall", "open_move")

    with pytest.raises(ValidationError):
        WallSegmentSchema(x_min=float("nan"), y_min=0.0, x_max=1.0, y_max=1.0)
    with pytest.raises(ValidationError):
        CombatScenarioRequest(pos_a=(float("inf"), 0.0))
    with pytest.raises(ValidationError):
        RestoreGamesRequest(scope="personal", ids=[2**63])
