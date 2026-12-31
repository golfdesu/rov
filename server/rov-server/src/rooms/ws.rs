//! WebSocket session loop for Live Draft Rooms.
//!
//! Authentication happens in the first JSON frame (`{"type":"auth","token":"...","display_name":"..."}`)
//! so tokens never travel in query strings or server access logs.

use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::body::Bytes;
use axum::extract::ws::{Message, WebSocket};
use rov_core::draft_room::{RoomActionError, RoomConfig, RoomRole, RoomState, SeatId};
use rov_db::{hash_room_token, valid_predict_client_id};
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
const AI_LIMIT_PER_SEC: u32 = 1;
const GAME_PLAN_LIMIT_PER_SEC: u32 = 2;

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
    send_error_for(socket, code, message, None).await
}

async fn send_error_for(socket: &mut WebSocket, code: &str, message: &str, request_id: Option<&str>) -> bool {
    let mut payload = json!({ "type": "error", "code": code, "message": message });
    if let Some(id) = request_id {
        payload["request_id"] = Value::String(id.to_string());
    }
    send_json(socket, &payload).await
}

fn parse_request_id(msg: &Value) -> Option<String> {
    let raw = msg.get("request_id").and_then(Value::as_str)?.trim();
    if !raw.is_empty() && raw.len() <= 32 && raw.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
        Some(raw.to_string())
    } else {
        None
    }
}

async fn authenticate(
    socket: &mut WebSocket,
    room: &ActiveRoom,
    conn_id: u64,
    authed_user_id: Option<i64>,
) -> Option<ParticipantInfo> {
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
    let token = msg.get("token").and_then(Value::as_str).unwrap_or("").trim();
    let role = if token.is_empty() {
        RoomRole::Spectator
    } else {
        let Some(role) = room.verify_token(token) else {
            let _ = send_error(socket, "invalid_token", "Invalid room token").await;
            let _ = socket.send(Message::Close(None)).await;
            return None;
        };
        role
    };
    if room.is_expired(current_time_secs()) {
        let _ = send_error(socket, "room_expired", "Room has expired").await;
        let _ = socket.send(Message::Close(None)).await;
        return None;
    }
    if room.is_closed() {
        let _ = send_error(socket, "room_closed", "Room was closed by its owner").await;
        let _ = socket.send(Message::Close(None)).await;
        return None;
    }
    let is_owner = match room.host_user_id {
        Some(owner_uid) => match authed_user_id {
            Some(uid) => uid == owner_uid,
            None => role == RoomRole::Host,
        },
        None => role == RoomRole::Host,
    };
    let effective_role = if is_owner {
        RoomRole::Host
    } else if role == RoomRole::Host {
        RoomRole::Spectator
    } else {
        role
    };
    let display_name = sanitize_display_name(msg.get("display_name").and_then(Value::as_str), effective_role);
    let client_key = msg
        .get("client_id")
        .and_then(Value::as_str)
        .and_then(valid_predict_client_id)
        .map_or_else(|| format!("conn:{conn_id}"), |id| hash_room_token(&format!("{}:{id}", room.code)));
    Some(ParticipantInfo {
        id: conn_id,
        role: effective_role,
        display_name,
        is_owner,
        seat: SeatId::Spectator,
        client_key,
        user_id: authed_user_id,
    })
}

pub async fn handle_socket(
    mut socket: WebSocket,
    st: Arc<AppState>,
    room: Arc<ActiveRoom>,
    guard: WsConnGuard,
    authed_user_id: Option<i64>,
) {
    let conn_id = st.rooms.next_participant_id();
    let Some(participant) = authenticate(&mut socket, &room, conn_id, authed_user_id).await else {
        return;
    };
    let (mut rx, snapshot) = {
        let mut state = room.state.write().await;
        let config = room.config.read().await;
        let mut next = state.clone();
        let team = next.seats.team_for_key(&participant.client_key).or_else(|| {
            let team = match participant.role {
                RoomRole::Blue => next.team_on_side(0),
                RoomRole::Red => next.team_on_side(1),
                _ => return None,
            };
            next.seats.get(team).is_none().then_some(team)
        });
        if let Some(team) = team {
            next.claim_seat(SeatId::from_team(Some(team)), participant.holder()).expect("resolved available seat");
        }
        if next != *state {
            if !room.persist_locked(&st, &next, None).await {
                drop(config);
                drop(state);
                let _ = send_error(&mut socket, "invalid_state", "Could not persist room seat").await;
                let _ = socket.send(Message::Close(None)).await;
                return;
            }
            *state = next;
        }
        room.participants.write().await.insert(conn_id, participant.clone());
        room.touch();
        let broadcast = room.snapshot_locked(&state, &config, None).await;
        room.broadcast_json(&broadcast).await;
        let rx = room.tx.subscribe();
        room.broadcast_presence(&state).await;
        room.schedule_timer(st.clone(), &state);
        (rx, room.snapshot_locked(&state, &config, Some(conn_id)).await)
    };
    if !send_json(&mut socket, &snapshot).await {
        room.release_ephemeral_seats(&st, &participant.client_key, conn_id).await;
        return;
    }

    let mut hover_limiter = WindowCounter::new(HOVER_LIMIT_PER_SEC);
    let mut action_limiter = WindowCounter::new(ACTION_LIMIT_PER_SEC);
    let mut ai_limiter = WindowCounter::new(AI_LIMIT_PER_SEC);
    let mut game_plan_limiter = WindowCounter::new(GAME_PLAN_LIMIT_PER_SEC);
    let mut ping_tick = tokio::time::interval(PING_INTERVAL);
    ping_tick.tick().await;

    loop {
        tokio::select! {
            _ = ping_tick.tick() => {
                if room.is_closed() {
                    let _ = send_error(&mut socket, "room_closed", "Room was closed by its owner").await;
                    let _ = socket.send(Message::Close(None)).await;
                    break;
                }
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
                        let payload = room.hide_hovers_for(payload, &participant).await;
                        if socket.send(Message::Text(payload.into())).await.is_err() {
                            break;
                        }
                        if room.is_closed() {
                            let _ = socket.send(Message::Close(None)).await;
                            break;
                        }
                    }
                    Err(RecvError::Lagged(_)) => {
                        let snap = room.snapshot_message(Some(conn_id)).await;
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
                        if !handle_client_message(
                            &mut socket,
                            &st,
                            &room,
                            &participant,
                            &guard.ip,
                            &msg,
                            &mut hover_limiter,
                            &mut action_limiter,
                            &mut ai_limiter,
                            &mut game_plan_limiter,
                        )
                        .await
                        {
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

    room.release_ephemeral_seats(&st, &participant.client_key, conn_id).await;
}

#[allow(clippy::too_many_arguments)]
async fn handle_client_message(
    socket: &mut WebSocket,
    st: &Arc<AppState>,
    room: &Arc<ActiveRoom>,
    participant: &ParticipantInfo,
    client_ip: &str,
    msg: &Value,
    hover_limiter: &mut WindowCounter,
    action_limiter: &mut WindowCounter,
    ai_limiter: &mut WindowCounter,
    game_plan_limiter: &mut WindowCounter,
) -> bool {
    let msg_type = msg.get("type").and_then(Value::as_str).unwrap_or("");
    if msg_type == "ping" {
        return send_json(socket, &json!({ "type": "pong", "server_now_ms": current_time_ms() })).await;
    }
    let req_id = if msg_type == "game_plan_request" { parse_request_id(msg) } else { None };
    if room.is_closed() {
        let _ = send_error_for(socket, "room_closed", "Room was closed by its owner", req_id.as_deref()).await;
        let _ = socket.send(Message::Close(None)).await;
        return false;
    }
    if room.is_expired(current_time_secs()) {
        let _ = send_error_for(socket, "room_expired", "Room has expired", req_id.as_deref()).await;
        let _ = socket.send(Message::Close(None)).await;
        return false;
    }
    if msg_type == "ai_request" {
        // Answered to this socket only; unmetered for all tiers, but requires two distinct seated coaches online.
        let built = {
            let state = room.state.read().await;
            let config = room.config.read().await;
            let both_online = room.both_coaches_online(&state).await;
            if !both_online {
                None
            } else {
                Some(
                    crate::rooms::ai::private_ai_request(&state, &config, participant.actor(&state))
                        .map(|req| (req, state.game_number, state.step_index, state.rev)),
                )
            }
        };
        let (req, game_number, step_index, rev) = match built {
            Some(Ok(built)) => built,
            Some(Err(err)) => return send_error(socket, err.code(), &err.message()).await,
            None => {
                return send_error(
                    socket,
                    "ai_requires_two_coaches",
                    "Private AI activates when both team coaches are online",
                )
                .await;
            }
        };
        if !ai_limiter.allow()
            || !st.limiters.room_ai_room.check_and_record(&room.code)
            || !st.limiters.room_ai_ip.check_and_record(client_ip)
        {
            return send_error(socket, "ai_rate_limited", "Too many AI requests").await;
        }
        let Ok(_permit) = st.room_ai_permits.try_acquire() else {
            return send_error(socket, "ai_busy", "AI is busy right now").await;
        };
        let host_user_id = room.host_user_id;
        let host_client_id = room.host_client_id.clone();
        let answer = crate::state::blocking(st, move |st| {
            let res = crate::routes::predict::predict_unmetered(st, req);
            if res.is_ok() {
                let host_user = host_user_id.and_then(|uid| st.db.get_user_by_id(uid).ok().flatten());
                if !st.is_admin_activity(host_user.as_ref(), host_client_id.as_deref()) {
                    let _ = st.db.record_site_events(&[("room_ai_predict".into(), 1)]);
                }
            }
            res
        })
        .await;
        return match answer {
            Ok(prediction) => {
                send_json(
                    socket,
                    &json!({"type": "ai", "game_number": game_number, "step_index": step_index, "rev": rev,
                        "prediction": prediction}),
                )
                .await
            }
            Err(_) => send_error(socket, "ai_unavailable", "AI is unavailable right now").await,
        };
    }
    if msg_type == "game_plan_request" {
        if !game_plan_limiter.allow() || !st.limiters.game_plan.check_and_record(client_ip) {
            return send_error_for(socket, "rate_limited", "Too many requests", req_id.as_deref()).await;
        }
        let perspective = match msg.get("perspective").and_then(Value::as_str).unwrap_or("blue") {
            "red" => "red",
            _ => "blue",
        };
        let lang = match msg.get("lang").and_then(Value::as_str).unwrap_or("th") {
            "en" => "en",
            _ => "th",
        };
        let plan_req = {
            let state = room.state.read().await;
            let requested_game = msg
                .get("game_number")
                .and_then(Value::as_u64)
                .and_then(|n| u8::try_from(n).ok())
                .unwrap_or(state.game_number);
            let Some(game) = state.games.iter().rev().find(|g| g.game_number == requested_game) else {
                drop(state);
                return send_error_for(socket, "invalid_state", "Game is not complete", req_id.as_deref()).await;
            };
            if !game.unmetered_game_plan {
                drop(state);
                return send_error_for(
                    socket,
                    "game_plan_requires_two_coaches",
                    "Unmetered room game plan requires both team coaches online when the draft finished",
                    req_id.as_deref(),
                )
                .await;
            }
            let pick_lanes =
                if requested_game == state.game_number { state.pick_lanes.clone() } else { game.pick_lanes.clone() };
            (
                requested_game,
                rov_core::game_plan::types::GamePlanRequest {
                    blue_picks: game.blue_picks.clone(),
                    red_picks: game.red_picks.clone(),
                    blue_bans: game.blue_bans.clone(),
                    red_bans: game.red_bans.clone(),
                    pick_lanes: pick_lanes.into_iter().collect(),
                    perspective: perspective.to_string(),
                    lang: lang.to_string(),
                },
            )
        };
        let (game_number, req) = plan_req;
        let Ok(_permit) = st.room_ai_permits.try_acquire() else {
            return send_error_for(socket, "ai_busy", "AI is busy right now", req_id.as_deref()).await;
        };
        let host_user_id = room.host_user_id;
        let host_client_id = room.host_client_id.clone();
        let answer = crate::state::blocking(st, move |st| {
            let tables = st.plan_tables()?;
            let plan = rov_core::game_plan::plan::build_game_plan(
                &req,
                &st.predictor,
                &tables.facts,
                &tables.knowledge,
                Some(tables.matchups.as_ref()),
            )
            .map_err(|_| crate::error::ApiError::new(422, "Invalid hero or lane in the finalized draft"))?;
            let host_user = host_user_id.and_then(|uid| st.db.get_user_by_id(uid).ok().flatten());
            if !st.is_admin_activity(host_user.as_ref(), host_client_id.as_deref()) {
                let _ = st.db.record_site_events(&[("feat_game_plan".into(), 1)]);
            }
            serde_json::to_value(&plan).map_err(|_| crate::error::ApiError::new(500, "Internal Server Error"))
        })
        .await;
        return match answer {
            Ok(plan) => {
                let mut payload = json!({
                    "type": "game_plan",
                    "game_number": game_number,
                    "perspective": perspective,
                    "lang": lang,
                    "plan": plan,
                });
                if let Some(id) = req_id {
                    payload["request_id"] = Value::String(id);
                }
                send_json(socket, &payload).await
            }
            Err(_) => {
                send_error_for(socket, "game_plan_unavailable", "Game plan is unavailable right now", req_id.as_deref())
                    .await
            }
        };
    }
    if msg_type == "hover" {
        if !hover_limiter.allow() {
            return send_error(socket, "rate_limited", "Too many hover updates").await;
        }
        let hero = msg.get("hero").and_then(Value::as_str).map(String::from);
        let mut state = room.state.write().await;
        let config = room.config.read().await;
        let actor = participant.actor(&state);
        match state.set_hover(&config, actor, hero, &st.rooms.valid_hero_set) {
            Ok(()) => {
                room.touch();
                room.broadcast_json(&json!({
                    "type": "hover",
                    "blue_hover": state.blue_hover,
                    "red_hover": state.red_hover,
                    "server_now_ms": current_time_ms(),
                }))
                .await;
                true
            }
            Err(err) => {
                drop(config);
                drop(state);
                send_error(socket, err.code(), &err.message()).await
            }
        }
    } else {
        if !action_limiter.allow() {
            return send_error(socket, "rate_limited", "Too many room actions").await;
        }
        let outcome = {
            let mut state = room.state.write().await;
            let mut config = room.config.write().await;
            let was_drafting = state.status == rov_core::draft_room::RoomStatus::Drafting;
            let mut next_state = state.clone();
            let mut next_config = config.clone();
            let participants = room.participants.read().await;
            let result = apply_action(
                &mut next_state,
                &mut next_config,
                room.is_paid,
                participant,
                &participants,
                msg_type,
                msg,
                &st.rooms.valid_hero_set,
                current_time_ms(),
            );
            drop(participants);
            if result.is_ok() {
                let game_completed = msg_type == "lock"
                    && was_drafting
                    && matches!(
                        next_state.status,
                        rov_core::draft_room::RoomStatus::GameComplete
                            | rov_core::draft_room::RoomStatus::SeriesComplete
                    );
                let cur_game = next_state.game_number;
                if game_completed
                    && room.both_coaches_online(&next_state).await
                    && let Some(game) = next_state.games.last_mut().filter(|g| g.game_number == cur_game)
                {
                    game.unmetered_game_plan = true;
                }
                if ActiveRoom::should_persist(next_state.status, msg_type)
                    && !room
                        .persist_locked(st, &next_state, (msg_type == "update_config").then_some(&next_config))
                        .await
                {
                    Err(RoomActionError::InvalidState("could not persist room"))
                } else {
                    *state = next_state;
                    *config = next_config;
                    room.touch();
                    let snapshot = room.snapshot_locked(&state, &config, None).await;
                    room.broadcast_json(&snapshot).await;
                    room.schedule_timer(st.clone(), &state);
                    Ok(game_completed)
                }
            } else {
                result.map(|()| false)
            }
        };
        match outcome {
            Ok(game_completed) => {
                if game_completed {
                    let host_user_id = room.host_user_id;
                    let host_client_id = room.host_client_id.clone();
                    let _ = crate::state::blocking(st, move |st| {
                        let host_user = host_user_id.and_then(|uid| st.db.get_user_by_id(uid).ok().flatten());
                        if !st.is_admin_activity(host_user.as_ref(), host_client_id.as_deref()) {
                            let _ = st.db.record_site_events(&[("room_game_completed".into(), 1)]);
                        }
                    })
                    .await;
                }
                true
            }
            Err(err @ RoomActionError::RevConflict { .. }) => {
                if !send_error(socket, err.code(), &err.message()).await {
                    return false;
                }
                let snap = room.snapshot_message(Some(participant.id)).await;
                send_json(socket, &snap).await
            }
            Err(err) => send_error(socket, err.code(), &err.message()).await,
        }
    }
}

fn merged_config(cfg: &RoomConfig, msg: &Value) -> Result<RoomConfig, RoomActionError> {
    let mut merged = serde_json::to_value(cfg).expect("RoomConfig is serializable");
    for key in [
        "best_of",
        "global_ban",
        "timer_seconds",
        "timeout_mode",
        "ai_mode",
        "team_a_name",
        "team_b_name",
        "league",
        "reveal_hover",
    ] {
        if let Some(value) = msg.get(key) {
            merged[key] = value.clone();
        }
    }
    serde_json::from_value(merged).map_err(|_| RoomActionError::InvalidConfig("invalid room rule value"))
}

fn requested_seat(msg: &Value) -> Result<SeatId, RoomActionError> {
    serde_json::from_value(msg["seat"].clone()).map_err(|_| RoomActionError::InvalidState("invalid seat"))
}

#[allow(clippy::too_many_arguments)]
fn apply_action(
    state: &mut RoomState,
    config: &mut RoomConfig,
    is_paid: bool,
    participant: &ParticipantInfo,
    participants: &std::collections::HashMap<u64, ParticipantInfo>,
    msg_type: &str,
    msg: &Value,
    valid_heroes: &std::collections::HashSet<String>,
    now_ms: i64,
) -> Result<(), RoomActionError> {
    let actor = participant.actor(state);
    match msg_type {
        "claim_seat" => state.claim_seat(requested_seat(msg)?, participant.holder()),
        "clear_seat" => {
            if !actor.is_owner {
                return Err(RoomActionError::Forbidden);
            }
            let team = requested_seat(msg)?.team().ok_or(RoomActionError::InvalidState("invalid team seat"))?;
            if state
                .seats
                .get(team)
                .is_some_and(|holder| participants.values().any(|p| p.client_key == holder.client_key))
            {
                return Err(RoomActionError::InvalidState("seat holder is connected"));
            }
            state.clear_seat(actor, team)
        }
        "ready" => {
            let ready = msg.get("ready").and_then(Value::as_bool).unwrap_or(true);
            state.set_ready(config, actor, ready, now_ms)
        }
        "start" | "force_start" => state.start_draft(config, actor, now_ms),
        "force_next_game" => state.force_next_game(config, actor, false, now_ms),
        "restart_series" => state.restart_series(config, actor),
        "update_config" => {
            if !actor.is_owner {
                return Err(RoomActionError::Forbidden);
            }
            if state.status != rov_core::draft_room::RoomStatus::Lobby
                || state.game_number != 1
                || state.step_index != 0
            {
                return Err(RoomActionError::ConfigLocked);
            }
            let merged = merged_config(config, msg)?;
            state.update_config(config, actor, merged, is_paid)
        }
        "request_swap" => state.request_swap(config, actor, now_ms),
        "respond_swap" => {
            let accept = msg
                .get("accept")
                .and_then(Value::as_bool)
                .ok_or(RoomActionError::InvalidState("accept must be a boolean"))?;
            state.respond_swap(config, actor, accept)
        }
        "lock" => {
            let hero = msg.get("hero").and_then(Value::as_str).unwrap_or("");
            let expected_rev = msg.get("rev").and_then(Value::as_u64).unwrap_or(0);
            state.lock_hero(config, actor, hero, expected_rev, valid_heroes, now_ms)
        }
        "assign_lane" => {
            let hero = msg.get("hero").and_then(Value::as_str).unwrap_or("");
            let lane = msg.get("lane").and_then(Value::as_str).unwrap_or("");
            state.assign_lane(actor, hero, lane)
        }
        "pause" => state.pause(actor, now_ms),
        "resume" => state.resume(config, actor, now_ms),
        "undo" => state.undo(config, actor, now_ms),
        "finish_game" | "set_winner" => {
            let winner_side = match msg.get("winner_side") {
                Some(Value::Null) => None,
                Some(Value::String(side)) => Some(side.as_str()),
                _ => return Err(RoomActionError::InvalidState("winner_side must be blue, red, or null")),
            };
            state.set_winner(config, actor, winner_side)
        }
        "next_game" => {
            let swap_sides = msg.get("swap_sides").and_then(Value::as_bool).unwrap_or(true);
            state.force_next_game(config, actor, swap_sides, now_ms)
        }
        _ => Err(RoomActionError::InvalidState("unknown message type")),
    }
}
