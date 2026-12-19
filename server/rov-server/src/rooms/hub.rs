//! In-memory Live Draft Room registry, token verification, connection limits, and authoritative timer loop.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicI64, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use rov_core::draft_room::{RoomConfig, RoomRole, RoomState, RoomStatus};
use rov_db::{LiveRoomRecord, UserDatabase, hash_room_token};
use serde::Serialize;
use serde_json::{Value, json};
use tokio::sync::{RwLock, broadcast};

use crate::state::AppState;

pub const MAX_ACTIVE_ROOMS: usize = 500;
pub const MAX_CONNS_PER_ROOM: usize = 30;
pub const MAX_WS_PER_IP: usize = 10;
pub const MAX_WS_FRAME_BYTES: usize = 4096;
pub const FREE_ROOM_TTL_SECS: i64 = 4 * 3600;
pub const PAID_ROOM_TTL_SECS: i64 = 24 * 3600;
pub const FREE_MAX_ROOMS: i64 = 1;
pub const PAID_MAX_ROOMS: i64 = 5;
const IDLE_EVICT_MS: i64 = 30 * 60 * 1000;
const BROADCAST_CAPACITY: usize = 128;

pub fn current_time_secs() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs() as i64
}

pub fn current_time_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as i64
}

fn ct_eq(a: &str, b: &str) -> bool {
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
    let code = raw.trim().to_ascii_uppercase();
    if code.len() == 8 && code.bytes().all(|b| b.is_ascii_alphanumeric()) { Some(code) } else { None }
}

#[derive(Clone, Debug, Serialize)]
pub struct ParticipantInfo {
    pub id: u64,
    pub role: RoomRole,
    pub display_name: String,
}

pub struct ActiveRoom {
    pub code: String,
    pub config: RoomConfig,
    /// SHA-256 hex digests in order: `[host, blue, red, spectator]`.
    pub token_hashes: [String; 4],
    pub expires_at: i64,
    pub state: RwLock<RoomState>,
    pub participants: RwLock<HashMap<u64, ParticipantInfo>>,
    pub tx: broadcast::Sender<String>,
    pub last_activity_ms: AtomicI64,
    active_conns: Mutex<usize>,
    timer_gen: AtomicU64,
}

impl ActiveRoom {
    pub fn from_record(rec: &LiveRoomRecord) -> Result<Self, String> {
        let config: RoomConfig = serde_json::from_str(&rec.config_json).map_err(|e| e.to_string())?;
        let state: RoomState = serde_json::from_str(&rec.state_json).map_err(|e| e.to_string())?;
        let (tx, _rx) = broadcast::channel(BROADCAST_CAPACITY);
        Ok(Self {
            code: rec.room_code.clone(),
            config,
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
        })
    }

    pub fn is_expired(&self, now_secs: i64) -> bool {
        now_secs >= self.expires_at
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

    pub async fn participants_list(&self) -> Vec<ParticipantInfo> {
        let mut list: Vec<ParticipantInfo> = self.participants.read().await.values().cloned().collect();
        list.sort_by_key(|p| p.id);
        list
    }

    pub async fn broadcast_json(&self, value: &Value) {
        if let Ok(text) = serde_json::to_string(value) {
            let _ = self.tx.send(text);
        }
    }

    pub async fn snapshot_message(&self, role: Option<RoomRole>) -> Value {
        let state = self.state.read().await.clone();
        let participants = self.participants_list().await;
        let mut msg = json!({
            "type": "snapshot",
            "room_code": self.code,
            "config": self.config,
            "state": state,
            "participants": participants,
            "server_now_ms": current_time_ms(),
        });
        if let Some(r) = role {
            msg["role"] = json!(r);
        }
        msg
    }

    pub async fn broadcast_presence(&self) {
        let participants = self.participants_list().await;
        self.broadcast_json(&json!({
            "type": "presence",
            "participants": participants,
            "server_now_ms": current_time_ms(),
        }))
        .await;
    }

    pub async fn persist_state(self: &Arc<Self>, st: &Arc<AppState>) {
        let (state_json, status) = {
            let guard = self.state.read().await;
            (serde_json::to_string(&*guard), guard.status.as_str().to_string())
        };
        if let Ok(json_str) = state_json {
            let code = self.code.clone();
            let _ = crate::state::blocking(st, move |st| st.db.update_live_room_state(&code, &json_str, &status)).await;
        }
    }

    pub fn should_persist(status: RoomStatus, action: &str) -> bool {
        matches!(action, "start" | "ready" | "finish_game" | "next_game" | "undo" | "pause" | "resume")
            || matches!(status, RoomStatus::GameComplete | RoomStatus::SeriesComplete)
    }

    /// Arm an authoritative server-side timer task matching the current `(status, rev, turn_deadline_ms)`.
    pub fn schedule_timer(self: &Arc<Self>, st: Arc<AppState>, state: &RoomState) {
        let timer_id = self.timer_gen.fetch_add(1, Ordering::AcqRel) + 1;
        if state.status != RoomStatus::Drafting {
            return;
        }
        let Some(deadline_ms) = state.turn_deadline_ms else {
            return;
        };
        let expected_rev = state.rev;
        let room = self.clone();
        tokio::spawn(async move {
            let wait_ms = (deadline_ms - current_time_ms()).max(0) as u64;
            tokio::time::sleep(std::time::Duration::from_millis(wait_ms)).await;
            if room.timer_gen.load(Ordering::Acquire) != timer_id {
                return;
            }
            if room.is_expired(current_time_secs()) {
                return;
            }
            let (changed, next_state) = {
                let mut guard = room.state.write().await;
                if guard.status != RoomStatus::Drafting || guard.rev != expected_rev {
                    return;
                }
                let now_ms = current_time_ms();
                let seed = (now_ms as u64) ^ (guard.rev.wrapping_mul(0x9E37_79B9_7F4A_7C15));
                match guard.on_timeout(&room.config, &st.rooms.valid_heroes, &st.rooms.valid_hero_set, now_ms, seed) {
                    Ok(true) => (true, guard.clone()),
                    _ => (false, guard.clone()),
                }
            };
            if changed {
                room.touch();
                let snapshot = room.snapshot_message(None).await;
                room.broadcast_json(&snapshot).await;
                if matches!(next_state.status, RoomStatus::Paused | RoomStatus::GameComplete) {
                    room.persist_state(&st).await;
                }
                room.schedule_timer(st, &next_state);
            }
        });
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

    /// Drop expired rooms and idle disconnected rooms from memory to bound RAM usage.
    pub async fn sweep(&self, db: &UserDatabase) {
        let now_secs = current_time_secs();
        let now_ms = current_time_ms();
        let mut rooms = self.rooms.write().await;
        rooms.retain(|_, room| {
            if room.is_expired(now_secs) {
                return false;
            }
            if room.connection_count() == 0 && now_ms - room.last_activity_ms.load(Ordering::Relaxed) > IDLE_EVICT_MS {
                return false;
            }
            true
        });
        drop(rooms);
        let _ = db.purge_expired_live_rooms();
    }

    pub async fn insert_room(&self, room: Arc<ActiveRoom>) -> Result<(), &'static str> {
        let mut rooms = self.rooms.write().await;
        if rooms.len() >= MAX_ACTIVE_ROOMS {
            return Err("room_capacity_full");
        }
        rooms.insert(room.code.clone(), room);
        Ok(())
    }

    pub async fn get_or_load(&self, db: &UserDatabase, raw_code: &str) -> Option<Arc<ActiveRoom>> {
        let code = normalize_room_code(raw_code)?;
        let now_secs = current_time_secs();
        let existing = self.rooms.read().await.get(&code).cloned();
        if let Some(existing) = existing {
            if existing.is_expired(now_secs) {
                self.rooms.write().await.remove(&code);
                return None;
            }
            return Some(existing);
        }
        let rec = db.get_live_room(&code).ok().flatten()?;
        if rec.expires_at <= now_secs {
            return None;
        }
        let loaded = Arc::new(ActiveRoom::from_record(&rec).ok()?);
        let mut rooms = self.rooms.write().await;
        if let Some(existing) = rooms.get(&code).cloned() {
            return Some(existing);
        }
        if rooms.len() < MAX_ACTIVE_ROOMS {
            rooms.insert(code, loaded.clone());
        }
        Some(loaded)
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
