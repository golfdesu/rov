"""Record UserDatabase scenarios from the Python backend for the Rust parity test (rov-db).

    python scripts/rust_parity/dump_db_scenarios.py

Each scenario runs a list of steps on a fresh database file with a fake clock and fixed random tokens (the k-th
token call returns bytes k, k+1, ... mod 256, as rov_db::FixedTokens does), records every return value or error,
and ends with a dump of sqlite_master and every table. Writes tests/fixtures/rust_parity/db_scenarios.json.

Step forms: {"clock": seconds}, or {"call": method, "args": {...}, "save": name}. An argument
{"$user": id} is the AuthUser last returned for that id; {"$var": name} is a saved return value.
"""

from __future__ import annotations

import base64
import dataclasses
import json
import secrets
import sqlite3
import sys
import tempfile
from datetime import datetime as real_datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from src.backend import db as dbmod
from src.backend.db import AuthUser, DraftStateConflict, RankedPoolConflict, UserDatabase
from src.backend.userdb import inbox as inboxmod
from src.backend.userdb.history_log import SaveOrigin

OUT = ROOT / "tests" / "fixtures" / "rust_parity" / "db_scenarios.json"
T0 = 1_765_000_000.25


class FakeTime:
    def __init__(self, t: float) -> None:
        self.t = t

    def time(self) -> float:
        return self.t

    def time_ns(self) -> int:
        return int(self.t * 1_000_000_000)

    def monotonic(self) -> float:
        return self.t


class FixedTokens:
    def __init__(self) -> None:
        self.k = 0

    def token_bytes(self, n: int = 32) -> bytes:
        self.k += 1
        return bytes((self.k + i) % 256 for i in range(n))

    def token_hex(self, n: int = 32) -> str:
        return self.token_bytes(n).hex()

    def token_urlsafe(self, n: int = 32) -> str:
        return base64.urlsafe_b64encode(self.token_bytes(n)).rstrip(b"=").decode("ascii")


def user_json(u: AuthUser) -> dict:
    return {
        **dataclasses.asdict(u),
        "display_label": u.display_label,
        "changes_remaining": u.display_name_changes_remaining,
        "next_change_at": u.display_name_next_change_at,
    }


def to_json(v):
    if isinstance(v, sqlite3.Row):
        return {k: v[k] for k in v.keys()}  # noqa: SIM118 (Row iterates values)
    if isinstance(v, AuthUser):
        return user_json(v)
    if dataclasses.is_dataclass(v):
        return {k: to_json(x) for k, x in dataclasses.asdict(v).items()}
    if isinstance(v, dict):
        return {str(k): to_json(x) for k, x in v.items()}
    if isinstance(v, list | tuple):
        return [to_json(x) for x in v]
    return v


def error_json(exc: Exception) -> dict:
    out = {"error": type(exc).__name__, "msg": str(exc)}
    for attr in ("available_at", "retry_after", "current"):
        if hasattr(exc, attr):
            out[attr] = to_json(getattr(exc, attr))
    return out


def dump_db(path: Path) -> dict:
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    master = [dict(r) for r in conn.execute("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name")]
    tables = {}
    for r in master:
        if r["type"] == "table" and not r["name"].startswith("sqlite_"):
            rows = conn.execute(f"SELECT * FROM {r['name']} ORDER BY rowid").fetchall()
            tables[r["name"]] = [
                {k: ({"$bytes": row[k].hex()} if isinstance(row[k], bytes) else row[k]) for k in row.keys()}  # noqa: SIM118 (Row iterates values)
                for row in rows
            ]
    conn.close()
    return {"master": master, "tables": tables}


def run(scenario: dict) -> dict:
    clock = FakeTime(T0)
    tokens = FixedTokens()
    dbmod.time = clock

    class FakeDatetime(real_datetime):
        @classmethod
        def now(cls, tz=None):
            return real_datetime.fromtimestamp(clock.t, tz)

    inboxmod.datetime = FakeDatetime
    secrets.token_bytes, secrets.token_hex, secrets.token_urlsafe = (
        tokens.token_bytes,
        tokens.token_hex,
        tokens.token_urlsafe,
    )
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "app.db"
        db = UserDatabase(path, max_users=scenario.get("max_users", dbmod.MAX_USERS_DEFAULT))
        users: dict[int, AuthUser] = {}
        saved: dict[str, object] = {}
        results = []

        def resolve(v):
            if isinstance(v, dict) and "$user" in v:
                return users[v["$user"]]
            if isinstance(v, dict) and "$var" in v:
                value = saved[v["$var"]]
                return value[v["$key"]] if "$key" in v else value
            if isinstance(v, dict) and "$origin" in v:
                return SaveOrigin(**v["$origin"])
            return v

        for step in scenario["steps"]:
            if "clock" in step:
                clock.t = step["clock"]
                continue
            args = {k: resolve(v) for k, v in step.get("args", {}).items()}
            try:
                out = getattr(db, step["call"])(**args)
            except (
                ValueError,
                RuntimeError,
                LookupError,
                PermissionError,
                DraftStateConflict,
                RankedPoolConflict,
            ) as exc:
                results.append(error_json(exc))
                continue
            if isinstance(out, AuthUser):
                users[out.id] = out
            if "save" in step:
                saved[step["save"]] = to_json(out)
            results.append(to_json(out))
        db.close()
        return {**scenario, "results": results, "dump": dump_db(path)}


def call(method: str, save: str | None = None, **args) -> dict:
    step = {"call": method, "args": args}
    if save:
        step["save"] = save
    return step


SCENARIOS = [
    {
        "name": "accounts",
        "steps": [
            call("register_user", username="Alice_1", password="secret1", display_name=" Alice "),
            call("register_user", username="bob.b", password="secret22"),
            call("register_user", username="alice_1", password="secret1"),
            call("register_user", username="no", password="secret1"),
            call("register_user", username="carol", password="short"),
            call("register_user", username="carol", password="secret1", display_name="x" * 41),
            call("authenticate_user", username="ALICE_1", password="secret1"),
            call("authenticate_user", username="alice_1", password="wrong-pass"),
            call("authenticate_user", username="nobody", password="secret1"),
            call("authenticate_user", username="!", password="secret1"),
            *[call("create_session", user_id=1, save=f"tok{i}") for i in range(12)],
            call("create_session", user_id=2, ttl_seconds=60, save="short"),
            call("get_user_by_token", token={"$var": "tok11"}),
            call("get_user_by_token", token={"$var": "tok0"}),
            call("get_user_by_token", token=""),
            {"clock": T0 + 61},
            call("get_user_by_token", token={"$var": "short"}),
            call("delete_session", token={"$var": "tok11"}),
            call("get_user_by_token", token={"$var": "tok11"}),
            call("update_display_name", user={"$user": 1}, display_name="Alice"),
            call("update_display_name", user={"$user": 1}, display_name="A2"),
            call("update_display_name", user={"$user": 1}, display_name="A3"),
            call("update_display_name", user={"$user": 1}, display_name="A4"),
            call("update_display_name", user={"$user": 1}, display_name="A5"),
            {"clock": T0 + 15 * 86400},
            call("update_display_name", user={"$user": 1}, display_name="A5"),
            call(
                "upsert_oauth_user",
                provider=" Google ",
                provider_user_id="g-1",
                email="Dana@Example.com",
                display_name="Dana Doe",
                email_verified=True,
            ),
            call(
                "upsert_oauth_user",
                provider="google",
                provider_user_id="g-1",
                email="dana2@example.com",
                email_verified=True,
            ),
            call(
                "upsert_oauth_user",
                provider="discord",
                provider_user_id="d-1",
                email="dana2@example.com",
                email_verified=True,
            ),
            call(
                "upsert_oauth_user",
                provider="discord",
                provider_user_id="d-2",
                email="eve@example.com",
                preferred_username="Bob.B",
                email_verified=False,
            ),
            call("upsert_oauth_user", provider="discord", provider_user_id="d-3", preferred_username="é"),
            call("upsert_oauth_user", provider="github", provider_user_id="x"),
            call("upsert_oauth_user", provider="google", provider_user_id="  "),
            call("upsert_google_user", google_sub="g-2", email="fay@example.com", display_name="Fay"),
            call("authenticate_user", username="dana", password="!oauth"),
        ],
    },
    {
        "name": "user_cap",
        "max_users": 3,
        "steps": [
            call("register_user", username="u_one", password="secret1"),
            call("register_user", username="u_two", password="secret1"),
            call("create_session", user_id=2),
            call("register_user", username="u_three", password="secret1"),
            call("register_user", username="u_four", password="secret1"),
            {"clock": T0 + 31 * 86400},
            call("register_user", username="u_four", password="secret1"),
            call("upsert_oauth_user", provider="google", provider_user_id="g-9", email="z@z.io", email_verified=True),
        ],
    },
]


NOW = int(T0)
DAY = 86400


def game(gid: str, number: int, series: str = "AAA vs BBB", picks: list[str] | None = None, **extra) -> dict:
    blue, red = series.split(" vs ")
    return {
        "id": gid,
        "gameNumber": number,
        "timestamp": "2025-12-06T05:00:00Z",
        "seriesName": series,
        "blueTeamName": blue,
        "redTeamName": red,
        "blueSideTeam": "A",
        "blueBans": [],
        "redBans": [],
        "bluePicks": picks or ["Lu Bu"],
        "redPicks": ["Valhein"],
        "blueWinRate": 50.0,
        **extra,
    }


def draft(games: list[dict], updated: int) -> dict:
    return {"stepIndex": 3, "bluePicks": ["Lu Bu"], "seriesGames": games, "updatedAt": updated}


LANES = {"Mid": ["Lauriel", " Tulen ", "Lauriel", ""], "Roam": ["Thane"], "Jungle": [f"H{i}" for i in range(12)]}

SCENARIOS += [
    {
        "name": "billing_inbox",
        "steps": [
            call("register_user", username="buyer", password="secret1"),
            call("register_user", username="member", password="secret1"),
            call("register_user", username="third", password="secret1"),
            call("claim_free_pro_promo", user_id=3, expires_at=NOW + 2 * DAY),
            call("claim_free_pro_promo", user_id=3, expires_at=NOW + 2 * DAY),
            call("claim_free_pro_promo", user_id=2, expires_at=None),
            call("get_auth_user_context", user_id=3, promo_until=NOW + 2 * DAY, billing_enabled=True),
            call("get_auth_user_context", user_id=1, promo_until=NOW + 2 * DAY, billing_enabled=True),
            call("get_auth_user_context", user_id=1, promo_until=None, billing_enabled=False, include_survey=False),
            call("reserve_billing_order", user_id=1, tier="pro", days=30, amount=5900, origin="https://a", save="o1"),
            call("reserve_billing_order", user_id=1, tier="pro", days=30, amount=5900, origin="https://a"),
            call("reserve_billing_order", user_id=1, tier="pro", days=90, amount=13900, origin="https://a"),
            call("attach_billing_session", order_id={"$var": "o1", "$key": "id"}, session_id="cs_1"),
            call("attach_billing_session", order_id={"$var": "o1", "$key": "id"}, session_id="cs_2"),
            call("get_billing_order", user_id=1, order_id={"$var": "o1", "$key": "id"}),
            call(
                "settle_billing_order",
                order_id={"$var": "o1", "$key": "id"},
                session_id="cs_1",
                amount=5900,
                payment_id="pi_1",
            ),
            call(
                "settle_billing_order",
                order_id={"$var": "o1", "$key": "id"},
                session_id="cs_1",
                amount=100,
                payment_id="pi_1",
            ),
            call("settle_billing_order", order_id="missing", session_id="cs_1", amount=100, payment_id="pi_1"),
            call("get_billing_snapshot", user_id=1, promo_until=NOW + 2 * DAY),
            call("get_billing_snapshot", user_id=2, promo_until=NOW + 2 * DAY),
            call("billing_summary", user_id=1),
            call("user_pass_status", user_id=1),
            call("user_pass_status", user_id=3),
            call("find_billing_account", username=" @Buyer "),
            call("reserve_billing_order", user_id=1, tier="pro", days=30, amount=5900, origin="https://a"),
            call("reserve_billing_order", user_id=1, tier="duo", days=30, amount=10900, origin="https://b", save="o2"),
            call("close_uncreated_billing_order", order_id={"$var": "o2", "$key": "id"}),
            call("attach_billing_session", order_id={"$var": "o2", "$key": "id"}, session_id="cs_3"),
            call("list_billing_orders"),
            call("list_billing_orders", status="paid", limit=5),
            call("grant_pass", user_id=2, tier="duo", days=7),
            call("grant_pass", user_id=2, tier="pro", days=7),
            call("user_pass_status", user_id=2),
            call("revoke_pass", user_id=2),
            call("revoke_pass", user_id=2),
            call("practice_history_limit", user_id=1),
            call("practice_history_limit", user_id=2),
            call("consume_practice_weekly_quota", user_id=2),
            call("consume_practice_weekly_quota", user_id=2),
            call("consume_practice_weekly_quota", user_id=1, is_admin=True),
            call("get_inbox_messages", user_id=3),
            call("get_inbox_messages", user_id=1),
            call("record_pricing_survey", user_id=None, client_id=" c1 ", choice="willing"),
            call("record_pricing_survey", user_id=None, client_id="c1", choice="not_willing"),
            call("record_pricing_survey", user_id=1, client_id="c1", choice="willing"),
            call("record_pricing_survey", user_id=2, client_id="c1", choice="not_willing"),
            call("record_pricing_survey", user_id=2, client_id="c9", choice="willing"),
            call("record_pricing_survey", user_id=2, client_id=None, choice="maybe"),
            call("get_pricing_survey_choice", user_id=1),
            call("get_pricing_survey_choice", user_id=3),
            call("record_user_feedback", user_id=1, client_id="c1", message="  ช่วยเพิ่มฮีโร่หน่อย  ", page_context="draft"),
            call("record_user_feedback", user_id=None, client_id=None, message="x"),
            call("record_user_feedback", user_id=None, client_id="g", message="guest note"),
            call("create_inbox_message", created_by_user_id=1, category="update", title=" New patch ", body="Notes"),
            {"clock": T0 + 5},
            call("create_inbox_message", created_by_user_id=1, category="update", title="Second", body="More"),
            call(
                "create_inbox_message",
                created_by_user_id=1,
                category="direct",
                title="Hi",
                body="Yo",
                target_username="@Member",
            ),
            call("create_inbox_message", created_by_user_id=1, category="direct", title="Hi", body="Yo"),
            call(
                "create_inbox_message",
                created_by_user_id=1,
                category="direct",
                title="Hi",
                body="Yo",
                target_user_id=1,
                target_username="x",
            ),
            call("create_inbox_message", created_by_user_id=1, category="bogus", title="Hi", body="Yo"),
            call(
                "create_inbox_message",
                created_by_user_id=1,
                category="direct",
                title="Hi",
                body="Yo",
                target_user_id=99,
            ),
            call(
                "create_inbox_message",
                created_by_user_id=1,
                category="direct",
                title="Re",
                body="Thanks",
                target_user_id=1,
                reply_to_feedback_id=1,
            ),
            call(
                "create_inbox_message",
                created_by_user_id=1,
                category="direct",
                title="Re",
                body="Thanks",
                target_user_id=2,
                reply_to_feedback_id=1,
            ),
            call("get_inbox_messages", user_id=None),
            call("get_inbox_messages", user_id=1, limit=2),
            call("mark_inbox_read", user_id=1, message_ids=[1]),
            call("get_inbox_messages", user_id=1),
            call("mark_inbox_read", user_id=1, message_ids=None),
            call("get_inbox_messages", user_id=1),
            call("delete_inbox_message", message_id=2),
            call("delete_inbox_message", message_id=2),
            call("get_admin_inbox_messages"),
            call("get_coach_brief_quota", user_id=1, daily_limit=3, now=NOW),
            call("reserve_coach_brief", user_id=1, cache_key="k1", daily_limit=3, global_limit=100, now=NOW),
            call("reserve_coach_brief", user_id=1, cache_key="k1", daily_limit=3, global_limit=100, now=NOW + 1),
            call("finish_coach_brief", cache_key="k1", reserved_at=NOW, brief_json='{"a": 1}'),
            call("reserve_coach_brief", user_id=1, cache_key="k1", daily_limit=3, global_limit=100, now=NOW + 2),
            call("reserve_coach_brief", user_id=1, cache_key="k2", daily_limit=3, global_limit=100, now=NOW + 3),
            call("reserve_coach_brief", user_id=1, cache_key="k2", daily_limit=3, global_limit=1, now=NOW + 30),
            call("reserve_coach_brief", user_id=1, cache_key="k2", daily_limit=3, global_limit=100, now=NOW + 31),
            call("refund_coach_brief", user_id=1, day_utc="2025-12-06"),
            call("finish_coach_brief", cache_key="k2", reserved_at=NOW + 31, brief_json=None),
            call("get_coach_brief_quota", user_id=1, daily_limit=3, now=NOW + 40),
            call("reserve_coach_brief", user_id=2, cache_key="k3", daily_limit=0, global_limit=100, now=NOW + 40),
            {"clock": T0 + 28 * DAY},
            call("get_inbox_messages", user_id=1),
            call("get_inbox_messages", user_id=1),
        ],
    },
    {
        "name": "teams_pools",
        "steps": [
            call("register_user", username="owner", password="secret1"),
            call("register_user", username="m_one", password="secret1"),
            call("register_user", username="m_two", password="secret1"),
            call("register_user", username="solo", password="secret1"),
            call("grant_pass", user_id=1, tier="team_pro", days=30),
            call("team_overview", user_id=1),
            call("invite_team_member", owner_id=1, username="M_One"),
            call("invite_team_member", owner_id=1, username="m_two"),
            call("invite_team_member", owner_id=1, username="m_one"),
            call("invite_team_member", owner_id=1, username="owner"),
            call("invite_team_member", owner_id=2, username="m_two"),
            call("team_overview", user_id=2),
            call("respond_to_team_invite", user_id=2, owner_id=1, accept=True),
            call("respond_to_team_invite", user_id=2, owner_id=1, accept=True),
            call("respond_to_team_invite", user_id=3, owner_id=1, accept=False),
            call("respond_to_team_invite", user_id=3, owner_id=1, accept=True),
            call("get_inbox_messages", user_id=2),
            call("team_overview", user_id=1),
            call(
                "save_user_draft_state",
                user_id=2,
                payload=draft([game("g1", 1), game("g2", 2, tournament={"id": "t1", "name": "Cup"})], 1000),
                updated_at=1000,
            ),
            call("save_team_game", user_id=2, owner_id=1, tier="team_pro", game_id="g1"),
            call("save_team_game", user_id=2, owner_id=1, tier="team_pro", game_id="g1"),
            call("save_team_game", user_id=2, owner_id=1, tier="team_pro", game_id="nope"),
            call("save_team_game", user_id=4, owner_id=1, tier="team_pro", game_id="g1"),
            call(
                "save_team_games",
                user_id=2,
                owner_id=1,
                tier="team_pro",
                game_ids=["g1", "g2", "gx", "g2"],
                games=[game("gx", 3, "CCC vs DDD", gameNameShared=True, gameName="Decider")],
            ),
            call("save_team_games", user_id=2, owner_id=1, tier="team_pro", game_ids=["g1"]),
            call("save_team_games", user_id=2, owner_id=1, tier="team_pro", game_ids=[]),
            call("save_team_games", user_id=2, owner_id=1, tier="team_pro", game_ids=["zz"]),
            call(
                "save_team_game",
                user_id=1,
                owner_id=1,
                tier="team_pro",
                game_id="own",
                game=game("own", 4, "CCC vs DDD", teamNamesShared=True),
            ),
            call("team_history", user_id=1),
            call("rename_team_history_item", user_id=1, game_id=1, target="series", name="Finals"),
            call("rename_team_history_item", user_id=1, game_id=2, target="tournament", name="Cup 2"),
            call("rename_team_history_item", user_id=1, game_id=1, target="tournament", name="Cup 3"),
            call("assign_team_series_tournaments", user_id=1, game_ids=[1], tournament={"id": "t1", "name": "ignored"}),
            call("assign_team_series_tournaments", user_id=2, game_ids=[3], tournament=None),
            call("assign_team_series_tournaments", user_id=1, game_ids=[99], tournament=None),
            call(
                "edit_team_history_series",
                user_id=2,
                game_id=3,
                edit={"gameName": "Late", "teams": {"teamAName": "AAA2", "teamBName": "BBB2"}},
            ),
            call("edit_team_history_series", user_id=2, game_id=4, edit={"seriesTitle": "X"}),
            call(
                "edit_team_history_series",
                user_id=1,
                game_id=4,
                edit={"seriesTitle": "X", "tournament": {"id": "t1", "name": "new"}},
            ),
            call("rename_team_history_item", user_id=1, game_id=3, target="game", name=None),
            call("team_history", user_id=2),
            call("delete_team_game", user_id=2, game_id=1, origin={"$origin": {"build": "b7", "device": "mobile"}}),
            call("delete_team_game", user_id=2, game_id=4),
            call("delete_team_game", user_id=1, game_id=4),
            call("list_trash", user_id=1, scope="team"),
            call("list_trash", user_id=2, scope="team"),
            call("list_trash", user_id=4, scope="team"),
            call("restore_from_trash", user_id=2, scope="team", row_ids=[1, 2]),
            call("restore_deleted_games", username="owner", row_ids=[2]),
            call("restore_deleted_games", username="owner", row_ids=[77]),
            call("restore_deleted_games", username="ghost", row_ids=[1]),
            call("manage_team_member", owner_id=1, member_id=3, revoke_invite=True),
            call("manage_team_member", owner_id=2, member_id=3, revoke_invite=True),
            call("list_hero_pools", user_id=1),
            call("upsert_hero_pool", user_id=1, scope="personal", team_name=" Alpha ", lanes=LANES, save="p1"),
            call("upsert_hero_pool", user_id=1, scope="personal", team_name="ALPHA", lanes={}, create_only=True),
            call("upsert_hero_pool", user_id=1, scope="personal", team_name="ALPHA", lanes={"Mid": ["Krixi"]}),
            call("upsert_hero_pool", user_id=2, scope="team", team_name="Squad", lanes=LANES, save="p2"),
            call(
                "upsert_hero_pool",
                user_id=1,
                scope="team",
                team_name="Squad 2",
                lanes={},
                pool_id={"$var": "p2", "$key": "id"},
                base_updated_at={"$var": "p2", "$key": "updated_at"},
            ),
            call(
                "upsert_hero_pool",
                user_id=1,
                scope="team",
                team_name="Squad 3",
                lanes={},
                pool_id={"$var": "p2", "$key": "id"},
                base_updated_at=5,
            ),
            call("upsert_hero_pool", user_id=1, scope="team", team_name="Squad", lanes={}, pool_id=999),
            call("upsert_hero_pool", user_id=1, scope="clan", team_name="Squad", lanes={}),
            call("upsert_hero_pool", user_id=1, scope="personal", team_name="   ", lanes={}),
            call("upsert_hero_pool", user_id=4, scope="team", team_name="Nope", lanes={}),
            call("upsert_hero_pool", user_id=4, scope="personal", team_name="One", lanes={}),
            call("upsert_hero_pool", user_id=4, scope="personal", team_name="Two", lanes={}),
            call("upsert_hero_pool", user_id=4, scope="personal", team_name="Three", lanes={}),
            call("upsert_hero_pool", user_id=4, scope="personal", team_name="two", lanes={"Mid": ["A"]}, pool_id=4),
            call("delete_hero_pool", user_id=2, pool_id={"$var": "p1", "$key": "id"}),
            call("delete_hero_pool", user_id=4, pool_id={"$var": "p2", "$key": "id"}),
            call("delete_hero_pool", user_id=1, pool_id={"$var": "p2", "$key": "id"}),
            call("delete_hero_pool", user_id=1, pool_id=999),
            call("list_hero_pools", user_id=2),
            call("list_hero_pools", user_id=4),
            call("get_user_ranked_pool", user_id=1),
            call("save_user_ranked_pool", user_id=1, position="Mid", mode="only", lanes=LANES, save="r1"),
            call("save_user_ranked_pool", user_id=1, position="Top", mode="weird", lanes={}),
            call(
                "save_user_ranked_pool",
                user_id=1,
                position="Top",
                mode="weird",
                lanes={},
                base_updated_at={"$var": "r1", "$key": "updated_at"},
            ),
            call("get_user_ranked_pool", user_id=1),
            call("leave_team", user_id=2, owner_id=1),
            call("team_overview", user_id=2),
            call("get_history_events"),
        ],
    },
    {
        "name": "drafts_history",
        "steps": [
            call("register_user", username="player", password="secret1"),
            call(
                "save_user_draft_state",
                user_id=1,
                payload=draft([game("g1", 1), game("g2", 2)], 1000),
                updated_at=1000,
                origin={"$origin": {"build": "b1", "device": "desktop"}},
            ),
            call(
                "save_user_draft_state", user_id=1, payload=draft([game("g1", 1), game("g2", 2)], 1001), updated_at=1001
            ),
            call(
                "save_user_draft_state",
                user_id=1,
                payload=draft([game("g1", 1, picks=["Krixi"], winner="A")], 1002),
                updated_at=1002,
                origin={"$origin": {"build": "b1", "removed": {"g2": "game"}}},
            ),
            call(
                "save_user_draft_state",
                user_id=1,
                payload=draft(
                    [game("g3", 1, picks=["Zata"]), game("g4", 2), {"gameNumber": 3, "seriesName": "Q vs R"}], 1003
                ),
                updated_at=1003,
                origin={"$origin": {"build": "b2"}},
            ),
            call(
                "save_user_draft_state",
                user_id=1,
                payload=draft([game("g4", 2)], 1004),
                updated_at=1004,
                origin={"$origin": {"build": "b2"}},
            ),
            call("save_user_draft_state", user_id=1, payload=draft([], 1005), updated_at=1005),
            call("save_user_draft_state", user_id=1, payload=draft([game("g5", 5)], 900), updated_at=900),
            call(
                "save_user_draft_state",
                user_id=1,
                payload=draft([game("g5", 5)], 1006),
                updated_at=1006,
                base_updated_at=1000,
            ),
            call(
                "save_user_draft_state",
                user_id=1,
                payload=draft([game("g5", 5)], 1006),
                updated_at=1006,
                base_updated_at=1000,
                own_versions=[1005],
            ),
            call(
                "save_user_draft_state",
                user_id=1,
                payload=draft([game(f"h{i}", 1, f"S{i} vs T") for i in range(8)], 1007),
                updated_at=1007,
                limit_draft_history=True,
            ),
            call(
                "save_user_draft_state",
                user_id=1,
                payload=draft([game("g5", 5), game("g6", 6)], 1008),
                updated_at=1008,
                limit_draft_history=True,
            ),
            call("get_user_draft_state", user_id=1),
            call(
                "record_rejected_save", user_id=1, cause="stale", stored=5, sent=6, origin={"$origin": {"build": "b3"}}
            ),
            call("record_rejected_save", user_id=1, cause="stale", stored=5, sent=7, origin=None),
            call("get_history_events"),
            call("get_history_events", username="@Player", only_unknown=True, limit=5),
            call("list_deleted_games", username="player"),
            call("list_trash", user_id=1, scope="personal"),
            call("list_trash", user_id=1, scope="personal", enforce_plan=False),
            call("restore_from_trash", user_id=1, scope="personal", row_ids=[1, 2, 3, 4]),
            call(
                "restore_from_trash",
                user_id=1,
                scope="personal",
                row_ids=[1, 2, 3, 4],
                enforce_plan=False,
                origin={"$origin": {"build": "b4"}},
            ),
            call("restore_deleted_games", username="player", row_ids=[3, 3, 1]),
            call("get_user_draft_state", user_id=1),
            call("clear_user_draft_state", user_id=1, origin={"$origin": {"build": "b5"}}),
            call("clear_user_draft_state", user_id=1),
            call("get_user_draft_state", user_id=1),
            call("get_user_combat_builds", user_id=1),
            call(
                "save_user_combat_builds",
                user_id=1,
                payload={"builds": [{"hero": "Lu Bu", "items": [1, 2.5]}], "updatedAt": 50},
                updated_at=50,
            ),
            call("save_user_combat_builds", user_id=1, payload={"builds": [], "updatedAt": 40}, updated_at=40),
            call("clear_user_combat_builds", user_id=1),
            call("get_user_combat_builds", user_id=1),
            call(
                "save_user_practice_history",
                user_id=1,
                payload={
                    "entries": [
                        {"id": "e1", "signature": "s1", "recordedAt": "2025-12-06T05:00:00Z"},
                        {"id": "e2", "signature": "s1", "recordedAt": "2025-12-06T06:00:00Z"},
                        {"id": " ", "recordedAt": "x"},
                        "junk",
                    ],
                    "deletedIds": ["d0", 5, ""],
                },
                updated_at=2000,
            ),
            call(
                "save_user_practice_history",
                user_id=1,
                payload={
                    "entries": [
                        {"id": "e3", "recordedAt": "2025-12-06T07:00:00.500+07:00"},
                        {"id": "e1", "signature": "s9", "recordedAt": "2025-12-06T05:00:00Z", "won": True},
                    ],
                    "deletedIds": ["e2"],
                },
                updated_at=1500,
            ),
            call("save_user_practice_history", user_id=1, payload={"entries": []}, updated_at=10),
            call(
                "save_user_practice_history",
                user_id=1,
                payload={"entries": [{"id": "e4", "recordedAt": "2020-01-01"}], "clearedAt": 1_700_000_000_000},
                updated_at=1_765_000_000_000,
            ),
            call("save_user_practice_history", user_id=1, payload={"entries": []}, updated_at=1_600_000_000_000),
            call("get_user_practice_history", user_id=1),
            call("clear_user_practice_history", user_id=1),
            call(
                "save_user_practice_history",
                user_id=1,
                payload={"entries": [{"id": "e5", "recordedAt": "2025-12-06T05:46:40Z"}]},
                updated_at=1,
            ),
            call("get_user_tier_lists", user_id=1),
            call(
                "save_user_tier_lists",
                user_id=1,
                payload={"lists": [{"name": "S", "heroes": ["Lu Bu"]}], "updatedAt": 0},
                updated_at=0,
                save="tl",
            ),
            call("save_user_tier_lists", user_id=1, payload={"lists": []}, updated_at=5),
            call(
                "save_user_tier_lists",
                user_id=1,
                payload={"lists": []},
                updated_at=5,
                base_updated_at={"$var": "tl", "$key": "updatedAt"},
            ),
            call("get_user_tier_lists", user_id=1),
        ],
    },
]


ADMINS = ["Owner_Admin "]
SCENARIOS += [
    {
        "name": "telemetry_admin",
        "steps": [
            call("register_user", username="owner_admin", password="secret1"),
            call("register_user", username="tester", password="secret1"),
            call("register_user", username="alice", password="secret1"),
            call("register_user", username="bob", password="secret1"),
            call("record_daily_visit", client_id="c-admin", user_id=1, device_type="desktop"),
            call(
                "record_daily_visit",
                client_id="c-a",
                user_id=None,
                device_type="mobile",
                visit_date_override="2025-12-01",
            ),
            call("record_daily_visit", client_id="c-a", user_id=3, device_type="mobile"),
            call("record_daily_visit", client_id="c-a", user_id=3, device_type="desktop"),
            call(
                "record_daily_visit",
                client_id="c-g",
                user_id=None,
                device_type="tablet",
                visit_date_override="2025-12-03",
            ),
            call("record_daily_visit", client_id="c-g", user_id=None),
            call("record_daily_visit", client_id="c-h", user_id=None, device_type="desktop"),
            call("record_page_visit", client_id="c-a", user_id=3, page="draft"),
            call("record_page_visit", client_id="c-a", user_id=None, page="draft"),
            call("record_page_visit", client_id="c-g", user_id=None, page="draft"),
            call("record_page_visit", client_id="c-admin", user_id=1, page="rank"),
            call("record_page_visit", client_id="c-a", user_id=3, page="rank"),
            call("client_used_by_admin", client_id="c-admin", admin_usernames=ADMINS),
            call("client_used_by_admin", client_id="c-a", admin_usernames=ADMINS),
            call("client_used_by_admin", client_id="c-a", admin_usernames=[]),
            call(
                "record_site_events",
                events={"draft_started": 3, "tab_rank": 2, "bad": 0, "rank_game_started": 1, "tab_plans": 4},
            ),
            call("record_site_events", events={"draft_started": 1, "practice_completed_18": 2}),
            call("record_site_events", events={}),
            call("record_predict_telemetry", user_id=3, client_id=None, elapsed_ms=12),
            call("record_predict_telemetry", user_id=None, client_id="guest-client-1", elapsed_ms=150),
            call("record_predict_telemetry", user_id=None, client_id="bad id!", elapsed_ms=900),
            call("record_predict_telemetry", user_id=None, client_id=" guest-client-1 ", elapsed_ms=-5),
            call("record_predict_telemetry", user_id=None, client_id="guest-client-1", elapsed_ms=60),
            call("record_user_usage", user_id=3, predict_delta=2, practice_complete_delta=500, rank_game_delta=4),
            call("record_user_usage", user_id=3, draft_save_delta=1, rank_game_delta=99),
            call("record_user_usage", user_id=3),
            call("record_user_feedback", user_id=3, client_id="c-a", message="Great tool"),
            call("record_user_feedback", user_id=None, client_id="c-admin", message="owner test"),
            call("record_user_feedback", user_id=None, client_id="c-g", message="guest idea", page_context="rank"),
            call(
                "create_inbox_message",
                created_by_user_id=1,
                category="direct",
                title="Re",
                body="Thanks",
                target_user_id=3,
                reply_to_feedback_id=1,
            ),
            call("record_pricing_survey", user_id=3, client_id="c-a", choice="willing"),
            call("record_pricing_survey", user_id=None, client_id="c-g", choice="not_willing"),
            call("record_pricing_survey", user_id=1, client_id="c-admin", choice="willing"),
            call("reserve_billing_order", user_id=3, tier="pro", days=7, amount=1900, origin="https://a", save="o"),
            call(
                "settle_billing_order",
                order_id={"$var": "o", "$key": "id"},
                session_id="cs",
                amount=1900,
                payment_id="pi",
            ),
            call("reserve_billing_order", user_id=1, tier="pro", days=30, amount=5900, origin="https://a", save="oa"),
            call(
                "settle_billing_order",
                order_id={"$var": "oa", "$key": "id"},
                session_id="cs2",
                amount=5900,
                payment_id="pi2",
            ),
            call("grant_pass", user_id=1, tier="team_pro", days=30),
            call("invite_team_member", owner_id=1, username="tester"),
            call("respond_to_team_invite", user_id=2, owner_id=1, accept=True),
            call("claim_free_pro_promo", user_id=4, expires_at=NOW + DAY),
            call("save_user_ranked_pool", user_id=3, position="Mid", mode="boost", lanes={"Mid": ["Tulen"]}),
            call("save_user_ranked_pool", user_id=4, position="Mid", mode="boost", lanes={}),
            call(
                "save_user_draft_state",
                user_id=3,
                payload=draft([game("g1", 1), game("g2", 2)], 1765000000000),
                updated_at=1765000000000,
            ),
            call(
                "save_user_practice_history",
                user_id=3,
                payload={"entries": [{"id": "e1", "recordedAt": "2025-12-06T05:00:00Z"}]},
                updated_at=1765000000000,
            ),
            call("create_session", user_id=3),
            call("create_session", user_id=1),
            call("upsert_oauth_user", provider="discord", provider_user_id="d-77", email="z@z.io", email_verified=True),
            call("get_admin_feedback", limit=300, admin_usernames=ADMINS),
            call("get_admin_feedback", limit=0),
            call("get_admin_stats", admin_usernames=ADMINS, test_usernames=["Tester"]),
            call("get_admin_stats"),
            call("get_admin_growth_report", admin_usernames=ADMINS),
            call("get_admin_users_report"),
            {"clock": T0 + 2 * DAY + 3600},
            call("record_daily_visit", client_id="c-b", user_id=4, device_type="mobile"),
            call("record_page_visit", client_id="c-b", user_id=4, page="rank"),
            call("record_user_usage", user_id=4, rank_game_delta=1),
            call("get_admin_growth_report", admin_usernames=ADMINS, days=5),
            call("get_admin_growth_report", admin_usernames=[], days=3),
            call("get_admin_stats", admin_usernames=ADMINS, test_usernames=["tester"]),
            call("get_admin_users_report"),
            {"clock": T0 + 100 * DAY},
            call("record_page_visit", client_id="c-z", user_id=None, page="home"),
            call("get_admin_users_report"),
        ],
    },
]


def _analytics_steps() -> list[dict]:
    """Twelve days of visits from members, guests and the owner, plus surveys, usage and telemetry."""
    steps: list[dict] = [call("get_admin_statistical_analytics", admin_usernames=ADMINS)]
    steps += [
        call("register_user", username=name, password="secret1")
        for name in ("owner_admin", "member1", "member2", "member3", "member4", "member5")
    ]
    # (client, user, days visited); day 0 = T0.
    plan = [
        ("c-own", 1, [0, 1, 2, 5]),
        ("c-m1", 2, [0, 1, 2, 3, 4, 6, 8, 11]),
        ("c-m2", 3, [0, 3, 9]),
        ("c-m3", 4, [1, 2]),
        ("c-m4", 5, [4, 5, 6, 7, 10, 11]),
        ("c-g1", None, [0, 1]),
        ("c-g2", None, [0]),
        ("c-g3", None, [2, 5, 6, 11]),
        ("c-g4", None, [7]),
        ("c-g5", None, [10, 11]),
        ("c-g6", None, [3, 4, 5, 6, 7, 8, 9, 10, 11]),
    ]
    for day in range(12):
        steps.append({"clock": T0 + day * DAY})
        for client, user, days in plan:
            if day in days:
                steps.append(call("record_daily_visit", client_id=client, user_id=user, device_type="mobile"))
        if day % 3 == 0:
            steps.append(
                call(
                    "record_site_events",
                    events={
                        "ai_adopt_top1": 4 + day,
                        "ai_adopt_top2_5": 3,
                        "ai_adopt_top6_10": 2,
                        "ai_adopt_offmeta": 1 + day % 2,
                        "tab_plans": 1,
                        "league_RPL": 2,
                        "mode_bo3": 1,
                    },
                )
            )
        for i, ms in enumerate((8, 40, 140, 700, 20)[: 1 + day % 5]):
            steps.append(
                call(
                    "record_predict_telemetry",
                    user_id=2 if i % 2 else None,
                    client_id=f"guest-{day}-{i}",
                    elapsed_ms=ms,
                )
            )
        if day in (2, 6):
            steps.append(call("record_user_usage", user_id=3, predict_delta=7, practice_complete_delta=1))
            steps.append(call("record_user_usage", user_id=2, predict_delta=12))
    steps += [
        call("record_pricing_survey", user_id=2, client_id="c-m1", choice="willing"),
        call("record_pricing_survey", user_id=3, client_id="c-m2", choice="not_willing"),
        call("record_pricing_survey", user_id=4, client_id="c-m3", choice="willing"),
        call("record_pricing_survey", user_id=5, client_id="c-m4", choice="not_willing"),
        call("record_pricing_survey", user_id=1, client_id="c-own", choice="willing"),
        call("record_pricing_survey", user_id=None, client_id="c-g1", choice="willing"),
        call("record_pricing_survey", user_id=None, client_id="c-g3", choice="not_willing"),
        call("record_pricing_survey", user_id=None, client_id="c-own", choice="willing"),
        call(
            "save_user_draft_state",
            user_id=2,
            payload=draft([game("g1", 1), game("g2", 2)], 1765000000000),
            updated_at=1765000000000,
        ),
        call("upsert_oauth_user", provider="discord", provider_user_id="d-1", email="q@q.io", email_verified=True),
        call("get_admin_statistical_analytics", admin_usernames=ADMINS),
        call("get_admin_statistical_analytics"),
    ]
    return steps


SCENARIOS.append({"name": "statistical_analytics", "steps": _analytics_steps()})


def main() -> None:
    out = {"t0": T0, "scenarios": [run(s) for s in SCENARIOS]}
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8", newline="\n")
    print(f"wrote {len(out['scenarios'])} scenarios to {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
