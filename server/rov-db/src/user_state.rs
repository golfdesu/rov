//! Per-user JSON state: draft session, combat builds, practice history and tier lists
//! (port of `userdb/user_state.py`).

use std::collections::HashSet;

use rusqlite::{Connection, params};
use serde_json::{Value, json};

use crate::conn::Begin;
use crate::history_log::SaveOrigin;
use crate::teams::series_key;
use crate::util::{Obj, casefold, dumps, get_i64, get_str, one_obj, py_eq, py_str, truthy};
use crate::{DbError, DbResult, MAX_EPOCH_MS, UserDatabase, entry_recorded_ms, py_strip, safe_json_loads, value_err};

/// How far ahead of the server clock a client version may be. A device with its clock set far ahead would otherwise
/// store a version that no correctly-clocked device can beat until real time catches up: every later save of the
/// account would be dropped, and a delete could not fix it.
pub const MAX_CLOCK_SKEW_MS: i64 = 5 * 60 * 1000;

const USER_STATE_TABLES: [&str; 4] =
    ["user_draft_states", "user_combat_builds", "user_practice_histories", "user_tier_lists"];

/// Options of a draft-session save.
#[derive(Clone, Debug, Default)]
pub struct DraftSaveOptions<'a> {
    pub limit_draft_history: bool,
    pub base_updated_at: Option<i64>,
    pub own_versions: &'a [i64],
    pub origin: Option<&'a SaveOrigin>,
}

/// Python `int(v or 0)` for a JSON number.
fn int_or_zero(v: Option<&Value>) -> i64 {
    match v {
        Some(Value::Number(n)) => n.as_i64().unwrap_or_else(|| n.as_f64().unwrap_or(0.0) as i64),
        Some(Value::Bool(b)) => i64::from(*b),
        Some(Value::String(s)) => py_strip(s).parse().unwrap_or(0),
        _ => 0,
    }
}

fn upsert_sql(table: &str) -> String {
    format!(
        "
                INSERT INTO {table} (user_id, payload_json, updated_at)
                VALUES (?, ?, ?)
                ON CONFLICT(user_id) DO UPDATE SET
                    payload_json = excluded.payload_json,
                    updated_at = excluded.updated_at
                "
    )
}

fn check_table(table: &str) -> DbResult<()> {
    if USER_STATE_TABLES.contains(&table) {
        Ok(())
    } else {
        value_err(format!("Unsupported user state table: {table}"))
    }
}

impl UserDatabase {
    /// The newest version a client may set now (see `MAX_CLOCK_SKEW_MS`).
    fn version_cap(&self) -> i64 {
        (self.now_ms() + MAX_CLOCK_SKEW_MS).min(MAX_EPOCH_MS)
    }

    /// A stored version or clear time as it can be trusted: one above `cap` was written by a fast clock before
    /// versions were capped and counts as now, so a correct clock can save over it.
    fn trusted(&self, stored: i64, cap: i64) -> i64 {
        if stored > cap { self.now_ms() } else { stored }
    }

    fn get_user_json_state(&self, table: &str, user_id: i64) -> DbResult<Option<Obj>> {
        check_table(table)?;
        self.ensure_schema()?;
        let row = self.deferred_tx(|conn| {
            Ok(one_obj(conn, &format!("SELECT payload_json FROM {table} WHERE user_id = ?"), [user_id])?)
        })?;
        Ok(row.and_then(|r| safe_json_loads(&py_str(&r["payload_json"]))))
    }

    fn save_user_json_state(
        &self,
        table: &str,
        user_id: i64,
        payload: &Obj,
        updated_at: i64,
        opts: &DraftSaveOptions,
    ) -> DbResult<Obj> {
        check_table(table)?;
        let cap = self.version_cap();
        // A version from a clock too far ahead is replaced by the server's own, so the next save from a device
        // with a correct clock still wins.
        let skewed = updated_at > cap;
        let client_updated_at = skewed.then_some(updated_at);
        self.ensure_schema()?;
        let is_draft = table == "user_draft_states";
        let _guard = self.write_lock();
        let row = self.tx(Begin::Lazy, |conn| {
            let mut updated_at = if skewed { self.now_ms() } else { updated_at };
            let mut previous = None;
            if is_draft || opts.limit_draft_history || opts.base_updated_at.is_some() {
                conn.execute_batch("BEGIN IMMEDIATE")?;
                let extra_column = if is_draft { ", client_updated_at" } else { "" };
                previous = one_obj(
                    conn,
                    &format!("SELECT payload_json, updated_at{extra_column} FROM {table} WHERE user_id = ?"),
                    [user_id],
                )?;
                if skewed && let Some(prev) = &previous {
                    updated_at = updated_at.max(self.trusted(get_i64(prev, "updated_at"), cap) + 1).min(cap);
                }
                if let (Some(base), Some(prev)) = (opts.base_updated_at, &previous) {
                    let raw = get_i64(prev, "updated_at");
                    let stored = self.trusted(raw, cap);
                    // An aborted browser request may know only the original client version of its own skewed save.
                    let own_skewed = prev
                        .get("client_updated_at")
                        .and_then(Value::as_i64)
                        .is_some_and(|v| opts.own_versions.contains(&v));
                    if stored > base
                        && !own_skewed
                        && !opts.own_versions.contains(&raw)
                        && !opts.own_versions.contains(&stored)
                    {
                        let current = safe_json_loads(&py_str(&prev["payload_json"])).unwrap_or_default();
                        return Err(DbError::DraftStateConflict(Value::Object(current)));
                    }
                }
                if opts.limit_draft_history
                    && previous.as_ref().is_none_or(|p| updated_at >= self.trusted(get_i64(p, "updated_at"), cap))
                {
                    self.check_history_capacity(conn, user_id, payload, previous.as_ref())?;
                }
            }
            let mut payload = payload.clone();
            if skewed {
                payload.insert("updatedAt".into(), updated_at.into());
            }
            let encoded = dumps(&Value::Object(payload.clone()));
            let stored = conn.execute(
                &format!(
                    "
                INSERT INTO {table} (user_id, payload_json, updated_at)
                VALUES (?, ?, ?)
                ON CONFLICT(user_id) DO UPDATE SET
                    payload_json = excluded.payload_json,
                    updated_at = excluded.updated_at
                WHERE excluded.updated_at >= {table}.updated_at OR {table}.updated_at > ?4
                "
                ),
                params![user_id, encoded, updated_at, cap],
            )?;
            if is_draft && stored > 0 {
                if skewed
                    || previous.as_ref().and_then(|p| p.get("client_updated_at")).and_then(Value::as_i64).is_some()
                {
                    conn.execute(
                        "UPDATE user_draft_states SET client_updated_at = ? WHERE user_id = ?",
                        params![client_updated_at, user_id],
                    )?;
                }
                let before = previous.as_ref().map(|p| py_str(&p["payload_json"]));
                self.log_draft_save(conn, user_id, before.as_deref(), &encoded, &payload, opts.origin, false)?;
            }
            Ok(one_obj(conn, &format!("SELECT payload_json FROM {table} WHERE user_id = ?"), [user_id])?)
        })?;
        Ok(row.and_then(|r| safe_json_loads(&py_str(&r["payload_json"]))).unwrap_or_else(|| payload.clone()))
    }

    fn check_history_capacity(
        &self,
        conn: &Connection,
        user_id: i64,
        payload: &Obj,
        previous: Option<&Obj>,
    ) -> DbResult<()> {
        let empty = Vec::new();
        let games = payload.get("seriesGames").and_then(Value::as_array).unwrap_or(&empty);
        if games.len() as i64 <= self.personal_history_limit(conn, user_id)? {
            return Ok(());
        }
        let stored = previous.and_then(|p| safe_json_loads(get_str(p, "payload_json"))).unwrap_or_default();
        let slot = |g: &Value| {
            let game = g.as_object().cloned().unwrap_or_default();
            let (kind, key) = series_key(&game);
            let key = if kind == "name" { casefold(&key) } else { key };
            (kind, key, dumps(game.get("gameNumber").unwrap_or(&json!(1))))
        };
        let stored_games = stored.get("seriesGames").and_then(Value::as_array).cloned().unwrap_or_default();
        let known: HashSet<_> = stored_games.iter().map(slot).collect();
        let identity = |g: &Value| {
            let id = g.get("id")?.as_str()?.trim();
            (!id.is_empty()).then(|| (id.to_string(), dumps(g.get("gameNumber").unwrap_or(&json!(1)))))
        };
        // Legacy series may be identified by display names; editing those names preserves the game's stable id.
        let known_ids: HashSet<_> = stored_games.iter().filter_map(identity).collect();
        if games.len() > stored_games.len()
            || games.iter().any(|g| !known.contains(&slot(g)) && !identity(g).is_some_and(|id| known_ids.contains(&id)))
        {
            return value_err("history_full");
        }
        Ok(())
    }

    /// Store a tombstone strictly newer than any stored version so clock-skewed writes cannot survive a delete.
    fn clear_user_json_state(&self, table: &str, user_id: i64, origin: Option<&SaveOrigin>) -> DbResult<i64> {
        check_table(table)?;
        self.ensure_schema()?;
        let _guard = self.write_lock();
        self.tx(Begin::Immediate, |conn| {
            let existing =
                one_obj(conn, &format!("SELECT payload_json, updated_at FROM {table} WHERE user_id = ?"), [user_id])?;
            let prev_ts = self.trusted(existing.as_ref().map_or(0, |e| get_i64(e, "updated_at")), self.version_cap());
            let tombstone = self.now_ms().max(prev_ts + 1).min(MAX_EPOCH_MS);
            let encoded = dumps(&json!({"updatedAt": tombstone}));
            conn.execute(&upsert_sql(table), params![user_id, encoded, tombstone])?;
            if table == "user_draft_states" {
                conn.execute("UPDATE user_draft_states SET client_updated_at = NULL WHERE user_id = ?", [user_id])?;
            }
            if table == "user_draft_states"
                && let Some(e) = &existing
            {
                self.log_draft_save(
                    conn,
                    user_id,
                    Some(&py_str(&e["payload_json"])),
                    &encoded,
                    &Obj::new(),
                    origin,
                    true,
                )?;
            }
            Ok(tombstone)
        })
    }

    pub fn get_user_draft_state(&self, user_id: i64) -> DbResult<Option<Obj>> {
        self.get_user_json_state("user_draft_states", user_id)
    }

    /// Store the draft session. A `base_updated_at` older than the stored version raises `DraftStateConflict`,
    /// unless the stored version is in `own_versions` (saved by the same browser, which did not wait for the reply).
    pub fn save_user_draft_state(
        &self,
        user_id: i64,
        payload: &Obj,
        updated_at: i64,
        opts: &DraftSaveOptions,
    ) -> DbResult<Obj> {
        self.save_user_json_state("user_draft_states", user_id, payload, updated_at, opts)
    }

    pub fn clear_user_draft_state(&self, user_id: i64, origin: Option<&SaveOrigin>) -> DbResult<i64> {
        self.clear_user_json_state("user_draft_states", user_id, origin)
    }

    pub fn get_user_combat_builds(&self, user_id: i64) -> DbResult<Option<Obj>> {
        self.get_user_json_state("user_combat_builds", user_id)
    }

    pub fn save_user_combat_builds(&self, user_id: i64, payload: &Obj, updated_at: i64) -> DbResult<Obj> {
        self.save_user_json_state("user_combat_builds", user_id, payload, updated_at, &DraftSaveOptions::default())
    }

    pub fn clear_user_combat_builds(&self, user_id: i64) -> DbResult<()> {
        self.clear_user_json_state("user_combat_builds", user_id, None).map(|_| ())
    }

    pub fn get_user_practice_history(&self, user_id: i64) -> DbResult<Option<Obj>> {
        self.get_user_json_state("user_practice_histories", user_id)
    }

    pub fn save_user_practice_history(&self, user_id: i64, payload: &Obj, updated_at: i64) -> DbResult<Obj> {
        // One server time for this save: a skewed version and a skewed clear time must not end up a few ms apart.
        let now = self.now_ms();
        let cap = (now + MAX_CLOCK_SKEW_MS).min(MAX_EPOCH_MS);
        let updated_at = if updated_at > cap { now } else { updated_at };
        self.ensure_schema()?;
        let _guard = self.write_lock();
        self.tx(Begin::Immediate, |conn| {
            let row = one_obj(
                conn,
                "SELECT payload_json, updated_at FROM user_practice_histories WHERE user_id = ?",
                [user_id],
            )?;
            let mut healed = false;
            let existing = row.as_ref().and_then(|r| safe_json_loads(&py_str(&r["payload_json"])));
            let existing_updated_at = match row.as_ref().map_or(0, |r| get_i64(r, "updated_at")) {
                t if t > cap => now,
                t => t,
            };
            let ex = existing.clone().unwrap_or_default();
            // A stored clear time from a fast clock says nothing about when the clear really happened: it is dropped,
            // since counting it as now would hide the games this save brings. A fast clock clearing in this save
            // clears now. Either way the save that heals it is kept.
            let existing_cleared_at = match int_or_zero(ex.get("clearedAt").filter(|v| truthy(v))) {
                c if c > cap => {
                    healed = true;
                    0
                }
                c => c,
            };
            let incoming_cleared_at = match int_or_zero(payload.get("clearedAt").filter(|v| truthy(v))) {
                c if c > cap => {
                    healed = true;
                    now
                }
                c => c,
            };
            let effective_cleared_at = existing_cleared_at.max(incoming_cleared_at);
            if let Some(e) = &existing
                && !healed
                && effective_cleared_at > 0
                && updated_at < effective_cleared_at
            {
                return Ok(e.clone());
            }
            let dicts = |v: Option<&Value>| -> Vec<Obj> {
                v.and_then(Value::as_array).into_iter().flatten().filter_map(|e| e.as_object().cloned()).collect()
            };
            let strs = |v: Option<&Value>| -> Vec<String> {
                v.and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .filter_map(|d| d.as_str().filter(|s| !s.is_empty()).map(String::from))
                    .collect()
            };
            let existing_entries = dicts(ex.get("entries"));
            let incoming_entries = dicts(payload.get("entries"));
            let existing_deleted = strs(ex.get("deletedIds"));
            let incoming_deleted = strs(payload.get("deletedIds").filter(|v| truthy(v)));
            let mut deleted_ids: Vec<String> = Vec::new();
            for d in incoming_deleted.iter().chain(&existing_deleted) {
                if !deleted_ids.contains(d) {
                    deleted_ids.push(d.clone());
                }
            }
            deleted_ids.truncate(100);
            let deleted_set: HashSet<&String> = deleted_ids.iter().collect();
            if let Some(e) = &existing
                && incoming_entries.is_empty()
                && incoming_deleted.is_empty()
                && updated_at < existing_updated_at
            {
                return Ok(e.clone());
            }
            // Newer payload wins per entry id; distinct games from concurrent devices are preserved.
            let (primary, secondary) = if updated_at >= existing_updated_at {
                (&incoming_entries, &existing_entries)
            } else {
                (&existing_entries, &incoming_entries)
            };
            let mut merged: Vec<Obj> = Vec::new();
            let (mut seen_ids, mut seen_sigs) = (HashSet::new(), HashSet::new());
            let text = |e: &Obj, k: &str| {
                e.get(k).filter(|v| truthy(v)).map(|v| py_strip(&py_str(v)).to_string()).unwrap_or_default()
            };
            for entry in primary.iter().chain(secondary.iter()) {
                let eid = text(entry, "id");
                let sig = text(entry, "signature");
                if eid.is_empty() || deleted_set.contains(&eid) || seen_ids.contains(&eid) {
                    continue;
                }
                if effective_cleared_at > 0
                    && let Some(rec) = entry_recorded_ms(entry)
                    && rec < effective_cleared_at
                {
                    continue;
                }
                if !sig.is_empty() && seen_sigs.contains(&sig) {
                    continue;
                }
                seen_ids.insert(eid);
                if !sig.is_empty() {
                    seen_sigs.insert(sig);
                }
                merged.push(entry.clone());
            }
            let rec_key = |e: &Obj| e.get("recordedAt").filter(|v| truthy(v)).map(py_str).unwrap_or_default();
            merged.sort_by_key(|e| std::cmp::Reverse(rec_key(e)));
            merged.truncate(self.practice_history_limit_in(conn, user_id)?.max(0) as usize);
            let mut merged_updated_at = existing_updated_at.max(updated_at);
            let as_values = |v: &[Obj]| Value::Array(v.iter().cloned().map(Value::Object).collect());
            let changed = !py_eq(&as_values(&merged), &as_values(&existing_entries))
                || deleted_ids != existing_deleted
                || effective_cleared_at != existing_cleared_at;
            if existing.is_some() && changed && merged_updated_at <= existing_updated_at {
                // Server-issued monotonic bump so concurrent devices detect merges from older client clocks.
                merged_updated_at = (existing_updated_at + 1).max(self.now_ms()).min(MAX_EPOCH_MS);
            }
            let mut stored = Obj::new();
            stored.insert("entries".into(), as_values(&merged));
            stored.insert("updatedAt".into(), merged_updated_at.into());
            stored.insert("deletedIds".into(), json!(deleted_ids));
            stored.insert("clearedAt".into(), effective_cleared_at.into());
            conn.execute(
                &upsert_sql("user_practice_histories"),
                params![user_id, dumps(&Value::Object(stored.clone())), merged_updated_at],
            )?;
            Ok(stored)
        })
    }

    pub fn clear_user_practice_history(&self, user_id: i64) -> DbResult<i64> {
        self.ensure_schema()?;
        let _guard = self.write_lock();
        self.tx(Begin::Immediate, |conn| {
            let prev = one_obj(conn, "SELECT updated_at FROM user_practice_histories WHERE user_id = ?", [user_id])?
                .map_or(0, |r| get_i64(&r, "updated_at"));
            let prev = self.trusted(prev, self.version_cap());
            let tombstone = self.now_ms().max(prev + 1).min(MAX_EPOCH_MS);
            let cleared = json!({"entries": [], "updatedAt": tombstone, "clearedAt": tombstone, "deletedIds": []});
            conn.execute(&upsert_sql("user_practice_histories"), params![user_id, dumps(&cleared), tombstone])?;
            Ok(tombstone)
        })
    }

    pub fn get_user_tier_lists(&self, user_id: i64) -> DbResult<Option<Obj>> {
        self.get_user_json_state("user_tier_lists", user_id)
    }

    /// Store custom Tier Lists with atomic optimistic locking and a monotonic server timestamp.
    pub fn save_user_tier_lists(
        &self,
        user_id: i64,
        payload: &Obj,
        updated_at: i64,
        base_updated_at: Option<i64>,
    ) -> DbResult<Obj> {
        self.ensure_schema()?;
        let _guard = self.write_lock();
        self.tx(Begin::Immediate, |conn| {
            let previous =
                one_obj(conn, "SELECT payload_json, updated_at FROM user_tier_lists WHERE user_id = ?", [user_id])?;
            let stored_at = previous.as_ref().map(|p| get_i64(p, "updated_at"));
            // A base above the cap is a far-future version some device loaded: stale unless it is still the stored one.
            let cap = self.version_cap();
            if let Some(s) = stored_at
                && base_updated_at.is_none_or(|b| b < s || (b > cap && b != s))
            {
                let current = safe_json_loads(&py_str(&previous.unwrap()["payload_json"])).unwrap_or_default();
                return Err(DbError::DraftStateConflict(Value::Object(current)));
            }
            // A client version far ahead is not trusted: at the top of the range every save would get the same
            // version and the base check above could no longer see a stale device.
            let now = self.now_ms();
            let updated_at = updated_at.min(cap);
            let next_ts = match stored_at {
                Some(s) if s > cap => now.max(updated_at),
                Some(s) => now.max(updated_at).max(s + 1).min(MAX_EPOCH_MS),
                None => {
                    if updated_at > 0 {
                        updated_at
                    } else {
                        now
                    }
                }
            };
            let mut copy = payload.clone();
            copy.insert("updatedAt".into(), next_ts.into());
            conn.execute(
                &upsert_sql("user_tier_lists"),
                params![user_id, dumps(&Value::Object(copy.clone())), next_ts],
            )?;
            Ok(copy)
        })
    }
}
