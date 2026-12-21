//! Free Pro promo, PromptPay orders, pass status and history/practice limits (port of `userdb/billing.py`).

use crate::{FREE_WEEKLY_PREDICT_LIMIT, GUEST_DAILY_PREDICT_LIMIT, PREDICT_QUOTA_START_DATE};
use chrono::{Datelike, Duration, TimeZone};
use rusqlite::{Connection, named_params, params};
use serde::Serialize;
use serde_json::Value;

use crate::conn::Begin;
use crate::telemetry::predict_quota_actor;
use crate::util::{Obj, all_obj, exists, get_i64, get_str, one_obj, scalar_i64};
use crate::{
    DbResult, FREE_HISTORY_LIMIT, FREE_PRACTICE_HISTORY_LIMIT, FREE_WEEKLY_GAME_PLAN_LIMIT, FREE_WEEKLY_PRACTICE_LIMIT,
    PAID_HISTORY_LIMIT, PAID_PRACTICE_HISTORY_LIMIT, PRACTICE_WEEKLY_QUOTA_START_DATE, UserDatabase,
    billing_purchase_block, pass_tier_name, thailand_tz, value_err,
};

const DAY: i64 = 24 * 60 * 60;

/// A user's pass: tier, where it came from (promo_free, paid, manual, team_member) and when it ends.
#[derive(Clone, Debug, PartialEq)]
pub struct PassStatus {
    pub tier: String,
    pub source: String,
    pub expires_at: i64,
}

/// Bangkok week containing `now`: (start date, next Monday midnight as a Unix timestamp).
pub fn practice_weekly_window(now: i64) -> (String, i64) {
    weekly_window(now, PRACTICE_WEEKLY_QUOTA_START_DATE)
}

/// Whether usage limits apply at `now` (from `QUOTA_START_DATE`, Bangkok time).
pub fn quotas_active(now: i64) -> bool {
    bangkok_date(now).as_str() >= crate::QUOTA_START_DATE
}

pub fn predict_weekly_window(now: i64) -> (String, i64) {
    weekly_window(now, PREDICT_QUOTA_START_DATE)
}

pub(crate) fn weekly_window(now: i64, earliest: &str) -> (String, i64) {
    let tz = thailand_tz();
    let local = tz.timestamp_opt(now, 0).unwrap();
    let midnight = local.date_naive().and_hms_opt(0, 0, 0).unwrap();
    let monday = midnight - Duration::days(i64::from(local.weekday().num_days_from_monday()));
    let next_monday = tz.from_local_datetime(&(monday + Duration::days(7))).unwrap().timestamp();
    let start = monday.format("%Y-%m-%d").to_string();
    let start = if start.as_str() >= earliest { start } else { earliest.into() };
    (start, next_monday)
}

pub fn predict_daily_window(now: i64) -> (String, i64) {
    let tz = thailand_tz();
    let local = tz.timestamp_opt(now, 0).unwrap();
    let tomorrow = local.date_naive().succ_opt().unwrap().and_hms_opt(0, 0, 0).unwrap();
    (bangkok_date(now), tz.from_local_datetime(&tomorrow).unwrap().timestamp())
}

#[derive(Clone, Debug, Serialize)]
pub struct PredictQuota {
    pub used: i64,
    pub limit: i64,
    pub reset_at: i64,
    pub scope: &'static str,
}

pub(crate) fn bangkok_date(now: i64) -> String {
    thailand_tz().timestamp_opt(now, 0).unwrap().format("%Y-%m-%d").to_string()
}

/// Pass after a payment at `now`: (tier, expires_at, paid_until).
pub(crate) fn extended_pass(
    current_tier: Option<&str>,
    current_end: i64,
    tier: &str,
    days: i64,
    now: i64,
) -> (String, i64, i64) {
    let mut expires_at = now + days * DAY;
    let Some(cur) = current_tier.filter(|_| current_end > now) else {
        return (tier.to_string(), expires_at, expires_at);
    };
    let remaining_days = (current_end - now).div_euclid(DAY);
    if cur == tier {
        expires_at = current_end + days * DAY;
    } else if cur == "pro" && tier == "duo" {
        expires_at += remaining_days.div_euclid(2) * DAY;
    } else if tier == "business" {
        expires_at += remaining_days.div_euclid(3) * DAY;
    } else {
        // A higher-tier pass appeared after checkout (e.g. granted by hand). The payment is already taken, so
        // never fail settlement: keep the higher tier and make it last at least as long as the paid pass would.
        return (cur.to_string(), current_end.max(expires_at), expires_at);
    }
    (tier.to_string(), expires_at, expires_at)
}

const ORDERS_SQL: &str = "
                SELECT id, tier, days, amount, status, paid_at
                FROM billing_orders WHERE user_id = ?
                ORDER BY created_at DESC, id DESC LIMIT 10
                ";
const OWN_PASS_SQL: &str = "SELECT tier, expires_at FROM billing_passes WHERE user_id = ? AND expires_at > ?";

/// Everything the auth endpoints show about a user's plan.
#[derive(Clone, Debug, PartialEq)]
pub struct AuthUserContext {
    pub survey_choice: Option<String>,
    pub pass_status: Option<PassStatus>,
    pub promo_claimable: bool,
    pub draft_history_limit: Option<i64>,
    pub practice_history_limit: Option<i64>,
    pub practice_weekly_used: Option<i64>,
    pub practice_weekly_limit: Option<i64>,
    pub practice_weekly_reset_at: Option<i64>,
    pub predict_weekly_used: Option<i64>,
    pub predict_weekly_limit: Option<i64>,
    pub predict_weekly_reset_at: Option<i64>,
}

/// Active pass row (team or own), recent orders, pass status, promo eligibility and pending gift.
pub type BillingSnapshot = (Option<Obj>, Vec<Obj>, Option<PassStatus>, bool, Option<Obj>);

impl UserDatabase {
    pub fn claim_free_pro_promo(&self, user_id: i64, expires_at: Option<i64>) -> DbResult<Obj> {
        let now = self.now();
        let Some(expires_at) = expires_at.filter(|e| now < *e) else { return value_err("promo_ended") };
        let promo_key = format!("free_pro_{expires_at}");
        self.ensure_schema()?;
        self.tx(Begin::Immediate, |conn| {
            if exists(
                conn,
                "SELECT 1 FROM promo_claims WHERE user_id = ? AND promo_key = ?",
                params![user_id, promo_key],
            )? {
                return value_err("promo_already_claimed");
            }
            if Self::is_paid_user(conn, user_id, now)? {
                return value_err("pass_active");
            }
            conn.execute(
                "INSERT INTO promo_claims(user_id, promo_key, claimed_at) VALUES (?, ?, ?)",
                params![user_id, promo_key, now],
            )?;
            conn.execute(
                "
                INSERT INTO billing_passes(user_id, tier, expires_at)
                VALUES (?, 'pro', ?)
                ON CONFLICT(user_id) DO UPDATE SET
                    tier = 'pro',
                    expires_at = excluded.expires_at
                ",
                params![user_id, expires_at],
            )?;
            conn.execute("DELETE FROM team_memberships WHERE user_id = ?", [user_id])?;
            let mut out = Obj::new();
            out.insert("tier".into(), "pro".into());
            out.insert("expires_at".into(), expires_at.into());
            out.insert("is_owner".into(), true.into());
            out.insert("source".into(), "promo_free".into());
            Ok(out)
        })
    }

    fn weekly_used(conn: &Connection, user_id: i64, start_date: &str) -> rusqlite::Result<i64> {
        scalar_i64(
            conn,
            "
                    SELECT COALESCE(SUM(practice_quota_count), 0)
                    FROM user_usage_daily
                    WHERE user_id = ? AND usage_date >= ?
                    ",
            params![user_id, start_date],
        )
    }

    pub fn get_auth_user_context(
        &self,
        user_id: i64,
        promo_until: Option<i64>,
        billing_enabled: bool,
        include_survey: bool,
    ) -> DbResult<AuthUserContext> {
        self.ensure_schema()?;
        let now = self.now();
        self.deferred_tx(|conn| {
            let mut ctx = AuthUserContext {
                survey_choice: None,
                pass_status: None,
                promo_claimable: false,
                draft_history_limit: None,
                practice_history_limit: None,
                practice_weekly_used: None,
                practice_weekly_limit: None,
                practice_weekly_reset_at: None,
                predict_weekly_used: None,
                predict_weekly_limit: None,
                predict_weekly_reset_at: None,
            };
            if include_survey {
                ctx.survey_choice = Self::survey_choice(conn, user_id)?;
            }
            if billing_enabled {
                ctx.pass_status = Self::user_pass_status_in(conn, user_id, now)?;
                let is_paid = ctx.pass_status.is_some();
                ctx.draft_history_limit = Some(if is_paid { PAID_HISTORY_LIMIT } else { FREE_HISTORY_LIMIT });
                ctx.practice_history_limit =
                    Some(if is_paid { PAID_PRACTICE_HISTORY_LIMIT } else { FREE_PRACTICE_HISTORY_LIMIT });
                let (start_date, next_monday) = practice_weekly_window(now);
                ctx.practice_weekly_used = Some(Self::weekly_used(conn, user_id, &start_date)?);
                let limited = !is_paid && quotas_active(now);
                ctx.practice_weekly_limit = limited.then_some(FREE_WEEKLY_PRACTICE_LIMIT);
                ctx.practice_weekly_reset_at = Some(next_monday);
                let quota = Self::predict_quota_in(conn, Some(user_id), None, false, now)?;
                ctx.predict_weekly_used = Some(quota.used);
                ctx.predict_weekly_limit = limited.then_some(quota.limit);
                ctx.predict_weekly_reset_at = Some(quota.reset_at);
                if let Some(until) = promo_until
                    && now < until
                    && !is_paid
                {
                    ctx.promo_claimable = !Self::promo_claimed(conn, user_id, until)?;
                }
            }
            Ok(ctx)
        })
    }

    pub(crate) fn predict_quota_in(
        conn: &Connection,
        user_id: Option<i64>,
        client_id: Option<&str>,
        practice: bool,
        now: i64,
    ) -> DbResult<PredictQuota> {
        if let Some(uid) = user_id {
            let (start, reset_at) = predict_weekly_window(now);
            let sql = if practice {
                "SELECT COALESCE(SUM(practice_predict_count), 0) FROM user_usage_daily WHERE user_id = ? AND usage_date >= ?"
            } else {
                "SELECT COALESCE(SUM(predict_count), 0) FROM user_usage_daily WHERE user_id = ? AND usage_date >= ?"
            };
            let extra_sql = if practice {
                "SELECT COALESCE(SUM(practice_predict_count), 0) FROM predict_quota_daily WHERE actor = ? AND usage_date >= ?"
            } else {
                "SELECT COALESCE(SUM(predict_count), 0) FROM predict_quota_daily WHERE actor = ? AND usage_date >= ?"
            };
            let used = scalar_i64(conn, sql, params![uid, start])?
                + scalar_i64(conn, extra_sql, params![predict_quota_actor(user_id, client_id), start])?;
            let limit = if practice {
                20 * (Self::weekly_used(conn, uid, &practice_weekly_window(now).0)? + 1) + 20
            } else {
                FREE_WEEKLY_PREDICT_LIMIT
            };
            Ok(PredictQuota { used, limit, reset_at, scope: "week" })
        } else {
            let (today, reset_at) = predict_daily_window(now);
            let used = scalar_i64(
                conn,
                "SELECT COALESCE(SUM(predict_count), 0) FROM daily_visits WHERE client_id = ? AND visit_date = ?",
                params![client_id, today],
            )? + scalar_i64(
                conn,
                "SELECT COALESCE(SUM(predict_count + practice_predict_count), 0) FROM predict_quota_daily WHERE actor = ? AND usage_date = ?",
                params![predict_quota_actor(user_id, client_id), today],
            )?;
            Ok(PredictQuota { used, limit: GUEST_DAILY_PREDICT_LIMIT, reset_at, scope: "day" })
        }
    }

    pub fn predict_quota(
        &self,
        user_id: Option<i64>,
        client_id: Option<&str>,
        practice: bool,
    ) -> DbResult<PredictQuota> {
        self.ensure_schema()?;
        self.deferred_tx(|conn| Self::predict_quota_in(conn, user_id, client_id, practice, self.now()))
    }

    fn promo_claimed(conn: &Connection, user_id: i64, until: i64) -> rusqlite::Result<bool> {
        exists(
            conn,
            "SELECT 1 FROM promo_claims WHERE user_id = ? AND promo_key = ?",
            params![user_id, format!("free_pro_{until}")],
        )
    }

    pub(crate) fn survey_choice(conn: &Connection, user_id: i64) -> rusqlite::Result<Option<String>> {
        let row = one_obj(conn, "SELECT choice FROM pricing_survey_responses WHERE user_id = ? LIMIT 1", [user_id])?;
        Ok(row.map(|r| crate::util::py_str(&r["choice"])).filter(|c| c == "willing" || c == "not_willing"))
    }

    pub fn get_billing_snapshot(&self, user_id: i64, promo_until: Option<i64>) -> DbResult<BillingSnapshot> {
        self.ensure_schema()?;
        let now = self.now();
        self.deferred_tx(|conn| {
            let team = Self::active_team(conn, user_id, now)?;
            let own = one_obj(conn, OWN_PASS_SQL, params![user_id, now])?;
            let pass_status = match (&team, &own) {
                (Some(t), _) if get_i64(t, "is_owner") == 0 => Some(team_status(t)),
                (_, Some(o)) => Some(Self::own_pass_status(conn, user_id, o, now)?),
                (Some(t), None) => Some(team_status(t)),
                (None, None) => None,
            };
            let orders = all_obj(conn, ORDERS_SQL, [user_id])?;
            let mut promo_claimable = false;
            if let Some(until) = promo_until
                && now < until
                && pass_status.is_none()
            {
                promo_claimable = !Self::promo_claimed(conn, user_id, until)?;
            }
            let gift = Self::pending_pass_gift_in(conn, user_id, now)?;
            Ok((team.or(own), orders, pass_status, promo_claimable, gift))
        })
    }

    pub fn billing_summary(&self, user_id: i64) -> DbResult<(Option<Obj>, Vec<Obj>)> {
        self.ensure_schema()?;
        self.deferred_tx(|conn| {
            let now = self.now();
            let active = match Self::active_team(conn, user_id, now)? {
                Some(t) => Some(t),
                None => one_obj(conn, OWN_PASS_SQL, params![user_id, now])?,
            };
            Ok((active, all_obj(conn, ORDERS_SQL, [user_id])?))
        })
    }

    pub fn reserve_billing_order(
        &self,
        user_id: i64,
        tier: &str,
        days: i64,
        amount: i64,
        origin: &str,
    ) -> DbResult<Obj> {
        self.ensure_schema()?;
        self.tx(Begin::Immediate, |conn| {
            let now = self.now();
            if let Some(team) = Self::active_team(conn, user_id, now)?
                && get_i64(&team, "is_owner") == 0
            {
                return value_err("group_member");
            }
            let active = one_obj(
                conn,
                "SELECT tier FROM billing_passes WHERE user_id = ? AND expires_at > ?",
                params![user_id, now],
            )?;
            if let Some(block) = billing_purchase_block(active.as_ref().map(|a| get_str(a, "tier")), tier) {
                return value_err(block);
            }
            if let Some(pending) =
                one_obj(conn, "SELECT * FROM billing_orders WHERE user_id = ? AND status = 'pending'", [user_id])?
            {
                if get_str(&pending, "tier") != tier || get_i64(&pending, "days") != days {
                    return value_err("pending_order");
                }
                return Ok(pending);
            }
            let order_id = self.tokens.token_hex(16);
            Ok(one_obj(
                conn,
                "
                INSERT INTO billing_orders (id, user_id, tier, days, amount, return_origin, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *
                ",
                params![order_id, user_id, tier, days, amount, origin, now],
            )?
            .unwrap_or_default())
        })
    }

    pub fn get_billing_order(&self, user_id: i64, order_id: &str) -> DbResult<Option<Obj>> {
        self.ensure_schema()?;
        self.deferred_tx(|conn| {
            Ok(one_obj(conn, "SELECT * FROM billing_orders WHERE id = ? AND user_id = ?", params![order_id, user_id])?)
        })
    }

    pub fn attach_billing_session(&self, order_id: &str, session_id: &str) -> DbResult<String> {
        self.deferred_tx(|conn| {
            let attached = one_obj(
                conn,
                "
                UPDATE billing_orders SET stripe_session_id = ?
                WHERE id = ? AND (
                    (status = 'pending' AND stripe_session_id IS NULL)
                    OR (status IN ('pending', 'paid') AND stripe_session_id = ?)
                )
                RETURNING status
                ",
                params![session_id, order_id, session_id],
            )?;
            if let Some(a) = attached {
                return Ok(get_str(&a, "status").to_string());
            }
            let order = one_obj(conn, "SELECT status FROM billing_orders WHERE id = ?", [order_id])?;
            if order.is_some_and(|o| get_str(&o, "status") == "closed") {
                return value_err("checkout_closed");
            }
            value_err("checkout_session_mismatch")
        })
    }

    pub fn close_uncreated_billing_order(&self, order_id: &str) -> DbResult<bool> {
        self.deferred_tx(|conn| {
            Ok(conn.execute(
                "UPDATE billing_orders SET status = 'closed' WHERE id = ? AND status = 'pending' AND stripe_session_id IS NULL",
                [order_id],
            )? > 0)
        })
    }

    /// Add `days` of `tier` to the user's pass and return the new (tier, expires_at).
    fn extend_pass(
        conn: &Connection,
        user_id: i64,
        tier: &str,
        days: i64,
        now: i64,
        paid: bool,
    ) -> DbResult<(String, i64)> {
        let current = one_obj(conn, "SELECT tier, expires_at FROM billing_passes WHERE user_id = ?", [user_id])?;
        let (new_tier, expires_at, paid_until) = extended_pass(
            current.as_ref().map(|c| get_str(c, "tier")),
            current.as_ref().map_or(0, |c| get_i64(c, "expires_at")),
            tier,
            days,
            now,
        );
        conn.execute(
            "
            INSERT INTO billing_passes (user_id, tier, expires_at, paid_until) VALUES (?, ?, ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET
                tier = excluded.tier,
                expires_at = excluded.expires_at,
                paid_until = COALESCE(
                    MAX(COALESCE(billing_passes.paid_until, 0), excluded.paid_until), billing_passes.paid_until
                )
            ",
            params![user_id, new_tier, expires_at, paid.then_some(paid_until)],
        )?;
        if !paid && current.as_ref().is_some_and(|c| get_str(c, "tier") != new_tier) {
            // paid_until says until when, not for which tier: kept, it would report the free tier as bought.
            conn.execute("UPDATE billing_passes SET paid_until = NULL WHERE user_id = ?", [user_id])?;
        }
        // A pass bought or granted while a former group's pass was inactive replaces the leftover seat.
        // Active members cannot reserve a checkout or receive a grant; a pending purchase can still settle.
        conn.execute("DELETE FROM team_memberships WHERE user_id = ?", [user_id])?;
        Ok((new_tier, expires_at))
    }

    pub fn settle_billing_order(
        &self,
        order_id: &str,
        session_id: &str,
        amount: i64,
        payment_id: Option<&str>,
    ) -> DbResult<()> {
        self.ensure_schema()?;
        self.tx(Begin::Immediate, |conn| {
            let Some(order) = one_obj(conn, "SELECT * FROM billing_orders WHERE id = ?", [order_id])? else {
                return Ok(()); // The signing endpoint can also receive events from other sandbox apps.
            };
            let stored_session = order.get("stripe_session_id").and_then(Value::as_str);
            if get_i64(&order, "amount") != amount || stored_session.is_some_and(|s| s != session_id) {
                return value_err("checkout_order_mismatch");
            }
            if get_str(&order, "status") != "pending" {
                return Ok(());
            }
            let Some(payment_id) = payment_id else {
                conn.execute(
                    "UPDATE billing_orders SET status = 'closed', stripe_session_id = ? WHERE id = ?",
                    params![session_id, order_id],
                )?;
                return Ok(());
            };
            let now = self.now();
            let order_tier = crate::normalize_tier(get_str(&order, "tier"));
            conn.execute(
                "
                UPDATE billing_orders
                SET status = 'paid', stripe_session_id = ?, stripe_payment_id = ?, paid_at = ?, tier = ? WHERE id = ?
                ",
                params![session_id, payment_id, now, order_tier, order_id],
            )?;
            let user_id = get_i64(&order, "user_id");
            let days = get_i64(&order, "days");
            let (tier, expires_at) = Self::extend_pass(conn, user_id, order_tier, days, now, true)?;
            let name = pass_tier_name(&tier).unwrap_or_default();
            let expiry = Self::inbox_expiry_label(expires_at);
            Self::insert_system_inbox_message(
                conn,
                user_id,
                "billing",
                &format!("billing_settled:{order_id}"),
                now,
                (
                    "PromptPay payment confirmed",
                    &format!("Your {days}-day {name} pass is active. It expires on {expiry}."),
                ),
                ("ชำระเงินผ่าน PromptPay สำเร็จ", &format!("เปิดใช้แพ็ก {name} {days} วันแล้ว หมดอายุวันที่ {expiry}")),
            )?;
            Ok(())
        })
    }

    /// One account with its own pass, active or not (support CLI).
    pub fn find_billing_account(&self, username: &str) -> DbResult<Option<Obj>> {
        self.ensure_schema()?;
        let name = crate::py_strip(username).trim_start_matches('@').to_lowercase();
        self.deferred_tx(|conn| {
            Ok(one_obj(
                conn,
                "
                SELECT u.id, u.username, b.tier, b.expires_at, b.paid_until
                FROM users u LEFT JOIN billing_passes b ON b.user_id = u.id WHERE u.username = ?
                ",
                [&name],
            )?)
        })
    }

    /// Newest orders of every account, with optional filters (support CLI).
    pub fn list_billing_orders(
        &self,
        user_id: Option<i64>,
        status: Option<&str>,
        order_id: Option<&str>,
        limit: i64,
    ) -> DbResult<Vec<Obj>> {
        self.ensure_schema()?;
        self.deferred_tx(|conn| {
            Ok(all_obj(
                conn,
                "
                SELECT o.id, u.username, o.tier, o.days, o.amount, o.status, o.created_at, o.paid_at,
                    o.stripe_session_id, o.stripe_payment_id
                FROM billing_orders o JOIN users u ON u.id = o.user_id
                WHERE (:user_id IS NULL OR o.user_id = :user_id)
                    AND (:status IS NULL OR o.status = :status)
                    AND (:order_id IS NULL OR o.id = :order_id)
                ORDER BY o.created_at DESC, o.id DESC LIMIT :limit
                ",
                named_params! {":user_id": user_id, ":status": status, ":order_id": order_id, ":limit": limit},
            )?)
        })
    }

    /// Give free days with the same stacking rules as a purchase. They never count as paid.
    pub fn grant_pass(&self, user_id: i64, tier: &str, days: i64) -> DbResult<()> {
        self.ensure_schema()?;
        self.tx(Begin::Immediate, |conn| {
            Self::grant_pass_in(conn, user_id, tier, days, self.now())?;
            Ok(())
        })
    }

    pub(crate) fn grant_pass_in(conn: &Connection, user_id: i64, tier: &str, days: i64, now: i64) -> DbResult<i64> {
        if let Some(team) = Self::active_team(conn, user_id, now)?
            && get_i64(&team, "is_owner") == 0
        {
            return value_err("group_member");
        }
        let (new_tier, expires_at) = Self::extend_pass(conn, user_id, tier, days, now, false)?;
        if new_tier != tier {
            return value_err("higher_tier_active");
        }
        Ok(expires_at)
    }

    /// End the user's own pass now. Orders, team history and Hero Pools stay.
    pub fn revoke_pass(&self, user_id: i64) -> DbResult<()> {
        self.ensure_schema()?;
        self.deferred_tx(|conn| {
            let now = self.now();
            // paid_until ends too, or a later free grant would be reported as paid.
            let ended = conn.execute(
                "
                UPDATE billing_passes SET expires_at = :now, paid_until = MIN(paid_until, :now)
                WHERE user_id = :user_id AND expires_at > :now
                ",
                named_params! {":now": now, ":user_id": user_id},
            )?;
            if ended == 0 {
                return value_err("no_active_pass");
            }
            Ok(())
        })
    }

    pub(crate) fn active_team(conn: &Connection, user_id: i64, now: i64) -> rusqlite::Result<Option<Obj>> {
        one_obj(
            conn,
            "
            SELECT b.user_id AS owner_id, u.username AS owner_username, b.tier, b.expires_at, 1 AS is_owner
            FROM billing_passes b JOIN users u ON u.id = b.user_id
            WHERE b.user_id = ? AND b.tier IN ('duo', 'business') AND b.expires_at > ?
            UNION ALL
            SELECT b.user_id, u.username, b.tier, b.expires_at, 0
            FROM team_memberships m JOIN billing_passes b ON b.user_id = m.owner_id AND b.tier = m.tier
            JOIN users u ON u.id = b.user_id WHERE m.user_id = ? AND b.expires_at > ?
            LIMIT 1
            ",
            params![user_id, now, user_id, now],
        )
    }

    pub(crate) fn active_business(conn: &Connection, user_id: i64, now: i64) -> rusqlite::Result<Option<Obj>> {
        Ok(Self::active_team(conn, user_id, now)?.filter(|t| get_str(t, "tier") == "business"))
    }

    pub(crate) fn is_paid_user(conn: &Connection, user_id: i64, now: i64) -> rusqlite::Result<bool> {
        Ok(exists(conn, "SELECT 1 FROM billing_passes WHERE user_id = ? AND expires_at > ?", params![user_id, now])?
            || Self::active_team(conn, user_id, now)?.is_some())
    }

    pub(crate) fn personal_history_limit(&self, conn: &Connection, user_id: i64) -> rusqlite::Result<i64> {
        Ok(if Self::is_paid_user(conn, user_id, self.now())? { PAID_HISTORY_LIMIT } else { FREE_HISTORY_LIMIT })
    }

    fn own_pass_status(conn: &Connection, user_id: i64, own: &Obj, now: i64) -> rusqlite::Result<PassStatus> {
        let tier = crate::util::py_str(&own["tier"]);
        let expires_at = get_i64(own, "expires_at");
        let source: String = conn.query_row(
            "
            SELECT CASE
                WHEN ? = 'pro' AND EXISTS (
                    SELECT 1 FROM promo_claims WHERE user_id = ? AND promo_key = ?
                ) THEN 'promo_free'
                WHEN EXISTS (SELECT 1 FROM billing_passes WHERE user_id = ? AND paid_until > ?) THEN 'paid'
                ELSE 'manual'
            END
            ",
            params![tier, user_id, format!("free_pro_{expires_at}"), user_id, now],
            |r| r.get(0),
        )?;
        Ok(PassStatus { tier, source, expires_at })
    }

    pub(crate) fn user_pass_status_in(
        conn: &Connection,
        user_id: i64,
        now: i64,
    ) -> rusqlite::Result<Option<PassStatus>> {
        let team = Self::active_team(conn, user_id, now)?;
        if let Some(t) = &team
            && get_i64(t, "is_owner") == 0
        {
            return Ok(Some(team_status(t)));
        }
        if let Some(own) = one_obj(conn, OWN_PASS_SQL, params![user_id, now])? {
            return Ok(Some(Self::own_pass_status(conn, user_id, &own, now)?));
        }
        Ok(team.as_ref().map(team_status))
    }

    pub fn user_pass_status(&self, user_id: i64) -> DbResult<Option<PassStatus>> {
        self.ensure_schema()?;
        self.deferred_tx(|conn| Ok(Self::user_pass_status_in(conn, user_id, self.now())?))
    }

    pub(crate) fn practice_history_limit_in(&self, conn: &Connection, user_id: i64) -> rusqlite::Result<i64> {
        Ok(if Self::is_paid_user(conn, user_id, self.now())? {
            PAID_PRACTICE_HISTORY_LIMIT
        } else {
            FREE_PRACTICE_HISTORY_LIMIT
        })
    }

    pub fn practice_history_limit(&self, user_id: i64) -> DbResult<i64> {
        self.ensure_schema()?;
        self.deferred_tx(|conn| Ok(self.practice_history_limit_in(conn, user_id)?))
    }

    /// Atomically charge 1 weekly Draft vs AI game for Free users; Paid/Admin users are unlimited.
    /// Returns (used, limit, reset_at).
    pub fn consume_practice_weekly_quota(&self, user_id: i64, is_admin: bool) -> DbResult<(i64, Option<i64>, i64)> {
        self.ensure_schema()?;
        let now = self.now();
        let (start_date, next_monday) = practice_weekly_window(now);
        let today = bangkok_date(now);
        let _guard = self.write_lock();
        self.tx(Begin::Immediate, |conn| {
            let is_paid = is_admin || Self::is_paid_user(conn, user_id, now)? || !quotas_active(now);
            let used = Self::weekly_used(conn, user_id, &start_date)?;
            if !is_paid && used >= FREE_WEEKLY_PRACTICE_LIMIT {
                return value_err("practice_quota_exhausted");
            }
            conn.execute(
                "
                INSERT INTO user_usage_daily (user_id, usage_date, practice_quota_count, last_seen_at)
                VALUES (?, ?, 1, ?)
                ON CONFLICT(user_id, usage_date) DO UPDATE SET
                    practice_quota_count = user_usage_daily.practice_quota_count + 1,
                    last_seen_at = MAX(user_usage_daily.last_seen_at, excluded.last_seen_at)
                ",
                params![user_id, today, now],
            )?;
            Ok((used + 1, (!is_paid).then_some(FREE_WEEKLY_PRACTICE_LIMIT), next_monday))
        })
    }

    /// Charge a Free account's weekly Game Plan quota for one finished draft (`draft_key`); reopening a draft
    /// already charged this week is free. Returns (used, limit, reset_at, allowed); older weeks are pruned.
    pub fn consume_game_plan_quota(&self, user_id: i64, draft_key: &str) -> DbResult<(i64, i64, i64, bool)> {
        self.ensure_schema()?;
        let now = self.now();
        let (week, next_monday) = practice_weekly_window(now);
        let _guard = self.write_lock();
        self.tx(Begin::Immediate, |conn| {
            conn.execute("DELETE FROM game_plan_quota WHERE user_id = ? AND week_start < ?", params![user_id, week])?;
            let count = |conn: &Connection| {
                scalar_i64(
                    conn,
                    "SELECT COUNT(*) FROM game_plan_quota WHERE user_id = ? AND week_start = ?",
                    params![user_id, week],
                )
            };
            let seen = exists(
                conn,
                "SELECT 1 FROM game_plan_quota WHERE user_id = ? AND week_start = ? AND draft_key = ?",
                params![user_id, week, draft_key],
            )?;
            let used = count(conn)?;
            if seen {
                return Ok((used, FREE_WEEKLY_GAME_PLAN_LIMIT, next_monday, true));
            }
            if used >= FREE_WEEKLY_GAME_PLAN_LIMIT {
                return Ok((used, FREE_WEEKLY_GAME_PLAN_LIMIT, next_monday, false));
            }
            conn.execute(
                "INSERT INTO game_plan_quota (user_id, week_start, draft_key, created_at) VALUES (?, ?, ?, ?)",
                params![user_id, week, draft_key, now],
            )?;
            Ok((used + 1, FREE_WEEKLY_GAME_PLAN_LIMIT, next_monday, true))
        })
    }

    pub(crate) fn team_member_count(conn: &Connection, team: &Obj) -> rusqlite::Result<i64> {
        Ok(1 + scalar_i64(
            conn,
            "SELECT COUNT(*) FROM team_memberships WHERE owner_id = ? AND tier = ?",
            params![get_i64(team, "owner_id"), get_str(team, "tier")],
        )?)
    }
}

fn team_status(t: &Obj) -> PassStatus {
    PassStatus {
        tier: get_str(t, "tier").to_string(),
        source: "team_member".into(),
        expires_at: get_i64(t, "expires_at"),
    }
}
