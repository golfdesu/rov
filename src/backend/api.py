import ipaddress
import json
import logging
import math
import posixpath
import re
import threading
import time
from collections import OrderedDict
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from pathlib import Path
from urllib.parse import urlparse

import httpx
import pandas as pd
from fastapi import Cookie, Depends, FastAPI, Header, HTTPException, Request, Response
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.datastructures import MutableHeaders

from src.backend.combat_calculator import DEFAULT_ITEM_ALIASES, get_engine
from src.backend.config import config
from src.backend.db import (
    SESSION_COOKIE_NAME,
    SESSION_TTL_SECONDS,
    AuthUser,
    RateLimiter,
    UserDatabase,
)
from src.backend.predictor import RoVDraftPredictor
from src.backend.request_log import RequestLogMiddleware, create_request_logger, note_request_user
from src.backend.schemas import (
    AuthUserSchema,
)
from src.backend.userdb.history_log import SaveOrigin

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
        custom_encoder={
            float: lambda v: str(v) if not math.isfinite(v) else v,
            # The rejected input is echoed back; a lone surrogate in it cannot be sent as UTF-8.
            str: lambda v: v.encode("utf-8", "replace").decode("utf-8"),
        },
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
if config.request_log_dir is not None and (_request_logger := create_request_logger(config.request_log_dir)):
    app.add_middleware(RequestLogMiddleware, logger=_request_logger)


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
    user = get_user_db().get_user_by_token(session_token)
    if user is not None:
        note_request_user(user.id)
    return user


def get_required_user(user: AuthUser | None = Depends(get_optional_user)) -> AuthUser:
    if user is None:
        raise HTTPException(status_code=401, detail="Authentication required")
    return user


def get_save_origin(
    build: str | None = Header(default=None, alias="X-Client-Build"),
    user_agent: str | None = Header(default=None),
) -> SaveOrigin:
    return SaveOrigin.from_headers(build, user_agent)


def get_admin_user(user: AuthUser | None = Depends(get_optional_user)) -> AuthUser:
    if user is None or not config.is_admin_username(user.username):
        raise HTTPException(status_code=404, detail="Not Found")
    return user


def require_development() -> None:
    if config.is_production:
        raise HTTPException(status_code=404, detail="Not Found")


_OAUTH_STATE_COOKIE_NAME = "rov_oauth_state"
_OAUTH_STATE_TTL_SECONDS = 600


def require_billing_enabled() -> None:
    if not config.billing_enabled:
        raise HTTPException(status_code=404, detail="Not Found")


require_stripe_sandbox = require_billing_enabled


_telemetry_rate_limiter = RateLimiter(max_attempts=30, window_seconds=60)
_telemetry_event_limiter = RateLimiter(max_attempts=120, window_seconds=60)
_USER_GAME_EVENTS_PER_REQUEST = 3
_ADMIN_CLIENT_CACHE_TTL_SECONDS = 600
_ADMIN_CLIENT_CACHE_MAX = 4096
_admin_client_cache: OrderedDict[str, tuple[float, bool]] = OrderedDict()
_admin_client_cache_lock = threading.Lock()


# A real browser sends at most one ping per tracked page a day, so a tight per-IP limit only stops floods.
_page_visit_limiter = RateLimiter(max_attempts=30, window_seconds=60)
_page_visit_daily_limiter = RateLimiter(max_attempts=600, window_seconds=86400)


_CF_STATS_TTL_SECONDS = 300.0
_cf_stats_lock = threading.Lock()
_cf_stats_cache: dict[str, object] = {"at": 0.0, "data": None, "refreshing": False}


def _normalize_referer_host(host: str) -> str:
    """Group Cloudflare RUM refererHost subdomains into clean channel labels."""
    clean = host.strip().lower()
    if not clean:
        return "Direct / แอปแชต"
    if clean == "facebook.com" or clean.endswith((".facebook.com", ".fb.com")) or clean == "fb.com":
        return "Facebook"
    if clean == "accounts.google.com":
        return "Google OAuth"
    if (
        clean == "com.google.android.googlequicksearchbox"
        or clean == "google.com"
        or clean.endswith((".google.com", ".google.co.th"))
        or clean == "google.co.th"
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
    except Exception:  # noqa: BLE001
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


# Free accounts may hide this many recommendations per game and still see 3 picks.
FREE_RANK_HIDE_ALLOWANCE = 2
# Free accounts' comfort picks per lane (Pro: RANKED_POOL_LANE_LIMIT). Storage keeps up to the Pro
# limit so an expired pass loses nothing; only the first picks count for free predictions.
FREE_RANKED_POOL_LANE_LIMIT = 5


_manifest_items_cache: dict[str, list[dict]] = {}
_manifest_path = DATA_DIR / "screenshots_manifest.json"
if _manifest_path.exists():
    try:
        _raw_manifest = json.loads(_manifest_path.read_text(encoding="utf-8"))
        _manifest_items_cache = _raw_manifest.get("items", {})
    except Exception as exc:  # noqa: BLE001
        logger.warning("Failed to load screenshots_manifest.json for items: %s", exc)


# Re-exports kept for callers and tests that reach these names through src.backend.api.
from google.oauth2 import id_token as google_id_token  # noqa: F401

from src.backend.billing import make_stripe_client  # noqa: F401
from src.backend.game_plan import generate_coach_brief  # noqa: F401
from src.backend.routes import admin, auth, billing, combat, predict, seo, sync
from src.backend.routes.predict import get_coach_brief  # noqa: F401
from src.backend.schemas import DraftStateRequest  # noqa: F401

app.include_router(auth.router)
app.include_router(seo.router)
app.include_router(billing.router)
app.include_router(sync.router)
app.include_router(admin.router)
app.include_router(predict.router)
app.include_router(combat.router)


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
            "/seo.css",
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
