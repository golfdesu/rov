//! Log of saved-game changes and a 30-day copy of deleted games.

use std::collections::HashSet;
use std::sync::LazyLock;

use chrono::TimeZone;
use indexmap::IndexMap;
use regex::Regex;
use rusqlite::{Connection, params, params_from_iter};
use serde_json::{Value, json};

use crate::conn::Begin;
use crate::teams::{as_obj, json_sql, recorded_team_names, series_key, set_recorded_team_names};
use crate::util::{Obj, all_obj, dumps, get_i64, get_str, one_obj, py_eq_opt, py_str, scalar_i64, truthy, truthy_opt};
use crate::{
    DbResult, MAX_EPOCH_MS, TEAM_HISTORY_LIMIT, UserDatabase, lookup_err, permission_err, py_strip, thailand_tz,
    value_err,
};

pub const HISTORY_EVENT_RETENTION_DAYS: i64 = 90;
pub const DELETED_GAME_RETENTION_DAYS: i64 = 30;
pub const RESTORED_HISTORY_MAX: i64 = 500;
const DAY_MS: i64 = 86_400_000;
const REJECTION_REPEAT_MS: i64 = 10 * 60_000;
const LOGGED_GAMES_MAX: usize = 100;
const DRAFT_FIELDS: [&str; 4] = ["bluePicks", "redPicks", "blueBans", "redBans"];
static BUILD_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new("^[A-Za-z0-9_-]{1,32}$").unwrap());
static MOBILE_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new("Mobi|Android|iPhone|iPad").unwrap());

/// Where a save came from. `removed` maps a game id to the button that removed it.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct SaveOrigin {
    pub build: Option<String>,
    pub device: Option<String>,
    pub removed: IndexMap<String, String>,
}

impl SaveOrigin {
    pub fn from_headers(build: Option<&str>, user_agent: Option<&str>) -> Self {
        let agent = user_agent.unwrap_or("");
        let device =
            (!agent.is_empty()).then(|| if MOBILE_RE.is_match(agent) { "mobile" } else { "desktop" }.to_string());
        let build = build.filter(|b| BUILD_RE.is_match(b)).map(String::from);
        Self { build, device, removed: IndexMap::new() }
    }
}

fn account_name(text: &str) -> String {
    py_strip(text).trim_start_matches('@').to_lowercase()
}

#[derive(serde::Deserialize)]
struct SessionGamesRaw<'a> {
    #[serde(borrow, rename = "seriesGames")]
    series_games: Option<&'a serde_json::value::RawValue>,
}

/// The raw JSON slice of `seriesGames` inside an encoded draft session, independent of key order.
fn games_text(encoded: &str) -> Option<&str> {
    serde_json::from_str::<SessionGamesRaw<'_>>(encoded).ok()?.series_games.map(|raw| raw.get())
}

/// Python `repr()` of a str.
fn py_repr_str(s: &str) -> String {
    let quote = if s.contains('\'') && !s.contains('"') { '"' } else { '\'' };
    let mut out = String::from(quote);
    for c in s.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if c == quote => {
                out.push('\\');
                out.push(c);
            }
            c if (c as u32) < 0x20 || c as u32 == 0x7f => out.push_str(&format!("\\x{:02x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push(quote);
    out
}

/// Python `repr()` of a JSON scalar.
fn py_repr_value(v: &Value) -> String {
    match v {
        Value::String(s) => py_repr_str(s),
        other => py_str(other),
    }
}

/// (series kind, series key, game number) of a game, as Python's `_game_slot` tuple.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(crate) struct Slot(String, String, String);

fn number_key(v: &Value) -> String {
    match v.as_f64() {
        Some(f) if v.is_number() && f.fract() == 0.0 && f.abs() < 9e15 => (f as i64).to_string(),
        Some(_) if v.is_boolean() => i64::from(v.as_bool() == Some(true)).to_string(),
        _ => py_repr_value(v),
    }
}

pub(crate) fn game_slot(game: &Obj) -> Slot {
    let (kind, key) = series_key(game);
    Slot(kind, key, number_key(game.get("gameNumber").unwrap_or(&json!(1))))
}

/// `str(slot)`: the Python repr of the slot tuple.
fn slot_repr(game: &Obj) -> String {
    let (kind, key) = series_key(game);
    let number = game.get("gameNumber").cloned().unwrap_or(json!(1));
    format!("({}, {}, {})", py_repr_str(&kind), py_repr_str(&key), py_repr_value(&number))
}

fn falsy_none(v: Option<&Value>) -> Option<&Value> {
    v.filter(|x| truthy(x))
}

impl UserDatabase {
    /// Delete expired rows, at most once per day.
    fn prune_history_log(&self, conn: &Connection) -> rusqlite::Result<()> {
        let now = self.now_ms();
        let mut day = self.history_pruned_day.lock().unwrap_or_else(|p| p.into_inner());
        if *day == Some(now.div_euclid(DAY_MS)) {
            return Ok(());
        }
        conn.execute("DELETE FROM history_events WHERE created_at < ?", [now - HISTORY_EVENT_RETENTION_DAYS * DAY_MS])?;
        conn.execute("DELETE FROM deleted_games WHERE deleted_at < ?", [now - DELETED_GAME_RETENTION_DAYS * DAY_MS])?;
        *day = Some(now.div_euclid(DAY_MS));
        Ok(())
    }

    pub(crate) fn game_label(game: &Obj) -> String {
        let name =
            falsy_none(game.get("seriesTitle")).or(falsy_none(game.get("seriesName"))).map(py_str).unwrap_or_default();
        let number = game.get("gameNumber").map_or_else(|| "?".to_string(), py_str);
        py_strip(&format!("{name} G{number}")).chars().take(100).collect()
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn add_history_event(
        &self,
        conn: &Connection,
        user_id: i64,
        action: &str,
        cause: &str,
        games: &[Value],
        scope: &str,
        actor_id: Option<i64>,
        before: Option<i64>,
        after: Option<i64>,
        origin: Option<&SaveOrigin>,
    ) -> rusqlite::Result<()> {
        let logged = Value::Array(games.iter().take(LOGGED_GAMES_MAX).cloned().collect());
        conn.execute(
            "
            INSERT INTO history_events (created_at, user_id, actor_id, scope, action, cause, game_count,
                                        games_before, games_after, games_json, client_build, device)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ",
            params![
                self.now_ms(),
                user_id,
                actor_id,
                scope,
                action,
                cause,
                games.len() as i64,
                before,
                after,
                dumps(&logged),
                origin.and_then(|o| o.build.clone()),
                origin.and_then(|o| o.device.clone()),
            ],
        )?;
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn keep_deleted_game(
        &self,
        conn: &Connection,
        user_id: i64,
        source_id: &str,
        cause: &str,
        game_json: &str,
        scope: &str,
        tier: Option<&str>,
        author_id: Option<i64>,
    ) -> rusqlite::Result<()> {
        conn.execute(
            "
            INSERT INTO deleted_games (deleted_at, user_id, scope, tier, author_id, source_id, cause, game_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ",
            params![self.now_ms(), user_id, scope, tier, author_id, source_id, cause, game_json],
        )?;
        Ok(())
    }

    /// Log how a draft save changed the saved games. Most saves only move the board and stop at the text check.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn log_draft_save(
        &self,
        conn: &Connection,
        user_id: i64,
        previous: Option<&str>,
        encoded: &str,
        payload: &Obj,
        origin: Option<&SaveOrigin>,
        cleared: bool,
    ) -> rusqlite::Result<()> {
        self.prune_history_log(conn)?;
        let stored_text = previous.filter(|p| !p.is_empty()).and_then(games_text);
        if stored_text.is_some() && stored_text == games_text(encoded) {
            return Ok(());
        }
        let by_id = |games: Option<&Value>| -> IndexMap<String, Obj> {
            let mut out = IndexMap::new();
            for g in games.and_then(Value::as_array).into_iter().flatten() {
                let Some(game) = g.as_object() else { continue };
                let id = match falsy_none(game.get("id")) {
                    Some(v) => py_str(v),
                    None => format!("slot:{}", slot_repr(game)),
                };
                out.insert(id, game.clone());
            }
            out
        };
        let old = match previous.filter(|p| !p.is_empty()) {
            Some(p) => by_id(crate::safe_json_loads(p).unwrap_or_default().get("seriesGames")),
            None => IndexMap::new(),
        };
        let new = by_id(payload.get("seriesGames"));
        let added: Vec<&String> = new.keys().filter(|g| !old.contains_key(*g)).collect();
        let mut added_slots: IndexMap<Slot, &String> = IndexMap::new();
        for gid in &added {
            added_slots.insert(game_slot(&new[*gid]), gid);
        }
        let default_origin = SaveOrigin::default();
        let origin = origin.unwrap_or(&default_origin);
        let mut changes: IndexMap<(String, String), Vec<Value>> = IndexMap::new();
        let mut replacements: HashSet<&String> = HashSet::new();
        for (gid, game) in &old {
            if let Some(current) = new.get(gid) {
                let mut keys: Vec<&String> =
                    game.keys().chain(current.keys()).collect::<HashSet<_>>().into_iter().collect();
                keys.sort();
                let fields: Vec<&String> = keys
                    .into_iter()
                    .filter(|k| !py_eq_opt(falsy_none(game.get(*k)), falsy_none(current.get(*k))))
                    .collect();
                if !fields.is_empty() {
                    let entry = json!({"id": gid, "label": Self::game_label(current), "fields": fields});
                    changes.entry(("edited".into(), "save".into())).or_default().push(entry);
                }
                continue;
            }
            let successor = added_slots.get(&game_slot(game)).copied();
            let (action, cause) = if cleared {
                ("removed", "clear_all".to_string())
            } else if let Some(button) = origin.removed.get(gid) {
                ("removed", format!("delete_{button}"))
            } else if let Some(s) = successor {
                // Saving a game number again gives the game a new id.
                replacements.insert(s);
                ("replaced", "save".to_string())
            } else {
                ("removed", if origin.build.is_some() { "unknown" } else { "old_client" }.to_string())
            };
            changes
                .entry((action.into(), cause.clone()))
                .or_default()
                .push(json!({"id": gid, "label": Self::game_label(game)}));
            let differs = || {
                let next = &new[successor.unwrap()];
                DRAFT_FIELDS.iter().any(|k| !py_eq_opt(game.get(*k), next.get(*k)))
            };
            if action == "removed" || differs() {
                let text = dumps(&Value::Object(game.clone()));
                self.keep_deleted_game(conn, user_id, gid, &cause, &text, "personal", None, Some(user_id))?;
            }
        }
        let fresh: Vec<Value> = added
            .iter()
            .filter(|g| !replacements.contains(**g))
            .map(|g| json!({"id": g, "label": Self::game_label(&new[*g])}))
            .collect();
        if !fresh.is_empty() {
            changes.insert(("added".into(), "save".into()), fresh);
        }
        for ((action, cause), games) in &changes {
            self.add_history_event(
                conn,
                user_id,
                action,
                cause,
                games,
                "personal",
                Some(user_id),
                Some(old.len() as i64),
                Some(new.len() as i64),
                Some(origin),
            )?;
        }
        Ok(())
    }

    /// Log a refused save. A browser may repeat it on every pick, so one row stands for ten minutes.
    pub fn record_rejected_save(
        &self,
        user_id: i64,
        cause: &str,
        stored: Option<i64>,
        sent: i64,
        origin: Option<&SaveOrigin>,
    ) -> DbResult<()> {
        self.ensure_schema()?;
        let _guard = self.write_lock();
        self.tx(Begin::Immediate, |conn| {
            let repeated = crate::util::exists(
                conn,
                "
                SELECT 1 FROM history_events
                WHERE user_id = ? AND action = 'rejected' AND cause = ? AND created_at > ?
                ",
                params![user_id, cause, self.now_ms() - REJECTION_REPEAT_MS],
            )?;
            if !repeated {
                self.add_history_event(
                    conn,
                    user_id,
                    "rejected",
                    cause,
                    &[],
                    "personal",
                    Some(user_id),
                    stored,
                    Some(sent),
                    origin,
                )?;
            }
            Ok(())
        })
    }

    /// Newest events for the owner dashboard, with the number of unexplained losses in the last seven days.
    pub fn get_history_events(
        &self,
        username: Option<&str>,
        only_unknown: bool,
        limit: i64,
    ) -> DbResult<(Vec<Obj>, i64)> {
        self.ensure_schema()?;
        let mut wheres = Vec::new();
        let mut p: Vec<Value> = Vec::new();
        if let Some(name) = username.filter(|u| !py_strip(u).is_empty()) {
            wheres.push("u.username = ?");
            p.push(account_name(name).into());
        }
        if only_unknown {
            wheres.push("e.action = 'removed' AND e.cause = 'unknown'");
        }
        let filter = if wheres.is_empty() { String::new() } else { format!("WHERE {}", wheres.join(" AND ")) };
        p.push(limit.into());
        let (rows, unknown) = self.deferred_tx(|conn| {
            let mut stmt = conn.prepare(&format!(
                "
                SELECT e.id, e.created_at, e.scope, e.action, e.cause, e.game_count, e.games_before, e.games_after,
                       e.games_json, e.client_build, e.device, u.username, a.username AS actor
                FROM history_events e
                JOIN users u ON u.id = e.user_id LEFT JOIN users a ON a.id = e.actor_id
                {filter} ORDER BY e.id DESC LIMIT ?
                "
            ))?;
            let rows: Vec<Obj> = stmt
                .query_map(params_from_iter(p.iter().map(json_sql)), crate::util::row_obj)?
                .collect::<Result<_, _>>()?;
            let unknown = scalar_i64(
                conn,
                "
                SELECT COUNT(*) FROM history_events
                WHERE created_at > ? AND action = 'removed' AND cause = 'unknown'
                ",
                [self.now_ms() - 7 * DAY_MS],
            )?;
            Ok((rows, unknown))
        })?;
        let items = rows
            .into_iter()
            .map(|mut item| {
                let games = item
                    .shift_remove("games_json")
                    .map_or(Value::Null, |g| serde_json::from_str(g.as_str().unwrap_or("null")).unwrap_or(Value::Null));
                item.insert("games".into(), games);
                let secs = get_i64(&item, "created_at").div_euclid(1000);
                let moment = thailand_tz().timestamp_opt(secs, 0).unwrap();
                item.insert("created_at".into(), moment.format("%Y-%m-%dT%H:%M:%S%:z").to_string().into());
                item
            })
            .collect();
        Ok((items, unknown))
    }

    pub fn list_deleted_games(&self, username: &str) -> DbResult<Vec<Obj>> {
        self.ensure_schema()?;
        let rows = self.deferred_tx(|conn| {
            Ok(all_obj(
                conn,
                "
                SELECT d.* FROM deleted_games d JOIN users u ON u.id = d.user_id
                WHERE u.username = ? ORDER BY d.id DESC
                ",
                [account_name(username)],
            )?)
        })?;
        Ok(rows
            .into_iter()
            .map(|mut r| {
                let label = Self::game_label(&parse_obj(get_str(&r, "game_json")));
                r.insert("label".into(), label.into());
                r
            })
            .collect())
    }

    /// Put deleted games back without touching the others. Returns the labels of the restored games.
    pub fn restore_deleted_games(&self, username: &str, row_ids: &[i64]) -> DbResult<Vec<String>> {
        self.ensure_schema()?;
        let _guard = self.write_lock();
        self.tx(Begin::Immediate, |conn| {
            let Some(user) = one_obj(conn, "SELECT id FROM users WHERE username = ?", [account_name(username)])? else {
                return lookup_err("account not found");
            };
            let uid = get_i64(&user, "id");
            let mut seen = HashSet::new();
            let mut rows = Vec::new();
            for id in row_ids.iter().filter(|id| seen.insert(**id)) {
                let Some(row) =
                    one_obj(conn, "SELECT * FROM deleted_games WHERE id = ? AND user_id = ?", params![id, uid])?
                else {
                    return lookup_err(format!("deleted game {id} not found for this account"));
                };
                rows.push(row);
            }
            let personal: Vec<Obj> = rows.iter().filter(|r| get_str(r, "scope") == "personal").cloned().collect();
            let team: Vec<Obj> = rows.iter().filter(|r| get_str(r, "scope") == "team").cloned().collect();
            let mut restored =
                self.restore_personal_games(conn, uid, &personal, "support", RESTORED_HISTORY_MAX, false, None)?;
            restored.extend(self.restore_team_games(conn, uid, &team, "support", None, None)?);
            self.mark_restored(conn, &rows)?;
            Ok(restored.iter().map(|g| py_str(&g["label"])).collect())
        })
    }

    fn mark_restored(&self, conn: &Connection, rows: &[Obj]) -> rusqlite::Result<()> {
        let now = self.now_ms();
        for row in rows {
            conn.execute("UPDATE deleted_games SET restored_at = ? WHERE id = ?", params![now, get_i64(row, "id")])?;
        }
        Ok(())
    }

    /// The account that owns this trash and its games, newest first, each with its status for this user.
    fn trash(
        &self,
        conn: &Connection,
        user_id: i64,
        scope: &str,
        enforce_plan: bool,
    ) -> DbResult<(i64, Vec<(Obj, &'static str)>)> {
        let now = self.now();
        let mut owner_id = user_id;
        let mut filters = "";
        let mut p: Vec<Value> = Vec::new();
        let mut present: HashSet<(Option<i64>, Option<String>)> = HashSet::new();
        let mut taken: HashSet<Slot> = HashSet::new();
        if scope == "team" {
            let Some(team) = Self::active_business(conn, user_id, now)? else {
                return permission_err("membership_required");
            };
            owner_id = team.owner_id;
            filters = "AND tier = ? AND (author_id = ? OR ?)";
            p = vec![team.tier.clone().into(), user_id.into(), i64::from(team.is_owner).into()];
            for r in all_obj(
                conn,
                "SELECT author_id, source_id FROM team_history WHERE owner_id = ? AND tier = ?",
                params![owner_id, &team.tier],
            )? {
                present.insert((r["author_id"].as_i64(), r["source_id"].as_str().map(String::from)));
            }
        } else {
            let (_, games, _) = Self::stored_personal_games(conn, user_id)?;
            for g in &games {
                let game = as_obj(g);
                present.insert((Some(user_id), game.get("id").map(py_str)));
                taken.insert(game_slot(&game));
            }
        }
        let mut all_p: Vec<Value> =
            vec![owner_id.into(), scope.into(), (self.now_ms() - DELETED_GAME_RETENTION_DAYS * DAY_MS).into()];
        all_p.extend(p);
        all_p.push(RESTORED_HISTORY_MAX.into());
        let mut stmt = conn.prepare(&format!(
            "
            SELECT * FROM deleted_games
            WHERE user_id = ? AND scope = ? AND cause != 'save' AND restored_at IS NULL AND deleted_at >= ? {filters}
            ORDER BY id DESC LIMIT ?
            "
        ))?;
        let rows: Vec<Obj> = stmt
            .query_map(params_from_iter(all_p.iter().map(json_sql)), crate::util::row_obj)?
            .collect::<Result<_, _>>()?;
        let needs_pass = enforce_plan && !self.is_paid_user(conn, user_id, now)?;
        let mut trash = Vec::new();
        for row in rows {
            let key = (row["author_id"].as_i64(), row["source_id"].as_str().map(String::from));
            if !present.insert(key) {
                continue;
            }
            let status = if needs_pass && get_str(&row, "cause") != "unknown" {
                "pass_required"
            } else if taken.contains(&game_slot(&parse_obj(get_str(&row, "game_json")))) {
                "number_taken"
            } else {
                "ready"
            };
            trash.push((row, status));
        }
        Ok((owner_id, trash))
    }

    /// Deleted games this user can see, with the parts a list needs.
    pub fn list_trash(&self, user_id: i64, scope: &str, enforce_plan: bool) -> DbResult<Vec<Obj>> {
        self.ensure_schema()?;
        let (_, trash) = self.deferred_tx(|conn| self.trash(conn, user_id, scope, enforce_plan))?;
        Ok(trash
            .into_iter()
            .map(|(row, status)| {
                let game = parse_obj(get_str(&row, "game_json"));
                let or = |k: &str, d: Value| falsy_none(game.get(k)).cloned().unwrap_or(d);
                let (blue, red) = (or("blueTeamName", "BLUE".into()), or("redTeamName", "RED".into()));
                let series = falsy_none(game.get("seriesTitle"))
                    .or(falsy_none(game.get("seriesName")))
                    .cloned()
                    .unwrap_or_else(|| format!("{} vs {}", py_str(&blue), py_str(&red)).into());
                let deleted_at = get_i64(&row, "deleted_at");
                let mut m = Obj::new();
                m.insert("id".into(), row["id"].clone());
                m.insert("deleted_at".into(), deleted_at.into());
                m.insert("expires_at".into(), (deleted_at + DELETED_GAME_RETENTION_DAYS * DAY_MS).into());
                m.insert("lost".into(), (get_str(&row, "cause") == "unknown").into());
                m.insert("status".into(), status.into());
                m.insert("series".into(), series);
                m.insert("game_number".into(), game.get("gameNumber").cloned().unwrap_or(json!(1)));
                m.insert("blue_team".into(), blue);
                m.insert("red_team".into(), red);
                m.insert("blue_picks".into(), or("bluePicks", json!([])));
                m.insert("red_picks".into(), or("redPicks", json!([])));
                m
            })
            .collect())
    }

    /// Put a user's own choice of deleted games back and return their game ids.
    pub fn restore_from_trash(
        &self,
        user_id: i64,
        scope: &str,
        row_ids: &[i64],
        enforce_plan: bool,
        origin: Option<&SaveOrigin>,
    ) -> DbResult<Vec<String>> {
        self.ensure_schema()?;
        let _guard = self.write_lock();
        self.tx(Begin::Immediate, |conn| {
            let (owner_id, trash) = self.trash(conn, user_id, scope, enforce_plan)?;
            let wanted: HashSet<i64> = row_ids.iter().copied().collect();
            let chosen: Vec<&(Obj, &str)> = trash.iter().filter(|(r, _)| wanted.contains(&get_i64(r, "id"))).collect();
            if chosen.iter().any(|(_, s)| *s == "pass_required") {
                return permission_err("pass_required");
            }
            let rows: Vec<Obj> = chosen.iter().filter(|(_, s)| *s == "ready").map(|(r, _)| r.clone()).collect();
            let restored = if scope == "team" {
                self.restore_team_games(conn, owner_id, &rows, "user", Some(user_id), origin)?
            } else {
                let limit =
                    if enforce_plan { self.personal_history_limit(conn, user_id)? } else { RESTORED_HISTORY_MAX };
                self.restore_personal_games(conn, user_id, &rows, "user", limit, true, origin)?
            };
            let ids: HashSet<String> = restored.iter().map(|g| py_str(&g["id"])).collect();
            let done: Vec<Obj> = rows.into_iter().filter(|r| ids.contains(get_str(r, "source_id"))).collect();
            self.mark_restored(conn, &done)?;
            Ok(restored.iter().map(|g| py_str(&g["id"])).collect())
        })
    }

    /// (state, its saved games, updated_at) of a user's draft session.
    pub(crate) fn stored_personal_games(conn: &Connection, user_id: i64) -> rusqlite::Result<(Obj, Vec<Value>, i64)> {
        let saved =
            one_obj(conn, "SELECT payload_json, updated_at FROM user_draft_states WHERE user_id = ?", [user_id])?;
        let state = saved.as_ref().and_then(|s| crate::safe_json_loads(get_str(s, "payload_json"))).unwrap_or_default();
        let games =
            state.get("seriesGames").filter(|g| truthy(g)).and_then(Value::as_array).cloned().unwrap_or_default();
        Ok((state, games, saved.map_or(0, |s| get_i64(&s, "updated_at"))))
    }

    /// Give a restored game the names its match has now; they may have changed since it was deleted.
    fn match_series(game: Obj, games: &[Value]) -> Obj {
        let key = series_key(&game);
        let Some(sibling) = games.iter().map(as_obj).find(|g| series_key(g) == key) else { return game };
        let mut keys = vec!["seriesTitle", "tournament"];
        if truthy_opt(sibling.get("gameNameShared")) {
            keys.extend(["gameName", "gameNameShared"]);
        }
        let mut game = game;
        for k in keys {
            if let Some(v) = sibling.get(k) {
                game.insert(k.into(), v.clone());
            }
        }
        if truthy_opt(sibling.get("teamNamesShared")) {
            return set_recorded_team_names(&game, &recorded_team_names(&sibling));
        }
        game
    }

    #[allow(clippy::too_many_arguments)]
    fn restore_personal_games(
        &self,
        conn: &Connection,
        user_id: i64,
        rows: &[Obj],
        cause: &str,
        limit: i64,
        one_per_number: bool,
        origin: Option<&SaveOrigin>,
    ) -> DbResult<Vec<Value>> {
        let (state, mut games, stored_version) = Self::stored_personal_games(conn, user_id)?;
        let before = games.len() as i64;
        let mut known: HashSet<Option<String>> = games.iter().map(|g| g.get("id").map(py_str)).collect();
        let mut slots: HashSet<Slot> = games.iter().map(|g| game_slot(&as_obj(g))).collect();
        let mut added: Vec<Value> = Vec::new();
        for row in rows {
            let game = parse_obj(get_str(row, "game_json"));
            let source = get_str(row, "source_id").to_string();
            if known.contains(&Some(source.clone())) || (one_per_number && slots.contains(&game_slot(&game))) {
                continue;
            }
            let game = Self::match_series(game, &games);
            games.insert(added.len(), Value::Object(game.clone()));
            known.insert(Some(source.clone()));
            slots.insert(game_slot(&game));
            added.push(json!({"id": source, "label": Self::game_label(&game)}));
        }
        if added.is_empty() {
            return Ok(Vec::new());
        }
        if games.len() as i64 > limit {
            return value_err("history_full");
        }
        // A newer version makes an open tab merge the restored games instead of overwriting them.
        let version = self.now_ms().max(stored_version + 1).min(MAX_EPOCH_MS);
        let mut new_state: Obj = state.into_iter().filter(|(k, _)| k != "seriesGames" && k != "updatedAt").collect();
        new_state.insert("seriesGames".into(), Value::Array(games.clone()));
        new_state.insert("updatedAt".into(), version.into());
        conn.execute(
            "
            INSERT INTO user_draft_states (user_id, payload_json, updated_at) VALUES (?, ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at,
                client_updated_at = NULL
            ",
            params![user_id, dumps(&Value::Object(new_state)), version],
        )?;
        let actor = (cause == "user").then_some(user_id);
        self.add_history_event(
            conn,
            user_id,
            "restored",
            cause,
            &added,
            "personal",
            actor,
            Some(before),
            Some(games.len() as i64),
            origin,
        )?;
        Ok(added)
    }

    /// Restore team games tier by tier (Python iterates a set of tiers; here they go in first-seen order).
    fn restore_team_games(
        &self,
        conn: &Connection,
        owner_id: i64,
        rows: &[Obj],
        cause: &str,
        actor_id: Option<i64>,
        origin: Option<&SaveOrigin>,
    ) -> DbResult<Vec<Value>> {
        let mut tiers: Vec<String> = Vec::new();
        for r in rows {
            let t = get_str(r, "tier").to_string();
            if !tiers.contains(&t) {
                tiers.push(t);
            }
        }
        let mut restored = Vec::new();
        for tier in tiers {
            let mut meta = Self::team_history_metadata(conn, owner_id, &tier)?;
            let mut added = Vec::new();
            for row in rows.iter().filter(|r| get_str(r, "tier") == tier) {
                let game = Self::apply_team_history_metadata(&parse_obj(get_str(row, "game_json")), &mut meta);
                let inserted = conn.execute(
                    "
                    INSERT OR IGNORE INTO team_history (owner_id, tier, author_id, source_id, game_json)
                    VALUES (?, ?, ?, ?, ?)
                    ",
                    params![
                        owner_id,
                        tier,
                        row["author_id"].as_i64(),
                        get_str(row, "source_id"),
                        dumps(&Value::Object(game.clone()))
                    ],
                )?;
                if inserted > 0 {
                    added.push(json!({"id": get_str(row, "source_id"), "label": Self::game_label(&game)}));
                }
            }
            if added.is_empty() {
                continue;
            }
            let total = scalar_i64(
                conn,
                "SELECT COUNT(*) FROM team_history WHERE owner_id = ? AND tier = ?",
                params![owner_id, tier],
            )?;
            if total > TEAM_HISTORY_LIMIT {
                return value_err("history_full");
            }
            self.log_team_games(conn, owner_id, &tier, actor_id, "restored", cause, &added, origin)?;
            restored.extend(added);
        }
        Ok(restored)
    }
}

pub(crate) fn parse_obj(text: &str) -> Obj {
    serde_json::from_str::<Value>(text).ok().as_ref().map(as_obj).unwrap_or_default()
}
