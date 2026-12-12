"""Pricing survey, user feedback, inbox messages, pass reminders and coach brief quota (UserDatabase mixin)."""

from __future__ import annotations

import json
import math
import sqlite3
from datetime import datetime, timedelta, timezone
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    pass

from src.backend import db
from src.backend.db import (
    _VISIBLE_INBOX,
    COACH_BRIEF_CACHE_PRUNE_INTERVAL_SECONDS,
    COACH_BRIEF_CACHE_TTL_SECONDS,
    COACH_BRIEF_COOLDOWN_SECONDS,
    COACH_BRIEF_LEASE_SECONDS,
    INBOX_CATEGORIES,
    INBOX_LIMIT,
    PASS_REMINDER_SECONDS,
    PASS_TIER_NAME,
    THAILAND_TZ,
    CoachBriefAdmission,
    coach_brief_quota_window,
    normalize_username,
)

_THAI_MONTHS = ("ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค.")
# Below this, the reminder leaves the Ranked count out: a small number is no reason to renew.
_REMINDER_MIN_RANK_GAMES = 3


class InboxMixin:
    """Pricing survey, user feedback, inbox messages, pass reminders and coach brief quota. Mixed into ``UserDatabase``; relies on its ``_connect`` and helpers."""

    def get_pricing_survey_choice(self, user_id: int) -> str | None:
        self.ensure_schema()
        with self._connect() as conn:
            row = conn.execute(
                "SELECT choice FROM pricing_survey_responses WHERE user_id = ? LIMIT 1",
                (user_id,),
            ).fetchone()
        if row is None:
            return None
        choice = str(row["choice"])
        return choice if choice in {"willing", "not_willing"} else None

    def has_answered_pricing_survey(self, user_id: int) -> bool:
        return self.get_pricing_survey_choice(user_id) is not None

    def record_pricing_survey(self, user_id: int | None, client_id: str | None, choice: str) -> None:
        if choice not in {"willing", "not_willing"}:
            raise ValueError("Invalid survey choice")
        norm_client_id = client_id.strip()[:64] if client_id and client_id.strip() else None
        now = int(db.time.time())
        self.ensure_schema()
        with self._lock, self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            if user_id is not None:
                existing_user = conn.execute(
                    "SELECT id FROM pricing_survey_responses WHERE user_id = ?",
                    (user_id,),
                ).fetchone()
                if existing_user is not None:
                    conn.execute(
                        "UPDATE pricing_survey_responses SET choice = ?, updated_at = ? WHERE id = ?",
                        (choice, now, int(existing_user["id"])),
                    )
                    return
                if norm_client_id is not None:
                    existing_client = conn.execute(
                        "SELECT id, user_id FROM pricing_survey_responses WHERE client_id = ?",
                        (norm_client_id,),
                    ).fetchone()
                    if existing_client is not None:
                        if existing_client["user_id"] is None:
                            conn.execute(
                                """
                                UPDATE pricing_survey_responses
                                SET user_id = ?, choice = ?, is_guest = 0, updated_at = ?
                                WHERE id = ?
                                """,
                                (user_id, choice, now, int(existing_client["id"])),
                            )
                            return
                        # Another account already claimed this browser client_id; store this user independently.
                        norm_client_id = None
                conn.execute(
                    """
                    INSERT INTO pricing_survey_responses
                        (user_id, client_id, choice, is_guest, created_at, updated_at)
                    VALUES (?, ?, ?, 0, ?, ?)
                    """,
                    (user_id, norm_client_id, choice, now, now),
                )
                return

            if norm_client_id is not None:
                existing_client = conn.execute(
                    "SELECT id FROM pricing_survey_responses WHERE client_id = ?",
                    (norm_client_id,),
                ).fetchone()
                if existing_client is not None:
                    conn.execute(
                        "UPDATE pricing_survey_responses SET choice = ?, updated_at = ? WHERE id = ?",
                        (choice, now, int(existing_client["id"])),
                    )
                    return
            conn.execute(
                """
                INSERT INTO pricing_survey_responses
                    (user_id, client_id, choice, is_guest, created_at, updated_at)
                VALUES (NULL, ?, ?, 1, ?, ?)
                """,
                (norm_client_id, choice, now, now),
            )

    def record_user_feedback(
        self,
        user_id: int | None,
        client_id: str | None,
        message: str,
        page_context: str | None = None,
    ) -> dict[str, Any]:
        """Store text feedback from either an authenticated user or a guest browser client."""
        clean_msg = message.strip()[:1500]
        if len(clean_msg) < 2:
            raise ValueError("Feedback message must be at least 2 characters")
        norm_client_id = client_id.strip()[:64] if client_id and client_id.strip() else None
        norm_ctx = page_context.strip()[:32] if page_context and page_context.strip() else None
        now = int(db.time.time())
        tz_th = timezone(timedelta(hours=7))
        created_at_th = datetime.fromtimestamp(now, tz_th).strftime("%Y-%m-%d %H:%M:%S")
        is_guest = 1 if user_id is None else 0
        self.ensure_schema()
        with self._lock, self._connect() as conn:
            cursor = conn.execute(
                """
                INSERT INTO user_feedback (user_id, client_id, message, is_guest, page_context, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (user_id, norm_client_id, clean_msg, is_guest, norm_ctx, now),
            )
            row_id = int(cursor.lastrowid or 0)
        return {
            "recorded": True,
            "id": row_id,
            "created_at_th": created_at_th,
        }

    @staticmethod
    def _inbox_expiry_label(expires_at: int) -> str:
        return datetime.fromtimestamp(expires_at, THAILAND_TZ).strftime("%Y-%m-%d %H:%M (UTC+7)")

    @staticmethod
    def _insert_system_inbox_message(
        conn: sqlite3.Connection,
        user_id: int,
        category: str,
        dedupe_key: str,
        now: int,
        english: tuple[str, str],
        thai: tuple[str, str],
    ) -> None:
        conn.execute(
            """
            INSERT INTO inbox_messages (target_user_id, category, dedupe_key, title, body, title_th, body_th, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(target_user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING
            """,
            (
                user_id,
                category,
                dedupe_key,
                *english,
                *thai,
                datetime.fromtimestamp(now, timezone.utc).isoformat(timespec="microseconds"),
            ),
        )

    @staticmethod
    def _paid_pass_reminder(
        conn: sqlite3.Connection, user_id: int, tier: str, expires_at: int, now: int
    ) -> tuple[tuple[str, str], tuple[str, str]] | None:
        """English and Thai (title, body) for a pass the user paid for, or None for any other pass.

        The same tier can only be bought again after it expires (``billing_purchase_block``), so say "after".
        """
        from src.backend.billing import PRICE_SATANG

        order = conn.execute(
            """
            SELECT o.days FROM billing_orders o JOIN billing_passes b ON b.user_id = o.user_id
            WHERE o.user_id = ? AND o.status = 'paid' AND o.tier = ? AND b.paid_until > ?
            ORDER BY o.paid_at DESC LIMIT 1
            """,
            (user_id, tier, now),
        ).fetchone()
        if order is None:
            return None
        name = PASS_TIER_NAME[tier]
        end = datetime.fromtimestamp(expires_at, THAILAND_TZ)
        english = f"It expires on {end.day} {end:%b} at {end:%H:%M} (Thai time)."
        thai = f"หมดอายุ {end.day} {_THAI_MONTHS[end.month - 1]} {end:%H:%M} น."
        offer_en = offer_th = ""
        if (tier, order["days"]) == ("pro", 7):
            week_start = (datetime.fromtimestamp(now, THAILAND_TZ) - timedelta(days=6)).strftime("%Y-%m-%d")
            games = conn.execute(
                "SELECT COALESCE(SUM(rank_game_count), 0) FROM user_usage_daily WHERE user_id = ? AND usage_date >= ?",
                (user_id, week_start),
            ).fetchone()[0]
            if games >= _REMINDER_MIN_RANK_GAMES:
                english += f" You used the Ranked page for {games} games in the last 7 days."
                thai += f" 7 วันที่ผ่านมาคุณใช้หน้าแรงค์ไป {games} เกม"
            week, month = PRICE_SATANG[("pro", 7)] // 100, PRICE_SATANG[("pro", 30)] // 100
            per_day = math.ceil(month / 30)
            offer_en = f" 30 days cost {month} baht, at most {per_day} baht a day (7 days cost {week} baht)."
            offer_th = f" แบบ 30 วัน {month} บาท ตกวันละไม่เกิน {per_day} บาท (แบบ 7 วัน {week} บาท)"
        english += f" You can renew on the Plans page after it expires.{offer_en} Your saved data stays."
        thai += f" หลังหมดอายุ ต่อได้ที่หน้าแพ็กเกจ{offer_th} ข้อมูลที่บันทึกไว้ไม่หาย"
        return (f"Your {name} pass expires soon", english), (f"{name} ของคุณใกล้หมดอายุ", thai)

    def _maybe_remind_pass_expiry(self, conn: sqlite3.Connection, user_id: int, now: int) -> None:
        sql = """
            SELECT b.tier, b.expires_at, p.promo_key IS NOT NULL AS is_promo
            FROM billing_passes b
            LEFT JOIN promo_claims p ON p.user_id = b.user_id AND p.promo_key = 'free_pro_' || b.expires_at
            WHERE b.user_id = ? AND b.expires_at > ?
        """

        def pending_reminder() -> tuple[sqlite3.Row, str, str | None] | None:
            row = conn.execute(sql, (user_id, now)).fetchone()
            owner = None
            if row is None:
                row = self._active_team(conn, user_id, now)
                if row is None or row["is_owner"]:
                    return None
                owner = row["owner_username"]
            expires_at = row["expires_at"]
            if expires_at > now + PASS_REMINDER_SECONDS:
                return None
            key = f"team_pass_expiry:{row['owner_id']}:{expires_at}" if owner else f"pass_expiry:{expires_at}"
            if conn.execute(
                "SELECT 1 FROM inbox_messages WHERE target_user_id = ? AND dedupe_key = ?", (user_id, key)
            ).fetchone():
                return None
            return row, key, owner

        if pending_reminder() is None:
            return
        # Recheck after acquiring the write lock in case another request sent it or renewed the pass.
        conn.execute("BEGIN IMMEDIATE")
        reminder = pending_reminder()
        if reminder is None:
            return
        row, key, owner = reminder
        name = PASS_TIER_NAME[row["tier"]]
        expiry = self._inbox_expiry_label(row["expires_at"])
        if owner:
            english = ("Your team pass expires soon", f"Your team's {name} access via @{owner} expires on {expiry}.")
            thai = ("แพ็กทีมใกล้หมดอายุ", f"สิทธิ์ทีม {name} จาก @{owner} หมดอายุวันที่ {expiry}")
        else:
            english = ("Your pass expires soon", f"Your {name} pass expires on {expiry}. View your pass in Profile.")
            thai = ("แพ็กของคุณใกล้หมดอายุ", f"แพ็ก {name} หมดอายุวันที่ {expiry} ดูรายละเอียดได้ในโปรไฟล์")
            if not row["is_promo"]:
                paid = self._paid_pass_reminder(conn, user_id, row["tier"], row["expires_at"], now)
                english, thai = paid or (english, thai)
        category = "promo" if owner is None and row["is_promo"] else "billing"
        self._insert_system_inbox_message(conn, user_id, category, key, now, english, thai)

    def get_inbox_messages(self, user_id: int | None, limit: int = INBOX_LIMIT) -> dict[str, Any]:
        self.ensure_schema()
        now = int(db.time.time())
        with self._connect() as conn:
            user_created_at: float | None = None
            if user_id is not None:
                self._maybe_remind_pass_expiry(conn, user_id, now)
                user_row = conn.execute("SELECT created_at FROM users WHERE id = ?", (user_id,)).fetchone()
                if user_row and user_row["created_at"] is not None:
                    user_created_at = float(user_row["created_at"])
            rows = conn.execute(
                _VISIBLE_INBOX
                + """
                SELECT m.id, m.category, m.title, m.body, m.title_th, m.body_th, m.created_at, m.reply_to_feedback_id,
                       f.message AS quoted_feedback, r.message_id IS NOT NULL AS is_read,
                       m.target_user_id IS NULL AS is_broadcast
                FROM visible m
                LEFT JOIN user_feedback f ON f.id = m.reply_to_feedback_id AND f.user_id = :user_id
                LEFT JOIN inbox_reads r ON r.message_id = m.id AND r.user_id = :user_id
                ORDER BY m.created_at DESC, m.id DESC
                """,
                {"user_id": user_id, "now": now, "limit": max(1, min(INBOX_LIMIT, limit))},
            ).fetchall()
        messages = []
        seen_capped_broadcast = False
        for row in rows:
            item = dict(row)
            item["is_broadcast"] = bool(item["is_broadcast"])
            item["is_read"] = bool(item["is_read"])
            if item["is_broadcast"]:
                if user_id is None:
                    if seen_capped_broadcast:
                        item["is_read"] = True
                    seen_capped_broadcast = True
                elif user_created_at is not None:
                    try:
                        msg_ts = datetime.fromisoformat(str(item["created_at"]).replace("Z", "+00:00")).timestamp()
                    except ValueError:
                        msg_ts = user_created_at
                    if msg_ts < user_created_at:
                        if seen_capped_broadcast:
                            item["is_read"] = True
                        seen_capped_broadcast = True
            messages.append(item)
        return {"messages": messages, "unread_count": sum(not row["is_read"] for row in messages)}

    def mark_inbox_read(self, user_id: int, message_ids: list[int] | None) -> None:
        self.ensure_schema()
        with self._lock, self._connect() as conn:
            conn.execute(
                _VISIBLE_INBOX
                + """
                INSERT OR IGNORE INTO inbox_reads (user_id, message_id, read_at)
                SELECT :user_id, id, :read_at FROM visible
                WHERE :ids IS NULL OR id IN (SELECT value FROM json_each(:ids))
                """,
                {
                    "user_id": user_id,
                    "now": int(db.time.time()),
                    "limit": INBOX_LIMIT,
                    "read_at": datetime.now(timezone.utc).isoformat(),
                    "ids": None if message_ids is None else json.dumps(message_ids),
                },
            )

    def create_inbox_message(
        self,
        *,
        created_by_user_id: int | None,
        category: str,
        title: str,
        body: str,
        target_user_id: int | None = None,
        target_username: str | None = None,
        reply_to_feedback_id: int | None = None,
    ) -> dict[str, Any]:
        title, body = title.strip(), body.strip()
        if category not in INBOX_CATEGORIES or not (1 <= len(title) <= 160 and 1 <= len(body) <= 2000):
            raise ValueError("Invalid message category, title or body")
        if target_user_id is not None and target_username is not None:
            raise ValueError("Specify a single recipient")
        self.ensure_schema()
        with self._lock, self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            if target_username is not None:
                normalized = normalize_username(target_username.removeprefix("@"))
                target = conn.execute("SELECT id, username FROM users WHERE username = ?", (normalized,)).fetchone()
            elif target_user_id is not None:
                target = conn.execute("SELECT id, username FROM users WHERE id = ?", (target_user_id,)).fetchone()
            else:
                target = None
            if target is None and (target_user_id is not None or target_username is not None):
                raise ValueError("inbox_recipient_not_found")
            user_id = target["id"] if target is not None else None
            if user_id is None and (category == "direct" or reply_to_feedback_id is not None):
                raise ValueError("A direct message or reply requires a recipient")
            if (
                reply_to_feedback_id is not None
                and not conn.execute(
                    "SELECT 1 FROM user_feedback WHERE id = ? AND user_id = ? AND is_guest = 0",
                    (reply_to_feedback_id, user_id),
                ).fetchone()
            ):
                raise ValueError("inbox_feedback_recipient_mismatch")
            created_at = datetime.now(timezone.utc).isoformat()
            cursor = conn.execute(
                """
                INSERT INTO inbox_messages
                    (target_user_id, reply_to_feedback_id, category, title, body, created_by_user_id, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (user_id, reply_to_feedback_id, category, title, body, created_by_user_id, created_at),
            )
            return {
                "id": cursor.lastrowid,
                "target_user_id": user_id,
                "target_username": target["username"] if target else None,
                "reply_to_feedback_id": reply_to_feedback_id,
                "category": category,
                "title": title,
                "body": body,
                "created_at": created_at,
            }

    def delete_inbox_message(self, message_id: int) -> bool:
        self.ensure_schema()
        with self._lock, self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            cursor = conn.execute("DELETE FROM inbox_messages WHERE id = ?", (message_id,))
            return cursor.rowcount > 0

    def get_admin_inbox_messages(self, limit: int = INBOX_LIMIT) -> list[dict[str, Any]]:
        self.ensure_schema()
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT m.id, m.target_user_id, u.username AS target_username, m.reply_to_feedback_id,
                       m.category, m.title, m.body, m.created_at
                FROM inbox_messages m LEFT JOIN users u ON u.id = m.target_user_id
                ORDER BY m.id DESC LIMIT ?
                """,
                (limit,),
            ).fetchall()
        return [dict(row) for row in rows]

    def get_coach_brief_quota(self, user_id: int, daily_limit: int, now: int) -> tuple[int, int]:
        self.ensure_schema()
        day, reset_at = coach_brief_quota_window(now)
        # Keep the existing day_utc columns for compatibility. New entries use the Bangkok date.
        with self._connect() as conn:
            row = conn.execute(
                "SELECT calls FROM coach_brief_usage_daily WHERE user_id = ? AND day_utc = ?", (user_id, day)
            ).fetchone()
        return max(0, daily_limit - (row["calls"] if row else 0)), reset_at

    def reserve_coach_brief(
        self, user_id: int, cache_key: str, daily_limit: int, global_limit: int, now: int
    ) -> CoachBriefAdmission:
        """Count each provider attempt once and lease the cache key across API workers."""
        self.ensure_schema()
        day, reset_at = coach_brief_quota_window(now)
        cooldown_day, _ = coach_brief_quota_window(now - COACH_BRIEF_COOLDOWN_SECONDS)
        cache_cutoff = now - COACH_BRIEF_CACHE_TTL_SECONDS
        with self._connect() as conn:
            if now < self._coach_cache_cleanup_after:
                fast_cached = conn.execute(
                    "SELECT brief_json FROM coach_brief_cache WHERE cache_key = ? AND reserved_at >= ?",
                    (cache_key, cache_cutoff),
                ).fetchone()
                if fast_cached and fast_cached["brief_json"] is not None:
                    usage_row = conn.execute(
                        "SELECT calls FROM coach_brief_usage_daily WHERE user_id = ? AND day_utc = ?",
                        (user_id, day),
                    ).fetchone()
                    remaining = max(0, daily_limit - (usage_row["calls"] if usage_row else 0))
                    return CoachBriefAdmission("cached", remaining, reset_at, brief_json=fast_cached["brief_json"])
            conn.execute("BEGIN IMMEDIATE")
            if now >= self._coach_cache_cleanup_after:
                conn.execute("DELETE FROM coach_brief_cache WHERE reserved_at < ?", (cache_cutoff,))
                self._coach_cache_cleanup_after = now + COACH_BRIEF_CACHE_PRUNE_INTERVAL_SECONDS
            usage = conn.execute(
                """
                SELECT day_utc, calls, last_requested_at FROM coach_brief_usage_daily
                WHERE user_id = ? AND day_utc >= ? ORDER BY day_utc DESC LIMIT 1
                """,
                (user_id, cooldown_day),
            ).fetchone()
            used = usage["calls"] if usage and usage["day_utc"] == day else 0
            remaining = max(0, daily_limit - used)
            cached = conn.execute(
                "SELECT brief_json, reserved_at FROM coach_brief_cache WHERE cache_key = ? AND reserved_at >= ?",
                (cache_key, cache_cutoff),
            ).fetchone()
            if cached and cached["brief_json"] is not None:
                return CoachBriefAdmission("cached", remaining, reset_at, brief_json=cached["brief_json"])
            if cached and cached["reserved_at"] + COACH_BRIEF_LEASE_SECONDS > now:
                return CoachBriefAdmission("in_progress", remaining, reset_at, retry_after=3)
            if remaining == 0:
                return CoachBriefAdmission("user_limit", remaining, reset_at, retry_after=reset_at - now)
            if usage and (wait := usage["last_requested_at"] + COACH_BRIEF_COOLDOWN_SECONDS - now) > 0:
                return CoachBriefAdmission("cooldown", remaining, reset_at, retry_after=wait)
            global_usage = conn.execute(
                "SELECT calls FROM coach_brief_global_daily WHERE day_utc = ?", (day,)
            ).fetchone()
            if (global_usage["calls"] if global_usage else 0) >= global_limit:
                return CoachBriefAdmission("global_limit", remaining, reset_at, retry_after=reset_at - now)
            conn.execute(
                """
                INSERT INTO coach_brief_usage_daily (user_id, day_utc, calls, last_requested_at)
                VALUES (?, ?, 1, ?)
                ON CONFLICT(user_id, day_utc) DO UPDATE SET calls = calls + 1, last_requested_at = excluded.last_requested_at
                """,
                (user_id, day, now),
            )
            conn.execute(
                """
                INSERT INTO coach_brief_global_daily (day_utc, calls) VALUES (?, 1)
                ON CONFLICT(day_utc) DO UPDATE SET calls = calls + 1
                """,
                (day,),
            )
            conn.execute(
                """
                INSERT INTO coach_brief_cache (cache_key, reserved_at) VALUES (?, ?)
                ON CONFLICT(cache_key) DO UPDATE SET reserved_at = excluded.reserved_at, brief_json = NULL
                """,
                (cache_key, now),
            )
            return CoachBriefAdmission("reserved", remaining - 1, reset_at, reserved_at=now)

    def refund_coach_brief(self, user_id: int, day_utc: str) -> None:
        """Return a user's attempt while retaining provider spend and cooldown."""
        with self._connect() as conn:
            conn.execute(
                "UPDATE coach_brief_usage_daily SET calls = MAX(calls - 1, 0) WHERE user_id = ? AND day_utc = ?",
                (user_id, day_utc),
            )

    def finish_coach_brief(self, cache_key: str, reserved_at: int, brief_json: str | None) -> None:
        # A stale request cannot complete or clear a newer lease for this key.
        where = "WHERE cache_key = ? AND reserved_at = ? AND brief_json IS NULL"
        with self._connect() as conn:
            if brief_json is None:
                conn.execute(f"DELETE FROM coach_brief_cache {where}", (cache_key, reserved_at))
            else:
                conn.execute(
                    f"UPDATE coach_brief_cache SET brief_json = ? {where}", (brief_json, cache_key, reserved_at)
                )
