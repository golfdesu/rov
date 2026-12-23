//! Duo/Business teams, shared team history, hero pools and the Ranked comfort pool.

use indexmap::IndexMap;
use rusqlite::{Connection, params, params_from_iter};
use serde_json::{Value, json};

use crate::conn::Begin;
use crate::history_log::SaveOrigin;
use crate::util::{Obj, all_obj, casefold, dumps, get_i64, get_str, one_obj, py_str, scalar_i64, truthy, truthy_opt};
use crate::{
    DbError, DbResult, FREE_HERO_POOL_LIMIT, HERO_POOL_LANES, PAID_HERO_POOL_LIMIT, RANKED_POOL_LANE_LIMIT,
    TEAM_HERO_POOL_LIMIT, TEAM_HISTORY_LIMIT, UserDatabase, group_capacity, lookup_err, normalize_username,
    pass_tier_name, permission_err, py_strip, safe_json_loads, value_err,
};

pub(crate) type SeriesKey = (String, String);
/// Team history games by row id: (author_id, game).
type TeamGames = IndexMap<i64, (Value, Obj)>;
/// (series metadata, tournaments by id, recorded team names) of one team history.
pub(crate) type TeamMetadata = (IndexMap<SeriesKey, Obj>, IndexMap<String, Value>, IndexMap<SeriesKey, Obj>);

pub(crate) fn as_obj(v: &Value) -> Obj {
    v.as_object().cloned().unwrap_or_default()
}

fn parse_game(text: &str) -> Obj {
    serde_json::from_str::<Value>(text).ok().as_ref().map(as_obj).unwrap_or_default()
}

/// The match a game belongs to: ("id", seriesId) or ("name", matchup).
pub(crate) fn series_key(game: &Obj) -> SeriesKey {
    if let Some(id) = game.get("seriesId").filter(|v| truthy(v)) {
        return ("id".into(), py_str(id));
    }
    let name = py_strip(crate::util::str_or(game, "seriesName", ""));
    if !name.is_empty() {
        return ("name".into(), name.to_string());
    }
    let side = |k: &str, d: &'static str| match py_strip(crate::util::str_or(game, k, "")) {
        "" => d.to_string(),
        s => s.to_string(),
    };
    let (blue, red) = (side("blueTeamName", "BLUE"), side("redTeamName", "RED"));
    if game.get("blueSideTeam").and_then(Value::as_str) == Some("B") {
        ("name".into(), format!("{red} vs {blue}"))
    } else {
        ("name".into(), format!("{blue} vs {red}"))
    }
}

pub(crate) fn recorded_team_names(game: &Obj) -> Obj {
    let get = |k: &str| game.get(k).cloned().unwrap_or(Value::Null);
    let (a, b) = if game.get("blueSideTeam").and_then(Value::as_str) == Some("B") {
        (get("redTeamName"), get("blueTeamName"))
    } else {
        (get("blueTeamName"), get("redTeamName"))
    };
    let mut m = Obj::new();
    m.insert("teamAName".into(), a);
    m.insert("teamBName".into(), b);
    m
}

pub(crate) fn set_recorded_team_names(game: &Obj, teams: &Obj) -> Obj {
    let swapped = game.get("blueSideTeam").and_then(Value::as_str) == Some("B");
    let mut out = game.clone();
    if !truthy_opt(game.get("seriesId")) {
        out.insert("seriesName".into(), series_key(game).1.into());
    }
    let pick = |k: &str| teams.get(k).cloned().unwrap_or(Value::Null);
    out.insert("blueTeamName".into(), pick(if swapped { "teamBName" } else { "teamAName" }));
    out.insert("redTeamName".into(), pick(if swapped { "teamAName" } else { "teamBName" }));
    out.insert("teamNamesShared".into(), true.into());
    out
}

fn sanitize_lanes(lanes: &Obj, cap: usize) -> Obj {
    let mut out = Obj::new();
    for lane in HERO_POOL_LANES {
        let mut clean: Vec<Value> = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for raw in lanes.get(lane).and_then(Value::as_array).into_iter().flatten() {
            let hero = py_strip(&py_str(raw)).to_string();
            if hero.is_empty() || hero.chars().count() > 64 || !seen.insert(hero.clone()) {
                continue;
            }
            clean.push(hero.into());
            if clean.len() >= cap {
                break;
            }
        }
        out.insert(lane.into(), Value::Array(clean));
    }
    out
}

fn row_to_hero_pool(row: &Obj) -> Obj {
    let raw = safe_json_loads(get_str(row, "lanes_json")).unwrap_or_default();
    let lanes: Obj =
        HERO_POOL_LANES.iter().map(|l| (l.to_string(), raw.get(*l).cloned().unwrap_or_else(|| json!([])))).collect();
    let mut out = Obj::new();
    out.insert("id".into(), get_i64(row, "id").into());
    out.insert("scope".into(), py_str(&row["scope"]).into());
    out.insert("team_name".into(), py_str(&row["team_name"]).into());
    out.insert("lanes".into(), Value::Object(lanes));
    out.insert("updated_at".into(), get_i64(row, "updated_at").into());
    out
}

fn ranked_pool_from_row(row: &Obj) -> Obj {
    let position = py_str(&row["position"]);
    let position = if HERO_POOL_LANES.contains(&position.as_str()) { position } else { "DS_Lane".into() };
    let mode = py_str(&row["mode"]);
    let mode = if ["off", "boost", "only"].contains(&mode.as_str()) { mode } else { "boost".into() };
    let raw = safe_json_loads(get_str(row, "lanes_json")).unwrap_or_default();
    let mut out = Obj::new();
    out.insert("position".into(), position.into());
    out.insert("mode".into(), mode.into());
    out.insert("lanes".into(), Value::Object(sanitize_lanes(&raw, RANKED_POOL_LANE_LIMIT)));
    out.insert("updated_at".into(), get_i64(row, "updated_at").max(0).into());
    out
}

fn team_key(team: &Obj) -> (i64, String) {
    (get_i64(team, "owner_id"), get_str(team, "tier").to_string())
}

impl UserDatabase {
    pub fn team_overview(&self, user_id: i64) -> DbResult<Obj> {
        self.ensure_schema()?;
        self.deferred_tx(|conn| {
            let now = self.now();
            let team = Self::active_team(conn, user_id, now)?;
            let received = all_obj(
                conn,
                "
                SELECT i.owner_id, u.username AS owner_username, i.tier
                FROM team_invites i JOIN users u ON u.id = i.owner_id
                JOIN billing_passes b ON b.user_id = i.owner_id AND b.tier = i.tier
                WHERE i.user_id = ? AND i.expires_at > ? AND b.expires_at > ?
                ORDER BY i.expires_at
                ",
                params![user_id, now, now],
            )?;
            let received: Vec<Value> = received.into_iter().map(Value::Object).collect();
            let mut out = Obj::new();
            let Some(team) = team else {
                out.insert("team".into(), Value::Null);
                out.insert("received".into(), received.into());
                return Ok(out);
            };
            let (owner_id, tier) = team_key(&team);
            let members = all_obj(
                conn,
                "
                SELECT u.id, u.username FROM team_memberships m JOIN users u ON u.id = m.user_id
                WHERE m.owner_id = ? AND m.tier = ? ORDER BY u.username
                ",
                params![owner_id, tier],
            )?;
            let sent = if get_i64(&team, "is_owner") != 0 {
                all_obj(
                    conn,
                    "
                    SELECT u.id, u.username FROM team_invites i JOIN users u ON u.id = i.user_id
                    WHERE i.owner_id = ? AND i.tier = ? AND i.expires_at > ? ORDER BY u.username
                    ",
                    params![owner_id, tier, now],
                )?
            } else {
                Vec::new()
            };
            let mut t = team.clone();
            t.insert("capacity".into(), group_capacity(&tier).into());
            let mut all_members = vec![json!({"id": owner_id, "username": team["owner_username"]})];
            all_members.extend(members.into_iter().map(Value::Object));
            t.insert("members".into(), all_members.into());
            t.insert("sent".into(), sent.into_iter().map(Value::Object).collect::<Vec<_>>().into());
            out.insert("team".into(), Value::Object(t));
            out.insert("received".into(), received.into());
            Ok(out)
        })
    }

    pub fn invite_team_member(&self, owner_id: i64, username: &str) -> DbResult<()> {
        self.ensure_schema()?;
        let username = normalize_username(username)?;
        self.tx(Begin::Immediate, |conn| {
            let now = self.now();
            let team = Self::active_team(conn, owner_id, now)?;
            let Some(team) = team.filter(|t| get_i64(t, "is_owner") != 0) else {
                return permission_err("owner_required");
            };
            let target = one_obj(conn, "SELECT id FROM users WHERE username = ?", [&username])?;
            let Some(member_id) = target.map(|t| get_i64(&t, "id")).filter(|id| *id != owner_id) else {
                return value_err("invite_unavailable");
            };
            let tier = get_str(&team, "tier").to_string();
            if Self::active_team(conn, member_id, now)?.is_some() {
                return value_err("already_in_group");
            }
            let pending = scalar_i64(
                conn,
                "
                SELECT COUNT(*) FROM team_invites WHERE owner_id = ? AND tier = ? AND expires_at > ? AND user_id <> ?
                ",
                params![owner_id, tier, now, member_id],
            )?;
            if Self::team_member_count(conn, &team)? + pending >= group_capacity(&tier).unwrap_or(0) {
                return value_err("team_full");
            }
            let existing = crate::util::exists(
                conn,
                "SELECT 1 FROM team_invites WHERE owner_id = ? AND user_id = ? AND tier = ? AND expires_at > ?",
                params![owner_id, member_id, tier, now],
            )?;
            conn.execute(
                "
                INSERT INTO team_invites(owner_id, user_id, tier, expires_at) VALUES (?, ?, ?, ?)
                ON CONFLICT(owner_id, user_id)
                DO UPDATE SET tier = excluded.tier, expires_at = excluded.expires_at
                ",
                params![owner_id, member_id, tier, get_i64(&team, "expires_at")],
            )?;
            if !existing {
                let owner = get_str(&team, "owner_username");
                let name = pass_tier_name(&tier).unwrap_or_default();
                Self::insert_system_inbox_message(
                    conn,
                    member_id,
                    "direct",
                    &format!("team_invite:{owner_id}:{member_id}:{}", self.clock.time_ns()),
                    now,
                    (
                        "Team invitation",
                        &format!(
                            "@{owner} invited you to join their {name} team. Open Profile → Manage Team to accept."
                        ),
                    ),
                    ("คำเชิญเข้าทีม", &format!("@{owner} เชิญคุณเข้าทีม {name} ไปที่โปรไฟล์ → จัดการทีม เพื่อตอบรับ")),
                )?;
            }
            Ok(())
        })
    }

    pub fn respond_to_team_invite(&self, user_id: i64, owner_id: i64, accept: bool) -> DbResult<()> {
        self.ensure_schema()?;
        self.tx(Begin::Immediate, |conn| {
            let now = self.now();
            if accept {
                let team = Self::active_team(conn, owner_id, now)?;
                let invite = one_obj(
                    conn,
                    "SELECT tier FROM team_invites WHERE owner_id = ? AND user_id = ? AND expires_at > ?",
                    params![owner_id, user_id, now],
                )?;
                let current = Self::active_team(conn, user_id, now)?;
                if let Some(c) = &current
                    && get_i64(c, "owner_id") == owner_id
                    && get_i64(c, "is_owner") == 0
                {
                    conn.execute(
                        "DELETE FROM team_invites WHERE owner_id = ? AND user_id = ?",
                        params![owner_id, user_id],
                    )?;
                    return Ok(());
                }
                let Some(team) = team.filter(|t| {
                    get_i64(t, "is_owner") != 0
                        && invite.as_ref().is_some_and(|i| get_str(i, "tier") == get_str(t, "tier"))
                }) else {
                    return lookup_err("invite_unavailable");
                };
                if current.is_some() {
                    return value_err("already_in_group");
                }
                if crate::util::exists(
                    conn,
                    "SELECT 1 FROM billing_orders WHERE user_id = ? AND status = 'pending'",
                    [user_id],
                )? {
                    return value_err("pending_order");
                }
                if Self::team_member_count(conn, &team)? >= group_capacity(get_str(&team, "tier")).unwrap_or(0) {
                    return value_err("team_full");
                }
                conn.execute(
                    "
                    INSERT INTO team_memberships(user_id, owner_id, tier) VALUES (?, ?, ?)
                    ON CONFLICT(user_id) DO UPDATE SET owner_id = excluded.owner_id, tier = excluded.tier
                    ",
                    params![user_id, owner_id, get_str(&team, "tier")],
                )?;
            }
            conn.execute("DELETE FROM team_invites WHERE owner_id = ? AND user_id = ?", params![owner_id, user_id])?;
            Ok(())
        })
    }

    pub fn manage_team_member(&self, owner_id: i64, member_id: i64, revoke_invite: bool) -> DbResult<()> {
        self.ensure_schema()?;
        self.tx(Begin::Immediate, |conn| {
            let team = Self::active_team(conn, owner_id, self.now())?;
            let Some(team) = team.filter(|t| get_i64(t, "is_owner") != 0) else {
                return permission_err("owner_required");
            };
            let table = if revoke_invite { "team_invites" } else { "team_memberships" };
            conn.execute(
                &format!("DELETE FROM {table} WHERE owner_id = ? AND tier = ? AND user_id = ?"),
                params![owner_id, get_str(&team, "tier"), member_id],
            )?;
            Ok(())
        })
    }

    pub fn leave_team(&self, user_id: i64, owner_id: i64) -> DbResult<()> {
        self.ensure_schema()?;
        self.deferred_tx(|conn| {
            conn.execute(
                "DELETE FROM team_memberships WHERE user_id = ? AND owner_id = ?",
                params![user_id, owner_id],
            )?;
            Ok(())
        })
    }

    pub fn team_history(&self, user_id: i64) -> DbResult<Vec<Obj>> {
        self.ensure_schema()?;
        let rows = self.deferred_tx(|conn| {
            let Some(team) = Self::active_business(conn, user_id, self.now())? else {
                return permission_err("membership_required");
            };
            let (owner_id, tier) = team_key(&team);
            Ok(all_obj(
                conn,
                "
                SELECT h.id, h.game_json, u.username AS author
                FROM team_history h LEFT JOIN users u ON u.id = h.author_id
                WHERE h.owner_id = ? AND h.tier = ? ORDER BY h.id DESC
                ",
                params![owner_id, tier],
            )?)
        })?;
        Ok(rows
            .into_iter()
            .map(|r| {
                let game: Value = serde_json::from_str(get_str(&r, "game_json")).unwrap_or(Value::Null);
                let mut m = Obj::new();
                m.insert("id".into(), r["id"].clone());
                m.insert("game".into(), game);
                m.insert("author".into(), r["author"].clone());
                m
            })
            .collect())
    }

    fn team_group_rows(conn: &Connection, owner_id: i64, tier: &str) -> rusqlite::Result<Vec<Obj>> {
        all_obj(
            conn,
            "SELECT id, author_id, game_json FROM team_history WHERE owner_id = ? AND tier = ? ORDER BY id",
            params![owner_id, tier],
        )
    }

    pub(crate) fn team_history_metadata(
        conn: &Connection,
        owner_id: i64,
        tier: &str,
    ) -> rusqlite::Result<TeamMetadata> {
        let (mut series, mut tournaments, mut teams) = (IndexMap::new(), IndexMap::new(), IndexMap::new());
        for row in Self::team_group_rows(conn, owner_id, tier)? {
            let game = parse_game(get_str(&row, "game_json"));
            let tournament = game.get("tournament").cloned().unwrap_or(Value::Null);
            let key = series_key(&game);
            let metadata: &mut Obj = series.entry(key.clone()).or_insert_with(|| {
                let mut m = Obj::new();
                m.insert("tournament".into(), tournament.clone());
                m.insert("seriesTitle".into(), game.get("seriesTitle").cloned().unwrap_or(Value::Null));
                m
            });
            if truthy_opt(game.get("gameNameShared")) {
                metadata.insert("gameNameShared".into(), true.into());
                if !metadata.contains_key("gameName") {
                    metadata.insert("gameName".into(), game.get("gameName").cloned().unwrap_or(Value::Null));
                }
            }
            if truthy(&tournament) {
                tournaments.entry(py_str(&tournament["id"])).or_insert(tournament);
            }
            if truthy_opt(game.get("teamNamesShared")) {
                teams.entry(key).or_insert_with(|| recorded_team_names(&game));
            }
        }
        Ok((series, tournaments, teams))
    }

    pub(crate) fn apply_team_history_metadata(game: &Obj, meta: &mut TeamMetadata) -> Obj {
        let (series, tournaments, teams) = meta;
        let key = series_key(game);
        if !series.contains_key(&key) {
            let mut m = Obj::new();
            m.insert("tournament".into(), game.get("tournament").cloned().unwrap_or(Value::Null));
            m.insert("seriesTitle".into(), game.get("seriesTitle").cloned().unwrap_or(Value::Null));
            if truthy_opt(game.get("gameNameShared")) {
                m.insert("gameNameShared".into(), true.into());
                m.insert("gameName".into(), game.get("gameName").cloned().unwrap_or(Value::Null));
            }
            series.insert(key.clone(), m);
            if truthy_opt(game.get("teamNamesShared")) {
                teams.insert(key.clone(), recorded_team_names(game));
            }
        }
        let metadata = &series[&key];
        let mut tournament = metadata["tournament"].clone();
        if truthy(&tournament) {
            tournament = tournaments.entry(py_str(&tournament["id"])).or_insert(tournament).clone();
        }
        let mut saved = game.clone();
        saved.insert("gameNameShared".into(), false.into());
        saved.insert("teamNamesShared".into(), false.into());
        for (k, v) in metadata {
            saved.insert(k.clone(), v.clone());
        }
        saved.insert("tournament".into(), tournament);
        match teams.get(&key) {
            Some(t) => set_recorded_team_names(&saved, t),
            None => saved,
        }
    }

    /// (is_owner, games by row id as (author_id, game)).
    fn read_team_history_for_edit(&self, conn: &Connection, user_id: i64) -> DbResult<(bool, TeamGames)> {
        let Some(team) = Self::active_business(conn, user_id, self.now())? else {
            return permission_err("membership_required");
        };
        let (owner_id, tier) = team_key(&team);
        let games = Self::team_group_rows(conn, owner_id, &tier)?
            .into_iter()
            .map(|r| (get_i64(&r, "id"), (r["author_id"].clone(), parse_game(get_str(&r, "game_json")))))
            .collect();
        Ok((get_i64(&team, "is_owner") != 0, games))
    }

    fn existing_team_tournament(tournament: &Value, games: &TeamGames) -> Value {
        if !truthy(tournament) {
            return Value::Null;
        }
        games
            .values()
            .filter_map(|(_, g)| g.get("tournament").filter(|t| truthy(t) && t["id"] == tournament["id"]))
            .next()
            .cloned()
            .unwrap_or_else(|| tournament.clone())
    }

    fn update_team_games(conn: &Connection, updates: &[(String, i64)]) -> rusqlite::Result<()> {
        for (json_text, id) in updates {
            conn.execute("UPDATE team_history SET game_json = ? WHERE id = ?", params![json_text, id])?;
        }
        Ok(())
    }

    pub fn assign_team_series_tournaments(&self, user_id: i64, game_ids: &[i64], tournament: &Value) -> DbResult<()> {
        self.ensure_schema()?;
        self.tx(Begin::Immediate, |conn| {
            let (is_owner, mut games) = self.read_team_history_for_edit(conn, user_id)?;
            if game_ids.iter().any(|id| !games.contains_key(id)) {
                return lookup_err("game_not_found");
            }
            let tournament = Self::existing_team_tournament(tournament, &games);
            let keys: std::collections::HashSet<SeriesKey> =
                game_ids.iter().map(|id| series_key(&games[id].1)).collect();
            let mut updates = Vec::new();
            for (id, (author, game)) in games.iter_mut() {
                if !keys.contains(&series_key(game)) {
                    continue;
                }
                if !is_owner && author.as_i64() != Some(user_id) {
                    return permission_err("owner_required");
                }
                game.insert("tournament".into(), tournament.clone());
                updates.push((dumps(&Value::Object(game.clone())), *id));
            }
            Ok(Self::update_team_games(conn, &updates)?)
        })
    }

    /// `target` is tournament, series or game.
    pub fn rename_team_history_item(
        &self,
        user_id: i64,
        game_id: i64,
        target: &str,
        name: Option<&str>,
    ) -> DbResult<()> {
        if target != "tournament" {
            let field = if target == "series" { "seriesTitle" } else { "gameName" };
            let mut edit = Obj::new();
            edit.insert(field.into(), name.map_or(Value::Null, Value::from));
            return self.edit_team_history_series(user_id, game_id, &edit);
        }
        self.ensure_schema()?;
        self.tx(Begin::Immediate, |conn| {
            let (is_owner, games) = self.read_team_history_for_edit(conn, user_id)?;
            let Some((_, anchor)) = games.get(&game_id) else { return lookup_err("game_not_found") };
            let tournament = anchor.get("tournament").cloned().unwrap_or(Value::Null);
            if !truthy(&tournament) {
                return lookup_err("game_not_found");
            }
            let tid = tournament["id"].clone();
            let matching: Vec<i64> = games
                .iter()
                .filter(|(_, (_, g))| g.get("tournament").and_then(|t| t.get("id")) == Some(&tid))
                .map(|(id, _)| *id)
                .collect();
            if !is_owner && matching.iter().any(|id| games[id].0.as_i64() != Some(user_id)) {
                return permission_err("owner_required");
            }
            let new_t = json!({"id": tid, "name": name});
            let updates: Vec<(String, i64)> = matching
                .iter()
                .map(|id| {
                    let mut g = games[id].1.clone();
                    g.insert("tournament".into(), new_t.clone());
                    (dumps(&Value::Object(g)), *id)
                })
                .collect();
            Ok(Self::update_team_games(conn, &updates)?)
        })
    }

    pub fn edit_team_history_series(&self, user_id: i64, game_id: i64, edit: &Obj) -> DbResult<()> {
        let mut changes = Obj::new();
        for field in ["seriesTitle", "gameName"] {
            if let Some(v) = edit.get(field) {
                changes.insert(field.into(), v.clone());
            }
        }
        if changes.contains_key("gameName") {
            changes.insert("gameNameShared".into(), true.into());
        }
        let teams = edit.get("teams").filter(|t| truthy(t)).map(as_obj);
        self.ensure_schema()?;
        self.tx(Begin::Immediate, |conn| {
            let (is_owner, games) = self.read_team_history_for_edit(conn, user_id)?;
            let Some((_, anchor)) = games.get(&game_id) else { return lookup_err("game_not_found") };
            if let Some(t) = edit.get("tournament") {
                changes.insert("tournament".into(), Self::existing_team_tournament(t, &games));
            }
            let key = series_key(anchor);
            let mut updates = Vec::new();
            for (id, (author, game)) in &games {
                if series_key(game) != key {
                    continue;
                }
                if !is_owner && author.as_i64() != Some(user_id) {
                    return permission_err("owner_required");
                }
                let mut updated = game.clone();
                for (k, v) in &changes {
                    updated.insert(k.clone(), v.clone());
                }
                if let Some(t) = &teams {
                    updated = set_recorded_team_names(&updated, t);
                }
                updates.push((dumps(&Value::Object(updated)), *id));
            }
            Ok(Self::update_team_games(conn, &updates)?)
        })
    }

    pub fn edit_team_history_notes(&self, user_id: i64, game_id: i64, edit: &Obj) -> DbResult<()> {
        self.ensure_schema()?;
        self.tx(Begin::Immediate, |conn| {
            let (is_owner, games) = self.read_team_history_for_edit(conn, user_id)?;
            let Some((author, game)) = games.get(&game_id) else { return lookup_err("game_not_found") };
            if !is_owner && author.as_i64() != Some(user_id) {
                return permission_err("owner_required");
            }
            let mut updated = game.clone();
            for field in ["notes", "tags"] {
                if let Some(v) = edit.get(field) {
                    updated.insert(field.into(), v.clone());
                }
            }
            Ok(Self::update_team_games(conn, &[(dumps(&Value::Object(updated)), game_id)])?)
        })
    }

    fn team_count(conn: &Connection, owner_id: i64, tier: &str) -> rusqlite::Result<i64> {
        scalar_i64(conn, "SELECT COUNT(*) FROM team_history WHERE owner_id = ? AND tier = ?", params![owner_id, tier])
    }

    fn stored_series_games(conn: &Connection, user_id: i64) -> rusqlite::Result<Vec<Value>> {
        let saved = one_obj(conn, "SELECT payload_json FROM user_draft_states WHERE user_id = ?", [user_id])?;
        let state = saved.and_then(|s| safe_json_loads(get_str(&s, "payload_json"))).unwrap_or_default();
        Ok(state.get("seriesGames").and_then(Value::as_array).cloned().unwrap_or_default())
    }

    fn check_team(&self, conn: &Connection, user_id: i64, owner_id: i64, tier: &str) -> DbResult<()> {
        match Self::active_business(conn, user_id, self.now())? {
            Some(t) if team_key(&t) == (owner_id, tier.to_string()) => Ok(()),
            _ => permission_err("membership_required"),
        }
    }

    pub fn save_team_game(
        &self,
        user_id: i64,
        owner_id: i64,
        tier: &str,
        game_id: &str,
        game: Option<&Obj>,
    ) -> DbResult<i64> {
        self.ensure_schema()?;
        self.tx(Begin::Immediate, |conn| {
            self.check_team(conn, user_id, owner_id, tier)?;
            if let Some(existing) = one_obj(
                conn,
                "SELECT id FROM team_history WHERE owner_id = ? AND tier = ? AND author_id = ? AND source_id = ?",
                params![owner_id, tier, user_id, game_id],
            )? {
                return Ok(get_i64(&existing, "id"));
            }
            if Self::team_count(conn, owner_id, tier)? >= TEAM_HISTORY_LIMIT {
                return value_err("history_full");
            }
            let game = match game {
                Some(g) => g.clone(),
                None => {
                    let games = Self::stored_series_games(conn, user_id)?;
                    let Some(found) = games.iter().find(|g| g.get("id").and_then(Value::as_str) == Some(game_id))
                    else {
                        return lookup_err("game_not_found");
                    };
                    as_obj(&self.normalize_game(found)?)
                }
            };
            let mut meta = Self::team_history_metadata(conn, owner_id, tier)?;
            let game = Self::apply_team_history_metadata(&game, &mut meta);
            let row_id: i64 = conn.query_row(
                "
                INSERT INTO team_history(owner_id, tier, author_id, source_id, game_json)
                VALUES (?, ?, ?, ?, ?) RETURNING id
                ",
                params![owner_id, tier, user_id, game_id, dumps(&Value::Object(game.clone()))],
                |r| r.get(0),
            )?;
            let added = vec![json!({"id": game_id, "label": Self::game_label(&game)})];
            self.log_team_games(conn, owner_id, tier, Some(user_id), "added", "copy", &added, None)?;
            Ok(row_id)
        })
    }

    /// Atomically copy an ordered batch of personal series games into shared team history: (copied, skipped).
    pub fn save_team_games(
        &self,
        user_id: i64,
        owner_id: i64,
        tier: &str,
        game_ids: &[String],
        games: Option<&[Value]>,
    ) -> DbResult<(i64, i64)> {
        let mut unique: Vec<&String> = Vec::new();
        for id in game_ids {
            if !unique.contains(&id) {
                unique.push(id);
            }
        }
        if unique.is_empty() {
            return Ok((0, 0));
        }
        let provided: IndexMap<&str, &Value> = games
            .unwrap_or_default()
            .iter()
            .filter_map(|g| g.get("id").and_then(Value::as_str).filter(|_| g.is_object()).map(|id| (id, g)))
            .collect();
        self.ensure_schema()?;
        self.tx(Begin::Immediate, |conn| {
            self.check_team(conn, user_id, owner_id, tier)?;
            let placeholders = vec!["?"; unique.len()].join(",");
            let mut p: Vec<Value> = vec![owner_id.into(), tier.into(), user_id.into()];
            p.extend(unique.iter().map(|s| Value::from(s.as_str())));
            let mut stmt = conn.prepare(&format!(
                "
                SELECT source_id FROM team_history
                WHERE owner_id = ? AND tier = ? AND author_id = ? AND source_id IN ({placeholders})
                "
            ))?;
            let existing: std::collections::HashSet<String> =
                stmt.query_map(params_from_iter(p.iter().map(json_sql)), |r| r.get(0))?.collect::<Result<_, _>>()?;
            let pending: Vec<&String> = unique.iter().copied().filter(|g| !existing.contains(*g)).collect();
            if pending.is_empty() {
                return Ok((0, unique.len() as i64));
            }
            if Self::team_count(conn, owner_id, tier)? + pending.len() as i64 > TEAM_HISTORY_LIMIT {
                return value_err("history_full");
            }
            let stored = Self::stored_series_games(conn, user_id)?;
            let by_id: IndexMap<&str, &Value> = stored
                .iter()
                .filter_map(|g| g.get("id").and_then(Value::as_str).filter(|_| g.is_object()).map(|id| (id, g)))
                .collect();
            let mut meta = Self::team_history_metadata(conn, owner_id, tier)?;
            let mut inserts = Vec::new();
            let mut added = Vec::new();
            for gid in &pending {
                let game = match by_id.get(gid.as_str()).filter(|g| truthy(g)) {
                    Some(stored_game) => as_obj(&self.normalize_game(stored_game)?),
                    None => match provided.get(gid.as_str()) {
                        Some(g) => as_obj(g),
                        None => return lookup_err("game_not_found"),
                    },
                };
                let game = Self::apply_team_history_metadata(&game, &mut meta);
                added.push(json!({"id": gid, "label": Self::game_label(&game)}));
                inserts.push((gid.to_string(), dumps(&Value::Object(game))));
            }
            for (gid, payload) in &inserts {
                conn.execute(
                    "
                INSERT INTO team_history(owner_id, tier, author_id, source_id, game_json)
                VALUES (?, ?, ?, ?, ?)
                ",
                    params![owner_id, tier, user_id, gid, payload],
                )?;
            }
            self.log_team_games(conn, owner_id, tier, Some(user_id), "added", "copy", &added, None)?;
            Ok((pending.len() as i64, (unique.len() - pending.len()) as i64))
        })
    }

    pub fn delete_team_game(&self, user_id: i64, game_id: i64, origin: Option<&SaveOrigin>) -> DbResult<()> {
        self.ensure_schema()?;
        self.tx(Begin::Immediate, |conn| {
            let Some(team) = Self::active_business(conn, user_id, self.now())? else {
                return permission_err("membership_required");
            };
            let (owner_id, tier) = team_key(&team);
            let Some(row) = one_obj(
                conn,
                "
                DELETE FROM team_history WHERE id = ? AND owner_id = ? AND tier = ? AND (author_id = ? OR ?)
                RETURNING author_id, source_id, game_json
                ",
                params![game_id, owner_id, tier, user_id, get_i64(&team, "is_owner")],
            )?
            else {
                return lookup_err("game_not_found");
            };
            let source_id = get_str(&row, "source_id");
            let game_json = get_str(&row, "game_json");
            self.keep_deleted_game(
                conn,
                owner_id,
                source_id,
                "delete_game",
                game_json,
                "team",
                Some(&tier),
                row["author_id"].as_i64(),
            )?;
            let games = vec![json!({"id": source_id, "label": Self::game_label(&parse_game(game_json))})];
            self.log_team_games(conn, owner_id, &tier, Some(user_id), "removed", "delete_game", &games, origin)?;
            Ok(())
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn log_team_games(
        &self,
        conn: &Connection,
        owner_id: i64,
        tier: &str,
        actor_id: Option<i64>,
        action: &str,
        cause: &str,
        games: &[Value],
        origin: Option<&SaveOrigin>,
    ) -> rusqlite::Result<()> {
        let after = Self::team_count(conn, owner_id, tier)?;
        let n = games.len() as i64;
        let before = if action == "removed" { after + n } else { after - n };
        self.add_history_event(
            conn,
            owner_id,
            action,
            cause,
            games,
            "team",
            actor_id,
            Some(before),
            Some(after),
            origin,
        )
    }

    pub fn list_hero_pools(&self, user_id: i64) -> DbResult<Obj> {
        self.ensure_schema()?;
        self.deferred_tx(|conn| {
            let now = self.now();
            let is_paid = self.is_paid_user(conn, user_id, now)?;
            let team = Self::active_business(conn, user_id, now)?;
            let personal = all_obj(
                conn,
                "
                SELECT id, scope, team_name, lanes_json, updated_at
                FROM hero_pools
                WHERE owner_id = ? AND scope = 'personal' AND tier = ''
                ORDER BY updated_at DESC, id DESC
                ",
                [user_id],
            )?;
            let team_rows = match &team {
                Some(t) => all_obj(
                    conn,
                    "
                    SELECT id, scope, team_name, lanes_json, updated_at
                    FROM hero_pools
                    WHERE owner_id = ? AND scope = 'team' AND tier = ?
                    ORDER BY updated_at DESC, id DESC
                    ",
                    params![get_i64(t, "owner_id"), get_str(t, "tier")],
                )?,
                None => Vec::new(),
            };
            let pools = |rows: &[Obj]| Value::Array(rows.iter().map(|r| Value::Object(row_to_hero_pool(r))).collect());
            let mut out = Obj::new();
            out.insert("personal".into(), pools(&personal));
            out.insert("team".into(), pools(&team_rows));
            out.insert(
                "personal_limit".into(),
                (if is_paid { PAID_HERO_POOL_LIMIT } else { FREE_HERO_POOL_LIMIT }).into(),
            );
            out.insert("team_limit".into(), (if team.is_some() { TEAM_HERO_POOL_LIMIT } else { 0 }).into());
            out.insert("is_paid".into(), is_paid.into());
            out.insert("team_tier".into(), team.map_or(Value::Null, |t| py_str(&t["tier"]).into()));
            Ok(out)
        })
    }

    /// Create or update a pool. A `base_updated_at` that is not the stored one raises `stale_hero_pool`.
    #[allow(clippy::too_many_arguments)]
    pub fn upsert_hero_pool(
        &self,
        user_id: i64,
        scope: &str,
        team_name: &str,
        lanes: &Obj,
        create_only: bool,
        pool_id: Option<i64>,
        base_updated_at: Option<i64>,
    ) -> DbResult<Obj> {
        let clean_name = py_strip(team_name);
        if clean_name.is_empty() || clean_name.chars().count() > 32 {
            return value_err("invalid_team_name");
        }
        let norm = casefold(clean_name);
        let encoded = dumps(&Value::Object(sanitize_lanes(lanes, 60)));
        self.ensure_schema()?;
        self.tx(Begin::Immediate, |conn| {
            let now = self.now();
            let (owner_id, tier, limit) = match scope {
                "personal" => (
                    user_id,
                    String::new(),
                    if self.is_paid_user(conn, user_id, now)? { PAID_HERO_POOL_LIMIT } else { FREE_HERO_POOL_LIMIT },
                ),
                "team" => {
                    let Some(team) = Self::active_business(conn, user_id, now)? else {
                        return permission_err("membership_required");
                    };
                    let (o, t) = team_key(&team);
                    (o, t, TEAM_HERO_POOL_LIMIT)
                }
                _ => return value_err("invalid_scope"),
            };
            if let Some(pid) = pool_id {
                let Some(target) = one_obj(
                    conn,
                    "SELECT id, updated_at FROM hero_pools WHERE id = ? AND owner_id = ? AND scope = ? AND tier = ?",
                    params![pid, owner_id, scope, tier],
                )?
                else {
                    return lookup_err("pool_not_found");
                };
                let stored = get_i64(&target, "updated_at");
                if base_updated_at.is_some_and(|b| b != stored) {
                    return value_err("stale_hero_pool");
                }
                if crate::util::exists(
                    conn,
                    "
                    SELECT id FROM hero_pools
                    WHERE owner_id = ? AND scope = ? AND tier = ? AND normalized_name = ? AND id != ?
                    ",
                    params![owner_id, scope, tier, norm, pid],
                )? {
                    return value_err("duplicate_team_name");
                }
                let row = one_obj(
                    conn,
                    "
                    UPDATE hero_pools
                    SET team_name = ?, normalized_name = ?, lanes_json = ?, updated_at = ?
                    WHERE id = ?
                    RETURNING id, scope, team_name, lanes_json, updated_at
                    ",
                    // Two saves within one second must still get different versions.
                    params![clean_name, norm, encoded, now.max(stored + 1), pid],
                )?
                .unwrap_or_default();
                return Ok(row_to_hero_pool(&row));
            }
            let exists = crate::util::exists(
                conn,
                "
                SELECT id FROM hero_pools
                WHERE owner_id = ? AND scope = ? AND tier = ? AND normalized_name = ?
                ",
                params![owner_id, scope, tier, norm],
            )?;
            if exists && create_only {
                return value_err("duplicate_team_name");
            }
            if !exists
                && scalar_i64(
                    conn,
                    "SELECT COUNT(*) FROM hero_pools WHERE owner_id = ? AND scope = ? AND tier = ?",
                    params![owner_id, scope, tier],
                )? >= limit
            {
                return value_err("pool_limit_reached");
            }
            let row = one_obj(
                conn,
                "
                INSERT INTO hero_pools(owner_id, scope, tier, team_name, normalized_name, lanes_json, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(owner_id, scope, tier, normalized_name)
                DO UPDATE SET
                    team_name = excluded.team_name,
                    lanes_json = excluded.lanes_json,
                    -- Like the update by id above: two saves within one second still get different versions.
                    updated_at = MAX(excluded.updated_at, hero_pools.updated_at + 1)
                RETURNING id, scope, team_name, lanes_json, updated_at
                ",
                params![owner_id, scope, tier, clean_name, norm, encoded, now],
            )?
            .unwrap_or_default();
            Ok(row_to_hero_pool(&row))
        })
    }

    pub fn delete_hero_pool(&self, user_id: i64, pool_id: i64) -> DbResult<()> {
        self.ensure_schema()?;
        self.tx(Begin::Immediate, |conn| {
            let Some(row) = one_obj(conn, "SELECT id, owner_id, scope, tier FROM hero_pools WHERE id = ?", [pool_id])?
            else {
                return lookup_err("pool_not_found");
            };
            if get_str(&row, "scope") == "personal" {
                if get_i64(&row, "owner_id") != user_id {
                    return lookup_err("pool_not_found");
                }
            } else {
                let team = Self::active_business(conn, user_id, self.now())?;
                if team.is_none_or(|t| team_key(&t) != (get_i64(&row, "owner_id"), py_str(&row["tier"]))) {
                    return permission_err("membership_required");
                }
            }
            conn.execute("DELETE FROM hero_pools WHERE id = ?", [pool_id])?;
            Ok(())
        })
    }

    pub fn get_user_ranked_pool(&self, user_id: i64) -> DbResult<Option<Obj>> {
        self.ensure_schema()?;
        self.deferred_tx(|conn| {
            Ok(one_obj(
                conn,
                "SELECT position, mode, lanes_json, updated_at FROM user_ranked_pools WHERE user_id = ?",
                [user_id],
            )?
            .map(|r| ranked_pool_from_row(&r)))
        })
    }

    /// Upsert the Ranked comfort pool with optimistic concurrency: once a pool exists, an older or missing
    /// `base_updated_at` raises `RankedPoolConflict`.
    pub fn save_user_ranked_pool(
        &self,
        user_id: i64,
        position: &str,
        mode: &str,
        lanes: &Obj,
        base_updated_at: Option<i64>,
    ) -> DbResult<Obj> {
        let pos = if HERO_POOL_LANES.contains(&position) { position } else { "DS_Lane" };
        let mode = if ["off", "boost", "only"].contains(&mode) { mode } else { "boost" };
        let clean = sanitize_lanes(lanes, RANKED_POOL_LANE_LIMIT);
        let encoded = dumps(&Value::Object(clean.clone()));
        self.ensure_schema()?;
        let _guard = self.write_lock();
        self.tx(Begin::Immediate, |conn| {
            let current = one_obj(
                conn,
                "SELECT position, mode, lanes_json, updated_at FROM user_ranked_pools WHERE user_id = ?",
                [user_id],
            )?;
            let stored_at = current.as_ref().map(|c| get_i64(c, "updated_at"));
            if let Some(s) = stored_at
                && base_updated_at.is_none_or(|b| b < s)
            {
                return Err(DbError::RankedPoolConflict(
                    current.as_ref().map(|c| Value::Object(ranked_pool_from_row(c))),
                ));
            }
            let mut now = self.now_ms(); // milliseconds, strictly increasing per user
            if let Some(s) = stored_at {
                now = now.max(s + 1);
            }
            now = now.min(crate::MAX_EPOCH_MS);
            let row = one_obj(
                conn,
                "
                INSERT INTO user_ranked_pools (user_id, position, mode, lanes_json, updated_at)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(user_id) DO UPDATE SET
                    position = excluded.position,
                    mode = excluded.mode,
                    lanes_json = excluded.lanes_json,
                    updated_at = excluded.updated_at
                RETURNING position, mode, updated_at
                ",
                params![user_id, pos, mode, encoded, now],
            )?
            .unwrap_or_default();
            let mut out = Obj::new();
            out.insert("position".into(), py_str(&row["position"]).into());
            out.insert("mode".into(), py_str(&row["mode"]).into());
            out.insert("lanes".into(), Value::Object(clean));
            out.insert("updated_at".into(), get_i64(&row, "updated_at").into());
            Ok(out)
        })
    }
}

/// A JSON scalar as an SQL parameter.
pub(crate) fn json_sql(v: &Value) -> rusqlite::types::Value {
    use rusqlite::types::Value as S;
    match v {
        Value::Null => S::Null,
        Value::Bool(b) => S::Integer(i64::from(*b)),
        Value::Number(n) => n.as_i64().map_or_else(|| S::Real(n.as_f64().unwrap_or(0.0)), S::Integer),
        Value::String(s) => S::Text(s.clone()),
        other => S::Text(dumps(other)),
    }
}
