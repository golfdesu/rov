import hashlib
import json
import logging
import math
import threading
import time
from collections import OrderedDict
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from pathlib import Path

import httpx
from fastapi import Cookie, Depends, FastAPI, Header, HTTPException, Request, Response
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.datastructures import MutableHeaders

from src.backend.api_security import (  # noqa: F401
    _MAX_DRAFT_SESSION_BODY_BYTES,
    _MAX_PRACTICE_HISTORY_BODY_BYTES,
    _MAX_PROD_BODY_BYTES,
    _PROD_BLOCKED_EXACT,
    _PROD_BLOCKED_PREFIXES,
    _SECURITY_HEADERS,
    _client_ip,
    _extract_origin,
    _is_https_request,
    _is_same_or_allowed_origin,
    _is_trusted_proxy,
    _MaxBodySizeMiddleware,
    _normalize_request_path,
    _parse_valid_ip,
    security_and_lockdown_middleware,
)
from src.backend.combat_calculator import DEFAULT_ITEM_ALIASES, get_engine
from src.backend.config import config
from src.backend.db import (
    SESSION_COOKIE_NAME,
    SESSION_TTL_SECONDS,
    AuthUser,
    RateLimiter,
    UserDatabase,
)
from src.backend.hero_catalog import build_hero_details
from src.backend.predictor import RoVDraftPredictor
from src.backend.request_log import RequestLogMiddleware, create_request_logger, note_request_user
from src.backend.schemas import (
    AuthUserSchema,
)
from src.backend.userdb.history_log import SaveOrigin

FRONTEND_DIST = config.resolve_frontend_dist()
FRONTEND_DIR = Path(__file__).resolve().parents[2] / "src" / "frontend"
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


app.middleware("http")(security_and_lockdown_middleware)
app.add_middleware(_MaxBodySizeMiddleware)
if config.request_log_dir is not None and (_request_logger := create_request_logger(config.request_log_dir)):
    app.add_middleware(RequestLogMiddleware, logger=_request_logger)


predictor = RoVDraftPredictor()


logger = logging.getLogger(__name__)

# Precompute rich hero metadata catalog
hero_details_cache = build_hero_details(predictor.hero_names)


def revalidated_json(request: Request, body: bytes, etag: str | None = None) -> Response:
    """JSON the browser keeps but checks on every use, so new tiers show at once after a deploy."""
    resolved_etag = etag or f'W/"{hashlib.sha256(body).hexdigest()[:20]}"'  # weak: the proxy compresses the body
    headers = {"Cache-Control": "public, no-cache", "ETag": resolved_etag}
    if resolved_etag in (tag.strip() for tag in request.headers.get("if-none-match", "").split(",")):
        return Response(status_code=304, headers=headers)
    return Response(content=body, media_type="application/json", headers=headers)


_PUBLIC_HERO_KEYS = ("id", "name", "role", "lane", "main_pro_lane", "tier", "lane_tiers", "image_url")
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
        is_paid = _has_paid_access(user.username, pass_status)
        practice_weekly_used = ctx.get("practice_weekly_used")
        practice_weekly_limit = None if is_paid else ctx.get("practice_weekly_limit")
        practice_weekly_reset_at = ctx.get("practice_weekly_reset_at")
    else:
        pass_status = None
        draft_history_limit = None
        practice_history_limit = None
        is_paid = False
        practice_weekly_used = None
        practice_weekly_limit = None
        practice_weekly_reset_at = None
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
        practice_weekly_used=practice_weekly_used,
        practice_weekly_limit=practice_weekly_limit,
        practice_weekly_reset_at=practice_weekly_reset_at,
        is_paid=is_paid,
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
            "/seo-tier-startup.js",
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
