"""Owner dashboard statistics and analytics (UserDatabase mixin)."""

from __future__ import annotations

from collections import Counter
from collections.abc import Iterable
from datetime import datetime, timedelta, timezone
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    pass

from src.backend import db
from src.backend.db import GROUP_CAPACITY


class AdminStatsMixin:
    """Owner dashboard statistics and analytics. Mixed into ``UserDatabase``; relies on its ``_connect`` and helpers."""

    def get_admin_statistical_analytics(self, admin_usernames: Iterable[str] = ()) -> dict[str, Any]:
        """Compute quantitative probability, stochastic & statistical inference analytics."""
        from src.backend.analytics import build_statistical_analytics, exclude_owner_activity

        self.ensure_schema()
        now = int(db.time.time())
        tz_th = timezone(timedelta(hours=7))
        now_dt = datetime.fromtimestamp(now, tz_th)
        today_str = now_dt.strftime("%Y-%m-%d")
        with self._connect() as conn:
            exclude_owner_activity(conn, admin_usernames)
            report = build_statistical_analytics(conn, today_str)
        report["generated_at_th"] = now_dt.strftime("%Y-%m-%d %H:%M:%S")
        return report

    def get_admin_stats(
        self, admin_usernames: Iterable[str] = (), test_usernames: Iterable[str] = ()
    ) -> dict[str, Any]:
        """Live user, survey, feedback, pass and retention figures without owner accounts and their browsers.

        Owner passes and orders are still listed, marked ``is_admin``; those of test accounts are not listed at all.
        """
        from src.backend.analytics import exclude_owner_activity

        self.ensure_schema()
        admin_set = {u.strip().lower() for u in admin_usernames if u and u.strip()}
        test_set = {u.strip().lower() for u in test_usernames if u and u.strip()}
        now = int(db.time.time())
        tz_th = timezone(timedelta(hours=7))
        now_dt = datetime.fromtimestamp(now, tz_th)
        today_start = int(datetime(now_dt.year, now_dt.month, now_dt.day, 0, 0, 0, tzinfo=tz_th).timestamp())

        with self._connect() as conn:
            exclude_owner_activity(conn, admin_set | test_set)
            conn.create_function("is_test_account", 1, lambda username: str(username).lower() in test_set)
            total_users = int(conn.execute("SELECT COUNT(*) FROM users WHERE NOT is_owner(id)").fetchone()[0])
            new_users_today = int(
                conn.execute(
                    "SELECT COUNT(*) FROM users WHERE created_at >= ? AND NOT is_owner(id)", (today_start,)
                ).fetchone()[0]
            )
            active_sessions = int(
                conn.execute(
                    "SELECT COUNT(*) FROM auth_sessions WHERE expires_at > ? AND NOT is_owner(user_id)", (now,)
                ).fetchone()[0]
            )
            active_session_users = int(
                conn.execute(
                    "SELECT COUNT(DISTINCT user_id) FROM auth_sessions WHERE expires_at > ? AND NOT is_owner(user_id)",
                    (now,),
                ).fetchone()[0]
            )
            saved_draft_states = int(
                conn.execute("SELECT COUNT(*) FROM user_draft_states WHERE NOT is_owner(user_id)").fetchone()[0]
            )

            oauth_rows = conn.execute(
                "SELECT provider, COUNT(*) AS cnt FROM user_oauth_accounts WHERE NOT is_owner(user_id) GROUP BY provider"
            ).fetchall()
            oauth_map = {str(r["provider"]): int(r["cnt"]) for r in oauth_rows}
            password_only_users = int(
                conn.execute(
                    "SELECT COUNT(*) FROM users WHERE id NOT IN (SELECT user_id FROM user_oauth_accounts) AND NOT is_owner(id)"
                ).fetchone()[0]
            )

            created_rows = conn.execute("SELECT created_at FROM users WHERE NOT is_owner(id)").fetchall()
            by_day_counter = Counter(
                datetime.fromtimestamp(int(r["created_at"]), tz_th).strftime("%Y-%m-%d") for r in created_rows
            )
            signups_by_day = [{"date": d, "count": cnt} for d, cnt in sorted(by_day_counter.items(), reverse=True)[:7]]

            survey_rows = conn.execute(
                """
                SELECT choice, is_guest, COUNT(*) AS cnt FROM pricing_survey_responses
                WHERE NOT is_owner(user_id) AND NOT is_owner_client(client_id)
                GROUP BY choice, is_guest
                """
            ).fetchall()
            willing_member = 0
            willing_guest = 0
            not_willing_member = 0
            not_willing_guest = 0
            for r in survey_rows:
                ch = str(r["choice"])
                guest_flag = int(r["cnt"])
                if ch == "willing":
                    if int(r["is_guest"]) == 1:
                        willing_guest += guest_flag
                    else:
                        willing_member += guest_flag
                elif ch == "not_willing":
                    if int(r["is_guest"]) == 1:
                        not_willing_guest += guest_flag
                    else:
                        not_willing_member += guest_flag

            willing_total = willing_member + willing_guest
            not_willing_total = not_willing_member + not_willing_guest
            survey_total = willing_total + not_willing_total
            willing_pct = round((willing_total / survey_total) * 100.0, 1) if survey_total > 0 else 0.0

            recent_rows = conn.execute(
                """
                SELECT p.id, p.choice, p.is_guest, p.updated_at, u.username, u.display_name, u.email
                FROM pricing_survey_responses p
                LEFT JOIN users u ON u.id = p.user_id
                WHERE NOT is_owner(p.user_id) AND NOT is_owner_client(p.client_id)
                ORDER BY p.updated_at DESC, p.id DESC
                LIMIT 500
                """
            ).fetchall()
            recent_votes = [
                {
                    "id": int(r["id"]),
                    "choice": str(r["choice"]),
                    "is_guest": bool(r["is_guest"]),
                    "username": str(r["username"]) if r["username"] else None,
                    "display_name": str(r["display_name"]) if r["display_name"] else None,
                    "email": str(r["email"]) if r["email"] else None,
                    "updated_at_th": datetime.fromtimestamp(int(r["updated_at"]), tz_th).strftime("%Y-%m-%d %H:%M:%S"),
                }
                for r in recent_rows
            ]

            today_str = now_dt.strftime("%Y-%m-%d")
            cutoff_7d = (now_dt - timedelta(days=6)).strftime("%Y-%m-%d")
            ret_row = conn.execute(
                """
                WITH client_stats AS (
                    SELECT
                        client_id,
                        MIN(visit_date) AS first_date,
                        MAX(visit_date) AS last_date,
                        COUNT(*) AS visit_days,
                        MAX(CASE WHEN visit_date = ? THEN 1 ELSE 0 END) AS visited_today
                    FROM daily_visits
                    WHERE NOT is_owner_client(client_id)
                    GROUP BY client_id
                )
                SELECT
                    COUNT(*) AS total_tracked_clients,
                    COALESCE(SUM(CASE WHEN visit_days >= 2 THEN 1 ELSE 0 END), 0) AS returning_clients,
                    COALESCE(SUM(CASE WHEN visit_days >= 2 AND last_date >= ? THEN 1 ELSE 0 END), 0) AS active_returning_7d,
                    COALESCE(SUM(CASE WHEN visit_days >= 3 AND last_date >= ? THEN 1 ELSE 0 END), 0) AS active_repeat_3plus_7d,
                    COALESCE(SUM(CASE WHEN visit_days = 2 AND last_date >= ? THEN 1 ELSE 0 END), 0) AS active_returned_once_7d,
                    COALESCE(SUM(CASE WHEN visit_days >= 2 AND last_date < ? THEN 1 ELSE 0 END), 0) AS dormant_returning,
                    COALESCE(SUM(CASE WHEN visited_today = 1 AND first_date = ? THEN 1 ELSE 0 END), 0) AS today_new,
                    COALESCE(SUM(CASE WHEN visited_today = 1 AND first_date < ? THEN 1 ELSE 0 END), 0) AS today_returning,
                    COALESCE(SUM(CASE WHEN first_date < ? THEN 1 ELSE 0 END), 0) AS d1_eligible,
                    COALESCE(SUM(CASE WHEN first_date < ? AND visit_days >= 2 THEN 1 ELSE 0 END), 0) AS d1_retained
                FROM client_stats
                """,
                (
                    today_str,
                    cutoff_7d,
                    cutoff_7d,
                    cutoff_7d,
                    cutoff_7d,
                    today_str,
                    today_str,
                    today_str,
                    today_str,
                ),
            ).fetchone()
            total_tracked_clients = int(ret_row["total_tracked_clients"] or 0)
            returning_clients = int(ret_row["returning_clients"] or 0)
            returning_pct = (
                round((returning_clients / total_tracked_clients) * 100.0, 1) if total_tracked_clients > 0 else 0.0
            )
            active_returning_7d = int(ret_row["active_returning_7d"] or 0)
            active_returning_7d_pct = (
                round((active_returning_7d / total_tracked_clients) * 100.0, 1) if total_tracked_clients > 0 else 0.0
            )
            active_repeat_3plus_7d = int(ret_row["active_repeat_3plus_7d"] or 0)
            active_returned_once_7d = int(ret_row["active_returned_once_7d"] or 0)
            dormant_returning = int(ret_row["dormant_returning"] or 0)
            today_new = int(ret_row["today_new"] or 0)
            today_returning = int(ret_row["today_returning"] or 0)
            today_dau = today_new + today_returning
            d1_eligible = int(ret_row["d1_eligible"] or 0)
            d1_retained = int(ret_row["d1_retained"] or 0)
            d1_pct = round((d1_retained / d1_eligible) * 100.0, 1) if d1_eligible > 0 else 0.0

            breakdown_rows = conn.execute(
                """
                WITH first_seen AS (
                    SELECT client_id, MIN(visit_date) AS first_date
                    FROM daily_visits
                    WHERE NOT is_owner_client(client_id)
                    GROUP BY client_id
                )
                SELECT
                    dv.visit_date AS date,
                    SUM(CASE WHEN dv.visit_date = fs.first_date THEN 1 ELSE 0 END) AS new_cnt,
                    SUM(CASE WHEN dv.visit_date > fs.first_date THEN 1 ELSE 0 END) AS returning_cnt,
                    COUNT(*) AS total_cnt
                FROM daily_visits dv
                JOIN first_seen fs ON fs.client_id = dv.client_id
                GROUP BY dv.visit_date
                ORDER BY dv.visit_date DESC
                LIMIT 7
                """
            ).fetchall()
            daily_breakdown = [
                {
                    "date": str(r["date"]),
                    "new": int(r["new_cnt"] or 0),
                    "returning": int(r["returning_cnt"] or 0),
                    "total": int(r["total_cnt"] or 0),
                }
                for r in breakdown_rows
            ]

            feedback_row = conn.execute(
                """
                SELECT
                    COUNT(*) AS total,
                    COALESCE(SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END), 0) AS today
                FROM user_feedback
                WHERE NOT is_owner(user_id) AND NOT is_owner_client(client_id)
                """,
                (today_start,),
            ).fetchone()
            feedback_total = int(feedback_row["total"] or 0)
            feedback_today = int(feedback_row["today"] or 0)

            pass_rows = conn.execute(
                """
                WITH paid_agg AS (
                    SELECT
                        user_id,
                        COUNT(*) AS paid_orders,
                        COALESCE(SUM(amount), 0) AS paid_amount_satang,
                        MAX(paid_at) AS last_paid_at
                    FROM billing_orders
                    WHERE status = 'paid'
                    GROUP BY user_id
                )
                SELECT
                    bp.user_id,
                    bp.tier,
                    bp.expires_at,
                    bp.paid_until,
                    u.username,
                    u.display_name,
                    u.email,
                    COALESCE(po.paid_orders, 0) AS paid_orders,
                    COALESCE(po.paid_amount_satang, 0) AS paid_amount_satang,
                    po.last_paid_at,
                    pc.claimed_at AS promo_claimed_at
                FROM billing_passes bp
                JOIN users u ON u.id = bp.user_id
                LEFT JOIN paid_agg po ON po.user_id = bp.user_id
                LEFT JOIN promo_claims pc
                    ON pc.user_id = bp.user_id
                    AND bp.tier = 'pro'
                    AND pc.promo_key = 'free_pro_' || bp.expires_at
                WHERE bp.expires_at > ? AND NOT is_test_account(u.username)
                """,
                (now,),
            ).fetchall()
            promo_claim_rows = conn.execute(
                "SELECT LOWER(u.username) AS uname FROM promo_claims pc JOIN users u ON u.id = pc.user_id "
                "WHERE NOT is_test_account(u.username)"
            ).fetchall()
            total_promo_claims = sum(1 for row in promo_claim_rows if str(row["uname"]) not in admin_set)
            paid_order_rows = conn.execute(
                """
                SELECT o.amount, LOWER(u.username) AS uname
                FROM billing_orders o
                JOIN users u ON u.id = o.user_id
                WHERE o.status = 'paid' AND NOT is_test_account(u.username)
                """
            ).fetchall()
            total_paid_orders = 0
            revenue_satang = 0
            admin_test_orders = 0
            admin_revenue_satang = 0
            for row in paid_order_rows:
                amt = int(row["amount"] or 0)
                if str(row["uname"]) in admin_set:
                    admin_test_orders += 1
                    admin_revenue_satang += amt
                else:
                    total_paid_orders += 1
                    revenue_satang += amt
            total_revenue_thb = round(revenue_satang / 100.0, 2)
            admin_test_revenue_thb = round(admin_revenue_satang / 100.0, 2)

            active_passes: list[dict[str, Any]] = []
            pass_by_user_id: dict[int, dict[str, Any]] = {}
            active_paid_by_tier = {"pro": 0, "duo": 0, "team_pro": 0}
            active_by_tier = {"pro": 0, "duo": 0, "team_pro": 0}
            active_paid_users = 0
            active_promo_users = 0
            active_team_members = 0
            active_manual_users = 0
            active_non_admin_total = 0
            active_admin_passes = 0

            for pr in pass_rows:
                uid = int(pr["user_id"])
                uname = str(pr["username"])
                is_admin_acct = uname.lower() in admin_set
                tier_code = str(pr["tier"])
                expires_at = int(pr["expires_at"])
                paid_orders_cnt = int(pr["paid_orders"] or 0)
                last_paid_at = int(pr["last_paid_at"]) if pr["last_paid_at"] else None
                promo_claimed_at = int(pr["promo_claimed_at"]) if pr["promo_claimed_at"] else None
                if promo_claimed_at is not None:
                    source = "promo_free"
                elif int(pr["paid_until"] or 0) > now:
                    source = "paid"
                else:
                    source = "manual"
                if is_admin_acct:
                    active_admin_passes += 1
                else:
                    active_non_admin_total += 1
                    active_by_tier[tier_code] = active_by_tier.get(tier_code, 0) + 1
                    if source == "paid":
                        active_paid_users += 1
                        active_paid_by_tier[tier_code] = active_paid_by_tier.get(tier_code, 0) + 1
                    elif source == "promo_free":
                        active_promo_users += 1
                    else:
                        active_manual_users += 1
                days_left = max(0, (expires_at - now + 86399) // 86400)
                acquired_at = (
                    last_paid_at if source == "paid" else (promo_claimed_at if source == "promo_free" else None)
                )
                item = {
                    "user_id": uid,
                    "username": uname,
                    "display_name": str(pr["display_name"]),
                    "email": str(pr["email"]) if pr["email"] else None,
                    "tier": tier_code,
                    "source": source,
                    "is_admin": is_admin_acct,
                    "paid_orders": paid_orders_cnt,
                    "paid_amount_thb": round(int(pr["paid_amount_satang"] or 0) / 100.0, 2),
                    "expires_at": expires_at,
                    "expires_at_th": datetime.fromtimestamp(expires_at, tz_th).strftime("%Y-%m-%d %H:%M"),
                    "days_left": days_left,
                    "acquired_at": acquired_at,
                    "acquired_at_th": (
                        datetime.fromtimestamp(acquired_at, tz_th).strftime("%Y-%m-%d %H:%M") if acquired_at else None
                    ),
                    "claimed_at_th": (
                        datetime.fromtimestamp(promo_claimed_at, tz_th).strftime("%Y-%m-%d %H:%M")
                        if promo_claimed_at
                        else None
                    ),
                    "team_owner_username": None,
                    "team_tier": None,
                }
                active_passes.append(item)
                pass_by_user_id[uid] = item

            member_rows = conn.execute(
                """
                SELECT
                    tm.user_id,
                    tm.tier,
                    bp.expires_at,
                    u.username,
                    u.display_name,
                    u.email,
                    owner.username AS team_owner_username
                FROM team_memberships tm
                JOIN billing_passes bp ON bp.user_id = tm.owner_id AND bp.tier = tm.tier AND bp.expires_at > ?
                JOIN users u ON u.id = tm.user_id
                JOIN users owner ON owner.id = tm.owner_id
                WHERE NOT is_test_account(u.username)
                """,
                (now,),
            ).fetchall()
            for mr in member_rows:
                uid = int(mr["user_id"])
                uname = str(mr["username"])
                is_admin_acct = uname.lower() in admin_set
                tier_code = str(mr["tier"])
                expires_at = int(mr["expires_at"])
                owner_username = str(mr["team_owner_username"])
                existing = pass_by_user_id.get(uid)
                if existing is not None and existing["tier"] in GROUP_CAPACITY:
                    continue  # They run their own group, so the old seat gives them nothing.
                if existing is not None:
                    existing["team_owner_username"] = owner_username
                    existing["team_tier"] = tier_code
                    if not is_admin_acct:
                        active_team_members += 1
                    continue
                if is_admin_acct:
                    active_admin_passes += 1
                else:
                    active_team_members += 1
                    active_non_admin_total += 1
                    active_by_tier[tier_code] = active_by_tier.get(tier_code, 0) + 1
                days_left = max(0, (expires_at - now + 86399) // 86400)
                active_passes.append(
                    {
                        "user_id": uid,
                        "username": uname,
                        "display_name": str(mr["display_name"]),
                        "email": str(mr["email"]) if mr["email"] else None,
                        "tier": tier_code,
                        "source": "team_member",
                        "is_admin": is_admin_acct,
                        "paid_orders": 0,
                        "paid_amount_thb": 0.0,
                        "expires_at": expires_at,
                        "expires_at_th": datetime.fromtimestamp(expires_at, tz_th).strftime("%Y-%m-%d %H:%M"),
                        "days_left": days_left,
                        "acquired_at": None,
                        "acquired_at_th": None,
                        "claimed_at_th": None,
                        "team_owner_username": owner_username,
                        "team_tier": tier_code,
                    }
                )

            source_rank = {"paid": 0, "team_member": 1, "manual": 2, "promo_free": 3}
            active_passes.sort(
                key=lambda item: (
                    1 if item.get("is_admin") else 0,
                    source_rank.get(item["source"], 4),
                    -int(item["acquired_at"] or 0),
                    -int(item["expires_at"]),
                    int(item["user_id"]),
                )
            )

            recent_order_rows = conn.execute(
                """
                SELECT
                    o.id,
                    o.tier,
                    o.days,
                    o.amount,
                    o.status,
                    o.created_at,
                    o.paid_at,
                    u.username,
                    u.display_name
                FROM billing_orders o
                JOIN users u ON u.id = o.user_id
                WHERE NOT is_test_account(u.username)
                ORDER BY o.created_at DESC, o.id DESC
                LIMIT 50
                """
            ).fetchall()
            recent_orders = [
                {
                    "id": str(r["id"]),
                    "username": str(r["username"]),
                    "display_name": str(r["display_name"]),
                    "tier": str(r["tier"]),
                    "days": int(r["days"]),
                    "amount_thb": round(int(r["amount"] or 0) / 100.0, 2),
                    "status": str(r["status"]),
                    "is_admin": str(r["username"]).lower() in admin_set,
                    "created_at_th": datetime.fromtimestamp(int(r["created_at"]), tz_th).strftime("%Y-%m-%d %H:%M"),
                    "paid_at_th": (
                        datetime.fromtimestamp(int(r["paid_at"]), tz_th).strftime("%Y-%m-%d %H:%M")
                        if r["paid_at"]
                        else None
                    ),
                }
                for r in recent_order_rows
            ]

        return {
            "generated_at_th": now_dt.strftime("%Y-%m-%d %H:%M:%S"),
            "users": {
                "total": total_users,
                "new_today": new_users_today,
                "google": oauth_map.get("google", 0),
                "discord": oauth_map.get("discord", 0),
                "password_only": password_only_users,
                "saved_draft_states": saved_draft_states,
                "active_sessions": active_sessions,
                "active_session_users": active_session_users,
                "signups_by_day": signups_by_day,
            },
            "survey": {
                "total": survey_total,
                "willing_total": willing_total,
                "willing_member": willing_member,
                "willing_guest": willing_guest,
                "not_willing_total": not_willing_total,
                "not_willing_member": not_willing_member,
                "not_willing_guest": not_willing_guest,
                "willing_pct": willing_pct,
                "recent": recent_votes,
            },
            "feedback": {
                "total": feedback_total,
                "today": feedback_today,
            },
            "billing": {
                "active_total": active_non_admin_total,
                "active_paid_users": active_paid_users,
                "active_promo_users": active_promo_users,
                "active_team_members": active_team_members,
                "active_manual_users": active_manual_users,
                "active_paid_by_tier": active_paid_by_tier,
                "active_by_tier": active_by_tier,
                "total_promo_claims": total_promo_claims,
                "total_paid_orders": total_paid_orders,
                "total_revenue_thb": total_revenue_thb,
                "active_admin_passes": active_admin_passes,
                "admin_test_orders": admin_test_orders,
                "admin_test_revenue_thb": admin_test_revenue_thb,
                "active_passes": active_passes,
                "recent_orders": recent_orders,
            },
            "retention": {
                "today_dau": today_dau,
                "today_new": today_new,
                "today_returning": today_returning,
                "total_tracked_clients": total_tracked_clients,
                "returning_clients": returning_clients,
                "returning_pct": returning_pct,
                "active_returning_7d": active_returning_7d,
                "active_returning_7d_pct": active_returning_7d_pct,
                "active_repeat_3plus_7d": active_repeat_3plus_7d,
                "active_returned_once_7d": active_returned_once_7d,
                "dormant_returning": dormant_returning,
                "d1_eligible": d1_eligible,
                "d1_retained": d1_retained,
                "d1_pct": d1_pct,
                "daily_breakdown": daily_breakdown,
            },
        }
