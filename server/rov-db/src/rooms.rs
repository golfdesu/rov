//! Persistence for Live Draft Rooms (`live_rooms` table).
//!
//! Only SHA-256 hashes of room role tokens are stored; raw tokens are returned once on creation.

use rusqlite::{OptionalExtension, Row, params};
use sha2::{Digest, Sha256};

use crate::conn::Begin;
use crate::util::scalar_i64;
use crate::{DbError, DbResult, UserDatabase};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NewLiveRoom {
    pub room_code: String,
    pub host_user_id: Option<i64>,
    pub host_client_id: Option<String>,
    pub is_paid: bool,
    pub host_token_hash: String,
    pub blue_token_hash: String,
    pub red_token_hash: String,
    pub spectator_token_hash: String,
    pub config_json: String,
    pub state_json: String,
    pub status: String,
    pub expires_at: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LiveRoomRecord {
    pub room_code: String,
    pub host_user_id: Option<i64>,
    pub host_client_id: Option<String>,
    pub is_paid: bool,
    pub host_token_hash: String,
    pub blue_token_hash: String,
    pub red_token_hash: String,
    pub spectator_token_hash: String,
    pub config_json: String,
    pub state_json: String,
    pub status: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub expires_at: i64,
}

/// Lowercase hex SHA-256 digest of a room role token.
pub fn hash_room_token(token: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(token.as_bytes());
    hex::encode(hasher.finalize())
}

/// True when `err` is the `live_rooms.room_code` primary-key conflict, so the caller can retry with a new code.
pub fn is_room_code_conflict(err: &DbError) -> bool {
    match err {
        DbError::Sqlite(rusqlite::Error::SqliteFailure(failure, message)) => {
            failure.code == rusqlite::ErrorCode::ConstraintViolation
                && [rusqlite::ffi::SQLITE_CONSTRAINT_PRIMARYKEY, rusqlite::ffi::SQLITE_CONSTRAINT_UNIQUE]
                    .contains(&failure.extended_code.get())
                && message.as_deref().is_some_and(|m| m.contains("live_rooms.room_code"))
        }
        _ => false,
    }
}

fn row_to_room(r: &Row<'_>) -> rusqlite::Result<LiveRoomRecord> {
    Ok(LiveRoomRecord {
        room_code: r.get("room_code")?,
        host_user_id: r.get("host_user_id")?,
        host_client_id: r.get("host_client_id")?,
        is_paid: r.get::<_, i64>("is_paid")? != 0,
        host_token_hash: r.get("host_token_hash")?,
        blue_token_hash: r.get("blue_token_hash")?,
        red_token_hash: r.get("red_token_hash")?,
        spectator_token_hash: r.get("spectator_token_hash")?,
        config_json: r.get("config_json")?,
        state_json: r.get("state_json")?,
        status: r.get("status")?,
        created_at: r.get("created_at")?,
        updated_at: r.get("updated_at")?,
        expires_at: r.get("expires_at")?,
    })
}

impl UserDatabase {
    pub fn create_live_room(&self, room: &NewLiveRoom) -> DbResult<LiveRoomRecord> {
        self.create_live_room_if_under_limit(room, None).map(|opt| opt.expect("unlimited create always inserts"))
    }

    /// Atomically count active rooms and insert the new room inside a single IMMEDIATE transaction.
    /// Returns `Ok(None)` if `max_rooms` is `Some(limit)` and the owner already has `>= limit` active rooms.
    pub fn create_live_room_if_under_limit(
        &self,
        room: &NewLiveRoom,
        max_rooms: Option<i64>,
    ) -> DbResult<Option<LiveRoomRecord>> {
        self.ensure_schema()?;
        let now = self.now();
        self.tx(Begin::Immediate, |conn| {
            if let Some(limit) = max_rooms {
                let active = if let Some(uid) = room.host_user_id {
                    scalar_i64(
                        conn,
                        "SELECT COUNT(*) FROM live_rooms
                         WHERE host_user_id = ? AND expires_at > ? AND status <> 'series_complete'",
                        params![uid, now],
                    )?
                } else if let Some(cid) = room.host_client_id.as_deref().filter(|s| !s.is_empty()) {
                    scalar_i64(
                        conn,
                        "SELECT COUNT(*) FROM live_rooms
                         WHERE host_user_id IS NULL AND host_client_id = ? AND expires_at > ? AND status <> 'series_complete'",
                        params![cid, now],
                    )?
                } else {
                    0
                };
                if active >= limit {
                    return Ok(None);
                }
            }
            conn.execute(
                "INSERT INTO live_rooms (
                    room_code, host_user_id, host_client_id, is_paid,
                    host_token_hash, blue_token_hash, red_token_hash, spectator_token_hash,
                    config_json, state_json, status, created_at, updated_at, expires_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                params![
                    room.room_code,
                    room.host_user_id,
                    room.host_client_id,
                    i64::from(room.is_paid),
                    room.host_token_hash,
                    room.blue_token_hash,
                    room.red_token_hash,
                    room.spectator_token_hash,
                    room.config_json,
                    room.state_json,
                    room.status,
                    now,
                    now,
                    room.expires_at,
                ],
            )?;
            Ok(Some(LiveRoomRecord {
                room_code: room.room_code.clone(),
                host_user_id: room.host_user_id,
                host_client_id: room.host_client_id.clone(),
                is_paid: room.is_paid,
                host_token_hash: room.host_token_hash.clone(),
                blue_token_hash: room.blue_token_hash.clone(),
                red_token_hash: room.red_token_hash.clone(),
                spectator_token_hash: room.spectator_token_hash.clone(),
                config_json: room.config_json.clone(),
                state_json: room.state_json.clone(),
                status: room.status.clone(),
                created_at: now,
                updated_at: now,
                expires_at: room.expires_at,
            }))
        })
    }

    pub fn get_live_room(&self, room_code: &str) -> DbResult<Option<LiveRoomRecord>> {
        self.ensure_schema()?;
        self.tx(Begin::Deferred, |conn| {
            Ok(conn
                .query_row(
                    "SELECT room_code, host_user_id, host_client_id, is_paid,
                            host_token_hash, blue_token_hash, red_token_hash, spectator_token_hash,
                            config_json, state_json, status, created_at, updated_at, expires_at
                     FROM live_rooms WHERE room_code = ?",
                    [room_code],
                    row_to_room,
                )
                .optional()?)
        })
    }

    pub fn update_live_room_state(&self, room_code: &str, state_json: &str, status: &str) -> DbResult<bool> {
        self.ensure_schema()?;
        let now = self.now();
        self.tx(Begin::Immediate, |conn| {
            let changed = conn.execute(
                "UPDATE live_rooms SET state_json = ?, status = ?, updated_at = ? WHERE room_code = ?",
                params![state_json, status, now, room_code],
            )?;
            Ok(changed > 0)
        })
    }

    pub fn update_live_room_config_and_state(
        &self,
        room_code: &str,
        config_json: &str,
        state_json: &str,
        status: &str,
    ) -> DbResult<bool> {
        self.ensure_schema()?;
        let now = self.now();
        self.tx(Begin::Immediate, |conn| {
            let changed = conn.execute(
                "UPDATE live_rooms SET config_json = ?, state_json = ?, status = ?, updated_at = ? WHERE room_code = ?",
                params![config_json, state_json, status, now, room_code],
            )?;
            Ok(changed > 0)
        })
    }

    /// Count unexpired, unfinished rooms belonging to an authenticated user or guest client id.
    pub fn count_active_live_rooms(&self, host_user_id: Option<i64>, host_client_id: Option<&str>) -> DbResult<i64> {
        self.ensure_schema()?;
        let now = self.now();
        self.tx(Begin::Deferred, |conn| {
            if let Some(uid) = host_user_id {
                Ok(scalar_i64(
                    conn,
                    "SELECT COUNT(*) FROM live_rooms
                     WHERE host_user_id = ? AND expires_at > ? AND status <> 'series_complete'",
                    params![uid, now],
                )?)
            } else if let Some(cid) = host_client_id.filter(|s| !s.is_empty()) {
                Ok(scalar_i64(
                    conn,
                    "SELECT COUNT(*) FROM live_rooms
                     WHERE host_user_id IS NULL AND host_client_id = ? AND expires_at > ? AND status <> 'series_complete'",
                    params![cid, now],
                )?)
            } else {
                Ok(0)
            }
        })
    }

    /// Delete rooms whose `expires_at` timestamp has passed.
    pub fn purge_expired_live_rooms(&self) -> DbResult<usize> {
        self.ensure_schema()?;
        let now = self.now();
        self.tx(Begin::Immediate, |conn| Ok(conn.execute("DELETE FROM live_rooms WHERE expires_at <= ?", [now])?))
    }

    /// Delete a specific room immediately (used when the owner closes a room).
    pub fn delete_live_room(&self, room_code: &str) -> DbResult<bool> {
        self.ensure_schema()?;
        self.tx(Begin::Immediate, |conn| {
            Ok(conn.execute("DELETE FROM live_rooms WHERE room_code = ?", [room_code])? > 0)
        })
    }
}
