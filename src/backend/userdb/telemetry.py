"""Admin feedback list, daily/page visits, site events and predict telemetry (UserDatabase mixin)."""

from __future__ import annotations

import re
from collections.abc import Iterable
from datetime import datetime, timedelta, timezone
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    pass

from src.backend import db
from src.backend.db import (
    PAGE_VISIT_RETENTION_DAYS,
)


class TelemetryMixin:
    """Admin feedback list, daily/page visits, site events and predict telemetry. Mixed into ``UserDatabase``; relies on its ``_connect`` and helpers."""

    def get_admin_feedback(self, limit: int = 300, admin_usernames: Iterable[str] = ()) -> dict[str, Any]:
        """Return written user/guest feedback entries newest-first for owner inspection.

        ``total`` and ``items`` cover every entry; today, member and guest counts leave out the owner's own tests.
        """
        from src.backend.analytics import exclude_owner_activity

        safe_limit = max(1, min(500, int(limit)))
        self.ensure_schema()
        now = int(db.time.time())
        tz_th = timezone(timedelta(hours=7))
        now_dt = datetime.fromtimestamp(now, tz_th)
        today_start = int(datetime(now_dt.year, now_dt.month, now_dt.day, 0, 0, 0, tzinfo=tz_th).timestamp())
        with self._connect() as conn:
            exclude_owner_activity(conn, admin_usernames)
            agg_row = conn.execute(
                """
                SELECT
                    COUNT(*) AS total,
                    COALESCE(SUM(not_owner AND created_at >= ?), 0) AS today,
                    COALESCE(SUM(not_owner AND is_guest = 0), 0) AS member_total,
                    COALESCE(SUM(not_owner AND is_guest = 1), 0) AS guest_total
                FROM (
                    SELECT created_at, is_guest,
                           NOT is_owner(user_id) AND NOT is_owner_client(client_id) AS not_owner
                    FROM user_feedback
                )
                """,
                (today_start,),
            ).fetchone()
            rows = conn.execute(
                """
                SELECT
                    f.id,
                    f.user_id,
                    f.message,
                    f.is_guest,
                    f.client_id,
                    f.page_context,
                    f.created_at,
                    u.username,
                    u.display_name,
                    u.email,
                    (SELECT COUNT(*) FROM inbox_messages WHERE reply_to_feedback_id = f.id) AS reply_count,
                    (SELECT MAX(created_at) FROM inbox_messages WHERE reply_to_feedback_id = f.id) AS last_replied_at
                FROM user_feedback f
                LEFT JOIN users u ON u.id = f.user_id
                ORDER BY f.created_at DESC, f.id DESC
                LIMIT ?
                """,
                (safe_limit,),
            ).fetchall()
        items = [
            {
                "id": int(r["id"]),
                "user_id": r["user_id"],
                "reply_count": r["reply_count"],
                "last_replied_at": r["last_replied_at"],
                "message": str(r["message"]),
                "is_guest": bool(r["is_guest"]),
                "username": str(r["username"]) if r["username"] else None,
                "display_name": str(r["display_name"]) if r["display_name"] else None,
                "email": str(r["email"]) if r["email"] else None,
                "client_id": str(r["client_id"]) if r["client_id"] else None,
                "page_context": str(r["page_context"]) if r["page_context"] else None,
                "created_at_th": datetime.fromtimestamp(int(r["created_at"]), tz_th).strftime("%Y-%m-%d %H:%M:%S"),
            }
            for r in rows
        ]
        return {
            "generated_at_th": now_dt.strftime("%Y-%m-%d %H:%M:%S"),
            "total": int(agg_row["total"] or 0),
            "today": int(agg_row["today"] or 0),
            "member_total": int(agg_row["member_total"] or 0),
            "guest_total": int(agg_row["guest_total"] or 0),
            "items": items,
        }

    def record_daily_visit(
        self,
        *,
        client_id: str,
        user_id: int | None,
        device_type: str | None = None,
        visit_date_override: str | None = None,
    ) -> str:
        """Record at most one visit row per client_id per UTC+7 calendar day."""
        self.ensure_schema()
        now = int(db.time.time())
        tz_th = timezone(timedelta(hours=7))
        today_str = visit_date_override or datetime.fromtimestamp(now, tz_th).strftime("%Y-%m-%d")
        norm_device = device_type if device_type in {"mobile", "desktop"} else None

        with self._lock, self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            already_today = conn.execute(
                "SELECT device_type FROM daily_visits WHERE client_id = ? AND visit_date = ?",
                (client_id, today_str),
            ).fetchone()
            row = conn.execute(
                "SELECT MIN(visit_date) AS first_seen FROM daily_visits WHERE client_id = ?",
                (client_id,),
            ).fetchone()
            existing_first = str(row["first_seen"]) if row and row["first_seen"] else None
            first_seen = min(existing_first, today_str) if existing_first else today_str
            conn.execute(
                """
                INSERT INTO daily_visits (client_id, visit_date, user_id, first_seen_date, created_at, device_type)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(client_id, visit_date) DO UPDATE SET
                    user_id = COALESCE(daily_visits.user_id, excluded.user_id),
                    first_seen_date = MIN(daily_visits.first_seen_date, excluded.first_seen_date),
                    device_type = COALESCE(daily_visits.device_type, excluded.device_type)
                """,
                (client_id, today_str, user_id, first_seen, now, norm_device),
            )
            if (already_today is None or already_today["device_type"] is None) and norm_device is not None:
                conn.execute(
                    """
                    INSERT INTO site_events_daily (event_date, metric_key, count)
                    VALUES (?, ?, 1)
                    ON CONFLICT(event_date, metric_key) DO UPDATE SET
                        count = site_events_daily.count + 1
                    """,
                    (today_str, f"device_{norm_device}"),
                )
        return today_str

    def record_page_visit(self, *, client_id: str, user_id: int | None, page: str) -> str:
        """Record at most one row per client_id, UTC+7 day, page and account for unique per-page usage.

        Rows older than PAGE_VISIT_RETENTION_DAYS are pruned once per day; the dashboard reads only 7 days.
        """
        self.ensure_schema()
        now_th = datetime.fromtimestamp(int(db.time.time()), timezone(timedelta(hours=7)))
        today_str = now_th.strftime("%Y-%m-%d")
        with self._lock, self._connect() as conn:
            conn.execute(
                """
                INSERT INTO page_visits_daily (client_id, visit_date, page, user_id, user_key)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(client_id, visit_date, page, user_key) DO NOTHING
                """,
                (client_id, today_str, page, user_id, user_id or 0),
            )
            if self._page_visits_pruned_on != today_str:
                cutoff = (now_th - timedelta(days=PAGE_VISIT_RETENTION_DAYS)).strftime("%Y-%m-%d")
                conn.execute("DELETE FROM page_visits_daily WHERE visit_date < ?", (cutoff,))
                self._page_visits_pruned_on = today_str
        return today_str

    def client_used_by_admin(self, client_id: str, admin_usernames: tuple[str, ...] | frozenset[str]) -> bool:
        """Whether an admin account was ever signed in on this browser client (its activity is owner testing)."""
        admins = sorted({u.strip().lower() for u in admin_usernames if u and u.strip()})
        if not admins or not client_id:
            return False
        self.ensure_schema()
        marks = ",".join("?" for _ in admins)
        with self._connect() as conn:
            row = conn.execute(
                f"""
                SELECT 1 FROM users u
                WHERE lower(u.username) IN ({marks})
                  AND (
                      EXISTS (SELECT 1 FROM daily_visits v WHERE v.client_id = ? AND v.user_id = u.id)
                      OR EXISTS (SELECT 1 FROM page_visits_daily p WHERE p.client_id = ? AND p.user_id = u.id)
                  )
                LIMIT 1
                """,
                (*admins, client_id, client_id),
            ).fetchone()
        return row is not None

    def record_site_events(self, events: dict[str, int]) -> None:
        """Batch-increment daily site_events_daily counters."""
        clean = [(str(k), int(v)) for k, v in events.items() if int(v) > 0]
        if not clean:
            return
        self.ensure_schema()
        tz_th = timezone(timedelta(hours=7))
        today_str = datetime.fromtimestamp(int(db.time.time()), tz_th).strftime("%Y-%m-%d")
        with self._lock, self._connect() as conn:
            conn.executemany(
                """
                INSERT INTO site_events_daily (event_date, metric_key, count)
                VALUES (?, ?, ?)
                ON CONFLICT(event_date, metric_key) DO UPDATE SET
                    count = site_events_daily.count + excluded.count
                """,
                [(today_str, key, delta) for key, delta in clean],
            )

    def record_predict_telemetry(
        self,
        *,
        user_id: int | None,
        client_id: str | None,
        elapsed_ms: int,
        use_lookahead: bool,
    ) -> None:
        """Record member/guest prediction counts, latency histogram buckets, and per-client/user counters."""
        self.ensure_schema()
        now = int(db.time.time())
        tz_th = timezone(timedelta(hours=7))
        today_str = datetime.fromtimestamp(now, tz_th).strftime("%Y-%m-%d")
        lat = max(0, int(elapsed_ms))
        if lat < 25:
            bucket = "lat_lt_25ms"
        elif lat < 100:
            bucket = "lat_25_100ms"
        elif lat < 500:
            bucket = "lat_100_500ms"
        else:
            bucket = "lat_gt_500ms"

        events = [
            (today_str, "predict_member" if user_id is not None else "predict_guest", 1),
            (today_str, "predict_lat_count", 1),
            (today_str, "predict_lat_sum_ms", lat),
            (today_str, bucket, 1),
        ]
        if use_lookahead:
            events.append((today_str, "predict_lookahead_count", 1))

        valid_cid = (
            client_id.strip() if client_id and re.fullmatch(r"^[a-zA-Z0-9_-]{8,64}$", client_id.strip()) else None
        )
        with self._lock, self._connect() as conn:
            conn.executemany(
                """
                INSERT INTO site_events_daily (event_date, metric_key, count)
                VALUES (?, ?, ?)
                ON CONFLICT(event_date, metric_key) DO UPDATE SET
                    count = site_events_daily.count + excluded.count
                """,
                events,
            )
            if user_id is not None:
                conn.execute(
                    """
                    INSERT INTO user_usage_daily (user_id, usage_date, predict_count, draft_save_count, last_seen_at)
                    VALUES (?, ?, 1, 0, ?)
                    ON CONFLICT(user_id, usage_date) DO UPDATE SET
                        predict_count = user_usage_daily.predict_count + 1,
                        last_seen_at = MAX(user_usage_daily.last_seen_at, excluded.last_seen_at)
                    """,
                    (user_id, today_str, now),
                )
            elif valid_cid is not None:
                conn.execute(
                    """
                    INSERT INTO daily_visits
                        (client_id, visit_date, user_id, first_seen_date, created_at, predict_count)
                    VALUES (
                        ?, ?, NULL,
                        COALESCE((SELECT MIN(visit_date) FROM daily_visits WHERE client_id = ?), ?),
                        ?, 1
                    )
                    ON CONFLICT(client_id, visit_date) DO UPDATE SET
                        predict_count = daily_visits.predict_count + 1
                    """,
                    (valid_cid, today_str, valid_cid, today_str, now),
                )
