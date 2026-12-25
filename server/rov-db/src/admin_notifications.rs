//! In-app admin notifications (feedback, paid subscriptions, signups, promos, gifts, pricing surveys).

use rusqlite::{named_params, params};
use serde_json::Value;

use crate::conn::Begin;
use crate::util::{Obj, all_obj, get_i64, scalar_i64};
use crate::{
    ADMIN_NOTIFICATION_KINDS, ADMIN_NOTIFICATION_LIMIT, ADMIN_NOTIFICATION_RETENTION, ADMIN_NOTIFICATION_SECTIONS,
    DbResult, UserDatabase, py_isoformat_utc, py_strip, value_err,
};

const MAX_TITLE_CHARS: usize = 160;
const MAX_BODY_CHARS: usize = 500;

/// Payload for recording one admin notification.
pub struct AdminNotificationInput<'a> {
    pub kind: &'a str,
    pub title: &'a str,
    pub body: &'a str,
    pub title_th: &'a str,
    pub body_th: &'a str,
    pub actor_username: Option<&'a str>,
    pub target_section: &'a str,
    pub dedupe_key: Option<&'a str>,
}

fn clamp_text(raw: &str, max_chars: usize) -> String {
    py_strip(raw).chars().take(max_chars).collect()
}

impl UserDatabase {
    /// Persist an admin notification, ignoring duplicates with the same `dedupe_key`.
    /// Returns the new row id, or `None` when deduplicated.
    pub fn record_admin_notification(&self, input: &AdminNotificationInput<'_>) -> DbResult<Option<i64>> {
        if !ADMIN_NOTIFICATION_KINDS.contains(&input.kind) {
            return value_err("Invalid admin notification kind");
        }
        if !ADMIN_NOTIFICATION_SECTIONS.contains(&input.target_section) {
            return value_err("Invalid admin notification target section");
        }
        let title = clamp_text(input.title, MAX_TITLE_CHARS);
        let body = clamp_text(input.body, MAX_BODY_CHARS);
        let title_th = clamp_text(input.title_th, MAX_TITLE_CHARS);
        let body_th = clamp_text(input.body_th, MAX_BODY_CHARS);
        if title.is_empty() || body.is_empty() || title_th.is_empty() || body_th.is_empty() {
            return value_err("Admin notification title and body are required");
        }
        let actor = input
            .actor_username
            .map(py_strip)
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(64).collect::<String>());
        let dedupe =
            input.dedupe_key.map(py_strip).filter(|s| !s.is_empty()).map(|s| s.chars().take(128).collect::<String>());
        let created_at = py_isoformat_utc(self.clock.now_utc());
        self.ensure_schema()?;
        let _guard = self.write_lock();
        self.tx(Begin::Immediate, |conn| {
            let inserted = conn.execute(
                "
                INSERT INTO admin_notifications
                    (kind, title, body, title_th, body_th, actor_username, target_section, dedupe_key, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING
                ",
                params![input.kind, title, body, title_th, body_th, actor, input.target_section, dedupe, created_at],
            )?;
            if inserted == 0 {
                return Ok(None);
            }
            let id = conn.last_insert_rowid();
            conn.execute(
                "
                DELETE FROM admin_notifications
                WHERE id <= COALESCE(
                    (SELECT id FROM admin_notifications ORDER BY id DESC LIMIT 1 OFFSET ?),
                    0
                )
                ",
                [ADMIN_NOTIFICATION_RETENTION],
            )?;
            Ok(Some(id))
        })
    }

    /// Return the newest admin notifications and the unread count for `admin_user_id`.
    pub fn get_admin_notifications(&self, admin_user_id: i64, limit: i64) -> DbResult<(Vec<Obj>, i64)> {
        self.ensure_schema()?;
        let safe_limit = limit.clamp(1, ADMIN_NOTIFICATION_LIMIT * 2);
        let (rows, unread) = self.deferred_tx(|conn| {
            let rows = all_obj(
                conn,
                "
                SELECT
                    n.id,
                    n.kind,
                    n.title,
                    n.body,
                    n.title_th,
                    n.body_th,
                    n.actor_username,
                    n.target_section,
                    n.created_at,
                    r.notification_id IS NOT NULL AS is_read
                FROM admin_notifications n
                LEFT JOIN admin_notification_reads r
                    ON r.notification_id = n.id AND r.user_id = :user_id
                ORDER BY n.created_at DESC, n.id DESC
                LIMIT :limit
                ",
                named_params! {":user_id": admin_user_id, ":limit": safe_limit},
            )?;
            let unread = scalar_i64(
                conn,
                "
                SELECT COUNT(*)
                FROM admin_notifications n
                LEFT JOIN admin_notification_reads r
                    ON r.notification_id = n.id AND r.user_id = ?
                WHERE r.notification_id IS NULL
                ",
                [admin_user_id],
            )?;
            Ok((rows, unread))
        })?;
        let mut notifications = Vec::with_capacity(rows.len());
        for mut item in rows {
            let is_read = get_i64(&item, "is_read") != 0;
            item.insert("is_read".into(), Value::Bool(is_read));
            notifications.push(item);
        }
        Ok((notifications, unread))
    }

    /// Mark specific notification ids (or all notifications when `notification_ids` is `None`) read for an admin.
    pub fn mark_admin_notifications_read(&self, admin_user_id: i64, notification_ids: Option<&[i64]>) -> DbResult<()> {
        self.ensure_schema()?;
        let read_at = py_isoformat_utc(self.clock.now_utc());
        let ids = notification_ids.map(|ids| crate::util::dumps(&serde_json::json!(ids)));
        let _guard = self.write_lock();
        self.deferred_tx(|conn| {
            conn.execute(
                "
                INSERT OR IGNORE INTO admin_notification_reads (user_id, notification_id, read_at)
                SELECT :user_id, id, :read_at FROM admin_notifications
                WHERE :ids IS NULL OR id IN (SELECT value FROM json_each(:ids))
                ",
                named_params! {":user_id": admin_user_id, ":read_at": read_at, ":ids": ids},
            )?;
            Ok(())
        })
    }
}
