"""Billing, PromptPay checkout, promo, team membership, team history and hero pool routes.

Included by src.backend.api in the original route order. Shared state, rate limiters and helpers stay in
api.py; names that tests monkeypatch are read as ``api.<name>`` so the patches still apply. Import
src.backend.api first, not this module.
"""

import sqlite3
import time
from typing import Annotated, Literal
from urllib.parse import urlparse

import stripe
from fastapi import APIRouter, Depends, Header, HTTPException, Path, Request
from pydantic import ValidationError
from starlette.concurrency import run_in_threadpool

from src.backend import api
from src.backend.api import (
    _extract_origin,
    _is_https_request,
    get_required_user,
    get_save_origin,
    logger,
    require_stripe_sandbox,
)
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
)
from src.backend.config import config
from src.backend.db import (
    AuthUser,
    billing_purchase_block,
)
from src.backend.routes.auth import _verify_expected_user
from src.backend.schemas import SQLITE_MAX_INT, PracticeQuotaConsumeResponse
from src.backend.userdb.billing import _practice_weekly_window
from src.backend.userdb.history_log import SaveOrigin

SqliteIdPath = Annotated[int, Path(gt=0, le=SQLITE_MAX_INT)]

router = APIRouter()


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


@router.get("/billing", response_model=BillingSummary, dependencies=[Depends(require_stripe_sandbox)])
def billing_summary(
    user: AuthUser = Depends(get_required_user), x_expected_user: str | None = Header(default=None)
) -> BillingSummary:
    _verify_expected_user(user, x_expected_user)
    promo_until = config.free_promo_until_ts if config.free_promo_active else None
    active_pass, orders, pass_status, promo_claimable = api.get_user_db().get_billing_snapshot(user.id, promo_until)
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


@router.post("/billing/promo/claim", response_model=BillingPass, dependencies=[Depends(require_stripe_sandbox)])
def claim_free_pro_promo(body: PromoClaimRequest, user: AuthUser = Depends(get_required_user)) -> BillingPass:
    _verify_expected_user(user, body.expected_username)
    if not api._billing_rate_limiter.check_and_record(f"billing:{user.id}"):
        raise HTTPException(status_code=429, detail="Too many checkout requests")
    promo_until = config.free_promo_until_ts if config.free_promo_active else None
    try:
        claimed = api.get_user_db().claim_free_pro_promo(user.id, promo_until)
    except ValueError as error:
        reason = str(error)
        status_code = 410 if reason == "promo_ended" else 409
        raise HTTPException(status_code=status_code, detail=reason) from error
    return BillingPass(**claimed)


@router.post("/billing/checkout", response_model=CheckoutResponse, dependencies=[Depends(require_stripe_sandbox)])
def start_billing_checkout(
    body: CheckoutRequest, request: Request, user: AuthUser = Depends(get_required_user)
) -> CheckoutResponse:
    origin = _billing_request_origin(request)
    _verify_expected_user(user, body.expected_username)
    if not api._billing_rate_limiter.check_and_record(f"billing:{user.id}"):
        raise HTTPException(status_code=429, detail="Too many checkout requests")
    db = api.get_user_db()
    livemode = config.stripe_livemode
    try:
        order = db.reserve_billing_order(user.id, body.tier, body.days, PRICE_SATANG[(body.tier, body.days)], origin)
        session = checkout_session(
            api.make_stripe_client(config.stripe_secret_key),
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


@router.post("/billing/orders/{order_id}/cancel", status_code=204, dependencies=[Depends(require_stripe_sandbox)])
def cancel_billing_checkout(
    order_id: str, body: CancelCheckoutRequest, request: Request, user: AuthUser = Depends(get_required_user)
) -> None:
    _billing_request_origin(request)
    _verify_expected_user(user, body.expected_username)
    if not api._billing_rate_limiter.check_and_record(f"billing:{user.id}"):
        raise HTTPException(status_code=429, detail="Too many checkout requests")
    db = api.get_user_db()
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
    client = api.make_stripe_client(config.stripe_secret_key)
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


@router.post("/billing/webhook", status_code=204, dependencies=[Depends(require_stripe_sandbox)])
async def billing_webhook(request: Request, stripe_signature: str = Header(default="")) -> None:
    payload = await request.body()
    livemode = config.stripe_livemode
    try:
        event = stripe.Webhook.construct_event(payload, stripe_signature, config.stripe_webhook_secret)
        if event.type in BILLING_EVENT_TYPES:
            await run_in_threadpool(
                apply_checkout_result, api.get_user_db(), event.data.object, event.type, expected_livemode=livemode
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
        if not api._team_rate_limiter.check_and_record(f"team:{user.id}"):
            raise HTTPException(status_code=429, detail="Too many team requests")
    return user


@router.get("/billing/team", response_model=TeamOverview, dependencies=[Depends(require_stripe_sandbox)])
def team_overview(user: AuthUser = Depends(_require_team_user)) -> dict:
    return api.get_user_db().team_overview(user.id)


@router.post("/billing/team/invite", status_code=204, dependencies=[Depends(require_stripe_sandbox)])
def team_invite(body: TeamInviteRequest, user: AuthUser = Depends(_require_team_user)) -> None:
    try:
        api.get_user_db().invite_team_member(user.id, body.username)
    except PermissionError as error:
        raise HTTPException(status_code=403, detail=str(error)) from error
    except ValueError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@router.post("/billing/team/history", status_code=204, dependencies=[Depends(require_stripe_sandbox)])
def save_team_history(body: TeamGameRequest, user: AuthUser = Depends(_require_team_user)) -> None:
    try:
        api.get_user_db().save_team_game(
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


@router.post(
    "/billing/team/history/batch",
    response_model=TeamSeriesCopyResponse,
    dependencies=[Depends(require_stripe_sandbox)],
)
def save_team_history_batch(
    body: TeamSeriesCopyRequest, user: AuthUser = Depends(_require_team_user)
) -> dict[str, int]:
    try:
        return api.get_user_db().save_team_games(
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


@router.get("/billing/team/history", response_model=list[TeamGame], dependencies=[Depends(require_stripe_sandbox)])
def team_history(user: AuthUser = Depends(_require_team_user)) -> list[dict]:
    try:
        return api.get_user_db().team_history(user.id)
    except PermissionError as error:
        raise HTTPException(status_code=403, detail=str(error)) from error


def _assign_team_history_tournament(user: AuthUser, game_ids: list[int], body: TeamTournamentAssignment) -> None:
    try:
        api.get_user_db().assign_team_series_tournaments(
            user.id, game_ids, body.tournament.model_dump() if body.tournament else None
        )
    except PermissionError as error:
        raise HTTPException(status_code=403, detail=str(error)) from error
    except LookupError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error


@router.put("/billing/team/history/tournament", status_code=204, dependencies=[Depends(require_stripe_sandbox)])
def assign_team_history_tournament(
    body: TeamTournamentBatchAssignment, user: AuthUser = Depends(_require_team_user)
) -> None:
    _assign_team_history_tournament(user, body.game_ids, body)


@router.put(
    "/billing/team/history/{game_id}/tournament", status_code=204, dependencies=[Depends(require_stripe_sandbox)]
)
def assign_team_series_tournament(
    game_id: SqliteIdPath, body: TeamTournamentAssignment, user: AuthUser = Depends(_require_team_user)
) -> None:
    _assign_team_history_tournament(user, [game_id], body)


@router.delete("/billing/team/history/{game_id}", status_code=204, dependencies=[Depends(require_stripe_sandbox)])
def delete_team_history(
    game_id: SqliteIdPath, user: AuthUser = Depends(_require_team_user), origin: SaveOrigin = Depends(get_save_origin)
) -> None:
    try:
        api.get_user_db().delete_team_game(user.id, game_id, origin)
    except PermissionError as error:
        raise HTTPException(status_code=403, detail=str(error)) from error
    except LookupError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error


@router.put("/billing/team/history/{game_id}/name", status_code=204, dependencies=[Depends(require_stripe_sandbox)])
def rename_team_history_item(
    game_id: SqliteIdPath, body: TeamHistoryRename, user: AuthUser = Depends(_require_team_user)
) -> None:
    try:
        api.get_user_db().rename_team_history_item(user.id, game_id, body.target, body.name)
    except PermissionError as error:
        raise HTTPException(status_code=403, detail=str(error)) from error
    except LookupError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error


@router.put("/billing/team/history/{game_id}/series", status_code=204, dependencies=[Depends(require_stripe_sandbox)])
def edit_team_history_series(
    game_id: SqliteIdPath, body: HistorySeriesEdit, user: AuthUser = Depends(_require_team_user)
) -> None:
    try:
        api.get_user_db().edit_team_history_series(user.id, game_id, body.model_dump(exclude_unset=True))
    except PermissionError as error:
        raise HTTPException(status_code=403, detail=str(error)) from error
    except LookupError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error


@router.post("/billing/team/{action}/{account_id}", status_code=204, dependencies=[Depends(require_stripe_sandbox)])
def update_team(
    action: Literal["accept", "decline", "revoke", "remove", "leave"],
    account_id: SqliteIdPath,
    user: AuthUser = Depends(_require_team_user),
) -> None:
    db = api.get_user_db()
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


@router.get("/billing/hero-pools", response_model=HeroPoolOverview, dependencies=[Depends(require_stripe_sandbox)])
def list_hero_pools(user: AuthUser = Depends(_require_team_user)) -> dict:
    return api.get_user_db().list_hero_pools(user.id)


@router.put("/billing/hero-pools", response_model=HeroPoolItem, dependencies=[Depends(require_stripe_sandbox)])
def upsert_hero_pool(body: HeroPoolUpsertRequest, user: AuthUser = Depends(_require_team_user)) -> dict:
    try:
        return api.get_user_db().upsert_hero_pool(
            user.id,
            body.scope,
            body.team_name,
            dict(body.lanes),
            create_only=body.create_only,
            pool_id=body.pool_id,
            base_updated_at=body.base_updated_at,
        )
    except PermissionError as error:
        raise HTTPException(status_code=403, detail=str(error)) from error
    except LookupError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error
    except ValueError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@router.delete("/billing/hero-pools/{pool_id}", status_code=204, dependencies=[Depends(require_stripe_sandbox)])
def delete_hero_pool(pool_id: SqliteIdPath, user: AuthUser = Depends(_require_team_user)) -> None:
    try:
        api.get_user_db().delete_hero_pool(user.id, pool_id)
    except PermissionError as error:
        raise HTTPException(status_code=403, detail=str(error)) from error
    except LookupError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error


@router.post("/practice/start", response_model=PracticeQuotaConsumeResponse)
def consume_practice_quota(user: AuthUser = Depends(get_required_user)) -> PracticeQuotaConsumeResponse:
    if not config.billing_enabled:
        _, reset_at = _practice_weekly_window(int(time.time()))
        return PracticeQuotaConsumeResponse(used=0, limit=None, reset_at=reset_at)
    try:
        result = api.get_user_db().consume_practice_weekly_quota(
            user.id, is_admin=config.is_admin_username(user.username)
        )
        return PracticeQuotaConsumeResponse(**result)
    except ValueError as error:
        raise HTTPException(status_code=403, detail=str(error)) from error
