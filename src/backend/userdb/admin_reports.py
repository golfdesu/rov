"""Owner growth report, per-user usage and the users report (UserDatabase mixin)."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    pass

from src.backend import db
from src.backend.db import (
    ADMIN_GROWTH_PROMO_LIST_LIMIT,
    ADMIN_GROWTH_WINDOW_DAYS,
    GROUP_CAPACITY,
    USER_DAILY_PRACTICE_COMPLETE_CAP,
    USER_DAILY_RANK_GAME_CAP,
    _epoch_ms,
    _safe_json_loads,
)
from src.backend.userdb.billing import _practice_weekly_window


class AdminReportsMixin:
    """Owner growth report, per-user usage and the users report. Mixed into ``UserDatabase``; relies on its ``_connect`` and helpers."""

    def get_admin_growth_report(
        self, admin_usernames: frozenset[str] = frozenset(), days: int = ADMIN_GROWTH_WINDOW_DAYS
    ) -> dict[str, Any]:
        """Daily trend, member conversion funnel, expired-promo win-back list and Ranked usage.

        Owner accounts, and browsers they signed in on, are left out of visit, page, member and order figures.
        The site_events_daily counters have no user column; /telemetry/event drops owner events before they
        are counted (from 2026-12-10), so only figures recorded before then still include owner testing.
        """
        from src.backend.analytics import exclude_owner_activity

        self.ensure_schema()
        now = int(db.time.time())
        week_start_date, _ = _practice_weekly_window(now)
        tz_th = timezone(timedelta(hours=7))
        now_dt = datetime.fromtimestamp(now, tz_th)
        dates = [(now_dt - timedelta(days=offset)).strftime("%Y-%m-%d") for offset in range(days - 1, -1, -1)]
        start_date = dates[0]
        start_ts = int(datetime.strptime(start_date, "%Y-%m-%d").replace(tzinfo=tz_th).timestamp())
        week_start = dates[-7] if len(dates) >= 7 else start_date

        def bkk_date(column: str) -> str:
            return f"date({column}, 'unixepoch', '+7 hours')"

        with self._connect() as conn:
            admin_ids, admin_clients = exclude_owner_activity(conn, admin_usernames)

            def not_admin(user_id: Any) -> bool:
                return user_id is None or int(user_id) not in admin_ids

            visits: dict[str, dict[str, int]] = {d: {"dau": 0, "new": 0} for d in dates}
            visitor_client_ids: set[str] = set()
            for r in conn.execute(
                "SELECT visit_date, client_id, first_seen_date FROM daily_visits WHERE visit_date >= ?",
                (start_date,),
            ).fetchall():
                client_id = str(r["client_id"])
                if client_id in admin_clients or r["visit_date"] not in visits:
                    continue
                visitor_client_ids.add(client_id)
                bucket = visits[r["visit_date"]]
                bucket["dau"] += 1
                if r["first_seen_date"] == r["visit_date"]:
                    bucket["new"] += 1

            signups: dict[str, int] = {}
            for r in conn.execute(
                f"SELECT {bkk_date('created_at')} AS d, id FROM users WHERE created_at >= ?",
                (start_ts,),
            ).fetchall():
                if not_admin(r["id"]):
                    signups[r["d"]] = signups.get(r["d"], 0) + 1

            event_keys = (
                "draft_started",
                "practice_started",
                "draft_completed_18",
                "practice_completed_18",
                "tab_plans",
                "tab_rank",
                "rank_hide_hero",
                "rank_game_started",
            )
            events: dict[str, dict[str, int]] = {d: dict.fromkeys(event_keys, 0) for d in dates}
            placeholders = ",".join("?" for _ in event_keys)
            for r in conn.execute(
                f"""
                SELECT event_date, metric_key, count FROM site_events_daily
                WHERE event_date >= ? AND metric_key IN ({placeholders})
                """,
                (start_date, *event_keys),
            ).fetchall():
                if r["event_date"] in events:
                    events[r["event_date"]][r["metric_key"]] = int(r["count"])

            orders_created: dict[str, int] = {}
            orders_paid: dict[str, int] = {}
            revenue: dict[str, float] = {}
            checkout_users: set[int] = set()
            paid_users: set[int] = set()
            for r in conn.execute(
                f"""
                SELECT user_id, status, amount,
                       {bkk_date("created_at")} AS created_d,
                       CASE WHEN paid_at IS NOT NULL THEN {bkk_date("paid_at")} END AS paid_d,
                       created_at, paid_at
                FROM billing_orders WHERE created_at >= ? OR paid_at >= ?
                """,
                (start_ts, start_ts),
            ).fetchall():
                if not not_admin(r["user_id"]):
                    continue
                if int(r["created_at"]) >= start_ts:
                    orders_created[r["created_d"]] = orders_created.get(r["created_d"], 0) + 1
                    checkout_users.add(int(r["user_id"]))
                if r["status"] == "paid" and r["paid_at"] and int(r["paid_at"]) >= start_ts:
                    orders_paid[r["paid_d"]] = orders_paid.get(r["paid_d"], 0) + 1
                    revenue[r["paid_d"]] = revenue.get(r["paid_d"], 0.0) + int(r["amount"] or 0) / 100.0
                    paid_users.add(int(r["user_id"]))

            trend = [
                {
                    "date": d,
                    "dau": visits[d]["dau"],
                    "new_clients": visits[d]["new"],
                    "returning_clients": max(0, visits[d]["dau"] - visits[d]["new"]),
                    "signups": signups.get(d, 0),
                    "sessions_started": events[d]["draft_started"] + events[d]["practice_started"],
                    "games_completed": events[d]["draft_completed_18"] + events[d]["practice_completed_18"],
                    "plans_views": events[d]["tab_plans"],
                    "rank_opens": events[d]["tab_rank"],
                    "rank_games": events[d]["rank_game_started"],
                    "orders_created": orders_created.get(d, 0),
                    "orders_paid": orders_paid.get(d, 0),
                    "revenue_thb": round(revenue.get(d, 0.0), 2),
                }
                for d in dates
            ]

            visitor_clients = len(visitor_client_ids)
            active_members = {
                int(r["user_id"])
                for r in conn.execute(
                    """
                    SELECT user_id FROM daily_visits WHERE visit_date >= ? AND user_id IS NOT NULL
                    UNION
                    SELECT user_id FROM user_usage_daily WHERE usage_date >= ?
                    """,
                    (start_date, start_date),
                ).fetchall()
                if not_admin(r["user_id"])
            }
            funnel = {
                "window_days": days,
                "visitor_clients": visitor_clients,
                "active_members": len(active_members),
                "checkout_users": len(checkout_users),
                "paid_users": len(paid_users),
                "revenue_thb": round(sum(revenue.values()), 2),
                "plans_views": sum(t["plans_views"] for t in trend),
                "games_completed": sum(t["games_completed"] for t in trend),
            }

            last_active: dict[int, str] = {}
            for r in conn.execute(
                """
                SELECT user_id, MAX(d) AS last_d FROM (
                    SELECT user_id, visit_date AS d FROM daily_visits WHERE user_id IS NOT NULL
                    UNION ALL
                    SELECT user_id, usage_date AS d FROM user_usage_daily
                ) GROUP BY user_id
                """
            ).fetchall():
                last_active[int(r["user_id"])] = str(r["last_d"])
            last_paid = {
                int(r["user_id"]): int(r["paid_at"] or 0)
                for r in conn.execute(
                    "SELECT user_id, MAX(paid_at) AS paid_at FROM billing_orders WHERE status = 'paid' GROUP BY user_id"
                ).fetchall()
            }
            active_pass = {
                int(r["user_id"])
                for r in conn.execute(
                    """
                    SELECT user_id FROM billing_passes WHERE expires_at > ?
                    UNION
                    SELECT m.user_id FROM team_memberships m
                    JOIN billing_passes b ON b.user_id = m.owner_id AND b.tier = m.tier WHERE b.expires_at > ?
                    """,
                    (now, now),
                ).fetchall()
            }

            expired_users: list[dict[str, Any]] = []
            for r in conn.execute(
                """
                SELECT pc.user_id, pc.promo_key, pc.claimed_at, u.username, u.display_name
                FROM promo_claims pc JOIN users u ON u.id = pc.user_id
                WHERE pc.promo_key LIKE 'free_pro_%'
                """
            ).fetchall():
                uid = int(r["user_id"])
                suffix = str(r["promo_key"]).removeprefix("free_pro_")
                if not suffix.isdigit() or int(suffix) > now or not not_admin(uid):
                    continue
                expired_at = datetime.fromtimestamp(int(suffix), tz_th)
                last_d = last_active.get(uid)
                days_since = (now_dt.date() - datetime.strptime(last_d, "%Y-%m-%d").date()).days if last_d else None
                expired_users.append(
                    {
                        "user_id": uid,
                        "username": str(r["username"]),
                        "display_name": str(r["display_name"]),
                        "claimed_at_th": datetime.fromtimestamp(int(r["claimed_at"]), tz_th).strftime("%Y-%m-%d"),
                        "expired_at_th": expired_at.strftime("%Y-%m-%d"),
                        "last_active_date": last_d,
                        "days_since_active": days_since,
                        "returned_after_expiry": bool(last_d and last_d >= expired_at.strftime("%Y-%m-%d")),
                        # Only a payment made after taking the free pass is a conversion.
                        "paid": last_paid.get(uid, 0) >= int(r["claimed_at"]),
                        "has_active_pass": uid in active_pass,
                    }
                )
            expired_users.sort(
                key=lambda u: (
                    u["paid"] or u["has_active_pass"],
                    u["days_since_active"] is None,
                    u["days_since_active"] or 0,
                )
            )
            promo_expired = {
                "total": len(expired_users),
                "returned_after_expiry": sum(1 for u in expired_users if u["returned_after_expiry"]),
                "active_7d": sum(
                    1 for u in expired_users if u["days_since_active"] is not None and u["days_since_active"] < 7
                ),
                "converted_paid": sum(1 for u in expired_users if u["paid"]),
                "win_back_targets": sum(
                    1
                    for u in expired_users
                    if not u["paid"]
                    and not u["has_active_pass"]
                    and u["days_since_active"] is not None
                    and u["days_since_active"] < 7
                ),
                "users": expired_users[:ADMIN_GROWTH_PROMO_LIST_LIMIT],
            }

            page_usage: dict[str, dict[str, set]] = {}
            for r in conn.execute(
                "SELECT page, client_id, user_id FROM page_visits_daily WHERE visit_date >= ?", (week_start,)
            ).fetchall():
                if not not_admin(r["user_id"]) or str(r["client_id"]) in admin_clients:
                    continue
                bucket = page_usage.setdefault(str(r["page"]), {"clients": set(), "members": set()})
                bucket["clients"].add(str(r["client_id"]))
                if r["user_id"] is not None:
                    bucket["members"].add(int(r["user_id"]))
            tracked_since = conn.execute("SELECT MIN(visit_date) FROM page_visits_daily").fetchone()[0]
            pages_7d = {
                "tracked_since": tracked_since,
                "pages": sorted(
                    (
                        {"page": page, "clients": len(b["clients"]), "members": len(b["members"])}
                        for page, b in page_usage.items()
                    ),
                    key=lambda item: -item["clients"],
                ),
            }

            pool_rows = conn.execute("SELECT user_id, lanes_json, updated_at FROM user_ranked_pools").fetchall()
            week_ms = (now - 7 * 86400) * 1000  # user_ranked_pools.updated_at is in ms (seconds before f271728)
            pools = [
                r
                for r in pool_rows
                if not_admin(r["user_id"])
                and any(isinstance(v, list) and v for v in (_safe_json_loads(str(r["lanes_json"])) or {}).values())
            ]
            ranked = {
                "pool_users": len(pools),
                "pool_users_updated_7d": sum(1 for r in pools if _epoch_ms(r["updated_at"]) >= week_ms),
                "opens_7d": sum(events[d]["tab_rank"] for d in dates if d >= week_start),
                "opens_window": sum(events[d]["tab_rank"] for d in dates),
                "hide_hero_7d": sum(events[d]["rank_hide_hero"] for d in dates if d >= week_start),
                "games_7d": sum(events[d]["rank_game_started"] for d in dates if d >= week_start),
            }

        return {
            "generated_at_th": now_dt.strftime("%Y-%m-%d %H:%M:%S"),
            "trend": trend,
            "funnel": funnel,
            "promo_expired": promo_expired,
            "ranked": ranked,
            "pages_7d": pages_7d,
        }

    def record_user_usage(
        self,
        user_id: int,
        *,
        predict_delta: int = 0,
        draft_save_delta: int = 0,
        practice_complete_delta: int = 0,
        rank_game_delta: int = 0,
    ) -> None:
        """Increment daily AI prediction, draft save, Draft vs AI completion and Ranked game counters for a user."""
        if predict_delta <= 0 and draft_save_delta <= 0 and practice_complete_delta <= 0 and rank_game_delta <= 0:
            return
        self.ensure_schema()
        now = int(db.time.time())
        week_start_date, _ = _practice_weekly_window(now)
        tz_th = timezone(timedelta(hours=7))
        today_str = datetime.fromtimestamp(now, tz_th).strftime("%Y-%m-%d")
        with self._lock, self._connect() as conn:
            conn.execute(
                """
                INSERT INTO user_usage_daily
                    (user_id, usage_date, predict_count, draft_save_count, practice_complete_count, rank_game_count,
                     last_seen_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(user_id, usage_date) DO UPDATE SET
                    predict_count = user_usage_daily.predict_count + excluded.predict_count,
                    draft_save_count = user_usage_daily.draft_save_count + excluded.draft_save_count,
                    practice_complete_count = MIN(
                        ?, user_usage_daily.practice_complete_count + excluded.practice_complete_count
                    ),
                    rank_game_count = MIN(?, user_usage_daily.rank_game_count + excluded.rank_game_count),
                    last_seen_at = MAX(user_usage_daily.last_seen_at, excluded.last_seen_at)
                """,
                (
                    user_id,
                    today_str,
                    max(0, int(predict_delta)),
                    max(0, int(draft_save_delta)),
                    min(USER_DAILY_PRACTICE_COMPLETE_CAP, max(0, int(practice_complete_delta))),
                    min(USER_DAILY_RANK_GAME_CAP, max(0, int(rank_game_delta))),
                    now,
                    USER_DAILY_PRACTICE_COMPLETE_CAP,
                    USER_DAILY_RANK_GAME_CAP,
                ),
            )

    def get_admin_users_report(self) -> dict[str, Any]:
        """Return per-user activity leaderboard and top returning unlinked guest clients."""
        self.ensure_schema()
        now = int(db.time.time())
        week_start_date, _ = _practice_weekly_window(now)
        tz_th = timezone(timedelta(hours=7))
        now_dt = datetime.fromtimestamp(now, tz_th)

        def _fmt_epoch(raw_val: int | None, is_ms: bool = False) -> str | None:
            if not raw_val or int(raw_val) <= 0:
                return None
            secs = int(raw_val) / 1000.0 if is_ms else int(raw_val)
            try:
                return datetime.fromtimestamp(secs, tz_th).strftime("%Y-%m-%d %H:%M:%S")
            except (OSError, OverflowError, ValueError):
                return None

        with self._connect() as conn:
            rows = conn.execute(
                """
                WITH visit_agg AS (
                    SELECT
                        user_id,
                        COUNT(DISTINCT visit_date) AS active_days,
                        MIN(visit_date) AS first_visit,
                        MAX(visit_date) AS last_visit
                    FROM daily_visits
                    WHERE user_id IS NOT NULL
                    GROUP BY user_id
                ),
                usage_agg AS (
                    SELECT
                        user_id,
                        COALESCE(SUM(predict_count), 0) AS predict_calls,
                        COALESCE(SUM(draft_save_count), 0) AS draft_save_calls,
                        COALESCE(SUM(practice_complete_count), 0) AS practice_completed,
                        COALESCE(SUM(CASE WHEN usage_date >= ? THEN practice_quota_count ELSE 0 END), 0) AS practice_weekly_used,
                        COALESCE(SUM(rank_game_count), 0) AS rank_games
                    FROM user_usage_daily
                    GROUP BY user_id
                ),
                session_agg AS (
                    SELECT
                        user_id,
                        COUNT(*) AS active_sessions
                    FROM auth_sessions
                    WHERE expires_at > ?
                    GROUP BY user_id
                ),
                oauth_agg AS (
                    SELECT
                        user_id,
                        MIN(provider) AS oauth_provider
                    FROM user_oauth_accounts
                    GROUP BY user_id
                ),
                paid_agg AS (
                    SELECT
                        user_id,
                        COUNT(*) AS paid_orders
                    FROM billing_orders
                    WHERE status = 'paid'
                    GROUP BY user_id
                ),
                team_mem_agg AS (
                    SELECT
                        tm.user_id,
                        tm.tier AS team_tier,
                        bp.expires_at AS team_expires_at,
                        owner.username AS team_owner_username
                    FROM team_memberships tm
                    JOIN billing_passes bp ON bp.user_id = tm.owner_id AND bp.tier = tm.tier AND bp.expires_at > ?
                    JOIN users owner ON owner.id = tm.owner_id
                ),
                user_rows AS (
                    SELECT
                        u.id,
                        u.username,
                        u.display_name,
                        u.email,
                        u.created_at,
                        u.google_sub,
                        oa.oauth_provider,
                        COALESCE(va.active_days, 0) AS active_days,
                        va.first_visit,
                        va.last_visit,
                        COALESCE(json_array_length(json_extract(ds.payload_json, '$.seriesGames')), 0) AS saved_series_games,
                        COALESCE(CAST(json_extract(ds.payload_json, '$.stepIndex') AS INTEGER), 0) AS draft_step_index,
                        COALESCE(ds.updated_at, 0) AS draft_updated_at,
                        -- legacy synced history (frozen 2026-12-07) + per-user completion counter
                        COALESCE(json_array_length(json_extract(ph.payload_json, '$.entries')), 0)
                            + COALESCE(ua.practice_completed, 0) AS practice_games,
                        COALESCE(ua.practice_weekly_used, 0) AS practice_weekly_used,
                        COALESCE(ph.updated_at, 0) AS practice_updated_at,
                        COALESCE(ua.predict_calls, 0) AS predict_calls,
                        COALESCE(ua.draft_save_calls, 0) AS draft_save_calls,
                        COALESCE(ua.rank_games, 0) AS rank_games,
                        COALESCE(sa.active_sessions, 0) AS active_sessions,
                        ps.choice AS survey_choice,
                        bp.tier AS pass_tier,
                        bp.expires_at AS pass_expires_at,
                        bp.paid_until,
                        COALESCE(po.paid_orders, 0) AS paid_orders,
                        pc.claimed_at AS promo_claimed_at,
                        tma.team_tier AS team_tier,
                        tma.team_expires_at AS team_expires_at,
                        tma.team_owner_username AS team_owner_username
                    FROM users u
                    LEFT JOIN visit_agg va ON va.user_id = u.id
                    LEFT JOIN usage_agg ua ON ua.user_id = u.id
                    LEFT JOIN session_agg sa ON sa.user_id = u.id
                    LEFT JOIN oauth_agg oa ON oa.user_id = u.id
                    LEFT JOIN user_draft_states ds ON ds.user_id = u.id
                    LEFT JOIN user_practice_histories ph ON ph.user_id = u.id
                    LEFT JOIN pricing_survey_responses ps ON ps.user_id = u.id
                    LEFT JOIN billing_passes bp ON bp.user_id = u.id AND bp.expires_at > ?
                    LEFT JOIN paid_agg po ON po.user_id = u.id
                    LEFT JOIN promo_claims pc
                        ON pc.user_id = u.id
                        AND bp.tier = 'pro'
                        AND pc.promo_key = 'free_pro_' || bp.expires_at
                    LEFT JOIN team_mem_agg tma ON tma.user_id = u.id
                )
                SELECT *
                FROM user_rows
                ORDER BY
                    active_days DESC,
                    (saved_series_games + practice_games) DESC,
                    predict_calls DESC,
                    id DESC
                """,
                (week_start_date, now, now, now),
            ).fetchall()

            guest_rows = conn.execute(
                """
                SELECT
                    client_id,
                    COUNT(*) AS active_days,
                    MIN(visit_date) AS first_visit,
                    MAX(visit_date) AS last_visit,
                    COALESCE(SUM(predict_count), 0) AS predict_calls,
                    MAX(device_type) AS device_type
                FROM daily_visits
                WHERE user_id IS NULL
                GROUP BY client_id
                ORDER BY active_days DESC, predict_calls DESC, last_visit DESC
                LIMIT 50
                """
            ).fetchall()

        users_list: list[dict[str, Any]] = []
        for r in rows:
            provider = str(r["oauth_provider"] or ("google" if r["google_sub"] else "password"))
            survey_val = str(r["survey_choice"]) if r["survey_choice"] in {"willing", "not_willing"} else None
            pass_tier = str(r["pass_tier"]) if r["pass_tier"] else None
            pass_expires_raw = int(r["pass_expires_at"]) if r["pass_expires_at"] else None
            team_owner_username = str(r["team_owner_username"]) if r["team_owner_username"] else None
            # Their own group pass wins over a seat in another group, as in BillingMixin._active_team.
            if r["team_tier"] and r["team_expires_at"] and pass_tier not in GROUP_CAPACITY:
                team_expires_raw = int(r["team_expires_at"])
                pass_tier = str(r["team_tier"])
                pass_source = "team_member"
                pass_expires_at_th = datetime.fromtimestamp(team_expires_raw, tz_th).strftime("%Y-%m-%d %H:%M")
                pass_days_left = max(0, (team_expires_raw - now + 86399) // 86400)
                pass_team_owner = team_owner_username
            elif pass_tier and pass_expires_raw:
                if r["promo_claimed_at"]:
                    pass_source = "promo_free"
                elif int(r["paid_until"] or 0) > now:
                    pass_source = "paid"
                else:
                    pass_source = "manual"
                pass_expires_at_th = datetime.fromtimestamp(pass_expires_raw, tz_th).strftime("%Y-%m-%d %H:%M")
                pass_days_left = max(0, (pass_expires_raw - now + 86399) // 86400)
                pass_team_owner = team_owner_username if pass_tier not in GROUP_CAPACITY else None
            else:
                pass_source = None
                pass_expires_at_th = None
                pass_days_left = None
                pass_team_owner = None
            users_list.append(
                {
                    "id": int(r["id"]),
                    "username": str(r["username"]),
                    "display_name": str(r["display_name"]),
                    "email": str(r["email"]) if r["email"] else None,
                    "auth_provider": provider,
                    "created_at_th": _fmt_epoch(int(r["created_at"])) or "",
                    "active_days": int(r["active_days"] or 0),
                    "first_visit": str(r["first_visit"]) if r["first_visit"] else None,
                    "last_visit": str(r["last_visit"]) if r["last_visit"] else None,
                    "saved_series_games": int(r["saved_series_games"] or 0),
                    "draft_step_index": int(r["draft_step_index"] or 0),
                    "last_draft_save_th": _fmt_epoch(int(r["draft_updated_at"] or 0), is_ms=True),
                    "practice_games": int(r["practice_games"] or 0),
                    "practice_weekly_used": int(r["practice_weekly_used"] or 0),
                    "rank_games": int(r["rank_games"] or 0),
                    "last_practice_save_th": _fmt_epoch(int(r["practice_updated_at"] or 0), is_ms=True),
                    "predict_calls": int(r["predict_calls"] or 0),
                    "draft_save_calls": int(r["draft_save_calls"] or 0),
                    "active_sessions": int(r["active_sessions"] or 0),
                    "survey_choice": survey_val,
                    "pass_tier": pass_tier,
                    "pass_source": pass_source,
                    "pass_expires_at_th": pass_expires_at_th,
                    "pass_days_left": pass_days_left,
                    "pass_team_owner": pass_team_owner,
                }
            )

        guests_list = [
            {
                "client_id": str(g["client_id"]),
                "active_days": int(g["active_days"] or 0),
                "first_visit": str(g["first_visit"]) if g["first_visit"] else None,
                "last_visit": str(g["last_visit"]) if g["last_visit"] else None,
                "predict_calls": int(g["predict_calls"] or 0),
                "device_type": str(g["device_type"]) if g["device_type"] else None,
            }
            for g in guest_rows
        ]

        return {
            "generated_at_th": now_dt.strftime("%Y-%m-%d %H:%M:%S"),
            "total_users": len(users_list),
            "users": users_list,
            "top_guest_clients": guests_list,
        }
