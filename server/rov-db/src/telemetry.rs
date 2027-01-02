//! Admin feedback list, daily/page visits, site events and predict telemetry.

use std::sync::LazyLock;

use chrono::{Duration, TimeZone};
use regex::Regex;
use rusqlite::{params, params_from_iter};
use serde_json::Value;

use crate::conn::Begin;
use crate::owner::{admin_names, load_owner_filter};
use crate::util::{Obj, all_obj, get_i64, one_obj, py_str, truthy};
use crate::{DbResult, PAGE_VISIT_RETENTION_DAYS, UserDatabase, thailand_tz};

static CLIENT_ID_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new("^[a-zA-Z0-9_-]{8,64}$").unwrap());

pub fn valid_predict_client_id(client_id: &str) -> Option<&str> {
    Some(crate::py_strip(client_id)).filter(|c| CLIENT_ID_RE.is_match(c))
}

/// Quota-only counters use the account or the server-validated guest identity.
pub(crate) fn predict_quota_actor(user_id: Option<i64>, client_id: Option<&str>) -> Option<String> {
    match user_id {
        Some(uid) => Some(format!("user:{uid}")),
        None => client_id.map(|cid| format!("client:{cid}")),
    }
}

const SITE_EVENT_SQL: &str = "
                INSERT INTO site_events_daily (event_date, metric_key, count)
                VALUES (?, ?, ?)
                ON CONFLICT(event_date, metric_key) DO UPDATE SET
                    count = site_events_daily.count + excluded.count
                ";

fn th_format(ts: i64, fmt: &str) -> String {
    thailand_tz().timestamp_opt(ts, 0).unwrap().format(fmt).to_string()
}

impl UserDatabase {
    /// Written user/guest feedback newest-first. `total` and `items` cover every entry; today, member and guest
    /// counts leave out the owner's own tests.
    pub fn get_admin_feedback(&self, limit: i64, admin_usernames: &[&str]) -> DbResult<Obj> {
        let safe_limit = limit.clamp(1, 500);
        self.ensure_schema()?;
        let now = self.now();
        let tz = thailand_tz();
        let now_dt = tz.timestamp_opt(now, 0).unwrap();
        let today_start =
            tz.from_local_datetime(&now_dt.date_naive().and_hms_opt(0, 0, 0).unwrap()).unwrap().timestamp();
        let (agg, rows) = self.read(|conn| {
            let owner = load_owner_filter(conn, admin_usernames.iter().copied())?;
            let agg = one_obj(
                conn,
                "
                SELECT
                    COUNT(*) AS total,
                    COALESCE(SUM(not_owner AND created_at >= ?), 0) AS today,
                    COALESCE(SUM(not_owner AND is_guest = 0), 0) AS member_total,
                    COALESCE(SUM(not_owner AND is_guest = 1), 0) AS guest_total
                FROM (
                    SELECT created_at, is_guest,
                           (user_id IS NULL OR user_id NOT IN (SELECT value FROM json_each(?)))
                           AND (client_id IS NULL OR client_id NOT IN (SELECT value FROM json_each(?))) AS not_owner
                    FROM user_feedback
                )
                ",
                params![today_start, owner.user_ids_json.as_str(), owner.client_ids_json.as_str()],
            )?
            .unwrap_or_default();
            let rows = all_obj(
                conn,
                "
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
                ",
                [safe_limit],
            )?;
            Ok((agg, rows))
        })?;
        let opt = |r: &Obj, k: &str| r.get(k).filter(|v| truthy(v)).map_or(Value::Null, |v| py_str(v).into());
        let items: Vec<Value> = rows
            .iter()
            .map(|r| {
                let mut m = Obj::new();
                m.insert("id".into(), get_i64(r, "id").into());
                m.insert("user_id".into(), r["user_id"].clone());
                m.insert("reply_count".into(), r["reply_count"].clone());
                m.insert("last_replied_at".into(), r["last_replied_at"].clone());
                m.insert("message".into(), py_str(&r["message"]).into());
                m.insert("is_guest".into(), truthy(&r["is_guest"]).into());
                for k in ["username", "display_name", "email", "client_id", "page_context"] {
                    m.insert(k.into(), opt(r, k));
                }
                m.insert("created_at_th".into(), th_format(get_i64(r, "created_at"), "%Y-%m-%d %H:%M:%S").into());
                Value::Object(m)
            })
            .collect();
        let mut out = Obj::new();
        out.insert("generated_at_th".into(), now_dt.format("%Y-%m-%d %H:%M:%S").to_string().into());
        for k in ["total", "today", "member_total", "guest_total"] {
            out.insert(k.into(), get_i64(&agg, k).into());
        }
        out.insert("items".into(), items.into());
        Ok(out)
    }

    /// Record at most one visit row per client_id per UTC+7 calendar day.
    pub fn record_daily_visit(
        &self,
        client_id: &str,
        user_id: Option<i64>,
        device_type: Option<&str>,
        visit_date_override: Option<&str>,
    ) -> DbResult<String> {
        self.ensure_schema()?;
        let now = self.now();
        let today = match visit_date_override.filter(|d| !d.is_empty()) {
            Some(d) => d.to_string(),
            None => th_format(now, "%Y-%m-%d"),
        };
        let device = device_type.filter(|d| *d == "mobile" || *d == "desktop");
        let _guard = self.write_lock();
        self.tx(Begin::Immediate, |conn| {
            let already = one_obj(
                conn,
                "SELECT device_type FROM daily_visits WHERE client_id = ? AND visit_date = ?",
                params![client_id, today],
            )?;
            let first = one_obj(
                conn,
                "SELECT MIN(visit_date) AS first_seen FROM daily_visits WHERE client_id = ?",
                [client_id],
            )?
            .and_then(|r| r.get("first_seen").filter(|v| truthy(v)).map(py_str));
            let first_seen = match first {
                Some(f) if f < today => f,
                _ => today.clone(),
            };
            conn.execute(
                "
                INSERT INTO daily_visits (client_id, visit_date, user_id, first_seen_date, created_at, device_type)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(client_id, visit_date) DO UPDATE SET
                    user_id = COALESCE(daily_visits.user_id, excluded.user_id),
                    first_seen_date = MIN(daily_visits.first_seen_date, excluded.first_seen_date),
                    device_type = COALESCE(daily_visits.device_type, excluded.device_type)
                ",
                params![client_id, today, user_id, first_seen, now, device],
            )?;
            if already.is_none_or(|a| a["device_type"].is_null())
                && let Some(d) = device
            {
                conn.execute(
                    "
                    INSERT INTO site_events_daily (event_date, metric_key, count)
                    VALUES (?, ?, 1)
                    ON CONFLICT(event_date, metric_key) DO UPDATE SET
                        count = site_events_daily.count + 1
                    ",
                    params![today, format!("device_{d}")],
                )?;
            }
            Ok(today.clone())
        })
    }

    /// Record at most one row per client_id, UTC+7 day, page and account; prune old rows once per day.
    pub fn record_page_visit(&self, client_id: &str, user_id: Option<i64>, page: &str) -> DbResult<String> {
        self.ensure_schema()?;
        let now_th = thailand_tz().timestamp_opt(self.now(), 0).unwrap();
        let today = now_th.format("%Y-%m-%d").to_string();
        let _guard = self.write_lock();
        self.deferred_tx(|conn| {
            conn.execute(
                "
                INSERT INTO page_visits_daily (client_id, visit_date, page, user_id, user_key)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(client_id, visit_date, page, user_key) DO NOTHING
                ",
                params![client_id, today, page, user_id, user_id.unwrap_or(0)],
            )?;
            let mut pruned = self.page_visits_pruned_on.lock().unwrap_or_else(|p| p.into_inner());
            if pruned.as_deref() != Some(today.as_str()) {
                let cutoff = (now_th - Duration::days(PAGE_VISIT_RETENTION_DAYS)).format("%Y-%m-%d").to_string();
                conn.execute("DELETE FROM page_visits_daily WHERE visit_date < ?", [cutoff])?;
                *pruned = Some(today.clone());
            }
            Ok(today.clone())
        })
    }

    /// Whether an admin account was ever signed in on this browser client (its activity is owner testing).
    pub fn client_used_by_admin(&self, client_id: &str, admin_usernames: &[&str]) -> DbResult<bool> {
        let admins = admin_names(admin_usernames.iter().copied());
        if admins.is_empty() || client_id.is_empty() {
            return Ok(false);
        }
        self.ensure_schema()?;
        let marks = vec!["?"; admins.len()].join(",");
        let mut p: Vec<String> = admins;
        p.push(client_id.into());
        p.push(client_id.into());
        self.deferred_tx(|conn| {
            let mut stmt = conn.prepare(&format!(
                "
                SELECT 1 FROM users u
                WHERE u.username IN ({marks})
                  AND (
                      EXISTS (SELECT 1 FROM daily_visits v WHERE v.client_id = ? AND v.user_id = u.id)
                      OR EXISTS (SELECT 1 FROM page_visits_daily p WHERE p.client_id = ? AND p.user_id = u.id)
                  )
                LIMIT 1
                "
            ))?;
            Ok(stmt.exists(params_from_iter(&p))?)
        })
    }

    /// Batch-increment daily site_events_daily counters (non-positive deltas are skipped).
    pub fn record_site_events(&self, events: &[(String, i64)]) -> DbResult<()> {
        let clean: Vec<&(String, i64)> = events.iter().filter(|(_, v)| *v > 0).collect();
        if clean.is_empty() {
            return Ok(());
        }
        self.ensure_schema()?;
        let today = th_format(self.now(), "%Y-%m-%d");
        let _guard = self.write_lock();
        self.deferred_tx(|conn| {
            for (key, delta) in &clean {
                conn.execute(SITE_EVENT_SQL, params![today, key, delta])?;
            }
            Ok(())
        })
    }

    /// Record member/guest prediction counts, latency histogram buckets, and per-client/user counters.
    pub fn record_predict_telemetry(
        &self,
        user_id: Option<i64>,
        client_id: Option<&str>,
        elapsed_ms: i64,
        practice: bool,
    ) -> DbResult<()> {
        self.record_predict_telemetry_checked(user_id, client_id, elapsed_ms, practice, false, true).map(|_| ())
    }

    /// Recheck and charge in one transaction. The caller serializes dedupe and guest IP accounting.
    pub fn record_predict_telemetry_checked(
        &self,
        user_id: Option<i64>,
        client_id: Option<&str>,
        elapsed_ms: i64,
        practice: bool,
        limited: bool,
        report_stats: bool,
    ) -> DbResult<Option<(crate::PredictQuota, bool)>> {
        self.ensure_schema()?;
        let now = self.now();
        let today = th_format(now, "%Y-%m-%d");
        let lat = elapsed_ms.max(0);
        let bucket = match lat {
            0..25 => "lat_lt_25ms",
            25..100 => "lat_25_100ms",
            100..500 => "lat_100_500ms",
            _ => "lat_gt_500ms",
        };
        let metric = if practice {
            "predict_practice"
        } else if user_id.is_some() {
            "predict_member"
        } else {
            "predict_guest"
        };
        let events = [(metric, 1), ("predict_lat_count", 1), ("predict_lat_sum_ms", lat), (bucket, 1)];
        let valid_cid = client_id.and_then(valid_predict_client_id);
        let _guard = self.write_lock();
        self.tx(Begin::Immediate, |conn| {
            if limited {
                let quota = Self::predict_quota_in(conn, user_id, client_id, practice, now)?;
                if quota.used >= quota.limit {
                    return Ok(Some((quota, false)));
                }
            }
            if report_stats {
                for (key, delta) in events {
                    conn.execute(SITE_EVENT_SQL, params![today, key, delta])?;
                }
            }
            if report_stats && let Some(uid) = user_id {
                conn.execute(
                    "
                    INSERT INTO user_usage_daily (user_id, usage_date, predict_count, practice_predict_count, last_seen_at)
                    VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT(user_id, usage_date) DO UPDATE SET
                        predict_count = user_usage_daily.predict_count + excluded.predict_count,
                        practice_predict_count = user_usage_daily.practice_predict_count + excluded.practice_predict_count,
                        last_seen_at = MAX(user_usage_daily.last_seen_at, excluded.last_seen_at)
                    ",
                    params![uid, today, i64::from(!practice), i64::from(practice), now],
                )?;
            } else if report_stats && !practice && let Some(cid) = valid_cid {
                conn.execute(
                    "
                    INSERT INTO daily_visits
                        (client_id, visit_date, user_id, first_seen_date, created_at, predict_count)
                    VALUES (
                        ?, ?, NULL,
                        COALESCE((SELECT MIN(visit_date) FROM daily_visits WHERE client_id = ?), ?),
                        ?, 1
                    )
                    ON CONFLICT(client_id, visit_date) DO UPDATE SET
                        predict_count = daily_visits.predict_count + 1
                    ",
                    params![cid, today, cid, today, now],
                )?;
            } else if limited && let Some(actor) = predict_quota_actor(user_id, client_id) {
                // Quota charges which do not belong in member or visit statistics (guest practice,
                // missing client ID and owner testing) are kept separately from those reports.
                conn.execute(
                    "INSERT INTO predict_quota_daily (actor, usage_date, predict_count, practice_predict_count)
                     VALUES (?, ?, ?, ?)
                     ON CONFLICT(actor, usage_date) DO UPDATE SET
                         predict_count = predict_quota_daily.predict_count + excluded.predict_count,
                         practice_predict_count = predict_quota_daily.practice_predict_count + excluded.practice_predict_count",
                    params![actor, today, i64::from(!practice), i64::from(practice)],
                )?;
            }
            if limited {
                Ok(Some((Self::predict_quota_in(conn, user_id, client_id, practice, now)?, true)))
            } else {
                Ok(None)
            }
        })
    }
}
