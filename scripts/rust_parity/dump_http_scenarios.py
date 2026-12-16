"""Record HTTP scenarios from the FastAPI app for the Rust parity test (rov-server).

    python scripts/rust_parity/dump_http_scenarios.py

Each scenario runs requests through Starlette's TestClient on a fresh database, with the fake clock and fixed
tokens of dump_db_scenarios.py, a fixed environment (no Stripe, OAuth, Gemini or Cloudflare keys) and a small UI
build in tests/fixtures/rust_parity/http_dist. It records the status, selected headers and the exact body bytes.
Cookies are kept in a minimal jar (only the session cookie) that the Rust test copies.

Step forms: {"clock": seconds} or a request {"method", "path", "headers", "json" | "body", "ignore": [headers]}.
Writes tests/fixtures/rust_parity/http_scenarios.json.
"""

from __future__ import annotations

import hashlib
import json
import os
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(Path(__file__).resolve().parent))

DIST = ROOT / "tests" / "fixtures" / "rust_parity" / "http_dist"
ENV = {
    "ROV_ENV": "development",
    "ROV_FRONTEND_DIST": str(DIST),
    "ROV_ADMIN_USERNAMES": "owner_admin",
    "ROV_CORS_ORIGINS": "",
    "ROV_TRUSTED_PROXIES": "loopback",
    "ROV_LOG_DIR": "",
    "ROV_FREE_PROMO_UNTIL": "2026-12-07T00:00:00+07:00",
    "STRIPE_SECRET_KEY": "",
    "STRIPE_WEBHOOK_SECRET": "",
    "ROV_GOOGLE_CLIENT_ID": "",
    "ROV_GOOGLE_CLIENT_SECRET": "",
    "ROV_DISCORD_CLIENT_ID": "",
    "ROV_DISCORD_CLIENT_SECRET": "",
    "ROV_GEMINI_API_KEY": "",
    "ROV_CF_API_TOKEN": "",
    "ROV_CF_ACCOUNT_ID": "",
    "ROV_CF_ZONE_ID": "",
}
os.environ.update(ENV)

import secrets
import time as real_time
from datetime import datetime

import httpx
from dump_db_scenarios import T0, FakeTime, FixedTokens
from fastapi.testclient import TestClient
from oauth_stand_in import CONFIG as OAUTH_ON
from oauth_stand_in import OAuthStandIn
from stripe import _webhook as stripe_webhook
from stripe_stand_in import StripeStandIn

from src.backend import api
from src.backend import billing as billing_core
from src.backend import config as config_module
from src.backend import db as dbmod
from src.backend import game_plan as game_plan_module
from src.backend.config import config
from src.backend.db import SESSION_COOKIE_NAME, RateLimiter
from src.backend.routes import admin, auth, billing, combat, predict, seo, sync
from src.backend.userdb import inbox as inboxmod

OUT = ROOT / "tests" / "fixtures" / "rust_parity" / "http_scenarios.json"
KEEP_HEADERS = (
    "content-type",
    "cache-control",
    "etag",
    "location",
    "set-cookie",
    "x-content-type-options",
    "x-frame-options",
    "content-security-policy",
    "strict-transport-security",
)
# File ETags hash the modification time, which changes on every checkout.
STATIC = ("etag",)
CLIENT_HEADERS = {"user-agent": "testclient", "accept": "*/*"}


def req(method: str, path: str, *, json_body=None, body: str | None = None, headers=None, ignore=()) -> dict:
    step: dict = {"method": method, "path": path, "headers": dict(headers or {})}
    if json_body is not None:
        step["body"] = json.dumps(json_body, ensure_ascii=False)
        step["headers"].setdefault("content-type", "application/json")
    elif body is not None:
        step["body"] = body
    if ignore:
        step["ignore"] = list(ignore)
    return step


def reset_limiters() -> None:
    for module in (api, admin, auth, billing, combat, predict, seo, sync):
        for value in vars(module).values():
            if isinstance(value, RateLimiter):
                value._hits.clear()


class ServerClock(FakeTime):
    """The fake wall clock for routes and config too (the Rust server reads one clock); timers stay real."""

    # Prediction latency is recorded for the owner dashboard; a fixed timer keeps it 0 ms on both sides.
    perf_counter = staticmethod(lambda: 0.0)
    sleep = staticmethod(real_time.sleep)


def run(scenario: dict) -> dict:
    clock = ServerClock(T0)
    tokens = FixedTokens()
    dbmod.time = clock
    api.time = clock
    config_module.time = clock

    class ServerDatetime(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime.fromtimestamp(clock.t, tz)

    admin.datetime = ServerDatetime
    billing.time = billing_core.time = stripe_webhook.time = clock
    stand_in = StripeStandIn()
    api.make_stripe_client = stand_in.client
    oauth = OAuthStandIn(clock)
    oauth.install(auth)
    inboxmod.datetime = ServerDatetime
    secrets.token_bytes, secrets.token_hex, secrets.token_urlsafe = (
        tokens.token_bytes,
        tokens.token_hex,
        tokens.token_urlsafe,
    )
    reset_limiters()
    config.env = scenario.get("env", "development")
    saved = {k: getattr(config, k) for k in scenario.get("config", {})}
    for k, v in scenario.get("config", {}).items():
        setattr(config, k, v)
    replies = list(scenario.get("gemini", []))

    def gemini(request: httpx.Request) -> httpx.Response:
        reply = replies.pop(0)
        return httpx.Response(reply["status"], json=reply["body"])

    real_client = httpx.AsyncClient

    def client_factory(*args, **kwargs):
        return real_client(*args, transport=httpx.MockTransport(gemini), **kwargs)

    game_plan_module.httpx = SimpleNamespace(
        AsyncClient=client_factory, TimeoutException=httpx.TimeoutException, HTTPError=httpx.HTTPError
    )
    results = []
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
        config.paths.app_db_path = Path(tmp) / "app.db"
        config.paths.draft_session_path = Path(tmp) / "draft_session_state.json"
        api._user_db = None
        client = TestClient(api.app, raise_server_exceptions=False)
        jar: dict[str, str] = {}
        steps: list[dict] = []
        for step in scenario["steps"]:
            if "clock" in step:
                clock.t = step["clock"]
                steps.append(step)
                continue
            if stand_in.python_step(step):
                steps.append(step)
                continue
            step = stand_in.resolve(oauth.resolve(step), int(clock.t))
            steps.append(step)
            headers = {**CLIENT_HEADERS, **step["headers"]}
            if jar and "cookie" not in headers:
                headers["cookie"] = "; ".join(f"{k}={v}" for k, v in jar.items())
            client.cookies.clear()
            resp = client.request(
                step["method"],
                step["path"],
                content=step.get("body", "").encode("utf-8") if "body" in step else None,
                headers=headers,
                follow_redirects=False,
            )
            oauth.observe(resp)
            for raw in resp.headers.get_list("set-cookie"):
                name, _, rest = raw.partition("=")
                value = rest.split(";", 1)[0]
                if name == SESSION_COOKIE_NAME:
                    if "Max-Age=0" in raw or value in ('""', ""):
                        jar.pop(name, None)
                    else:
                        jar[name] = value
            kept = {
                h: "\n".join(resp.headers.get_list(h))
                for h in KEEP_HEADERS
                if h in resp.headers and h not in step.get("ignore", ())
            }
            content = resp.content
            results.append(
                {
                    "status": resp.status_code,
                    "headers": kept,
                    "body_sha256": hashlib.sha256(content).hexdigest(),
                    "body": content.decode("utf-8", "replace") if len(content) <= 20000 else None,
                }
            )
        client.close()
        api._user_db = None
    config.env = "development"
    for k, v in saved.items():
        setattr(config, k, v)
    return {
        "name": scenario["name"],
        "env": scenario.get("env", "development"),
        "config": scenario.get("config", {}),
        **({"gemini": scenario["gemini"]} if "gemini" in scenario else {}),
        **({"stripe": stand_in.exchanges} if stand_in.exchanges else {}),
        **({"oauth": oauth.exchanges, "google_jwks": oauth.jwks} if oauth.exchanges else {}),
        "steps": steps,
        "results": results,
    }


SCENARIOS: list[dict] = [
    {
        "name": "basic_dev",
        "steps": [
            req("GET", "/health"),
            req("GET", "/heroes"),
            req("GET", "/heroes", headers={"if-none-match": 'x, W/"nope"'}),
            req("GET", "/draft/steps"),
            req("GET", "/privacy"),
            req("GET", "/robots.txt"),
            req("GET", "/", ignore=STATIC),
            req("GET", "/index.html", ignore=STATIC),
            req("GET", "/practice", ignore=STATIC),
            req("GET", "/admin", ignore=STATIC),
            req("GET", "/assets/app-abc123.js", ignore=STATIC),
            req("GET", "/hero_images.json", ignore=STATIC),
            req("GET", "/missing.png"),
            req("POST", "/missing"),
            req("POST", "/health"),
            req("DELETE", "/heroes"),
            req("GET", "/heroes-media/nope.png"),
        ],
    },
    {
        "name": "basic_prod",
        "env": "production",
        "steps": [
            req("GET", "/health"),
            req("GET", "/heroes"),
            req("GET", "/docs"),
            req("GET", "/Docs/../openapi.json"),
            req("GET", "/billing"),
            req("GET", "/heroes-media/x.png"),
            req("POST", "/health", headers={"origin": "https://evil.example"}),
            req("POST", "/health", headers={"origin": "http://testserver"}),
            req("POST", "/missing", headers={"cookie": "rov_session=abc", "referer": "https://evil.example/x"}),
            req("GET", "/practice", ignore=STATIC),
            req("POST", "/health", headers={"content-length": "999999999"}, body=""),
        ],
    },
]


def _auth_steps() -> list[dict]:
    reg = "/auth/register"
    return [
        req("GET", "/auth/me"),
        req("POST", reg, json_body={"username": "alice_1", "password": "secret1", "display_name": "Alice"}),
        req("GET", "/auth/me"),
        req("POST", "/auth/logout"),
        req("GET", "/auth/me"),
        req("POST", reg, json_body={"username": "Alice_1", "password": "secret1"}),
        req("POST", reg, json_body={"username": "ab", "password": "123"}),
        req("POST", reg, json_body={"username": "bad name!", "password": "secret1", "display_name": "x" * 41}),
        req("POST", reg, json_body={"username": 123, "password": None}),
        req("POST", reg, json_body={"password": "secret1"}),
        req("POST", reg, json_body=["x"]),
        req("POST", reg, body="", headers={"content-type": "application/json"}),
        req("POST", reg, body="{bad json", headers={"content-type": "application/json"}),
        req("POST", reg, json_body={"username": "bob.b", "password": "secret1", "extra": 1}),
        req("POST", "/auth/login", json_body={"username": "alice_1", "password": "wrong!"}),
        req("POST", "/auth/login", json_body={"username": "  ALICE_1 ", "password": "secret1"}),
        req("GET", "/auth/me"),
        req("PUT", "/auth/profile", json_body={"user_id": 1, "display_name": "  Alicia  "}),
        req("PUT", "/auth/profile", json_body={"user_id": 2, "display_name": "Other"}),
        req("PUT", "/auth/profile", json_body={"user_id": 1, "display_name": "Al2", "x": 1}),
        req("PUT", "/auth/profile", json_body={"user_id": 0, "display_name": "   "}),
        req("PUT", "/auth/profile", json_body={"user_id": "1", "display_name": "Al3"}),
        req("PUT", "/auth/profile", json_body={"user_id": 1, "display_name": "Al4"}),
        req("PUT", "/auth/profile", json_body={"user_id": 1, "display_name": "Al5"}),
        {"clock": T0 + 3600},
        req("GET", "/auth/me"),
        req("GET", "/inbox"),
        req("GET", "/inbox?guest=true"),
        req("GET", "/inbox?guest=maybe"),
        req("GET", "/inbox", headers={"x-expected-user": "someone_else"}),
        req("GET", "/inbox", headers={"x-expected-user": " Alice_1 "}),
        req("POST", "/inbox/read", json_body={"message_ids": [1, 2]}),
        req("POST", "/inbox/read", json_body={"message_ids": None}),
        req("POST", "/inbox/read", json_body={"message_ids": [0, "3", True]}),
        req("POST", "/inbox/read", json_body={"message_ids": list(range(1, 32))}),
        req("POST", "/inbox/read", json_body={}),
        req("GET", "/inbox"),
        req("POST", "/auth/logout"),
        req("POST", "/inbox/read", json_body={"message_ids": [1]}),
        req("GET", "/inbox", headers={"x-expected-user": "alice_1"}),
        req("PUT", "/auth/profile", json_body={"user_id": 1, "display_name": "Zed"}),
        req("POST", "/auth/logout", headers={"cookie": "rov_session=not-a-real-token"}),
    ]


SCENARIOS.append({"name": "auth_accounts", "steps": _auth_steps()})


def _game(gid: str, n: int, **extra) -> dict:
    heroes = ["Valhein", "Krixi", "Zuka", "Butterfly", "Lauriel", "Nakroth", "Murad", "Raz", "Violet", "Yorn"]
    return {
        "id": gid,
        "gameNumber": n,
        "timestamp": "2025-12-06T05:00:00Z",
        "seriesName": "AAA vs BBB",
        "blueTeamName": "AAA",
        "redTeamName": "BBB",
        "bluePicks": heroes[:5],
        "redPicks": heroes[5:],
        "blueWinRate": 55,
        **extra,
    }


def _sync_steps() -> list[dict]:
    login = [req("POST", "/auth/register", json_body={"username": "syncer", "password": "secret1"})]
    s1 = {
        "seriesGames": [_game("g1", 1), _game("g2", 2, winner="A", pickLanes={"Valhein": "Mid"})],
        "updatedAt": 1765000000000,
    }
    entry = {
        "id": "e1",
        "signature": "sig",
        "recordedAt": "2025-12-06T05:00:00Z",
        "bluePicks": ["Valhein", "Krixi", "Zuka", "Butterfly", "Lauriel"],
        "redPicks": ["Nakroth", "Murad", "Raz", "Violet", "Yorn"],
        "previousEstimates": {"1": 40, "2": None},
        "playerEstimate": 61.5,
    }
    tier = {
        "lists": [{"id": "t1", "rows": [{"id": "S", "label": "S", "heroes": ["Valhein"]}]}],
        "activeId": "t1",
        "updatedAt": 5,
    }
    return [
        req("GET", "/draft/session"),
        req("PUT", "/draft/session", json_body={"stepIndex": 2, "updatedAt": 10, "engine": "x"}),
        req("GET", "/draft/session"),
        req("DELETE", "/draft/session"),
        req("GET", "/draft/practice-history"),
        *login,
        req("GET", "/draft/session"),
        req(
            "PUT",
            "/draft/session",
            json_body=s1,
            headers={"x-client-build": "abc123", "user-agent": "Mozilla/5.0 (iPhone)"},
        ),
        req("GET", "/draft/session"),
        req("PUT", "/draft/session", json_body={**s1, "updatedAt": 1765000000500, "baseUpdatedAt": 1}),
        req(
            "PUT",
            "/draft/session",
            json_body={
                "seriesGames": [_game("g1", 1)],
                "updatedAt": 1765000001000,
                "baseUpdatedAt": 1765000000000,
                "removedGames": {"g2": "game", "zz": "bad", "q": 1},
            },
        ),
        req(
            "PUT",
            "/draft/session",
            json_body={
                "seriesGames": [_game("g9", 1, bluePicks=["A", "a"], winner="C")],
                "blueWinRate": 101,
                "pickLanes": {" ": "Mid"},
            },
        ),
        req(
            "PUT",
            "/draft/session",
            json_body={
                "history": [{"stepIndex": 30}],
                "winHistory": [1, None, "x"],
                "league": "XYZ",
                "globalBans": {"tournament": {"id": "bad id", "name": " "}},
            },
        ),
        req("GET", "/draft/session/trash"),
        req("GET", "/draft/session/trash?scope=team"),
        req("GET", "/draft/session/trash?scope=bogus"),
        req("PUT", "/draft/session/trash", json_body={"scope": "personal", "ids": [1, 1, 99]}),
        req("PUT", "/draft/session/trash", json_body={"scope": "x", "ids": []}),
        req("GET", "/draft/session", headers={"x-expected-user": "other"}),
        req("DELETE", "/draft/session"),
        req("GET", "/draft/session"),
        req("PUT", "/draft/practice-history", json_body={"entries": [entry], "updatedAt": 7}),
        req("GET", "/draft/practice-history"),
        req(
            "PUT",
            "/draft/practice-history",
            json_body={"entries": [{**entry, "bluePicks": [], "gameCount": 2, "previousEstimates": {"9": 1, "x": 2}}]},
        ),
        req("DELETE", "/draft/practice-history"),
        req("GET", "/draft/ranked-pool"),
        req(
            "PUT",
            "/draft/ranked-pool",
            json_body={"position": "Mid", "mode": "only", "lanes": {"Mid": ["Tulen", "Krixi"]}},
        ),
        req(
            "PUT",
            "/draft/ranked-pool",
            json_body={"position": "Mid", "lanes": {"Mid": ["Tulen"]}, "base_updated_at": 1},
        ),
        req(
            "PUT",
            "/draft/ranked-pool",
            json_body={"position": "Top", "mode": "x", "lanes": {"Top": []}, "updated_at": "5"},
        ),
        req("GET", "/draft/ranked-pool"),
        req("GET", "/tier-lists"),
        req("PUT", "/tier-lists", json_body=tier),
        req("PUT", "/tier-lists", json_body={**tier, "baseUpdatedAt": 1, "updatedAt": 9}),
        req("PUT", "/tier-lists", json_body={"lists": [{"id": "", "rows": []}], "updatedAt": 1.0}),
        req("GET", "/tier-lists"),
        req("POST", "/auth/logout"),
        req("GET", "/tier-lists"),
        req("PUT", "/draft/ranked-pool", json_body={}),
    ]


SCENARIOS.append({"name": "sync_routes", "steps": _sync_steps()})


def _combat_steps() -> list[dict]:
    a = {"hero": "Valhein", "level": 12, "items": ["Fenrir's Tooth"], "primary_faction": None}
    b = {"hero": "Lu Bu", "level": 12}
    scenario = {"walls": [{"x_min": 5, "y_min": 3, "x_max": 1, "y_max": 0}], "pos_b": [8, 0]}
    return [
        req("GET", "/combat/catalog"),
        req("POST", "/combat/stats", json_body={"build": a}),
        req("POST", "/combat/stats", json_body={"build": a, "target": b}),
        req("POST", "/combat/stats", json_body={"build": {"hero": "Nobody"}}),
        req("POST", "/combat/stats", json_body={"build": {"hero": "", "level": "3", "skill_charges": {"s1": 2}}}),
        req("POST", "/combat/duel", json_body={"a": a, "b": b}),
        req("POST", "/combat/duel", json_body={"a": a, "b": b, "scenario": scenario}),
        req("POST", "/combat/duel", json_body={"a": a, "b": b, "scenario": {"pos_a": [1], "attack_range_a": 0.1}}),
        req("GET", "/combat/rune-recommendation?my_hero=Valhein&enemy_hero=Lu%20Bu&level=4"),
        req("GET", "/combat/rune-recommendation?my_hero=Valhein&lane=Top&level=x"),
        req("GET", "/combat/hero-screenshots/Valhein"),
        req("GET", "/combat/hero-screenshots/Mortos"),
        req("GET", "/combat/hero-screenshots/Nobody"),
        req("GET", "/combat/hero-screenshots/a..b"),
        req("GET", "/combat/item-screenshots/Amulet%20of%20Longevity"),
        req("GET", "/combat/item-screenshots/x%3Ay"),
        req("GET", "/analytics/sample?team=&dataset=rpl-2026-winter"),
        req("GET", "/analytics/sample?date_preset=bad&team=" + "x" * 40),
        req("GET", "/analytics/sample?team=nope"),
        req("GET", "/combat/builds"),
        req("POST", "/auth/register", json_body={"username": "fighter", "password": "secret1"}),
        req("GET", "/combat/builds"),
        req("PUT", "/combat/builds", json_body={"a": a, "b": None, "enable_kiting": False, "updatedAt": 7}),
        req("GET", "/combat/builds"),
        req("PUT", "/combat/builds", json_body={"a": {"level": 99}}),
        req("DELETE", "/combat/builds"),
    ]


SCENARIOS.append({"name": "combat_routes", "steps": _combat_steps()})
SCENARIOS.append(
    {
        "name": "combat_production",
        "env": "production",
        "steps": [
            req("GET", "/combat/catalog"),
            req("POST", "/combat/stats", json_body={}),
            req("GET", "/combat/builds"),
        ],
    }
)


BILLING_ON = {"stripe_secret_key": "sk_test_parity", "stripe_webhook_secret": "whsec_parity", "gemini_api_key": "k"}


def _predict_steps() -> list[dict]:
    board = {"mode": "pick", "side": "blue", "phase": 1, "ally_bans": ["Tulen", "Lauriel"], "enemy_bans": ["Airi"]}
    picks = {**board, "ally_picks": ["Valhein"], "enemy_picks": ["Krixi", "Zuka"], "top_k": 3}
    ranked = {"position": "Mid", "enemy_picks": ["Krixi"], "enemy_pick_lanes": {"Krixi": "Mid"}}
    plan = {
        "blue_picks": ["Valhein", "Krixi", "Zuka", "Butterfly", "Lauriel"],
        "red_picks": ["Nakroth", "Murad", "Raz", "Violet", "Yorn"],
        "pick_lanes": {"Krixi": "Mid"},
        "lang": "en",
    }
    return [
        req("POST", "/predict", json_body={}),
        req("POST", "/predict", json_body=picks, headers={"x-client-id": "c-1"}),
        req("POST", "/predict", json_body={**board, "mode": "ban", "side": "red", "phase": 2, "top_k": 2}),
        req("POST", "/predict", json_body={"ally_picks": ["Valhein", "valhein"], "enemy_bans": ["Krixi", " "]}),
        req("POST", "/predict", json_body={"ally_picks": ["Krixi", "Zuka"], "enemy_picks": ["zuka", "Krixi"]}),
        req("POST", "/predict", json_body={"ally_picks": ["Nobody"]}),
        req("POST", "/predict", json_body={"top_k": 0, "phase": "x", "league": "MPL", "pool_mode": "max"}),
        req("POST", "/predict/ranked", json_body=ranked),
        req(
            "POST",
            "/predict/ranked",
            json_body={
                **ranked,
                "excluded_heroes": ["Tulen", "Lauriel", "Airi"],
                "pool_heroes": ["Tulen", "Raz", "Lauriel", "Liliana", "Aleister", "Ilumia"],
            },
        ),
        req(
            "POST", "/predict/ranked", json_body={"position": "Mid", "ally_picks": ["Krixi"], "enemy_picks": ["krixi"]}
        ),
        req("POST", "/predict/ranked", json_body={"position": "Top", "top_k": 2.0}),
        req("POST", "/draft/game-plan", json_body=plan),
        req("POST", "/draft/game-plan", json_body={**plan, "red_picks": ["Nobody", "Murad", "Raz", "Violet", "Yorn"]}),
        req("POST", "/draft/game-plan", json_body={"blue_picks": [], "lang": "jp"}),
        req(
            "POST",
            "/draft/lanes",
            json_body={
                "games": [
                    {
                        "blue_picks": plan["blue_picks"],
                        "red_picks": plan["red_picks"][:3] + ["", "Ghost"],
                        "pick_lanes": {"Valhein": "Roam"},
                    }
                ]
            },
        ),
        req("POST", "/draft/lanes", json_body={"games": []}),
        req("POST", "/auth/register", json_body={"username": "owner_admin", "password": "secret1"}),
        req("POST", "/predict/ranked", json_body={**ranked, "excluded_heroes": ["Tulen", "Lauriel", "Airi"]}),
        req("POST", "/draft/game-plan", json_body=plan),
        req("POST", "/predict", json_body=picks),
    ]


SCENARIOS.append({"name": "predict_routes", "config": BILLING_ON, "steps": _predict_steps()})
SCENARIOS.append(
    {
        "name": "predict_production",
        "env": "production",
        "steps": [
            req("POST", "/predict", json_body={"ally_picks": ["Valhein"], "top_k": 55}),
            req("POST", "/predict", json_body={"ally_picks": ["Nobody"]}),
            req("POST", "/predict", json_body={"global_bans": [f"H{i}" for i in range(21)]}),
        ],
    }
)


def _gemini_reply(brief: dict, finish: str = "STOP", status: int = 200) -> dict:
    parts = [{"text": "hidden reasoning", "thought": True}, {"text": json.dumps(brief, ensure_ascii=False)}]
    return {"status": status, "body": {"candidates": [{"finishReason": finish, "content": {"parts": parts}}]}}


def _coach_steps() -> list[dict]:
    plan = {
        "blue_picks": ["Valhein", "Krixi", "Zuka", "Butterfly", "Lauriel"],
        "red_picks": ["Nakroth", "Murad", "Raz", "Violet", "Yorn"],
    }
    return [
        req("POST", "/draft/coach-brief", json_body=plan),
        req("POST", "/auth/register", json_body={"username": "member1", "password": "secret1"}),
        req("POST", "/draft/coach-brief", json_body=plan),
        req("POST", "/auth/logout"),
        req("POST", "/auth/register", json_body={"username": "owner_admin", "password": "secret1"}),
        req("POST", "/draft/coach-brief", json_body={"blue_picks": []}),
        req(
            "POST", "/draft/coach-brief", json_body={**plan, "red_picks": ["Nobody", "Murad", "Raz", "Violet", "Yorn"]}
        ),
        req("POST", "/draft/coach-brief", json_body=plan),
        req("POST", "/draft/coach-brief", json_body=list(reversed([plan]))[0]),
        req("POST", "/draft/coach-brief", json_body={**plan, "lang": "en"}),
        {"clock": T0 + 60},
        req("POST", "/draft/coach-brief", json_body={**plan, "lang": "en"}),
        {"clock": T0 + 120},
        req("POST", "/draft/coach-brief", json_body={**plan, "perspective": "red"}),
        {"clock": T0 + 180},
        req("POST", "/draft/coach-brief", json_body={**plan, "perspective": "red", "lang": "en"}),
        req("POST", "/draft/coach-brief", json_body={**plan, "perspective": "red", "lang": "en"}),
    ]


_LONG = "เล่นรอบป่าก่อนแล้วค่อยบุก" * 30
SCENARIOS.append(
    {
        "name": "coach_brief",
        "config": {"gemini_api_key": "k"},
        "gemini": [
            _gemini_reply(
                {
                    "headline": "  " + _LONG,
                    "win_condition": "Win the dragon fights. " + "Hold the river. " * 40,
                    "early_game": "Secure the first buff.",
                    "mid_late_game": "Group mid " + "and siege " * 60,
                    "teamfight_plan": "Front line first.",
                    "counter_items": "Buy anti-heal.",
                }
            ),
            _gemini_reply({"headline": "x"}, finish="SAFETY"),
            _gemini_reply({}, status=500),
            _gemini_reply(
                {
                    "headline": "a",
                    "win_condition": "b",
                    "early_game": "c",
                    "mid_late_game": "d",
                    "teamfight_plan": "e",
                    "counter_items": "f",
                    "extra": "g",
                }
            ),
        ],
        "steps": _coach_steps(),
    }
)
SCENARIOS.append(
    {
        "name": "coach_disabled",
        "steps": [
            req("POST", "/auth/register", json_body={"username": "owner_admin", "password": "secret1"}),
            req("POST", "/draft/coach-brief", json_body={"blue_picks": ["Valhein"] * 5, "red_picks": ["Krixi"] * 5}),
        ],
    }
)


def _admin_steps() -> list[dict]:
    cid, cid2 = "client-aaaa1111", "client-bbbb2222"
    game = _game("g1", 1)
    as_member = [
        req("POST", "/auth/register", json_body={"username": "member1", "password": "secret1"}),
        req("POST", "/telemetry/visit", json_body={"client_id": cid, "device_type": "mobile"}),
        req("POST", "/telemetry/page", json_body={"client_id": cid, "page": "rank"}),
        req(
            "POST",
            "/telemetry/event",
            json_body={
                "client_id": cid,
                "events": {"draft_started": 2, "practice_completed_18": 5, "rank_game_started": 1},
            },
        ),
        req("POST", "/survey/pricing", json_body={"choice": "willing", "client_id": cid}),
        req(
            "POST",
            "/feedback",
            json_body={"message": "  Great tool, please add more leagues  ", "page_context": "draft"},
        ),
        req("PUT", "/draft/session", json_body={"seriesGames": [game, _game("g2", 2)], "updatedAt": 1765000000000}),
        req(
            "PUT",
            "/draft/session",
            json_body={"seriesGames": [game], "updatedAt": 1765000001000, "baseUpdatedAt": 1765000000000},
        ),
        req("POST", "/predict", json_body={"ally_picks": ["Valhein"]}, headers={"x-client-id": cid}),
        req("POST", "/auth/logout"),
    ]
    guest = [
        req("POST", "/telemetry/visit", json_body={"client_id": cid2, "device_type": "desktop"}),
        req("POST", "/telemetry/visit", json_body={"client_id": cid2}),
        req("POST", "/telemetry/visit", json_body={"client_id": "short"}),
        req("POST", "/telemetry/page", json_body={"client_id": cid2, "page": "home"}),
        req("POST", "/telemetry/event", json_body={"events": {"draft_started": 0, "bogus": 1}}),
        req("POST", "/survey/pricing", json_body={"choice": "not_willing"}),
        req("POST", "/feedback", json_body={"message": " x ", "client_id": cid2}),
        req(
            "POST", "/feedback", json_body={"message": "Guest note here", "client_id": cid2, "page_context": "bad ctx"}
        ),
        req("POST", "/feedback", json_body={"message": "Guest note here", "client_id": cid2}),
        req("POST", "/predict", json_body={"ally_picks": ["Krixi"]}, headers={"x-client-id": cid2}),
        req("GET", "/admin/stats"),
        req("GET", "/admin/feedback"),
    ]
    owner = [
        req("POST", "/auth/register", json_body={"username": "owner_admin", "password": "secret1"}),
        req("POST", "/telemetry/event", json_body={"client_id": cid, "events": {"tab_rank": 1}}),
        req("GET", "/admin/stats"),
        req("GET", "/admin/feedback?limit=2"),
        req("GET", "/admin/feedback?limit=0"),
        req("GET", "/admin/users"),
        req("GET", "/admin/analytics"),
        req("GET", "/admin/growth"),
        req("GET", "/admin/history-events"),
        req("GET", "/admin/history-events?username=member1&only_unknown=true&limit=5"),
        req("GET", "/admin/history-events?only_unknown=maybe&limit=999"),
        req(
            "POST",
            "/admin/inbox/messages",
            json_body={
                "target_username": "@member1",
                "category": "direct",
                "title": "  Hello  ",
                "body": "Thanks for the feedback",
                "reply_to_feedback_id": 1,
            },
        ),
        req("POST", "/admin/inbox/messages", json_body={"title": "Update", "body": "New patch data is live"}),
        req("POST", "/admin/inbox/messages", json_body={"target_username": "nobody_here", "title": "x", "body": "y"}),
        req(
            "POST",
            "/admin/inbox/messages",
            json_body={"target_user_id": 1, "target_username": "member1", "title": " ", "body": "y"},
        ),
        req("POST", "/admin/inbox/messages", json_body={"category": "direct", "title": "x", "body": "y"}),
        req("GET", "/admin/inbox/messages"),
        req("GET", "/admin/inbox/messages?limit=1"),
        req("DELETE", "/admin/inbox/messages/2"),
        req("DELETE", "/admin/inbox/messages/2"),
        req("DELETE", "/admin/inbox/messages/0"),
        req("DELETE", "/admin/inbox/messages/abc"),
        req("GET", "/admin/feedback"),
        req("GET", "/admin/users"),
    ]
    return as_member + guest + owner


SCENARIOS.append({"name": "admin_routes", "steps": _admin_steps()})

_ORIGIN = {"origin": "http://localhost:3000"}
_BUYER = "buyer_1"


def _checkout(tier: str, days: int, headers=None, **extra) -> dict:
    body = {"tier": tier, "days": days, "expected_username": _BUYER, **extra}
    return req("POST", "/billing/checkout", json_body=body, headers=_ORIGIN if headers is None else headers)


def _cancel(order: str) -> dict:
    return req("POST", f"/billing/orders/{order}/cancel", json_body={"expected_username": _BUYER}, headers=_ORIGIN)


def _billing_steps() -> list[dict]:
    fault_500 = {"status": 500, "body": {"error": {"type": "api_error", "message": "boom"}}}
    idem = {"type": "idempotency_error", "message": "Keys can only be reused with the same parameters"}
    paid = {"status": "complete", "payment_status": "paid", "payment_intent": "pi_parity1"}
    return [
        req("GET", "/billing"),
        req("POST", "/auth/register", json_body={"username": _BUYER, "password": "secret1"}),
        req("GET", "/billing"),
        req("GET", "/billing", headers={"x-expected-user": "someone_else"}),
        _checkout("duo", 7),
        req("POST", "/billing/checkout", body="{bad", headers={**_ORIGIN, "content-type": "application/json"}),
        _checkout("pro", 30, headers={}),
        _checkout("pro", 30, headers={"origin": "http://evil.example"}),
        _checkout("pro", 30, expected_username="someone"),
        _checkout("pro", 30),
        _checkout("pro", 30),
        _checkout("pro", 90),
        req("GET", "/billing"),
        _cancel("nope"),
        _cancel("{order0}"),
        _cancel("{order0}"),
        {"stripe_fault": [{"status": 400, "body": {"error": idem}}]},
        _checkout("pro", 7),
        {"stripe_fault": [fault_500, fault_500]},
        _checkout("pro", 7),
        {"stripe_fault": [fault_500]},
        _checkout("pro", 7),
        _cancel("{order1}"),
        _checkout("pro", 90),
        {"stripe_set": "cs_test_example2", "changes": {"status": "complete", "payment_status": "unpaid"}},
        _cancel("{order2}"),
        {"webhook": {"session": "cs_test_example2", "header": None}},
        {"webhook": {"session": "cs_test_example2", "secret": "whsec_other"}},
        {"webhook": {"session": "cs_test_example2", "t_offset": -400}},
        {"webhook": {"raw": "{not json"}},
        {"webhook": {"session": "cs_test_example2", "changes": {"currency": "usd"}}},
        {"stripe_set": "cs_test_example2", "changes": paid},
        {"webhook": {"session": "cs_test_example2", "changes": {"payment_intent": "x"}}},
        {"webhook": {"session": "cs_test_example2"}},
        {"webhook": {"session": "cs_test_example2"}},
        {"webhook": {"type": "customer.created", "object": {}}},
        {"webhook": {"type": "checkout.session.expired", "object": {"metadata": {}}}},
        req("GET", "/billing"),
        req("POST", "/billing/promo/claim", json_body={"expected_username": _BUYER}),
        req("POST", "/billing/promo/claim", json_body={}),
        req("POST", "/practice/start"),
        req("POST", "/practice/start"),
    ]


def _team_steps() -> list[dict]:
    o = _ORIGIN

    def w(method: str, path: str, body=None) -> dict:
        return req(method, path, json_body=body, headers=o)

    return [
        req("POST", "/auth/register", json_body={"username": _BUYER, "password": "secret1"}),
        req("GET", "/billing/team"),
        w("POST", "/billing/team/invite", {"username": "bad name"}),
        req("POST", "/billing/team/invite", json_body={"username": "friend_1"}),
        w("POST", "/billing/team/invite", {"username": "friend_1"}),
        req("GET", "/billing/team/history"),
        w("POST", "/billing/team/history", {"owner_id": 1, "tier": "duo", "source_id": "g1"}),
        w("POST", "/billing/team/history", {"owner_id": 0, "tier": "solo", "source_id": "", "game": {"id": "x"}}),
        w("POST", "/billing/team/history/batch", {"owner_id": 1, "tier": "duo", "source_ids": ["a", "a", ""]}),
        w("POST", "/billing/team/history/batch", {"owner_id": 1, "tier": "duo", "source_ids": ["a", "a"]}),
        w("PUT", "/billing/team/history/tournament", {"tournament": None, "game_ids": []}),
        w("PUT", "/billing/team/history/tournament", {"tournament": None, "game_ids": [1]}),
        w("PUT", "/billing/team/history/abc/tournament", {"tournament": 5}),
        w("DELETE", "/billing/team/history/0"),
        w("DELETE", "/billing/team/history/5"),
        w("DELETE", "/billing/team/history/tournament"),
        w("POST", "/billing/team/history/5"),
        w("PUT", "/billing/team/history/5/name", {"target": "series", "name": None}),
        w("PUT", "/billing/team/history/5/name", {"target": "game", "name": None}),
        w("PUT", "/billing/team/history/5/series", {}),
        w("PUT", "/billing/team/history/5/series", {"seriesTitle": None}),
        w("PUT", "/billing/team/history/5/series", {"gameName": None}),
        w("POST", "/billing/team/accept/2"),
        w("POST", "/billing/team/kick/2"),
        w("POST", "/billing/team/leave/x"),
        req("GET", "/billing/hero-pools"),
        w("PUT", "/billing/hero-pools", {"team_name": "Main", "lanes": {"Mid": ["Krixi", "krixi"]}}),
        w("PUT", "/billing/hero-pools", {"team_name": "", "lanes": {"Top": ["x"]}}),
        w("PUT", "/billing/hero-pools", {"scope": "team", "team_name": "T"}),
        req("GET", "/billing/hero-pools"),
        w("DELETE", "/billing/hero-pools/1"),
        w("DELETE", "/billing/hero-pools/1"),
        w("DELETE", "/billing/hero-pools/x"),
        req("POST", "/auth/logout"),
        req("POST", "/practice/start"),
    ]


def _billing_off_steps() -> list[dict]:
    return [
        req("POST", "/auth/register", json_body={"username": _BUYER, "password": "secret1"}),
        req("POST", "/practice/start"),
        req("GET", "/billing"),
        req("POST", "/billing/webhook", body="{}"),
        req("GET", "/billing/team"),
        req("POST", "/billing/checkout", body="{bad", headers={"content-type": "application/json"}),
    ]


SCENARIOS.append({"name": "billing_checkout", "config": BILLING_ON, "steps": _billing_steps()})
SCENARIOS.append({"name": "billing_team", "config": BILLING_ON, "steps": _team_steps()})
SCENARIOS.append({"name": "billing_off", "steps": _billing_off_steps()})


def _seo_steps() -> list[dict]:
    from src.backend.seo_data import hero_slug

    krixi = hero_slug("Krixi")
    return [
        req("GET", "/tier"),
        req("HEAD", "/tier"),
        req("GET", "/tier/"),
        req("GET", "/meta"),
        req("GET", "/counter"),
        req("GET", "/counter/"),
        req("GET", f"/counter/{krixi}"),
        req("GET", f"/counter/{krixi}"),
        req("GET", "/counter/Arthur"),
        req("GET", "/counter/KRIXI/"),
        req("GET", "/counter/a/b"),
        req("GET", "/counter/nobody-at-all"),
        req("GET", "/counter/%E0%B8%81"),
        req("GET", "/heroes/Krixi/counters"),
        req("GET", "/heroes/Krixi/counters", headers={"if-none-match": '"x", W/"aeea5abc11281b3bb518"'}),
        req("GET", "/heroes/Nobody/counters"),
        req("GET", "/tier/stats"),
        req("GET", "/sitemap.xml"),
        req("HEAD", "/sitemap.xml"),
    ]


SCENARIOS.append({"name": "seo_pages", "steps": _seo_steps()})


def _callback(provider: str, query: str = "code=c1&state={state}", replies=(), cookie: bool = True) -> dict:
    return {"oauth_callback": {"provider": provider, "query": query, "cookie": cookie, "replies": list(replies)}}


def _google_steps() -> list[dict]:
    g = "google"
    ok = {"id_token": {}}
    return [
        req("GET", "/auth/me"),
        req("GET", "/auth/google/login"),
        req("GET", "/auth/google/login", headers={"host": "minidraft.example", "x-forwarded-proto": "https"}),
        req("GET", "/auth/google/login"),
        _callback(g, "error=access_denied"),
        _callback(g, "error=server_error"),
        _callback(g, "error=x&error=access_denied"),
        _callback(g, "code=c1&state=wrong"),
        _callback(g, cookie=False),
        _callback(g, "state={state}"),
        _callback(g, replies=[{"status": 400, "body": {"error": "invalid_grant"}}]),
        _callback(g, replies=[{"status": 200, "body": {"access_token": "x"}}]),
        _callback(g, replies=[{"status": 200, "body": ["not", "an", "object"]}]),
        _callback(g, replies=[{"id_token": {"aud": "someone-else"}}]),
        _callback(g, replies=[{"id_token": {"iss": "evil.example"}}]),
        _callback(g, replies=[{"id_token": {}, "tamper": True}]),
        _callback(g, replies=[{"id_token": {"exp": T0 - 120}}]),
        _callback(g, replies=[{"id_token": {"exp": T0 - 30}}]),
        _callback(g, replies=[{"id_token": {"iat": T0 + 600}}]),
        _callback(g, replies=[{"id_token": {"iat": None}}]),
        _callback(g, replies=[{"id_token": {"email_verified": "true"}}]),
        _callback(g, replies=[ok]),
        req("GET", "/auth/me"),
        _callback(g, replies=[{"id_token": {"name": "Gee Two"}}]),
        req("GET", "/auth/me"),
        {"clock": T0 + 601},
        _callback(g, replies=[]),
    ]


def _discord_steps() -> list[dict]:
    d = "discord"
    token = {"status": 200, "body": {"access_token": "at-1", "token_type": "Bearer"}}
    profile = {"id": "123", "username": "disco", "global_name": "Disco", "email": "disco@example.com", "verified": True}
    return [
        req("GET", "/auth/discord/login"),
        _callback(d, "error=access_denied"),
        _callback(d, "code=c1&state=wrong"),
        _callback(d, replies=[{"status": 200, "body": {"token_type": "Bearer"}}]),
        _callback(d, replies=[token, {"status": 401, "body": {"message": "401: Unauthorized"}}]),
        _callback(d, replies=[token, {"status": 200, "body": {"username": "no_id"}}]),
        _callback(d, replies=[token, {"status": 200, "body": profile}]),
        req("GET", "/auth/me"),
        _callback(d, replies=[token, {"status": 200, "body": {"id": 456, "username": "", "verified": 0}}]),
        req("GET", "/auth/me"),
    ]


def _oauth_off_steps() -> list[dict]:
    return [
        req("GET", "/auth/google/login"),
        req("GET", "/auth/discord/login"),
        req("GET", "/auth/google/callback?code=x&state=y"),
        req("GET", "/auth/discord/callback?error=access_denied"),
    ]


SCENARIOS.append({"name": "oauth_google", "config": OAUTH_ON, "steps": _google_steps()})
SCENARIOS.append({"name": "oauth_discord", "config": OAUTH_ON, "steps": _discord_steps()})
SCENARIOS.append({"name": "oauth_off", "steps": _oauth_off_steps()})


def coach_keys() -> list[dict]:
    """Coach brief cache keys: stored rows stay valid only if Rust hashes the same facts."""
    from src.backend.schemas import GamePlanRequest

    plan = {
        "blue_picks": ["Valhein", "Krixi", "Zuka", "Butterfly", "Lauriel"],
        "red_picks": ["Nakroth", "Murad", "Raz", "Violet", "Yorn"],
    }
    out = []
    for extra in ({}, {"lang": "en"}, {"perspective": "red", "pick_lanes": {"Krixi": "Mid"}}):
        body = GamePlanRequest.model_validate({**plan, **extra})
        key, _ = game_plan_module.coach_brief_facts(
            body, api.predictor, config.paths.heroes_json_path, config.paths.hero_skills_json_path, config.gemini_model
        )
        out.append({"request": body.model_dump(), "key": key})
    return out


def main() -> None:
    out = {"t0": T0, "env": ENV, "scenarios": [run(s) for s in SCENARIOS], "coach_keys": coach_keys()}
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"wrote {len(SCENARIOS)} scenarios to {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
