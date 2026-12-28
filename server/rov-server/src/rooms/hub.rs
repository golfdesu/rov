//! In-memory Live Draft Room registry, token verification, connection limits, and authoritative timer loop.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use rov_core::draft_room::{Actor, RoomConfig, RoomRole, RoomState, RoomStatus, SeatHolder, SeatId, global_ban_active};
use rov_db::{LiveRoomRecord, UserDatabase, hash_room_token};
use serde::Serialize;
use serde_json::{Value, json};
use tokio::sync::{RwLock, broadcast};

use crate::state::AppState;

pub const MAX_ACTIVE_ROOMS: usize = 500;
pub const MAX_CONNS_PER_ROOM: usize = 30;
pub const MAX_WS_PER_IP: usize = 10;
pub const MAX_TOTAL_WS_CONNS: usize = 200;
pub const MAX_WS_FRAME_BYTES: usize = 4096;
pub const FREE_ROOM_TTL_SECS: i64 = 24 * 3600;
pub const PAID_ROOM_TTL_SECS: i64 = 24 * 3600;
pub const FREE_MAX_ROOMS: i64 = 5;
pub const PAID_MAX_ROOMS: i64 = 5;
const IDLE_EVICT_MS: i64 = 30 * 60 * 1000;
const BROADCAST_CAPACITY: usize = 128;

pub fn current_time_secs() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs() as i64
}

pub fn current_time_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as i64
}

pub(crate) fn ct_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub fn normalize_room_code(raw: &str) -> Option<String> {
    // Accept the display form (`K7MR-2WQH`) and pasted codes with stray spaces.
    let code: String =
        raw.chars().filter(|c| !c.is_whitespace() && *c != '-').map(|c| c.to_ascii_uppercase()).collect();
    if code.len() == 8 && code.bytes().all(|b| b.is_ascii_alphanumeric()) { Some(code) } else { None }
}

/// Nulls `blue_hover` / `red_hover` in a `hover` or `snapshot` message for sides `actor` may not see.
fn hide_hovers(msg: &mut Value, state: &RoomState, config: &RoomConfig, actor: Actor) {
    let target = if msg["type"] == "snapshot" { &mut msg["state"] } else { msg };
    for (side, key) in [(0u8, "blue_hover"), (1u8, "red_hover")] {
        if target.get(key).is_some_and(|v| !v.is_null()) && !state.hover_visible_to(config, actor, side) {
            target[key] = Value::Null;
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RoomLoadError {
    CapacityFull,
    Corrupt,
    Db,
}

#[derive(Clone, Debug, Serialize)]
pub struct ParticipantInfo {
    pub id: u64,
    pub role: RoomRole,
    pub display_name: String,
    pub is_owner: bool,
    pub seat: SeatId,
    #[serde(skip)]
    pub client_key: String,
    #[serde(skip)]
    pub user_id: Option<i64>,
}

impl ParticipantInfo {
    pub fn actor(&self, state: &RoomState) -> Actor {
        Actor { is_owner: self.is_owner, seat: state.seats.team_for_key(&self.client_key) }
    }

    fn with_current_seat(mut self, state: &RoomState) -> Self {
        let team = self.actor(state).seat;
        self.seat = SeatId::from_team(team);
        self.role = if self.is_owner {
            RoomRole::Host
        } else {
            team.map_or(RoomRole::Spectator, |team| state.side_of_team(team))
        };
        self
    }

    pub fn holder(&self) -> SeatHolder {
        SeatHolder {
            client_key: self.client_key.clone(),
            display_name: self.display_name.clone(),
            is_owner: self.is_owner,
            ephemeral: self.client_key.starts_with("conn:"),
        }
    }
}

pub struct ActiveRoom {
    pub code: String,
    pub config: RwLock<RoomConfig>,
    pub is_paid: bool,
    pub host_user_id: Option<i64>,
    pub host_client_id: Option<String>,
    /// SHA-256 hex digests in order: `[host, blue, red, spectator]`.
    pub token_hashes: [String; 4],
    pub expires_at: i64,
    pub state: RwLock<RoomState>,
    pub participants: RwLock<HashMap<u64, ParticipantInfo>>,
    pub tx: broadcast::Sender<String>,
    pub last_activity_ms: AtomicI64,
    active_conns: Mutex<usize>,
    timer_gen: AtomicU64,
    timer_abort: Mutex<Option<tokio::task::AbortHandle>>,
    closed: AtomicBool,
}

impl ActiveRoom {
    pub fn from_record(rec: &LiveRoomRecord) -> Result<Self, String> {
        let config: RoomConfig = serde_json::from_str(&rec.config_json).map_err(|e| e.to_string())?;
        let mut state: RoomState = serde_json::from_str(&rec.state_json).map_err(|e| e.to_string())?;
        let old_game_count = state.games.len();
        state.normalize_legacy();
        if state.games.len() > old_game_count {
            if let Some(game) = state.games.last_mut() {
                game.completed_at_ms = rec.updated_at.saturating_mul(1000);
            }
            if state.game_number >= config.best_of {
                state.status = RoomStatus::SeriesComplete;
            }
        }
        state.rebuild_global_bans(&config);
        let (tx, _rx) = broadcast::channel(BROADCAST_CAPACITY);
        Ok(Self {
            code: rec.room_code.clone(),
            config: RwLock::new(config),
            is_paid: rec.is_paid,
            host_user_id: rec.host_user_id,
            host_client_id: rec.host_client_id.clone(),
            token_hashes: [
                rec.host_token_hash.clone(),
                rec.blue_token_hash.clone(),
                rec.red_token_hash.clone(),
                rec.spectator_token_hash.clone(),
            ],
            expires_at: rec.expires_at,
            state: RwLock::new(state),
            participants: RwLock::new(HashMap::new()),
            tx,
            last_activity_ms: AtomicI64::new(current_time_ms()),
            active_conns: Mutex::new(0),
            timer_gen: AtomicU64::new(0),
            timer_abort: Mutex::new(None),
            closed: AtomicBool::new(false),
        })
    }

    pub fn is_expired(&self, now_secs: i64) -> bool {
        now_secs >= self.expires_at
    }

    pub fn is_closed(&self) -> bool {
        self.closed.load(Ordering::Acquire)
    }

    pub fn abort_timer(&self) {
        self.timer_gen.fetch_add(1, Ordering::AcqRel);
        if let Some(handle) = self.timer_abort.lock().unwrap_or_else(|p| p.into_inner()).take() {
            handle.abort();
        }
    }

    /// Mark the room closed by its owner and tell every connected client to leave.
    pub async fn close(&self) {
        self.closed.store(true, Ordering::Release);
        self.abort_timer();
        self.broadcast_json(&json!({ "type": "room_closed", "room_code": self.code })).await;
    }

    pub fn touch(&self) {
        self.last_activity_ms.store(current_time_ms(), Ordering::Relaxed);
    }

    pub fn verify_token(&self, token: &str) -> Option<RoomRole> {
        let t = token.trim();
        if t.is_empty() || t.len() > 128 {
            return None;
        }
        let digest = hash_room_token(t);
        if ct_eq(&digest, &self.token_hashes[0]) {
            Some(RoomRole::Host)
        } else if ct_eq(&digest, &self.token_hashes[1]) {
            Some(RoomRole::Blue)
        } else if ct_eq(&digest, &self.token_hashes[2]) {
            Some(RoomRole::Red)
        } else if ct_eq(&digest, &self.token_hashes[3]) {
            Some(RoomRole::Spectator)
        } else {
            None
        }
    }

    pub fn connection_count(&self) -> usize {
        *self.active_conns.lock().unwrap_or_else(|p| p.into_inner())
    }

    pub fn try_acquire_conn(&self) -> bool {
        let mut count = self.active_conns.lock().unwrap_or_else(|p| p.into_inner());
        if *count >= MAX_CONNS_PER_ROOM {
            return false;
        }
        *count += 1;
        true
    }

    pub fn release_conn(&self) {
        let mut count = self.active_conns.lock().unwrap_or_else(|p| p.into_inner());
        *count = count.saturating_sub(1);
    }

    async fn participants_list(&self, state: &RoomState) -> Vec<ParticipantInfo> {
        let mut list: Vec<_> =
            self.participants.read().await.values().cloned().map(|p| p.with_current_seat(state)).collect();
        list.sort_by_key(|p| p.id);
        list
    }

    pub async fn broadcast_json(&self, value: &Value) {
        if let Ok(text) = serde_json::to_string(value) {
            let _ = self.tx.send(text);
        }
    }

    pub async fn snapshot_message(&self, participant_id: Option<u64>) -> Value {
        let state = self.state.read().await;
        let config = self.config.read().await;
        self.snapshot_locked(&state, &config, participant_id).await
    }

    /// True when Team A and Team B seats are held by two distinct non-ephemeral `client_key`s and both are
    /// currently online without sharing the same authenticated `user_id`.
    pub fn both_coaches_online_in<'a>(
        state: &RoomState,
        participants: impl IntoIterator<Item = &'a ParticipantInfo>,
    ) -> bool {
        let (Some(a), Some(b)) = (state.seats.team_a.as_ref(), state.seats.team_b.as_ref()) else {
            return false;
        };
        if a.client_key == b.client_key
            || a.ephemeral
            || b.ephemeral
            || a.client_key.starts_with("conn:")
            || b.client_key.starts_with("conn:")
        {
            return false;
        }
        let mut a_users: Vec<Option<i64>> = Vec::new();
        let mut b_users: Vec<Option<i64>> = Vec::new();
        for p in participants {
            if p.client_key == a.client_key && !a_users.contains(&p.user_id) {
                a_users.push(p.user_id);
            } else if p.client_key == b.client_key && !b_users.contains(&p.user_id) {
                b_users.push(p.user_id);
            }
        }
        a_users.iter().any(|ua| b_users.iter().any(|ub| !matches!((ua, ub), (Some(x), Some(y)) if x == y)))
    }

    pub async fn both_coaches_online(&self, state: &RoomState) -> bool {
        let participants = self.participants.read().await;
        Self::both_coaches_online_in(state, participants.values())
    }

    // Callers hold state before config, including through persistence and publication.
    pub async fn snapshot_locked(&self, state: &RoomState, config: &RoomConfig, participant_id: Option<u64>) -> Value {
        let participants = self.participants_list(state).await;
        let both_coaches_online = Self::both_coaches_online_in(state, &participants);
        let public_seat = |holder: Option<&SeatHolder>| {
            holder.map(|h| {
                json!({
                    "display_name": h.display_name,
                    "is_owner": h.is_owner,
                    "connected": participants.iter().any(|p| p.client_key == h.client_key),
                })
            })
        };
        let mut public_state = serde_json::to_value(state).expect("RoomState is serializable");
        public_state.as_object_mut().expect("RoomState is an object").remove("seats");
        let mut msg = json!({
            "type": "snapshot",
            "room_code": self.code,
            "config": config,
            "state": public_state,
            "seats": {
                "team_a": public_seat(state.seats.team_a.as_ref()),
                "team_b": public_seat(state.seats.team_b.as_ref()),
            },
            "global_ban_active": global_ban_active(config, state.game_number),
            "decider": config.best_of == 7 && state.game_number == 7,
            "host_paid": self.is_paid,
            "both_coaches_online": both_coaches_online,
            "participants": participants,
            "server_now_ms": current_time_ms(),
        });
        if let Some(p) = participants.iter().find(|p| Some(p.id) == participant_id) {
            msg["role"] = json!(p.role);
            msg["you"] = json!({"participant_id": p.id, "is_owner": p.is_owner, "seat": p.seat});
            hide_hovers(&mut msg, state, config, p.actor(state));
        }
        msg
    }

    /// Drops hovered heroes the participant may not see from a broadcast payload.
    /// Most payloads carry no hover, so they pass through without parsing.
    pub async fn hide_hovers_for(&self, payload: String, participant: &ParticipantInfo) -> String {
        if !payload.contains("\"blue_hover\":\"") && !payload.contains("\"red_hover\":\"") {
            return payload;
        }
        let state = self.state.read().await;
        let config = self.config.read().await;
        if config.reveal_hover {
            return payload;
        }
        let Ok(mut msg) = serde_json::from_str::<Value>(&payload) else {
            return payload;
        };
        hide_hovers(&mut msg, &state, &config, participant.actor(&state));
        serde_json::to_string(&msg).unwrap_or(payload)
    }

    pub async fn broadcast_presence(&self, state: &RoomState) {
        let participants = self.participants_list(state).await;
        let both_coaches_online = Self::both_coaches_online_in(state, &participants);
        self.broadcast_json(&json!({
            "type": "presence",
            "participants": participants,
            "both_coaches_online": both_coaches_online,
            "server_now_ms": current_time_ms(),
        }))
        .await;
    }

    pub async fn persist_locked(&self, st: &Arc<AppState>, state: &RoomState, config: Option<&RoomConfig>) -> bool {
        let state_json = serde_json::to_string(state).expect("RoomState is serializable");
        let config_json = config.map(|cfg| serde_json::to_string(cfg).expect("RoomConfig is serializable"));
        let status = state.status.as_str();
        let code = self.code.clone();
        matches!(
            crate::state::blocking(st, move |st| {
                if let Some(config_json) = config_json {
                    st.db.update_live_room_config_and_state(&code, &config_json, &state_json, status)
                } else {
                    st.db.update_live_room_state(&code, &state_json, status)
                }
            })
            .await,
            Ok(true)
        )
    }

    pub async fn release_ephemeral_seats(&self, st: &Arc<AppState>, client_key: &str, conn_id: u64) {
        let mut state = self.state.write().await;
        let config = self.config.read().await;
        self.participants.write().await.remove(&conn_id);
        if state.release_ephemeral_seats(client_key) {
            self.persist_locked(st, &state, None).await;
        }
        let snapshot = self.snapshot_locked(&state, &config, None).await;
        self.broadcast_json(&snapshot).await;
        self.broadcast_presence(&state).await;
    }

    pub fn should_persist(status: RoomStatus, action: &str) -> bool {
        matches!(
            action,
            "start"
                | "ready"
                | "finish_game"
                | "next_game"
                | "undo"
                | "pause"
                | "resume"
                | "claim_seat"
                | "clear_seat"
                | "request_swap"
                | "respond_swap"
                | "set_winner"
                | "force_start"
                | "force_next_game"
                | "update_config"
                | "restart_series"
        ) || matches!(status, RoomStatus::GameComplete | RoomStatus::SeriesComplete)
    }

    /// Arm an authoritative server-side timer task matching the current `(status, rev, turn_deadline_ms)`.
    pub fn schedule_timer(self: &Arc<Self>, st: Arc<AppState>, state: &RoomState) {
        let mut slot = self.timer_abort.lock().unwrap_or_else(|p| p.into_inner());
        let timer_id = self.timer_gen.fetch_add(1, Ordering::AcqRel) + 1;
        if let Some(prev) = slot.take() {
            prev.abort();
        }
        if self.is_closed() || self.is_expired(current_time_secs()) || state.status != RoomStatus::Drafting {
            return;
        }
        let Some(deadline_ms) = state.turn_deadline_ms else {
            return;
        };
        let expected_rev = state.rev;
        let room = self.clone();
        let join = tokio::spawn(async move {
            let wait_ms = (deadline_ms - current_time_ms()).max(0) as u64;
            tokio::time::sleep(std::time::Duration::from_millis(wait_ms)).await;
            if room.timer_gen.load(Ordering::Acquire) != timer_id
                || room.is_closed()
                || room.is_expired(current_time_secs())
            {
                return;
            }
            let mut state = room.state.write().await;
            let config = room.config.read().await;
            if room.timer_gen.load(Ordering::Acquire) != timer_id
                || room.is_closed()
                || state.status != RoomStatus::Drafting
                || state.rev != expected_rev
            {
                return;
            }
            // Clear our own handle before processing & rescheduling so `schedule_timer` below never aborts us.
            {
                let mut slot = room.timer_abort.lock().unwrap_or_else(|p| p.into_inner());
                if room.timer_gen.load(Ordering::Acquire) == timer_id {
                    let _ = slot.take();
                }
            }
            let now_ms = current_time_ms();
            let seed = (now_ms as u64) ^ (state.rev.wrapping_mul(0x9E37_79B9_7F4A_7C15));
            if matches!(
                state.on_timeout(&config, &st.rooms.valid_heroes, &st.rooms.valid_hero_set, now_ms, seed),
                Ok(true)
            ) {
                let cur_game = state.game_number;
                if matches!(state.status, RoomStatus::GameComplete | RoomStatus::SeriesComplete)
                    && room.both_coaches_online(&state).await
                    && let Some(game) = state.games.last_mut().filter(|g| g.game_number == cur_game)
                {
                    game.unmetered_game_plan = true;
                }
                room.touch();
                if matches!(state.status, RoomStatus::Paused | RoomStatus::GameComplete | RoomStatus::SeriesComplete) {
                    room.persist_locked(&st, &state, None).await;
                }
                let snapshot = room.snapshot_locked(&state, &config, None).await;
                room.broadcast_json(&snapshot).await;
                room.schedule_timer(st.clone(), &state);
            }
        });
        *slot = Some(join.abort_handle());
    }
}

pub struct RoomHub {
    rooms: RwLock<HashMap<String, Arc<ActiveRoom>>>,
    ip_conns: Mutex<HashMap<String, usize>>,
    next_conn_id: AtomicU64,
    pub valid_heroes: Arc<Vec<String>>,
    pub valid_hero_set: Arc<HashSet<String>>,
}

impl RoomHub {
    pub fn new(hero_names: Vec<String>) -> Self {
        let valid_hero_set: HashSet<String> = hero_names.iter().cloned().collect();
        Self {
            rooms: RwLock::new(HashMap::new()),
            ip_conns: Mutex::new(HashMap::new()),
            next_conn_id: AtomicU64::new(1),
            valid_heroes: Arc::new(hero_names),
            valid_hero_set: Arc::new(valid_hero_set),
        }
    }

    pub fn next_participant_id(&self) -> u64 {
        self.next_conn_id.fetch_add(1, Ordering::Relaxed)
    }

    pub fn try_acquire_ip(&self, ip: &str) -> bool {
        let mut map = self.ip_conns.lock().unwrap_or_else(|p| p.into_inner());
        let total: usize = map.values().sum();
        if total >= MAX_TOTAL_WS_CONNS {
            return false;
        }
        let entry = map.entry(ip.to_string()).or_insert(0);
        if *entry >= MAX_WS_PER_IP {
            return false;
        }
        *entry += 1;
        true
    }

    pub fn release_ip(&self, ip: &str) {
        let mut map = self.ip_conns.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(count) = map.get_mut(ip) {
            if *count <= 1 {
                map.remove(ip);
            } else {
                *count -= 1;
            }
        }
    }

    fn evict_inactive(rooms: &mut HashMap<String, Arc<ActiveRoom>>, now_secs: i64, now_ms: i64) {
        rooms.retain(|_, room| {
            if room.is_closed() || room.is_expired(now_secs) {
                room.abort_timer();
                return false;
            }
            if room.connection_count() == 0
                && Arc::strong_count(room) == 1
                && now_ms - room.last_activity_ms.load(Ordering::Relaxed) > IDLE_EVICT_MS
            {
                room.abort_timer();
                return false;
            }
            true
        });
    }

    async fn lookup_cached(&self, code: &str, now_secs: i64) -> Option<Arc<ActiveRoom>> {
        let existing = self.rooms.read().await.get(code).cloned()?;
        if existing.is_closed() || existing.is_expired(now_secs) {
            existing.abort_timer();
            let mut rooms = self.rooms.write().await;
            if rooms.get(code).is_some_and(|cur| Arc::ptr_eq(cur, &existing)) {
                rooms.remove(code);
            }
            return None;
        }
        Some(existing)
    }

    async fn cache_loaded(&self, code: String, rec: LiveRoomRecord) -> Result<Option<Arc<ActiveRoom>>, RoomLoadError> {
        let now_secs = current_time_secs();
        if rec.expires_at <= now_secs {
            return Ok(None);
        }
        let loaded = Arc::new(ActiveRoom::from_record(&rec).map_err(|_| RoomLoadError::Corrupt)?);
        let mut rooms = self.rooms.write().await;
        let now_secs = current_time_secs();
        if let Some(existing) = rooms.get(&code).cloned() {
            if !existing.is_closed() && !existing.is_expired(now_secs) {
                return Ok(Some(existing));
            }
            existing.abort_timer();
            rooms.remove(&code);
        }
        if rooms.len() >= MAX_ACTIVE_ROOMS {
            Self::evict_inactive(&mut rooms, now_secs, current_time_ms());
            if rooms.len() >= MAX_ACTIVE_ROOMS {
                return Err(RoomLoadError::CapacityFull);
            }
        }
        rooms.insert(code, loaded.clone());
        Ok(Some(loaded))
    }

    /// Drop expired rooms and idle disconnected rooms from memory to bound RAM usage.
    /// Does not touch SQLite so async worker threads are never blocked on database locks.
    pub async fn sweep_memory(&self) {
        let now_secs = current_time_secs();
        let now_ms = current_time_ms();
        let mut rooms = self.rooms.write().await;
        Self::evict_inactive(&mut rooms, now_secs, now_ms);
    }

    pub async fn insert_room(&self, room: Arc<ActiveRoom>) -> Result<(), &'static str> {
        let mut rooms = self.rooms.write().await;
        if rooms.len() >= MAX_ACTIVE_ROOMS {
            Self::evict_inactive(&mut rooms, current_time_secs(), current_time_ms());
            if rooms.len() >= MAX_ACTIVE_ROOMS {
                return Err("room_capacity_full");
            }
        }
        rooms.insert(room.code.clone(), room);
        Ok(())
    }

    pub async fn remove_room(&self, raw_code: &str) -> Option<Arc<ActiveRoom>> {
        let code = normalize_room_code(raw_code)?;
        self.rooms.write().await.remove(&code)
    }

    pub async fn try_get_or_load(
        &self,
        st: &Arc<AppState>,
        raw_code: &str,
    ) -> Result<Option<Arc<ActiveRoom>>, RoomLoadError> {
        let Some(code) = normalize_room_code(raw_code) else {
            return Ok(None);
        };
        if let Some(existing) = self.lookup_cached(&code, current_time_secs()).await {
            return Ok(Some(existing));
        }
        let code_for_db = code.clone();
        let rec = crate::state::blocking(st, move |st| st.db.get_live_room(&code_for_db))
            .await
            .map_err(|_| RoomLoadError::Db)?;
        let Some(rec) = rec else {
            return Ok(None);
        };
        self.cache_loaded(code, rec).await
    }

    pub async fn get_or_load(&self, db: &UserDatabase, raw_code: &str) -> Option<Arc<ActiveRoom>> {
        let code = normalize_room_code(raw_code)?;
        if let Some(existing) = self.lookup_cached(&code, current_time_secs()).await {
            return Some(existing);
        }
        let rec = db.get_live_room(&code).ok().flatten()?;
        self.cache_loaded(code, rec).await.ok().flatten()
    }
}

/// Releases room and per-IP connection counters even when a WebSocket handler returns early or panics.
pub struct WsConnGuard {
    pub hub: Arc<RoomHub>,
    pub room: Arc<ActiveRoom>,
    pub ip: String,
}

impl Drop for WsConnGuard {
    fn drop(&mut self) {
        self.room.release_conn();
        self.hub.release_ip(&self.ip);
    }
}
