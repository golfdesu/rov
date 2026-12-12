"""Health, hero list, draft steps, public pages, account auth (password, Google, Discord) and inbox routes.

Included by src.backend.api in the original route order. Shared state, rate limiters and helpers stay in
api.py; names that tests monkeypatch are read as ``api.<name>`` so the patches still apply. Import
src.backend.api first, not this module.
"""

import base64
import hashlib
import hmac
import json
import logging
import secrets
from urllib.parse import urlencode

import httpx
from fastapi import APIRouter, Cookie, Depends, Header, HTTPException, Request, Response
from fastapi.responses import HTMLResponse, PlainTextResponse, RedirectResponse
from google.auth.transport import requests as google_auth_requests
from google.oauth2 import id_token as google_id_token

from src.backend import api
from src.backend.api import (
    _OAUTH_STATE_COOKIE_NAME,
    _OAUTH_STATE_TTL_SECONDS,
    FRONTEND_DIR,
    FRONTEND_DIST,
    _clear_session_cookie,
    _dev_heroes_json_bytes,
    _global_reg_limiter,
    _is_https_request,
    _is_same_or_allowed_origin,
    _public_heroes_json_bytes,
    _scrypt_semaphore,
    _set_session_cookie,
    _to_user_schema,
    get_dataset_metadata,
    get_optional_user,
    get_required_user,
    predictor,
)
from src.backend.config import config
from src.backend.db import (
    SESSION_COOKIE_NAME,
    AuthUser,
    DisplayNameCooldownError,
)
from src.backend.schemas import (
    AuthLoginRequest,
    AuthProfileRequest,
    AuthRegisterRequest,
    AuthStatusResponse,
    HealthResponse,
    InboxReadRequest,
    InboxResponse,
)
from src.backend.search.draft_mcts import DRAFT_STEPS

router = APIRouter()


@router.get("/health", response_model=HealthResponse, response_model_exclude_none=True)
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


@router.get("/heroes")
def list_heroes():
    payload = _public_heroes_json_bytes if config.is_production else _dev_heroes_json_bytes
    return Response(
        content=payload,
        media_type="application/json",
        headers={"Cache-Control": "public, max-age=3600"},
    )


@router.get("/draft/steps")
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


def _oauth_secret_for(provider: str) -> str:
    return config.discord_client_secret if provider == "discord" else config.google_client_secret


def _matches_secret(expected: str, received: str) -> bool:
    # Compare bytes: compare_digest raises TypeError on a non-ASCII str, and `received` comes from the request.
    return hmac.compare_digest(expected.encode("utf-8"), received.encode("utf-8", "surrogatepass"))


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
    expected = hmac.new(secret, b64.encode("utf-8", "surrogatepass"), hashlib.sha256).hexdigest()
    if not _matches_secret(expected, sig):
        return None
    try:
        padded = b64 + "=" * (-len(b64) % 4)
        parsed = json.loads(base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8"))
    except Exception:  # noqa: BLE001
        return None
    if (
        not isinstance(parsed, dict)
        or parsed.get("provider") != provider
        or int(parsed.get("exp") or 0) <= int(api.time.time())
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
    auth_ctx = api.get_user_db().get_auth_user_context(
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
    client_ip = api._client_ip(request)
    if not api._auth_rate_limiter.check_and_record(f"oauth:{provider}:{client_ip}"):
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
            "exp": int(api.time.time()) + _OAUTH_STATE_TTL_SECONDS,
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


@router.get("/privacy", response_class=HTMLResponse)
def privacy_policy():
    content = _read_public_text_asset("privacy.html")
    if content is not None:
        return HTMLResponse(content=content, status_code=200)
    raise HTTPException(status_code=404, detail="Privacy policy page not found")


@router.get("/robots.txt", response_class=PlainTextResponse)
def robots_txt():
    content = _read_public_text_asset("robots.txt")
    if content is not None:
        return PlainTextResponse(content=content, status_code=200)
    raise HTTPException(status_code=404, detail="robots.txt not found")


@router.get("/sitemap.xml")
def sitemap_xml():
    content = _read_public_text_asset("sitemap.xml")
    if content is not None:
        return Response(content=content, media_type="application/xml; charset=utf-8", status_code=200)
    raise HTTPException(status_code=404, detail="sitemap.xml not found")


@router.get("/auth/me", response_model=AuthStatusResponse)
def auth_me(user: AuthUser | None = Depends(get_optional_user)):
    return _auth_status_response(user)


@router.put("/auth/profile", response_model=AuthStatusResponse)
def auth_update_profile(
    payload: AuthProfileRequest,
    user: AuthUser | None = Depends(get_optional_user),
) -> AuthStatusResponse:
    if user is None:
        raise HTTPException(status_code=401, detail="Session expired or logged out")
    if user.id != payload.user_id:
        raise HTTPException(status_code=409, detail="Active account changed in another session")
    try:
        updated = api.get_user_db().update_display_name(user, payload.display_name)
    except DisplayNameCooldownError as exc:
        raise HTTPException(
            status_code=429,
            detail={"code": "display_name_cooldown", "available_at": exc.available_at},
            headers={"Retry-After": str(exc.retry_after)},
        ) from exc
    if updated is None:
        raise HTTPException(status_code=401, detail="Account no longer exists")
    return _auth_status_response(updated)


@router.post("/auth/register", response_model=AuthStatusResponse, status_code=201)
def auth_register(payload: AuthRegisterRequest, request: Request, response: Response):
    client_ip = api._client_ip(request)
    if not api._auth_rate_limiter.check_and_record(f"reg:{client_ip}"):
        raise HTTPException(status_code=429, detail="Too many attempts, please try again in a minute")
    if config.is_production and not _global_reg_limiter.check_allowed("global:reg"):
        raise HTTPException(status_code=503, detail="Registration is temporarily unavailable, please try again later")
    db = api.get_user_db()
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


@router.post("/auth/login", response_model=AuthStatusResponse)
def auth_login(payload: AuthLoginRequest, request: Request, response: Response):
    client_ip = api._client_ip(request)
    norm_user = payload.username.strip().lower()
    if not api._auth_rate_limiter.check_and_record(f"login:{client_ip}"):
        raise HTTPException(status_code=429, detail="Too many login attempts, please try again in a minute")
    login_pair_key = f"pair:{client_ip}:{norm_user}"
    account_key = f"acct:{norm_user}"
    if config.is_production and (
        not api._login_user_limiter.check_allowed(login_pair_key)
        or not api._account_login_limiter.check_allowed(account_key)
    ):
        raise HTTPException(status_code=429, detail="Too many failed login attempts, please wait a few minutes")
    db = api.get_user_db()
    if not _scrypt_semaphore.acquire(timeout=2.0):
        raise HTTPException(status_code=503, detail="Authentication service busy, please try again shortly")
    try:
        user = db.authenticate_user(payload.username, payload.password)
    finally:
        _scrypt_semaphore.release()
    if user is None:
        if config.is_production:
            api._login_user_limiter.check_and_record(login_pair_key)
            api._account_login_limiter.check_and_record(account_key)
        raise HTTPException(status_code=401, detail="Invalid username or password")
    token = db.create_session(user.id)
    _set_session_cookie(response, request, token)
    return _auth_status_response(user)


@router.get("/auth/google/login")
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


@router.get("/auth/google/callback", name="auth_google_callback")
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
    if not api._auth_rate_limiter.check_and_record(f"gcb:{api._client_ip(request)}"):
        return _oauth_error_redirect(request, "google", "rate_limited")

    stored = _verify_oauth_state("google", oauth_cookie)
    if not stored or not code or not state or not _matches_secret(str(stored.get("state") or ""), state):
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
        db = api.get_user_db()
        user = db.upsert_google_user(sub, email, display_name)
        session_token = db.create_session(user.id)
    except RuntimeError:
        return _oauth_error_redirect(request, "google", "registration_full")
    except Exception:
        logging.getLogger(__name__).exception("Google OAuth callback error")
        return _oauth_error_redirect(request, "google", "google_failed")

    return _oauth_success_redirect(request, "google", session_token)


@router.get("/auth/discord/login")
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


@router.get("/auth/discord/callback", name="auth_discord_callback")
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
    if not api._auth_rate_limiter.check_and_record(f"dcb:{api._client_ip(request)}"):
        return _oauth_error_redirect(request, "discord", "rate_limited")

    stored = _verify_oauth_state("discord", oauth_cookie)
    if not stored or not code or not state or not _matches_secret(str(stored.get("state") or ""), state):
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
        db = api.get_user_db()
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


@router.post("/auth/logout", response_model=AuthStatusResponse)
def auth_logout(
    request: Request,
    response: Response,
    session_token: str | None = Cookie(default=None, alias=SESSION_COOKIE_NAME),
):
    if session_token:
        api.get_user_db().delete_session(session_token)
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


@router.get("/inbox", response_model=InboxResponse)
def get_inbox(
    guest: bool = False,
    user: AuthUser | None = Depends(get_optional_user),
    x_expected_user: str | None = Header(default=None),
):
    _verify_expected_user(user, x_expected_user)
    return api.get_user_db().get_inbox_messages(user.id if user and not guest else None)


@router.post("/inbox/read", status_code=204)
def mark_inbox_read(
    payload: InboxReadRequest,
    user: AuthUser = Depends(get_required_user),
    x_expected_user: str | None = Header(default=None),
):
    _verify_expected_user(user, x_expected_user)
    api.get_user_db().mark_inbox_read(user.id, payload.message_ids)
