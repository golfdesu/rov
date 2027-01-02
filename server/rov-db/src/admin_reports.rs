//! Owner growth report, per-user usage and the users report.

use std::collections::{HashMap, HashSet};

use chrono::{Duration, NaiveDate, TimeZone};
use indexmap::IndexMap;
use rov_core::pyfloat::py_round;
use rusqlite::{params, params_from_iter};
use serde_json::{Value, json};

use crate::billing::quota_week;
use crate::owner::load_owner_filter;
use crate::util::{Obj, all_obj, days_left, get_i64, opt_str, py_str, th, truthy};
use crate::{
    ADMIN_GROWTH_PROMO_LIST_LIMIT, DbResult, USER_DAILY_PRACTICE_COMPLETE_CAP, USER_DAILY_RANK_GAME_CAP, UserDatabase,
    epoch_ms, group_capacity, safe_json_loads, thailand_tz,
};

const EVENT_KEYS: [&str; 8] = [
    "draft_started",
    "practice_started",
    "draft_completed_18",
    "practice_completed_18",
    "tab_plans",
    "tab_rank",
    "rank_hide_hero",
    "rank_game_started",
];

fn bkk_date(column: &str) -> String {
    format!("date({column}, 'unixepoch', '+7 hours')")
}

/// Format a stored epoch (seconds, or milliseconds when `is_ms`) in Bangkok time; None for zero or negative.
fn fmt_epoch(raw: i64, is_ms: bool) -> Option<String> {
    if raw <= 0 {
        return None;
    }
    let secs = if is_ms { raw.div_euclid(1000) } else { raw };
    thailand_tz().timestamp_opt(secs, 0).single().map(|d| d.format("%Y-%m-%d %H:%M:%S").to_string())
}

/// Daily, Draft vs AI and Ranked usage increments for one user (each must be positive to count).
#[derive(Clone, Copy, Debug, Default)]
pub struct UsageDelta {
    pub predict: i64,
    pub draft_save: i64,
    pub practice_complete: i64,
    pub rank_game: i64,
}

impl UserDatabase {
    /// Daily trend, member conversion funnel, expired-promo win-back list and Ranked usage, without the owner.
    pub fn get_admin_growth_report(&self, admin_usernames: &[&str], days: i64) -> DbResult<Obj> {
        self.ensure_schema()?;
        let days = days.max(1);
        let now = self.now();
        let tz = thailand_tz();
        let now_dt = tz.timestamp_opt(now, 0).unwrap();
        let dates: Vec<String> =
            (0..days).rev().map(|o| (now_dt - Duration::days(o)).format("%Y-%m-%d").to_string()).collect();
        let start_date = dates[0].clone();
        let start_naive = NaiveDate::parse_from_str(&start_date, "%Y-%m-%d").unwrap().and_hms_opt(0, 0, 0).unwrap();
        let start_ts = tz.from_local_datetime(&start_naive).unwrap().timestamp();
        let week_start = if dates.len() >= 7 { dates[dates.len() - 7].clone() } else { start_date.clone() };
        self.read(|conn| {
            let owner = load_owner_filter(conn, admin_usernames.iter().copied())?;
            let (admin_ids, admin_clients) = (owner.user_ids, owner.client_ids);
            let not_admin = |v: &Value| v.as_i64().is_none_or(|id| !admin_ids.contains(&id));

            let mut visits: IndexMap<&str, (i64, i64)> = dates.iter().map(|d| (d.as_str(), (0, 0))).collect();
            let mut visitor_clients: HashSet<String> = HashSet::new();
            for r in all_obj(
                conn,
                "SELECT visit_date, client_id, first_seen_date FROM daily_visits WHERE visit_date >= ?",
                [&start_date],
            )? {
                let client = py_str(&r["client_id"]);
                let date = py_str(&r["visit_date"]);
                let Some(bucket) = visits.get_mut(date.as_str()) else { continue };
                if admin_clients.contains(&client) {
                    continue;
                }
                visitor_clients.insert(client);
                bucket.0 += 1;
                if r["first_seen_date"] == r["visit_date"] {
                    bucket.1 += 1;
                }
            }
            let mut signups: HashMap<String, i64> = HashMap::new();
            for r in all_obj(
                conn,
                &format!("SELECT {} AS d, id FROM users WHERE created_at >= ?", bkk_date("created_at")),
                [start_ts],
            )? {
                if not_admin(&r["id"]) {
                    *signups.entry(py_str(&r["d"])).or_default() += 1;
                }
            }
            let mut events: HashMap<String, HashMap<&str, i64>> =
                dates.iter().map(|d| (d.clone(), EVENT_KEYS.iter().map(|k| (*k, 0)).collect())).collect();
            let marks = vec!["?"; EVENT_KEYS.len()].join(",");
            let mut p: Vec<String> = vec![start_date.clone()];
            p.extend(EVENT_KEYS.iter().map(|k| k.to_string()));
            let mut stmt = conn.prepare(&format!(
                "
                SELECT event_date, metric_key, count FROM site_events_daily
                WHERE event_date >= ? AND metric_key IN ({marks})
                "
            ))?;
            let rows: Vec<Obj> = stmt.query_map(params_from_iter(&p), crate::util::row_obj)?.collect::<Result<_, _>>()?;
            for r in rows {
                if let Some(day) = events.get_mut(&py_str(&r["event_date"]))
                    && let Some(key) = EVENT_KEYS.iter().find(|k| **k == py_str(&r["metric_key"]))
                {
                    day.insert(key, get_i64(&r, "count"));
                }
            }
            let mut orders_created: HashMap<String, i64> = HashMap::new();
            let mut orders_paid: HashMap<String, i64> = HashMap::new();
            let mut revenue_satang: IndexMap<String, i64> = IndexMap::new();
            let mut revenue_usd_cents: IndexMap<String, i64> = IndexMap::new();
            let (mut checkout_users, mut paid_users) = (HashSet::new(), HashSet::new());
            for r in all_obj(
                conn,
                &format!(
                    "
                SELECT user_id, status, amount, currency,
                       {} AS created_d,
                       CASE WHEN paid_at IS NOT NULL THEN {} END AS paid_d,
                       created_at, paid_at
                FROM billing_orders WHERE created_at >= ? OR paid_at >= ?
                ",
                    bkk_date("created_at"),
                    bkk_date("paid_at")
                ),
                params![start_ts, start_ts],
            )? {
                if !not_admin(&r["user_id"]) {
                    continue;
                }
                let uid = get_i64(&r, "user_id");
                let checkout_in_window = get_i64(&r, "created_at") >= start_ts;
                if checkout_in_window {
                    *orders_created.entry(py_str(&r["created_d"])).or_default() += 1;
                    checkout_users.insert(uid);
                }
                if py_str(&r["status"]) == "paid" && truthy(&r["paid_at"]) && get_i64(&r, "paid_at") >= start_ts {
                    let d = py_str(&r["paid_d"]);
                    *orders_paid.entry(d.clone()).or_default() += 1;
                    if py_str(&r["currency"]) == "usd" {
                        *revenue_usd_cents.entry(d).or_default() += get_i64(&r, "amount");
                    } else {
                        *revenue_satang.entry(d).or_default() += get_i64(&r, "amount");
                    }
                    if checkout_in_window {
                        paid_users.insert(uid);
                    }
                }
            }
            let ev = |d: &str, k: &str| events[d][k];
            let trend: Vec<Obj> = dates
                .iter()
                .map(|d| {
                    let (dau, new) = visits[d.as_str()];
                    json!({
                        "date": d, "dau": dau, "new_clients": new, "returning_clients": (dau - new).max(0),
                        "signups": signups.get(d).copied().unwrap_or(0),
                        "sessions_started": ev(d, "draft_started") + ev(d, "practice_started"),
                        "games_completed": ev(d, "draft_completed_18") + ev(d, "practice_completed_18"),
                        "plans_views": ev(d, "tab_plans"), "rank_opens": ev(d, "tab_rank"),
                        "rank_games": ev(d, "rank_game_started"),
                        "orders_created": orders_created.get(d).copied().unwrap_or(0),
                        "orders_paid": orders_paid.get(d).copied().unwrap_or(0),
                        "revenue_thb": py_round(revenue_satang.get(d).copied().unwrap_or(0) as f64 / 100.0, 2),
                        "revenue_usd": py_round(revenue_usd_cents.get(d).copied().unwrap_or(0) as f64 / 100.0, 2),
                    })
                    .as_object()
                    .cloned()
                    .unwrap_or_default()
                })
                .collect();
            let active_members: HashSet<i64> = all_obj(
                conn,
                "
                    SELECT user_id FROM daily_visits WHERE visit_date >= ? AND user_id IS NOT NULL
                    UNION
                    SELECT user_id FROM user_usage_daily WHERE usage_date >= ?
                    ",
                params![start_date, start_date],
            )?
            .iter()
            .filter(|r| not_admin(&r["user_id"]))
            .map(|r| get_i64(r, "user_id"))
            .collect();
            let sum_t = |k: &str| trend.iter().map(|t| get_i64(t, k)).sum::<i64>();
            let funnel = json!({
                "window_days": days, "visitor_clients": visitor_clients.len(), "active_members": active_members.len(),
                "checkout_users": checkout_users.len(), "paid_users": paid_users.len(),
                // round(sum(...), 2) of no payments is the int 0.
                "revenue_thb": if revenue_satang.is_empty() {
                    json!(0)
                } else {
                    json!(py_round(revenue_satang.values().copied().sum::<i64>() as f64 / 100.0, 2))
                },
                "revenue_usd": if revenue_usd_cents.is_empty() {
                    json!(0)
                } else {
                    json!(py_round(revenue_usd_cents.values().copied().sum::<i64>() as f64 / 100.0, 2))
                },
                "plans_views": sum_t("plans_views"), "games_completed": sum_t("games_completed"),
            });

            let last_active: HashMap<i64, String> = all_obj(
                conn,
                "
                SELECT user_id, MAX(d) AS last_d FROM (
                    SELECT user_id, visit_date AS d FROM daily_visits WHERE user_id IS NOT NULL
                    UNION ALL
                    SELECT user_id, usage_date AS d FROM user_usage_daily
                ) GROUP BY user_id
                ",
                [],
            )?
            .iter()
            .map(|r| (get_i64(r, "user_id"), py_str(&r["last_d"])))
            .collect();
            let last_paid: HashMap<i64, i64> = all_obj(
                conn,
                "SELECT user_id, MAX(paid_at) AS paid_at FROM billing_orders WHERE status = 'paid' GROUP BY user_id",
                [],
            )?
            .iter()
            .map(|r| (get_i64(r, "user_id"), get_i64(r, "paid_at")))
            .collect();
            let active_pass: HashSet<i64> = all_obj(
                conn,
                concat!("
                    SELECT user_id FROM billing_passes WHERE expires_at > ?
                    UNION
                    SELECT tm.user_id FROM ", team_seat_pass_join!(), " WHERE bp.expires_at > ?
                    "),
                params![now, now],
            )?
            .iter()
            .map(|r| get_i64(r, "user_id"))
            .collect();
            // Promo messages the owner sent by hand; automatic reminders have no sender.
            // `created_at` is ISO 8601 UTC text, so MAX() on it is the latest message.
            let promo_sent: HashMap<i64, (i64, Option<i64>)> = all_obj(
                conn,
                "
                SELECT target_user_id, COUNT(*) AS n, MAX(created_at) AS last_at FROM inbox_messages
                WHERE category = 'promo' AND created_by_user_id IS NOT NULL AND target_user_id IS NOT NULL
                GROUP BY target_user_id
                ",
                [],
            )?
            .iter()
            .map(|r| {
                let last = chrono::DateTime::parse_from_rfc3339(&py_str(&r["last_at"])).ok().map(|t| t.timestamp());
                (get_i64(r, "target_user_id"), (get_i64(r, "n"), last))
            })
            .collect();
            let today = now_dt.date_naive();
            let mut expired: Vec<Obj> = Vec::new();
            for r in all_obj(
                conn,
                "
                SELECT pc.user_id, pc.campaign_key AS promo_key, pc.claimed_at, u.username, u.display_name
                FROM pass_gifts pc JOIN users u ON u.id = pc.user_id
                WHERE pc.kind = 'promo' AND pc.campaign_key LIKE 'free_pro_%'
                ",
                [],
            )? {
                let uid = get_i64(&r, "user_id");
                let key = py_str(&r["promo_key"]);
                let suffix = key.strip_prefix("free_pro_").unwrap_or(&key);
                let Some(end) = (!suffix.is_empty() && suffix.chars().all(|c| c.is_ascii_digit()))
                    .then(|| suffix.parse::<i64>().ok())
                    .flatten()
                else {
                    continue;
                };
                if end > now || !not_admin(&r["user_id"]) {
                    continue;
                }
                let expired_on = th(end, "%Y-%m-%d");
                let last_d = last_active.get(&uid);
                let days_since = last_d
                    .and_then(|d| NaiveDate::parse_from_str(d, "%Y-%m-%d").ok())
                    .map(|d| (today - d).num_days());
                let claimed = get_i64(&r, "claimed_at");
                let sent = promo_sent.get(&uid);
                let item = json!({
                    "user_id": uid, "username": py_str(&r["username"]), "display_name": py_str(&r["display_name"]),
                    "claimed_at_th": th(claimed, "%Y-%m-%d"), "expired_at_th": expired_on,
                    "last_active_date": last_d, "days_since_active": days_since,
                    "returned_after_expiry": last_d.is_some_and(|d| !d.is_empty() && *d >= expired_on),
                    // Only a payment made after taking the free pass is a conversion.
                    "paid": last_paid.get(&uid).copied().unwrap_or(0) >= claimed,
                    "has_active_pass": active_pass.contains(&uid),
                    "promo_messages": sent.map_or(0, |s| s.0),
                    "last_promo_message_th": sent.and_then(|s| s.1).map(|ts| th(ts, "%Y-%m-%d")),
                });
                expired.push(item.as_object().cloned().unwrap_or_default());
            }
            let flag = |u: &Obj, k: &str| u[k] == Value::Bool(true);
            let since = |u: &Obj| u["days_since_active"].as_i64();
            expired.sort_by_key(|u| (flag(u, "paid") || flag(u, "has_active_pass"), since(u).is_none(), since(u).unwrap_or(0)));
            let count = |f: &dyn Fn(&Obj) -> bool| expired.iter().filter(|u| f(u)).count();
            let promo_expired = json!({
                "total": expired.len(),
                "returned_after_expiry": count(&|u| flag(u, "returned_after_expiry")),
                "active_7d": count(&|u| since(u).is_some_and(|d| d < 7)),
                "converted_paid": count(&|u| flag(u, "paid")),
                "win_back_targets": count(&|u| !flag(u, "paid") && !flag(u, "has_active_pass") && since(u).is_some_and(|d| d < 7)),
                "win_back_not_messaged": count(&|u| {
                    !flag(u, "paid") && !flag(u, "has_active_pass") && since(u).is_some_and(|d| d < 7)
                        && u["promo_messages"].as_i64() == Some(0)
                }),
                "users": expired.iter().take(ADMIN_GROWTH_PROMO_LIST_LIMIT as usize).cloned().map(Value::Object).collect::<Vec<_>>(),
            });

            let mut page_usage: IndexMap<String, (HashSet<String>, HashSet<i64>)> = IndexMap::new();
            for r in all_obj(conn, "SELECT page, client_id, user_id FROM page_visits_daily WHERE visit_date >= ?", [&week_start])? {
                let client = py_str(&r["client_id"]);
                if !not_admin(&r["user_id"]) || admin_clients.contains(&client) {
                    continue;
                }
                let bucket = page_usage.entry(py_str(&r["page"])).or_default();
                bucket.0.insert(client);
                if let Some(uid) = r["user_id"].as_i64() {
                    bucket.1.insert(uid);
                }
            }
            let tracked_since: Option<String> = conn.query_row("SELECT MIN(visit_date) FROM page_visits_daily", [], |r| r.get(0))?;
            let mut pages: Vec<(String, usize, usize)> =
                page_usage.into_iter().map(|(p, (c, m))| (p, c.len(), m.len())).collect();
            pages.sort_by_key(|(_, c, _)| std::cmp::Reverse(*c));
            let pages_7d = json!({
                "tracked_since": tracked_since,
                "pages": pages.iter().map(|(p, c, m)| json!({"page": p, "clients": c, "members": m})).collect::<Vec<_>>(),
            });

            let week_ms = (now - 7 * 86400) * 1000; // user_ranked_pools.updated_at is in ms (seconds before f271728)
            let pools: Vec<Obj> = all_obj(conn, "SELECT user_id, lanes_json, updated_at FROM user_ranked_pools", [])?
                .into_iter()
                .filter(|r| {
                    not_admin(&r["user_id"])
                        && safe_json_loads(&py_str(&r["lanes_json"]))
                            .unwrap_or_default()
                            .values()
                            .any(|v| v.as_array().is_some_and(|a| !a.is_empty()))
                })
                .collect();
            let window_sum = |k: &str, recent: bool| {
                dates.iter().filter(|d| !recent || **d >= week_start).map(|d| ev(d, k)).sum::<i64>()
            };
            let ranked = json!({
                "pool_users": pools.len(),
                "pool_users_updated_7d": pools.iter().filter(|r| epoch_ms(get_i64(r, "updated_at")) >= week_ms).count(),
                "opens_7d": window_sum("tab_rank", true), "opens_window": window_sum("tab_rank", false),
                "hide_hero_7d": window_sum("rank_hide_hero", true), "games_7d": window_sum("rank_game_started", true),
            });
            let out = json!({
                "generated_at_th": now_dt.format("%Y-%m-%d %H:%M:%S").to_string(),
                "trend": trend.into_iter().map(Value::Object).collect::<Vec<_>>(),
                "funnel": funnel, "promo_expired": promo_expired, "ranked": ranked, "pages_7d": pages_7d,
            });
            Ok(out.as_object().cloned().unwrap_or_default())
        })
    }

    /// Increment daily AI prediction, draft save, Draft vs AI completion and Ranked game counters for a user.
    pub fn record_user_usage(&self, user_id: i64, delta: UsageDelta) -> DbResult<()> {
        if delta.predict <= 0 && delta.draft_save <= 0 && delta.practice_complete <= 0 && delta.rank_game <= 0 {
            return Ok(());
        }
        self.ensure_schema()?;
        let now = self.now();
        let today = th(now, "%Y-%m-%d");
        let _guard = self.write_lock();
        self.deferred_tx(|conn| {
            conn.execute(
                "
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
                ",
                params![
                    user_id,
                    today,
                    delta.predict.max(0),
                    delta.draft_save.max(0),
                    delta.practice_complete.clamp(0, USER_DAILY_PRACTICE_COMPLETE_CAP),
                    delta.rank_game.clamp(0, USER_DAILY_RANK_GAME_CAP),
                    now,
                    USER_DAILY_PRACTICE_COMPLETE_CAP,
                    USER_DAILY_RANK_GAME_CAP,
                ],
            )?;
            Ok(())
        })
    }

    /// Per-user activity leaderboard and the top returning guest clients.
    pub fn get_admin_users_report(&self) -> DbResult<Obj> {
        self.get_admin_users_report_window(None, None)
    }

    /// Per-user activity leaderboard, optionally scoped to an inclusive Bangkok date window (`YYYY-MM-DD`).
    pub fn get_admin_users_report_window(&self, from_date: Option<&str>, to_date: Option<&str>) -> DbResult<Obj> {
        self.ensure_schema()?;
        let now = self.now();
        let (week_start, _) = quota_week(now);
        let now_dt = thailand_tz().timestamp_opt(now, 0).unwrap();
        let windowed = i64::from(from_date.is_some() || to_date.is_some());
        let (rows, guests) = self.deferred_tx(|conn| {
            let rows = all_obj(conn, USERS_REPORT_SQL, params![from_date, to_date, windowed, week_start, now])?;
            let guests = all_obj(
                conn,
                "
                SELECT
                    client_id,
                    COUNT(*) AS active_days,
                    MIN(visit_date) AS first_visit,
                    MAX(visit_date) AS last_visit,
                    COALESCE(SUM(predict_count), 0) AS predict_calls,
                    MAX(device_type) AS device_type
                FROM daily_visits
                WHERE user_id IS NULL
                  AND (?1 IS NULL OR visit_date >= ?1)
                  AND (?2 IS NULL OR visit_date <= ?2)
                GROUP BY client_id
                ORDER BY active_days DESC, predict_calls DESC, last_visit DESC
                LIMIT 50
                ",
                params![from_date, to_date],
            )?;
            Ok((rows, guests))
        })?;
        let days_left = |exp: i64| days_left(exp, now);
        let users: Vec<Value> = rows
            .iter()
            .map(|r| {
                let provider = if truthy(&r["oauth_provider"]) {
                    py_str(&r["oauth_provider"])
                } else if truthy(&r["google_sub"]) {
                    "google".into()
                } else {
                    "password".into()
                };
                let survey = r["survey_choice"].as_str().filter(|c| *c == "willing" || *c == "not_willing");
                let mut pass_tier = r.get("pass_tier").filter(|v| truthy(v)).map(py_str);
                let pass_expires = r.get("pass_expires_at").filter(|v| truthy(v)).and_then(Value::as_i64);
                let team_owner = r.get("team_owner_username").filter(|v| truthy(v)).map(py_str);
                let own_group = pass_tier.as_deref().is_some_and(|t| group_capacity(t).is_some());
                let (source, expires_th, left, owner) = if truthy(&r["team_tier"]) && truthy(&r["team_expires_at"]) && !own_group {
                    // Their own group pass wins over a seat in another group (same rule as billing::active_team, ORDER BY is_owner DESC).
                    let exp = get_i64(r, "team_expires_at");
                    pass_tier = Some(py_str(&r["team_tier"]));
                    (Some("team_member"), Some(th(exp, "%Y-%m-%d %H:%M")), Some(days_left(exp)), team_owner.clone())
                } else if let (Some(_), Some(exp)) = (&pass_tier, pass_expires) {
                    let source = crate::grants::pass_source(get_i64(r, "paid_until"), r["grant_source"].as_str(), now);
                    (Some(source), Some(th(exp, "%Y-%m-%d %H:%M")), Some(days_left(exp)), if own_group { None } else { team_owner.clone() })
                } else {
                    (None, None, None, None)
                };
                json!({
                    "id": get_i64(r, "id"), "username": py_str(&r["username"]), "display_name": py_str(&r["display_name"]),
                    "email": opt_str(r, "email"), "auth_provider": provider,
                    "created_at_th": fmt_epoch(get_i64(r, "created_at"), false).unwrap_or_default(),
                    "active_days": get_i64(r, "active_days"), "first_visit": opt_str(r, "first_visit"),
                    "last_visit": opt_str(r, "last_visit"), "saved_series_games": get_i64(r, "saved_series_games"),
                    "draft_step_index": get_i64(r, "draft_step_index"),
                    "last_draft_save_th": fmt_epoch(get_i64(r, "draft_updated_at"), true),
                    "practice_games": get_i64(r, "practice_games"), "practice_weekly_used": get_i64(r, "practice_weekly_used"),
                    "game_plan_weekly_used": get_i64(r, "game_plan_weekly_used"),
                    "predict_weekly_used": get_i64(r, "predict_weekly_used"),
                    "rank_games": get_i64(r, "rank_games"),
                    "last_practice_save_th": fmt_epoch(get_i64(r, "practice_updated_at"), true),
                    "predict_calls": get_i64(r, "predict_calls"), "draft_save_calls": get_i64(r, "draft_save_calls"),
                    "active_sessions": get_i64(r, "active_sessions"), "survey_choice": survey, "pass_tier": pass_tier,
                    "pass_source": source, "pass_expires_at_th": expires_th, "pass_days_left": left, "pass_team_owner": owner,
                })
            })
            .collect();
        let guests: Vec<Value> = guests
            .iter()
            .map(|g| {
                json!({
                    "client_id": py_str(&g["client_id"]), "active_days": get_i64(g, "active_days"),
                    "first_visit": opt_str(g, "first_visit"), "last_visit": opt_str(g, "last_visit"),
                    "predict_calls": get_i64(g, "predict_calls"), "device_type": opt_str(g, "device_type"),
                })
            })
            .collect();
        let out = json!({
            "generated_at_th": now_dt.format("%Y-%m-%d %H:%M:%S").to_string(),
            "total_users": users.len(), "users": users, "top_guest_clients": guests,
        });
        Ok(out.as_object().cloned().unwrap_or_default())
    }
}

const USERS_REPORT_SQL: &str = concat!(
    r#"
                WITH visit_agg AS (
                    SELECT
                        user_id,
                        COUNT(DISTINCT visit_date) AS active_days,
                        MIN(visit_date) AS first_visit,
                        MAX(visit_date) AS last_visit
                    FROM daily_visits
                    WHERE user_id IS NOT NULL
                      AND (?1 IS NULL OR visit_date >= ?1)
                      AND (?2 IS NULL OR visit_date <= ?2)
                    GROUP BY user_id
                ),
                usage_agg AS (
                    SELECT
                        user_id,
                        COALESCE(SUM(CASE WHEN (?1 IS NULL OR usage_date >= ?1) AND (?2 IS NULL OR usage_date <= ?2) THEN predict_count ELSE 0 END), 0) AS predict_calls,
                        COALESCE(SUM(CASE WHEN (?1 IS NULL OR usage_date >= ?1) AND (?2 IS NULL OR usage_date <= ?2) THEN draft_save_count ELSE 0 END), 0) AS draft_save_calls,
                        COALESCE(SUM(CASE WHEN (?1 IS NULL OR usage_date >= ?1) AND (?2 IS NULL OR usage_date <= ?2) THEN practice_complete_count ELSE 0 END), 0) AS practice_completed,
                        COALESCE(SUM(CASE WHEN usage_date >= ?4 THEN practice_quota_count ELSE 0 END), 0) AS practice_weekly_used,
                        COALESCE(SUM(CASE WHEN usage_date >= ?4 THEN predict_count + practice_predict_count ELSE 0 END), 0) AS predict_weekly_used,
                        COALESCE(SUM(CASE WHEN (?1 IS NULL OR usage_date >= ?1) AND (?2 IS NULL OR usage_date <= ?2) THEN rank_game_count ELSE 0 END), 0) AS rank_games
                    FROM user_usage_daily
                    GROUP BY user_id
                ),
                game_plan_agg AS (
                    SELECT user_id, COUNT(*) AS game_plan_weekly_used
                    FROM game_plan_quota
                    WHERE week_start = ?4
                    GROUP BY user_id
                ),
                session_agg AS (
                    SELECT
                        user_id,
                        COUNT(*) AS active_sessions
                    FROM auth_sessions
                    WHERE expires_at > ?5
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
                    FROM "#,
    team_seat_pass_join!(),
    r#"
                    JOIN users owner ON owner.id = tm.owner_id
                    WHERE bp.expires_at > ?5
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
                        -- legacy synced history (frozen 2026-12-07) + per-user completion counter; windowed mode counts completions in range only.
                        CASE
                            WHEN ?3 != 0 THEN COALESCE(ua.practice_completed, 0)
                            ELSE COALESCE(json_array_length(json_extract(ph.payload_json, '$.entries')), 0)
                                + COALESCE(ua.practice_completed, 0)
                        END AS practice_games,
                        COALESCE(ua.practice_weekly_used, 0) AS practice_weekly_used,
                        COALESCE(gpa.game_plan_weekly_used, 0) AS game_plan_weekly_used,
                        COALESCE(ua.predict_weekly_used, 0) AS predict_weekly_used,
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
                        bp.grant_source,
                        tma.team_tier AS team_tier,
                        tma.team_expires_at AS team_expires_at,
                        tma.team_owner_username AS team_owner_username
                    FROM users u
                    LEFT JOIN visit_agg va ON va.user_id = u.id
                    LEFT JOIN usage_agg ua ON ua.user_id = u.id
                    LEFT JOIN game_plan_agg gpa ON gpa.user_id = u.id
                    LEFT JOIN session_agg sa ON sa.user_id = u.id
                    LEFT JOIN oauth_agg oa ON oa.user_id = u.id
                    LEFT JOIN user_draft_states ds ON ds.user_id = u.id
                    LEFT JOIN user_practice_histories ph ON ph.user_id = u.id
                    LEFT JOIN pricing_survey_responses ps ON ps.user_id = u.id
                    LEFT JOIN billing_passes bp ON bp.user_id = u.id AND bp.expires_at > ?5
                    LEFT JOIN paid_agg po ON po.user_id = u.id
                    LEFT JOIN team_mem_agg tma ON tma.user_id = u.id
                )
                SELECT *
                FROM user_rows
                WHERE ?3 = 0
                   OR active_days > 0
                   OR predict_calls > 0
                   OR draft_save_calls > 0
                   OR practice_games > 0
                   OR rank_games > 0
                ORDER BY
                    active_days DESC,
                    (saved_series_games + practice_games) DESC,
                    predict_calls DESC,
                    id DESC
                "#
);
