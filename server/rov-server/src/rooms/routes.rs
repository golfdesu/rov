//! HTTP endpoints for Live Draft Rooms (`POST /rooms`, `GET /rooms/{code}`, `GET /rooms/{code}/ws`).

use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::{Path as UrlPath, State, WebSocketUpgrade};
use axum::response::Response;
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use rand::RngExt;
use rov_core::draft_room::{AiMode, RoomConfig, RoomState, TeamId, TimeoutMode};
use rov_db::{
    DbResult, LiveRoomRecord, NewLiveRoom, UserDatabase, hash_room_token, is_room_code_conflict,
    valid_predict_client_id,
};
use serde_json::{Value, json};

use crate::auth::{optional_user, paid_access, session_cookie};
use crate::ctx::Ctx;
use crate::error::{ApiError, ApiResult, PyJson};
use crate::model;
use crate::rooms::hub::{
    ActiveRoom, FREE_MAX_ROOMS, FREE_ROOM_TTL_SECS, MAX_WS_FRAME_BYTES, PAID_MAX_ROOMS, PAID_ROOM_TTL_SECS,
    WsConnGuard, ct_eq, current_time_secs, normalize_room_code,
};
use crate::rooms::ws::handle_socket;
use crate::schemas::rooms::{CREATE_ROOM_REQ, CREATE_ROOM_RESP, ROOM_PUBLIC_INFO};
use crate::security::{client_ip, extract_origin, header_str, is_same_or_allowed_origin, peer};
use crate::state::{AppState, blocking};
use crate::validate::read_body;

const CODE_ALPHABET: &[u8] = b"23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
/// Fresh codes drawn per generated room before giving up on the blocklist (a hit is rare).
const MAX_CLEAN_CODE_ATTEMPTS: usize = 20;
/// Inserts tried with a new code after a random `room_code` collision.
pub const MAX_ROOM_CODE_INSERTS: usize = 5;

/// Curated English and romanized-Thai words that must not appear in a room code.
/// Codes are uppercase; digits are also read as look-alike letters (see [`unleet`]).
const BLOCKED_WORDS: &[&str] = &[
    // English
    "FUCK", "FUK", "FCK", "CUNT", "SHIT", "COCK", "DICK", "PUSSY", "PENIS", "TWAT", "WANK", "SLUT", "WHORE", "RAPE",
    "NAZI", "NIGG", "FAG", "CUM", "JIZZ", "TITS", "ASS", "SEX", "KKK", "HITLER", // Romanized Thai
    "KUY", "KVY", "KUAY", "QUAY", "HEE", "HEEA", "HIA", "HEA", "YED", "MUNG", "MUENG", "KWAY", "KWAI", "JANGRAI",
    "SUD", "SAT", "TAEW",
];

fn unleet(code: &str) -> String {
    code.chars()
        .map(|c| match c {
            '3' => 'E',
            '4' => 'A',
            '5' => 'S',
            '7' => 'T',
            '8' => 'B',
            '9' => 'G',
            other => other,
        })
        .collect()
}

/// True when the room code (or its digit-as-letter reading) contains a blocked word.
pub fn has_blocked_word(code: &str) -> bool {
    let upper = code.to_ascii_uppercase();
    let folded = unleet(&upper);
    BLOCKED_WORDS.iter().any(|word| upper.contains(word) || folded.contains(word))
}

fn gen_room_code() -> String {
    let mut bytes = [0u8; 8];
    rand::rng().fill(&mut bytes);
    bytes.iter().map(|b| CODE_ALPHABET[(*b as usize) % CODE_ALPHABET.len()] as char).collect()
}

/// A random room code without blocked words (the last draw is kept if every attempt is blocked).
fn gen_clean_room_code() -> String {
    let mut code = gen_room_code();
    for _ in 1..MAX_CLEAN_CODE_ATTEMPTS {
        if !has_blocked_word(&code) {
            break;
        }
        code = gen_room_code();
    }
    code
}

#[derive(Debug, PartialEq, Eq)]
pub enum CreateRoomOutcome {
    Created(Box<LiveRoomRecord>),
    LimitReached,
    /// Every generated code collided with an existing room.
    CodesExhausted,
}

/// Insert `room` under a code from `next_code`, retrying on a `room_code` collision.
pub fn insert_room_with_retry(
    db: &UserDatabase,
    room: &NewLiveRoom,
    max_rooms: Option<i64>,
    mut next_code: impl FnMut() -> String,
) -> DbResult<CreateRoomOutcome> {
    let mut attempt = room.clone();
    for _ in 0..MAX_ROOM_CODE_INSERTS {
        attempt.room_code = next_code();
        match db.create_live_room_if_under_limit(&attempt, max_rooms) {
            Ok(Some(record)) => return Ok(CreateRoomOutcome::Created(Box::new(record))),
            Ok(None) => return Ok(CreateRoomOutcome::LimitReached),
            Err(e) if is_room_code_conflict(&e) => continue,
            Err(e) => return Err(e),
        }
    }
    Ok(CreateRoomOutcome::CodesExhausted)
}

fn check_lookup_limit(st: &AppState, ip: &str) -> ApiResult<()> {
    if st.limiters.room_lookup.check_and_record(&format!("room_lookup:{ip}")) {
        Ok(())
    } else {
        Err(ApiError::new(429, "Too many room lookups"))
    }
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
        reveal_hover: body["reveal_hover"].as_bool().unwrap_or(false),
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

    st.rooms.sweep_memory().await;

    let (host_user_id, host_client_id, is_paid, max_rooms, is_admin) = blocking(&st, move |st| -> ApiResult<_> {
        let user = optional_user(st, &ctx)?;
        let is_paid = paid_access(st, user.as_ref())?;
        let max_rooms = if is_paid { PAID_MAX_ROOMS } else { FREE_MAX_ROOMS };
        let uid = user.as_ref().map(|u| u.id);
        if uid.is_none() && !st.limiters.rooms_guest_hourly.check_and_record(&format!("rooms_guest:{ip}")) {
            return Err(ApiError::new(429, "Too many guest room creation requests"));
        }
        let fallback_cid =
            if uid.is_none() { Some(client_id.clone().unwrap_or_else(|| format!("ip:{ip}"))) } else { None };
        let is_admin = st.is_admin_activity(user.as_ref(), client_id.as_deref());
        Ok((uid, fallback_cid, is_paid, max_rooms, is_admin))
    })
    .await?;

    let host_token = gen_token();
    let blue_token = gen_token();
    let red_token = gen_token();
    let spectator_token = gen_token();
    let expires_at = current_time_secs() + if is_paid { PAID_ROOM_TTL_SECS } else { FREE_ROOM_TTL_SECS };
    let initial_state = RoomState::new(&config);
    let config_json = serde_json::to_string(&config).map_err(|_| ApiError::new(500, "Internal Server Error"))?;
    let state_json = serde_json::to_string(&initial_state).map_err(|_| ApiError::new(500, "Internal Server Error"))?;

    let new_room = NewLiveRoom {
        room_code: String::new(),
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

    let outcome =
        blocking(&st, move |st| insert_room_with_retry(&st.db, &new_room, Some(max_rooms), gen_clean_room_code))
            .await
            .map_err(|_| ApiError::new(500, "Could not create room"))?;
    let record = match outcome {
        CreateRoomOutcome::Created(record) => *record,
        CreateRoomOutcome::LimitReached => return Err(ApiError::new(429, "room_limit_reached")),
        CreateRoomOutcome::CodesExhausted => return Err(ApiError::new(503, "room_capacity_full")),
    };
    let room_code = record.room_code.clone();
    let active = match ActiveRoom::from_record(&record) {
        Ok(active) => Arc::new(active),
        Err(_) => {
            let orphan_code = room_code.clone();
            let _ = blocking(&st, move |st| st.db.delete_live_room(&orphan_code)).await;
            return Err(ApiError::new(500, "Internal Server Error"));
        }
    };
    if let Err(code) = st.rooms.insert_room(active).await {
        let orphan_code = room_code.clone();
        let _ = blocking(&st, move |st| st.db.delete_live_room(&orphan_code)).await;
        return Err(ApiError::new(503, code));
    }
    if !is_admin {
        let _ = blocking(&st, move |st| st.db.record_site_events(&[("room_created".into(), 1)])).await;
    }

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

fn map_room_load(res: Result<Option<Arc<ActiveRoom>>, crate::rooms::hub::RoomLoadError>) -> ApiResult<Arc<ActiveRoom>> {
    use crate::rooms::hub::RoomLoadError;
    match res {
        Ok(Some(room)) => Ok(room),
        Ok(None) => Err(ApiError::not_found()),
        Err(RoomLoadError::CapacityFull) => Err(ApiError::new(503, "room_capacity_full")),
        Err(RoomLoadError::Corrupt | RoomLoadError::Db) => Err(ApiError::new(500, "Internal Server Error")),
    }
}

pub async fn get_room(State(st): State<Arc<AppState>>, ctx: Ctx, UrlPath(code): UrlPath<String>) -> ApiResult<PyJson> {
    check_lookup_limit(&st, &client_ip(&st.config, &ctx.headers, &ctx.peer))?;
    let room = map_room_load(st.rooms.try_get_or_load(&st, &code).await)?;
    let state = room.state.read().await;
    let config = room.config.read().await;
    let status = state.status.as_str();
    let resp = json!({
        "room_code": room.code,
        "status": status,
        "team_a_name": config.team_a_name,
        "team_b_name": config.team_b_name,
        "best_of": config.best_of,
        "global_ban": config.global_ban,
        "ai_mode": config.ai_mode,
        "expires_at": room.expires_at,
        "active_connections": room.connection_count(),
    });
    let dumped = model::dump(&ROOM_PUBLIC_INFO, &resp).ok_or_else(|| ApiError::new(500, "Internal Server Error"))?;
    Ok(PyJson::ok(dumped))
}

pub async fn delete_room(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    UrlPath(code): UrlPath<String>,
) -> ApiResult<PyJson> {
    let code = normalize_room_code(&code).ok_or_else(ApiError::not_found)?;
    let room_token = ctx.header("x-room-token").map(str::trim).filter(|t| !t.is_empty()).map(str::to_string);
    let code_for_db = code.clone();

    let deleted = blocking(&st, move |st| -> ApiResult<bool> {
        let user = optional_user(st, &ctx)?;
        let Some(record) = st.db.get_live_room(&code_for_db)? else {
            return Err(ApiError::not_found());
        };
        let token_matches_host =
            room_token.as_deref().is_some_and(|tok| ct_eq(&hash_room_token(tok), &record.host_token_hash));
        let allowed = match record.host_user_id {
            Some(owner_uid) => match user.as_ref().map(|u| u.id) {
                Some(uid) => uid == owner_uid,
                None => token_matches_host,
            },
            None => token_matches_host,
        };
        if !allowed {
            return Err(ApiError::new(403, "forbidden"));
        }
        Ok(st.db.delete_live_room(&code_for_db)?)
    })
    .await?;

    if let Some(room) = st.rooms.remove_room(&code).await {
        room.close().await;
    }
    Ok(PyJson::ok(json!({ "deleted": deleted, "room_code": code })))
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
    check_lookup_limit(&st, &ip)?;
    let room = map_room_load(st.rooms.try_get_or_load(&st, &code).await)?;

    if !st.rooms.try_acquire_ip(&ip) {
        return Err(ApiError::new(429, "Too many WebSocket connections"));
    }
    if !room.try_acquire_conn() {
        st.rooms.release_ip(&ip);
        return Err(ApiError::new(429, "Room is full"));
    }
    // Construct guard immediately so cancelled upgrades or DB errors release both counters.
    let guard = WsConnGuard { hub: st.rooms.clone(), room: room.clone(), ip };

    let session_token = session_cookie(headers).filter(|t| !t.is_empty()).map(str::to_string);
    let authed_user_id = match session_token {
        Some(token) => blocking(&st, move |st| st.db.get_user_by_token(Some(&token)))
            .await
            .map_err(|_| ApiError::new(500, "Internal Server Error"))?
            .map(|u| u.id),
        None => None,
    };

    Ok(ws
        .max_message_size(MAX_WS_FRAME_BYTES)
        .on_upgrade(move |socket| handle_socket(socket, st, room, guard, authed_user_id)))
}
