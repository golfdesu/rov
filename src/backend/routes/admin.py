"""Telemetry, pricing survey, feedback and owner-only admin dashboard routes.

Included by src.backend.api in the original route order. Shared state, rate limiters and helpers stay in
api.py; names that tests monkeypatch are read as ``api.<name>`` so the patches still apply. Import
src.backend.api first, not this module.
"""

from datetime import datetime, timedelta, timezone
from typing import Annotated

from fastapi import APIRouter, Depends, Header, HTTPException, Path, Query, Request

from src.backend import api
from src.backend.api import (
    _ADMIN_CLIENT_CACHE_MAX,
    _ADMIN_CLIENT_CACHE_TTL_SECONDS,
    _USER_GAME_EVENTS_PER_REQUEST,
    _admin_client_cache,
    _admin_client_cache_lock,
    _fetch_cloudflare_stats,
    _page_visit_daily_limiter,
    _page_visit_limiter,
    _survey_rate_limiter,
    _telemetry_event_limiter,
    _telemetry_rate_limiter,
    get_admin_user,
    get_optional_user,
)
from src.backend.config import config
from src.backend.db import (
    AuthUser,
)
from src.backend.routes.auth import _verify_expected_user
from src.backend.schemas import (
    SQLITE_MAX_INT,
    AdminAnalyticsResponse,
    AdminFeedbackResponse,
    AdminGrowthResponse,
    AdminInboxMessageSchema,
    AdminStatsResponse,
    AdminUsersResponse,
    DailyVisitRequest,
    DailyVisitResponse,
    FeedbackSubmitRequest,
    FeedbackSubmitResponse,
    HistoryEventsResponse,
    InboxMessageCreate,
    PageVisitRequest,
    PricingSurveyRequest,
    PricingSurveyResponse,
    TelemetryEventRequest,
    TelemetryEventResponse,
)

router = APIRouter()


def is_admin_activity(user: AuthUser | None, client_id: str | None) -> bool:
    """True for owner/demo accounts, or for a browser they signed in on, so reports exclude test activity."""
    unreported = config.unreported_usernames
    if user is not None and user.username.strip().lower() in unreported:
        return True
    if not client_id or not unreported:
        return False
    now = api.time.monotonic()
    with _admin_client_cache_lock:
        cached = _admin_client_cache.get(client_id)
        if cached is not None and now - cached[0] < _ADMIN_CLIENT_CACHE_TTL_SECONDS:
            return cached[1]
    used = api.get_user_db().client_used_by_admin(client_id, unreported)
    with _admin_client_cache_lock:
        _admin_client_cache[client_id] = (now, used)
        _admin_client_cache.move_to_end(client_id)
        while len(_admin_client_cache) > _ADMIN_CLIENT_CACHE_MAX:
            _admin_client_cache.popitem(last=False)
    return used


@router.post("/telemetry/visit", response_model=DailyVisitResponse)
def record_daily_visit(
    payload: DailyVisitRequest,
    request: Request,
    user: AuthUser | None = Depends(get_optional_user),
):
    """Record at most one daily visit per browser client_id for returning-user retention analytics."""
    client_ip = api._client_ip(request)
    if not _telemetry_rate_limiter.check_and_record(f"visit:{client_ip}"):
        raise HTTPException(status_code=429, detail="Too many telemetry requests")
    if payload.device_type is None:
        today_str = datetime.now(timezone(timedelta(hours=7))).strftime("%Y-%m-%d")
        return DailyVisitResponse(recorded=False, visit_date=today_str)
    visit_date = api.get_user_db().record_daily_visit(
        client_id=payload.client_id,
        user_id=user.id if user is not None else None,
        device_type=payload.device_type,
    )
    return DailyVisitResponse(recorded=True, visit_date=visit_date)


@router.post("/telemetry/event", response_model=TelemetryEventResponse)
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
    client_ip = api._client_ip(request)
    if not _telemetry_event_limiter.check_and_record(f"evt:{client_ip}"):
        raise HTTPException(status_code=429, detail="Too many telemetry event requests")
    if payload.events and not is_admin_activity(user, payload.client_id):
        db = api.get_user_db()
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


@router.post("/telemetry/page", response_model=DailyVisitResponse)
def record_page_visit(
    payload: PageVisitRequest,
    request: Request,
    user: AuthUser | None = Depends(get_optional_user),
):
    """Record one row per browser client, day and page for unique per-page usage in the owner dashboard."""
    client_ip = api._client_ip(request)
    if not _page_visit_limiter.check_and_record(f"page:{client_ip}") or not _page_visit_daily_limiter.check_and_record(
        f"page-day:{client_ip}"
    ):
        raise HTTPException(status_code=429, detail="Too many telemetry requests")
    visit_date = api.get_user_db().record_page_visit(
        client_id=payload.client_id,
        user_id=user.id if user is not None else None,
        page=payload.page,
    )
    return DailyVisitResponse(recorded=True, visit_date=visit_date)


@router.post("/survey/pricing", response_model=PricingSurveyResponse)
def submit_pricing_survey(
    payload: PricingSurveyRequest,
    request: Request,
    user: AuthUser | None = Depends(get_optional_user),
):
    """Record user or guest willingness-to-pay survey response."""
    client_ip = api._client_ip(request)
    if not _survey_rate_limiter.check_and_record(f"survey:{client_ip}"):
        raise HTTPException(status_code=429, detail="Too many survey submissions, please try again shortly")
    api.get_user_db().record_pricing_survey(
        user_id=user.id if user is not None else None,
        client_id=payload.client_id,
        choice=payload.choice,
    )
    return PricingSurveyResponse(recorded=True, choice=payload.choice)


@router.post("/feedback", response_model=FeedbackSubmitResponse)
def submit_user_feedback(
    payload: FeedbackSubmitRequest,
    request: Request,
    user: AuthUser | None = Depends(get_optional_user),
):
    """Record user or guest free-text feedback for admin review."""
    client_ip = api._client_ip(request)
    if not api._feedback_rate_limiter.check_and_record(f"feedback:{client_ip}"):
        raise HTTPException(status_code=429, detail="Too many feedback submissions, please try again shortly")
    result = api.get_user_db().record_user_feedback(
        user_id=user.id if user is not None else None,
        client_id=payload.client_id,
        message=payload.message,
        page_context=payload.page_context,
    )
    return FeedbackSubmitResponse.model_validate(result)


@router.get("/admin/stats", response_model=AdminStatsResponse)
def get_admin_stats(user: AuthUser | None = Depends(get_optional_user)):
    """Owner-only live production & survey analytics endpoint (404 for non-admins)."""
    if user is None or not config.is_admin_username(user.username):
        raise HTTPException(status_code=404, detail="Not Found")
    db_stats = api.get_user_db().get_admin_stats(
        admin_usernames=config.admin_usernames, test_usernames=config.test_usernames
    )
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


@router.get("/admin/feedback", response_model=AdminFeedbackResponse)
def get_admin_feedback(
    limit: int = Query(default=300, ge=1, le=500),
    _admin: AuthUser = Depends(get_admin_user),
):
    """Owner-only user feedback inbox endpoint (404 for non-admins)."""
    return AdminFeedbackResponse.model_validate(
        api.get_user_db().get_admin_feedback(limit, config.unreported_usernames)
    )


@router.get("/admin/inbox/messages", response_model=list[AdminInboxMessageSchema])
def list_admin_inbox_messages(
    limit: int = Query(default=30, ge=1, le=100),
    user: AuthUser = Depends(get_admin_user),
    x_expected_user: str | None = Header(default=None),
):
    _verify_expected_user(user, x_expected_user)
    return api.get_user_db().get_admin_inbox_messages(limit)


@router.post("/admin/inbox/messages", status_code=201, response_model=AdminInboxMessageSchema)
def send_admin_inbox_message(
    payload: InboxMessageCreate,
    user: AuthUser = Depends(get_admin_user),
    x_expected_user: str | None = Header(default=None),
):
    _verify_expected_user(user, x_expected_user)
    try:
        return api.get_user_db().create_inbox_message(created_by_user_id=user.id, **payload.model_dump())
    except ValueError as exc:
        status = 404 if str(exc) == "inbox_recipient_not_found" else 422
        raise HTTPException(status_code=status, detail=str(exc)) from exc


@router.delete("/admin/inbox/messages/{message_id}")
def delete_admin_inbox_message(
    message_id: Annotated[int, Path(gt=0, le=SQLITE_MAX_INT)],
    user: AuthUser = Depends(get_admin_user),
    x_expected_user: str | None = Header(default=None),
):
    _verify_expected_user(user, x_expected_user)
    if not api.get_user_db().delete_inbox_message(message_id):
        raise HTTPException(status_code=404, detail="inbox_message_not_found")
    return {"ok": True, "deleted_id": message_id}


@router.get("/admin/users", response_model=AdminUsersResponse)
def get_admin_users(user: AuthUser | None = Depends(get_optional_user)):
    """Owner-only detailed user activity leaderboard and unlinked guest device summary."""
    if user is None or not config.is_admin_username(user.username):
        raise HTTPException(status_code=404, detail="Not Found")
    return AdminUsersResponse.model_validate(api.get_user_db().get_admin_users_report())


@router.get("/admin/analytics", response_model=AdminAnalyticsResponse)
def get_admin_analytics(user: AuthUser | None = Depends(get_optional_user)):
    """Owner-only probabilistic, stochastic, and statistical analytics endpoint."""
    if user is None or not config.is_admin_username(user.username):
        raise HTTPException(status_code=404, detail="Not Found")
    return AdminAnalyticsResponse.model_validate(
        api.get_user_db().get_admin_statistical_analytics(config.unreported_usernames)
    )


@router.get("/admin/history-events", response_model=HistoryEventsResponse)
def get_admin_history_events(
    username: str | None = Query(default=None, max_length=40),
    only_unknown: bool = False,
    limit: int = Query(default=100, ge=1, le=300),
    _admin: AuthUser = Depends(get_admin_user),
):
    """Owner-only log of added, edited and removed saved games."""
    return api.get_user_db().get_history_events(username, only_unknown=only_unknown, limit=limit)


@router.get("/admin/growth", response_model=AdminGrowthResponse)
def get_admin_growth(_admin: AuthUser = Depends(get_admin_user)):
    """Owner-only 30-day trend, conversion funnel, expired-promo win-back list and Ranked usage."""
    report = api.get_user_db().get_admin_growth_report(admin_usernames=frozenset(config.unreported_usernames))
    return AdminGrowthResponse.model_validate(report)
