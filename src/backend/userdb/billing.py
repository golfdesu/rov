"""Free Pro promo, PromptPay orders, pass status and history/practice limits (UserDatabase mixin)."""

from __future__ import annotations

import secrets
import sqlite3
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    pass

from src.backend import db
from src.backend.db import (
    FREE_PRACTICE_HISTORY_LIMIT,
    FREE_WEEKLY_PRACTICE_LIMIT,
    GROUP_CAPACITY,
    PAID_HISTORY_LIMIT,
    PAID_PRACTICE_HISTORY_LIMIT,
    PASS_TIER_NAME,
    PRACTICE_WEEKLY_QUOTA_START_DATE,
    THAILAND_TZ,
    billing_purchase_block,
)


def _practice_weekly_window(now: int) -> tuple[str, int]:
    """Return ``(start_date, next_monday_ts)`` for the Bangkok UTC+7 week containing ``now``."""
    now_dt = datetime.fromtimestamp(now, THAILAND_TZ)
    today_midnight = datetime(now_dt.year, now_dt.month, now_dt.day, tzinfo=THAILAND_TZ)
    monday_dt = today_midnight - timedelta(days=now_dt.weekday())
    next_monday_ts = int((monday_dt + timedelta(days=7)).timestamp())
    start_date = max(monday_dt.strftime("%Y-%m-%d"), PRACTICE_WEEKLY_QUOTA_START_DATE)
    return start_date, next_monday_ts


class BillingMixin:
    """Free Pro promo, PromptPay orders, pass status and history/practice limits. Mixed into ``UserDatabase``; relies on its ``_connect`` and helpers."""

    def can_claim_free_pro_promo(self, user_id: int, expires_at: int | None) -> bool:
        now = int(db.time.time())
        if expires_at is None or now >= expires_at:
            return False
        promo_key = f"free_pro_{expires_at}"
        self.ensure_schema()
        with self._connect() as conn:
            if self._is_paid_user(conn, user_id, now):
                return False
            claimed = conn.execute(
                "SELECT 1 FROM promo_claims WHERE user_id = ? AND promo_key = ?", (user_id, promo_key)
            ).fetchone()
            return claimed is None

    def claim_free_pro_promo(self, user_id: int, expires_at: int | None) -> dict:
        now = int(db.time.time())
        if expires_at is None or now >= expires_at:
            raise ValueError("promo_ended")
        promo_key = f"free_pro_{expires_at}"
        self.ensure_schema()
        with self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            claimed = conn.execute(
                "SELECT 1 FROM promo_claims WHERE user_id = ? AND promo_key = ?", (user_id, promo_key)
            ).fetchone()
            if claimed is not None:
                raise ValueError("promo_already_claimed")
            if self._is_paid_user(conn, user_id, now):
                raise ValueError("pass_active")
            conn.execute(
                "INSERT INTO promo_claims(user_id, promo_key, claimed_at) VALUES (?, ?, ?)",
                (user_id, promo_key, now),
            )
            conn.execute(
                """
                INSERT INTO billing_passes(user_id, tier, expires_at)
                VALUES (?, 'pro', ?)
                ON CONFLICT(user_id) DO UPDATE SET
                    tier = 'pro',
                    expires_at = excluded.expires_at
                """,
                (user_id, expires_at),
            )
            return {"tier": "pro", "expires_at": expires_at, "is_owner": True, "source": "promo_free"}

    def get_auth_user_context(
        self,
        user_id: int,
        promo_until: int | None,
        billing_enabled: bool,
        *,
        include_survey: bool = True,
    ) -> dict[str, Any]:
        """Fetch survey choice, active pass status, limits, and promo eligibility in one SQLite connection."""
        self.ensure_schema()
        now = int(db.time.time())
        survey_choice: str | None = None
        pass_status: tuple[str, str, int] | None = None
        promo_claimable = False
        draft_history_limit: int | None = None
        practice_history_limit: int | None = None
        practice_weekly_used: int | None = None
        practice_weekly_limit: int | None = None
        practice_weekly_reset_at: int | None = None
        with self._connect() as conn:
            conn.execute("BEGIN")
            if include_survey:
                row = conn.execute(
                    "SELECT choice FROM pricing_survey_responses WHERE user_id = ? LIMIT 1",
                    (user_id,),
                ).fetchone()
                if row is not None:
                    raw_choice = str(row["choice"])
                    if raw_choice in {"willing", "not_willing"}:
                        survey_choice = raw_choice
            if billing_enabled:
                pass_status = self._user_pass_status(conn, user_id, now)
                is_paid = pass_status is not None
                draft_history_limit = PAID_HISTORY_LIMIT if is_paid else db.FREE_HISTORY_LIMIT
                practice_history_limit = PAID_PRACTICE_HISTORY_LIMIT if is_paid else FREE_PRACTICE_HISTORY_LIMIT
                start_date, next_monday_ts = _practice_weekly_window(now)
                used_row = conn.execute(
                    """
                    SELECT COALESCE(SUM(practice_quota_count), 0)
                    FROM user_usage_daily
                    WHERE user_id = ? AND usage_date >= ?
                    """,
                    (user_id, start_date),
                ).fetchone()
                practice_weekly_used = int(used_row[0] or 0) if used_row is not None else 0
                practice_weekly_limit = None if is_paid else FREE_WEEKLY_PRACTICE_LIMIT
                practice_weekly_reset_at = next_monday_ts
                if promo_until is not None and now < promo_until and not is_paid:
                    promo_key = f"free_pro_{promo_until}"
                    claimed = conn.execute(
                        "SELECT 1 FROM promo_claims WHERE user_id = ? AND promo_key = ?",
                        (user_id, promo_key),
                    ).fetchone()
                    promo_claimable = claimed is None
        return {
            "survey_choice": survey_choice,
            "pass_status": pass_status,
            "promo_claimable": promo_claimable,
            "draft_history_limit": draft_history_limit,
            "practice_history_limit": practice_history_limit,
            "practice_weekly_used": practice_weekly_used,
            "practice_weekly_limit": practice_weekly_limit,
            "practice_weekly_reset_at": practice_weekly_reset_at,
        }

    def get_billing_snapshot(
        self, user_id: int, promo_until: int | None
    ) -> tuple[sqlite3.Row | None, list[sqlite3.Row], tuple[str, str, int] | None, bool]:
        """Fetch active pass, recent orders, pass source, and Free Pro promo eligibility in one connection."""
        self.ensure_schema()
        now = int(db.time.time())
        with self._connect() as conn:
            conn.execute("BEGIN")
            team = self._active_team(conn, user_id, now)
            own = conn.execute(
                "SELECT tier, expires_at FROM billing_passes WHERE user_id = ? AND expires_at > ?",
                (user_id, now),
            ).fetchone()
            active_pass = team if team is not None else own
            if team is not None and not team["is_owner"]:
                pass_status: tuple[str, str, int] | None = (
                    str(team["tier"]),
                    "team_member",
                    int(team["expires_at"]),
                )
            elif own is not None:
                pass_status = self._own_pass_status(conn, user_id, own)
            elif team is not None:
                pass_status = (str(team["tier"]), "team_member", int(team["expires_at"]))
            else:
                pass_status = None

            orders = conn.execute(
                """
                SELECT id, tier, days, amount, status, paid_at
                FROM billing_orders WHERE user_id = ?
                ORDER BY created_at DESC, id DESC LIMIT 10
                """,
                (user_id,),
            ).fetchall()

            promo_claimable = False
            if promo_until is not None and now < promo_until and pass_status is None:
                promo_key = f"free_pro_{promo_until}"
                claimed = conn.execute(
                    "SELECT 1 FROM promo_claims WHERE user_id = ? AND promo_key = ?",
                    (user_id, promo_key),
                ).fetchone()
                promo_claimable = claimed is None
        return active_pass, orders, pass_status, promo_claimable

    def billing_summary(self, user_id: int) -> tuple[sqlite3.Row | None, list[sqlite3.Row]]:
        self.ensure_schema()
        with self._connect() as conn:
            conn.execute("BEGIN")
            now = int(db.time.time())
            active_pass = self._active_team(conn, user_id, now)
            if active_pass is None:
                active_pass = conn.execute(
                    "SELECT tier, expires_at FROM billing_passes WHERE user_id = ? AND expires_at > ?",
                    (user_id, now),
                ).fetchone()
            orders = conn.execute(
                """
                SELECT id, tier, days, amount, status, paid_at
                FROM billing_orders WHERE user_id = ?
                ORDER BY created_at DESC, id DESC LIMIT 10
                """,
                (user_id,),
            ).fetchall()
        return active_pass, orders

    def reserve_billing_order(self, user_id: int, tier: str, days: int, amount: int, origin: str) -> sqlite3.Row:
        self.ensure_schema()
        with self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            now = int(db.time.time())
            team = self._active_team(conn, user_id, now)
            if team is not None and not team["is_owner"]:
                raise ValueError("group_member")
            active_pass = conn.execute(
                "SELECT tier FROM billing_passes WHERE user_id = ? AND expires_at > ?", (user_id, now)
            ).fetchone()
            block = billing_purchase_block(active_pass["tier"] if active_pass else None, tier)
            if block:
                raise ValueError(block)
            pending = conn.execute(
                "SELECT * FROM billing_orders WHERE user_id = ? AND status = 'pending'", (user_id,)
            ).fetchone()
            if pending:
                if (pending["tier"], pending["days"]) != (tier, days):
                    raise ValueError("pending_order")
                return pending
            order_id = secrets.token_hex(16)
            return conn.execute(
                """
                INSERT INTO billing_orders (id, user_id, tier, days, amount, return_origin, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *
                """,
                (order_id, user_id, tier, days, amount, origin, now),
            ).fetchone()

    def get_billing_order(self, user_id: int, order_id: str) -> sqlite3.Row | None:
        self.ensure_schema()
        with self._connect() as conn:
            return conn.execute(
                "SELECT * FROM billing_orders WHERE id = ? AND user_id = ?", (order_id, user_id)
            ).fetchone()

    def attach_billing_session(self, order_id: str, session_id: str) -> str:
        with self._connect() as conn:
            attached = conn.execute(
                """
                UPDATE billing_orders SET stripe_session_id = ?
                WHERE id = ? AND (
                    (status = 'pending' AND stripe_session_id IS NULL)
                    OR (status IN ('pending', 'paid') AND stripe_session_id = ?)
                )
                RETURNING status
                """,
                (session_id, order_id, session_id),
            ).fetchone()
            if attached is not None:
                return str(attached["status"])
            order = conn.execute("SELECT status FROM billing_orders WHERE id = ?", (order_id,)).fetchone()
            if order is not None and order["status"] == "closed":
                raise ValueError("checkout_closed")
            raise ValueError("checkout_session_mismatch")

    def close_uncreated_billing_order(self, order_id: str) -> bool:
        with self._connect() as conn:
            return (
                conn.execute(
                    "UPDATE billing_orders SET status = 'closed' WHERE id = ? AND status = 'pending' AND stripe_session_id IS NULL",
                    (order_id,),
                ).rowcount
                > 0
            )

    @staticmethod
    def _extended_pass(
        current_tier: str | None, current_end: int, tier: str, days: int, now: int
    ) -> tuple[str, int, int]:
        """Pass after a payment at ``now``: (tier, expires_at, paid_until)."""
        day = 24 * 60 * 60
        expires_at = now + days * day
        if current_tier is None or current_end <= now:
            return (tier, expires_at, expires_at)
        remaining_days = (current_end - now) // day
        if current_tier == tier:
            expires_at = current_end + days * day
        elif current_tier == "pro" and tier == "duo":
            expires_at += remaining_days // 2 * day
        elif tier == "team_pro":
            expires_at += remaining_days // 3 * day
        else:
            # A higher-tier pass appeared after checkout (e.g. granted by hand). The payment is already
            # taken, so never fail settlement: keep the higher tier and make it last at least as long
            # as the paid pass would have.
            return (current_tier, max(current_end, expires_at), expires_at)
        return (tier, expires_at, expires_at)

    @classmethod
    def _add_paid_until(cls, conn: sqlite3.Connection) -> None:
        """Add ``billing_passes.paid_until`` and fill it by replaying each user's promo claims and paid orders."""
        conn.execute("ALTER TABLE billing_passes ADD COLUMN paid_until INTEGER")
        events = conn.execute(
            """
            SELECT user_id, paid_at AS at, tier, days, NULL AS promo_key
            FROM billing_orders WHERE status = 'paid' AND paid_at IS NOT NULL
            UNION ALL
            SELECT user_id, claimed_at, 'pro', 0, promo_key FROM promo_claims WHERE promo_key LIKE 'free_pro_%'
            ORDER BY at
            """
        ).fetchall()
        passes: dict[int, tuple[str | None, int, int]] = {}
        for event in events:
            tier, end, paid_until = passes.get(event["user_id"], (None, 0, 0))
            if event["promo_key"] is None:
                tier, end, paid = cls._extended_pass(tier, end, event["tier"], event["days"], event["at"])
                paid_until = max(paid_until, paid)
            elif (promo_end := event["promo_key"].removeprefix("free_pro_")).isdigit():
                tier, end = "pro", int(promo_end)
            passes[event["user_id"]] = (tier, end, paid_until)
        conn.executemany(
            "UPDATE billing_passes SET paid_until = ? WHERE user_id = ?",
            [(paid_until, user_id) for user_id, (_, _, paid_until) in passes.items() if paid_until],
        )

    @classmethod
    def _extend_pass(
        cls, conn: sqlite3.Connection, user_id: int, tier: str, days: int, now: int, *, paid: bool
    ) -> tuple[str, int]:
        """Add ``days`` of ``tier`` to the user's pass and return the new (tier, expires_at)."""
        current = conn.execute("SELECT tier, expires_at FROM billing_passes WHERE user_id = ?", (user_id,)).fetchone()
        new_tier, expires_at, paid_until = cls._extended_pass(
            current["tier"] if current else None, current["expires_at"] if current else 0, tier, days, now
        )
        conn.execute(
            """
            INSERT INTO billing_passes (user_id, tier, expires_at, paid_until) VALUES (?, ?, ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET
                tier = excluded.tier,
                expires_at = excluded.expires_at,
                paid_until = COALESCE(
                    MAX(COALESCE(billing_passes.paid_until, 0), excluded.paid_until), billing_passes.paid_until
                )
            """,
            (user_id, new_tier, expires_at, paid_until if paid else None),
        )
        if not paid and current and current["tier"] != new_tier:
            # paid_until says until when, not for which tier: kept, it would report the free tier as bought.
            conn.execute("UPDATE billing_passes SET paid_until = NULL WHERE user_id = ?", (user_id,))
        if new_tier in GROUP_CAPACITY:
            # The user now runs their own group. A leftover seat in someone else's (its pass had lapsed when
            # this pass was bought or granted) would keep that group full once its owner renews.
            conn.execute("DELETE FROM team_memberships WHERE user_id = ?", (user_id,))
        return new_tier, expires_at

    def settle_billing_order(self, order_id: str, session_id: str, amount: int, payment_id: str | None) -> None:
        self.ensure_schema()
        with self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            order = conn.execute("SELECT * FROM billing_orders WHERE id = ?", (order_id,)).fetchone()
            if order is None:
                return  # The signing endpoint can also receive events from other sandbox apps.
            if order["amount"] != amount or order["stripe_session_id"] not in (None, session_id):
                raise ValueError("checkout_order_mismatch")
            if order["status"] != "pending":
                return
            if payment_id is None:
                conn.execute(
                    "UPDATE billing_orders SET status = 'closed', stripe_session_id = ? WHERE id = ?",
                    (session_id, order_id),
                )
                return

            now = int(db.time.time())
            conn.execute(
                """
                UPDATE billing_orders
                SET status = 'paid', stripe_session_id = ?, stripe_payment_id = ?, paid_at = ? WHERE id = ?
                """,
                (session_id, payment_id, now, order_id),
            )
            tier, expires_at = self._extend_pass(conn, order["user_id"], order["tier"], order["days"], now, paid=True)
            name = PASS_TIER_NAME[tier]
            days = order["days"]
            expiry = self._inbox_expiry_label(expires_at)
            self._insert_system_inbox_message(
                conn,
                order["user_id"],
                "billing",
                f"billing_settled:{order_id}",
                now,
                ("PromptPay payment confirmed", f"Your {days}-day {name} pass is active. It expires on {expiry}."),
                ("ชำระเงินผ่าน PromptPay สำเร็จ", f"เปิดใช้แพ็ก {name} {days} วันแล้ว หมดอายุวันที่ {expiry}"),
            )

    def find_billing_account(self, username: str) -> sqlite3.Row | None:
        """One account with its own pass, active or not (support CLI)."""
        self.ensure_schema()
        with self._connect() as conn:
            return conn.execute(
                """
                SELECT u.id, u.username, b.tier, b.expires_at, b.paid_until
                FROM users u LEFT JOIN billing_passes b ON b.user_id = u.id WHERE u.username = ?
                """,
                (username.strip().lstrip("@").lower(),),
            ).fetchone()

    def list_billing_orders(
        self, *, user_id: int | None = None, status: str | None = None, order_id: str | None = None, limit: int = 20
    ) -> list[sqlite3.Row]:
        """Newest orders of every account, with optional filters (support CLI)."""
        self.ensure_schema()
        with self._connect() as conn:
            return conn.execute(
                """
                SELECT o.id, u.username, o.tier, o.days, o.amount, o.status, o.created_at, o.paid_at,
                    o.stripe_session_id, o.stripe_payment_id
                FROM billing_orders o JOIN users u ON u.id = o.user_id
                WHERE (:user_id IS NULL OR o.user_id = :user_id)
                    AND (:status IS NULL OR o.status = :status)
                    AND (:order_id IS NULL OR o.id = :order_id)
                ORDER BY o.created_at DESC, o.id DESC LIMIT :limit
                """,
                {"user_id": user_id, "status": status, "order_id": order_id, "limit": limit},
            ).fetchall()

    def grant_pass(self, user_id: int, tier: str, days: int) -> None:
        """Give free days with the same stacking rules as a purchase. They never count as paid."""
        self.ensure_schema()
        with self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            now = int(db.time.time())
            team = self._active_team(conn, user_id, now)
            if team is not None and not team["is_owner"]:
                raise ValueError("group_member")
            new_tier, _ = self._extend_pass(conn, user_id, tier, days, now, paid=False)
            if new_tier != tier:
                raise ValueError("higher_tier_active")

    def revoke_pass(self, user_id: int) -> None:
        """End the user's own pass now. Orders, team history and Hero Pools stay."""
        self.ensure_schema()
        with self._connect() as conn:
            now = int(db.time.time())
            # paid_until ends too, or a later free grant would be reported as paid.
            ended = conn.execute(
                """
                UPDATE billing_passes SET expires_at = :now, paid_until = MIN(paid_until, :now)
                WHERE user_id = :user_id AND expires_at > :now
                """,
                {"now": now, "user_id": user_id},
            ).rowcount
            if not ended:
                raise ValueError("no_active_pass")

    @staticmethod
    def _active_team(conn: sqlite3.Connection, user_id: int, now: int) -> sqlite3.Row | None:
        return conn.execute(
            """
            SELECT b.user_id AS owner_id, u.username AS owner_username, b.tier, b.expires_at, 1 AS is_owner
            FROM billing_passes b JOIN users u ON u.id = b.user_id
            WHERE b.user_id = ? AND b.tier IN ('duo', 'team_pro') AND b.expires_at > ?
            UNION ALL
            SELECT b.user_id, u.username, b.tier, b.expires_at, 0
            FROM team_memberships m JOIN billing_passes b ON b.user_id = m.owner_id AND b.tier = m.tier
            JOIN users u ON u.id = b.user_id WHERE m.user_id = ? AND b.expires_at > ?
            LIMIT 1
            """,
            (user_id, now, user_id, now),
        ).fetchone()

    @classmethod
    def _active_team_pro(cls, conn: sqlite3.Connection, user_id: int, now: int) -> sqlite3.Row | None:
        team = cls._active_team(conn, user_id, now)
        return team if team is not None and str(team["tier"]) == "team_pro" else None

    @classmethod
    def _is_paid_user(cls, conn: sqlite3.Connection, user_id: int, now: int) -> bool:
        own_pass = conn.execute(
            "SELECT 1 FROM billing_passes WHERE user_id = ? AND expires_at > ?", (user_id, now)
        ).fetchone()
        return bool(own_pass or cls._active_team(conn, user_id, now))

    def is_paid_user(self, user_id: int) -> bool:
        self.ensure_schema()
        with self._connect() as conn:
            return self._is_paid_user(conn, user_id, int(db.time.time()))

    @classmethod
    def _personal_history_limit(cls, conn: sqlite3.Connection, user_id: int) -> int:
        return PAID_HISTORY_LIMIT if cls._is_paid_user(conn, user_id, int(db.time.time())) else db.FREE_HISTORY_LIMIT

    def personal_history_limit(self, user_id: int) -> int:
        self.ensure_schema()
        with self._connect() as conn:
            return self._personal_history_limit(conn, user_id)

    @staticmethod
    def _own_pass_status(conn: sqlite3.Connection, user_id: int, own: sqlite3.Row) -> tuple[str, str, int]:
        tier = str(own["tier"])
        expires_at = int(own["expires_at"])
        source = conn.execute(
            """
            SELECT CASE
                WHEN ? = 'pro' AND EXISTS (
                    SELECT 1 FROM promo_claims WHERE user_id = ? AND promo_key = ?
                ) THEN 'promo_free'
                WHEN EXISTS (SELECT 1 FROM billing_passes WHERE user_id = ? AND paid_until > ?) THEN 'paid'
                ELSE 'manual'
            END
            """,
            (tier, user_id, f"free_pro_{expires_at}", user_id, int(db.time.time())),
        ).fetchone()[0]
        return (tier, source, expires_at)

    @classmethod
    def _user_pass_status(cls, conn: sqlite3.Connection, user_id: int, now: int) -> tuple[str, str, int] | None:
        team = cls._active_team(conn, user_id, now)
        if team is not None and not team["is_owner"]:
            return (str(team["tier"]), "team_member", int(team["expires_at"]))
        own = conn.execute(
            "SELECT tier, expires_at FROM billing_passes WHERE user_id = ? AND expires_at > ?",
            (user_id, now),
        ).fetchone()
        if own is not None:
            return cls._own_pass_status(conn, user_id, own)
        if team is not None:
            return (str(team["tier"]), "team_member", int(team["expires_at"]))
        return None

    def user_pass_status(self, user_id: int) -> tuple[str, str, int] | None:
        self.ensure_schema()
        with self._connect() as conn:
            return self._user_pass_status(conn, user_id, int(db.time.time()))

    @classmethod
    def _practice_history_limit(cls, conn: sqlite3.Connection, user_id: int) -> int:
        return (
            PAID_PRACTICE_HISTORY_LIMIT
            if cls._is_paid_user(conn, user_id, int(db.time.time()))
            else FREE_PRACTICE_HISTORY_LIMIT
        )

    def practice_history_limit(self, user_id: int) -> int:
        self.ensure_schema()
        with self._connect() as conn:
            return self._practice_history_limit(conn, user_id)

    def consume_practice_weekly_quota(self, user_id: int, *, is_admin: bool = False) -> dict[str, int | None]:
        """Atomically charge 1 weekly Draft vs AI game for Free users; Paid/Admin users are unlimited."""
        self.ensure_schema()
        now = int(db.time.time())
        start_date, next_monday_ts = _practice_weekly_window(now)
        today_str = datetime.fromtimestamp(now, THAILAND_TZ).strftime("%Y-%m-%d")
        with self._lock, self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            is_paid = is_admin or self._is_paid_user(conn, user_id, now)
            used_row = conn.execute(
                """
                SELECT COALESCE(SUM(practice_quota_count), 0)
                FROM user_usage_daily
                WHERE user_id = ? AND usage_date >= ?
                """,
                (user_id, start_date),
            ).fetchone()
            used = int(used_row[0] or 0) if used_row is not None else 0
            if not is_paid and used >= FREE_WEEKLY_PRACTICE_LIMIT:
                raise ValueError("practice_quota_exhausted")
            conn.execute(
                """
                INSERT INTO user_usage_daily (user_id, usage_date, practice_quota_count, last_seen_at)
                VALUES (?, ?, 1, ?)
                ON CONFLICT(user_id, usage_date) DO UPDATE SET
                    practice_quota_count = user_usage_daily.practice_quota_count + 1,
                    last_seen_at = MAX(user_usage_daily.last_seen_at, excluded.last_seen_at)
                """,
                (user_id, today_str, now),
            )
            return {
                "used": used + 1,
                "limit": None if is_paid else FREE_WEEKLY_PRACTICE_LIMIT,
                "reset_at": next_monday_ts,
            }

    @staticmethod
    def _team_member_count(conn: sqlite3.Connection, team: sqlite3.Row) -> int:
        return (
            1
            + conn.execute(
                "SELECT COUNT(*) FROM team_memberships WHERE owner_id = ? AND tier = ?",
                (team["owner_id"], team["tier"]),
            ).fetchone()[0]
        )
