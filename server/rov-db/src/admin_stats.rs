//! Owner dashboard statistics.

use std::collections::{BTreeMap, HashSet};

use chrono::{Duration, TimeZone};
use indexmap::IndexMap;
use rov_core::pyfloat::py_round;
use serde_json::{Value, json};

use crate::owner::load_owner_filter;
use crate::util::{Obj, all_obj, days_left, get_i64, one_obj, opt_str, py_str, scalar_i64, th, truthy};
use crate::{DbResult, UserDatabase, group_capacity, thailand_tz};

fn pct(part: i64, whole: i64) -> f64 {
    if whole > 0 { py_round(part as f64 / whole as f64 * 100.0, 1) } else { 0.0 }
}

fn thb(satang: i64) -> f64 {
    py_round(satang as f64 / 100.0, 2)
}

fn split_paid_bonus_days(
    expires_at: i64,
    paid_until: i64,
    grant_source: Option<&str>,
    now: i64,
) -> (Option<i64>, i64, Option<&'static str>) {
    if paid_until > now && expires_at > paid_until {
        let paid_left = days_left(paid_until, now);
        let bonus = (expires_at - paid_until + 86_399) / 86_400;
        let bonus_src = match grant_source {
            Some("gift") => Some("gift"),
            Some("promo") => Some("promo_free"),
            _ => Some("manual"),
        };
        (Some(paid_left), bonus, bonus_src)
    } else {
        (None, 0, None)
    }
}

fn names(list: &[&str]) -> HashSet<String> {
    list.iter().map(|u| crate::py_strip(u).to_lowercase()).filter(|u| !u.is_empty()).collect()
}

impl UserDatabase {
    /// Live user, survey, feedback, pass and retention figures without owner accounts and their browsers. Owner
    /// passes and orders are still listed, marked `is_admin`; those of test accounts are not listed at all.
    pub fn get_admin_stats(&self, admin_usernames: &[&str], test_usernames: &[&str]) -> DbResult<Obj> {
        self.ensure_schema()?;
        let admin_set = names(admin_usernames);
        let test_set = names(test_usernames);
        let now = self.now();
        let tz = thailand_tz();
        let now_dt = tz.timestamp_opt(now, 0).unwrap();
        let today_start =
            tz.from_local_datetime(&now_dt.date_naive().and_hms_opt(0, 0, 0).unwrap()).unwrap().timestamp();
        let today = now_dt.format("%Y-%m-%d").to_string();
        let cutoff_7d = (now_dt - Duration::days(6)).format("%Y-%m-%d").to_string();
        self.read(|conn| {
            let both: Vec<&str> = admin_set.iter().chain(&test_set).map(String::as_str).collect();
            let owner = load_owner_filter(conn, both)?;
            let mut sorted_tests: Vec<&str> = test_set.iter().map(String::as_str).collect();
            sorted_tests.sort_unstable();
            let test_names_json = serde_json::to_string(&sorted_tests).unwrap_or_else(|_| "[]".to_string());
            let o_uids = owner.user_ids_json.as_str();
            let o_cids = owner.client_ids_json.as_str();

            let count = |sql: &str, p: &[&dyn rusqlite::ToSql]| scalar_i64(conn, sql, p);
            let total_users = count(
                "SELECT COUNT(*) FROM users WHERE id NOT IN (SELECT value FROM json_each(?))",
                &[&o_uids],
            )?;
            let new_today = count(
                "SELECT COUNT(*) FROM users WHERE created_at >= ? AND id NOT IN (SELECT value FROM json_each(?))",
                &[&today_start, &o_uids],
            )?;
            let active_sessions = count(
                "SELECT COUNT(*) FROM auth_sessions WHERE expires_at > ? AND user_id NOT IN (SELECT value FROM json_each(?))",
                &[&now, &o_uids],
            )?;
            let active_session_users = count(
                "SELECT COUNT(DISTINCT user_id) FROM auth_sessions WHERE expires_at > ? AND user_id NOT IN (SELECT value FROM json_each(?))",
                &[&now, &o_uids],
            )?;
            let saved_draft_states = count(
                "SELECT COUNT(*) FROM user_draft_states WHERE user_id NOT IN (SELECT value FROM json_each(?))",
                &[&o_uids],
            )?;
            let oauth: IndexMap<String, i64> = all_obj(
                conn,
                "SELECT provider, COUNT(*) AS cnt FROM user_oauth_accounts WHERE user_id NOT IN (SELECT value FROM json_each(?)) GROUP BY provider",
                [o_uids],
            )?
            .iter()
            .map(|r| (py_str(&r["provider"]), get_i64(r, "cnt")))
            .collect();
            let password_only = count(
                "SELECT COUNT(*) FROM users WHERE id NOT IN (SELECT user_id FROM user_oauth_accounts) AND id NOT IN (SELECT value FROM json_each(?))",
                &[&o_uids],
            )?;
            let mut by_day: BTreeMap<String, i64> = BTreeMap::new();
            for r in all_obj(
                conn,
                "SELECT created_at FROM users WHERE id NOT IN (SELECT value FROM json_each(?))",
                [o_uids],
            )? {
                *by_day.entry(th(get_i64(&r, "created_at"), "%Y-%m-%d")).or_default() += 1;
            }
            let signups_by_day: Vec<Value> =
                by_day.iter().rev().take(7).map(|(d, c)| json!({"date": d, "count": c})).collect();

            let (mut wm, mut wg, mut nm, mut ng) = (0, 0, 0, 0);
            for r in all_obj(
                conn,
                "
                SELECT choice, is_guest, COUNT(*) AS cnt FROM pricing_survey_responses
                WHERE (user_id IS NULL OR user_id NOT IN (SELECT value FROM json_each(?)))
                  AND (client_id IS NULL OR client_id NOT IN (SELECT value FROM json_each(?)))
                GROUP BY choice, is_guest
                ",
                [o_uids, o_cids],
            )? {
                let n = get_i64(&r, "cnt");
                let guest = get_i64(&r, "is_guest") == 1;
                match py_str(&r["choice"]).as_str() {
                    "willing" if guest => wg += n,
                    "willing" => wm += n,
                    "not_willing" if guest => ng += n,
                    "not_willing" => nm += n,
                    _ => {}
                }
            }
            let (willing_total, not_willing_total) = (wm + wg, nm + ng);
            let survey_total = willing_total + not_willing_total;
            let recent_votes: Vec<Value> = all_obj(
                conn,
                "
                SELECT p.id, p.choice, p.is_guest, p.updated_at, u.username, u.display_name, u.email
                FROM pricing_survey_responses p
                LEFT JOIN users u ON u.id = p.user_id
                WHERE (p.user_id IS NULL OR p.user_id NOT IN (SELECT value FROM json_each(?)))
                  AND (p.client_id IS NULL OR p.client_id NOT IN (SELECT value FROM json_each(?)))
                ORDER BY p.updated_at DESC, p.id DESC
                LIMIT 500
                ",
                [o_uids, o_cids],
            )?
            .iter()
            .map(|r| {
                json!({
                    "id": get_i64(r, "id"), "choice": py_str(&r["choice"]), "is_guest": truthy(&r["is_guest"]),
                    "username": opt_str(r, "username"), "display_name": opt_str(r, "display_name"),
                    "email": opt_str(r, "email"),
                    "updated_at_th": th(get_i64(r, "updated_at"), "%Y-%m-%d %H:%M:%S"),
                })
            })
            .collect();

            let ret = one_obj(
                conn,
                "
                WITH client_stats AS (
                    SELECT
                        client_id,
                        MIN(visit_date) AS first_date,
                        MAX(visit_date) AS last_date,
                        COUNT(*) AS visit_days,
                        MAX(CASE WHEN visit_date = ? THEN 1 ELSE 0 END) AS visited_today,
                        MAX(CASE WHEN visit_date = ? AND user_id IS NULL THEN 1 ELSE 0 END) AS guest_today
                    FROM daily_visits
                    WHERE client_id IS NULL OR client_id NOT IN (SELECT value FROM json_each(?))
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
                    COALESCE(SUM(guest_today), 0) AS today_guest_clients,
                    COALESCE(SUM(CASE WHEN first_date < ? THEN 1 ELSE 0 END), 0) AS d1_eligible,
                    COALESCE(SUM(CASE WHEN first_date < ? AND visit_days >= 2 THEN 1 ELSE 0 END), 0) AS d1_retained
                FROM client_stats
                ",
                rusqlite::params![today, today, o_cids, cutoff_7d, cutoff_7d, cutoff_7d, cutoff_7d, today, today, today, today],
            )?
            .unwrap_or_default();
            let g = |k: &str| get_i64(&ret, k);
            let total_tracked = g("total_tracked_clients");
            let daily_breakdown: Vec<Value> = all_obj(
                conn,
                "
                WITH first_seen AS (
                    SELECT client_id, MIN(visit_date) AS first_date
                    FROM daily_visits
                    WHERE client_id IS NULL OR client_id NOT IN (SELECT value FROM json_each(?))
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
                ",
                [o_cids],
            )?
            .iter()
            .map(|r| {
                json!({"date": py_str(&r["date"]), "new": get_i64(r, "new_cnt"), "returning": get_i64(r, "returning_cnt"),
                       "total": get_i64(r, "total_cnt")})
            })
            .collect();
            let feedback = one_obj(
                conn,
                "
                SELECT
                    COUNT(*) AS total,
                    COALESCE(SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END), 0) AS today
                FROM user_feedback
                WHERE (user_id IS NULL OR user_id NOT IN (SELECT value FROM json_each(?)))
                  AND (client_id IS NULL OR client_id NOT IN (SELECT value FROM json_each(?)))
                ",
                rusqlite::params![today_start, o_uids, o_cids],
            )?
            .unwrap_or_default();

            let billing = self.admin_billing_stats(conn, &admin_set, &test_names_json, now)?;
            let mut out = Obj::new();
            out.insert("generated_at_th".into(), now_dt.format("%Y-%m-%d %H:%M:%S").to_string().into());
            out.insert(
                "users".into(),
                json!({
                    "total": total_users, "new_today": new_today,
                    "google": oauth.get("google").copied().unwrap_or(0), "discord": oauth.get("discord").copied().unwrap_or(0),
                    "password_only": password_only, "saved_draft_states": saved_draft_states,
                    "active_sessions": active_sessions, "active_session_users": active_session_users,
                    "signups_by_day": signups_by_day,
                }),
            );
            out.insert(
                "survey".into(),
                json!({
                    "total": survey_total, "willing_total": willing_total, "willing_member": wm, "willing_guest": wg,
                    "not_willing_total": not_willing_total, "not_willing_member": nm, "not_willing_guest": ng,
                    "willing_pct": pct(willing_total, survey_total), "recent": recent_votes,
                }),
            );
            out.insert("feedback".into(), json!({"total": get_i64(&feedback, "total"), "today": get_i64(&feedback, "today")}));
            out.insert("billing".into(), Value::Object(billing));
            out.insert(
                "retention".into(),
                json!({
                    "today_dau": g("today_new") + g("today_returning"), "today_new": g("today_new"),
                    "today_returning": g("today_returning"), "total_tracked_clients": total_tracked,
                    "today_guest_clients": g("today_guest_clients"),
                    "returning_clients": g("returning_clients"),
                    "returning_pct": pct(g("returning_clients"), total_tracked),
                    "active_returning_7d": g("active_returning_7d"),
                    "active_returning_7d_pct": pct(g("active_returning_7d"), total_tracked),
                    "active_repeat_3plus_7d": g("active_repeat_3plus_7d"),
                    "active_returned_once_7d": g("active_returned_once_7d"),
                    "dormant_returning": g("dormant_returning"), "d1_eligible": g("d1_eligible"),
                    "d1_retained": g("d1_retained"), "d1_pct": pct(g("d1_retained"), g("d1_eligible")),
                    "daily_breakdown": daily_breakdown,
                }),
            );
            Ok(out)
        })
    }

    fn admin_billing_stats(
        &self,
        conn: &rusqlite::Connection,
        admin_set: &HashSet<String>,
        test_names_json: &str,
        now: i64,
    ) -> rusqlite::Result<Obj> {
        let pass_rows = all_obj(
            conn,
            "
                WITH paid_agg AS (
                    SELECT
                        user_id,
                        COUNT(*) AS paid_orders,
                        COALESCE(SUM(CASE WHEN currency = 'thb' THEN amount ELSE 0 END), 0) AS paid_amount_satang,
                        COALESCE(SUM(CASE WHEN currency = 'usd' THEN amount ELSE 0 END), 0) AS paid_amount_usd_cents,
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
                    COALESCE(po.paid_amount_usd_cents, 0) AS paid_amount_usd_cents,
                    po.last_paid_at,
                    bp.grant_source,
                    (
                        SELECT MAX(g.claimed_at) FROM pass_gifts g
                        WHERE g.user_id = bp.user_id AND g.kind = bp.grant_source
                    ) AS granted_at
                FROM billing_passes bp
                JOIN users u ON u.id = bp.user_id
                LEFT JOIN paid_agg po ON po.user_id = bp.user_id
                WHERE bp.expires_at > ? AND LOWER(u.username) NOT IN (SELECT value FROM json_each(?))
                ",
            rusqlite::params![now, test_names_json],
        )?;
        let total_promo_claims = all_obj(
            conn,
            "SELECT LOWER(u.username) AS uname FROM pass_gifts pc JOIN users u ON u.id = pc.user_id \
             WHERE pc.kind = 'promo' AND LOWER(u.username) NOT IN (SELECT value FROM json_each(?))",
            [test_names_json],
        )?
        .iter()
        .filter(|r| !admin_set.contains(&py_str(&r["uname"])))
        .count();
        let total_gift_claims = all_obj(
            conn,
            "SELECT LOWER(u.username) AS uname FROM pass_gifts pc JOIN users u ON u.id = pc.user_id \
             WHERE pc.kind = 'gift' AND pc.claimed_at IS NOT NULL AND LOWER(u.username) NOT IN (SELECT value FROM json_each(?))",
            [test_names_json],
        )?
        .iter()
        .filter(|r| !admin_set.contains(&py_str(&r["uname"])))
        .count();
        let (
            mut total_paid_orders,
            mut revenue_thb,
            mut revenue_usd,
            mut admin_orders,
            mut admin_revenue_thb,
            mut admin_revenue_usd,
        ) = (0, 0, 0, 0, 0, 0);
        for r in all_obj(
            conn,
            "
                SELECT o.amount, o.currency, LOWER(u.username) AS uname
                FROM billing_orders o
                JOIN users u ON u.id = o.user_id
                WHERE o.status = 'paid' AND LOWER(u.username) NOT IN (SELECT value FROM json_each(?))
                ",
            [test_names_json],
        )? {
            let amt = get_i64(&r, "amount");
            let is_usd = py_str(&r["currency"]) == "usd";
            if admin_set.contains(&py_str(&r["uname"])) {
                admin_orders += 1;
                if is_usd {
                    admin_revenue_usd += amt;
                } else {
                    admin_revenue_thb += amt;
                }
            } else {
                total_paid_orders += 1;
                if is_usd {
                    revenue_usd += amt;
                } else {
                    revenue_thb += amt;
                }
            }
        }
        let tiers =
            || -> IndexMap<String, i64> { ["pro", "duo", "business"].iter().map(|t| (t.to_string(), 0)).collect() };
        let (mut paid_by_tier, mut by_tier) = (tiers(), tiers());
        let (
            mut paid_users,
            mut promo_users,
            mut team_members,
            mut manual_users,
            mut gift_users,
            mut non_admin_total,
            mut admin_passes,
        ) = (0, 0, 0, 0, 0, 0, 0);
        let mut passes: Vec<Obj> = Vec::new();
        let mut pass_index: IndexMap<i64, usize> = IndexMap::new();
        let days_left = |exp: i64| days_left(exp, now);
        let fmt_opt = |ts: Option<i64>| ts.map_or(Value::Null, |t| th(t, "%Y-%m-%d %H:%M").into());
        for pr in &pass_rows {
            let uid = get_i64(pr, "user_id");
            let uname = py_str(&pr["username"]);
            let is_admin = admin_set.contains(&uname.to_lowercase());
            let tier = py_str(&pr["tier"]);
            let expires_at = get_i64(pr, "expires_at");
            let paid_until = get_i64(pr, "paid_until");
            let grant_source = pr["grant_source"].as_str();
            let last_paid = pr.get("last_paid_at").filter(|v| truthy(v)).and_then(Value::as_i64);
            let granted = pr.get("granted_at").filter(|v| truthy(v)).and_then(Value::as_i64);
            let source = crate::grants::pass_source(paid_until, grant_source, now);
            let (paid_days_left, bonus_days, bonus_source) =
                split_paid_bonus_days(expires_at, paid_until, grant_source, now);
            if is_admin {
                admin_passes += 1;
            } else {
                non_admin_total += 1;
                *by_tier.entry(tier.clone()).or_default() += 1;
                match source {
                    "paid" => {
                        paid_users += 1;
                        *paid_by_tier.entry(tier.clone()).or_default() += 1;
                    }
                    "promo_free" => promo_users += 1,
                    "gift" => gift_users += 1,
                    _ => manual_users += 1,
                }
            }
            let acquired = match source {
                "paid" => last_paid,
                _ => granted,
            };
            let item = json!({
                "user_id": uid, "username": uname, "display_name": py_str(&pr["display_name"]),
                "email": opt_str(pr, "email"), "tier": tier, "source": source, "is_admin": is_admin,
                "paid_orders": get_i64(pr, "paid_orders"),
                "paid_amount_thb": thb(get_i64(pr, "paid_amount_satang")),
                "paid_amount_usd": thb(get_i64(pr, "paid_amount_usd_cents")),
                "expires_at": expires_at, "expires_at_th": th(expires_at, "%Y-%m-%d %H:%M"),
                "days_left": days_left(expires_at),
                "paid_days_left": paid_days_left,
                "bonus_days": bonus_days,
                "bonus_source": bonus_source,
                "acquired_at": acquired,
                "acquired_at_th": fmt_opt(acquired.filter(|a| *a != 0)), "claimed_at_th": fmt_opt(granted.filter(|_| source != "paid")),
                "team_owner_username": null, "team_tier": null,
            });
            pass_index.insert(uid, passes.len());
            passes.push(item.as_object().cloned().unwrap_or_default());
        }
        for mr in all_obj(
            conn,
            concat!(
                "
                SELECT
                    tm.user_id,
                    tm.tier,
                    bp.expires_at,
                    bp.paid_until,
                    bp.grant_source,
                    u.username,
                    u.display_name,
                    u.email,
                    owner.username AS team_owner_username
                FROM ",
                team_seat_pass_join!(),
                "
                JOIN users u ON u.id = tm.user_id
                JOIN users owner ON owner.id = tm.owner_id
                WHERE bp.expires_at > ? AND LOWER(u.username) NOT IN (SELECT value FROM json_each(?))
                "
            ),
            rusqlite::params![now, test_names_json],
        )? {
            let uid = get_i64(&mr, "user_id");
            let uname = py_str(&mr["username"]);
            let is_admin = admin_set.contains(&uname.to_lowercase());
            let tier = py_str(&mr["tier"]);
            let expires_at = get_i64(&mr, "expires_at");
            let (paid_days_left, bonus_days, bonus_source) =
                split_paid_bonus_days(expires_at, get_i64(&mr, "paid_until"), mr["grant_source"].as_str(), now);
            let owner = py_str(&mr["team_owner_username"]);
            if let Some(&i) = pass_index.get(&uid) {
                let existing = &mut passes[i];
                if group_capacity(existing["tier"].as_str().unwrap_or("")).is_some() {
                    continue; // They run their own group, so the old seat gives them nothing.
                }
                existing.insert("team_owner_username".into(), owner.into());
                existing.insert("team_tier".into(), tier.into());
                continue;
            }
            if is_admin {
                admin_passes += 1;
            } else {
                team_members += 1;
                non_admin_total += 1;
                *by_tier.entry(tier.clone()).or_default() += 1;
            }
            let item = json!({
                "user_id": uid, "username": uname, "display_name": py_str(&mr["display_name"]),
                "email": opt_str(&mr, "email"), "tier": tier, "source": "team_member", "is_admin": is_admin,
                "paid_orders": 0, "paid_amount_thb": 0.0, "paid_amount_usd": 0.0, "expires_at": expires_at,
                "expires_at_th": th(expires_at, "%Y-%m-%d %H:%M"), "days_left": days_left(expires_at),
                "paid_days_left": paid_days_left,
                "bonus_days": bonus_days,
                "bonus_source": bonus_source,
                "acquired_at": null, "acquired_at_th": null, "claimed_at_th": null,
                "team_owner_username": owner, "team_tier": tier,
            });
            passes.push(item.as_object().cloned().unwrap_or_default());
        }
        let rank = |s: &str| match s {
            "paid" => 0,
            "team_member" => 1,
            "gift" => 2,
            "manual" => 3,
            "promo_free" => 4,
            _ => 5,
        };
        passes.sort_by_key(|p| {
            (
                i64::from(p["is_admin"] == Value::Bool(true)),
                rank(p["source"].as_str().unwrap_or("")),
                -p["acquired_at"].as_i64().unwrap_or(0),
                -get_i64(p, "expires_at"),
                get_i64(p, "user_id"),
            )
        });
        let recent_orders: Vec<Value> = all_obj(
            conn,
            "
                SELECT
                    o.id,
                    o.tier,
                    o.days,
                    o.amount,
                    o.currency,
                    o.payment_method,
                    o.status,
                    o.created_at,
                    o.paid_at,
                    u.username,
                    u.display_name
                FROM billing_orders o
                JOIN users u ON u.id = o.user_id
                WHERE LOWER(u.username) NOT IN (SELECT value FROM json_each(?))
                ORDER BY o.created_at DESC, o.id DESC
                LIMIT 50
                ",
            [test_names_json],
        )?
        .iter()
        .map(|r| {
            let uname = py_str(&r["username"]);
            let amount = get_i64(r, "amount");
            let currency = py_str(&r["currency"]);
            let is_usd = currency == "usd";
            json!({
                "id": py_str(&r["id"]), "username": uname, "display_name": py_str(&r["display_name"]),
                "tier": py_str(&r["tier"]), "days": get_i64(r, "days"),
                "amount": amount, "currency": currency, "payment_method": py_str(&r["payment_method"]),
                "amount_thb": if is_usd { 0.0 } else { thb(amount) },
                "amount_usd": if is_usd { thb(amount) } else { 0.0 },
                "status": py_str(&r["status"]), "is_admin": admin_set.contains(&uname.to_lowercase()),
                "created_at_th": th(get_i64(r, "created_at"), "%Y-%m-%d %H:%M"),
                "paid_at_th": fmt_opt(r.get("paid_at").filter(|v| truthy(v)).and_then(Value::as_i64)),
            })
        })
        .collect();
        let v = json!({
            "active_total": non_admin_total, "active_paid_users": paid_users, "active_promo_users": promo_users,
            "active_team_members": team_members, "active_manual_users": manual_users, "active_gift_users": gift_users,
            "active_paid_by_tier": paid_by_tier, "active_by_tier": by_tier,
            "total_promo_claims": total_promo_claims,
            "total_gift_claims": total_gift_claims,
            "total_paid_orders": total_paid_orders,
            "total_revenue_thb": thb(revenue_thb),
            "total_revenue_usd": thb(revenue_usd),
            "active_admin_passes": admin_passes, "admin_test_orders": admin_orders,
            "admin_test_revenue_thb": thb(admin_revenue_thb),
            "admin_test_revenue_usd": thb(admin_revenue_usd),
            "active_passes": passes.into_iter().map(Value::Object).collect::<Vec<_>>(),
            "recent_orders": recent_orders,
        });
        Ok(v.as_object().cloned().unwrap_or_default())
    }
}
