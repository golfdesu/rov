//! Pricing survey, user feedback, inbox messages, pass reminders and coach brief quota (port of `userdb/inbox.py`).

use chrono::{Datelike, Duration, TimeZone, Utc};
use rusqlite::{Connection, named_params, params};
use serde_json::Value;

use crate::conn::Begin;
use crate::util::{Obj, all_obj, exists, get_i64, get_str, one_obj, scalar_i64};
use crate::{
    COACH_BRIEF_CACHE_PRUNE_INTERVAL_SECONDS, COACH_BRIEF_CACHE_TTL_SECONDS, COACH_BRIEF_COOLDOWN_SECONDS,
    COACH_BRIEF_LEASE_SECONDS, DbResult, INBOX_CATEGORIES, INBOX_LIMIT, PASS_REMINDER_SECONDS, UserDatabase,
    coach_brief_quota_window, normalize_username, parse_py_isoformat, pass_tier_name, price_satang, py_isoformat_utc,
    py_strip, thailand_tz, value_err,
};

const THAI_MONTHS: [&str; 12] =
    ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
/// Below this, the reminder leaves the Ranked count out: a small number is no reason to renew.
const REMINDER_MIN_RANK_GAMES: i64 = 3;

/// Inbox rows this user can see (`db._VISIBLE_INBOX`).
pub(crate) const VISIBLE_INBOX: &str = r#"
    WITH broadcasts AS (
        SELECT * FROM inbox_messages WHERE target_user_id IS NULL
        ORDER BY created_at DESC, id DESC LIMIT :limit
    ), personal AS (
        SELECT m.* FROM inbox_messages m
        WHERE m.target_user_id = :user_id
        AND (
            m.dedupe_key IS NULL OR m.category <> 'direct' OR m.dedupe_key NOT GLOB 'team_invite:*'
            OR EXISTS (
                SELECT 1 FROM billing_passes b
                WHERE b.user_id = CAST(substr(m.dedupe_key, length('team_invite:') + 1) AS INTEGER)
                  AND b.expires_at > :now
                AND (
                    EXISTS (
                        SELECT 1 FROM team_invites i
                        WHERE i.owner_id = b.user_id AND i.user_id = :user_id
                          AND i.tier = b.tier AND i.expires_at > :now
                    )
                    OR EXISTS (
                        SELECT 1 FROM team_memberships t
                        WHERE t.user_id = :user_id AND t.owner_id = b.user_id AND t.tier = b.tier
                    )
                )
                AND m.id = (
                    SELECT latest.id FROM inbox_messages latest
                    WHERE latest.target_user_id = :user_id AND latest.category = 'direct'
                      AND latest.dedupe_key GLOB 'team_invite:' || b.user_id || ':' || :user_id || ':*'
                    ORDER BY latest.created_at DESC, latest.id DESC LIMIT 1
                )
            )
        )
        ORDER BY created_at DESC, id DESC LIMIT :limit
    ), visible AS (
        SELECT * FROM broadcasts UNION ALL SELECT * FROM personal
        ORDER BY created_at DESC, id DESC LIMIT :limit
    )
"#;

/// (title, body) of an inbox message.
type TitleBody = (String, String);

/// Outcome of a coach brief request: whether to call the provider, and the user's remaining quota.
#[derive(Clone, Debug, PartialEq)]
pub struct CoachBriefAdmission {
    /// reserved, cached, in_progress, cooldown, user_limit or global_limit.
    pub status: &'static str,
    pub remaining: i64,
    pub reset_at: i64,
    pub retry_after: Option<i64>,
    pub brief_json: Option<String>,
    pub reserved_at: Option<i64>,
}

impl CoachBriefAdmission {
    fn new(status: &'static str, remaining: i64, reset_at: i64) -> Self {
        Self { status, remaining, reset_at, retry_after: None, brief_json: None, reserved_at: None }
    }
}

/// Python `s.strip()[:n]`, or None when blank.
fn clip(s: Option<&str>, n: usize) -> Option<String> {
    s.map(py_strip).filter(|s| !s.is_empty()).map(|s| s.chars().take(n).collect())
}

impl UserDatabase {
    pub fn get_pricing_survey_choice(&self, user_id: i64) -> DbResult<Option<String>> {
        self.ensure_schema()?;
        self.tx(Begin::Deferred, |conn| Ok(Self::survey_choice(conn, user_id)?))
    }

    pub fn record_pricing_survey(&self, user_id: Option<i64>, client_id: Option<&str>, choice: &str) -> DbResult<()> {
        if choice != "willing" && choice != "not_willing" {
            return value_err("Invalid survey choice");
        }
        let mut client = clip(client_id, 64);
        let now = self.now();
        self.ensure_schema()?;
        let _guard = self.write_lock();
        self.tx(Begin::Immediate, |conn| {
            if let Some(uid) = user_id {
                if let Some(row) = one_obj(conn, "SELECT id FROM pricing_survey_responses WHERE user_id = ?", [uid])? {
                    conn.execute(
                        "UPDATE pricing_survey_responses SET choice = ?, updated_at = ? WHERE id = ?",
                        params![choice, now, get_i64(&row, "id")],
                    )?;
                    return Ok(());
                }
                if let Some(cid) = &client
                    && let Some(row) =
                        one_obj(conn, "SELECT id, user_id FROM pricing_survey_responses WHERE client_id = ?", [cid])?
                {
                    if row["user_id"].is_null() {
                        conn.execute(
                            "
                                UPDATE pricing_survey_responses
                                SET user_id = ?, choice = ?, is_guest = 0, updated_at = ?
                                WHERE id = ?
                                ",
                            params![uid, choice, now, get_i64(&row, "id")],
                        )?;
                        return Ok(());
                    }
                    // Another account already claimed this browser client_id; store this user independently.
                    client = None;
                }
                conn.execute(
                    "
                    INSERT INTO pricing_survey_responses
                        (user_id, client_id, choice, is_guest, created_at, updated_at)
                    VALUES (?, ?, ?, 0, ?, ?)
                    ",
                    params![uid, client, choice, now, now],
                )?;
                return Ok(());
            }
            if let Some(cid) = &client
                && let Some(row) = one_obj(conn, "SELECT id FROM pricing_survey_responses WHERE client_id = ?", [cid])?
            {
                conn.execute(
                    "UPDATE pricing_survey_responses SET choice = ?, updated_at = ? WHERE id = ?",
                    params![choice, now, get_i64(&row, "id")],
                )?;
                return Ok(());
            }
            conn.execute(
                "
                INSERT INTO pricing_survey_responses
                    (user_id, client_id, choice, is_guest, created_at, updated_at)
                VALUES (NULL, ?, ?, 1, ?, ?)
                ",
                params![client, choice, now, now],
            )?;
            Ok(())
        })
    }

    /// Store text feedback from a signed-in user or a guest browser. Returns (id, created_at_th).
    pub fn record_user_feedback(
        &self,
        user_id: Option<i64>,
        client_id: Option<&str>,
        message: &str,
        page_context: Option<&str>,
    ) -> DbResult<(i64, String)> {
        let clean: String = py_strip(message).chars().take(1500).collect();
        if clean.chars().count() < 2 {
            return value_err("Feedback message must be at least 2 characters");
        }
        let client = clip(client_id, 64);
        let ctx = clip(page_context, 32);
        let now = self.now();
        let created_at_th = thailand_tz().timestamp_opt(now, 0).unwrap().format("%Y-%m-%d %H:%M:%S").to_string();
        self.ensure_schema()?;
        let _guard = self.write_lock();
        let id = self.tx(Begin::Deferred, |conn| {
            conn.execute(
                "
                INSERT INTO user_feedback (user_id, client_id, message, is_guest, page_context, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
                ",
                params![user_id, client, clean, i64::from(user_id.is_none()), ctx, now],
            )?;
            Ok(conn.last_insert_rowid())
        })?;
        Ok((id, created_at_th))
    }

    pub(crate) fn inbox_expiry_label(expires_at: i64) -> String {
        thailand_tz().timestamp_opt(expires_at, 0).unwrap().format("%Y-%m-%d %H:%M (UTC+7)").to_string()
    }

    pub(crate) fn insert_system_inbox_message(
        conn: &Connection,
        user_id: i64,
        category: &str,
        dedupe_key: &str,
        now: i64,
        english: (&str, &str),
        thai: (&str, &str),
    ) -> rusqlite::Result<()> {
        let created = Utc.timestamp_opt(now, 0).unwrap().format("%Y-%m-%dT%H:%M:%S%.6f+00:00").to_string();
        conn.execute(
            "
            INSERT INTO inbox_messages (target_user_id, category, dedupe_key, title, body, title_th, body_th, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(target_user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING
            ",
            params![user_id, category, dedupe_key, english.0, english.1, thai.0, thai.1, created],
        )?;
        Ok(())
    }

    /// English and Thai (title, body) for a pass the user paid for, or None for any other pass.
    fn paid_pass_reminder(
        conn: &Connection,
        user_id: i64,
        tier: &str,
        expires_at: i64,
        now: i64,
    ) -> rusqlite::Result<Option<(TitleBody, TitleBody)>> {
        let Some(order) = one_obj(
            conn,
            "
            SELECT o.days FROM billing_orders o JOIN billing_passes b ON b.user_id = o.user_id
            WHERE o.user_id = ? AND o.status = 'paid' AND o.tier = ? AND b.paid_until > ?
            ORDER BY o.paid_at DESC LIMIT 1
            ",
            params![user_id, tier, now],
        )?
        else {
            return Ok(None);
        };
        let name = pass_tier_name(tier).unwrap_or_default();
        let tz = thailand_tz();
        let end = tz.timestamp_opt(expires_at, 0).unwrap();
        let mut english =
            format!("It expires on {} {} at {}(Thai time).", end.day(), end.format("%b"), end.format("%H:%M "));
        let mut thai =
            format!("หมดอายุ {} {} {} น.", end.day(), THAI_MONTHS[end.month0() as usize], end.format("%H:%M"));
        let (mut offer_en, mut offer_th) = (String::new(), String::new());
        if tier == "pro" && get_i64(&order, "days") == 7 {
            let week_start = (tz.timestamp_opt(now, 0).unwrap() - Duration::days(6)).format("%Y-%m-%d").to_string();
            let games = scalar_i64(
                conn,
                "SELECT COALESCE(SUM(rank_game_count), 0) FROM user_usage_daily WHERE user_id = ? AND usage_date >= ?",
                params![user_id, week_start],
            )?;
            if games >= REMINDER_MIN_RANK_GAMES {
                english += &format!(" You used the Ranked page for {games} games in the last 7 days.");
                thai += &format!(" 7 วันที่ผ่านมาคุณใช้หน้าแรงค์ไป {games} เกม");
            }
            let week = price_satang("pro", 7).unwrap() / 100;
            let month = price_satang("pro", 30).unwrap() / 100;
            let per_day = (month + 29) / 30;
            offer_en = format!(" 30 days cost {month} baht, at most {per_day} baht a day (7 days cost {week} baht).");
            offer_th = format!(" แบบ 30 วัน {month} บาท ตกวันละไม่เกิน {per_day} บาท (แบบ 7 วัน {week} บาท)");
        }
        english += &format!(" You can renew on the Plans page after it expires.{offer_en} Your saved data stays.");
        thai += &format!(" หลังหมดอายุ ต่อได้ที่หน้าแพ็กเกจ{offer_th} ข้อมูลที่บันทึกไว้ไม่หาย");
        Ok(Some(((format!("Your {name} pass expires soon"), english), (format!("{name} ของคุณใกล้หมดอายุ"), thai))))
    }

    fn pending_reminder(
        conn: &Connection,
        user_id: i64,
        now: i64,
    ) -> rusqlite::Result<Option<(Obj, String, Option<String>)>> {
        let mut row = one_obj(
            conn,
            "
            SELECT b.tier, b.expires_at, p.promo_key IS NOT NULL AS is_promo
            FROM billing_passes b
            LEFT JOIN promo_claims p ON p.user_id = b.user_id AND p.promo_key = 'free_pro_' || b.expires_at
            WHERE b.user_id = ? AND b.expires_at > ?
        ",
            params![user_id, now],
        )?;
        let mut owner = None;
        if row.is_none() {
            match Self::active_team(conn, user_id, now)? {
                Some(t) if get_i64(&t, "is_owner") == 0 => {
                    owner = Some(get_str(&t, "owner_username").to_string());
                    row = Some(t);
                }
                _ => return Ok(None),
            }
        }
        let row = row.unwrap();
        let expires_at = get_i64(&row, "expires_at");
        if expires_at > now + PASS_REMINDER_SECONDS {
            return Ok(None);
        }
        let key = if owner.is_some() {
            format!("team_pass_expiry:{}:{expires_at}", get_i64(&row, "owner_id"))
        } else {
            format!("pass_expiry:{expires_at}")
        };
        if exists(
            conn,
            "SELECT 1 FROM inbox_messages WHERE target_user_id = ? AND dedupe_key = ?",
            params![user_id, key],
        )? {
            return Ok(None);
        }
        Ok(Some((row, key, owner)))
    }

    fn maybe_remind_pass_expiry(conn: &Connection, user_id: i64, now: i64) -> rusqlite::Result<()> {
        if Self::pending_reminder(conn, user_id, now)?.is_none() {
            return Ok(());
        }
        // Recheck after acquiring the write lock in case another request sent it or renewed the pass.
        conn.execute_batch("BEGIN IMMEDIATE")?;
        let Some((row, key, owner)) = Self::pending_reminder(conn, user_id, now)? else { return Ok(()) };
        let tier = get_str(&row, "tier");
        let name = pass_tier_name(tier).unwrap_or_default();
        let expires_at = get_i64(&row, "expires_at");
        let expiry = Self::inbox_expiry_label(expires_at);
        let is_promo = get_i64(&row, "is_promo") != 0;
        let (english, thai) = if let Some(owner) = &owner {
            (
                (
                    "Your team pass expires soon".to_string(),
                    format!("Your team's {name} access via @{owner} expires on {expiry}."),
                ),
                ("แพ็กทีมใกล้หมดอายุ".to_string(), format!("สิทธิ์ทีม {name} จาก @{owner} หมดอายุวันที่ {expiry}")),
            )
        } else {
            let default = (
                (
                    "Your pass expires soon".to_string(),
                    format!("Your {name} pass expires on {expiry}. View your pass in Profile."),
                ),
                ("แพ็กของคุณใกล้หมดอายุ".to_string(), format!("แพ็ก {name} หมดอายุวันที่ {expiry} ดูรายละเอียดได้ในโปรไฟล์")),
            );
            if is_promo {
                default
            } else {
                Self::paid_pass_reminder(conn, user_id, tier, expires_at, now)?.unwrap_or(default)
            }
        };
        let category = if owner.is_none() && is_promo { "promo" } else { "billing" };
        Self::insert_system_inbox_message(
            conn,
            user_id,
            category,
            &key,
            now,
            (&english.0, &english.1),
            (&thai.0, &thai.1),
        )
    }

    /// Visible messages, newest first, and the unread count.
    pub fn get_inbox_messages(&self, user_id: Option<i64>, limit: i64) -> DbResult<(Vec<Obj>, i64)> {
        self.ensure_schema()?;
        let now = self.now();
        let (rows, user_created_at) = self.tx(Begin::Lazy, |conn| {
            let mut user_created_at = None;
            if let Some(uid) = user_id {
                Self::maybe_remind_pass_expiry(conn, uid, now)?;
                user_created_at = one_obj(conn, "SELECT created_at FROM users WHERE id = ?", [uid])?
                    .and_then(|r| r["created_at"].as_f64());
            }
            let sql = format!(
                "{VISIBLE_INBOX}
                SELECT m.id, m.category, m.title, m.body, m.title_th, m.body_th, m.created_at, m.reply_to_feedback_id,
                       f.message AS quoted_feedback, r.message_id IS NOT NULL AS is_read,
                       m.target_user_id IS NULL AS is_broadcast
                FROM visible m
                LEFT JOIN user_feedback f ON f.id = m.reply_to_feedback_id AND f.user_id = :user_id
                LEFT JOIN inbox_reads r ON r.message_id = m.id AND r.user_id = :user_id
                ORDER BY m.created_at DESC, m.id DESC
                "
            );
            let rows = all_obj(
                conn,
                &sql,
                named_params! {":user_id": user_id, ":now": now, ":limit": limit.clamp(1, INBOX_LIMIT)},
            )?;
            Ok((rows, user_created_at))
        })?;
        let mut messages = Vec::with_capacity(rows.len());
        let mut seen_capped = false;
        for mut item in rows {
            let is_broadcast = get_i64(&item, "is_broadcast") != 0;
            let mut is_read = get_i64(&item, "is_read") != 0;
            if is_broadcast {
                if user_id.is_none() {
                    if seen_capped {
                        is_read = true;
                    }
                    seen_capped = true;
                } else if let Some(created) = user_created_at {
                    let text = crate::util::py_str(&item["created_at"]).replace('Z', "+00:00");
                    let ts = parse_py_isoformat(&text).map_or(created, |d| crate::py_timestamp(&d));
                    if ts < created {
                        if seen_capped {
                            is_read = true;
                        }
                        seen_capped = true;
                    }
                }
            }
            item.insert("is_broadcast".into(), is_broadcast.into());
            item.insert("is_read".into(), is_read.into());
            messages.push(item);
        }
        let unread = messages.iter().filter(|m| m["is_read"] == Value::Bool(false)).count() as i64;
        Ok((messages, unread))
    }

    pub fn mark_inbox_read(&self, user_id: i64, message_ids: Option<&[i64]>) -> DbResult<()> {
        self.ensure_schema()?;
        let read_at = py_isoformat_utc(self.clock.now_utc());
        let ids = message_ids.map(|ids| crate::util::dumps(&serde_json::json!(ids)));
        let _guard = self.write_lock();
        self.tx(Begin::Deferred, |conn| {
            let sql = format!(
                "{VISIBLE_INBOX}
                INSERT OR IGNORE INTO inbox_reads (user_id, message_id, read_at)
                SELECT :user_id, id, :read_at FROM visible
                WHERE :ids IS NULL OR id IN (SELECT value FROM json_each(:ids))
                "
            );
            conn.execute(
                &sql,
                named_params! {":user_id": user_id, ":now": self.now(), ":limit": INBOX_LIMIT, ":read_at": read_at, ":ids": ids},
            )?;
            Ok(())
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub fn create_inbox_message(
        &self,
        created_by_user_id: Option<i64>,
        category: &str,
        title: &str,
        body: &str,
        target_user_id: Option<i64>,
        target_username: Option<&str>,
        reply_to_feedback_id: Option<i64>,
    ) -> DbResult<Obj> {
        let (title, body) = (py_strip(title), py_strip(body));
        let (tl, bl) = (title.chars().count(), body.chars().count());
        if !INBOX_CATEGORIES.contains(&category) || !((1..=160).contains(&tl) && (1..=2000).contains(&bl)) {
            return value_err("Invalid message category, title or body");
        }
        if target_user_id.is_some() && target_username.is_some() {
            return value_err("Specify a single recipient");
        }
        self.ensure_schema()?;
        let _guard = self.write_lock();
        self.tx(Begin::Immediate, |conn| {
            let target = if let Some(name) = target_username {
                let norm = normalize_username(name.strip_prefix('@').unwrap_or(name))?;
                one_obj(conn, "SELECT id, username FROM users WHERE username = ?", [norm])?
            } else if let Some(id) = target_user_id {
                one_obj(conn, "SELECT id, username FROM users WHERE id = ?", [id])?
            } else {
                None
            };
            if target.is_none() && (target_user_id.is_some() || target_username.is_some()) {
                return value_err("inbox_recipient_not_found");
            }
            let user_id = target.as_ref().map(|t| get_i64(t, "id"));
            if user_id.is_none() && (category == "direct" || reply_to_feedback_id.is_some()) {
                return value_err("A direct message or reply requires a recipient");
            }
            if let Some(fid) = reply_to_feedback_id
                && !exists(
                    conn,
                    "SELECT 1 FROM user_feedback WHERE id = ? AND user_id = ? AND is_guest = 0",
                    params![fid, user_id],
                )?
            {
                return value_err("inbox_feedback_recipient_mismatch");
            }
            let created_at = py_isoformat_utc(self.clock.now_utc());
            conn.execute(
                "
                INSERT INTO inbox_messages
                    (target_user_id, reply_to_feedback_id, category, title, body, created_by_user_id, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ",
                params![user_id, reply_to_feedback_id, category, title, body, created_by_user_id, created_at],
            )?;
            let mut out = Obj::new();
            out.insert("id".into(), conn.last_insert_rowid().into());
            out.insert("target_user_id".into(), user_id.into());
            out.insert("target_username".into(), target.map_or(Value::Null, |t| t["username"].clone()));
            out.insert("reply_to_feedback_id".into(), reply_to_feedback_id.into());
            out.insert("category".into(), category.into());
            out.insert("title".into(), title.into());
            out.insert("body".into(), body.into());
            out.insert("created_at".into(), created_at.into());
            Ok(out)
        })
    }

    pub fn delete_inbox_message(&self, message_id: i64) -> DbResult<bool> {
        self.ensure_schema()?;
        let _guard = self.write_lock();
        self.tx(Begin::Immediate, |conn| Ok(conn.execute("DELETE FROM inbox_messages WHERE id = ?", [message_id])? > 0))
    }

    pub fn get_admin_inbox_messages(&self, limit: i64) -> DbResult<Vec<Obj>> {
        self.ensure_schema()?;
        self.tx(Begin::Deferred, |conn| {
            Ok(all_obj(
                conn,
                "
                SELECT m.id, m.target_user_id, u.username AS target_username, m.reply_to_feedback_id,
                       m.category, m.title, m.body, m.created_at
                FROM inbox_messages m LEFT JOIN users u ON u.id = m.target_user_id
                ORDER BY m.id DESC LIMIT ?
                ",
                [limit],
            )?)
        })
    }

    /// (remaining, reset_at) of today's coach brief calls.
    pub fn get_coach_brief_quota(&self, user_id: i64, daily_limit: i64, now: i64) -> DbResult<(i64, i64)> {
        self.ensure_schema()?;
        let (day, reset_at) = coach_brief_quota_window(now);
        let used = self.tx(Begin::Deferred, |conn| {
            Ok(one_obj(
                conn,
                "SELECT calls FROM coach_brief_usage_daily WHERE user_id = ? AND day_utc = ?",
                params![user_id, day],
            )?
            .map_or(0, |r| get_i64(&r, "calls")))
        })?;
        Ok(((daily_limit - used).max(0), reset_at))
    }

    /// Count each provider attempt once and lease the cache key across API workers.
    pub fn reserve_coach_brief(
        &self,
        user_id: i64,
        cache_key: &str,
        daily_limit: i64,
        global_limit: i64,
        now: i64,
    ) -> DbResult<CoachBriefAdmission> {
        use std::sync::atomic::Ordering::SeqCst;
        self.ensure_schema()?;
        let (day, reset_at) = coach_brief_quota_window(now);
        let (cooldown_day, _) = coach_brief_quota_window(now - COACH_BRIEF_COOLDOWN_SECONDS);
        let cache_cutoff = now - COACH_BRIEF_CACHE_TTL_SECONDS;
        let cached_sql =
            "SELECT brief_json, reserved_at FROM coach_brief_cache WHERE cache_key = ? AND reserved_at >= ?";
        self.tx(Begin::Lazy, |conn| {
            if now < self.coach_cache_cleanup_after.load(SeqCst)
                && let Some(fast) = one_obj(conn, cached_sql, params![cache_key, cache_cutoff])?
                && let Some(brief) = fast["brief_json"].as_str()
            {
                let used = one_obj(conn, "SELECT calls FROM coach_brief_usage_daily WHERE user_id = ? AND day_utc = ?", params![user_id, day])?
                    .map_or(0, |r| get_i64(&r, "calls"));
                let mut adm = CoachBriefAdmission::new("cached", (daily_limit - used).max(0), reset_at);
                adm.brief_json = Some(brief.to_string());
                return Ok(adm);
            }
            conn.execute_batch("BEGIN IMMEDIATE")?;
            if now >= self.coach_cache_cleanup_after.load(SeqCst) {
                conn.execute("DELETE FROM coach_brief_cache WHERE reserved_at < ?", [cache_cutoff])?;
                self.coach_cache_cleanup_after.store(now + COACH_BRIEF_CACHE_PRUNE_INTERVAL_SECONDS, SeqCst);
            }
            let usage = one_obj(
                conn,
                "
                SELECT day_utc, calls, last_requested_at FROM coach_brief_usage_daily
                WHERE user_id = ? AND day_utc >= ? ORDER BY day_utc DESC LIMIT 1
                ",
                params![user_id, cooldown_day],
            )?;
            let used = usage.as_ref().filter(|u| get_str(u, "day_utc") == day).map_or(0, |u| get_i64(u, "calls"));
            let remaining = (daily_limit - used).max(0);
            let cached = one_obj(conn, cached_sql, params![cache_key, cache_cutoff])?;
            if let Some(c) = &cached {
                if let Some(brief) = c["brief_json"].as_str() {
                    let mut adm = CoachBriefAdmission::new("cached", remaining, reset_at);
                    adm.brief_json = Some(brief.to_string());
                    return Ok(adm);
                }
                if get_i64(c, "reserved_at") + COACH_BRIEF_LEASE_SECONDS > now {
                    let mut adm = CoachBriefAdmission::new("in_progress", remaining, reset_at);
                    adm.retry_after = Some(3);
                    return Ok(adm);
                }
            }
            if remaining == 0 {
                let mut adm = CoachBriefAdmission::new("user_limit", remaining, reset_at);
                adm.retry_after = Some(reset_at - now);
                return Ok(adm);
            }
            if let Some(u) = &usage {
                let wait = get_i64(u, "last_requested_at") + COACH_BRIEF_COOLDOWN_SECONDS - now;
                if wait > 0 {
                    let mut adm = CoachBriefAdmission::new("cooldown", remaining, reset_at);
                    adm.retry_after = Some(wait);
                    return Ok(adm);
                }
            }
            let global = one_obj(conn, "SELECT calls FROM coach_brief_global_daily WHERE day_utc = ?", [&day])?
                .map_or(0, |r| get_i64(&r, "calls"));
            if global >= global_limit {
                let mut adm = CoachBriefAdmission::new("global_limit", remaining, reset_at);
                adm.retry_after = Some(reset_at - now);
                return Ok(adm);
            }
            conn.execute(
                "
                INSERT INTO coach_brief_usage_daily (user_id, day_utc, calls, last_requested_at)
                VALUES (?, ?, 1, ?)
                ON CONFLICT(user_id, day_utc) DO UPDATE SET calls = calls + 1, last_requested_at = excluded.last_requested_at
                ",
                params![user_id, day, now],
            )?;
            conn.execute(
                "
                INSERT INTO coach_brief_global_daily (day_utc, calls) VALUES (?, 1)
                ON CONFLICT(day_utc) DO UPDATE SET calls = calls + 1
                ",
                [&day],
            )?;
            conn.execute(
                "
                INSERT INTO coach_brief_cache (cache_key, reserved_at) VALUES (?, ?)
                ON CONFLICT(cache_key) DO UPDATE SET reserved_at = excluded.reserved_at, brief_json = NULL
                ",
                params![cache_key, now],
            )?;
            let mut adm = CoachBriefAdmission::new("reserved", remaining - 1, reset_at);
            adm.reserved_at = Some(now);
            Ok(adm)
        })
    }

    /// Return a user's attempt while retaining provider spend and cooldown.
    pub fn refund_coach_brief(&self, user_id: i64, day_utc: &str) -> DbResult<()> {
        self.tx(Begin::Deferred, |conn| {
            conn.execute(
                "UPDATE coach_brief_usage_daily SET calls = MAX(calls - 1, 0) WHERE user_id = ? AND day_utc = ?",
                params![user_id, day_utc],
            )?;
            Ok(())
        })
    }

    pub fn finish_coach_brief(&self, cache_key: &str, reserved_at: i64, brief_json: Option<&str>) -> DbResult<()> {
        // A stale request cannot complete or clear a newer lease for this key.
        let filter = "WHERE cache_key = ? AND reserved_at = ? AND brief_json IS NULL";
        self.tx(Begin::Deferred, |conn| {
            match brief_json {
                None => {
                    conn.execute(&format!("DELETE FROM coach_brief_cache {filter}"), params![cache_key, reserved_at])?
                }
                Some(b) => conn.execute(
                    &format!("UPDATE coach_brief_cache SET brief_json = ? {filter}"),
                    params![b, cache_key, reserved_at],
                )?,
            };
            Ok(())
        })
    }
}
