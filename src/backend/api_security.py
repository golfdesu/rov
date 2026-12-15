"""Request guards of the API: client address, HTTPS and origin checks, body size limit and security headers."""

import ipaddress
import posixpath
import re
from urllib.parse import urlparse

from fastapi import Request
from fastapi.responses import JSONResponse

from src.backend.config import config
from src.backend.db import (
    SESSION_COOKIE_NAME,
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
            "/tier-lists",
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
