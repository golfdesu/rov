"""Game plan, coach brief, ranked assistant and draft prediction routes.

Included by src.backend.api in the original route order. Shared state, rate limiters and helpers stay in
api.py; names that tests monkeypatch are read as ``api.<name>`` so the patches still apply. Import
src.backend.api first, not this module.
"""

import asyncio
from dataclasses import replace

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    Header,
    HTTPException,
    Request,
)
from starlette.concurrency import run_in_threadpool

from src.backend import api
from src.backend.api import (
    FREE_RANK_HIDE_ALLOWANCE,
    FREE_RANKED_POOL_LANE_LIMIT,
    _game_plan_rate_limiter,
    _has_paid_access,
    get_optional_user,
    get_required_user,
    predictor,
)
from src.backend.config import config
from src.backend.db import (
    COACH_BRIEF_COOLDOWN_SECONDS,
    AuthUser,
    CoachBriefAdmission,
    UserDatabase,
    coach_brief_quota_window,
)
from src.backend.draft_compare import DraftCompareError, compare_picks
from src.backend.game_plan import CoachProviderError, build_game_plan, coach_brief_facts
from src.backend.routes.admin import is_admin_activity
from src.backend.routes.auth import _verify_expected_user
from src.backend.schemas import (
    CoachBrief,
    CoachBriefQuota,
    CoachBriefResponse,
    DraftPredictionResponse,
    DraftStateRequest,
    GameLanesRequest,
    GameLanesResponse,
    GamePlanRequest,
    GamePlanViewResponse,
    RankedPredictRequest,
    RankedPredictResponse,
    _canon_hero_key,
)
from src.backend.schemas_draft_compare import DraftCompareRequest, DraftCompareResponse

router = APIRouter()


def _is_paid(user: AuthUser | None) -> bool:
    """Pro, Duo and Business (team members included), the owner, or everyone while billing is off."""
    if not config.billing_enabled:
        return True
    if user is None:
        return False
    if config.is_admin_username(user.username):
        return True
    ctx = api.get_user_db().get_auth_user_context(user.id, None, True, include_survey=False)
    return _has_paid_access(user.username, ctx["pass_status"])


def _coach_daily_limit(db: UserDatabase, user: AuthUser) -> int:
    pass_status = db.user_pass_status(user.id)
    if pass_status and pass_status[0] == "team_pro":
        return 25
    return 15 if pass_status or config.is_admin_username(user.username) else 0


@router.post("/draft/game-plan", response_model=GamePlanViewResponse)
def get_draft_game_plan(
    payload: GamePlanRequest,
    request: Request,
    user: AuthUser | None = Depends(get_optional_user),
    x_expected_user: str | None = Header(default=None),
):
    _verify_expected_user(user, x_expected_user)
    if not _game_plan_rate_limiter.check_and_record(api._client_ip(request)):
        raise HTTPException(status_code=429, detail="Too many requests")
    try:
        facts = build_game_plan(payload, predictor, config.paths.heroes_json_path, config.paths.hero_skills_json_path)
    except (KeyError, ValueError) as exc:
        raise HTTPException(status_code=422, detail="Invalid hero or lane in the finalized draft") from exc
    quota = None
    if config.coach_brief_enabled:
        now = int(api.time.time())
        _, reset_at = coach_brief_quota_window(now)
        quota = CoachBriefQuota(daily_limit=0, remaining_today=0, reset_at=reset_at)
        if user is not None:
            db = api.get_user_db()
            limit = _coach_daily_limit(db, user)
            if limit:
                remaining, reset_at = db.get_coach_brief_quota(user.id, limit, now)
                quota = CoachBriefQuota(daily_limit=limit, remaining_today=remaining, reset_at=reset_at)
    return GamePlanViewResponse(**facts.model_dump(), coach_brief=quota)


@router.post("/draft/lanes", response_model=GameLanesResponse)
def get_saved_game_lanes(payload: GameLanesRequest, request: Request):
    """Lane per pick of saved games, so analytics count the lanes the board shows."""
    if not _game_plan_rate_limiter.check_and_record(f"lanes:{api._client_ip(request)}"):
        raise HTTPException(status_code=429, detail="Too many requests")
    return GameLanesResponse(
        lanes=[
            predictor.saved_game_lanes(game.blue_picks, game.pick_lanes)
            | predictor.saved_game_lanes(game.red_picks, game.pick_lanes)
            for game in payload.games
        ]
    )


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


@router.post("/draft/coach-brief", response_model=CoachBriefResponse)
async def get_coach_brief(
    payload: GamePlanRequest,
    request: Request,
    user: AuthUser = Depends(get_required_user),
    x_expected_user: str | None = Header(default=None),
):
    _verify_expected_user(user, x_expected_user)
    if not _game_plan_rate_limiter.check_and_record(api._client_ip(request)):
        raise HTTPException(status_code=429, detail="Too many requests")
    db = await run_in_threadpool(api.get_user_db)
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
        db.reserve_coach_brief, user.id, cache_key, limit, config.coach_brief_global_daily_cap, int(api.time.time())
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
        brief = await api.generate_coach_brief(facts, payload.lang, config.gemini_model, config.gemini_api_key)
    except CoachProviderError as exc:
        day, _ = coach_brief_quota_window(admission.reserved_at)
        await run_in_threadpool(db.refund_coach_brief, user.id, day)
        now = int(api.time.time())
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


@router.post("/draft/compare", response_model=DraftCompareResponse)
def compare_draft_picks(
    payload: DraftCompareRequest,
    request: Request,
    user: AuthUser | None = Depends(get_optional_user),
):
    """Compare two picks for the current turn: the opponent's answers to each and the reply (paid plans)."""
    if not _game_plan_rate_limiter.check_and_record(f"compare:{api._client_ip(request)}"):
        raise HTTPException(status_code=429, detail="Too many requests")
    if not _is_paid(user):
        raise HTTPException(status_code=403, detail="pro_required")
    try:
        return compare_picks(predictor, payload)
    except DraftCompareError as exc:
        raise HTTPException(status_code=422, detail=exc.code) from exc


@router.post("/predict/ranked", response_model=RankedPredictResponse)
def predict_ranked(
    request: RankedPredictRequest,
    http_request: Request,
    user: AuthUser | None = Depends(get_optional_user),
):
    if not api._predict_rate_limiter.check_and_record(f"rank:{api._client_ip(http_request)}"):
        raise HTTPException(status_code=429, detail="Too many prediction requests, please slow down")
    is_paid = _is_paid(user)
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


def _record_prediction(user: AuthUser | None, client_id: str | None, elapsed_ms: int, use_lookahead: bool) -> None:
    """Count a prediction for the owner dashboard, leaving out the owner's own testing."""
    if is_admin_activity(user, client_id):
        return
    api.get_user_db().record_predict_telemetry(
        user_id=user.id if user is not None else None,
        client_id=client_id if user is None else None,
        elapsed_ms=elapsed_ms,
        use_lookahead=use_lookahead,
    )


@router.post("/predict", response_model=DraftPredictionResponse)
def predict_draft(
    request: DraftStateRequest,
    http_request: Request,
    background_tasks: BackgroundTasks,
    user: AuthUser | None = Depends(get_optional_user),
    x_client_id: str | None = Header(default=None, alias="X-Client-Id"),
):
    restricted_prod = config.is_production
    if restricted_prod:
        if not api._predict_rate_limiter.check_and_record(f"pred:{api._client_ip(http_request)}"):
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
        if request.top_k > 50 or request.lookahead_depth > 2:
            request = request.model_copy(
                update={
                    "top_k": min(request.top_k, 50),
                    "lookahead_depth": min(request.lookahead_depth, 2),
                }
            )
    t0 = api.time.perf_counter()
    try:
        result = predictor.predict(request)
    except (ValueError, KeyError, IndexError) as exc:
        detail = "Invalid draft request or unknown hero name" if restricted_prod else str(exc)
        raise HTTPException(status_code=422, detail=detail) from exc
    elapsed_ms = int((api.time.perf_counter() - t0) * 1000)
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
            _record_prediction, user, x_client_id, elapsed_ms, use_lookahead=bool(request.use_lookahead)
        )
    if restricted_prod:
        return result.model_copy(update={"architecture": "RoV Draft AI"})
    return result
