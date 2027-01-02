//! WebSocket session loop for Live Draft Rooms.
//!
//! Authentication happens in the first JSON frame (`{"type":"auth","token":"...","display_name":"..."}`)
//! so tokens never travel in query strings or server access logs.

use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::body::Bytes;
use axum::extract::ws::{Message, WebSocket};
use rov_core::draft_room::{AiMode, RoomActionError, RoomConfig, RoomRole, RoomState, RoomStatus, SeatId, TimeoutMode};
use rov_db::{hash_room_token, valid_predict_client_id};
use serde::Deserialize;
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

#[derive(Deserialize)]
struct AuthFrame {
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    token: Option<String>,
    #[serde(default)]
    display_name: Option<String>,
    #[serde(default)]
    client_id: Option<String>,
}

fn deserialize_double_option<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    Ok(Some(Option::deserialize(deserializer)?))
}

fn default_true() -> bool {
    true
}

#[derive(Deserialize)]
struct RoomConfigPatch {
    #[serde(default)]
    best_of: Option<u8>,
    #[serde(default)]
    global_ban: Option<bool>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    timer_seconds: Option<Option<u16>>,
    #[serde(default)]
    timeout_mode: Option<TimeoutMode>,
    #[serde(default)]
    ai_mode: Option<AiMode>,
    #[serde(default)]
    team_a_name: Option<String>,
    #[serde(default)]
    team_b_name: Option<String>,
    #[serde(default)]
    league: Option<String>,
    #[serde(default)]
    reveal_hover: Option<bool>,
}

impl RoomConfigPatch {
    fn apply(&self, cfg: &RoomConfig) -> RoomConfig {
        let mut next = cfg.clone();
        if let Some(v) = self.best_of {
            next.best_of = v;
        }
        if let Some(v) = self.global_ban {
            next.global_ban = v;
        }
        if let Some(v) = self.timer_seconds {
            next.timer_seconds = v;
        }
        if let Some(v) = self.timeout_mode {
            next.timeout_mode = v;
        }
        if let Some(v) = self.ai_mode {
            next.ai_mode = v;
        }
        if let Some(ref v) = self.team_a_name {
            next.team_a_name = v.clone();
        }
        if let Some(ref v) = self.team_b_name {
            next.team_b_name = v.clone();
        }
        if let Some(ref v) = self.league {
            next.league = v.clone();
        }
        if let Some(v) = self.reveal_hover {
            next.reveal_hover = v;
        }
        next
    }
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum ClientMsg {
    Ping,
    AiRequest,
    GamePlanRequest {
        #[serde(default)]
        request_id: Option<String>,
        #[serde(default)]
        perspective: Option<String>,
        #[serde(default)]
        lang: Option<String>,
        #[serde(default)]
        game_number: Option<u8>,
    },
    Hover {
        #[serde(default)]
        hero: Option<String>,
    },
    ClaimSeat {
        seat: SeatId,
    },
    ClearSeat {
        seat: SeatId,
    },
    Ready {
        #[serde(default = "default_true")]
        ready: bool,
    },
    #[serde(alias = "force_start")]
    Start,
    ForceNextGame,
    RestartSeries,
    UpdateConfig(RoomConfigPatch),
    RequestSwap,
    RespondSwap {
        accept: bool,
    },
    Lock {
        #[serde(default)]
        hero: String,
        #[serde(default)]
        rev: u64,
    },
    AssignLane {
        #[serde(default)]
        hero: String,
        #[serde(default)]
        lane: String,
    },
    Pause,
    Resume,
    Undo,
    #[serde(alias = "set_winner")]
    FinishGame {
        #[serde(default, deserialize_with = "deserialize_double_option")]
        winner_side: Option<Option<String>>,
    },
    NextGame {
        #[serde(default = "default_true")]
        swap_sides: bool,
    },
}

impl ClientMsg {
    fn action_name(&self) -> &'static str {
        match self {
            Self::ClaimSeat { .. } => "claim_seat",
            Self::ClearSeat { .. } => "clear_seat",
            Self::Ready { .. } => "ready",
            Self::Start => "start",
            Self::ForceNextGame => "force_next_game",
            Self::RestartSeries => "restart_series",
            Self::UpdateConfig(_) => "update_config",
            Self::RequestSwap => "request_swap",
            Self::RespondSwap { .. } => "respond_swap",
            Self::Lock { .. } => "lock",
            Self::AssignLane { .. } => "assign_lane",
            Self::Pause => "pause",
            Self::Resume => "resume",
            Self::Undo => "undo",
            Self::FinishGame { .. } => "finish_game",
            Self::NextGame { .. } => "next_game",
            Self::Ping | Self::AiRequest | Self::GamePlanRequest { .. } | Self::Hover { .. } => "",
        }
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

fn sanitize_request_id(raw: Option<&str>) -> Option<String> {
    let trimmed = raw?.trim();
    if !trimmed.is_empty()
        && trimmed.len() <= 32
        && trimmed.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        Some(trimmed.to_string())
    } else {
        None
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
    let Ok(auth) = serde_json::from_str::<AuthFrame>(text.as_str()) else {
        // Distinguish malformed JSON from missing/non-auth `type`.
        let code = if serde_json::from_str::<Value>(text.as_str()).is_ok() { "auth_required" } else { "invalid_json" };
        let msg = if code == "auth_required" { "First frame must be auth" } else { "Invalid JSON" };
        let _ = send_error(socket, code, msg).await;
        let _ = socket.send(Message::Close(None)).await;
        return None;
    };
    if auth.kind != "auth" {
        let _ = send_error(socket, "auth_required", "First frame must be auth").await;
        let _ = socket.send(Message::Close(None)).await;
        return None;
    }
    let token = auth.token.as_deref().unwrap_or("").trim();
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
    let display_name = sanitize_display_name(auth.display_name.as_deref(), effective_role);
    let client_key = auth
        .client_id
        .as_deref()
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

struct WsSession<'a> {
    socket: &'a mut WebSocket,
    st: &'a Arc<AppState>,
    room: &'a Arc<ActiveRoom>,
    participant: &'a ParticipantInfo,
    client_ip: &'a str,
    hover_limiter: WindowCounter,
    action_limiter: WindowCounter,
    ai_limiter: WindowCounter,
    game_plan_limiter: WindowCounter,
}

impl<'a> WsSession<'a> {
    fn new(
        socket: &'a mut WebSocket,
        st: &'a Arc<AppState>,
        room: &'a Arc<ActiveRoom>,
        participant: &'a ParticipantInfo,
        client_ip: &'a str,
    ) -> Self {
        Self {
            socket,
            st,
            room,
            participant,
            client_ip,
            hover_limiter: WindowCounter::new(HOVER_LIMIT_PER_SEC),
            action_limiter: WindowCounter::new(ACTION_LIMIT_PER_SEC),
            ai_limiter: WindowCounter::new(AI_LIMIT_PER_SEC),
            game_plan_limiter: WindowCounter::new(GAME_PLAN_LIMIT_PER_SEC),
        }
    }

    async fn handle_text(&mut self, text: &str) -> bool {
        if text.len() > MAX_WS_FRAME_BYTES {
            return send_error(self.socket, "frame_too_large", "Frame exceeds limit").await;
        }
        let msg = match serde_json::from_str::<ClientMsg>(text) {
            Ok(msg) => msg,
            Err(err) if err.is_syntax() || err.is_eof() => {
                return send_error(self.socket, "invalid_json", "Invalid JSON").await;
            }
            Err(_) => {
                let raw = serde_json::from_str::<Value>(text).ok();
                let is_update_config = raw
                    .as_ref()
                    .and_then(|v| v.get("type").and_then(Value::as_str).map(|t| t == "update_config"))
                    .unwrap_or(false);
                let req_id = raw
                    .as_ref()
                    .and_then(|v| v.get("request_id").and_then(Value::as_str))
                    .and_then(|s| sanitize_request_id(Some(s)));
                let (code, message) = if is_update_config {
                    ("invalid_config", "invalid room rule value")
                } else {
                    ("invalid_state", "invalid room message")
                };
                return send_error_for(self.socket, code, message, req_id.as_deref()).await;
            }
        };
        self.dispatch(msg).await
    }

    async fn dispatch(&mut self, msg: ClientMsg) -> bool {
        if matches!(msg, ClientMsg::Ping) {
            return send_json(self.socket, &json!({ "type": "pong", "server_now_ms": current_time_ms() })).await;
        }
        let req_id = match &msg {
            ClientMsg::GamePlanRequest { request_id, .. } => sanitize_request_id(request_id.as_deref()),
            _ => None,
        };
        if self.room.is_closed() {
            let _ = send_error_for(self.socket, "room_closed", "Room was closed by its owner", req_id.as_deref()).await;
            let _ = self.socket.send(Message::Close(None)).await;
            return false;
        }
        if self.room.is_expired(current_time_secs()) {
            let _ = send_error_for(self.socket, "room_expired", "Room has expired", req_id.as_deref()).await;
            let _ = self.socket.send(Message::Close(None)).await;
            return false;
        }
        match msg {
            ClientMsg::Ping => unreachable!(),
            ClientMsg::AiRequest => self.handle_ai_request().await,
            ClientMsg::GamePlanRequest { perspective, lang, game_number, .. } => {
                self.handle_game_plan_request(perspective.as_deref(), lang.as_deref(), game_number, req_id).await
            }
            ClientMsg::Hover { hero } => self.handle_hover(hero).await,
            action => self.handle_action(action).await,
        }
    }

    async fn handle_ai_request(&mut self) -> bool {
        // Answered to this socket only; unmetered for all tiers, but requires two distinct seated coaches online.
        let built = {
            let state = self.room.state.read().await;
            let config = self.room.config.read().await;
            if !self.room.both_coaches_online(&state).await {
                None
            } else {
                Some(
                    crate::rooms::ai::private_ai_request(&state, &config, self.participant.actor(&state))
                        .map(|req| (req, state.game_number, state.step_index, state.rev)),
                )
            }
        };
        let (req, game_number, step_index, rev) = match built {
            Some(Ok(built)) => built,
            Some(Err(err)) => return send_error(self.socket, err.code(), &err.message()).await,
            None => {
                return send_error(
                    self.socket,
                    "ai_requires_two_coaches",
                    "Private AI activates when both team coaches are online",
                )
                .await;
            }
        };
        if !self.ai_limiter.allow()
            || !self.st.limiters.room_ai_room.check_and_record(&self.room.code)
            || !self.st.limiters.room_ai_ip.check_and_record(self.client_ip)
        {
            return send_error(self.socket, "ai_rate_limited", "Too many AI requests").await;
        }
        let Ok(_permit) = self.st.room_ai_permits.try_acquire() else {
            return send_error(self.socket, "ai_busy", "AI is busy right now").await;
        };
        let host_user_id = self.room.host_user_id;
        let host_client_id = self.room.host_client_id.clone();
        let answer = crate::state::blocking(self.st, move |st| {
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
        match answer {
            Ok(prediction) => {
                send_json(
                    self.socket,
                    &json!({"type": "ai", "game_number": game_number, "step_index": step_index, "rev": rev,
                        "prediction": prediction}),
                )
                .await
            }
            Err(_) => send_error(self.socket, "ai_unavailable", "AI is unavailable right now").await,
        }
    }

    async fn handle_game_plan_request(
        &mut self,
        perspective: Option<&str>,
        lang: Option<&str>,
        requested_game: Option<u8>,
        req_id: Option<String>,
    ) -> bool {
        if !self.game_plan_limiter.allow() || !self.st.limiters.game_plan.check_and_record(self.client_ip) {
            return send_error_for(self.socket, "rate_limited", "Too many requests", req_id.as_deref()).await;
        }
        let perspective = if perspective == Some("red") { "red" } else { "blue" };
        let lang = if lang == Some("en") { "en" } else { "th" };
        let (game_number, req) = {
            let state = self.room.state.read().await;
            let requested_game = requested_game.unwrap_or(state.game_number);
            let Some(game) = state.games.iter().rev().find(|g| g.game_number == requested_game) else {
                drop(state);
                return send_error_for(self.socket, "invalid_state", "Game is not complete", req_id.as_deref()).await;
            };
            if !game.unmetered_game_plan {
                drop(state);
                return send_error_for(
                    self.socket,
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
        let Ok(_permit) = self.st.room_ai_permits.try_acquire() else {
            return send_error_for(self.socket, "ai_busy", "AI is busy right now", req_id.as_deref()).await;
        };
        let host_user_id = self.room.host_user_id;
        let host_client_id = self.room.host_client_id.clone();
        let answer = crate::state::blocking(self.st, move |st| {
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
        match answer {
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
                send_json(self.socket, &payload).await
            }
            Err(_) => {
                send_error_for(
                    self.socket,
                    "game_plan_unavailable",
                    "Game plan is unavailable right now",
                    req_id.as_deref(),
                )
                .await
            }
        }
    }

    async fn handle_hover(&mut self, hero: Option<String>) -> bool {
        if !self.hover_limiter.allow() {
            return send_error(self.socket, "rate_limited", "Too many hover updates").await;
        }
        let mut state = self.room.state.write().await;
        let config = self.room.config.read().await;
        let actor = self.participant.actor(&state);
        match state.set_hover(&config, actor, hero, &self.st.rooms.valid_hero_set) {
            Ok(()) => {
                self.room.touch();
                self.room.broadcast_hover(&state, &config);
                true
            }
            Err(err) => {
                drop(config);
                drop(state);
                send_error(self.socket, err.code(), &err.message()).await
            }
        }
    }

    async fn handle_action(&mut self, action: ClientMsg) -> bool {
        if !self.action_limiter.allow() {
            return send_error(self.socket, "rate_limited", "Too many room actions").await;
        }
        let msg_type = action.action_name();
        let outcome = {
            let mut state = self.room.state.write().await;
            let mut config = self.room.config.write().await;
            let was_drafting = state.status == RoomStatus::Drafting;
            let mut next_state = state.clone();
            let mut next_config = config.clone();
            let participants = self.room.participants.read().await;
            let result =
                self.apply_action(&mut next_state, &mut next_config, &participants, &action, current_time_ms());
            drop(participants);
            if result.is_ok() {
                let game_completed = matches!(action, ClientMsg::Lock { .. })
                    && was_drafting
                    && matches!(next_state.status, RoomStatus::GameComplete | RoomStatus::SeriesComplete);
                let cur_game = next_state.game_number;
                if game_completed
                    && self.room.both_coaches_online(&next_state).await
                    && let Some(game) = next_state.games.last_mut().filter(|g| g.game_number == cur_game)
                {
                    game.unmetered_game_plan = true;
                }
                let persist_cfg = matches!(action, ClientMsg::UpdateConfig(_)).then_some(&next_config);
                if ActiveRoom::should_persist(next_state.status, msg_type)
                    && !self.room.persist_locked(self.st, &next_state, persist_cfg).await
                {
                    Err(RoomActionError::InvalidState("could not persist room"))
                } else {
                    *state = next_state;
                    *config = next_config;
                    self.room.touch();
                    self.room.broadcast_snapshot_locked(&state, &config).await;
                    self.room.schedule_timer(self.st.clone(), &state);
                    Ok(game_completed)
                }
            } else {
                result.map(|()| false)
            }
        };
        match outcome {
            Ok(game_completed) => {
                if game_completed {
                    let host_user_id = self.room.host_user_id;
                    let host_client_id = self.room.host_client_id.clone();
                    let _ = crate::state::blocking(self.st, move |st| {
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
                if !send_error(self.socket, err.code(), &err.message()).await {
                    return false;
                }
                let snap = self.room.snapshot_text(Some(self.participant.id)).await;
                self.socket.send(Message::Text(snap.into())).await.is_ok()
            }
            Err(err) => send_error(self.socket, err.code(), &err.message()).await,
        }
    }

    fn apply_action(
        &self,
        state: &mut RoomState,
        config: &mut RoomConfig,
        participants: &std::collections::HashMap<u64, ParticipantInfo>,
        action: &ClientMsg,
        now_ms: i64,
    ) -> Result<(), RoomActionError> {
        let actor = self.participant.actor(state);
        match action {
            ClientMsg::ClaimSeat { seat } => state.claim_seat(*seat, self.participant.holder()),
            ClientMsg::ClearSeat { seat } => {
                if !actor.is_owner {
                    return Err(RoomActionError::Forbidden);
                }
                let team = seat.team().ok_or(RoomActionError::InvalidState("invalid team seat"))?;
                if state
                    .seats
                    .get(team)
                    .is_some_and(|holder| participants.values().any(|p| p.client_key == holder.client_key))
                {
                    return Err(RoomActionError::InvalidState("seat holder is connected"));
                }
                state.clear_seat(actor, team)
            }
            ClientMsg::Ready { ready } => state.set_ready(config, actor, *ready, now_ms),
            ClientMsg::Start => state.start_draft(config, actor, now_ms),
            ClientMsg::ForceNextGame => state.force_next_game(config, actor, false, now_ms),
            ClientMsg::RestartSeries => state.restart_series(config, actor),
            ClientMsg::UpdateConfig(patch) => {
                if !actor.is_owner {
                    return Err(RoomActionError::Forbidden);
                }
                if state.status != RoomStatus::Lobby || state.game_number != 1 || state.step_index != 0 {
                    return Err(RoomActionError::ConfigLocked);
                }
                let merged = patch.apply(config);
                state.update_config(config, actor, merged, self.room.is_paid)
            }
            ClientMsg::RequestSwap => state.request_swap(config, actor, now_ms),
            ClientMsg::RespondSwap { accept } => state.respond_swap(config, actor, *accept),
            ClientMsg::Lock { hero, rev } => {
                state.lock_hero(config, actor, hero, *rev, &self.st.rooms.valid_hero_set, now_ms)
            }
            ClientMsg::AssignLane { hero, lane } => state.assign_lane(actor, hero, lane),
            ClientMsg::Pause => state.pause(actor, now_ms),
            ClientMsg::Resume => state.resume(config, actor, now_ms),
            ClientMsg::Undo => state.undo(config, actor, now_ms),
            ClientMsg::FinishGame { winner_side } => {
                let Some(side_opt) = winner_side else {
                    return Err(RoomActionError::InvalidState("winner_side must be blue, red, or null"));
                };
                state.set_winner(config, actor, side_opt.as_deref())
            }
            ClientMsg::NextGame { swap_sides } => state.force_next_game(config, actor, *swap_sides, now_ms),
            ClientMsg::Ping | ClientMsg::AiRequest | ClientMsg::GamePlanRequest { .. } | ClientMsg::Hover { .. } => {
                Err(RoomActionError::InvalidState("unknown message type"))
            }
        }
    }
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
        if room.is_closed() || room.is_expired(current_time_secs()) {
            drop(state);
            let _ = send_error(&mut socket, "room_closed", "Room is closed or expired").await;
            let _ = socket.send(Message::Close(None)).await;
            return;
        }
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
        room.broadcast_snapshot_locked(&state, &config).await;
        let rx = room.tx.subscribe();
        room.broadcast_presence(&state).await;
        room.schedule_timer(st.clone(), &state);
        (rx, room.snapshot_text_locked(&state, &config, Some(conn_id)).await)
    };
    if socket.send(Message::Text(snapshot.into())).await.is_err() {
        room.release_ephemeral_seats(&st, &participant.client_key, conn_id).await;
        return;
    }

    let mut session = WsSession::new(&mut socket, &st, &room, &participant, &guard.ip);
    let mut ping_tick = tokio::time::interval(PING_INTERVAL);
    ping_tick.tick().await;

    loop {
        tokio::select! {
            _ = ping_tick.tick() => {
                if room.is_closed() {
                    let _ = send_error(session.socket, "room_closed", "Room was closed by its owner").await;
                    let _ = session.socket.send(Message::Close(None)).await;
                    break;
                }
                if room.is_expired(current_time_secs()) {
                    let _ = send_error(session.socket, "room_expired", "Room has expired").await;
                    let _ = session.socket.send(Message::Close(None)).await;
                    break;
                }
                if session.socket.send(Message::Ping(Bytes::new())).await.is_err() {
                    break;
                }
            }
            broadcast = rx.recv() => {
                match broadcast {
                    Ok(payload) => {
                        let text = room.resolve_broadcast(payload, &participant).await;
                        if session.socket.send(Message::Text(text.as_ref().into())).await.is_err() {
                            break;
                        }
                        if room.is_closed() {
                            let _ = session.socket.send(Message::Close(None)).await;
                            break;
                        }
                    }
                    Err(RecvError::Lagged(_)) => {
                        let (next_rx, snap) = room.resubscribe_with_snapshot(Some(conn_id)).await;
                        rx = next_rx;
                        if session.socket.send(Message::Text(snap.into())).await.is_err() {
                            break;
                        }
                    }
                    Err(RecvError::Closed) => break,
                }
            }
            incoming = session.socket.recv() => {
                match incoming {
                    Some(Ok(Message::Text(text))) => {
                        if !session.handle_text(text.as_str()).await {
                            break;
                        }
                    }
                    Some(Ok(Message::Ping(bytes))) => {
                        if session.socket.send(Message::Pong(bytes)).await.is_err() {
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
