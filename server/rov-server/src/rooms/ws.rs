//! WebSocket session loop for Live Draft Rooms.
//!
//! Authentication happens in the first JSON frame (`{"type":"auth","token":"...","display_name":"..."}`)
//! so tokens never travel in query strings or server access logs.

use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::body::Bytes;
use axum::extract::ws::{Message, WebSocket};
use rov_core::draft_room::{RoomActionError, RoomRole};
use serde_json::{Value, json};
use tokio::sync::broadcast::error::RecvError;

use crate::rooms::hub::{
    ActiveRoom, MAX_WS_FRAME_BYTES, ParticipantInfo, WsConnGuard, current_time_ms, current_time_secs,
};
use crate::state::AppState;

const AUTH_TIMEOUT: Duration = Duration::from_secs(5);
const PING_INTERVAL: Duration = Duration::from_secs(25);
const MAX_DISPLAY_NAME_CHARS: usize = 24;
const HOVER_LIMIT_PER_SEC: u32 = 10;
const ACTION_LIMIT_PER_SEC: u32 = 5;

struct WindowCounter {
    started_at: Instant,
    count: u32,
    limit: u32,
}

impl WindowCounter {
    fn new(limit: u32) -> Self {
        Self { started_at: Instant::now(), count: 0, limit }
    }

    fn allow(&mut self) -> bool {
        if self.started_at.elapsed() >= Duration::from_secs(1) {
            self.started_at = Instant::now();
            self.count = 0;
        }
        if self.count >= self.limit {
            return false;
        }
        self.count += 1;
        true
    }
}

fn sanitize_display_name(raw: Option<&str>, role: RoomRole) -> String {
    let cleaned: String = raw.unwrap_or("").chars().filter(|c| !c.is_control()).take(MAX_DISPLAY_NAME_CHARS).collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        match role {
            RoomRole::Host => "Host".to_string(),
            RoomRole::Blue => "Blue Coach".to_string(),
            RoomRole::Red => "Red Coach".to_string(),
            RoomRole::Spectator => "Spectator".to_string(),
        }
    } else {
        trimmed.to_string()
    }
}

async fn send_json(socket: &mut WebSocket, value: &Value) -> bool {
    let Ok(text) = serde_json::to_string(value) else {
        return false;
    };
    socket.send(Message::Text(text.into())).await.is_ok()
}

async fn send_error(socket: &mut WebSocket, code: &str, message: &str) -> bool {
    send_json(socket, &json!({ "type": "error", "code": code, "message": message })).await
}

async fn authenticate(socket: &mut WebSocket, room: &ActiveRoom) -> Option<(RoomRole, String)> {
    let frame = tokio::time::timeout(AUTH_TIMEOUT, socket.recv()).await.ok()??;
    let Ok(Message::Text(text)) = frame else {
        let _ = send_error(socket, "auth_required", "Expected auth frame").await;
        let _ = socket.send(Message::Close(None)).await;
        return None;
    };
    if text.len() > MAX_WS_FRAME_BYTES {
        let _ = send_error(socket, "frame_too_large", "Frame exceeds limit").await;
        let _ = socket.send(Message::Close(None)).await;
        return None;
    }
    let Ok(msg) = serde_json::from_str::<Value>(text.as_str()) else {
        let _ = send_error(socket, "invalid_json", "Invalid JSON").await;
        let _ = socket.send(Message::Close(None)).await;
        return None;
    };
    if msg.get("type").and_then(Value::as_str) != Some("auth") {
        let _ = send_error(socket, "auth_required", "First frame must be auth").await;
        let _ = socket.send(Message::Close(None)).await;
        return None;
    }
    let token = msg.get("token").and_then(Value::as_str).unwrap_or("");
    let Some(role) = room.verify_token(token) else {
        let _ = send_error(socket, "invalid_token", "Invalid room token").await;
        let _ = socket.send(Message::Close(None)).await;
        return None;
    };
    if room.is_expired(current_time_secs()) {
        let _ = send_error(socket, "room_expired", "Room has expired").await;
        let _ = socket.send(Message::Close(None)).await;
        return None;
    }
    let display_name = sanitize_display_name(msg.get("display_name").and_then(Value::as_str), role);
    Some((role, display_name))
}

pub async fn handle_socket(mut socket: WebSocket, st: Arc<AppState>, room: Arc<ActiveRoom>, _guard: WsConnGuard) {
    let Some((role, display_name)) = authenticate(&mut socket, &room).await else {
        return;
    };
    let conn_id = st.rooms.next_participant_id();
    let mut rx = room.tx.subscribe();
    room.participants.write().await.insert(conn_id, ParticipantInfo { id: conn_id, role, display_name });
    room.touch();

    let snapshot = room.snapshot_message(Some(role)).await;
    if !send_json(&mut socket, &snapshot).await {
        room.participants.write().await.remove(&conn_id);
        return;
    }
    room.broadcast_presence().await;

    let mut hover_limiter = WindowCounter::new(HOVER_LIMIT_PER_SEC);
    let mut action_limiter = WindowCounter::new(ACTION_LIMIT_PER_SEC);
    let mut ping_tick = tokio::time::interval(PING_INTERVAL);
    ping_tick.tick().await;

    loop {
        tokio::select! {
            _ = ping_tick.tick() => {
                if room.is_expired(current_time_secs()) {
                    let _ = send_error(&mut socket, "room_expired", "Room has expired").await;
                    let _ = socket.send(Message::Close(None)).await;
                    break;
                }
                if socket.send(Message::Ping(Bytes::new())).await.is_err() {
                    break;
                }
            }
            broadcast = rx.recv() => {
                match broadcast {
                    Ok(payload) => {
                        if socket.send(Message::Text(payload.into())).await.is_err() {
                            break;
                        }
                    }
                    Err(RecvError::Lagged(_)) => {
                        let snap = room.snapshot_message(Some(role)).await;
                        if !send_json(&mut socket, &snap).await {
                            break;
                        }
                    }
                    Err(RecvError::Closed) => break,
                }
            }
            incoming = socket.recv() => {
                match incoming {
                    Some(Ok(Message::Text(text))) => {
                        if text.len() > MAX_WS_FRAME_BYTES {
                            if !send_error(&mut socket, "frame_too_large", "Frame exceeds limit").await {
                                break;
                            }
                            continue;
                        }
                        let Ok(msg) = serde_json::from_str::<Value>(text.as_str()) else {
                            if !send_error(&mut socket, "invalid_json", "Invalid JSON").await {
                                break;
                            }
                            continue;
                        };
                        if !handle_client_message(&mut socket, &st, &room, role, &msg, &mut hover_limiter, &mut action_limiter).await {
                            break;
                        }
                    }
                    Some(Ok(Message::Ping(bytes))) => {
                        if socket.send(Message::Pong(bytes)).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                    Some(Ok(_)) => {}
                }
            }
        }
    }

    room.participants.write().await.remove(&conn_id);
    room.broadcast_presence().await;
}

async fn handle_client_message(
    socket: &mut WebSocket,
    st: &Arc<AppState>,
    room: &Arc<ActiveRoom>,
    role: RoomRole,
    msg: &Value,
    hover_limiter: &mut WindowCounter,
    action_limiter: &mut WindowCounter,
) -> bool {
    let msg_type = msg.get("type").and_then(Value::as_str).unwrap_or("");
    if msg_type == "ping" {
        return send_json(socket, &json!({ "type": "pong", "server_now_ms": current_time_ms() })).await;
    }
    if msg_type == "hover" {
        if !hover_limiter.allow() {
            return send_error(socket, "rate_limited", "Too many hover updates").await;
        }
        let hero = msg.get("hero").and_then(Value::as_str).map(String::from);
        let res = {
            let mut state = room.state.write().await;
            state
                .set_hover(&room.config, role, hero, &st.rooms.valid_hero_set)
                .map(|()| (state.blue_hover.clone(), state.red_hover.clone()))
        };
        match res {
            Ok((blue_hover, red_hover)) => {
                room.touch();
                room.broadcast_json(&json!({
                    "type": "hover",
                    "blue_hover": blue_hover,
                    "red_hover": red_hover,
                    "server_now_ms": current_time_ms(),
                }))
                .await;
                true
            }
            Err(err) => send_error(socket, err.code(), &err.message()).await,
        }
    } else {
        if !action_limiter.allow() {
            return send_error(socket, "rate_limited", "Too many room actions").await;
        }
        let now_ms = current_time_ms();
        let outcome = {
            let mut state = room.state.write().await;
            let result = apply_action(&mut state, room, role, msg_type, msg, &st.rooms.valid_hero_set, now_ms);
            result.map(|()| state.clone())
        };
        match outcome {
            Ok(next_state) => {
                room.touch();
                let snapshot = room.snapshot_message(None).await;
                room.broadcast_json(&snapshot).await;
                if ActiveRoom::should_persist(next_state.status, msg_type) {
                    room.persist_state(st).await;
                }
                room.schedule_timer(st.clone(), &next_state);
                true
            }
            Err(err @ RoomActionError::RevConflict { .. }) => {
                if !send_error(socket, err.code(), &err.message()).await {
                    return false;
                }
                let snap = room.snapshot_message(Some(role)).await;
                send_json(socket, &snap).await
            }
            Err(err) => send_error(socket, err.code(), &err.message()).await,
        }
    }
}

fn apply_action(
    state: &mut rov_core::draft_room::RoomState,
    room: &ActiveRoom,
    role: RoomRole,
    msg_type: &str,
    msg: &Value,
    valid_heroes: &std::collections::HashSet<String>,
    now_ms: i64,
) -> Result<(), RoomActionError> {
    match msg_type {
        "ready" => {
            let ready = msg.get("ready").and_then(Value::as_bool).unwrap_or(true);
            state.set_ready(&room.config, role, ready, now_ms)
        }
        "start" => state.start_draft(&room.config, role, now_ms),
        "lock" => {
            let hero = msg.get("hero").and_then(Value::as_str).unwrap_or("");
            let expected_rev = msg.get("rev").and_then(Value::as_u64).unwrap_or(0);
            state.lock_hero(&room.config, role, hero, expected_rev, valid_heroes, now_ms)
        }
        "assign_lane" => {
            let hero = msg.get("hero").and_then(Value::as_str).unwrap_or("");
            let lane = msg.get("lane").and_then(Value::as_str).unwrap_or("");
            state.assign_lane(role, hero, lane)
        }
        "pause" => state.pause(role, now_ms),
        "resume" => state.resume(&room.config, role, now_ms),
        "undo" => state.undo(&room.config, role, now_ms),
        "finish_game" => {
            let winner_side = msg.get("winner_side").and_then(Value::as_str).unwrap_or("");
            state.finish_game(&room.config, role, winner_side, now_ms)
        }
        "next_game" => {
            let swap_sides = msg.get("swap_sides").and_then(Value::as_bool).unwrap_or(true);
            state.next_game(&room.config, role, swap_sides)
        }
        _ => Err(RoomActionError::InvalidState("unknown message type")),
    }
}
