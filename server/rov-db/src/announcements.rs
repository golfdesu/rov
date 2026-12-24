//! Site-wide announcement banners/popups (public, audience-scoped and schedulable).

use rusqlite::{named_params, params};

use crate::conn::Begin;
use crate::util::{Obj, all_obj, get_i64, one_obj};
use crate::{
    ANNOUNCEMENT_AUDIENCES, ANNOUNCEMENT_LIMIT, ANNOUNCEMENT_TONES, DbResult, UserDatabase, py_isoformat_utc, py_strip,
    value_err,
};

/// Input payload for creating or updating a site announcement.
pub struct AnnouncementInput<'a> {
    pub tone: &'a str,
    pub audience: &'a str,
    pub title: &'a str,
    pub body: &'a str,
    pub cta_label: Option<&'a str>,
    pub cta_url: Option<&'a str>,
    pub is_active: bool,
    pub starts_at: Option<i64>,
    pub ends_at: Option<i64>,
}

fn clean_opt(s: Option<&str>) -> Option<String> {
    s.map(py_strip).filter(|v| !v.is_empty()).map(str::to_string)
}

fn is_valid_https_host(host: &str) -> bool {
    if host.is_empty() || host.len() > 253 || !host.contains('.') {
        return false;
    }
    host.split('.').all(|label| {
        !label.is_empty()
            && label.len() <= 63
            && !label.starts_with('-')
            && !label.ends_with('-')
            && label.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    })
}

fn is_valid_cta_url(url: &str) -> bool {
    if url.is_empty() || url.chars().count() > 300 {
        return false;
    }
    if url.chars().any(|c| c.is_whitespace() || c.is_control() || c == '\\') {
        return false;
    }
    if let Some(rest) = url.strip_prefix('/') {
        return !rest.starts_with('/');
    }
    if let Some(rest) = url.strip_prefix("https://") {
        let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
        if authority.is_empty() || authority.contains('@') {
            return false;
        }
        let host = match authority.split_once(':') {
            Some((h, port)) => {
                if port.is_empty() || !port.bytes().all(|b| b.is_ascii_digit()) {
                    return false;
                }
                match port.parse::<u16>() {
                    Ok(p) if p >= 1 => h,
                    _ => return false,
                }
            }
            None => authority,
        };
        return is_valid_https_host(host);
    }
    false
}

struct ValidatedAnnouncement {
    tone: String,
    audience: String,
    title: String,
    body: String,
    cta_label: Option<String>,
    cta_url: Option<String>,
    is_active: i64,
    starts_at: Option<i64>,
    ends_at: Option<i64>,
}

fn validate_input(input: &AnnouncementInput<'_>) -> DbResult<ValidatedAnnouncement> {
    if !ANNOUNCEMENT_TONES.contains(&input.tone) {
        return value_err("Invalid announcement tone");
    }
    if !ANNOUNCEMENT_AUDIENCES.contains(&input.audience) {
        return value_err("Invalid announcement audience");
    }
    let title = py_strip(input.title).to_string();
    let body = py_strip(input.body).to_string();
    let (tl, bl) = (title.chars().count(), body.chars().count());
    if !(1..=160).contains(&tl) || !(1..=2000).contains(&bl) {
        return value_err("Invalid announcement title or body");
    }
    let cta_label = clean_opt(input.cta_label);
    let cta_url = clean_opt(input.cta_url);
    match (&cta_label, &cta_url) {
        (Some(label), Some(url)) => {
            if !(1..=60).contains(&label.chars().count()) || !is_valid_cta_url(url) {
                return value_err("Invalid announcement CTA");
            }
        }
        (None, None) => {}
        _ => return value_err("Both CTA label and CTA URL are required together"),
    }
    if let (Some(start), Some(end)) = (input.starts_at, input.ends_at)
        && end <= start
    {
        return value_err("Announcement end time must be after start time");
    }
    Ok(ValidatedAnnouncement {
        tone: input.tone.to_string(),
        audience: input.audience.to_string(),
        title,
        body,
        cta_label,
        cta_url,
        is_active: i64::from(input.is_active),
        starts_at: input.starts_at,
        ends_at: input.ends_at,
    })
}

fn format_row(mut row: Obj) -> Obj {
    let active = get_i64(&row, "is_active") != 0;
    row.insert("is_active".into(), active.into());
    row
}

const SELECT_ANNOUNCEMENT_COLS: &str = "
    SELECT id, tone, audience, title, body, cta_label, cta_url, is_active,
           starts_at, ends_at, created_at, updated_at
    FROM site_announcements
";

impl UserDatabase {
    /// Active announcements visible to `audience` (`"guest" | "free" | "paid"`) right now.
    pub fn get_active_announcements(&self, audience: &str, limit: i64) -> DbResult<Vec<Obj>> {
        self.ensure_schema()?;
        let now = self.now();
        let bucket = if ANNOUNCEMENT_AUDIENCES.contains(&audience) { audience } else { "guest" };
        let rows = self.deferred_tx(|conn| {
            let sql = format!(
                "{SELECT_ANNOUNCEMENT_COLS}
                 WHERE is_active = 1
                   AND (starts_at IS NULL OR starts_at <= :now)
                   AND (ends_at IS NULL OR ends_at > :now)
                   AND (audience = 'all' OR audience = :audience)
                 ORDER BY id DESC
                 LIMIT :limit"
            );
            Ok(all_obj(
                conn,
                &sql,
                named_params! {
                    ":now": now,
                    ":audience": bucket,
                    ":limit": limit.clamp(1, ANNOUNCEMENT_LIMIT),
                },
            )?)
        })?;
        Ok(rows.into_iter().map(format_row).collect())
    }

    /// All announcements (active, inactive, scheduled, expired) for the Admin dashboard.
    pub fn get_admin_announcements(&self, limit: i64) -> DbResult<Vec<Obj>> {
        self.ensure_schema()?;
        let rows = self.deferred_tx(|conn| {
            let sql = format!("{SELECT_ANNOUNCEMENT_COLS} ORDER BY id DESC LIMIT ?");
            Ok(all_obj(conn, &sql, [limit.clamp(1, 100)])?)
        })?;
        Ok(rows.into_iter().map(format_row).collect())
    }

    pub fn create_announcement(&self, created_by_user_id: Option<i64>, input: &AnnouncementInput<'_>) -> DbResult<Obj> {
        let v = validate_input(input)?;
        self.ensure_schema()?;
        let _guard = self.write_lock();
        let row = self.tx(Begin::Immediate, |conn| {
            let now_iso = py_isoformat_utc(self.clock.now_utc());
            conn.execute(
                "
                INSERT INTO site_announcements
                    (tone, audience, title, body, cta_label, cta_url, is_active, starts_at, ends_at,
                     created_by_user_id, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ",
                params![
                    v.tone,
                    v.audience,
                    v.title,
                    v.body,
                    v.cta_label,
                    v.cta_url,
                    v.is_active,
                    v.starts_at,
                    v.ends_at,
                    created_by_user_id,
                    now_iso,
                    now_iso,
                ],
            )?;
            let id = conn.last_insert_rowid();
            let sql = format!("{SELECT_ANNOUNCEMENT_COLS} WHERE id = ?");
            Ok(one_obj(conn, &sql, [id])?.expect("inserted announcement"))
        })?;
        Ok(format_row(row))
    }

    pub fn update_announcement(&self, id: i64, input: &AnnouncementInput<'_>) -> DbResult<Option<Obj>> {
        let v = validate_input(input)?;
        self.ensure_schema()?;
        let _guard = self.write_lock();
        let row = self.tx(Begin::Immediate, |conn| {
            let now_iso = py_isoformat_utc(self.clock.now_utc());
            let changed = conn.execute(
                "
                UPDATE site_announcements
                SET tone = ?, audience = ?, title = ?, body = ?, cta_label = ?, cta_url = ?,
                    is_active = ?, starts_at = ?, ends_at = ?, updated_at = ?
                WHERE id = ?
                ",
                params![
                    v.tone,
                    v.audience,
                    v.title,
                    v.body,
                    v.cta_label,
                    v.cta_url,
                    v.is_active,
                    v.starts_at,
                    v.ends_at,
                    now_iso,
                    id,
                ],
            )?;
            if changed == 0 {
                return Ok(None);
            }
            let sql = format!("{SELECT_ANNOUNCEMENT_COLS} WHERE id = ?");
            Ok(one_obj(conn, &sql, [id])?)
        })?;
        Ok(row.map(format_row))
    }

    pub fn delete_announcement(&self, id: i64) -> DbResult<bool> {
        self.ensure_schema()?;
        let _guard = self.write_lock();
        self.tx(Begin::Immediate, |conn| Ok(conn.execute("DELETE FROM site_announcements WHERE id = ?", [id])? > 0))
    }
}
