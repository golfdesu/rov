//! HTTP endpoints for Live Draft Rooms (`POST /rooms`, `GET /rooms/{code}`, `GET /rooms/{code}/ws`).

use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::{Path as UrlPath, State, WebSocketUpgrade};
use axum::response::Response;
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use rand::RngExt;
use rov_core::draft_room::{AiMode, RoomConfig, RoomState, TeamId, TimeoutMode};
use rov_db::{NewLiveRoom, hash_room_token, valid_predict_client_id};
use serde_json::{Value, json};

use crate::auth::{has_paid_access, optional_user};
use crate::ctx::Ctx;
use crate::error::{ApiError, ApiResult, PyJson};
use crate::model;
use crate::rooms::hub::{
    ActiveRoom, FREE_MAX_ROOMS, FREE_ROOM_TTL_SECS, MAX_WS_FRAME_BYTES, PAID_MAX_ROOMS, PAID_ROOM_TTL_SECS,
    WsConnGuard, current_time_secs,
};
use crate::rooms::ws::handle_socket;
use crate::schemas::rooms::{CREATE_ROOM_REQ, CREATE_ROOM_RESP, ROOM_PUBLIC_INFO};
use crate::security::{client_ip, extract_origin, header_str, is_same_or_allowed_origin, peer};
use crate::state::{AppState, blocking};
use crate::validate::read_body;

const CODE_ALPHABET: &[u8] = b"23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

fn gen_room_code() -> String {
    let mut bytes = [0u8; 8];
    rand::rng().fill(&mut bytes);
    bytes.iter().map(|b| CODE_ALPHABET[(*b as usize) % CODE_ALPHABET.len()] as char).collect()
}

fn gen_token() -> String {
    let mut bytes = [0u8; 24];
    rand::rng().fill(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

fn parse_config(body: &Value) -> ApiResult<RoomConfig> {
    let ai_mode = match body["ai_mode"].as_str().unwrap_or("off") {
        "private" => AiMode::Private,
        _ => AiMode::Off,
    };
    let timeout_mode = match body["timeout_mode"].as_str().unwrap_or("hover_or_pause") {
        "tournament" => TimeoutMode::Tournament,
        _ => TimeoutMode::HoverOrPause,
    };
    let blue_side_team = match body["blue_side_team"].as_str().unwrap_or("A") {
        "B" => TeamId::B,
        _ => TeamId::A,
    };
    let raw = RoomConfig {
        best_of: body["best_of"].as_u64().unwrap_or(3) as u8,
        global_ban: body["global_ban"].as_bool().unwrap_or(true),
        timer_seconds: body["timer_seconds"].as_u64().map(|v| v as u16),
        ai_mode,
        timeout_mode,
        team_a_name: body["team_a_name"].as_str().unwrap_or("Team A").to_string(),
        team_b_name: body["team_b_name"].as_str().unwrap_or("Team B").to_string(),
        blue_side_team,
        league: body["league"].as_str().unwrap_or("GLOBAL").to_string(),
    };
    raw.validate().map_err(|e| ApiError::new(422, e.message()))
}

fn guest_client_id(ctx: &Ctx) -> Option<String> {
    valid_predict_client_id(ctx.header("x-client-id")?.trim()).map(String::from)
}

pub async fn create_room(State(st): State<Arc<AppState>>, ctx: Ctx, body: Bytes) -> ApiResult<PyJson> {
    let ip = client_ip(&st.config, &ctx.headers, &ctx.peer);
    if !st.limiters.rooms.check_and_record(&format!("rooms:{ip}")) {
        return Err(ApiError::new(429, "Too many room creation requests"));
    }
    let parsed_raw = read_body(&ctx.headers, &body)?;
    let validated = model::body(&CREATE_ROOM_REQ, parsed_raw)?;
    let config = parse_config(&validated)?;
    let client_id = guest_client_id(&ctx);

    st.rooms.sweep(&st.db).await;

    let (host_user_id, host_client_id, is_paid, max_rooms) = blocking(&st, move |st| -> ApiResult<_> {
        let user = optional_user(st, &ctx)?;
        let is_paid = match &user {
            Some(u) => {
                let billing = st.config.billing_enabled();
                if billing {
                    let has_pass = st.db.user_pass_status(u.id)?.is_some();
                    has_paid_access(st, &u.username, has_pass)
                } else {
                    true
                }
            }
            None => !st.config.billing_enabled(),
        };
        if !is_paid {
            if config.best_of > 3 {
                return Err(ApiError::new(403, "paid_required_best_of"));
            }
            if config.ai_mode == AiMode::Private {
                return Err(ApiError::new(403, "paid_required_private_ai"));
            }
        }
        let max_rooms = if is_paid { PAID_MAX_ROOMS } else { FREE_MAX_ROOMS };
        let uid = user.as_ref().map(|u| u.id);
        let fallback_cid = if uid.is_none() { Some(client_id.unwrap_or_else(|| format!("ip:{ip}"))) } else { None };
        Ok((uid, fallback_cid, is_paid, max_rooms))
    })
    .await?;

    let room_code = gen_room_code();
    let host_token = gen_token();
    let blue_token = gen_token();
    let red_token = gen_token();
    let spectator_token = gen_token();
    let expires_at = current_time_secs() + if is_paid { PAID_ROOM_TTL_SECS } else { FREE_ROOM_TTL_SECS };
    let initial_state = RoomState::new(&config);
    let config_json = serde_json::to_string(&config).map_err(|_| ApiError::new(500, "Internal Server Error"))?;
    let state_json = serde_json::to_string(&initial_state).map_err(|_| ApiError::new(500, "Internal Server Error"))?;

    let new_room = NewLiveRoom {
        room_code: room_code.clone(),
        host_user_id,
        host_client_id,
        is_paid,
        host_token_hash: hash_room_token(&host_token),
        blue_token_hash: hash_room_token(&blue_token),
        red_token_hash: hash_room_token(&red_token),
        spectator_token_hash: hash_room_token(&spectator_token),
        config_json,
        state_json,
        status: initial_state.status.as_str().to_string(),
        expires_at,
    };

    let record = blocking(&st, move |st| st.db.create_live_room_if_under_limit(&new_room, Some(max_rooms)))
        .await
        .map_err(|_| ApiError::new(500, "Could not create room"))?
        .ok_or_else(|| ApiError::new(429, "room_limit_reached"))?;
    let active = Arc::new(ActiveRoom::from_record(&record).map_err(|_| ApiError::new(500, "Internal Server Error"))?);
    st.rooms.insert_room(active).await.map_err(|code| ApiError::new(503, code))?;

    let resp = json!({
        "room_code": room_code,
        "expires_at": expires_at,
        "host_token": host_token,
        "blue_token": blue_token,
        "red_token": red_token,
        "spectator_token": spectator_token,
        "config": config,
    });
    let dumped = model::dump(&CREATE_ROOM_RESP, &resp).ok_or_else(|| ApiError::new(500, "Internal Server Error"))?;
    Ok(PyJson(axum::http::StatusCode::CREATED, dumped))
}

pub async fn get_room(State(st): State<Arc<AppState>>, UrlPath(code): UrlPath<String>) -> ApiResult<PyJson> {
    let room = st.rooms.get_or_load(&st.db, &code).await.ok_or_else(ApiError::not_found)?;
    let status = room.state.read().await.status.as_str().to_string();
    let resp = json!({
        "room_code": room.code,
        "status": status,
        "team_a_name": room.config.team_a_name,
        "team_b_name": room.config.team_b_name,
        "best_of": room.config.best_of,
        "global_ban": room.config.global_ban,
        "ai_mode": room.config.ai_mode,
        "expires_at": room.expires_at,
        "active_connections": room.connection_count(),
    });
    let dumped = model::dump(&ROOM_PUBLIC_INFO, &resp).ok_or_else(|| ApiError::new(500, "Internal Server Error"))?;
    Ok(PyJson::ok(dumped))
}

pub async fn room_ws(
    State(st): State<Arc<AppState>>,
    UrlPath(code): UrlPath<String>,
    ws: WebSocketUpgrade,
    req: axum::extract::Request,
) -> ApiResult<Response> {
    let headers = req.headers();
    let peer_addr = peer(req.extensions());
    let origin = header_str(headers, "origin").trim();
    if !origin.is_empty() {
        if !extract_origin(origin).is_some_and(|o| is_same_or_allowed_origin(&st.config, headers, &peer_addr, &o)) {
            return Err(ApiError::new(403, "Forbidden origin"));
        }
    } else if st.config.is_production() {
        return Err(ApiError::new(403, "Origin header required"));
    }

    let ip = client_ip(&st.config, headers, &peer_addr);
    let room = st.rooms.get_or_load(&st.db, &code).await.ok_or_else(ApiError::not_found)?;

    if !st.rooms.try_acquire_ip(&ip) {
        return Err(ApiError::new(429, "Too many WebSocket connections"));
    }
    if !room.try_acquire_conn() {
        st.rooms.release_ip(&ip);
        return Err(ApiError::new(429, "Room is full"));
    }
    let guard = WsConnGuard { hub: st.rooms.clone(), room: room.clone(), ip };

    Ok(ws.max_message_size(MAX_WS_FRAME_BYTES).on_upgrade(move |socket| handle_socket(socket, st, room, guard)))
}
