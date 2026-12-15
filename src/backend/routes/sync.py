"""Cross-device sync routes: draft session, practice history, ranked pool and combat builds.

Included by src.backend.api in the original route order. Shared state, rate limiters and helpers stay in
api.py; names that tests monkeypatch are read as ``api.<name>`` so the patches still apply. Import
src.backend.api first, not this module.
"""

import json
import uuid
from dataclasses import replace
from typing import Literal

from fastapi import APIRouter, BackgroundTasks, Depends, Header, HTTPException

from src.backend import api
from src.backend.api import (
    _session_lock,
    get_optional_user,
    get_required_user,
    get_save_origin,
    require_development,
)
from src.backend.config import config
from src.backend.db import (
    AuthUser,
    DraftStateConflict,
    RankedPoolConflict,
)
from src.backend.routes.auth import _verify_expected_user
from src.backend.schemas import (
    CombatBuildsSyncSchema,
    DeletedGame,
    DraftSessionSaveRequest,
    DraftSessionStateSchema,
    PracticeHistorySyncSchema,
    RankedPoolSyncSchema,
    RestoreGamesRequest,
    RestoreGamesResponse,
    TierListsSaveRequest,
    TierListsSyncSchema,
)
from src.backend.userdb.history_log import SaveOrigin

router = APIRouter()


@router.get("/draft/session", response_model=DraftSessionStateSchema)
def get_draft_session(
    user: AuthUser | None = Depends(get_optional_user),
    x_expected_user: str | None = Header(default=None, alias="X-Expected-User"),
):
    _verify_expected_user(user, x_expected_user)
    if user is not None:
        raw_user_state = api.get_user_db().get_user_draft_state(user.id)
        if not raw_user_state:
            return DraftSessionStateSchema()
        try:
            state = DraftSessionStateSchema.model_validate(raw_user_state)
            return state.model_copy(update={"engine": "sota"})
        except Exception:  # noqa: BLE001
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
        except Exception:  # noqa: BLE001
            return DraftSessionStateSchema()


@router.put("/draft/session", response_model=DraftSessionStateSchema)
def save_draft_session(
    payload: DraftSessionSaveRequest,
    background_tasks: BackgroundTasks,
    user: AuthUser | None = Depends(get_optional_user),
    x_expected_user: str | None = Header(default=None, alias="X-Expected-User"),
    origin: SaveOrigin = Depends(get_save_origin),
):
    _verify_expected_user(user, x_expected_user)
    origin = replace(origin, removed=payload.removedGames)
    session = DraftSessionStateSchema.model_validate(
        payload.model_dump(exclude={"baseUpdatedAt", "sentVersions", "removedGames"})
    )
    if not config.billing_enabled and len(session.seriesGames) > 100:
        raise HTTPException(status_code=422, detail="Too many saved games")
    if user is not None:
        dumped = session.model_dump()
        try:
            stored = api.get_user_db().save_user_draft_state(
                user.id,
                dumped,
                int(session.updatedAt or 0),
                limit_draft_history=config.billing_enabled,
                base_updated_at=payload.baseUpdatedAt,
                own_versions=payload.sentVersions,
                origin=origin,
            )
        except DraftStateConflict as conflict:
            current = DraftSessionStateSchema.model_validate(conflict.current).model_dump()
            stored_count, sent_count = len(current["seriesGames"]), len(session.seriesGames)
            api.get_user_db().record_rejected_save(user.id, "newer_version", stored_count, sent_count, origin)
            raise HTTPException(status_code=409, detail={"code": "stale_draft_session", "current": current}) from None
        except ValueError as error:
            if str(error) == "history_full":
                api.get_user_db().record_rejected_save(user.id, "history_full", None, len(session.seriesGames), origin)
            raise HTTPException(status_code=422, detail=str(error)) from error
        background_tasks.add_task(api.get_user_db().record_user_usage, user.id, draft_save_delta=1)
        return DraftSessionStateSchema.model_validate(stored)

    if config.is_production:
        return session

    session_path = config.paths.draft_session_path
    session_path.parent.mkdir(parents=True, exist_ok=True)
    with _session_lock:
        body = json.dumps(session.model_dump(), ensure_ascii=False, indent=2)
        tmp_path = session_path.with_name(f"{session_path.stem}_{uuid.uuid4().hex[:8]}.tmp")
        try:
            tmp_path.write_text(body, encoding="utf-8")
            for attempt in range(3):
                try:
                    tmp_path.replace(session_path)
                    break
                except PermissionError:
                    if attempt == 2:
                        session_path.write_text(body, encoding="utf-8")
                    else:
                        api.time.sleep(0.05)
        finally:
            tmp_path.unlink(missing_ok=True)
    return session


@router.get("/draft/session/trash", response_model=list[DeletedGame])
def list_deleted_games(
    scope: Literal["personal", "team"] = "personal",
    user: AuthUser = Depends(get_required_user),
    x_expected_user: str | None = Header(default=None, alias="X-Expected-User"),
):
    """Games deleted in the last 30 days."""
    _verify_expected_user(user, x_expected_user)
    try:
        return api.get_user_db().list_trash(user.id, scope, enforce_plan=config.billing_enabled)
    except PermissionError as error:
        raise HTTPException(status_code=403, detail=str(error)) from error


@router.put("/draft/session/trash", response_model=RestoreGamesResponse)
def restore_deleted_games(
    body: RestoreGamesRequest,
    user: AuthUser = Depends(get_required_user),
    x_expected_user: str | None = Header(default=None, alias="X-Expected-User"),
    origin: SaveOrigin = Depends(get_save_origin),
):
    """Put deleted games back. Without a pass, only games that were lost without a button."""
    _verify_expected_user(user, x_expected_user)
    if not api._team_rate_limiter.check_and_record(f"trash:{user.id}"):
        raise HTTPException(status_code=429, detail="Too many requests")
    database = api.get_user_db()
    try:
        restored = database.restore_from_trash(
            user.id, body.scope, body.ids, enforce_plan=config.billing_enabled, origin=origin
        )
    except PermissionError as error:
        raise HTTPException(status_code=403, detail=str(error)) from error
    except ValueError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    session = None
    if body.scope == "personal" and restored:
        session = DraftSessionStateSchema.model_validate(database.get_user_draft_state(user.id))
    return RestoreGamesResponse(restored=restored, skipped=len(set(body.ids)) - len(restored), session=session)


@router.delete("/draft/session", response_model=DraftSessionStateSchema)
def clear_draft_session(
    user: AuthUser | None = Depends(get_optional_user),
    x_expected_user: str | None = Header(default=None, alias="X-Expected-User"),
    origin: SaveOrigin = Depends(get_save_origin),
):
    _verify_expected_user(user, x_expected_user)
    if user is not None:
        tombstone_at = api.get_user_db().clear_user_draft_state(user.id, origin)
        return DraftSessionStateSchema(updatedAt=tombstone_at)

    if config.is_production:
        return DraftSessionStateSchema()

    session_path = config.paths.draft_session_path
    with _session_lock:
        if session_path.exists():
            session_path.unlink(missing_ok=True)
    return DraftSessionStateSchema()


@router.get("/draft/practice-history", response_model=PracticeHistorySyncSchema)
def get_practice_history(
    user: AuthUser = Depends(get_required_user),
    x_expected_user: str | None = Header(default=None, alias="X-Expected-User"),
):
    _verify_expected_user(user, x_expected_user)
    raw = api.get_user_db().get_user_practice_history(user.id)
    if not raw:
        return PracticeHistorySyncSchema()
    try:
        return PracticeHistorySyncSchema.model_validate(raw)
    except Exception:  # noqa: BLE001
        return PracticeHistorySyncSchema()


@router.put("/draft/practice-history", response_model=PracticeHistorySyncSchema)
def save_practice_history(
    payload: PracticeHistorySyncSchema,
    user: AuthUser = Depends(get_required_user),
    x_expected_user: str | None = Header(default=None, alias="X-Expected-User"),
):
    _verify_expected_user(user, x_expected_user)
    dumped = payload.model_dump()
    stored = api.get_user_db().save_user_practice_history(user.id, dumped, int(payload.updatedAt or 0))
    return PracticeHistorySyncSchema.model_validate(stored)


@router.delete("/draft/practice-history", response_model=PracticeHistorySyncSchema)
def clear_practice_history_remote(
    user: AuthUser = Depends(get_required_user),
    x_expected_user: str | None = Header(default=None, alias="X-Expected-User"),
):
    _verify_expected_user(user, x_expected_user)
    tomb = api.get_user_db().clear_user_practice_history(user.id)
    return PracticeHistorySyncSchema(entries=[], updatedAt=tomb, clearedAt=tomb)


@router.get("/draft/ranked-pool", response_model=RankedPoolSyncSchema)
def get_ranked_pool(
    user: AuthUser = Depends(get_required_user),
    x_expected_user: str | None = Header(default=None, alias="X-Expected-User"),
):
    _verify_expected_user(user, x_expected_user)
    raw = api.get_user_db().get_user_ranked_pool(user.id)
    if not raw:
        return RankedPoolSyncSchema()
    return RankedPoolSyncSchema.model_validate(raw)


@router.put("/draft/ranked-pool", response_model=RankedPoolSyncSchema)
def save_ranked_pool(
    payload: RankedPoolSyncSchema,
    user: AuthUser = Depends(get_required_user),
    x_expected_user: str | None = Header(default=None, alias="X-Expected-User"),
):
    _verify_expected_user(user, x_expected_user)
    try:
        stored = api.get_user_db().save_user_ranked_pool(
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


@router.get("/combat/builds", response_model=CombatBuildsSyncSchema)
def get_combat_builds(
    _guard: None = Depends(require_development),
    user: AuthUser = Depends(get_required_user),
    x_expected_user: str | None = Header(default=None, alias="X-Expected-User"),
):
    _verify_expected_user(user, x_expected_user)
    raw = api.get_user_db().get_user_combat_builds(user.id)
    if not raw:
        return CombatBuildsSyncSchema()
    try:
        return CombatBuildsSyncSchema.model_validate(raw)
    except Exception:  # noqa: BLE001
        return CombatBuildsSyncSchema()


@router.put("/combat/builds", response_model=CombatBuildsSyncSchema)
def save_combat_builds(
    builds: CombatBuildsSyncSchema,
    _guard: None = Depends(require_development),
    user: AuthUser = Depends(get_required_user),
    x_expected_user: str | None = Header(default=None, alias="X-Expected-User"),
):
    _verify_expected_user(user, x_expected_user)
    dumped = builds.model_dump()
    stored = api.get_user_db().save_user_combat_builds(user.id, dumped, int(builds.updatedAt or 0))
    return CombatBuildsSyncSchema.model_validate(stored)


@router.delete("/combat/builds", response_model=CombatBuildsSyncSchema)
def clear_combat_builds(
    _guard: None = Depends(require_development),
    user: AuthUser = Depends(get_required_user),
    x_expected_user: str | None = Header(default=None, alias="X-Expected-User"),
):
    _verify_expected_user(user, x_expected_user)
    api.get_user_db().clear_user_combat_builds(user.id)
    return CombatBuildsSyncSchema()


def _require_tier_list_sync_pass(user: AuthUser) -> None:
    if not config.billing_enabled:
        return
    pass_status = api.get_user_db().user_pass_status(user.id)
    if not api._has_paid_access(user.username, pass_status):
        raise HTTPException(
            status_code=403,
            detail={
                "code": "tier_list_sync_requires_pass",
                "message": "Cross-device Tier List sync requires an active Pro, Duo, or Business pass.",
            },
        )


@router.get("/tier-lists", response_model=TierListsSyncSchema)
def get_tier_lists(
    user: AuthUser = Depends(get_required_user),
    x_expected_user: str | None = Header(default=None, alias="X-Expected-User"),
):
    _verify_expected_user(user, x_expected_user)
    _require_tier_list_sync_pass(user)
    raw = api.get_user_db().get_user_tier_lists(user.id)
    if not raw:
        return TierListsSyncSchema()
    try:
        return TierListsSyncSchema.model_validate(raw)
    except Exception:  # noqa: BLE001
        return TierListsSyncSchema()


@router.put("/tier-lists", response_model=TierListsSyncSchema)
def save_tier_lists(
    payload: TierListsSaveRequest,
    user: AuthUser = Depends(get_required_user),
    x_expected_user: str | None = Header(default=None, alias="X-Expected-User"),
):
    _verify_expected_user(user, x_expected_user)
    _require_tier_list_sync_pass(user)
    state = TierListsSyncSchema.model_validate(payload.model_dump(exclude={"baseUpdatedAt"}))
    dumped = state.model_dump()
    try:
        stored = api.get_user_db().save_user_tier_lists(
            user.id,
            dumped,
            int(state.updatedAt or 0),
            base_updated_at=payload.baseUpdatedAt,
        )
    except DraftStateConflict as conflict:
        try:
            current = TierListsSyncSchema.model_validate(conflict.current or {}).model_dump()
        except Exception:  # noqa: BLE001
            current = TierListsSyncSchema().model_dump()
        raise HTTPException(status_code=409, detail={"code": "stale_tier_lists", "current": current}) from None
    return TierListsSyncSchema.model_validate(stored)
