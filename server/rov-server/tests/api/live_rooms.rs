use std::collections::HashSet;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use axum::http::Request;
use futures_util::{SinkExt, StreamExt};
use rov_core::draft_room::{RoomConfig, RoomState};
use rov_db::NewLiveRoom;
use rov_server::rooms::{ActiveRoom, RoomHub};
use serde_json::{Value, json};
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::tungstenite::{Error, Message, client::IntoClientRequest};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async};
use tower::ServiceExt;

use crate::billing_checkout::{ORIGIN, WEBHOOK_SECRET, now};
use crate::common::{Client, RT, Resp, SESSION_COOKIE, TestApp, fresh_ip};

const TOKEN_KEYS: [&str; 4] = ["host_token", "blue_token", "red_token", "spectator_token"];
const TIMEOUT: Duration = Duration::from_secs(10);

fn billing_app() -> TestApp {
    TestApp::with(|cfg| {
        cfg.stripe_secret_key = "sk_test_fixture".into();
        cfg.stripe_webhook_secret = WEBHOOK_SECRET.into();
        cfg.admin_usernames.clear();
        cfg.free_promo_until = "off".into();
    })
}

fn create(client: &mut Client<'_>, best_of: u8, ai_mode: &str) -> Resp {
    client.send_json("POST", "/rooms", &json!({"best_of": best_of, "ai_mode": ai_mode}), &[ORIGIN])
}

fn assert_created(response: Resp, best_of: u8, ai_mode: &str, ttl: i64, before: i64) -> Value {
    assert_eq!(response.status, 201, "{}", response.text());
    assert_eq!(response.header("cache-control"), Some("no-store"));
    let body = response.json();
    let code = body["room_code"].as_str().unwrap();
    assert_eq!(code.len(), 8);
    assert!(code.bytes().all(|c| c.is_ascii_digit() || c.is_ascii_uppercase()));
    let tokens: HashSet<&str> = TOKEN_KEYS.iter().map(|key| body[key].as_str().unwrap()).collect();
    assert_eq!(tokens.len(), 4);
    assert!(tokens.iter().all(|token| !token.is_empty()));
    assert_eq!(body["config"]["best_of"], best_of);
    assert_eq!(body["config"]["ai_mode"], ai_mode);
    assert!((before + ttl..=now() + ttl).contains(&body["expires_at"].as_i64().unwrap()));
    body
}

fn assert_error(response: Resp, status: u16, detail: &str) {
    assert_eq!(response.status, status, "{}", response.text());
    assert_eq!(response.json()["detail"], detail);
    assert_eq!(response.header("cache-control"), Some("no-store"));
}

fn assert_free_limits(client: &mut Client<'_>) -> Value {
    let before = now();
    let first = assert_created(create(client, 3, "off"), 3, "off", 24 * 3600, before);
    // Free/Guest hosts also get Bo5/Bo7, Private AI, 24h TTL, and up to 5 concurrent rooms.
    let (header, ip) = fresh_ip();
    client.set_header(header, &ip);
    assert_created(create(client, 5, "off"), 5, "off", 24 * 3600, before);
    assert_created(create(client, 7, "private"), 7, "private", 24 * 3600, before);
    assert_created(create(client, 3, "off"), 3, "off", 24 * 3600, before);
    assert_created(create(client, 3, "off"), 3, "off", 24 * 3600, before);
    let (header2, ip2) = fresh_ip();
    client.set_header(header2, &ip2);
    assert_error(create(client, 3, "off"), 429, "room_limit_reached");
    first
}

#[test]
fn guest_room_limits_and_public_info() {
    let app = billing_app();
    let mut guest = app.client().header("x-client-id", "live-room-guest").with_fresh_ip();
    let room = assert_free_limits(&mut guest);
    let code = room["room_code"].as_str().unwrap();

    let mut public = app.client().with_fresh_ip();
    let response = public.get(&format!("/rooms/{code}"));
    assert_eq!(response.status, 200, "{}", response.text());
    assert_eq!(response.header("cache-control"), Some("no-store"));
    let info = response.json();
    assert_eq!(
        info,
        json!({
            "room_code": code,
            "status": "lobby",
            "team_a_name": "Team A",
            "team_b_name": "Team B",
            "best_of": 3,
            "global_ban": true,
            "ai_mode": "off",
            "expires_at": room["expires_at"],
            "active_connections": 0,
        })
    );
    assert!(info.as_object().unwrap().keys().all(|key| !key.ends_with("_token")));
    assert_error(public.get("/rooms/00000000"), 404, "Not Found");
}

#[test]
fn free_account_room_limits() {
    let app = billing_app();
    let user = app.register("live_room_free")["id"].as_i64().unwrap();
    let mut client = app.signed_in(user).with_fresh_ip();
    let room = assert_free_limits(&mut client);
    let record = app.db().get_live_room(room["room_code"].as_str().unwrap()).unwrap().unwrap();
    assert_eq!(record.host_user_id, Some(user));
    assert!(!record.is_paid);
}

#[test]
fn paid_account_can_create_private_best_of_seven_for_a_day() {
    let app = billing_app();
    let user = app.register("live_room_paid")["id"].as_i64().unwrap();
    app.db().grant_pass(user, "pro", 30).unwrap();
    assert!(app.db().user_pass_status(user).unwrap().is_some());
    let mut client = app.signed_in(user).with_fresh_ip();
    let before = now();
    let room = assert_created(create(&mut client, 7, "private"), 7, "private", 24 * 3600, before);
    let record = app.db().get_live_room(room["room_code"].as_str().unwrap()).unwrap().unwrap();
    assert!(record.is_paid);
    assert_eq!(record.host_user_id, Some(user));
    assert_eq!(record.expires_at, room["expires_at"].as_i64().unwrap());
    RT.block_on(async {
        let server = WsServer::start(&app).await;
        let (_host, snap) = auth(&server, &room, "host").await;
        assert_eq!(snap["host_paid"], true);
    });
    for (key, digest) in TOKEN_KEYS.iter().zip([
        record.host_token_hash,
        record.blue_token_hash,
        record.red_token_hash,
        record.spectator_token_hash,
    ]) {
        assert_eq!(digest, rov_db::hash_room_token(room[key].as_str().unwrap()));
    }
}

fn assert_simultaneous_create_limit(app: &TestApp, user: Option<i64>, client_id: &str) {
    let cookie = user.map(|id| format!("{SESSION_COOKIE}={}", app.db().create_session(id, None).unwrap()));
    let request = || {
        let (header, ip) = fresh_ip();
        let mut builder = Request::builder()
            .method("POST")
            .uri("/rooms")
            .header("content-type", "application/json")
            .header("x-client-id", client_id)
            .header(header, ip);
        if let Some(cookie) = &cookie {
            builder = builder.header("cookie", cookie);
        }
        builder.body(Body::from(r#"{"best_of":3,"ai_mode":"off"}"#)).unwrap()
    };
    let router = rov_server::build_app(app.st.clone());
    // Fill up to FREE_MAX_ROOMS - 1 (4) rooms first, then race 2 simultaneous creates for the last slot.
    let mut statuses = RT.block_on(async {
        for _ in 0..4 {
            assert_eq!(router.clone().oneshot(request()).await.unwrap().status().as_u16(), 201);
        }
        let (first, second) = tokio::join!(router.clone().oneshot(request()), router.oneshot(request()));
        [first.unwrap().status().as_u16(), second.unwrap().status().as_u16()]
    });
    statuses.sort();
    let active = app.db().count_active_live_rooms(user, Some(client_id)).unwrap();
    assert_eq!(statuses, [201, 429], "active rooms: {active}");
    assert_eq!(active, 5);
}

#[test]
fn simultaneous_guest_creation_respects_room_limit() {
    for i in 0..3 {
        let app = billing_app();
        assert_simultaneous_create_limit(&app, None, &format!("parallel-guest-{i}"));
    }
}

#[test]
fn simultaneous_free_account_creation_respects_room_limit() {
    for i in 0..3 {
        let app = billing_app();
        let user = app.register(&format!("parallel_user_{i}"))["id"].as_i64().unwrap();
        assert_simultaneous_create_limit(&app, Some(user), &format!("parallel-client-{i}"));
    }
}

#[test]
fn expired_cached_room_returns_not_found() {
    let app = TestApp::new();
    let config = RoomConfig::default();
    let record = app
        .db()
        .create_live_room(&NewLiveRoom {
            room_code: "EXPIRED1".into(),
            host_user_id: None,
            host_client_id: Some("expired-guest".into()),
            is_paid: false,
            host_token_hash: rov_db::hash_room_token("expired-host"),
            blue_token_hash: rov_db::hash_room_token("expired-blue"),
            red_token_hash: rov_db::hash_room_token("expired-red"),
            spectator_token_hash: rov_db::hash_room_token("expired-spectator"),
            config_json: serde_json::to_string(&config).unwrap(),
            state_json: serde_json::to_string(&RoomState::new(&config)).unwrap(),
            status: "lobby".into(),
            expires_at: now() - 1,
        })
        .unwrap();
    RT.block_on(async {
        app.st.rooms.insert_room(Arc::new(ActiveRoom::from_record(&record).unwrap())).await.unwrap();
        let request = Request::builder().uri("/rooms/EXPIRED1").body(Body::empty()).unwrap();
        let router = rov_server::build_app(app.st.clone());
        let response = tokio::time::timeout(Duration::from_secs(2), router.oneshot(request))
            .await
            .expect("expired cached room lookup timed out")
            .unwrap();
        assert_eq!(response.status().as_u16(), 404);
    });
}

#[test]
fn room_spa_is_neither_cached_nor_indexed() {
    // Use a minimal built index in the per-test directory so this also runs without a local frontend build.
    let app = TestApp::with(|cfg| {
        let dist = cfg.app_db_path.parent().unwrap().join("dist");
        std::fs::create_dir_all(&dist).unwrap();
        std::fs::write(dist.join("index.html"), "<!doctype html><title>Room fixture</title>").unwrap();
        cfg.frontend_dist_override = Some(dist);
    });
    let response = app.client().get("/room/ABCD2345");
    assert_eq!(response.status, 200, "{}", response.text());
    assert_eq!(response.header("cache-control"), Some("no-store"));
    assert_eq!(response.header("x-robots-tag"), Some("noindex, nofollow"));
    assert!(response.text().contains("Room fixture"));
}

type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

struct WsServer {
    address: SocketAddr,
    task: tokio::task::JoinHandle<()>,
}

impl WsServer {
    async fn start(app: &TestApp) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let router = rov_server::build_app(app.st.clone()).into_make_service_with_connect_info::<SocketAddr>();
        let task = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        Self { address, task }
    }

    async fn connect_with_cookie(&self, code: &str, origin: &str, cookie: Option<&str>) -> Result<Socket, Error> {
        let mut request = format!("ws://{}/rooms/{code}/ws", self.address).into_client_request().unwrap();
        request.headers_mut().insert("origin", origin.parse().unwrap());
        if let Some(cookie) = cookie {
            request.headers_mut().insert("cookie", cookie.parse().unwrap());
        }
        let (header, ip) = fresh_ip();
        request.headers_mut().insert(header.parse::<axum::http::HeaderName>().unwrap(), ip.parse().unwrap());
        tokio::time::timeout(TIMEOUT, connect_async(request))
            .await
            .expect("WebSocket handshake timed out")
            .map(|(socket, _)| socket)
    }

    async fn connect(&self, code: &str, origin: &str) -> Result<Socket, Error> {
        self.connect_with_cookie(code, origin, None).await
    }

    async fn open_with_cookie(&self, code: &str, cookie: &str) -> Socket {
        self.connect_with_cookie(code, &format!("http://{}", self.address), Some(cookie)).await.unwrap()
    }

    async fn open(&self, code: &str) -> Socket {
        self.connect(code, &format!("http://{}", self.address)).await.unwrap()
    }
}

impl Drop for WsServer {
    fn drop(&mut self) {
        self.task.abort();
    }
}

async fn send(socket: &mut Socket, value: Value) {
    tokio::time::timeout(TIMEOUT, socket.send(Message::Text(value.to_string().into())))
        .await
        .expect("WebSocket send timed out")
        .unwrap();
}

async fn receive(socket: &mut Socket, kind: &str) -> Value {
    tokio::time::timeout(TIMEOUT, async {
        loop {
            match socket.next().await.expect("WebSocket ended").unwrap() {
                Message::Text(text) => {
                    let value: Value = serde_json::from_str(&text).unwrap();
                    if value["type"] == kind {
                        return value;
                    }
                    assert!(
                        value["type"] == "presence" || (kind == "presence" && value["type"] == "snapshot"),
                        "unexpected frame waiting for {kind}: {value}"
                    );
                }
                Message::Ping(_) | Message::Pong(_) => {}
                other => panic!("unexpected WebSocket frame waiting for {kind}: {other:?}"),
            }
        }
    })
    .await
    .unwrap_or_else(|_| panic!("timed out waiting for {kind}"))
}

async fn auth(server: &WsServer, room: &Value, role: &str) -> (Socket, Value) {
    let code = room["room_code"].as_str().unwrap();
    let mut socket = server.open(code).await;
    let before_ms = now() * 1000;
    send(&mut socket, json!({"type": "auth", "token": room[format!("{role}_token")], "display_name": role, "client_id": format!("legacy-{role}")})).await;
    let snapshot = receive(&mut socket, "snapshot").await;
    assert_eq!(snapshot["role"], role);
    assert_eq!(snapshot["room_code"], code);
    assert_eq!(snapshot["config"], room["config"]);
    assert!((before_ms..=(now() + 1) * 1000).contains(&snapshot["server_now_ms"].as_i64().unwrap()));
    (socket, snapshot)
}

async fn presence(socket: &mut Socket, count: usize) -> Value {
    tokio::time::timeout(TIMEOUT, async {
        loop {
            let message = receive(socket, "presence").await;
            if message["participants"].as_array().unwrap().len() == count {
                return message["participants"].clone();
            }
        }
    })
    .await
    .expect("presence count did not converge")
}

async fn snapshot_all(sockets: [&mut Socket; 4]) -> Value {
    let mut state = None;
    for socket in sockets {
        let snapshot = receive(socket, "snapshot").await;
        assert!(snapshot.get("you").is_none());
        assert!(!snapshot.to_string().contains("client_key"));
        if let Some(expected) = &state {
            assert_eq!(snapshot["state"], *expected);
        } else {
            state = Some(snapshot["state"].clone());
        }
    }
    state.unwrap()
}

#[test]
fn websocket_rejects_untrusted_origin() {
    let app = TestApp::new();
    let room = create(&mut app.client(), 3, "off").json();
    RT.block_on(async {
        let server = WsServer::start(&app).await;
        let error = server.connect(room["room_code"].as_str().unwrap(), "https://evil.example").await.unwrap_err();
        match error {
            Error::Http(response) => assert_eq!(response.status().as_u16(), 403),
            other => panic!("expected HTTP 403, got {other:?}"),
        }
    });
}

#[test]
fn websocket_multi_client_draft_revisions_permissions_and_reconnect() {
    let app = TestApp::new();
    let response = app.client().post("/rooms", json!({"timer_seconds": null}));
    assert_eq!(response.status, 201, "{}", response.text());
    let room = response.json();
    let code = room["room_code"].as_str().unwrap();
    let names = &app.st.rooms.valid_heroes;
    let (first, second) = (&names[0], &names[1]);

    RT.block_on(async {
        let server = WsServer::start(&app).await;
        let mut invalid = server.open(code).await;
        send(&mut invalid, json!({"type": "auth", "token": "invalid-token"})).await;
        assert_eq!(receive(&mut invalid, "error").await["code"], "invalid_token");
        drop(invalid);

        let (mut host, initial) = auth(&server, &room, "host").await;
        assert_eq!(initial["state"]["status"], "lobby");
        let (mut blue, _) = auth(&server, &room, "blue").await;
        let members = presence(&mut host, 2).await;
        assert!(members.as_array().unwrap().iter().any(|p| p["role"] == "blue"));
        let (mut red, _) = auth(&server, &room, "red").await;
        let (mut spectator, _) = auth(&server, &room, "spectator").await;
        // All connected clients see all four participants.
        for socket in [&mut host, &mut blue, &mut red, &mut spectator] {
            let members = presence(socket, 4).await;
            let roles: HashSet<_> = members.as_array().unwrap().iter().map(|p| p["role"].as_str().unwrap()).collect();
            assert_eq!(roles, HashSet::from(["host", "blue", "red", "spectator"]));
        }

        send(&mut blue, json!({"type": "ready", "ready": true})).await;
        let ready = snapshot_all([&mut host, &mut blue, &mut red, &mut spectator]).await;
        assert_eq!(ready["status"], "lobby");
        assert_eq!(ready["blue_ready"], true);
        assert_eq!(ready["red_ready"], false);
        send(&mut red, json!({"type": "ready", "ready": true})).await;
        let drafting = snapshot_all([&mut host, &mut blue, &mut red, &mut spectator]).await;
        assert_eq!(drafting["status"], "drafting");
        assert!(drafting["countdown_until_ms"].is_i64());
        send(&mut blue, json!({"type": "lock", "hero": first, "rev": drafting["rev"]})).await;
        assert_eq!(receive(&mut blue, "error").await["code"], "invalid_state");
        let countdown_ms = drafting["countdown_until_ms"].as_i64().unwrap() - now() * 1000;
        tokio::time::sleep(Duration::from_millis(countdown_ms.max(0) as u64 + 1_050)).await;
        assert_eq!(drafting["red_ready"], true);
        assert_eq!(drafting["step_index"], 0);
        let rev = drafting["rev"].as_u64().unwrap();

        // Hovers stay with the hovering side unless the room reveals them.
        send(&mut blue, json!({"type": "hover", "hero": first})).await;
        let message = receive(&mut blue, "hover").await;
        assert_eq!(message["blue_hover"], first.as_str());
        assert!(message["red_hover"].is_null());
        for socket in [&mut host, &mut red, &mut spectator] {
            let message = receive(socket, "hover").await;
            assert!(message["blue_hover"].is_null());
            assert!(message["red_hover"].is_null());
        }
        // The pre-hover revision must still be accepted by the lock.
        send(&mut blue, json!({"type": "lock", "hero": first, "rev": rev})).await;
        let locked = snapshot_all([&mut host, &mut blue, &mut red, &mut spectator]).await;
        assert_eq!(locked["rev"], rev + 1);
        assert_eq!(locked["step_index"], 1);
        assert_eq!(locked["blue_bans"], json!([first]));
        assert!(locked["blue_hover"].is_null());

        send(&mut red, json!({"type": "lock", "hero": second, "rev": rev})).await;
        assert_eq!(receive(&mut red, "error").await["code"], "rev_conflict");
        let fresh = receive(&mut red, "snapshot").await;
        assert_eq!(fresh["role"], "red");
        assert_eq!(fresh["state"], locked);

        send(&mut spectator, json!({"type": "lock", "hero": second, "rev": rev + 1})).await;
        assert_eq!(receive(&mut spectator, "error").await["code"], "forbidden");
        send(&mut spectator, json!({"type": "hover", "hero": second})).await;
        assert_eq!(receive(&mut spectator, "error").await["code"], "forbidden");

        send(&mut host, json!({"type": "undo"})).await;
        let undone = snapshot_all([&mut host, &mut blue, &mut red, &mut spectator]).await;
        assert_eq!(undone["rev"], rev + 2);
        assert_eq!(undone["step_index"], 0);
        assert_eq!(undone["blue_bans"], json!([]));
        assert_eq!(undone["red_bans"], json!([]));
        assert_eq!(undone["status"], "drafting");

        blue.close(None).await.unwrap();
        drop(blue);
        let members = presence(&mut host, 3).await;
        assert!(members.as_array().unwrap().iter().all(|p| p["role"] != "blue"));
        let (_reconnected_blue, snapshot) = auth(&server, &room, "blue").await;
        assert_eq!(snapshot["state"], undone);
        assert_eq!(presence(&mut host, 4).await.as_array().unwrap().len(), 4);
    });
}

async fn auth_client(server: &WsServer, room: &Value, role: &str, client_id: Option<&str>) -> (Socket, Value) {
    let mut socket = server.open(room["room_code"].as_str().unwrap()).await;
    send(
        &mut socket,
        json!({
            "type": "auth", "token": room[format!("{role}_token")], "display_name": role, "client_id": client_id,
        }),
    )
    .await;
    let snapshot = receive(&mut socket, "snapshot").await;
    assert!(snapshot["you"]["participant_id"].is_u64());
    assert!(snapshot.get("role").is_some());
    assert!(!snapshot.to_string().contains("client_key"));
    assert!(snapshot["state"].get("seats").is_none());
    (socket, snapshot)
}

async fn action(socket: &mut Socket, msg: Value) -> Value {
    send(socket, msg).await;
    let snapshot = receive(socket, "snapshot").await;
    assert!(snapshot.get("you").is_none());
    assert!(!snapshot.to_string().contains("client_key"));
    snapshot
}

/// Waits out the start countdown in a snapshot so the first lock or pause is accepted.
async fn wait_for_countdown(snapshot: &Value) {
    let until = snapshot["state"]["countdown_until_ms"].as_i64().unwrap_or(0);
    let wait_ms = until - snapshot["server_now_ms"].as_i64().unwrap() + 50;
    if wait_ms > 0 {
        tokio::time::sleep(Duration::from_millis(wait_ms as u64)).await;
    }
}

async fn action_error(socket: &mut Socket, msg: Value, code: &str) {
    send(socket, msg).await;
    assert_eq!(receive(socket, "error").await["code"], code);
}

#[test]
fn join_link_claim_reconnect_and_ephemeral_release() {
    let app = TestApp::new();
    let room = create(&mut app.client(), 3, "off").json();
    RT.block_on(async {
        let server = WsServer::start(&app).await;
        let (mut first, initial) = auth_client(&server, &room, "spectator", Some("first-client")).await;
        assert_eq!(initial["you"]["seat"], "spectator");
        let claimed = action(&mut first, json!({"type":"claim_seat","seat":"team_a"})).await;
        assert_eq!(claimed["state"]["rev"], initial["state"]["rev"]);
        assert_eq!(claimed["seats"]["team_a"]["connected"], true);
        let key = rov_db::hash_room_token(&format!("{}:first-client", room["room_code"].as_str().unwrap()));
        assert!(!claimed.to_string().contains(&key));

        let (mut second, _) = auth_client(&server, &room, "spectator", None).await;
        presence(&mut first, 2).await;
        presence(&mut second, 2).await;
        action_error(&mut second, json!({"type":"claim_seat","seat":"team_a"}), "seat_taken").await;
        action(&mut second, json!({"type":"claim_seat","seat":"team_b"})).await;
        let snap = receive(&mut first, "snapshot").await;
        assert_eq!(snap["seats"]["team_b"]["connected"], true);
        second.close(None).await.unwrap();
        drop(second);
        let snap = receive(&mut first, "snapshot").await;
        assert!(snap["seats"]["team_b"].is_null());
        presence(&mut first, 1).await;

        first.close(None).await.unwrap();
        drop(first);
        let active = app.st.rooms.get_or_load(app.db(), room["room_code"].as_str().unwrap()).await.unwrap();
        tokio::time::timeout(TIMEOUT, async {
            while active.connection_count() != 0 {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("closed connections were not released");
        let (mut reconnected, snapshot) = auth_client(&server, &room, "spectator", Some("first-client")).await;
        assert_eq!(snapshot["you"]["seat"], "team_a");
        assert_eq!(snapshot["seats"]["team_a"]["connected"], true);
        let record = app.db().get_live_room(room["room_code"].as_str().unwrap()).unwrap().unwrap();
        assert!(record.state_json.contains(&key));
        action(&mut reconnected, json!({"type":"claim_seat","seat":"spectator"})).await;
        assert!(!record.state_json.contains("first-client"));
    });
}

#[test]
fn legacy_blue_token_seat_follows_team_after_swap_and_coach_can_pause() {
    let app = TestApp::new();
    let room = create(&mut app.client(), 3, "off").json();
    RT.block_on(async {
        let server = WsServer::start(&app).await;
        let (mut host, initial) = auth_client(&server, &room, "host", Some("owner-client")).await;
        assert_eq!(initial["you"]["seat"], "spectator");
        assert_eq!(initial["you"]["is_owner"], true);
        let (mut blue, initial) = auth_client(&server, &room, "blue", Some("coach-blue")).await;
        assert_eq!(initial["you"]["seat"], "team_a");
        let (mut red, _) = auth_client(&server, &room, "red", Some("coach-red")).await;
        presence(&mut host, 3).await;
        presence(&mut blue, 3).await;
        presence(&mut red, 3).await;
        action(&mut blue, json!({"type":"request_swap"})).await;
        receive(&mut red, "snapshot").await;
        receive(&mut host, "snapshot").await;
        let swapped = action(&mut red, json!({"type":"respond_swap","accept":true})).await;
        assert_eq!(swapped["state"]["blue_side_team"], "B");
        let blue_id = initial["you"]["participant_id"].clone();
        let coach = swapped["participants"].as_array().unwrap().iter().find(|p| p["id"] == blue_id).unwrap();
        assert_eq!(coach["role"], "red");
        assert_eq!(coach["seat"], "team_a");
        receive(&mut host, "snapshot").await;
        receive(&mut blue, "snapshot").await;
        blue.close(None).await.unwrap();
        drop(blue);
        presence(&mut host, 2).await;
        presence(&mut red, 2).await;
        let (mut blue, reclaimed) = auth_client(&server, &room, "blue", Some("coach-blue")).await;
        assert_eq!(reclaimed["you"]["seat"], "team_a");
        assert_eq!(reclaimed["role"], "red");
        presence(&mut host, 3).await;
        presence(&mut red, 3).await;
        presence(&mut blue, 3).await;
        let (mut spectator, _) = auth_client(&server, &room, "spectator", Some("spectator-client")).await;
        for socket in [&mut host, &mut red, &mut blue, &mut spectator] {
            presence(socket, 4).await;
        }
        let started = action(&mut host, json!({"type":"force_start"})).await;
        for socket in [&mut red, &mut blue, &mut spectator] {
            receive(socket, "snapshot").await;
        }
        wait_for_countdown(&started).await;
        action_error(&mut spectator, json!({"type":"pause"}), "forbidden").await;
        let paused = action(&mut blue, json!({"type":"pause"})).await;
        assert_eq!(paused["state"]["status"], "paused");
    });
}

#[test]
fn update_config_permissions_paid_gates_null_timer_and_reload() {
    let app = billing_app();
    let response = app.client().post("/rooms", json!({"timer_seconds": 45}));
    assert_eq!(response.status, 201, "{}", response.text());
    let room = response.json();
    let code = room["room_code"].as_str().unwrap();
    RT.block_on(async {
        let server = WsServer::start(&app).await;
        let (mut host, host_snap) = auth_client(&server, &room, "host", Some("owner-config")).await;
        assert_eq!(host_snap["host_paid"], false);
        let (mut guest, _) = auth_client(&server, &room, "spectator", Some("guest-config")).await;
        presence(&mut host, 2).await;
        presence(&mut guest, 2).await;
        action_error(&mut guest, json!({"type":"update_config","best_of":1}), "forbidden").await;
        let upgraded = action(&mut host, json!({"type":"update_config","best_of":5,"ai_mode":"private"})).await;
        assert_eq!(upgraded["config"]["best_of"], 5);
        assert_eq!(upgraded["config"]["ai_mode"], "private");
        receive(&mut guest, "snapshot").await;
        let updated =
            action(&mut host, json!({"type":"update_config","team_a_name":" Alpha ","blue_side_team":"B"})).await;
        assert_eq!(updated["config"]["timer_seconds"], 45);
        assert_eq!(updated["config"]["team_a_name"], "Alpha");
        assert_eq!(updated["config"]["blue_side_team"], "A");
        receive(&mut guest, "snapshot").await;
        let updated =
            action(&mut host, json!({"type":"update_config","timer_seconds":null,"best_of":1,"global_ban":false}))
                .await;
        assert!(updated["config"]["timer_seconds"].is_null());
        assert_eq!(updated["config"]["best_of"], 1);
        assert_eq!(updated["global_ban_active"], false);
        receive(&mut guest, "snapshot").await;
        let fresh_hub = RoomHub::new(app.st.rooms.valid_heroes.as_ref().clone());
        let loaded = fresh_hub.get_or_load(app.db(), code).await.unwrap();
        let snapshot = loaded.snapshot_message(None).await;
        assert_eq!(snapshot["config"], updated["config"]);
        assert_eq!(snapshot["state"], updated["state"]);
        let started = action(&mut host, json!({"type":"force_start"})).await;
        assert!(started["state"]["turn_deadline_ms"].is_null());
        tokio::time::sleep(Duration::from_secs(1)).await;
        action_error(&mut host, json!({"type":"update_config","best_of":3}), "config_locked").await;
    });
    let public = app.client().get(&format!("/rooms/{code}")).json();
    assert_eq!(public["team_a_name"], "Alpha");
    assert_eq!(public["best_of"], 1);
    assert_eq!(public["status"], "drafting");
}

#[test]
fn legacy_finish_and_next_game_aliases_record_optional_winner_and_advance() {
    let app = TestApp::new();
    let room = app.client().post("/rooms", json!({"timer_seconds":null})).json();
    RT.block_on(async {
        let server = WsServer::start(&app).await;
        let (mut host, _) = auth_client(&server, &room, "host", Some("owner-legacy")).await;
        let mut snapshot = action(&mut host, json!({"type":"start"})).await;
        wait_for_countdown(&snapshot).await;
        for (i, hero) in app.st.rooms.valid_heroes.iter().take(18).enumerate() {
            if i % 4 == 0 {
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
            snapshot = action(&mut host, json!({"type":"lock", "hero":hero, "rev":snapshot["state"]["rev"]})).await;
        }
        assert_eq!(snapshot["state"]["status"], "game_complete");
        assert!(snapshot["state"]["games"][0]["winner_side"].is_null());
        let won = action(&mut host, json!({"type":"finish_game","winner_side":"blue"})).await;
        assert_eq!(won["state"]["games"][0]["winner_side"], "blue");
        let won = action(&mut host, json!({"type":"finish_game","winner_side":"red"})).await;
        assert_eq!(won["state"]["games"][0]["winner_side"], "red");
        let reset = action(&mut host, json!({"type":"set_winner","winner_side":null})).await;
        assert!(reset["state"]["games"][0]["winner_side"].is_null());
        tokio::time::sleep(Duration::from_secs(1)).await;
        let next = action(&mut host, json!({"type":"next_game","swap_sides":true})).await;
        assert_eq!(next["state"]["status"], "drafting");
        assert_eq!(next["state"]["game_number"], 2);
        assert_eq!(next["state"]["blue_side_team"], "B");
        assert_eq!(next["state"]["games"].as_array().unwrap().len(), 1);
    });
}

async fn auth_client_with_cookie(
    server: &WsServer,
    room: &Value,
    token_role: &str,
    client_id: &str,
    cookie: &str,
) -> (Socket, Value) {
    let mut socket = server.open_with_cookie(room["room_code"].as_str().unwrap(), cookie).await;
    send(
        &mut socket,
        json!({
            "type": "auth",
            "token": room[format!("{token_role}_token")],
            "display_name": format!("{token_role}-{client_id}"),
            "client_id": client_id,
        }),
    )
    .await;
    let snapshot = receive(&mut socket, "snapshot").await;
    (socket, snapshot)
}

#[test]
fn logged_in_owner_is_bound_to_host_user_id_and_blocks_other_accounts() {
    let app = TestApp::new();
    let owner_id = app.register("room_owner_a")["id"].as_i64().unwrap();
    let other_id = app.register("room_other_b")["id"].as_i64().unwrap();
    let owner_cookie = format!("{SESSION_COOKIE}={}", app.db().create_session(owner_id, None).unwrap());
    let other_cookie = format!("{SESSION_COOKIE}={}", app.db().create_session(other_id, None).unwrap());

    let owned_room = create(&mut app.signed_in(owner_id), 3, "off").json();
    let guest_room = create(&mut app.client().with_fresh_ip(), 3, "off").json();
    RT.block_on(async {
        let server = WsServer::start(&app).await;

        // Owner joining via the shared join link (spectator_token) from another device gets ownership.
        let (mut owner_sock, owner_snap) =
            auth_client_with_cookie(&server, &owned_room, "spectator", "owner-device-2", &owner_cookie).await;
        assert_eq!(owner_snap["you"]["is_owner"], true);
        assert_eq!(owner_snap["role"], "host");
        let updated = action(&mut owner_sock, json!({"type":"update_config","best_of":1})).await;
        assert_eq!(updated["config"]["best_of"], 1);

        // A different signed-in user gets no ownership even if they possess the host_token.
        let (mut other_join, other_join_snap) =
            auth_client_with_cookie(&server, &owned_room, "spectator", "other-user-join", &other_cookie).await;
        assert_eq!(other_join_snap["you"]["is_owner"], false);
        assert_eq!(other_join_snap["role"], "spectator");
        action_error(&mut other_join, json!({"type":"update_config","best_of":3}), "forbidden").await;

        let (mut other_host, other_host_snap) =
            auth_client_with_cookie(&server, &owned_room, "host", "other-user-host", &other_cookie).await;
        assert_eq!(other_host_snap["you"]["is_owner"], false);
        assert_eq!(other_host_snap["role"], "spectator");
        action_error(&mut other_host, json!({"type":"update_config","best_of":3}), "forbidden").await;

        // Guest-created room keeps host_token ownership.
        let (_guest_host, guest_host_snap) = auth_client(&server, &guest_room, "host", Some("guest-host")).await;
        assert_eq!(guest_host_snap["you"]["is_owner"], true);
        let (_guest_spec, guest_spec_snap) = auth_client(&server, &guest_room, "spectator", Some("guest-spec")).await;
        assert_eq!(guest_spec_snap["you"]["is_owner"], false);

        // Code-only join (empty token) enters as spectator for guests and as owner for the signed-in creator.
        let mut code_only_owner =
            server.open_with_cookie(owned_room["room_code"].as_str().unwrap(), &owner_cookie).await;
        send(
            &mut code_only_owner,
            json!({"type":"auth","token":"","display_name":"Owner Code","client_id":"owner-code-join"}),
        )
        .await;
        let owner_code_snap = receive(&mut code_only_owner, "snapshot").await;
        assert_eq!(owner_code_snap["you"]["is_owner"], true);
        assert_eq!(owner_code_snap["role"], "host");

        let mut code_only_guest = server.open(owned_room["room_code"].as_str().unwrap()).await;
        send(
            &mut code_only_guest,
            json!({"type":"auth","token":"","display_name":"Guest Code","client_id":"guest-code-join"}),
        )
        .await;
        let guest_code_snap = receive(&mut code_only_guest, "snapshot").await;
        assert_eq!(guest_code_snap["you"]["is_owner"], false);
        assert_eq!(guest_code_snap["you"]["seat"], "spectator");
    });
}

#[test]
fn delete_room_requires_owner_and_restores_room_quota() {
    let app = billing_app();
    let owner_id = app.register("room_delete_owner")["id"].as_i64().unwrap();
    let other_id = app.register("room_delete_other")["id"].as_i64().unwrap();
    let mut owner_client = app.signed_in(owner_id).with_fresh_ip();
    let other_client = app.signed_in(other_id).with_fresh_ip();
    let room = create(&mut owner_client, 3, "off").json();
    let code = room["room_code"].as_str().unwrap();
    for _ in 0..4 {
        assert_eq!(create(&mut owner_client, 3, "off").status, 201);
    }

    // Owner is now at limit (5/5).
    assert_error(create(&mut owner_client, 3, "off"), 429, "room_limit_reached");

    // Non-owner cannot delete even with the host_token header.
    let mut other_with_tok = other_client.header("x-room-token", room["host_token"].as_str().unwrap());
    assert_error(
        other_with_tok.send_json("DELETE", &format!("/rooms/{code}"), &json!({}), &[ORIGIN]),
        403,
        "forbidden",
    );

    // Owner deletes without needing x-room-token header.
    let deleted = owner_client.send_json("DELETE", &format!("/rooms/{code}"), &json!({}), &[ORIGIN]);
    assert_eq!(deleted.status, 200, "{}", deleted.text());
    assert_eq!(deleted.json()["deleted"], true);
    assert_error(owner_client.get(&format!("/rooms/{code}")), 404, "Not Found");

    // Quota is immediately restored so the owner can create a new room.
    let replacement = create(&mut owner_client, 3, "off");
    assert_eq!(replacement.status, 201, "{}", replacement.text());

    // Guest-created room deletion checks x-room-token.
    let mut guest = app.client().header("x-client-id", "guest-del-1234").with_fresh_ip();
    let guest_room = create(&mut guest, 3, "off").json();
    let guest_code = guest_room["room_code"].as_str().unwrap();
    assert_error(
        app.client().send_json("DELETE", &format!("/rooms/{guest_code}"), &json!({}), &[ORIGIN]),
        403,
        "forbidden",
    );
    let mut guest_owner = guest.header("x-room-token", guest_room["host_token"].as_str().unwrap());
    let guest_deleted = guest_owner.send_json("DELETE", &format!("/rooms/{guest_code}"), &json!({}), &[ORIGIN]);
    assert_eq!(guest_deleted.status, 200, "{}", guest_deleted.text());
}

fn fixture_room(code: &str, client_id: &str) -> NewLiveRoom {
    let config = RoomConfig::default();
    NewLiveRoom {
        room_code: code.into(),
        host_user_id: None,
        host_client_id: Some(client_id.into()),
        is_paid: false,
        host_token_hash: rov_db::hash_room_token("fixture-host"),
        blue_token_hash: rov_db::hash_room_token("fixture-blue"),
        red_token_hash: rov_db::hash_room_token("fixture-red"),
        spectator_token_hash: rov_db::hash_room_token("fixture-spectator"),
        config_json: serde_json::to_string(&config).unwrap(),
        state_json: serde_json::to_string(&RoomState::new(&config)).unwrap(),
        status: "lobby".into(),
        expires_at: now() + 3600,
    }
}

#[test]
fn room_lookup_accepts_display_form_codes() {
    let app = TestApp::new();
    let mut host = app.client().header("x-client-id", "live-room-display-code").with_fresh_ip();
    let created = create(&mut host, 3, "off");
    assert_eq!(created.status, 201, "{}", created.text());
    let code = created.json()["room_code"].as_str().unwrap().to_string();
    let lower = code.to_ascii_lowercase();
    let mut public = app.client().with_fresh_ip();
    for path in
        [format!("{}-{}", &lower[..4], &lower[4..]), format!("%20{}%20{}%20", &code[..4], &code[4..]), code.clone()]
    {
        let response = public.get(&format!("/rooms/{path}"));
        assert_eq!(response.status, 200, "{path}: {}", response.text());
        assert_eq!(response.json()["room_code"], code.as_str());
    }
}

#[test]
fn room_code_blocklist_rejects_profanity_and_allows_normal_codes() {
    use rov_server::rooms::routes::has_blocked_word;
    for code in ["FUCK2345", "abkuy234", "XXSHITXX", "Z4SSZZZZ", "ZZHEEZZZ", "22YED222"] {
        assert!(has_blocked_word(code), "{code} should be blocked");
    }
    for code in ["K7MR2WQH", "ABCD2345", "23456789", "PLMNBVCX"] {
        assert!(!has_blocked_word(code), "{code} should be allowed");
    }
}

#[test]
fn room_creation_retries_room_code_collisions() {
    use rov_server::rooms::routes::{CreateRoomOutcome, MAX_ROOM_CODE_INSERTS, insert_room_with_retry};
    let app = TestApp::new();
    let db = app.db();
    db.create_live_room(&fixture_room("TAKEN234", "collision-first")).unwrap();

    let mut codes = vec!["FRESH234", "TAKEN234", "TAKEN234"];
    let outcome =
        insert_room_with_retry(db, &fixture_room("", "collision-second"), Some(1), || codes.pop().unwrap().into())
            .unwrap();
    match outcome {
        CreateRoomOutcome::Created(record) => assert_eq!(record.room_code, "FRESH234"),
        other => panic!("expected a created room, got {other:?}"),
    }

    let mut tries = 0;
    let exhausted = insert_room_with_retry(db, &fixture_room("", "collision-third"), Some(1), || {
        tries += 1;
        "TAKEN234".into()
    })
    .unwrap();
    assert_eq!(exhausted, CreateRoomOutcome::CodesExhausted);
    assert_eq!(tries, MAX_ROOM_CODE_INSERTS);

    let limited =
        insert_room_with_retry(db, &fixture_room("", "collision-first"), Some(1), || "OTHER234".into()).unwrap();
    assert_eq!(limited, CreateRoomOutcome::LimitReached);
}

#[test]
fn room_lookup_is_rate_limited_per_ip() {
    let app = TestApp::new();
    let mut prober = app.client().with_fresh_ip();
    for _ in 0..30 {
        assert_eq!(prober.get("/rooms/ZZZZ2345").status, 404);
    }
    assert_error(prober.get("/rooms/ZZZZ2346"), 429, "Too many room lookups");
    // Another IP is unaffected.
    assert_eq!(app.client().with_fresh_ip().get("/rooms/ZZZZ2345").status, 404);
}

#[test]
fn owner_restarts_finished_series_and_closing_the_room_disconnects_everyone() {
    let app = TestApp::new();
    let room = app.client().post("/rooms", json!({"best_of":1, "timer_seconds":null})).json();
    let code = room["room_code"].as_str().unwrap().to_string();
    RT.block_on(async {
        let server = WsServer::start(&app).await;
        let (mut host, _) = auth_client(&server, &room, "host", Some("owner-restart")).await;
        let (mut spectator, _) = auth_client(&server, &room, "spectator", Some("viewer-restart")).await;
        presence(&mut host, 2).await;
        presence(&mut spectator, 2).await;
        action_error(&mut host, json!({"type":"restart_series"}), "invalid_state").await;

        let mut snapshot = action(&mut host, json!({"type":"force_start"})).await;
        receive(&mut spectator, "snapshot").await;
        wait_for_countdown(&snapshot).await;
        for (i, hero) in app.st.rooms.valid_heroes.iter().take(18).enumerate() {
            if i % 4 == 0 {
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
            snapshot = action(&mut host, json!({"type":"lock", "hero":hero, "rev":snapshot["state"]["rev"]})).await;
            receive(&mut spectator, "snapshot").await;
        }
        assert_eq!(snapshot["state"]["status"], "series_complete");
        action_error(&mut spectator, json!({"type":"restart_series"}), "forbidden").await;
        let restarted = action(&mut host, json!({"type":"restart_series"})).await;
        assert_eq!(restarted["state"]["status"], "lobby");
        assert_eq!(restarted["state"]["game_number"], 1);
        assert_eq!(restarted["state"]["games"], json!([]));
        assert_eq!(receive(&mut spectator, "snapshot").await["state"], restarted["state"]);
        let stored = app.db().get_live_room(&code).unwrap().unwrap();
        assert_eq!(stored.status, "lobby");

        let request = Request::builder()
            .method("DELETE")
            .uri(format!("/rooms/{code}"))
            .header("origin", ORIGIN.1)
            .header("x-room-token", room["host_token"].as_str().unwrap())
            .body(Body::empty())
            .unwrap();
        let response = rov_server::build_app(app.st.clone()).oneshot(request).await.unwrap();
        assert_eq!(response.status().as_u16(), 200);
        for socket in [&mut spectator, &mut host] {
            assert_eq!(receive(socket, "room_closed").await["room_code"], code.as_str());
            let closed = tokio::time::timeout(TIMEOUT, socket.next()).await.expect("socket stayed open");
            assert!(matches!(closed, None | Some(Ok(Message::Close(_))) | Some(Err(_))), "{closed:?}");
        }
    });
}

#[test]
fn hovers_reach_the_other_side_only_when_the_room_reveals_them() {
    for reveal in [false, true] {
        hover_visibility(reveal);
    }
}

fn hover_visibility(reveal: bool) {
    let app = TestApp::new();
    let response = app.client().post("/rooms", json!({"timer_seconds": null, "reveal_hover": reveal}));
    assert_eq!(response.status, 201, "{}", response.text());
    let room = response.json();
    let first = app.st.rooms.valid_heroes[0].clone();

    RT.block_on(async {
        let server = WsServer::start(&app).await;
        let (mut host, initial) = auth(&server, &room, "host").await;
        assert_eq!(initial["config"]["reveal_hover"], reveal);
        let (mut blue, _) = auth(&server, &room, "blue").await;
        let (mut red, _) = auth(&server, &room, "red").await;
        let (mut spectator, _) = auth(&server, &room, "spectator").await;
        for socket in [&mut host, &mut blue, &mut red, &mut spectator] {
            presence(socket, 4).await;
        }
        send(&mut blue, json!({"type": "ready", "ready": true})).await;
        snapshot_all([&mut host, &mut blue, &mut red, &mut spectator]).await;
        send(&mut red, json!({"type": "ready", "ready": true})).await;
        let drafting = snapshot_all([&mut host, &mut blue, &mut red, &mut spectator]).await;
        let countdown_ms = drafting["countdown_until_ms"].as_i64().unwrap() - now() * 1000;
        tokio::time::sleep(Duration::from_millis(countdown_ms.max(0) as u64 + 1_050)).await;

        let expected = |sees: bool| if sees { json!(first) } else { Value::Null };
        send(&mut blue, json!({"type": "hover", "hero": first})).await;
        assert_eq!(receive(&mut blue, "hover").await["blue_hover"], expected(true));
        for socket in [&mut host, &mut red, &mut spectator] {
            assert_eq!(receive(socket, "hover").await["blue_hover"], expected(reveal));
        }

        // A late joiner's own snapshot and the snapshot broadcast its join triggers follow the same rule.
        let mut late = server.open(room["room_code"].as_str().unwrap()).await;
        send(&mut late, json!({"type": "auth", "token": room["spectator_token"], "client_id": "late-spectator"})).await;
        assert_eq!(receive(&mut late, "snapshot").await["state"]["blue_hover"], expected(reveal));
        assert_eq!(receive(&mut blue, "snapshot").await["state"]["blue_hover"], expected(true));
        for socket in [&mut host, &mut red, &mut spectator] {
            assert_eq!(receive(socket, "snapshot").await["state"]["blue_hover"], expected(reveal));
        }
    });
}

#[test]
fn private_ai_answers_seated_players_from_the_room_without_quota() {
    let app = billing_app();
    let owner = app.register("live_room_ai_owner")["id"].as_i64().unwrap();
    app.db().grant_pass(owner, "pro", 30).unwrap();
    let response = app.signed_in(owner).with_fresh_ip().send_json(
        "POST",
        "/rooms",
        &json!({"ai_mode": "private", "timer_seconds": null}),
        &[ORIGIN],
    );
    assert_eq!(response.status, 201, "{}", response.text());
    let room = response.json();

    RT.block_on(async {
        let server = WsServer::start(&app).await;
        let (mut blue, _) = auth(&server, &room, "blue").await;
        let (mut red, _) = auth(&server, &room, "red").await;
        let (mut spectator, _) = auth(&server, &room, "spectator").await;
        for socket in [&mut blue, &mut red, &mut spectator] {
            presence(socket, 3).await;
        }
        // Before the draft starts there is nothing to predict.
        send(&mut blue, json!({"type": "ai_request"})).await;
        assert_eq!(receive(&mut blue, "error").await["code"], "invalid_state");

        send(&mut blue, json!({"type": "ready", "ready": true})).await;
        for socket in [&mut blue, &mut red, &mut spectator] {
            receive(socket, "snapshot").await;
        }
        send(&mut red, json!({"type": "ready", "ready": true})).await;
        let mut drafting = Value::Null;
        for socket in [&mut blue, &mut red, &mut spectator] {
            drafting = receive(socket, "snapshot").await["state"].clone();
        }
        let countdown_ms = drafting["countdown_until_ms"].as_i64().unwrap() - now() * 1000;
        tokio::time::sleep(Duration::from_millis(countdown_ms.max(0) as u64 + 1_050)).await;

        for socket in [&mut blue, &mut red] {
            send(socket, json!({"type": "ai_request"})).await;
            let ai = receive(socket, "ai").await;
            assert_eq!(ai["step_index"], 0);
            assert_eq!(ai["rev"], drafting["rev"]);
            assert!(!ai["prediction"]["recommendations"].as_array().unwrap().is_empty());
            assert!(ai["prediction"].get("quota").is_none());
        }
        // Spectators never get the private AI.
        send(&mut spectator, json!({"type": "ai_request"})).await;
        assert_eq!(receive(&mut spectator, "error").await["code"], "forbidden");
    });
    // The seated players are guests on the free plan, yet nothing was charged to them.
    for client in ["legacy-blue", "legacy-red"] {
        assert_eq!(app.db().predict_quota(None, Some(client), false).unwrap().used, 0);
    }
}

#[test]
fn solo_room_blocks_private_ai_until_both_coaches_are_online() {
    let app = billing_app();
    // Guest host creates a Bo7 Private AI room with no paid plan.
    let response = app.client().header("x-client-id", "solo-ai-guest").with_fresh_ip().send_json(
        "POST",
        "/rooms",
        &json!({"best_of": 7, "ai_mode": "private", "timer_seconds": null}),
        &[ORIGIN],
    );
    assert_eq!(response.status, 201, "{}", response.text());
    let room = response.json();

    RT.block_on(async {
        let server = WsServer::start(&app).await;
        let (mut host, host_snap) = auth_client(&server, &room, "host", Some("solo-host-key")).await;
        assert_eq!(host_snap["both_coaches_online"], false);

        // Solo host claims Team A and starts alone: Private AI is blocked.
        let claimed = action(&mut host, json!({"type": "claim_seat", "seat": "team_a"})).await;
        assert_eq!(claimed["both_coaches_online"], false);
        let started = action(&mut host, json!({"type": "force_start"})).await;
        assert_eq!(started["both_coaches_online"], false);
        wait_for_countdown(&started).await;

        send(&mut host, json!({"type": "ai_request"})).await;
        assert_eq!(receive(&mut host, "error").await["code"], "ai_requires_two_coaches");

        // Second distinct coach joins and takes Team B: Private AI activates immediately without quota.
        let (mut red, red_snap) = auth_client(&server, &room, "red", Some("second-coach-key")).await;
        assert_eq!(red_snap["both_coaches_online"], true);
        let host_update = receive(&mut host, "snapshot").await;
        assert_eq!(host_update["both_coaches_online"], true);

        send(&mut host, json!({"type": "ai_request"})).await;
        let ai = receive(&mut host, "ai").await;
        assert!(!ai["prediction"]["recommendations"].as_array().unwrap().is_empty());
        assert!(ai["prediction"].get("quota").is_none());

        // Also test unmetered room game plan after completing the game with both coaches online.
        let mut snap = host_update;
        for (i, hero) in app.st.rooms.valid_heroes.iter().take(18).enumerate() {
            if i % 4 == 0 {
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
            let actor = if matches!(i, 0 | 2 | 4 | 7 | 8 | 11 | 13 | 15 | 16) { &mut host } else { &mut red };
            send(actor, json!({"type": "lock", "hero": hero, "rev": snap["state"]["rev"]})).await;
            snap = receive(&mut host, "snapshot").await;
            receive(&mut red, "snapshot").await;
        }
        assert_eq!(snap["state"]["status"], "game_complete");
        assert_eq!(snap["state"]["games"][0]["unmetered_game_plan"], true);

        send(&mut host, json!({"type": "game_plan_request", "game_number": 1, "perspective": "blue", "lang": "th"}))
            .await;
        let gp = receive(&mut host, "game_plan").await;
        assert_eq!(gp["game_number"], 1);
        assert!(gp["plan"].get("locked").is_none());
    });
}

#[test]
fn mid_draft_lock_and_assign_lane_persist_and_skipped_ban_keeps_private_ai_working() {
    let app = billing_app();
    let response = app.client().header("x-client-id", "persist-ai-guest").with_fresh_ip().send_json(
        "POST",
        "/rooms",
        &json!({"best_of": 3, "ai_mode": "private", "timer_seconds": null, "timeout_mode": "tournament"}),
        &[ORIGIN],
    );
    assert_eq!(response.status, 201, "{}", response.text());
    let room = response.json();
    let code = room["room_code"].as_str().unwrap();

    RT.block_on(async {
        let server = WsServer::start(&app).await;
        let (mut blue, _) = auth_client(&server, &room, "blue", Some("persist-blue")).await;
        let (mut red, _) = auth_client(&server, &room, "red", Some("persist-red")).await;
        receive(&mut blue, "snapshot").await;
        let (mut host, _) = auth_client(&server, &room, "host", Some("persist-host")).await;
        receive(&mut blue, "snapshot").await;
        receive(&mut red, "snapshot").await;

        let started = action(&mut host, json!({"type": "force_start"})).await;
        receive(&mut blue, "snapshot").await;
        receive(&mut red, "snapshot").await;
        wait_for_countdown(&started).await;

        // Complete 4 bans + 2 picks (steps 0..5) and assign a lane mid-draft.
        let heroes: Vec<String> = app.st.rooms.valid_heroes.iter().take(6).cloned().collect();
        let mut snap = started;
        for (i, hero) in heroes.iter().enumerate() {
            if i == 4 {
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
            let actor = if matches!(i, 0 | 2 | 4) { &mut blue } else { &mut red };
            send(actor, json!({"type": "lock", "hero": hero, "rev": snap["state"]["rev"]})).await;
            snap = receive(&mut host, "snapshot").await;
            receive(&mut blue, "snapshot").await;
            receive(&mut red, "snapshot").await;
        }
        send(&mut blue, json!({"type": "assign_lane", "hero": heroes[4], "lane": "Mid"})).await;
        let after_lane = receive(&mut host, "snapshot").await;
        receive(&mut blue, "snapshot").await;
        receive(&mut red, "snapshot").await;
        assert_eq!(after_lane["state"]["step_index"], 6);
        assert_eq!(after_lane["state"]["pick_lanes"][&heroes[4]], "Mid");

        // Fresh hub reload from SQLite must recover all mid-draft locks and lane assignments.
        let fresh_hub = RoomHub::new(app.st.rooms.valid_heroes.as_ref().clone());
        let reloaded = fresh_hub.get_or_load(app.db(), code).await.unwrap();
        let reloaded_snap = reloaded.snapshot_message(None).await;
        assert_eq!(reloaded_snap["state"]["step_index"], 6);
        assert_eq!(reloaded_snap["state"]["blue_picks"], json!([heroes[4]]));
        assert_eq!(reloaded_snap["state"]["pick_lanes"][&heroes[4]], "Mid");

        // Inject a Tournament-mode skipped ban ("") into live state and verify Private AI still succeeds.
        {
            let active = app.st.rooms.try_get_or_load(&app.st, code).await.unwrap().unwrap();
            let mut st = active.state.write().await;
            st.blue_bans[0] = String::new();
        }
        send(&mut red, json!({"type": "ai_request"})).await;
        let ai = receive(&mut red, "ai").await;
        assert_eq!(ai["step_index"], 6);
        assert!(!ai["prediction"]["recommendations"].as_array().unwrap().is_empty());

        // Closing the room synchronizes with room state and rejects new WS connections.
        let active = app.st.rooms.remove_room(code).await.unwrap();
        active.close().await;
        let closed_msg = receive(&mut blue, "room_closed").await;
        assert_eq!(closed_msg["room_code"], code);
    });
}
