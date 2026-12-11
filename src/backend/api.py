import asyncio
import base64
import hashlib
import hmac
import ipaddress
import json
import logging
import math
import posixpath
import re
import secrets
import sqlite3
import threading
import time
import uuid
from collections import OrderedDict
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from pathlib import Path
from typing import Literal
from urllib.parse import urlencode, urlparse

import httpx
import pandas as pd
import stripe
from fastapi import BackgroundTasks, Cookie, Depends, FastAPI, Header, HTTPException, Query, Request, Response
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, PlainTextResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from google.auth.transport import requests as google_auth_requests
from google.oauth2 import id_token as google_id_token
from pydantic import ValidationError
from starlette.concurrency import run_in_threadpool
from starlette.datastructures import MutableHeaders

from src.backend.billing import (
    BILLING_EVENT_TYPES,
    PRICE_SATANG,
    BillingOrder,
    BillingPackage,
    BillingPass,
    BillingSummary,
    CancelCheckoutRequest,
    CheckoutRequest,
    CheckoutResponse,
    HeroPoolItem,
    HeroPoolOverview,
    HeroPoolUpsertRequest,
    HistorySeriesEdit,
    PromoClaimRequest,
    TeamGame,
    TeamGameRequest,
    TeamHistoryRename,
    TeamInviteRequest,
    TeamOverview,
    TeamSeriesCopyRequest,
    TeamSeriesCopyResponse,
    TeamTournamentAssignment,
    TeamTournamentBatchAssignment,
    apply_checkout_result,
    checkout_session,
    hosted_checkout_url,
    make_stripe_client,
)
from src.backend.combat_calculator import DEFAULT_ITEM_ALIASES, Build, get_engine
from src.backend.config import config
from src.backend.db import (
    COACH_BRIEF_COOLDOWN_SECONDS,
    SESSION_COOKIE_NAME,
    SESSION_TTL_SECONDS,
    AuthUser,
    CoachBriefAdmission,
    DisplayNameCooldownError,
    RankedPoolConflict,
    RateLimiter,
    UserDatabase,
    billing_purchase_block,
    coach_brief_quota_window,
)
from src.backend.game_plan import CoachProviderError, build_game_plan, coach_brief_facts, generate_coach_brief
from src.backend.predictor import RoVDraftPredictor
from src.backend.sample_analytics import get_sample_analytics
from src.backend.schemas import (
    AdminAnalyticsResponse,
    AdminFeedbackResponse,
    AdminGrowthResponse,
    AdminInboxMessageSchema,
    AdminStatsResponse,
    AdminUsersResponse,
    AuthLoginRequest,
    AuthProfileRequest,
    AuthRegisterRequest,
    AuthStatusResponse,
    AuthUserSchema,
    CoachBrief,
    CoachBriefQuota,
    CoachBriefResponse,
    CombatBuildsSyncSchema,
    CombatCatalogResponse,
    CombatDuelRequest,
    CombatDuelResponse,
    CombatRuneRecommendationResponse,
    CombatStatsRequest,
    CombatStatsResponse,
    DailyVisitRequest,
    DailyVisitResponse,
    DraftPredictionResponse,
    DraftSessionStateSchema,
    DraftStateRequest,
    FeedbackSubmitRequest,
    FeedbackSubmitResponse,
    GamePlanRequest,
    GamePlanViewResponse,
    HealthResponse,
    InboxMessageCreate,
    InboxReadRequest,
    InboxResponse,
    PageVisitRequest,
    PracticeHistorySyncSchema,
    PricingSurveyRequest,
    PricingSurveyResponse,
    RankedPoolSyncSchema,
    RankedPredictRequest,
    RankedPredictResponse,
    TelemetryEventRequest,
    TelemetryEventResponse,
    _canon_hero_key,
)
from src.backend.search.draft_mcts import DRAFT_STEPS

FRONTEND_DIR = Path(__file__).resolve().parents[2] / "src" / "frontend"
FRONTEND_DIST = config.resolve_frontend_dist()
DATA_DIR = Path(__file__).resolve().parents[2] / "data"
HEROES_DIR = Path(__file__).resolve().parents[2] / "heroes"
ITEMS_DIR = Path(__file__).resolve().parents[2] / "item"
HERO_FOLDER_ALIASES = {
    "Mortos": "Arthur",
    "Celica": "Brunhilda",
    "Riktor": "Richter",
}


@lru_cache(maxsize=1)
def _item_folder_aliases() -> tuple[dict[str, str], dict[str, str]]:
    """Lazy-load CombatEngine item aliases on first dev combat-asset lookup."""
    merged = {
        **DEFAULT_ITEM_ALIASES,
        **get_engine().item_aliases,
    }
    return merged, {k.lower(): v for k, v in merged.items()}


app = FastAPI(
    title="RoV SOTA Draft Intelligence API",
    description="Production-grade MOBA Draft Pick/Ban Recommendation & Win-Probability Serving Engine.",
    version="2.0.0",
    docs_url=None if config.is_production else "/docs",
    redoc_url=None if config.is_production else "/redoc",
    openapi_url=None if config.is_production else "/openapi.json",
)


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(_request: Request, exc: RequestValidationError):
    safe_errors = jsonable_encoder(
        list(exc.errors()),
        custom_encoder={float: lambda v: str(v) if not math.isfinite(v) else v},
    )
    return JSONResponse(status_code=422, content={"detail": safe_errors})


app.add_middleware(
    CORSMiddleware,
    allow_origins=config.cors_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization", "Accept", "X-Expected-User", "X-Client-Id"],
)

_SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "X-Permitted-Cross-Domain-Policies": "none",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Content-Security-Policy": (
        "default-src 'self'; "
        "script-src 'self' https://static.cloudflareinsights.com; "
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
        "font-src 'self' https://fonts.gstatic.com data:; "
        "img-src 'self' data: blob:; "
        "connect-src 'self' https://cloudflareinsights.com https://us.i.posthog.com https://eu.i.posthog.com https://us-assets.i.posthog.com https://eu-assets.i.posthog.com; "
        "frame-src https://www.youtube-nocookie.com; "
        "object-src 'none'; "
        "base-uri 'self'; "
        "form-action 'self'; "
        "frame-ancestors 'none'"
    ),
}
_PROD_BLOCKED_PREFIXES = (
    "/docs/",
    "/redoc/",
    "/openapi.json/",
    "/heroes-media",
    "/items-media",
    "/items/",
    "/enchantments/",
    "/skills/",
)
_PROD_BLOCKED_EXACT = frozenset(
    {
        "/docs",
        "/redoc",
        "/openapi.json",
        "/dataset_metadata.json",
        "/items",
        "/enchantments",
        "/skills",
    }
)


_MAX_PROD_BODY_BYTES = 256 * 1024
_MAX_DRAFT_SESSION_BODY_BYTES = 1024 * 1024
_MAX_PRACTICE_HISTORY_BODY_BYTES = 2 * 1024 * 1024


class _MaxBodySizeMiddleware:
    """ASGI guard capping production request bodies across Content-Length and chunked streams."""

    def __init__(self, app_inner):
        self.app_inner = app_inner

    async def __call__(self, scope, receive, send) -> None:
        if (
            scope.get("type") != "http"
            or not config.is_production
            or scope.get("method") not in {"POST", "PUT", "PATCH"}
        ):
            await self.app_inner(scope, receive, send)
            return

        norm_path = _normalize_request_path(scope.get("path") or "/")
        if scope.get("method") == "PUT" and norm_path == "/draft/session":
            body_limit = _MAX_DRAFT_SESSION_BODY_BYTES
        elif scope.get("method") == "PUT" and norm_path == "/draft/practice-history":
            body_limit = _MAX_PRACTICE_HISTORY_BODY_BYTES
        else:
            body_limit = _MAX_PROD_BODY_BYTES

        headers = {k.lower(): v for k, v in scope.get("headers", ())}
        raw_cl = headers.get(b"content-length")
        if raw_cl is not None:
            try:
                cl = int(raw_cl.decode("ascii").strip())
            except (UnicodeDecodeError, ValueError):
                resp = JSONResponse({"detail": "Invalid Content-Length"}, status_code=400, headers=_SECURITY_HEADERS)
                await resp(scope, receive, send)
                return
            if cl < 0:
                resp = JSONResponse({"detail": "Invalid Content-Length"}, status_code=400, headers=_SECURITY_HEADERS)
                await resp(scope, receive, send)
                return
            if cl > body_limit:
                resp = JSONResponse({"detail": "Payload Too Large"}, status_code=413, headers=_SECURITY_HEADERS)
                await resp(scope, receive, send)
                return

        received_bytes = 0
        too_large = False
        sent_413 = False

        async def guarded_receive():
            nonlocal received_bytes, too_large
            if too_large:
                return {"type": "http.request", "body": b"", "more_body": False}
            message = await receive()
            if message.get("type") == "http.request":
                received_bytes += len(message.get("body", b""))
                if received_bytes > body_limit:
                    too_large = True
                    return {"type": "http.request", "body": b"", "more_body": False}
            return message

        async def tracked_send(message):
            nonlocal sent_413
            if too_large:
                if message.get("type") == "http.response.body" and not message.get("more_body", False) and not sent_413:
                    sent_413 = True
                    resp = JSONResponse({"detail": "Payload Too Large"}, status_code=413, headers=_SECURITY_HEADERS)
                    await resp(scope, receive, send)
                return
            await send(message)

        await self.app_inner(scope, guarded_receive, tracked_send)
        if too_large and not sent_413:
            sent_413 = True
            resp = JSONResponse({"detail": "Payload Too Large"}, status_code=413, headers=_SECURITY_HEADERS)
            await resp(scope, receive, send)


def _extract_origin(raw_url: str) -> str | None:
    try:
        parsed = urlparse(raw_url.strip())
    except ValueError:
        return None
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        return None
    return f"{parsed.scheme.lower()}://{parsed.netloc.lower()}"


def _is_same_or_allowed_origin(request: Request, candidate_origin: str) -> bool:
    allowed = {o.rstrip("/").lower() for o in config.cors_origins}
    host = (request.headers.get("host") or request.url.netloc or "").strip().lower()
    if host:
        scheme = "https" if _is_https_request(request) else request.url.scheme.lower()
        allowed.add(f"{scheme}://{host}")
        allowed.add(f"{request.url.scheme.lower()}://{host}")
    return candidate_origin.rstrip("/").lower() in allowed


def _normalize_request_path(raw_path: str) -> str:
    cleaned = (raw_path or "/").replace("\\", "/")
    collapsed = re.sub(r"/+", "/", cleaned)
    norm = posixpath.normpath(collapsed)
    if not norm.startswith("/"):
        norm = "/" + norm
    return norm.lower()


@app.middleware("http")
async def security_and_lockdown_middleware(request: Request, call_next):
    norm_path = _normalize_request_path(request.url.path)
    if config.is_production and (
        norm_path in _PROD_BLOCKED_EXACT
        or norm_path.startswith(_PROD_BLOCKED_PREFIXES)
        or (not config.billing_enabled and (norm_path == "/billing" or norm_path.startswith("/billing/")))
    ):
        return JSONResponse({"detail": "Not Found"}, status_code=404, headers=_SECURITY_HEADERS)
    if config.is_production and request.method in {"POST", "PUT", "PATCH", "DELETE"}:
        origin_hdr = request.headers.get("origin", "").strip()
        if origin_hdr:
            origin_val = _extract_origin(origin_hdr)
            if origin_val is None or not _is_same_or_allowed_origin(request, origin_val):
                return JSONResponse({"detail": "Forbidden origin"}, status_code=403, headers=_SECURITY_HEADERS)
        elif SESSION_COOKIE_NAME in request.cookies:
            referer_hdr = request.headers.get("referer", "").strip()
            if referer_hdr:
                ref_origin = _extract_origin(referer_hdr)
                if ref_origin is None or not _is_same_or_allowed_origin(request, ref_origin):
                    return JSONResponse({"detail": "Forbidden referer"}, status_code=403, headers=_SECURITY_HEADERS)
    response = await call_next(request)
    for k, v in _SECURITY_HEADERS.items():
        if k == "Content-Security-Policy" and not config.is_production:
            v = v.replace(
                "img-src 'self' data: blob:;",
                "img-src 'self' https://cdngarenanow-a.akamaihd.net data: blob:;",
            )
        response.headers.setdefault(k, v)
    if config.is_production and _is_https_request(request):
        response.headers.setdefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
    if norm_path.startswith(
        (
            "/health",
            "/auth/",
            "/draft/session",
            "/draft/ranked-pool",
            "/draft/practice-history",
            "/draft/game-plan",
            "/draft/coach-brief",
            "/predict",
            "/combat/",
            "/survey/",
            "/feedback",
            "/inbox",
            "/telemetry/",
            "/admin/",
            "/billing",
        )
    ):
        response.headers.setdefault("Cache-Control", "no-store")
    return response


app.add_middleware(_MaxBodySizeMiddleware)


predictor = RoVDraftPredictor()


logger = logging.getLogger(__name__)

# Precompute rich hero metadata catalog
hero_summary_path = DATA_DIR / "heroes_130_summary.csv"
hero_draft_stats_path = DATA_DIR / "hero_draft_stats.csv"
hero_images_path = FRONTEND_DIR / "public" / "hero_images.json"
hero_tier_stats_path = (
    DATA_DIR.parent / "exports" / "RoV_Pro_Draft_Intelligence_2026" / "raw_csv" / "hero_tier_stats_2026.csv"
)
hero_tier_overrides_path = getattr(config.paths, "hero_tier_overrides_path", DATA_DIR / "hero_tier_overrides.json")

hero_details_cache: list[dict] = []
try:
    summary_df = pd.read_csv(hero_summary_path).set_index("name") if hero_summary_path.exists() else None
    draft_stats_df = pd.read_csv(hero_draft_stats_path).set_index("name") if hero_draft_stats_path.exists() else None
    tier_stats_df = pd.read_csv(hero_tier_stats_path).set_index("Hero") if hero_tier_stats_path.exists() else None
    images_dict = json.loads(hero_images_path.read_text(encoding="utf-8")) if hero_images_path.exists() else {}

    tier_overrides: dict[str, str] = {}
    tier_reasons: dict[str, str] = {}
    if hero_tier_overrides_path.exists():
        try:
            raw_overrides = json.loads(hero_tier_overrides_path.read_text(encoding="utf-8"))
            for k, v in raw_overrides.get("overrides", {}).items():
                tier_overrides[k] = v["tier"] if isinstance(v, dict) and "tier" in v else str(v)
                if isinstance(v, dict) and "reason" in v:
                    tier_reasons[k] = str(v["reason"])
        except Exception:
            logger.exception("Failed to parse hero_tier_overrides.json")
            tier_overrides = {}
            tier_reasons = {}

    canonical_to_legacy = {"Mortos": "Arthur", "Celica": "Brunhilda", "Riktor": "Richter"}
    legacy_to_canonical = {"Arthur": "Mortos", "Brunhilda": "Celica", "Richter": "Riktor"}
    role_fallback = {
        "Fighter": "DS_Lane",
        "Warrior": "DS_Lane",
        "Assassin": "Jungle",
        "Mage": "Mid",
        "Carry": "Dragon_Lane",
        "Marksman": "Dragon_Lane",
        "Support": "Roam",
        "Tank": "Roam",
    }

    def normalize_role(r: str) -> str:
        aliases = {"Warrior": "Fighter", "Marksman": "Carry"}
        return aliases.get(r, r)

    lane_cols = [
        ("DS_Lane", "DS_Lane_Share"),
        ("Jungle", "Jungle_Share"),
        ("Mid", "Mid_Share"),
        ("Dragon_Lane", "Dragon_Lane_Share"),
        ("Roam", "Roam_Share"),
    ]
    draft_lane_cols = [
        ("DS_Lane", "ds_lane_picks"),
        ("Jungle", "jungle_picks"),
        ("Mid", "mid_picks"),
        ("Dragon_Lane", "dragon_lane_picks"),
        ("Roam", "roam_picks"),
    ]

    for i, name in enumerate(predictor.hero_names):
        lookup_name = legacy_to_canonical.get(name, name)
        role = "Fighter"
        tier = "C"
        rank = 999
        main_pro_lane = "DS_Lane"
        lane = "DS_Lane"
        presence_rate = 0.0
        pick_rate = 0.0
        ban_rate = 0.0
        win_rate = 50.0
        total_picks = 0
        total_bans = 0

        if tier_stats_df is not None and lookup_name in tier_stats_df.index:
            t_row = tier_stats_df.loc[lookup_name]
            if isinstance(t_row, pd.DataFrame):
                t_row = t_row.iloc[0]
            rank = int(t_row["Rank"]) if pd.notna(t_row.get("Rank")) else 999
            tier = str(t_row["Tier_2026"]) if pd.notna(t_row.get("Tier_2026")) else "C"
            role = normalize_role(str(t_row["Primary_Role"])) if pd.notna(t_row.get("Primary_Role")) else "Fighter"
            main_pro_lane = str(t_row["Main_Pro_Lane"]) if pd.notna(t_row.get("Main_Pro_Lane")) else "Unpicked"
            presence_col = (
                "Presence_Rate"
                if pd.notna(t_row.get("Presence_Rate"))
                else ("Annual_Presence" if pd.notna(t_row.get("Annual_Presence")) else None)
            )
            if presence_col is not None:
                presence_rate = round(float(t_row[presence_col]) * 100, 1)
            if pd.notna(t_row.get("Pick_Rate")):
                pick_rate = round(float(t_row["Pick_Rate"]) * 100, 1)
            if pd.notna(t_row.get("Ban_Rate")):
                ban_rate = round(float(t_row["Ban_Rate"]) * 100, 1)
            if pd.notna(t_row.get("Win_Rate")):
                win_rate = round(float(t_row["Win_Rate"]) * 100, 1)
            if pd.notna(t_row.get("Total_Picks")):
                total_picks = int(t_row["Total_Picks"])
            if pd.notna(t_row.get("Total_Bans")):
                total_bans = int(t_row["Total_Bans"])

            if main_pro_lane == "Unpicked":
                lane = role_fallback.get(role, "DS_Lane")
            else:
                active_lanes = [main_pro_lane]
                for lname, col in lane_cols:
                    if lname != main_pro_lane and pd.notna(t_row.get(col)) and float(t_row[col]) >= 0.15:
                        active_lanes.append(lname)
                lane = ", ".join(active_lanes)
        elif summary_df is not None and lookup_name in summary_df.index:
            row = summary_df.loc[lookup_name]
            if isinstance(row, pd.DataFrame):
                row = row.iloc[0]
            role = normalize_role(str(row["primary_role"])) if pd.notna(row.get("primary_role")) else "Fighter"
            tier = str(row["meta_tier_2026"]) if pd.notna(row.get("meta_tier_2026")) else "C"
            lane = role_fallback.get(role, "DS_Lane")
            main_pro_lane = lane
            if pd.notna(row.get("pro_win_rate_2026")):
                win_rate = round(float(row["pro_win_rate_2026"]), 1)
            if pd.notna(row.get("pro_pick_rate_2026")):
                pick_rate = round(float(row["pro_pick_rate_2026"]), 1)
            if pd.notna(row.get("pro_ban_rate_2026")):
                ban_rate = round(float(row["pro_ban_rate_2026"]), 1)
            presence_rate = round(pick_rate + ban_rate, 1)

            if draft_stats_df is not None and lookup_name in draft_stats_df.index:
                d_row = draft_stats_df.loc[lookup_name]
                if isinstance(d_row, pd.DataFrame):
                    d_row = d_row.iloc[0]
                if pd.notna(d_row.get("picks")):
                    total_picks = int(d_row["picks"])
                b1 = int(d_row["bans_phase1"]) if pd.notna(d_row.get("bans_phase1")) else 0
                b2 = int(d_row["bans_phase2"]) if pd.notna(d_row.get("bans_phase2")) else 0
                total_bans = b1 + b2
                if pd.notna(d_row.get("main_pro_lane")) and str(d_row["main_pro_lane"]) != "Unpicked":
                    main_pro_lane = str(d_row["main_pro_lane"])
                    lane_totals = [float(d_row[col]) if pd.notna(d_row.get(col)) else 0.0 for _, col in draft_lane_cols]
                    sum_lanes = sum(lane_totals)
                    active_lanes = [main_pro_lane]
                    if sum_lanes > 0:
                        for (lname, _), val in zip(draft_lane_cols, lane_totals):
                            if lname != main_pro_lane and (val / sum_lanes) >= 0.15:
                                active_lanes.append(lname)
                    lane = ", ".join(active_lanes)

        if name in tier_overrides:
            tier = tier_overrides[name]
        elif lookup_name in tier_overrides:
            tier = tier_overrides[lookup_name]

        tier_reason = tier_reasons.get(name) or tier_reasons.get(lookup_name) or ""

        img_url = (
            images_dict.get(name)
            or images_dict.get(legacy_to_canonical.get(name, ""))
            or images_dict.get(canonical_to_legacy.get(name, ""))
        )
        hero_details_cache.append(
            {
                "id": i,
                "name": name,
                "role": role,
                "lane": lane,
                "main_pro_lane": main_pro_lane,
                "tier": tier,
                "rank": rank,
                "presence_rate": presence_rate,
                "win_rate": win_rate,
                "pick_rate": pick_rate,
                "ban_rate": ban_rate,
                "total_picks": total_picks,
                "total_bans": total_bans,
                "tier_reason": tier_reason,
                "image_url": img_url,
            }
        )

    # Assign fallback 1..N presence ranks when exports CSV is absent (e.g. inside Docker container)
    if hero_details_cache and all(h["rank"] == 999 for h in hero_details_cache):
        sorted_by_presence = sorted(
            hero_details_cache,
            key=lambda h: (-h["presence_rate"], -h["pick_rate"], h["name"]),
        )
        for idx, h_entry in enumerate(sorted_by_presence, start=1):
            h_entry["rank"] = idx
except Exception:
    logger.exception("Failed to initialize hero_details_cache; falling back to default catalog")
    hero_details_cache = [
        {"id": i, "name": name, "role": "Fighter", "lane": "DS_Lane", "tier": "A"}
        for i, name in enumerate(predictor.hero_names)
    ]


_PUBLIC_HERO_KEYS = ("id", "name", "role", "lane", "main_pro_lane", "tier", "image_url")
public_hero_details_cache = [{k: h[k] for k in _PUBLIC_HERO_KEYS if k in h} for h in hero_details_cache]
_dev_heroes_json_bytes = json.dumps(
    {
        "count": len(predictor.hero_names),
        "heroes": predictor.hero_names,
        "hero_details": hero_details_cache,
    },
    ensure_ascii=False,
    allow_nan=False,
).encode("utf-8")
_public_heroes_json_bytes = json.dumps(
    {
        "count": len(predictor.hero_names),
        "heroes": predictor.hero_names,
        "hero_details": public_hero_details_cache,
    },
    ensure_ascii=False,
    allow_nan=False,
).encode("utf-8")

dataset_metadata_path = DATA_DIR / "dataset_metadata.json"


def get_dataset_metadata() -> dict | None:
    if dataset_metadata_path.exists():
        try:
            return json.loads(dataset_metadata_path.read_text(encoding="utf-8"))
        except Exception:
            logger.exception("Failed to load dataset_metadata.json")
    return None


_session_lock = threading.Lock()
_db_lock = threading.Lock()
_user_db: UserDatabase | None = None
_auth_rate_limiter = RateLimiter(max_attempts=20, window_seconds=60)
_login_user_limiter = RateLimiter(max_attempts=10, window_seconds=300)
_account_login_limiter = RateLimiter(max_attempts=20, window_seconds=300)
_global_reg_limiter = RateLimiter(max_attempts=40, window_seconds=3600)
_predict_rate_limiter = RateLimiter(max_attempts=120, window_seconds=60)
_survey_rate_limiter = RateLimiter(max_attempts=10, window_seconds=60)
_feedback_rate_limiter = RateLimiter(max_attempts=6, window_seconds=60)
_game_plan_rate_limiter = RateLimiter(max_attempts=120, window_seconds=60)
_billing_rate_limiter = RateLimiter(max_attempts=12, window_seconds=60)
_team_rate_limiter = RateLimiter(max_attempts=40, window_seconds=60)
_sample_analytics_limiter = RateLimiter(max_attempts=60, window_seconds=60)
_scrypt_semaphore = threading.BoundedSemaphore(4)


def get_user_db() -> UserDatabase:
    global _user_db
    target_path = config.paths.app_db_path
    with _db_lock:
        if _user_db is None or _user_db.db_path != target_path:
            _user_db = UserDatabase(target_path)
            _user_db.ensure_schema()
        return _user_db


def _is_trusted_proxy(host: str | None) -> bool:
    if not host:
        return False
    raw = host.strip().lower()
    trusted = getattr(config, "trusted_proxies", ("loopback",))
    if raw == "localhost":
        return "loopback" in trusted or "localhost" in trusted or "127.0.0.1" in trusted
    try:
        ip = ipaddress.ip_address(raw)
    except ValueError:
        return False
    for rule in trusted:
        if rule == "loopback" and ip.is_loopback:
            return True
        if rule == "private" and (ip.is_loopback or ip.is_private):
            return True
        try:
            if "/" in rule:
                if ip in ipaddress.ip_network(rule, strict=False):
                    return True
            elif ip == ipaddress.ip_address(rule):
                return True
        except ValueError:
            continue
    return False


def _parse_valid_ip(raw: str) -> str | None:
    candidate = raw.strip()
    if not candidate:
        return None
    try:
        return str(ipaddress.ip_address(candidate))
    except ValueError:
        return None


def _client_ip(request: Request) -> str:
    peer = request.client.host if request.client else ""
    if _is_trusted_proxy(peer):
        cf_ip = request.headers.get("cf-connecting-ip", "").strip()
        if cf_ip:
            valid_cf = _parse_valid_ip(cf_ip.split(",")[0])
            if valid_cf:
                return valid_cf
        xff = request.headers.get("x-forwarded-for", "").strip()
        if xff:
            parts = [p.strip() for p in xff.split(",") if p.strip()]
            for candidate in reversed(parts):
                valid_ip = _parse_valid_ip(candidate)
                if valid_ip and not _is_trusted_proxy(valid_ip):
                    return valid_ip
            for candidate in reversed(parts):
                valid_ip = _parse_valid_ip(candidate)
                if valid_ip:
                    return valid_ip
    return peer or "unknown"


def _is_https_request(request: Request) -> bool:
    if request.url.scheme == "https":
        return True
    peer = request.client.host if request.client else ""
    if _is_trusted_proxy(peer):
        proto = request.headers.get("x-forwarded-proto", "").split(",")[0].strip().lower()
        if proto == "https":
            return True
    if config.is_production:
        host = (request.url.hostname or request.headers.get("host", "")).split(":")[0].strip().lower()
        if host and host not in {"127.0.0.1", "localhost", "testserver"}:
            return True
    return False


def _set_session_cookie(response: Response, request: Request, token: str) -> None:
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        max_age=SESSION_TTL_SECONDS,
        httponly=True,
        samesite="lax",
        secure=_is_https_request(request),
        path="/",
    )


def _clear_session_cookie(response: Response, request: Request) -> None:
    response.delete_cookie(
        key=SESSION_COOKIE_NAME,
        httponly=True,
        samesite="lax",
        secure=_is_https_request(request),
        path="/",
    )


def _has_paid_access(username: str, pass_status: object | None) -> bool:
    """Single source of truth for Pro access when billing is on: a live pass or an admin account."""
    return pass_status is not None or config.is_admin_username(username)


def _to_user_schema(user: AuthUser, auth_ctx: dict | None = None) -> AuthUserSchema:
    if config.billing_enabled:
        ctx = auth_ctx or get_user_db().get_auth_user_context(user.id, None, True, include_survey=False)
        pass_status = ctx["pass_status"]
        draft_history_limit = ctx["draft_history_limit"]
        practice_history_limit = ctx["practice_history_limit"]
    else:
        pass_status = None
        draft_history_limit = None
        practice_history_limit = None
    return AuthUserSchema(
        id=user.id,
        username=user.username,
        display_name=user.display_name,
        email=user.email,
        auth_provider=user.auth_provider,  # type: ignore[arg-type]
        display_name_is_custom=user.display_name_is_custom,
        display_label=user.display_label,
        display_name_changes_remaining=user.display_name_changes_remaining,
        display_name_next_change_at=user.display_name_next_change_at,
        stripe_sandbox_enabled=config.billing_enabled,
        stripe_livemode=config.stripe_livemode,
        draft_history_limit=draft_history_limit,
        practice_history_limit=practice_history_limit,
        is_paid=_has_paid_access(user.username, pass_status) if config.billing_enabled else False,
        pass_tier=pass_status[0] if pass_status else None,  # type: ignore[arg-type]
        pass_source=pass_status[1] if pass_status else None,  # type: ignore[arg-type]
        pass_expires_at=pass_status[2] if pass_status else None,
    )


def get_optional_user(
    session_token: str | None = Cookie(default=None, alias=SESSION_COOKIE_NAME),
) -> AuthUser | None:
    if not session_token:
        return None
    return get_user_db().get_user_by_token(session_token)


def get_required_user(user: AuthUser | None = Depends(get_optional_user)) -> AuthUser:
    if user is None:
        raise HTTPException(status_code=401, detail="Authentication required")
    return user


def get_admin_user(user: AuthUser | None = Depends(get_optional_user)) -> AuthUser:
    if user is None or not config.is_admin_username(user.username):
        raise HTTPException(status_code=404, detail="Not Found")
    return user


def require_development() -> None:
    if config.is_production:
        raise HTTPException(status_code=404, detail="Not Found")


@app.get("/health", response_model=HealthResponse, response_model_exclude_none=True)
def health_check():
    model_loaded = predictor.inference_model is not None
    if config.is_production:
        return HealthResponse(
            status="healthy",
            model_loaded=model_loaded,
        )
    return HealthResponse(
        status="healthy",
        model_loaded=model_loaded,
        architecture=predictor.architecture,
        num_heroes=len(predictor.hero_names),
        val_loss=round(predictor.val_loss, 5),
        dataset_metadata=get_dataset_metadata(),
    )


@app.get("/heroes")
def list_heroes():
    payload = _public_heroes_json_bytes if config.is_production else _dev_heroes_json_bytes
    return Response(
        content=payload,
        media_type="application/json",
        headers={"Cache-Control": "public, max-age=3600"},
    )


@app.get("/draft/steps")
def get_draft_steps():
    return {
        "steps": [
            {
                "step": s[0],
                "phase": s[1],
                "action": "pick" if s[2] == 1 else "ban",
                "side": "blue" if s[3] == 0 else "red",
            }
            for s in DRAFT_STEPS
        ]
    }


_OAUTH_STATE_COOKIE_NAME = "rov_oauth_state"
_OAUTH_STATE_TTL_SECONDS = 600


def _oauth_secret_for(provider: str) -> str:
    return config.discord_client_secret if provider == "discord" else config.google_client_secret


def _sign_oauth_state(provider: str, payload: dict[str, object]) -> str:
    raw = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
    b64 = base64.urlsafe_b64encode(raw).decode("ascii")
    secret = _oauth_secret_for(provider).encode("utf-8")
    sig = hmac.new(secret, b64.encode("ascii"), hashlib.sha256).hexdigest()
    return f"{b64}.{sig}"


def _verify_oauth_state(provider: str, token: str | None) -> dict[str, object] | None:
    if not token or "." not in token:
        return None
    b64, _, sig = token.partition(".")
    secret = _oauth_secret_for(provider).encode("utf-8")
    expected = hmac.new(secret, b64.encode("ascii"), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(sig, expected):
        return None
    try:
        padded = b64 + "=" * (-len(b64) % 4)
        parsed = json.loads(base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8"))
    except Exception:
        return None
    if (
        not isinstance(parsed, dict)
        or parsed.get("provider") != provider
        or int(parsed.get("exp") or 0) <= int(time.time())
    ):
        return None
    return parsed


def _resolve_oauth_redirect_uri(request: Request, provider: str, explicit_uri: str, route_name: str) -> str:
    if explicit_uri:
        return explicit_uri
    host = (request.headers.get("host") or request.url.netloc or "").strip()
    if host:
        scheme = "https" if _is_https_request(request) else request.url.scheme
        candidate = f"{scheme}://{host}"
        if _is_same_or_allowed_origin(request, candidate) or not config.is_production:
            return f"{candidate}/auth/{provider}/callback"
    return str(request.url_for(route_name))


def _auth_status_response(user: AuthUser | None) -> AuthStatusResponse:
    promo_until = config.free_promo_until_ts if config.free_promo_active else None
    if user is None:
        return AuthStatusResponse(
            authenticated=False,
            user=None,
            google_login_enabled=config.google_oauth_enabled,
            discord_login_enabled=config.discord_oauth_enabled,
            pricing_survey_answered=False,
            pricing_survey_choice=None,
            is_admin=False,
            stripe_sandbox_enabled=config.billing_enabled,
            stripe_livemode=config.stripe_livemode,
            free_promo_until=promo_until,
        )
    auth_ctx = get_user_db().get_auth_user_context(
        user.id,
        promo_until,
        config.billing_enabled,
        include_survey=True,
    )
    survey_choice = auth_ctx["survey_choice"]
    show_promo_until = promo_until if promo_until is not None and auth_ctx["promo_claimable"] else None
    return AuthStatusResponse(
        authenticated=True,
        user=_to_user_schema(user, auth_ctx=auth_ctx),
        google_login_enabled=config.google_oauth_enabled,
        discord_login_enabled=config.discord_oauth_enabled,
        pricing_survey_answered=survey_choice is not None,
        pricing_survey_choice=survey_choice,  # type: ignore[arg-type]
        is_admin=config.is_admin_username(user.username),
        stripe_sandbox_enabled=config.billing_enabled,
        stripe_livemode=config.stripe_livemode,
        free_promo_until=show_promo_until,
    )


def _start_oauth_login(
    request: Request,
    provider: str,
    authorize_url: str,
    client_id: str,
    redirect_uri: str,
    scope: str,
    extra_params: dict[str, str] | None = None,
) -> RedirectResponse:
    client_ip = _client_ip(request)
    if not _auth_rate_limiter.check_and_record(f"oauth:{provider}:{client_ip}"):
        raise HTTPException(status_code=429, detail="Too many login attempts, please try again in a minute")

    state = secrets.token_urlsafe(24)
    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest()).rstrip(b"=").decode("ascii")
    query_params: dict[str, str] = {
        "client_id": client_id,
        "redirect_uri": redirect_uri,
        "response_type": "code",
        "scope": scope,
        "state": state,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
    }
    if extra_params:
        query_params.update(extra_params)

    resp = RedirectResponse(url=f"{authorize_url}?{urlencode(query_params)}", status_code=302)
    signed_state = _sign_oauth_state(
        provider,
        {
            "provider": provider,
            "state": state,
            "verifier": verifier,
            "exp": int(time.time()) + _OAUTH_STATE_TTL_SECONDS,
        },
    )
    resp.set_cookie(
        key=_OAUTH_STATE_COOKIE_NAME,
        value=signed_state,
        max_age=_OAUTH_STATE_TTL_SECONDS,
        httponly=True,
        samesite="lax",
        secure=_is_https_request(request),
        path=f"/auth/{provider}",
    )
    return resp


def _oauth_error_redirect(request: Request, provider: str, reason: str) -> RedirectResponse:
    resp = RedirectResponse(url=f"/?auth_error={reason}", status_code=302)
    resp.delete_cookie(
        key=_OAUTH_STATE_COOKIE_NAME,
        httponly=True,
        samesite="lax",
        secure=_is_https_request(request),
        path=f"/auth/{provider}",
    )
    return resp


def _oauth_success_redirect(request: Request, provider: str, session_token: str) -> RedirectResponse:
    resp = RedirectResponse(url="/", status_code=302)
    _set_session_cookie(resp, request, session_token)
    resp.delete_cookie(
        key=_OAUTH_STATE_COOKIE_NAME,
        httponly=True,
        samesite="lax",
        secure=_is_https_request(request),
        path=f"/auth/{provider}",
    )
    return resp


def _read_public_text_asset(filename: str) -> str | None:
    """Read a static public text file from built dist first, falling back to src/frontend/public."""
    for candidate in (FRONTEND_DIST / filename, FRONTEND_DIR / "public" / filename):
        if candidate.is_file():
            return candidate.read_text(encoding="utf-8")
    return None


@app.get("/privacy", response_class=HTMLResponse)
def privacy_policy():
    content = _read_public_text_asset("privacy.html")
    if content is not None:
        return HTMLResponse(content=content, status_code=200)
    raise HTTPException(status_code=404, detail="Privacy policy page not found")


@app.get("/robots.txt", response_class=PlainTextResponse)
def robots_txt():
    content = _read_public_text_asset("robots.txt")
    if content is not None:
        return PlainTextResponse(content=content, status_code=200)
    raise HTTPException(status_code=404, detail="robots.txt not found")


@app.get("/sitemap.xml")
def sitemap_xml():
    content = _read_public_text_asset("sitemap.xml")
    if content is not None:
        return Response(content=content, media_type="application/xml; charset=utf-8", status_code=200)
    raise HTTPException(status_code=404, detail="sitemap.xml not found")


@app.get("/auth/me", response_model=AuthStatusResponse)
def auth_me(user: AuthUser | None = Depends(get_optional_user)):
    return _auth_status_response(user)


@app.put("/auth/profile", response_model=AuthStatusResponse)
def auth_update_profile(
    payload: AuthProfileRequest,
    user: AuthUser | None = Depends(get_optional_user),
) -> AuthStatusResponse:
    if user is None:
        raise HTTPException(status_code=401, detail="Session expired or logged out")
    if user.id != payload.user_id:
        raise HTTPException(status_code=409, detail="Active account changed in another session")
    try:
        updated = get_user_db().update_display_name(user, payload.display_name)
    except DisplayNameCooldownError as exc:
        raise HTTPException(
            status_code=429,
            detail={"code": "display_name_cooldown", "available_at": exc.available_at},
            headers={"Retry-After": str(exc.retry_after)},
        ) from exc
    if updated is None:
        raise HTTPException(status_code=401, detail="Account no longer exists")
    return _auth_status_response(updated)


@app.post("/auth/register", response_model=AuthStatusResponse, status_code=201)
def auth_register(payload: AuthRegisterRequest, request: Request, response: Response):
    client_ip = _client_ip(request)
    if not _auth_rate_limiter.check_and_record(f"reg:{client_ip}"):
        raise HTTPException(status_code=429, detail="Too many attempts, please try again in a minute")
    if config.is_production and not _global_reg_limiter.check_allowed("global:reg"):
        raise HTTPException(status_code=503, detail="Registration is temporarily unavailable, please try again later")
    db = get_user_db()
    if not _scrypt_semaphore.acquire(timeout=2.0):
        raise HTTPException(status_code=503, detail="Authentication service busy, please try again shortly")
    try:
        user = db.register_user(
            payload.username,
            payload.password,
            payload.display_name,
        )
    except ValueError as exc:
        status = 409 if "already taken" in str(exc).lower() else 400
        raise HTTPException(status_code=status, detail=str(exc)) from exc
    except RuntimeError as exc:
        detail = "Registration is temporarily unavailable" if config.is_production else str(exc)
        raise HTTPException(status_code=503, detail=detail) from exc
    finally:
        _scrypt_semaphore.release()
    if config.is_production:
        _global_reg_limiter.check_and_record("global:reg")
    token = db.create_session(user.id)
    _set_session_cookie(response, request, token)
    return _auth_status_response(user)


@app.post("/auth/login", response_model=AuthStatusResponse)
def auth_login(payload: AuthLoginRequest, request: Request, response: Response):
    client_ip = _client_ip(request)
    norm_user = payload.username.strip().lower()
    if not _auth_rate_limiter.check_and_record(f"login:{client_ip}"):
        raise HTTPException(status_code=429, detail="Too many login attempts, please try again in a minute")
    login_pair_key = f"pair:{client_ip}:{norm_user}"
    account_key = f"acct:{norm_user}"
    if config.is_production and (
        not _login_user_limiter.check_allowed(login_pair_key) or not _account_login_limiter.check_allowed(account_key)
    ):
        raise HTTPException(status_code=429, detail="Too many failed login attempts, please wait a few minutes")
    db = get_user_db()
    if not _scrypt_semaphore.acquire(timeout=2.0):
        raise HTTPException(status_code=503, detail="Authentication service busy, please try again shortly")
    try:
        user = db.authenticate_user(payload.username, payload.password)
    finally:
        _scrypt_semaphore.release()
    if user is None:
        if config.is_production:
            _login_user_limiter.check_and_record(login_pair_key)
            _account_login_limiter.check_and_record(account_key)
        raise HTTPException(status_code=401, detail="Invalid username or password")
    token = db.create_session(user.id)
    _set_session_cookie(response, request, token)
    return _auth_status_response(user)


@app.get("/auth/google/login")
def auth_google_login(request: Request):
    if not config.google_oauth_enabled:
        raise HTTPException(status_code=503, detail="Google login is not configured")
    redirect_uri = _resolve_oauth_redirect_uri(request, "google", config.google_redirect_uri, "auth_google_callback")
    return _start_oauth_login(
        request,
        "google",
        "https://accounts.google.com/o/oauth2/v2/auth",
        config.google_client_id,
        redirect_uri,
        "openid email profile",
        extra_params={"prompt": "select_account"},
    )


@app.get("/auth/google/callback", name="auth_google_callback")
def auth_google_callback(
    request: Request,
    code: str | None = None,
    state: str | None = None,
    error: str | None = None,
    oauth_cookie: str | None = Cookie(default=None, alias=_OAUTH_STATE_COOKIE_NAME),
):
    if not config.google_oauth_enabled:
        return _oauth_error_redirect(request, "google", "google_unavailable")
    if error:
        return _oauth_error_redirect(
            request, "google", "google_cancelled" if error == "access_denied" else "google_failed"
        )
    if not _auth_rate_limiter.check_and_record(f"gcb:{_client_ip(request)}"):
        return _oauth_error_redirect(request, "google", "rate_limited")

    stored = _verify_oauth_state("google", oauth_cookie)
    if not stored or not code or not state or not hmac.compare_digest(str(stored.get("state") or ""), state):
        return _oauth_error_redirect(request, "google", "invalid_state")

    verifier = str(stored.get("verifier") or "")
    redirect_uri = _resolve_oauth_redirect_uri(request, "google", config.google_redirect_uri, "auth_google_callback")
    try:
        token_resp = httpx.post(
            "https://oauth2.googleapis.com/token",
            data={
                "code": code,
                "client_id": config.google_client_id,
                "client_secret": config.google_client_secret,
                "redirect_uri": redirect_uri,
                "grant_type": "authorization_code",
                "code_verifier": verifier,
            },
            timeout=10.0,
        )
        token_data = token_resp.json()
        raw_id_token = str(token_data.get("id_token") or "")
        if token_resp.status_code >= 400 or not raw_id_token:
            return _oauth_error_redirect(request, "google", "google_failed")

        id_info = google_id_token.verify_oauth2_token(
            raw_id_token,
            google_auth_requests.Request(),
            config.google_client_id,
            clock_skew_in_seconds=60,
        )
        if id_info.get("iss") not in {"accounts.google.com", "https://accounts.google.com"}:
            return _oauth_error_redirect(request, "google", "google_failed")
        if id_info.get("email_verified") is not True:
            return _oauth_error_redirect(request, "google", "email_unverified")

        sub = str(id_info.get("sub") or "")
        email = str(id_info.get("email") or "")
        display_name = str(id_info.get("name") or "")
        db = get_user_db()
        user = db.upsert_google_user(sub, email, display_name)
        session_token = db.create_session(user.id)
    except RuntimeError:
        return _oauth_error_redirect(request, "google", "registration_full")
    except Exception:
        logging.getLogger(__name__).exception("Google OAuth callback error")
        return _oauth_error_redirect(request, "google", "google_failed")

    return _oauth_success_redirect(request, "google", session_token)


@app.get("/auth/discord/login")
def auth_discord_login(request: Request):
    if not config.discord_oauth_enabled:
        raise HTTPException(status_code=503, detail="Discord login is not configured")
    redirect_uri = _resolve_oauth_redirect_uri(request, "discord", config.discord_redirect_uri, "auth_discord_callback")
    return _start_oauth_login(
        request,
        "discord",
        "https://discord.com/oauth2/authorize",
        config.discord_client_id,
        redirect_uri,
        "identify email",
    )


@app.get("/auth/discord/callback", name="auth_discord_callback")
def auth_discord_callback(
    request: Request,
    code: str | None = None,
    state: str | None = None,
    error: str | None = None,
    oauth_cookie: str | None = Cookie(default=None, alias=_OAUTH_STATE_COOKIE_NAME),
):
    if not config.discord_oauth_enabled:
        return _oauth_error_redirect(request, "discord", "discord_unavailable")
    if error:
        return _oauth_error_redirect(
            request, "discord", "discord_cancelled" if error == "access_denied" else "discord_failed"
        )
    if not _auth_rate_limiter.check_and_record(f"dcb:{_client_ip(request)}"):
        return _oauth_error_redirect(request, "discord", "rate_limited")

    stored = _verify_oauth_state("discord", oauth_cookie)
    if not stored or not code or not state or not hmac.compare_digest(str(stored.get("state") or ""), state):
        return _oauth_error_redirect(request, "discord", "discord_invalid_state")

    verifier = str(stored.get("verifier") or "")
    redirect_uri = _resolve_oauth_redirect_uri(request, "discord", config.discord_redirect_uri, "auth_discord_callback")
    try:
        token_resp = httpx.post(
            "https://discord.com/api/oauth2/token",
            data={
                "client_id": config.discord_client_id,
                "client_secret": config.discord_client_secret,
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": redirect_uri,
                "code_verifier": verifier,
            },
            headers={"Content-Type": "application/x-www-form-urlencoded"},
            timeout=10.0,
        )
        token_data = token_resp.json()
        access_token = str(token_data.get("access_token") or "")
        if token_resp.status_code >= 400 or not access_token:
            return _oauth_error_redirect(request, "discord", "discord_failed")

        profile_resp = httpx.get(
            "https://discord.com/api/users/@me",
            headers={"Authorization": f"Bearer {access_token}"},
            timeout=10.0,
        )
        profile = profile_resp.json()
        if profile_resp.status_code >= 400 or not isinstance(profile, dict) or not profile.get("id"):
            return _oauth_error_redirect(request, "discord", "discord_failed")

        discord_id = str(profile["id"])
        discord_username = str(profile.get("username") or "")
        display_name = str(profile.get("global_name") or discord_username or "")
        email = str(profile.get("email") or "") or None
        email_verified = bool(profile.get("verified"))
        db = get_user_db()
        user = db.upsert_oauth_user(
            "discord",
            discord_id,
            email=email,
            preferred_username=discord_username,
            display_name=display_name,
            email_verified=email_verified,
        )
        session_token = db.create_session(user.id)
    except RuntimeError:
        return _oauth_error_redirect(request, "discord", "registration_full")
    except Exception:
        logging.getLogger(__name__).exception("Discord OAuth callback error")
        return _oauth_error_redirect(request, "discord", "discord_failed")

    return _oauth_success_redirect(request, "discord", session_token)


@app.post("/auth/logout", response_model=AuthStatusResponse)
def auth_logout(
    request: Request,
    response: Response,
    session_token: str | None = Cookie(default=None, alias=SESSION_COOKIE_NAME),
):
    if session_token:
        get_user_db().delete_session(session_token)
    _clear_session_cookie(response, request)
    return _auth_status_response(None)


def _verify_expected_user(user: AuthUser | None, expected_user: str | None) -> None:
    """Reject stale/cross-tab requests when the client expects a specific logged-in username."""
    if not expected_user:
        return
    expected = expected_user.strip().lower()
    if not expected:
        return
    if user is None:
        raise HTTPException(status_code=401, detail="Session expired or logged out")
    if user.username.lower() != expected:
        raise HTTPException(status_code=409, detail="Active account changed in another session")


@app.get("/inbox", response_model=InboxResponse)
def get_inbox(
    guest: bool = False,
    user: AuthUser | None = Depends(get_optional_user),
    x_expected_user: str | None = Header(default=None),
):
    _verify_expected_user(user, x_expected_user)
    return get_user_db().get_inbox_messages(user.id if user and not guest else None)


@app.post("/inbox/read", status_code=204)
def mark_inbox_read(
    payload: InboxReadRequest,
    user: AuthUser = Depends(get_required_user),
    x_expected_user: str | None = Header(default=None),
):
    _verify_expected_user(user, x_expected_user)
    get_user_db().mark_inbox_read(user.id, payload.message_ids)


def require_billing_enabled() -> None:
    if not config.billing_enabled:
        raise HTTPException(status_code=404, detail="Not Found")


require_stripe_sandbox = require_billing_enabled


def _billing_request_origin(request: Request) -> str:
    raw_origin = request.headers.get("origin")
    if raw_origin:
        origin = _extract_origin(raw_origin)
    else:
        origin = _extract_origin(str(request.base_url))
        if origin and config.is_production and _is_https_request(request) and origin.startswith("http://"):
            origin = "https://" + origin[len("http://") :]
    parsed = urlparse(origin) if origin else None
    allowed = {o.rstrip("/").lower() for o in config.cors_origins}
    if config.is_production:
        if not origin or parsed is None or parsed.scheme != "https" or origin not in allowed:
            raise HTTPException(status_code=403, detail="Invalid checkout origin")
        return origin
    if (
        not origin
        or parsed is None
        or parsed.hostname not in {"localhost", "127.0.0.1", "::1"}
        or origin not in allowed
    ):
        raise HTTPException(status_code=403, detail="Invalid checkout origin")
    return origin


@app.get("/billing", response_model=BillingSummary, dependencies=[Depends(require_stripe_sandbox)])
def billing_summary(
    user: AuthUser = Depends(get_required_user), x_expected_user: str | None = Header(default=None)
) -> BillingSummary:
    _verify_expected_user(user, x_expected_user)
    promo_until = config.free_promo_until_ts if config.free_promo_active else None
    active_pass, orders, pass_status, promo_claimable = get_user_db().get_billing_snapshot(user.id, promo_until)
    current = BillingPass(**dict(active_pass), source=pass_status[1] if pass_status else None) if active_pass else None  # type: ignore[arg-type]
    return BillingSummary(
        packages=[
            BillingPackage(tier=tier, days=days, amount=amount)
            for (tier, days), amount in PRICE_SATANG.items()
            if (current is None or current.is_owner)
            and billing_purchase_block(current.tier if current else None, tier) is None
        ],
        active_pass=current,
        orders=[BillingOrder(**dict(order)) for order in orders],
        promo_claimable=promo_claimable,
        promo_expires_at=promo_until if promo_claimable else None,
        is_owner_account=config.is_admin_username(user.username),
    )


@app.post("/billing/promo/claim", response_model=BillingPass, dependencies=[Depends(require_stripe_sandbox)])
def claim_free_pro_promo(body: PromoClaimRequest, user: AuthUser = Depends(get_required_user)) -> BillingPass:
    _verify_expected_user(user, body.expected_username)
    if not _billing_rate_limiter.check_and_record(f"billing:{user.id}"):
        raise HTTPException(status_code=429, detail="Too many checkout requests")
    promo_until = config.free_promo_until_ts if config.free_promo_active else None
    try:
        claimed = get_user_db().claim_free_pro_promo(user.id, promo_until)
    except ValueError as error:
        reason = str(error)
        status_code = 410 if reason == "promo_ended" else 409
        raise HTTPException(status_code=status_code, detail=reason) from error
    return BillingPass(**claimed)


@app.post("/billing/checkout", response_model=CheckoutResponse, dependencies=[Depends(require_stripe_sandbox)])
def start_billing_checkout(
    body: CheckoutRequest, request: Request, user: AuthUser = Depends(get_required_user)
) -> CheckoutResponse:
    origin = _billing_request_origin(request)
    _verify_expected_user(user, body.expected_username)
    if not _billing_rate_limiter.check_and_record(f"billing:{user.id}"):
        raise HTTPException(status_code=429, detail="Too many checkout requests")
    db = get_user_db()
    livemode = config.stripe_livemode
    try:
        order = db.reserve_billing_order(user.id, body.tier, body.days, PRICE_SATANG[(body.tier, body.days)], origin)
        session = checkout_session(
            make_stripe_client(config.stripe_secret_key),
            db,
            order,
            livemode=livemode,
            customer_email=user.email,
        )
        if session.status != "open":
            apply_checkout_result(db, session, "", expected_livemode=livemode)
            return CheckoutResponse(url=None)
        return CheckoutResponse(url=hosted_checkout_url(session, expected_livemode=livemode))
    except stripe.StripeError as error:
        logger.warning("Billing checkout failed (%s)", type(error).__name__)
        raise HTTPException(status_code=502, detail="Stripe checkout unavailable") from error
    except ValueError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@app.post("/billing/orders/{order_id}/cancel", status_code=204, dependencies=[Depends(require_stripe_sandbox)])
def cancel_billing_checkout(
    order_id: str, body: CancelCheckoutRequest, request: Request, user: AuthUser = Depends(get_required_user)
) -> None:
    _billing_request_origin(request)
    _verify_expected_user(user, body.expected_username)
    if not _billing_rate_limiter.check_and_record(f"billing:{user.id}"):
        raise HTTPException(status_code=429, detail="Too many checkout requests")
    db = get_user_db()
    order = db.get_billing_order(user.id, order_id)
    if order is None:
        raise HTTPException(status_code=404, detail="Order not found")
    if order["status"] != "pending":
        return
    if not order["stripe_session_id"]:
        if db.close_uncreated_billing_order(order["id"]):
            return
        order = db.get_billing_order(user.id, order_id)
        if order is None or order["status"] != "pending":
            return
    client = make_stripe_client(config.stripe_secret_key)
    livemode = config.stripe_livemode
    try:
        session = checkout_session(client, db, order, livemode=livemode)
        if session.status == "open":
            try:
                session = client.v1.checkout.sessions.expire(session.id)
            except stripe.InvalidRequestError:
                # A payment can complete between retrieval and expiration.
                session = client.v1.checkout.sessions.retrieve(session.id)
        apply_checkout_result(db, session, "", expected_livemode=livemode)
    except stripe.StripeError as error:
        logger.warning("Billing checkout cancellation failed (%s)", type(error).__name__)
        raise HTTPException(status_code=502, detail="Stripe checkout unavailable") from error
    except ValueError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    if session.status == "open" or (session.status == "complete" and session.payment_status != "paid"):
        raise HTTPException(status_code=409, detail="checkout_pending")


@app.post("/billing/webhook", status_code=204, dependencies=[Depends(require_stripe_sandbox)])
async def billing_webhook(request: Request, stripe_signature: str = Header(default="")) -> None:
    payload = await request.body()
    livemode = config.stripe_livemode
    try:
        event = stripe.Webhook.construct_event(payload, stripe_signature, config.stripe_webhook_secret)
        if event.type in BILLING_EVENT_TYPES:
            await run_in_threadpool(
                apply_checkout_result, get_user_db(), event.data.object, event.type, expected_livemode=livemode
            )
    except (ValueError, sqlite3.IntegrityError, stripe.SignatureVerificationError) as error:
        logger.warning("Rejected billing checkout event (%s)", type(error).__name__)
        raise HTTPException(status_code=400, detail="Invalid Stripe event") from error


def _require_team_user(
    request: Request,
    user: AuthUser = Depends(get_required_user),
    x_expected_user: str | None = Header(default=None),
) -> AuthUser:
    _verify_expected_user(user, x_expected_user)
    if request.method != "GET":
        _billing_request_origin(request)
        if not _team_rate_limiter.check_and_record(f"team:{user.id}"):
            raise HTTPException(status_code=429, detail="Too many team requests")
    return user


@app.get("/billing/team", response_model=TeamOverview, dependencies=[Depends(require_stripe_sandbox)])
def team_overview(user: AuthUser = Depends(_require_team_user)) -> dict:
    return get_user_db().team_overview(user.id)


@app.post("/billing/team/invite", status_code=204, dependencies=[Depends(require_stripe_sandbox)])
def team_invite(body: TeamInviteRequest, user: AuthUser = Depends(_require_team_user)) -> None:
    try:
        get_user_db().invite_team_member(user.id, body.username)
    except PermissionError as error:
        raise HTTPException(status_code=403, detail=str(error)) from error
    except ValueError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@app.post("/billing/team/history", status_code=204, dependencies=[Depends(require_stripe_sandbox)])
def save_team_history(body: TeamGameRequest, user: AuthUser = Depends(_require_team_user)) -> None:
    try:
        get_user_db().save_team_game(
            user.id, body.owner_id, body.tier, body.source_id, body.game.model_dump() if body.game else None
        )
    except PermissionError as error:
        raise HTTPException(status_code=403, detail=str(error)) from error
    except LookupError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error
    except ValidationError as error:
        raise HTTPException(status_code=422, detail="invalid_team_game") from error
    except ValueError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@app.post(
    "/billing/team/history/batch",
    response_model=TeamSeriesCopyResponse,
    dependencies=[Depends(require_stripe_sandbox)],
)
def save_team_history_batch(
    body: TeamSeriesCopyRequest, user: AuthUser = Depends(_require_team_user)
) -> dict[str, int]:
    try:
        return get_user_db().save_team_games(
            user.id,
            body.owner_id,
            body.tier,
            body.source_ids,
            [game.model_dump() for game in body.games] if body.games else None,
        )
    except PermissionError as error:
        raise HTTPException(status_code=403, detail=str(error)) from error
    except LookupError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error
    except ValidationError as error:
        raise HTTPException(status_code=422, detail="invalid_team_game") from error
    except ValueError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@app.get("/billing/team/history", response_model=list[TeamGame], dependencies=[Depends(require_stripe_sandbox)])
def team_history(user: AuthUser = Depends(_require_team_user)) -> list[dict]:
    try:
        return get_user_db().team_history(user.id)
    except PermissionError as error:
        raise HTTPException(status_code=403, detail=str(error)) from error


def _assign_team_history_tournament(user: AuthUser, game_ids: list[int], body: TeamTournamentAssignment) -> None:
    try:
        get_user_db().assign_team_series_tournaments(
            user.id, game_ids, body.tournament.model_dump() if body.tournament else None
        )
    except PermissionError as error:
        raise HTTPException(status_code=403, detail=str(error)) from error
    except LookupError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error


@app.put("/billing/team/history/tournament", status_code=204, dependencies=[Depends(require_stripe_sandbox)])
def assign_team_history_tournament(
    body: TeamTournamentBatchAssignment, user: AuthUser = Depends(_require_team_user)
) -> None:
    _assign_team_history_tournament(user, body.game_ids, body)


@app.put("/billing/team/history/{game_id}/tournament", status_code=204, dependencies=[Depends(require_stripe_sandbox)])
def assign_team_series_tournament(
    game_id: int, body: TeamTournamentAssignment, user: AuthUser = Depends(_require_team_user)
) -> None:
    _assign_team_history_tournament(user, [game_id], body)


@app.delete("/billing/team/history/{game_id}", status_code=204, dependencies=[Depends(require_stripe_sandbox)])
def delete_team_history(game_id: int, user: AuthUser = Depends(_require_team_user)) -> None:
    try:
        get_user_db().delete_team_game(user.id, game_id)
    except PermissionError as error:
        raise HTTPException(status_code=403, detail=str(error)) from error
    except LookupError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error


@app.put("/billing/team/history/{game_id}/name", status_code=204, dependencies=[Depends(require_stripe_sandbox)])
def rename_team_history_item(
    game_id: int, body: TeamHistoryRename, user: AuthUser = Depends(_require_team_user)
) -> None:
    try:
        get_user_db().rename_team_history_item(user.id, game_id, body.target, body.name)
    except PermissionError as error:
        raise HTTPException(status_code=403, detail=str(error)) from error
    except LookupError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error


@app.put("/billing/team/history/{game_id}/series", status_code=204, dependencies=[Depends(require_stripe_sandbox)])
def edit_team_history_series(
    game_id: int, body: HistorySeriesEdit, user: AuthUser = Depends(_require_team_user)
) -> None:
    try:
        get_user_db().edit_team_history_series(user.id, game_id, body.model_dump(exclude_unset=True))
    except PermissionError as error:
        raise HTTPException(status_code=403, detail=str(error)) from error
    except LookupError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error


@app.post("/billing/team/{action}/{account_id}", status_code=204, dependencies=[Depends(require_stripe_sandbox)])
def update_team(
    action: Literal["accept", "decline", "revoke", "remove", "leave"],
    account_id: int,
    user: AuthUser = Depends(_require_team_user),
) -> None:
    db = get_user_db()
    try:
        if action in ("accept", "decline"):
            db.respond_to_team_invite(user.id, account_id, accept=action == "accept")
        elif action == "leave":
            db.leave_team(user.id, account_id)
        else:
            db.manage_team_member(user.id, account_id, revoke_invite=action == "revoke")
    except PermissionError as error:
        raise HTTPException(status_code=403, detail=str(error)) from error
    except LookupError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error
    except ValueError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@app.get("/billing/hero-pools", response_model=HeroPoolOverview, dependencies=[Depends(require_stripe_sandbox)])
def list_hero_pools(user: AuthUser = Depends(_require_team_user)) -> dict:
    return get_user_db().list_hero_pools(user.id)


@app.put("/billing/hero-pools", response_model=HeroPoolItem, dependencies=[Depends(require_stripe_sandbox)])
def upsert_hero_pool(body: HeroPoolUpsertRequest, user: AuthUser = Depends(_require_team_user)) -> dict:
    try:
        return get_user_db().upsert_hero_pool(
            user.id,
            body.scope,
            body.team_name,
            dict(body.lanes),
            create_only=body.create_only,
            pool_id=body.pool_id,
        )
    except PermissionError as error:
        raise HTTPException(status_code=403, detail=str(error)) from error
    except LookupError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error
    except ValueError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@app.delete("/billing/hero-pools/{pool_id}", status_code=204, dependencies=[Depends(require_stripe_sandbox)])
def delete_hero_pool(pool_id: int, user: AuthUser = Depends(_require_team_user)) -> None:
    try:
        get_user_db().delete_hero_pool(user.id, pool_id)
    except PermissionError as error:
        raise HTTPException(status_code=403, detail=str(error)) from error
    except LookupError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error


@app.get("/draft/session", response_model=DraftSessionStateSchema)
def get_draft_session(
    user: AuthUser | None = Depends(get_optional_user),
    x_expected_user: str | None = Header(default=None, alias="X-Expected-User"),
):
    _verify_expected_user(user, x_expected_user)
    if user is not None:
        raw_user_state = get_user_db().get_user_draft_state(user.id)
        if not raw_user_state:
            return DraftSessionStateSchema()
        try:
            state = DraftSessionStateSchema.model_validate(raw_user_state)
            return state.model_copy(update={"engine": "sota"})
        except Exception:
            return DraftSessionStateSchema()

    if config.is_production:
        return DraftSessionStateSchema()

    session_path = config.paths.draft_session_path
    with _session_lock:
        if not session_path.exists():
            return DraftSessionStateSchema()
        try:
            raw = json.loads(session_path.read_text(encoding="utf-8"))
            state = DraftSessionStateSchema.model_validate(raw)
            return state.model_copy(update={"engine": "sota"})
        except Exception:
            return DraftSessionStateSchema()


@app.put("/draft/session", response_model=DraftSessionStateSchema)
def save_draft_session(
    session: DraftSessionStateSchema,
    background_tasks: BackgroundTasks,
    user: AuthUser | None = Depends(get_optional_user),
    x_expected_user: str | None = Header(default=None, alias="X-Expected-User"),
):
    _verify_expected_user(user, x_expected_user)
    session = session.model_copy(update={"engine": "sota"})
    if not config.billing_enabled and len(session.seriesGames) > 100:
        raise HTTPException(status_code=422, detail="Too many saved games")
    if user is not None:
        dumped = session.model_dump()
        try:
            stored = get_user_db().save_user_draft_state(
                user.id, dumped, int(session.updatedAt or 0), limit_draft_history=config.billing_enabled
            )
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error
        background_tasks.add_task(get_user_db().record_user_usage, user.id, draft_save_delta=1)
        return DraftSessionStateSchema.model_validate(stored)

    if config.is_production:
        return session

    session_path = config.paths.draft_session_path
    session_path.parent.mkdir(parents=True, exist_ok=True)
    with _session_lock:
        payload = json.dumps(session.model_dump(), ensure_ascii=False, indent=2)
        tmp_path = session_path.with_name(f"{session_path.stem}_{uuid.uuid4().hex[:8]}.tmp")
        try:
            tmp_path.write_text(payload, encoding="utf-8")
            for attempt in range(3):
                try:
                    tmp_path.replace(session_path)
                    break
                except PermissionError:
                    if attempt == 2:
                        session_path.write_text(payload, encoding="utf-8")
                    else:
                        time.sleep(0.05)
        finally:
            tmp_path.unlink(missing_ok=True)
    return session


@app.delete("/draft/session", response_model=DraftSessionStateSchema)
def clear_draft_session(
    user: AuthUser | None = Depends(get_optional_user),
    x_expected_user: str | None = Header(default=None, alias="X-Expected-User"),
):
    _verify_expected_user(user, x_expected_user)
    if user is not None:
        tombstone_at = get_user_db().clear_user_draft_state(user.id)
        return DraftSessionStateSchema(updatedAt=tombstone_at)

    if config.is_production:
        return DraftSessionStateSchema()

    session_path = config.paths.draft_session_path
    with _session_lock:
        if session_path.exists():
            session_path.unlink(missing_ok=True)
    return DraftSessionStateSchema()


@app.get("/draft/practice-history", response_model=PracticeHistorySyncSchema)
def get_practice_history(
    user: AuthUser = Depends(get_required_user),
    x_expected_user: str | None = Header(default=None, alias="X-Expected-User"),
):
    _verify_expected_user(user, x_expected_user)
    raw = get_user_db().get_user_practice_history(user.id)
    if not raw:
        return PracticeHistorySyncSchema()
    try:
        return PracticeHistorySyncSchema.model_validate(raw)
    except Exception:
        return PracticeHistorySyncSchema()


@app.put("/draft/practice-history", response_model=PracticeHistorySyncSchema)
def save_practice_history(
    payload: PracticeHistorySyncSchema,
    user: AuthUser = Depends(get_required_user),
    x_expected_user: str | None = Header(default=None, alias="X-Expected-User"),
):
    _verify_expected_user(user, x_expected_user)
    dumped = payload.model_dump()
    stored = get_user_db().save_user_practice_history(user.id, dumped, int(payload.updatedAt or 0))
    return PracticeHistorySyncSchema.model_validate(stored)


@app.delete("/draft/practice-history", response_model=PracticeHistorySyncSchema)
def clear_practice_history_remote(
    user: AuthUser = Depends(get_required_user),
    x_expected_user: str | None = Header(default=None, alias="X-Expected-User"),
):
    _verify_expected_user(user, x_expected_user)
    tomb = get_user_db().clear_user_practice_history(user.id)
    return PracticeHistorySyncSchema(entries=[], updatedAt=tomb, clearedAt=tomb)


@app.get("/draft/ranked-pool", response_model=RankedPoolSyncSchema)
def get_ranked_pool(
    user: AuthUser = Depends(get_required_user),
    x_expected_user: str | None = Header(default=None, alias="X-Expected-User"),
):
    _verify_expected_user(user, x_expected_user)
    raw = get_user_db().get_user_ranked_pool(user.id)
    if not raw:
        return RankedPoolSyncSchema()
    return RankedPoolSyncSchema.model_validate(raw)


@app.put("/draft/ranked-pool", response_model=RankedPoolSyncSchema)
def save_ranked_pool(
    payload: RankedPoolSyncSchema,
    user: AuthUser = Depends(get_required_user),
    x_expected_user: str | None = Header(default=None, alias="X-Expected-User"),
):
    _verify_expected_user(user, x_expected_user)
    try:
        stored = get_user_db().save_user_ranked_pool(
            user.id,
            payload.position,
            payload.mode,
            {k: list(v) for k, v in payload.lanes.items()},
            base_updated_at=payload.base_updated_at,
        )
    except RankedPoolConflict as conflict:
        current = RankedPoolSyncSchema.model_validate(conflict.current or {}).model_dump()
        raise HTTPException(status_code=409, detail={"code": "stale_ranked_pool", "current": current}) from None
    return RankedPoolSyncSchema.model_validate(stored)


@app.get("/combat/builds", response_model=CombatBuildsSyncSchema)
def get_combat_builds(
    _guard: None = Depends(require_development),
    user: AuthUser = Depends(get_required_user),
    x_expected_user: str | None = Header(default=None, alias="X-Expected-User"),
):
    _verify_expected_user(user, x_expected_user)
    raw = get_user_db().get_user_combat_builds(user.id)
    if not raw:
        return CombatBuildsSyncSchema()
    try:
        return CombatBuildsSyncSchema.model_validate(raw)
    except Exception:
        return CombatBuildsSyncSchema()


@app.put("/combat/builds", response_model=CombatBuildsSyncSchema)
def save_combat_builds(
    builds: CombatBuildsSyncSchema,
    _guard: None = Depends(require_development),
    user: AuthUser = Depends(get_required_user),
    x_expected_user: str | None = Header(default=None, alias="X-Expected-User"),
):
    _verify_expected_user(user, x_expected_user)
    dumped = builds.model_dump()
    stored = get_user_db().save_user_combat_builds(user.id, dumped, int(builds.updatedAt or 0))
    return CombatBuildsSyncSchema.model_validate(stored)


@app.delete("/combat/builds", response_model=CombatBuildsSyncSchema)
def clear_combat_builds(
    _guard: None = Depends(require_development),
    user: AuthUser = Depends(get_required_user),
    x_expected_user: str | None = Header(default=None, alias="X-Expected-User"),
):
    _verify_expected_user(user, x_expected_user)
    get_user_db().clear_user_combat_builds(user.id)
    return CombatBuildsSyncSchema()


_telemetry_rate_limiter = RateLimiter(max_attempts=30, window_seconds=60)
_telemetry_event_limiter = RateLimiter(max_attempts=120, window_seconds=60)
_USER_GAME_EVENTS_PER_REQUEST = 3
_ADMIN_CLIENT_CACHE_TTL_SECONDS = 600
_ADMIN_CLIENT_CACHE_MAX = 4096
_admin_client_cache: OrderedDict[str, tuple[float, bool]] = OrderedDict()
_admin_client_cache_lock = threading.Lock()


def _is_admin_activity(user: AuthUser | None, client_id: str | None) -> bool:
    """True for an admin account, or for a browser an admin has signed in on (owner testing as a guest)."""
    if user is not None and config.is_admin_username(user.username):
        return True
    if not client_id or not config.admin_usernames:
        return False
    now = time.monotonic()
    with _admin_client_cache_lock:
        cached = _admin_client_cache.get(client_id)
        if cached is not None and now - cached[0] < _ADMIN_CLIENT_CACHE_TTL_SECONDS:
            return cached[1]
    used = get_user_db().client_used_by_admin(client_id, config.admin_usernames)
    with _admin_client_cache_lock:
        _admin_client_cache[client_id] = (now, used)
        _admin_client_cache.move_to_end(client_id)
        while len(_admin_client_cache) > _ADMIN_CLIENT_CACHE_MAX:
            _admin_client_cache.popitem(last=False)
    return used


# A real browser sends at most one ping per tracked page a day, so a tight per-IP limit only stops floods.
_page_visit_limiter = RateLimiter(max_attempts=30, window_seconds=60)
_page_visit_daily_limiter = RateLimiter(max_attempts=600, window_seconds=86400)


@app.post("/telemetry/visit", response_model=DailyVisitResponse)
def record_daily_visit(
    payload: DailyVisitRequest,
    request: Request,
    user: AuthUser | None = Depends(get_optional_user),
):
    """Record at most one daily visit per browser client_id for returning-user retention analytics."""
    client_ip = _client_ip(request)
    if not _telemetry_rate_limiter.check_and_record(f"visit:{client_ip}"):
        raise HTTPException(status_code=429, detail="Too many telemetry requests")
    if payload.device_type is None:
        today_str = datetime.now(timezone(timedelta(hours=7))).strftime("%Y-%m-%d")
        return DailyVisitResponse(recorded=False, visit_date=today_str)
    visit_date = get_user_db().record_daily_visit(
        client_id=payload.client_id,
        user_id=user.id if user is not None else None,
        device_type=payload.device_type,
    )
    return DailyVisitResponse(recorded=True, visit_date=visit_date)


@app.post("/telemetry/event", response_model=TelemetryEventResponse)
def record_telemetry_events(
    payload: TelemetryEventRequest,
    request: Request,
    user: AuthUser | None = Depends(get_optional_user),
):
    """Record privacy-preserving aggregate feature & AI adoption telemetry.

    Draft vs AI completions and Ranked games from a signed-in user also feed that user's daily counters
    (Draft vs AI replaced the retired synced practice history of 2026-12-07) for per-user admin reporting.
    Events from admin accounts, or from browsers an admin signed in on, are dropped as owner testing.
    """
    client_ip = _client_ip(request)
    if not _telemetry_event_limiter.check_and_record(f"evt:{client_ip}"):
        raise HTTPException(status_code=429, detail="Too many telemetry event requests")
    if payload.events and not _is_admin_activity(user, payload.client_id):
        db = get_user_db()
        db.record_site_events(dict(payload.events))
        if user is not None:
            # One flush covers ~2 s of play, so a real client reports at most a game or two per request.
            db.record_user_usage(
                user.id,
                practice_complete_delta=min(
                    _USER_GAME_EVENTS_PER_REQUEST, payload.events.get("practice_completed_18", 0)
                ),
                rank_game_delta=min(_USER_GAME_EVENTS_PER_REQUEST, payload.events.get("rank_game_started", 0)),
            )
    return TelemetryEventResponse(recorded=True)


@app.post("/telemetry/page", response_model=DailyVisitResponse)
def record_page_visit(
    payload: PageVisitRequest,
    request: Request,
    user: AuthUser | None = Depends(get_optional_user),
):
    """Record one row per browser client, day and page for unique per-page usage in the owner dashboard."""
    client_ip = _client_ip(request)
    if not _page_visit_limiter.check_and_record(f"page:{client_ip}") or not _page_visit_daily_limiter.check_and_record(
        f"page-day:{client_ip}"
    ):
        raise HTTPException(status_code=429, detail="Too many telemetry requests")
    visit_date = get_user_db().record_page_visit(
        client_id=payload.client_id,
        user_id=user.id if user is not None else None,
        page=payload.page,
    )
    return DailyVisitResponse(recorded=True, visit_date=visit_date)


@app.post("/survey/pricing", response_model=PricingSurveyResponse)
def submit_pricing_survey(
    payload: PricingSurveyRequest,
    request: Request,
    user: AuthUser | None = Depends(get_optional_user),
):
    """Record user or guest willingness-to-pay survey response."""
    client_ip = _client_ip(request)
    if not _survey_rate_limiter.check_and_record(f"survey:{client_ip}"):
        raise HTTPException(status_code=429, detail="Too many survey submissions, please try again shortly")
    get_user_db().record_pricing_survey(
        user_id=user.id if user is not None else None,
        client_id=payload.client_id,
        choice=payload.choice,
    )
    return PricingSurveyResponse(recorded=True, choice=payload.choice)


@app.post("/feedback", response_model=FeedbackSubmitResponse)
def submit_user_feedback(
    payload: FeedbackSubmitRequest,
    request: Request,
    user: AuthUser | None = Depends(get_optional_user),
):
    """Record user or guest free-text feedback for admin review."""
    client_ip = _client_ip(request)
    if not _feedback_rate_limiter.check_and_record(f"feedback:{client_ip}"):
        raise HTTPException(status_code=429, detail="Too many feedback submissions, please try again shortly")
    result = get_user_db().record_user_feedback(
        user_id=user.id if user is not None else None,
        client_id=payload.client_id,
        message=payload.message,
        page_context=payload.page_context,
    )
    return FeedbackSubmitResponse.model_validate(result)


_CF_STATS_TTL_SECONDS = 300.0
_cf_stats_lock = threading.Lock()
_cf_stats_cache: dict[str, object] = {"at": 0.0, "data": None, "refreshing": False}


def _normalize_referer_host(host: str) -> str:
    """Group Cloudflare RUM refererHost subdomains into clean channel labels."""
    clean = host.strip().lower()
    if not clean:
        return "Direct / แอปแชต"
    if clean == "facebook.com" or clean.endswith(".facebook.com") or clean == "fb.com" or clean.endswith(".fb.com"):
        return "Facebook"
    if clean == "accounts.google.com":
        return "Google OAuth"
    if (
        clean == "com.google.android.googlequicksearchbox"
        or clean == "google.com"
        or clean.endswith(".google.com")
        or clean == "google.co.th"
        or clean.endswith(".google.co.th")
    ):
        return "Google Search"
    if clean == "instagram.com" or clean.endswith(".instagram.com"):
        return "Instagram"
    if clean in {"discord.com", "discordapp.com"} or clean.endswith(".discord.com"):
        return "Discord"
    if clean in {"bing.com", "www.bing.com"} or clean.endswith(".bing.com"):
        return "Bing"
    if clean in {"youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be"}:
        return "YouTube"
    if clean in {"t.co", "x.com", "twitter.com", "www.x.com", "mobile.twitter.com"}:
        return "X (Twitter)"
    if clean == "tiktok.com" or clean.endswith(".tiktok.com"):
        return "TikTok"
    if clean == "line.me" or clean.endswith(".line.me"):
        return "LINE"
    return clean.removeprefix("www.")


def _aggregate_referers(rows: object) -> list[dict[str, object]]:
    """Aggregate RUM refererHost rows by normalized channel, returning top 10."""
    if not isinstance(rows, list):
        return []
    totals: dict[str, int] = {}
    for row in rows:
        if not isinstance(row, dict):
            continue
        dims = row.get("dimensions") or {}
        sums = row.get("sum") or {}
        if not isinstance(dims, dict) or not isinstance(sums, dict):
            continue
        visits = int(sums.get("visits") or 0)
        if visits <= 0:
            continue
        label = _normalize_referer_host(str(dims.get("refererHost") or ""))
        totals[label] = totals.get(label, 0) + visits
    ranked = sorted(totals.items(), key=lambda item: item[1], reverse=True)[:10]
    return [{"source": source, "visits": count} for source, count in ranked]


def _fetch_cloudflare_stats_live() -> dict[str, object] | None:
    if not (config.cf_api_token and config.cf_account_id and config.cf_zone_id):
        return None
    from datetime import datetime, timedelta, timezone

    now_utc = datetime.now(timezone.utc)
    tz_th = timezone(timedelta(hours=7))
    now_th = now_utc.astimezone(tz_th)
    today_start_utc = datetime(now_th.year, now_th.month, now_th.day, 0, 0, 0, tzinfo=tz_th).astimezone(timezone.utc)
    today_start_str = today_start_utc.strftime("%Y-%m-%dT%H:%M:%SZ")
    start_7d_str = (now_utc - timedelta(days=7)).strftime("%Y-%m-%dT%H:%M:%SZ")
    end_dt_str = now_utc.strftime("%Y-%m-%dT%H:%M:%SZ")
    end_date_str = now_utc.strftime("%Y-%m-%d")

    query = f"""
    {{
      viewer {{
        zones(filter: {{zoneTag: "{config.cf_zone_id}"}}) {{
          all_time: httpRequests1dGroups(limit: 1, filter: {{date_geq: "2026-11-18", date_leq: "{end_date_str}"}}) {{
            sum {{ requests pageViews }}
            uniq {{ uniques }}
          }}
          today_th: httpRequests1hGroups(limit: 1, filter: {{datetime_geq: "{today_start_str}", datetime_leq: "{end_dt_str}"}}) {{
            sum {{ requests pageViews }}
            uniq {{ uniques }}
          }}
        }}
        accounts(filter: {{accountTag: "{config.cf_account_id}"}}) {{
          rum_today_th: rumPageloadEventsAdaptiveGroups(limit: 1, filter: {{datetime_geq: "{today_start_str}", datetime_leq: "{end_dt_str}"}}) {{
            count
            sum {{ visits }}
          }}
          rum_all: rumPageloadEventsAdaptiveGroups(limit: 1, filter: {{datetime_geq: "2026-11-18T00:00:00Z", datetime_leq: "{end_dt_str}"}}) {{
            count
            sum {{ visits }}
          }}
          rum_ref_today: rumPageloadEventsAdaptiveGroups(limit: 25, filter: {{datetime_geq: "{today_start_str}", datetime_leq: "{end_dt_str}"}}, orderBy: [sum_visits_DESC]) {{
            dimensions {{ refererHost }}
            sum {{ visits }}
          }}
          rum_ref_7d: rumPageloadEventsAdaptiveGroups(limit: 25, filter: {{datetime_geq: "{start_7d_str}", datetime_leq: "{end_dt_str}"}}, orderBy: [sum_visits_DESC]) {{
            dimensions {{ refererHost }}
            sum {{ visits }}
          }}
        }}
      }}
    }}
    """
    try:
        resp = httpx.post(
            "https://api.cloudflare.com/client/v4/graphql",
            json={"query": query},
            headers={
                "Authorization": f"Bearer {config.cf_api_token}",
                "Content-Type": "application/json",
            },
            timeout=6.0,
        )
        if resp.status_code != 200:
            return None
        viewer = (resp.json().get("data") or {}).get("viewer") or {}
        zones = (viewer.get("zones") or [{}])[0]
        accounts = (viewer.get("accounts") or [{}])[0]
        all_z = (zones.get("all_time") or [{}])[0]
        tod_z = (zones.get("today_th") or [{}])[0]
        rum_t = (accounts.get("rum_today_th") or [{}])[0]
        rum_a = (accounts.get("rum_all") or [{}])[0]
        result: dict[str, object] = {
            "today_uniques": int((tod_z.get("uniq") or {}).get("uniques") or 0),
            "today_page_views": int((tod_z.get("sum") or {}).get("pageViews") or 0),
            "today_requests": int((tod_z.get("sum") or {}).get("requests") or 0),
            "today_rum_visits": int((rum_t.get("sum") or {}).get("visits") or 0),
            "today_rum_pageloads": int(rum_t.get("count") or 0),
            "total_uniques": int((all_z.get("uniq") or {}).get("uniques") or 0),
            "total_page_views": int((all_z.get("sum") or {}).get("pageViews") or 0),
            "total_requests": int((all_z.get("sum") or {}).get("requests") or 0),
            "total_rum_visits": int((rum_a.get("sum") or {}).get("visits") or 0),
            "total_rum_pageloads": int(rum_a.get("count") or 0),
            "referers_today": _aggregate_referers(accounts.get("rum_ref_today")),
            "referers_7d": _aggregate_referers(accounts.get("rum_ref_7d")),
        }
        with _cf_stats_lock:
            _cf_stats_cache["at"] = time.monotonic()
            _cf_stats_cache["data"] = result
        return result
    except Exception:
        return None


def _schedule_cloudflare_refresh() -> None:
    """Spawn a single-flight background thread to refresh Cloudflare analytics without blocking HTTP handlers."""
    with _cf_stats_lock:
        if _cf_stats_cache.get("refreshing"):
            return
        _cf_stats_cache["refreshing"] = True

    def _worker() -> None:
        try:
            _fetch_cloudflare_stats_live()
        finally:
            with _cf_stats_lock:
                _cf_stats_cache["refreshing"] = False

    threading.Thread(target=_worker, name="cf-stats-refresh", daemon=True).start()


def _fetch_cloudflare_stats() -> dict[str, object] | None:
    """Return cached Cloudflare stats immediately and refresh stale entries asynchronously (5 min TTL)."""
    if not (config.cf_api_token and config.cf_account_id and config.cf_zone_id):
        return None
    now_mono = time.monotonic()
    with _cf_stats_lock:
        cached_at = float(_cf_stats_cache.get("at") or 0.0)
        cached_data = _cf_stats_cache.get("data")
        if isinstance(cached_data, dict):
            is_fresh = (now_mono - cached_at) < _CF_STATS_TTL_SECONDS
            cached_copy = cached_data
        else:
            is_fresh = False
            cached_copy = None

    if cached_copy is not None:
        if not is_fresh:
            _schedule_cloudflare_refresh()
        return cached_copy

    _schedule_cloudflare_refresh()
    return None


@app.get("/admin/stats", response_model=AdminStatsResponse)
def get_admin_stats(user: AuthUser | None = Depends(get_optional_user)):
    """Owner-only live production & survey analytics endpoint (404 for non-admins)."""
    if user is None or not config.is_admin_username(user.username):
        raise HTTPException(status_code=404, detail="Not Found")
    db_stats = get_user_db().get_admin_stats(admin_usernames=config.admin_usernames)
    cf_stats = _fetch_cloudflare_stats()
    return AdminStatsResponse(
        generated_at_th=str(db_stats["generated_at_th"]),
        users=db_stats["users"],
        survey=db_stats["survey"],
        feedback=db_stats.get("feedback"),
        billing=db_stats.get("billing"),
        cloudflare=cf_stats,
        retention=db_stats.get("retention"),
    )


@app.get("/admin/feedback", response_model=AdminFeedbackResponse)
def get_admin_feedback(
    limit: int = Query(default=300, ge=1, le=500),
    _admin: AuthUser = Depends(get_admin_user),
):
    """Owner-only user feedback inbox endpoint (404 for non-admins)."""
    return AdminFeedbackResponse.model_validate(get_user_db().get_admin_feedback(limit=limit))


@app.get("/admin/inbox/messages", response_model=list[AdminInboxMessageSchema])
def list_admin_inbox_messages(
    limit: int = Query(default=30, ge=1, le=100),
    user: AuthUser = Depends(get_admin_user),
    x_expected_user: str | None = Header(default=None),
):
    _verify_expected_user(user, x_expected_user)
    return get_user_db().get_admin_inbox_messages(limit)


@app.post("/admin/inbox/messages", status_code=201, response_model=AdminInboxMessageSchema)
def send_admin_inbox_message(
    payload: InboxMessageCreate,
    user: AuthUser = Depends(get_admin_user),
    x_expected_user: str | None = Header(default=None),
):
    _verify_expected_user(user, x_expected_user)
    try:
        return get_user_db().create_inbox_message(created_by_user_id=user.id, **payload.model_dump())
    except ValueError as exc:
        status = 404 if str(exc) == "inbox_recipient_not_found" else 422
        raise HTTPException(status_code=status, detail=str(exc)) from exc


@app.delete("/admin/inbox/messages/{message_id}")
def delete_admin_inbox_message(
    message_id: int,
    user: AuthUser = Depends(get_admin_user),
    x_expected_user: str | None = Header(default=None),
):
    _verify_expected_user(user, x_expected_user)
    if not get_user_db().delete_inbox_message(message_id):
        raise HTTPException(status_code=404, detail="inbox_message_not_found")
    return {"ok": True, "deleted_id": message_id}


@app.get("/admin/users", response_model=AdminUsersResponse)
def get_admin_users(user: AuthUser | None = Depends(get_optional_user)):
    """Owner-only detailed user activity leaderboard and unlinked guest device summary."""
    if user is None or not config.is_admin_username(user.username):
        raise HTTPException(status_code=404, detail="Not Found")
    return AdminUsersResponse.model_validate(get_user_db().get_admin_users_report())


@app.get("/admin/analytics", response_model=AdminAnalyticsResponse)
def get_admin_analytics(user: AuthUser | None = Depends(get_optional_user)):
    """Owner-only probabilistic, stochastic, and statistical analytics endpoint."""
    if user is None or not config.is_admin_username(user.username):
        raise HTTPException(status_code=404, detail="Not Found")
    return AdminAnalyticsResponse.model_validate(get_user_db().get_admin_statistical_analytics())


@app.get("/admin/growth", response_model=AdminGrowthResponse)
def get_admin_growth(_admin: AuthUser = Depends(get_admin_user)):
    """Owner-only 30-day trend, conversion funnel, expired-promo win-back list and Ranked usage."""
    report = get_user_db().get_admin_growth_report(admin_usernames=frozenset(config.admin_usernames))
    return AdminGrowthResponse.model_validate(report)


def _coach_daily_limit(db: UserDatabase, user: AuthUser) -> int:
    pass_status = db.user_pass_status(user.id)
    if pass_status and pass_status[0] == "team_pro":
        return 25
    return 15 if pass_status or config.is_admin_username(user.username) else 0


@app.post("/draft/game-plan", response_model=GamePlanViewResponse)
def get_draft_game_plan(
    payload: GamePlanRequest,
    request: Request,
    user: AuthUser | None = Depends(get_optional_user),
    x_expected_user: str | None = Header(default=None),
):
    _verify_expected_user(user, x_expected_user)
    if not _game_plan_rate_limiter.check_and_record(_client_ip(request)):
        raise HTTPException(status_code=429, detail="Too many requests")
    try:
        facts = build_game_plan(payload, predictor, config.paths.heroes_json_path, config.paths.hero_skills_json_path)
    except (KeyError, ValueError) as exc:
        raise HTTPException(status_code=422, detail="Invalid hero or lane in the finalized draft") from exc
    quota = None
    if config.coach_brief_enabled:
        now = int(time.time())
        _, reset_at = coach_brief_quota_window(now)
        quota = CoachBriefQuota(daily_limit=0, remaining_today=0, reset_at=reset_at)
        if user is not None:
            db = get_user_db()
            limit = _coach_daily_limit(db, user)
            if limit:
                remaining, reset_at = db.get_coach_brief_quota(user.id, limit, now)
                quota = CoachBriefQuota(daily_limit=limit, remaining_today=remaining, reset_at=reset_at)
    return GamePlanViewResponse(**facts.model_dump(), coach_brief=quota)


def _coach_error(
    status: int, code: str, admission: CoachBriefAdmission, limit: int, retry_after: int | None = None
) -> HTTPException:
    return HTTPException(
        status_code=status,
        detail={
            "code": code,
            "remaining_today": admission.remaining,
            "daily_limit": limit,
            "reset_at": admission.reset_at,
            "retry_after_seconds": retry_after,
        },
        headers={"Retry-After": str(retry_after)} if retry_after else None,
    )


@app.post("/draft/coach-brief", response_model=CoachBriefResponse)
async def get_coach_brief(
    payload: GamePlanRequest,
    request: Request,
    user: AuthUser = Depends(get_required_user),
    x_expected_user: str | None = Header(default=None),
):
    _verify_expected_user(user, x_expected_user)
    if not _game_plan_rate_limiter.check_and_record(_client_ip(request)):
        raise HTTPException(status_code=429, detail="Too many requests")
    db = await run_in_threadpool(get_user_db)
    limit = await run_in_threadpool(_coach_daily_limit, db, user)
    if limit == 0:
        raise HTTPException(status_code=403, detail={"code": "pro_required"})
    if not config.coach_brief_enabled:
        raise HTTPException(status_code=503, detail={"code": "coach_disabled"})
    try:
        cache_key, facts = await run_in_threadpool(
            coach_brief_facts,
            payload,
            predictor,
            config.paths.heroes_json_path,
            config.paths.hero_skills_json_path,
            config.gemini_model,
        )
    except (KeyError, ValueError) as exc:
        raise HTTPException(status_code=422, detail="Invalid hero or lane in the finalized draft") from exc
    admission = await run_in_threadpool(
        db.reserve_coach_brief, user.id, cache_key, limit, config.coach_brief_global_daily_cap, int(time.time())
    )
    quota = CoachBriefQuota(daily_limit=limit, remaining_today=admission.remaining, reset_at=admission.reset_at)
    if admission.brief_json is not None:
        return CoachBriefResponse(
            brief=CoachBrief.model_validate_json(admission.brief_json), cached=True, **quota.model_dump()
        )
    if admission.reserved_at is None:
        status = 503 if admission.status == "global_limit" else 429
        raise _coach_error(status, admission.status, admission, limit, admission.retry_after)

    brief = None
    try:
        brief = await generate_coach_brief(facts, payload.lang, config.gemini_model, config.gemini_api_key)
    except CoachProviderError as exc:
        day, _ = coach_brief_quota_window(admission.reserved_at)
        await run_in_threadpool(db.refund_coach_brief, user.id, day)
        now = int(time.time())
        remaining, reset_at = await run_in_threadpool(db.get_coach_brief_quota, user.id, limit, now)
        refunded = replace(admission, remaining=remaining, reset_at=reset_at)
        retry_after = max(0, admission.reserved_at + COACH_BRIEF_COOLDOWN_SECONDS - now)
        raise _coach_error(503, str(exc), refunded, limit, retry_after or None) from None
    finally:
        finish_task = asyncio.ensure_future(
            run_in_threadpool(
                db.finish_coach_brief, cache_key, admission.reserved_at, brief.model_dump_json() if brief else None
            )
        )
        try:
            await asyncio.shield(finish_task)
        except asyncio.CancelledError:
            await finish_task
            raise
    return CoachBriefResponse(brief=brief, cached=False, **quota.model_dump())


# Free accounts may hide this many recommendations per game and still see 3 picks.
FREE_RANK_HIDE_ALLOWANCE = 2
# Free accounts' comfort picks per lane (Pro: RANKED_POOL_LANE_LIMIT). Storage keeps up to the Pro
# limit so an expired pass loses nothing; only the first picks count for free predictions.
FREE_RANKED_POOL_LANE_LIMIT = 5


@app.post("/predict/ranked", response_model=RankedPredictResponse)
def predict_ranked(
    request: RankedPredictRequest,
    http_request: Request,
    user: AuthUser | None = Depends(get_optional_user),
):
    if not _predict_rate_limiter.check_and_record(f"rank:{_client_ip(http_request)}"):
        raise HTTPException(status_code=429, detail="Too many prediction requests, please slow down")
    if not config.billing_enabled:
        is_paid = True
    elif user is None:
        is_paid = False
    elif config.is_admin_username(user.username):
        is_paid = True
    else:
        ctx = get_user_db().get_auth_user_context(user.id, None, True, include_survey=False)
        is_paid = _has_paid_access(user.username, ctx["pass_status"])
    if not is_paid and len(request.pool_heroes) > FREE_RANKED_POOL_LANE_LIMIT:
        # Free comfort picks are capped per lane; a lane-sized pool would also surface locked #4+ picks.
        request = request.model_copy(update={"pool_heroes": request.pool_heroes[:FREE_RANKED_POOL_LANE_LIMIT]})
    try:
        result = predictor.predict_ranked(request)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if is_paid:
        return result
    # Free tier sees the top 3 after honouring only its first FREE_RANK_HIDE_ALLOWANCE
    # hides, so hiding more heroes cannot keep promoting locked #4+ picks.
    if len(request.excluded_heroes) > FREE_RANK_HIDE_ALLOWANCE:
        try:
            allowed = predictor.predict_ranked(
                request.model_copy(update={"excluded_heroes": request.excluded_heroes[:FREE_RANK_HIDE_ALLOWANCE]})
            )
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        # Hiding shifts early-safety scores, so allowed picks may sit past slot 3: match by name.
        free_visible = {rec.hero_name for rec in allowed.recommendations[:3]}
    else:
        free_visible = {rec.hero_name for rec in result.recommendations[:3]}
    return result.model_copy(
        update={
            "recommendations": [
                rec.model_copy(
                    update={"power_curve": None, "counter_items": [], "enemy_matchups": [], "team_power_curve": None}
                )
                if rec.hero_name in free_visible
                else rec.model_copy(
                    update={
                        "hero_name": f"__PRO_LOCKED_{idx + 1}__",
                        "score": 0.0,
                        "early_safety_pct": 0.0,
                        "matchup_delta_pct": 0.0,
                        "synergy_delta_pct": 0.0,
                        "in_pool": False,
                        "is_flex_pick": False,
                        "reason_code": "safe_first",
                        "reason_heroes": [],
                        "strong_against": [],
                        "lane_strong_against": [],
                        "watch_out": [],
                        "synergizes_with": [],
                        "strong_against_on_board": False,
                        "watch_out_on_board": False,
                        "synergizes_with_on_board": False,
                        "power_curve": None,
                        "counter_items": [],
                        "enemy_matchups": [],
                        "team_power_curve": None,
                        "has_pro_matchup_tips": False,
                    }
                )
                for idx, rec in enumerate(result.recommendations)
            ]
        }
    )


@app.post("/predict", response_model=DraftPredictionResponse)
def predict_draft(
    request: DraftStateRequest,
    http_request: Request,
    background_tasks: BackgroundTasks,
    user: AuthUser | None = Depends(get_optional_user),
    x_client_id: str | None = Header(default=None, alias="X-Client-Id"),
):
    restricted_prod = config.is_production
    if restricted_prod:
        if not _predict_rate_limiter.check_and_record(f"pred:{_client_ip(http_request)}"):
            raise HTTPException(status_code=429, detail="Too many prediction requests, please slow down")
        universal_keys = {_canon_hero_key(h) for h in request.global_bans}
        blue_gb_keys = {_canon_hero_key(h) for h in request.blue_global_bans}
        red_gb_keys = {_canon_hero_key(h) for h in request.red_global_bans}
        if request.mode == "ban":
            masked_side_keys = red_gb_keys if request.side == "blue" else blue_gb_keys
        else:
            masked_side_keys = blue_gb_keys if request.side == "blue" else red_gb_keys
        effective_masked = universal_keys | masked_side_keys
        if len(universal_keys) > 20 or len(blue_gb_keys) > 30 or len(red_gb_keys) > 30 or len(effective_masked) > 40:
            raise HTTPException(status_code=400, detail="Global Ban count exceeds single-series limit")
        if request.top_k > 25 or request.lookahead_depth > 2:
            request = request.model_copy(
                update={
                    "top_k": min(request.top_k, 25),
                    "lookahead_depth": min(request.lookahead_depth, 2),
                }
            )
    t0 = time.perf_counter()
    try:
        result = predictor.predict(request)
    except (ValueError, KeyError, IndexError) as exc:
        detail = "Invalid draft request or unknown hero name" if restricted_prod else str(exc)
        raise HTTPException(status_code=422, detail=detail) from exc
    elapsed_ms = int((time.perf_counter() - t0) * 1000)
    has_draft_activity = bool(
        request.ally_bans
        or request.enemy_bans
        or request.ally_picks
        or request.enemy_picks
        or request.global_bans
        or request.blue_global_bans
        or request.red_global_bans
    )
    if has_draft_activity:
        background_tasks.add_task(
            get_user_db().record_predict_telemetry,
            user_id=user.id if user is not None else None,
            client_id=x_client_id if user is None else None,
            elapsed_ms=elapsed_ms,
            use_lookahead=bool(request.use_lookahead),
        )
    if restricted_prod:
        return result.model_copy(update={"architecture": "RoV Draft AI"})
    return result


_combat_catalog_cache = None


@app.get("/combat/catalog", response_model=CombatCatalogResponse)
def combat_catalog(_guard: None = Depends(require_development)):
    global _combat_catalog_cache
    if _combat_catalog_cache is None:
        _combat_catalog_cache = get_engine().catalog()
    return _combat_catalog_cache


@app.post("/combat/stats", response_model=CombatStatsResponse)
def combat_stats(request: CombatStatsRequest, _guard: None = Depends(require_development)):
    engine = get_engine()
    try:
        build = Build(**request.build.model_dump())
        result = engine.build_stats(build)
        if request.target is not None:
            target = engine.build_stats(Build(**request.target.model_dump()))
            skills = engine.skill_damage(result, target, build)
            result["skills"] = skills
            result["basic_attack"] = engine.basic_attack(result, target)
            result["burst"] = round(engine.burst(build, target), 1)
            result["procs"] = engine._procs(result, build, target, skills=skills)
        return result
    except (ValueError, KeyError, IndexError, ZeroDivisionError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.post("/combat/duel", response_model=CombatDuelResponse)
def combat_duel(request: CombatDuelRequest, _guard: None = Depends(require_development)):
    try:
        return get_engine().duel(Build(**request.a.model_dump()), Build(**request.b.model_dump()))
    except (ValueError, KeyError, IndexError, ZeroDivisionError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.get("/combat/rune-recommendation", response_model=CombatRuneRecommendationResponse)
def get_rune_recommendation(
    my_hero: str = Query(..., description="My hero name"),
    enemy_hero: str = Query(..., description="Enemy hero name"),
    lane: Literal["DS_Lane", "Jungle", "Mid", "Dragon_Lane", "Roam", "Support"] = Query(
        "DS_Lane", description="Lane: DS_Lane, Jungle, Mid, Dragon_Lane, Roam"
    ),
    level: int = Query(2, ge=1, le=15, description="Hero level (1-15)"),
    _guard: None = Depends(require_development),
):
    try:
        return get_engine().recommend_matchup_runes(my_hero=my_hero, enemy_hero=enemy_hero, lane=lane, level=level)
    except (ValueError, KeyError, IndexError, ZeroDivisionError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


def _natural_sort_key(file_path: Path):
    return [int(c) if c.isdigit() else c.lower() for c in re.split(r"(\d+)", file_path.name)]


def _skill_sort_key(file_path: Path):
    stem = file_path.stem.lower()
    form_group = 1 if any(tag in stem for tag in ("_form2", "_fox", "_awakened")) else 0
    if stem.startswith("passive"):
        slot_rank = 0
    elif stem.startswith("skill1"):
        slot_rank = 1
    elif stem.startswith("skill2"):
        slot_rank = 2
    elif stem.startswith("ultimate") or stem.startswith("skill3"):
        slot_rank = 3
    elif stem.startswith("skill4"):
        slot_rank = 4
    elif stem.startswith("skill5"):
        slot_rank = 5
    else:
        slot_rank = 9
    variant_rank = 2 if "_v2" in stem else (1 if "_cannon" in stem else 0)
    return (form_group, slot_rank, variant_rank, _natural_sort_key(file_path))


@app.get("/combat/hero-screenshots/{hero}")
def get_hero_screenshots(hero: str, _guard: None = Depends(require_development)):
    # Security check: prevent directory traversal and drive-relative paths
    if not hero.strip() or hero.strip() == "." or ".." in hero or "/" in hero or "\\" in hero or ":" in hero:
        raise HTTPException(status_code=400, detail="Invalid hero name")

    folder_name = HERO_FOLDER_ALIASES.get(hero, hero)
    hero_dir = HEROES_DIR / folder_name
    actual_folder = folder_name
    if not hero_dir.is_dir() and (HEROES_DIR / hero).is_dir():
        hero_dir = HEROES_DIR / hero
        actual_folder = hero

    try:
        resolved_base = HEROES_DIR.resolve()
        resolved_target = hero_dir.resolve()
        if resolved_target.parent != resolved_base or not resolved_target.is_relative_to(resolved_base):
            raise HTTPException(status_code=400, detail="Invalid hero name")
    except (ValueError, RuntimeError):
        raise HTTPException(status_code=400, detail="Invalid hero name") from None

    if not hero_dir.is_dir():
        return {"hero": hero, "folder": actual_folder, "skill_screenshots": [], "status_screenshots": []}

    skill_dir = hero_dir / "skill"
    status_dir = hero_dir / "status"

    skill_files = []
    if skill_dir.is_dir():
        skill_files = [
            f"/heroes-media/{actual_folder}/skill/{f.name}"
            for f in sorted(
                [f for f in skill_dir.iterdir() if f.suffix.lower() in (".jpg", ".jpeg", ".png")],
                key=_skill_sort_key,
            )
        ]

    status_files = []
    if status_dir.is_dir():
        status_files = [
            f"/heroes-media/{actual_folder}/status/{f.name}"
            for f in sorted(
                [f for f in status_dir.iterdir() if f.suffix.lower() in (".jpg", ".jpeg", ".png")],
                key=_natural_sort_key,
            )
        ]

    return {
        "hero": hero,
        "folder": actual_folder,
        "skill_screenshots": skill_files,
        "status_screenshots": status_files,
    }


_manifest_items_cache: dict[str, list[dict]] = {}
_manifest_path = DATA_DIR / "screenshots_manifest.json"
if _manifest_path.exists():
    try:
        _raw_manifest = json.loads(_manifest_path.read_text(encoding="utf-8"))
        _manifest_items_cache = _raw_manifest.get("items", {})
    except Exception as exc:
        logger.warning("Failed to load screenshots_manifest.json for items: %s", exc)


@app.get("/combat/item-screenshots/{item_name}")
def get_item_screenshots(item_name: str, _guard: None = Depends(require_development)):
    # Security check: prevent directory traversal and drive-relative paths
    if (
        not item_name.strip()
        or item_name.strip() == "."
        or ".." in item_name
        or "/" in item_name
        or "\\" in item_name
        or ":" in item_name
    ):
        raise HTTPException(status_code=400, detail="Invalid item name")

    item_aliases, item_aliases_lower = _item_folder_aliases()
    resolved_name = item_aliases.get(
        item_name,
        item_aliases_lower.get(item_name.lower(), item_name),
    )
    item_dir = ITEMS_DIR / resolved_name
    try:
        resolved_base = ITEMS_DIR.resolve()
        resolved_target = item_dir.resolve()
        if resolved_target.parent != resolved_base or not resolved_target.is_relative_to(resolved_base):
            raise HTTPException(status_code=400, detail="Invalid item name")
    except (ValueError, RuntimeError):
        raise HTTPException(status_code=400, detail="Invalid item name") from None

    pages_info = _manifest_items_cache.get(resolved_name, _manifest_items_cache.get(item_name, []))
    details = pages_info[0] if pages_info else None
    screenshots: list[str] = []
    if item_dir.is_dir():
        screenshots = [
            f"/items-media/{resolved_name}/{f.name}"
            for f in sorted(
                [f for f in item_dir.iterdir() if f.suffix.lower() in (".jpg", ".jpeg", ".png")],
                key=_natural_sort_key,
            )
        ]

    return {
        "item": item_name,
        "folder": resolved_name,
        "screenshots": screenshots,
        "details": details,
        "pages_info": pages_info,
    }


@app.get("/analytics/sample")
def get_sample_scrim_analytics(
    request: Request,
    response: Response,
    team: str = Query(default="", max_length=32),
    opponent: str = Query(default="ALL", max_length=32),
    date_preset: Literal["all", "last7", "last30"] = Query(default="all"),
    period_mode: Literal["split_half", "last7_vs_prev"] = Query(default="split_half"),
    dataset: Literal["rpl-2026-winter", "rpl-2026-summer", "sample-league-2026"] = Query(default="rpl-2026-winter"),
):
    """Return aggregated analytics for the RPL 2026 sample datasets without exposing raw drafts."""
    if not _sample_analytics_limiter.check_and_record(f"sample:{_client_ip(request)}"):
        raise HTTPException(status_code=429, detail="Too many analytics requests. Please slow down.")
    try:
        payload = get_sample_analytics(
            team=team,
            opponent=opponent,
            date_preset=date_preset,
            period_mode=period_mode,
            dataset=dataset,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    response.headers["Cache-Control"] = "public, max-age=300"
    return payload


# Serve hero & item in-game screenshot media directly
if HEROES_DIR.is_dir():
    app.mount("/heroes-media", StaticFiles(directory=HEROES_DIR), name="heroes_media")
if ITEMS_DIR.is_dir():
    app.mount("/items-media", StaticFiles(directory=ITEMS_DIR), name="items_media")


class _FrontendStaticFiles(StaticFiles):
    """Serve frontend static assets with proper Cache-Control and 404 for unmatched non-GET/HEAD API paths."""

    @staticmethod
    def _cache_control_for(path: str, content_type: str) -> str | None:
        if path.startswith("/assets/"):
            return "public, max-age=31536000, immutable"
        if path.startswith(("/avatars/", "/cards/")) or path in (
            "/hero_images.json",
            "/hero_cards.json",
            "/logo.png",
            "/icon-192.png",
            "/favicon.svg",
        ):
            return "public, max-age=86400"
        if "text/html" in content_type or path in ("", "/", "/index.html", "/sw.js"):
            return "no-cache"
        return None

    async def __call__(self, scope, receive, send) -> None:
        if scope.get("type") == "http" and scope.get("method") not in ("GET", "HEAD"):
            resp = JSONResponse({"detail": "Not Found"}, status_code=404)
            await resp(scope, receive, send)
            return
        req_path = str(scope.get("path", "") or "")

        async def send_with_cache(message) -> None:
            if message.get("type") == "http.response.start" and message.get("status") == 200:
                headers = MutableHeaders(scope=message)
                if "cache-control" not in headers:
                    cc = self._cache_control_for(req_path, headers.get("content-type", ""))
                    if cc is not None:
                        headers["Cache-Control"] = cc
            await send(message)

        await super().__call__(scope, receive, send_with_cache)


# Mounted last so the API routes above take precedence over static files.
_SPA_PAGE_PATHS = ("/practice", "/rank", "/analytics", "/plans", "/profile", "/admin")

if FRONTEND_DIST.is_dir():
    _FRONTEND_INDEX = FRONTEND_DIST / "index.html"
    if _FRONTEND_INDEX.is_file():

        async def _serve_spa_index() -> FileResponse:
            return FileResponse(_FRONTEND_INDEX, media_type="text/html", headers={"Cache-Control": "no-cache"})

        for _spa_path in _SPA_PAGE_PATHS:
            app.add_api_route(
                _spa_path,
                _serve_spa_index,
                methods=["GET", "HEAD"],
                include_in_schema=False,
            )

    app.mount("/", _FrontendStaticFiles(directory=FRONTEND_DIST, html=True), name="frontend")
