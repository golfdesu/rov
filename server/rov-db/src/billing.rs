//! PromptPay orders, pass status and history/practice limits.

use crate::{FREE_WEEKLY_PREDICT_LIMIT, GUEST_DAILY_PREDICT_LIMIT, GUEST_WEEKLY_PRACTICE_LIMIT, QUOTA_START_DATE};
use chrono::{Datelike, Duration, TimeZone};
use rusqlite::{Connection, OptionalExtension, named_params, params};
use serde::Serialize;
use serde_json::Value;

use crate::conn::Begin;
use crate::telemetry::predict_quota_actor;
use crate::util::{Obj, all_obj, exists, get_i64, get_str, one_obj, scalar_i64};
use crate::{
    DbResult, FREE_HISTORY_LIMIT, FREE_PRACTICE_HISTORY_LIMIT, FREE_WEEKLY_GAME_PLAN_LIMIT, FREE_WEEKLY_PRACTICE_LIMIT,
    PAID_HISTORY_LIMIT, PAID_PRACTICE_HISTORY_LIMIT, UserDatabase, billing_purchase_block, pass_tier_name, thailand_tz,
    value_err,
};

const DAY: i64 = 24 * 60 * 60;

/// Active Duo or Business group membership resolved from `billing_passes` / `team_memberships`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ActiveTeam {
    pub owner_id: i64,
    pub owner_username: String,
    pub tier: String,
    pub expires_at: i64,
    pub is_owner: bool,
}

impl ActiveTeam {
    fn from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            owner_id: r.get(0)?,
            owner_username: r.get(1)?,
            tier: r.get(2)?,
            expires_at: r.get(3)?,
            is_owner: r.get::<_, i64>(4)? != 0,
        })
    }

    pub(crate) fn to_obj(&self) -> Obj {
        let mut out = Obj::new();
        out.insert("owner_id".into(), self.owner_id.into());
        out.insert("owner_username".into(), self.owner_username.clone().into());
        out.insert("tier".into(), self.tier.clone().into());
        out.insert("expires_at".into(), self.expires_at.into());
        out.insert("is_owner".into(), i64::from(self.is_owner).into());
        out
    }

    pub(crate) fn as_pass_status(&self) -> PassStatus {
        PassStatus { tier: self.tier.clone(), source: "team_member".into(), expires_at: self.expires_at }
    }
}

/// Active personal pass row from `billing_passes`.
#[derive(Clone, Debug)]
struct OwnPassRow {
    tier: String,
    expires_at: i64,
    paid_until: i64,
    grant_source: Option<String>,
}

impl OwnPassRow {
    fn from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            tier: r.get(0)?,
            expires_at: r.get(1)?,
            paid_until: r.get::<_, Option<i64>>(2)?.unwrap_or(0),
            grant_source: r.get(3)?,
        })
    }

    fn to_public_obj(&self) -> Obj {
        let mut out = Obj::new();
        out.insert("tier".into(), self.tier.clone().into());
        out.insert("expires_at".into(), self.expires_at.into());
        out
    }

    fn status(&self, now: i64) -> PassStatus {
        let source = crate::grants::pass_source(self.paid_until, self.grant_source.as_deref(), now).to_string();
        PassStatus { tier: self.tier.clone(), source, expires_at: self.expires_at }
    }
}

/// A user's pass: tier, where it came from (paid, promo_free, gift, manual, team_member) and when it ends.
#[derive(Clone, Debug, PartialEq)]
pub struct PassStatus {
    pub tier: String,
    pub source: String,
    pub expires_at: i64,
}

/// Summary returned when a pending billing order transitions to `paid`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SettledBillingOrder {
    pub order_id: String,
    pub user_id: i64,
    pub username: String,
    pub tier: String,
    pub days: i64,
    pub amount: i64,
    pub currency: String,
    pub payment_method: String,
    pub expires_at: i64,
}

/// Bangkok quota week containing `now`: (start date clamped to `QUOTA_START_DATE`, next Monday midnight Unix).
pub fn quota_week(now: i64) -> (String, i64) {
    weekly_window(now, QUOTA_START_DATE)
}

/// Whether usage limits apply at `now` (from `QUOTA_START_DATE`, Bangkok time).
pub fn quotas_active(now: i64) -> bool {
    bangkok_date(now).as_str() >= QUOTA_START_DATE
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

/// Bangkok calendar date (YYYY-MM-DD) of the Unix time `now`.
pub fn bangkok_date(now: i64) -> String {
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
                SELECT id, tier, days, amount, currency, payment_method, status, paid_at
                FROM billing_orders WHERE user_id = ?
                ORDER BY created_at DESC, id DESC LIMIT 10
                ";
const OWN_PASS_SQL: &str =
    "SELECT tier, expires_at, paid_until, grant_source FROM billing_passes WHERE user_id = ? AND expires_at > ?";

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
                let is_paid = self.is_paid_user(conn, user_id, now)?;
                ctx.draft_history_limit = Some(if is_paid { PAID_HISTORY_LIMIT } else { FREE_HISTORY_LIMIT });
                ctx.practice_history_limit =
                    Some(if is_paid { PAID_PRACTICE_HISTORY_LIMIT } else { FREE_PRACTICE_HISTORY_LIMIT });
                let (start_date, next_monday) = quota_week(now);
                ctx.practice_weekly_used = Some(Self::weekly_used(conn, user_id, &start_date)?);
                let limited = !is_paid && quotas_active(now);
                ctx.practice_weekly_limit = limited.then_some(FREE_WEEKLY_PRACTICE_LIMIT);
                ctx.practice_weekly_reset_at = Some(next_monday);
                let quota = Self::predict_quota_in(conn, Some(user_id), None, false, now)?;
                ctx.predict_weekly_used = Some(quota.used);
                ctx.predict_weekly_limit = limited.then_some(quota.limit);
                ctx.predict_weekly_reset_at = Some(quota.reset_at);
                ctx.promo_claimable = Self::promo_claimable_in(conn, user_id, promo_until, is_paid, now)?;
            }
            Ok(ctx)
        })
    }

    pub(crate) fn predict_quota_in(
        conn: &Connection,
        user_id: Option<i64>,
        client_id: Option<&str>,
        _practice: bool,
        now: i64,
    ) -> DbResult<PredictQuota> {
        if let Some(uid) = user_id {
            let (start, reset_at) = quota_week(now);
            let used = scalar_i64(
                conn,
                "SELECT COALESCE(SUM(predict_count + practice_predict_count), 0) FROM user_usage_daily WHERE user_id = ? AND usage_date >= ?",
                params![uid, start],
            )? + scalar_i64(
                conn,
                "SELECT COALESCE(SUM(predict_count + practice_predict_count), 0) FROM predict_quota_daily WHERE actor = ? AND usage_date >= ?",
                params![predict_quota_actor(user_id, client_id), start],
            )?;
            Ok(PredictQuota { used, limit: FREE_WEEKLY_PREDICT_LIMIT, reset_at, scope: "week" })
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

    pub(crate) fn survey_choice(conn: &Connection, user_id: i64) -> rusqlite::Result<Option<String>> {
        let row = one_obj(conn, "SELECT choice FROM pricing_survey_responses WHERE user_id = ? LIMIT 1", [user_id])?;
        Ok(row.map(|r| crate::util::py_str(&r["choice"])).filter(|c| c == "willing" || c == "not_willing"))
    }

    pub fn get_billing_snapshot(&self, user_id: i64, promo_until: Option<i64>) -> DbResult<BillingSnapshot> {
        self.ensure_schema()?;
        let now = self.now();
        self.deferred_tx(|conn| {
            let team = Self::active_team(conn, user_id, now)?;
            let own = Self::own_pass(conn, user_id, now)?;
            let pass_status = Self::resolve_pass_status(team.as_ref(), own.as_ref(), now);
            let orders = all_obj(conn, ORDERS_SQL, [user_id])?;
            let is_paid = self.is_paid_user(conn, user_id, now)?;
            let promo_claimable = Self::promo_claimable_in(conn, user_id, promo_until, is_paid, now)?;
            let gift = Self::pending_pass_gift_in(conn, user_id, now)?;
            let active = team.map(|t| t.to_obj()).or_else(|| own.map(|o| o.to_public_obj()));
            Ok((active, orders, pass_status, promo_claimable, gift))
        })
    }

    pub fn billing_summary(&self, user_id: i64) -> DbResult<(Option<Obj>, Vec<Obj>)> {
        self.ensure_schema()?;
        self.deferred_tx(|conn| {
            let now = self.now();
            let active = match Self::active_team(conn, user_id, now)? {
                Some(t) => Some(t.to_obj()),
                None => Self::own_pass(conn, user_id, now)?.map(|o| o.to_public_obj()),
            };
            Ok((active, all_obj(conn, ORDERS_SQL, [user_id])?))
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub fn reserve_billing_order(
        &self,
        user_id: i64,
        tier: &str,
        days: i64,
        amount: i64,
        currency: &str,
        payment_method: &str,
        origin: &str,
    ) -> DbResult<Obj> {
        if crate::expected_currency_for_method(payment_method) != Some(currency)
            || amount <= 0
            || (payment_method == "card" && days == 7)
        {
            return value_err("unsupported_package");
        }
        self.ensure_schema()?;
        self.tx(Begin::Immediate, |conn| {
            let now = self.now();
            if let Some(team) = Self::active_team(conn, user_id, now)?
                && !team.is_owner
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
                if get_str(&pending, "tier") != tier
                    || get_i64(&pending, "days") != days
                    || get_str(&pending, "currency") != currency
                    || get_str(&pending, "payment_method") != payment_method
                {
                    return value_err("pending_order");
                }
                return Ok(pending);
            }
            let order_id = self.tokens.token_hex(16);
            Ok(one_obj(
                conn,
                "
                INSERT INTO billing_orders (id, user_id, tier, days, amount, currency, payment_method, return_origin, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *
                ",
                params![order_id, user_id, tier, days, amount, currency, payment_method, origin, now],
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
    pub(crate) fn extend_pass(
        conn: &Connection,
        user_id: i64,
        tier: &str,
        days: i64,
        now: i64,
        grant: Option<&str>,
    ) -> DbResult<(String, i64)> {
        let paid = grant.is_none();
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
                paid_until = CASE
                    WHEN excluded.paid_until IS NULL THEN billing_passes.paid_until
                    ELSE MIN(
                        excluded.expires_at,
                        MAX(COALESCE(billing_passes.paid_until, 0), excluded.paid_until)
                    )
                END
            ",
            params![user_id, new_tier, expires_at, paid.then_some(paid_until)],
        )?;
        if let Some(kind) = grant {
            conn.execute("UPDATE billing_passes SET grant_source = ? WHERE user_id = ?", params![kind, user_id])?;
        }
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
        currency: &str,
        payment_method: &str,
        payment_id: Option<&str>,
    ) -> DbResult<()> {
        self.settle_billing_order_detailed(order_id, session_id, amount, currency, payment_method, payment_id)?;
        Ok(())
    }

    pub fn settle_billing_order_detailed(
        &self,
        order_id: &str,
        session_id: &str,
        amount: i64,
        currency: &str,
        payment_method: &str,
        payment_id: Option<&str>,
    ) -> DbResult<Option<SettledBillingOrder>> {
        self.ensure_schema()?;
        self.tx(Begin::Immediate, |conn| {
            let Some(order) = one_obj(conn, "SELECT * FROM billing_orders WHERE id = ?", [order_id])? else {
                return Ok(None); // The signing endpoint can also receive events from other sandbox apps.
            };
            let stored_session = order.get("stripe_session_id").and_then(Value::as_str);
            if get_i64(&order, "amount") != amount
                || get_str(&order, "currency") != currency
                || get_str(&order, "payment_method") != payment_method
                || stored_session.is_some_and(|s| s != session_id)
            {
                return value_err("checkout_order_mismatch");
            }
            if get_str(&order, "status") != "pending" {
                return Ok(None);
            }
            let Some(payment_id) = payment_id else {
                conn.execute(
                    "UPDATE billing_orders SET status = 'closed', stripe_session_id = ? WHERE id = ?",
                    params![session_id, order_id],
                )?;
                return Ok(None);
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
            let (tier, expires_at) = Self::extend_pass(conn, user_id, order_tier, days, now, None)?;
            let name = pass_tier_name(&tier).unwrap_or_default();
            let expiry = Self::inbox_expiry_label(expires_at);
            let (en_title, th_title) = match payment_method {
                "card" => ("Card payment confirmed", "ชำระเงินผ่านบัตรสำเร็จ"),
                _ => ("PromptPay payment confirmed", "ชำระเงินผ่าน PromptPay สำเร็จ"),
            };
            Self::insert_system_inbox_message(
                conn,
                user_id,
                "billing",
                &format!("billing_settled:{order_id}"),
                now,
                (en_title, &format!("Your {days}-day {name} pass is active. It expires on {expiry}.")),
                (th_title, &format!("เปิดใช้แพ็ก {name} {days} วันแล้ว หมดอายุวันที่ {expiry}")),
            )?;
            let username = one_obj(conn, "SELECT username FROM users WHERE id = ?", [user_id])?
                .map(|r| get_str(&r, "username").to_string())
                .unwrap_or_default();
            Ok(Some(SettledBillingOrder {
                order_id: order_id.to_string(),
                user_id,
                username,
                tier,
                days,
                amount,
                currency: currency.to_string(),
                payment_method: payment_method.to_string(),
                expires_at,
            }))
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
                SELECT o.id, u.username, o.tier, o.days, o.amount, o.currency, o.payment_method, o.status, o.created_at, o.paid_at,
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

    fn own_pass(conn: &Connection, user_id: i64, now: i64) -> rusqlite::Result<Option<OwnPassRow>> {
        conn.query_row(OWN_PASS_SQL, params![user_id, now], OwnPassRow::from_row).optional()
    }

    pub(crate) fn active_team(conn: &Connection, user_id: i64, now: i64) -> rusqlite::Result<Option<ActiveTeam>> {
        conn.query_row(
            concat!(
                "
            SELECT owner_id, owner_username, tier, expires_at, is_owner FROM (
                SELECT b.user_id AS owner_id, u.username AS owner_username, b.tier, b.expires_at, 1 AS is_owner
                FROM billing_passes b JOIN users u ON u.id = b.user_id
                WHERE b.user_id = ? AND b.tier IN ('duo', 'business') AND b.expires_at > ?
                UNION ALL
                SELECT bp.user_id, u.username, bp.tier, bp.expires_at, 0 AS is_owner
                FROM ",
                team_seat_pass_join!(),
                "
                JOIN users u ON u.id = bp.user_id WHERE tm.user_id = ? AND bp.expires_at > ?
            )
            ORDER BY is_owner DESC
            LIMIT 1
            "
            ),
            params![user_id, now, user_id, now],
            ActiveTeam::from_row,
        )
        .optional()
    }

    pub(crate) fn active_business(conn: &Connection, user_id: i64, now: i64) -> rusqlite::Result<Option<ActiveTeam>> {
        Ok(Self::active_team(conn, user_id, now)?.filter(|t| t.tier == "business"))
    }

    pub(crate) fn is_paid_user(&self, conn: &Connection, user_id: i64, now: i64) -> rusqlite::Result<bool> {
        if !self.paid_usernames.is_empty() {
            let username: Option<String> =
                conn.query_row("SELECT username FROM users WHERE id = ?", [user_id], |r| r.get(0)).optional()?;
            if username.is_some_and(|u| self.paid_usernames.contains(&u.to_lowercase())) {
                return Ok(true);
            }
        }
        Ok(exists(conn, "SELECT 1 FROM billing_passes WHERE user_id = ? AND expires_at > ?", params![user_id, now])?
            || Self::active_team(conn, user_id, now)?.is_some())
    }

    pub(crate) fn personal_history_limit(&self, conn: &Connection, user_id: i64) -> rusqlite::Result<i64> {
        Ok(if self.is_paid_user(conn, user_id, self.now())? { PAID_HISTORY_LIMIT } else { FREE_HISTORY_LIMIT })
    }

    fn resolve_pass_status(team: Option<&ActiveTeam>, own: Option<&OwnPassRow>, now: i64) -> Option<PassStatus> {
        match (team, own) {
            (Some(t), _) if !t.is_owner => Some(t.as_pass_status()),
            (_, Some(o)) => Some(o.status(now)),
            (Some(t), None) => Some(t.as_pass_status()),
            (None, None) => None,
        }
    }

    fn promo_claimable_in(
        conn: &Connection,
        user_id: i64,
        promo_until: Option<i64>,
        is_paid: bool,
        now: i64,
    ) -> rusqlite::Result<bool> {
        let Some(until) = promo_until.filter(|&u| now < u && !is_paid) else {
            return Ok(false);
        };
        Ok(!Self::promo_claimed(conn, user_id, until)?)
    }

    pub(crate) fn user_pass_status_in(
        conn: &Connection,
        user_id: i64,
        now: i64,
    ) -> rusqlite::Result<Option<PassStatus>> {
        let team = Self::active_team(conn, user_id, now)?;
        let own = Self::own_pass(conn, user_id, now)?;
        Ok(Self::resolve_pass_status(team.as_ref(), own.as_ref(), now))
    }

    pub fn user_pass_status(&self, user_id: i64) -> DbResult<Option<PassStatus>> {
        self.ensure_schema()?;
        self.deferred_tx(|conn| Ok(Self::user_pass_status_in(conn, user_id, self.now())?))
    }

    pub(crate) fn practice_history_limit_in(&self, conn: &Connection, user_id: i64) -> rusqlite::Result<i64> {
        Ok(if self.is_paid_user(conn, user_id, self.now())? {
            PAID_PRACTICE_HISTORY_LIMIT
        } else {
            FREE_PRACTICE_HISTORY_LIMIT
        })
    }

    /// Atomically charge 1 weekly Draft vs AI game for a guest `actor` (`client:<id>` or a no-client key).
    /// Returns (used, limit, reset_at); `practice_quota_exhausted` once the guest limit is used up.
    pub fn consume_guest_practice_quota(&self, actor: &str) -> DbResult<(i64, Option<i64>, i64)> {
        self.ensure_schema()?;
        let now = self.now();
        let (start_date, next_monday) = quota_week(now);
        if !quotas_active(now) {
            return Ok((0, None, next_monday));
        }
        let _guard = self.write_lock();
        self.tx(Begin::Immediate, |conn| {
            let used = scalar_i64(
                conn,
                "SELECT COALESCE(SUM(practice_quota_count), 0) FROM predict_quota_daily WHERE actor = ? AND usage_date >= ?",
                params![actor, start_date],
            )?;
            if used >= GUEST_WEEKLY_PRACTICE_LIMIT {
                return value_err("practice_quota_exhausted");
            }
            conn.execute(
                "
                INSERT INTO predict_quota_daily (actor, usage_date, practice_quota_count)
                VALUES (?, ?, 1)
                ON CONFLICT(actor, usage_date) DO UPDATE SET
                    practice_quota_count = predict_quota_daily.practice_quota_count + 1
                ",
                params![actor, bangkok_date(now)],
            )?;
            Ok((used + 1, Some(GUEST_WEEKLY_PRACTICE_LIMIT), next_monday))
        })
    }

    pub fn practice_history_limit(&self, user_id: i64) -> DbResult<i64> {
        self.ensure_schema()?;
        self.deferred_tx(|conn| Ok(self.practice_history_limit_in(conn, user_id)?))
    }

    /// Atomically charge 1 weekly Draft vs AI game for Free users; Paid/Admin users are unlimited.
    /// Returns (used, limit, reset_at).
    pub fn consume_practice_weekly_quota(&self, user_id: i64) -> DbResult<(i64, Option<i64>, i64)> {
        self.ensure_schema()?;
        let now = self.now();
        let (start_date, next_monday) = quota_week(now);
        let today = bangkok_date(now);
        let _guard = self.write_lock();
        self.tx(Begin::Immediate, |conn| {
            let is_paid = self.is_paid_user(conn, user_id, now)? || !quotas_active(now);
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
        let (week, next_monday) = quota_week(now);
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

    pub(crate) fn team_member_count(conn: &Connection, team: &ActiveTeam) -> rusqlite::Result<i64> {
        Ok(1 + scalar_i64(
            conn,
            "SELECT COUNT(*) FROM team_memberships WHERE owner_id = ? AND tier = ?",
            params![team.owner_id, &team.tier],
        )?)
    }
}
