//! In-memory Live Draft Room registry, token verification, connection limits, and authoritative timer loop.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use rov_core::draft_room::{
    Actor, GlobalBanPools, RecordedRoomGame, RoomConfig, RoomRole, RoomState, RoomStatus, SeatHolder, SeatId,
    SwapRequest, TeamId, global_ban_active,
};
use rov_db::{LiveRoomRecord, UserDatabase, hash_room_token};
use serde::Serialize;
use serde_json::{Value, json};
use subtle::ConstantTimeEq;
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
    bool::from(a.as_bytes().ct_eq(b.as_bytes()))
}

pub fn normalize_room_code(raw: &str) -> Option<String> {
    // Accept the display form (`K7MR-2WQH`) and pasted codes with stray spaces.
    let code: String =
        raw.chars().filter(|c| !c.is_whitespace() && *c != '-').map(|c| c.to_ascii_uppercase()).collect();
    if code.len() == 8 && code.bytes().all(|b| b.is_ascii_alphanumeric()) { Some(code) } else { None }
}

/// Pre-serialized WebSocket broadcast payload. When hover masking is active, all distinct visibility
/// variants are serialized once on publish so each recipient selects an `Arc<str>` without re-parsing JSON.
#[derive(Clone, Debug)]
pub enum RoomBroadcast {
    Shared(Arc<str>),
    HoverAware { full: Arc<str>, hide_blue: Arc<str>, hide_red: Arc<str>, hide_all: Arc<str> },
}

#[derive(Serialize)]
struct PublicRoomState<'a> {
    status: RoomStatus,
    game_number: u8,
    blue_side_team: TeamId,
    step_index: usize,
    blue_picks: &'a [String],
    red_picks: &'a [String],
    blue_bans: &'a [String],
    red_bans: &'a [String],
    pick_lanes: &'a std::collections::BTreeMap<String, String>,
    blue_hover: Option<&'a str>,
    red_hover: Option<&'a str>,
    blue_ready: bool,
    red_ready: bool,
    global_bans: &'a GlobalBanPools,
    games: &'a [RecordedRoomGame],
    rev: u64,
    turn_deadline_ms: Option<i64>,
    paused_remaining_ms: Option<i64>,
    pending_swap: Option<&'a SwapRequest>,
    next_blue_side_team: Option<TeamId>,
    countdown_until_ms: Option<i64>,
}

impl<'a> PublicRoomState<'a> {
    fn from_state(state: &'a RoomState, show_blue_hover: bool, show_red_hover: bool) -> Self {
        Self {
            status: state.status,
            game_number: state.game_number,
            blue_side_team: state.blue_side_team,
            step_index: state.step_index,
            blue_picks: &state.blue_picks,
            red_picks: &state.red_picks,
            blue_bans: &state.blue_bans,
            red_bans: &state.red_bans,
            pick_lanes: &state.pick_lanes,
            blue_hover: show_blue_hover.then_some(state.blue_hover.as_deref()).flatten(),
            red_hover: show_red_hover.then_some(state.red_hover.as_deref()).flatten(),
            blue_ready: state.blue_ready,
            red_ready: state.red_ready,
            global_bans: &state.global_bans,
            games: &state.games,
            rev: state.rev,
            turn_deadline_ms: state.turn_deadline_ms,
            paused_remaining_ms: state.paused_remaining_ms,
            pending_swap: state.pending_swap.as_ref(),
            next_blue_side_team: state.next_blue_side_team,
            countdown_until_ms: state.countdown_until_ms,
        }
    }
}

#[derive(Serialize)]
struct PublicSeat<'a> {
    display_name: &'a str,
    is_owner: bool,
    connected: bool,
}

#[derive(Serialize)]
struct PublicSeats<'a> {
    team_a: Option<PublicSeat<'a>>,
    team_b: Option<PublicSeat<'a>>,
}

#[derive(Serialize)]
struct SnapshotYou {
    participant_id: u64,
    is_owner: bool,
    seat: SeatId,
}

#[derive(Serialize)]
struct SnapshotFrame<'a> {
    #[serde(rename = "type")]
    kind: &'static str,
    room_code: &'a str,
    config: &'a RoomConfig,
    state: PublicRoomState<'a>,
    seats: PublicSeats<'a>,
    global_ban_active: bool,
    decider: bool,
    host_paid: bool,
    both_coaches_online: bool,
    participants: &'a [ParticipantInfo],
    server_now_ms: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    role: Option<RoomRole>,
    #[serde(skip_serializing_if = "Option::is_none")]
    you: Option<SnapshotYou>,
}

#[derive(Serialize)]
struct HoverFrame<'a> {
    #[serde(rename = "type")]
    kind: &'static str,
    blue_hover: Option<&'a str>,
    red_hover: Option<&'a str>,
    server_now_ms: i64,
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
    pub tx: broadcast::Sender<RoomBroadcast>,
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
    /// Acquires `state.write()` so concurrent WebSocket joins serialize strictly before or after close.
    pub async fn close(&self) {
        let _state = self.state.write().await;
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
            let _ = self.tx.send(RoomBroadcast::Shared(Arc::from(text)));
        }
    }

    pub async fn snapshot_text(&self, participant_id: Option<u64>) -> String {
        let state = self.state.read().await;
        let config = self.config.read().await;
        self.snapshot_text_locked(&state, &config, participant_id).await
    }

    /// Subscribe to future broadcasts and capture a fresh snapshot under the same room lock so
    /// lag recovery does not replay older queued broadcasts after sending the recovery snapshot.
    pub async fn resubscribe_with_snapshot(
        &self,
        participant_id: Option<u64>,
    ) -> (broadcast::Receiver<RoomBroadcast>, String) {
        let state = self.state.read().await;
        let config = self.config.read().await;
        let rx = self.tx.subscribe();
        let snap = self.snapshot_text_locked(&state, &config, participant_id).await;
        (rx, snap)
    }

    pub async fn snapshot_message(&self, participant_id: Option<u64>) -> Value {
        serde_json::from_str(&self.snapshot_text(participant_id).await).expect("SnapshotFrame JSON is valid")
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

    fn public_seats<'a>(state: &'a RoomState, participants: &[ParticipantInfo]) -> PublicSeats<'a> {
        let public_seat = |holder: Option<&'a SeatHolder>| {
            holder.map(|h| PublicSeat {
                display_name: &h.display_name,
                is_owner: h.is_owner,
                connected: participants.iter().any(|p| p.client_key == h.client_key),
            })
        };
        PublicSeats {
            team_a: public_seat(state.seats.team_a.as_ref()),
            team_b: public_seat(state.seats.team_b.as_ref()),
        }
    }

    // Callers hold state before config, including through persistence and publication.
    pub async fn snapshot_text_locked(
        &self,
        state: &RoomState,
        config: &RoomConfig,
        participant_id: Option<u64>,
    ) -> String {
        let participants = self.participants_list(state).await;
        let both_coaches_online = Self::both_coaches_online_in(state, &participants);
        let me = participants.iter().find(|p| Some(p.id) == participant_id);
        let (show_blue, show_red) = match me {
            Some(p) => {
                let actor = p.actor(state);
                (state.hover_visible_to(config, actor, 0), state.hover_visible_to(config, actor, 1))
            }
            None => (true, true),
        };
        let frame = SnapshotFrame {
            kind: "snapshot",
            room_code: &self.code,
            config,
            state: PublicRoomState::from_state(state, show_blue, show_red),
            seats: Self::public_seats(state, &participants),
            global_ban_active: global_ban_active(config, state.game_number),
            decider: config.best_of == 7 && state.game_number == 7,
            host_paid: self.is_paid,
            both_coaches_online,
            participants: &participants,
            server_now_ms: current_time_ms(),
            role: me.map(|p| p.role),
            you: me.map(|p| SnapshotYou { participant_id: p.id, is_owner: p.is_owner, seat: p.seat }),
        };
        serde_json::to_string(&frame).expect("SnapshotFrame is serializable")
    }

    /// Broadcast a room snapshot, pre-serializing hover-masked variants when hovers are private.
    pub async fn broadcast_snapshot_locked(&self, state: &RoomState, config: &RoomConfig) {
        let participants = self.participants_list(state).await;
        let both_coaches_online = Self::both_coaches_online_in(state, &participants);
        let now_ms = current_time_ms();
        let make = |show_blue: bool, show_red: bool| -> Arc<str> {
            let frame = SnapshotFrame {
                kind: "snapshot",
                room_code: &self.code,
                config,
                state: PublicRoomState::from_state(state, show_blue, show_red),
                seats: Self::public_seats(state, &participants),
                global_ban_active: global_ban_active(config, state.game_number),
                decider: config.best_of == 7 && state.game_number == 7,
                host_paid: self.is_paid,
                both_coaches_online,
                participants: &participants,
                server_now_ms: now_ms,
                role: None,
                you: None,
            };
            Arc::from(serde_json::to_string(&frame).expect("SnapshotFrame is serializable"))
        };
        let broadcast = if config.reveal_hover || (state.blue_hover.is_none() && state.red_hover.is_none()) {
            RoomBroadcast::Shared(make(true, true))
        } else {
            let full = make(true, true);
            let hide_blue = if state.blue_hover.is_some() { make(false, true) } else { full.clone() };
            let hide_red = if state.red_hover.is_some() { make(true, false) } else { full.clone() };
            let hide_all = if state.blue_hover.is_some() && state.red_hover.is_some() {
                make(false, false)
            } else if state.blue_hover.is_some() {
                hide_blue.clone()
            } else {
                hide_red.clone()
            };
            RoomBroadcast::HoverAware { full, hide_blue, hide_red, hide_all }
        };
        let _ = self.tx.send(broadcast);
    }

    /// Broadcast a hover update, pre-serializing hover-masked variants once for all recipients.
    pub fn broadcast_hover(&self, state: &RoomState, config: &RoomConfig) {
        let now_ms = current_time_ms();
        let make = |show_blue: bool, show_red: bool| -> Arc<str> {
            let frame = HoverFrame {
                kind: "hover",
                blue_hover: show_blue.then_some(state.blue_hover.as_deref()).flatten(),
                red_hover: show_red.then_some(state.red_hover.as_deref()).flatten(),
                server_now_ms: now_ms,
            };
            Arc::from(serde_json::to_string(&frame).expect("HoverFrame is serializable"))
        };
        let broadcast = if config.reveal_hover || (state.blue_hover.is_none() && state.red_hover.is_none()) {
            RoomBroadcast::Shared(make(true, true))
        } else {
            let full = make(true, true);
            let hide_blue = if state.blue_hover.is_some() { make(false, true) } else { full.clone() };
            let hide_red = if state.red_hover.is_some() { make(true, false) } else { full.clone() };
            let hide_all = if state.blue_hover.is_some() && state.red_hover.is_some() {
                make(false, false)
            } else if state.blue_hover.is_some() {
                hide_blue.clone()
            } else {
                hide_red.clone()
            };
            RoomBroadcast::HoverAware { full, hide_blue, hide_red, hide_all }
        };
        let _ = self.tx.send(broadcast);
    }

    /// Selects the pre-masked broadcast frame this participant is permitted to receive (zero JSON re-parsing).
    pub async fn resolve_broadcast(&self, broadcast: RoomBroadcast, participant: &ParticipantInfo) -> Arc<str> {
        match broadcast {
            RoomBroadcast::Shared(text) => text,
            RoomBroadcast::HoverAware { full, hide_blue, hide_red, hide_all } => {
                let state = self.state.read().await;
                let config = self.config.read().await;
                let actor = participant.actor(&state);
                match (state.hover_visible_to(&config, actor, 0), state.hover_visible_to(&config, actor, 1)) {
                    (true, true) => full,
                    (false, true) => hide_blue,
                    (true, false) => hide_red,
                    (false, false) => hide_all,
                }
            }
        }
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
        self.broadcast_snapshot_locked(&state, &config).await;
        self.broadcast_presence(&state).await;
    }

    pub fn should_persist(status: RoomStatus, action: &str) -> bool {
        matches!(
            action,
            "start"
                | "ready"
                | "lock"
                | "assign_lane"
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
        self.schedule_timer_with_min_delay(st, state, 0);
    }

    fn schedule_timer_with_min_delay(self: &Arc<Self>, st: Arc<AppState>, state: &RoomState, min_delay_ms: u64) {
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
            let wait_ms = ((deadline_ms - current_time_ms()).max(0) as u64).max(min_delay_ms);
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
            let mut next = state.clone();
            if matches!(
                next.on_timeout(&config, &st.rooms.valid_heroes, &st.rooms.valid_hero_set, now_ms, seed),
                Ok(true)
            ) {
                let cur_game = next.game_number;
                if matches!(next.status, RoomStatus::GameComplete | RoomStatus::SeriesComplete)
                    && room.both_coaches_online(&next).await
                    && let Some(game) = next.games.last_mut().filter(|g| g.game_number == cur_game)
                {
                    game.unmetered_game_plan = true;
                }
                if !room.persist_locked(&st, &next, None).await {
                    // Preserve SQLite consistency and retry with backoff rather than leaving the draft untimed.
                    room.schedule_timer_with_min_delay(st.clone(), &state, 2_000);
                    return;
                }
                *state = next;
                room.touch();
                room.broadcast_snapshot_locked(&state, &config).await;
                room.schedule_timer(st.clone(), &state);
            }
        });
        *slot = Some(join.abort_handle());
    }
}

enum CacheLoaded {
    Ready(Option<Arc<ActiveRoom>>),
    Retry,
}

pub struct RoomHub {
    rooms: RwLock<HashMap<String, Arc<ActiveRoom>>>,
    /// Monotonic counter incremented under `rooms.write()` on every room removal so a concurrent cold DB
    /// load cannot republish a room after `DELETE /rooms/{code}` removed it.
    delete_epoch: AtomicU64,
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
            delete_epoch: AtomicU64::new(0),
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

    async fn cache_loaded(
        &self,
        code: String,
        rec: LiveRoomRecord,
        expected_delete_epoch: Option<u64>,
    ) -> Result<CacheLoaded, RoomLoadError> {
        let now_secs = current_time_secs();
        if rec.expires_at <= now_secs {
            return Ok(CacheLoaded::Ready(None));
        }
        let loaded = Arc::new(ActiveRoom::from_record(&rec).map_err(|_| RoomLoadError::Corrupt)?);
        let mut rooms = self.rooms.write().await;
        if let Some(gen_before) = expected_delete_epoch
            && self.delete_epoch.load(Ordering::Acquire) != gen_before
        {
            return Ok(CacheLoaded::Retry);
        }
        let now_secs = current_time_secs();
        if let Some(existing) = rooms.get(&code).cloned() {
            if !existing.is_closed() && !existing.is_expired(now_secs) {
                return Ok(CacheLoaded::Ready(Some(existing)));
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
        Ok(CacheLoaded::Ready(Some(loaded)))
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
        let mut rooms = self.rooms.write().await;
        self.delete_epoch.fetch_add(1, Ordering::AcqRel);
        rooms.remove(&code)
    }

    pub async fn try_get_or_load(
        &self,
        st: &Arc<AppState>,
        raw_code: &str,
    ) -> Result<Option<Arc<ActiveRoom>>, RoomLoadError> {
        let Some(code) = normalize_room_code(raw_code) else {
            return Ok(None);
        };
        for _ in 0..3 {
            if let Some(existing) = self.lookup_cached(&code, current_time_secs()).await {
                return Ok(Some(existing));
            }
            let gen_before = self.delete_epoch.load(Ordering::Acquire);
            let code_for_db = code.clone();
            let rec = crate::state::blocking(st, move |st| st.db.get_live_room(&code_for_db))
                .await
                .map_err(|_| RoomLoadError::Db)?;
            let Some(rec) = rec else {
                return Ok(None);
            };
            match self.cache_loaded(code.clone(), rec, Some(gen_before)).await? {
                CacheLoaded::Ready(room) => return Ok(room),
                CacheLoaded::Retry => continue,
            }
        }
        Ok(None)
    }

    pub async fn get_or_load(&self, db: &UserDatabase, raw_code: &str) -> Option<Arc<ActiveRoom>> {
        let code = normalize_room_code(raw_code)?;
        for _ in 0..3 {
            if let Some(existing) = self.lookup_cached(&code, current_time_secs()).await {
                return Some(existing);
            }
            let gen_before = self.delete_epoch.load(Ordering::Acquire);
            let rec = db.get_live_room(&code).ok().flatten()?;
            match self.cache_loaded(code.clone(), rec, Some(gen_before)).await.ok()? {
                CacheLoaded::Ready(room) => return room,
                CacheLoaded::Retry => continue,
            }
        }
        None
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
