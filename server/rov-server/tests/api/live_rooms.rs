use std::collections::HashSet;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use axum::http::Request;
use futures_util::{SinkExt, StreamExt};
use rov_core::draft_room::{RoomConfig, RoomState};
use rov_db::NewLiveRoom;
use rov_server::rooms::ActiveRoom;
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
    assert_error(create(client, 5, "off"), 403, "paid_required_best_of");
    assert_error(create(client, 3, "private"), 403, "paid_required_private_ai");
    let before = now();
    let room = assert_created(create(client, 3, "off"), 3, "off", 4 * 3600, before);
    // Change IP while retaining the guest client id or authenticated account.
    let (header, ip) = fresh_ip();
    client.set_header(header, &ip);
    assert_error(create(client, 3, "off"), 429, "room_limit_reached");
    room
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
    let mut statuses = RT.block_on(async {
        let (first, second) = tokio::join!(router.clone().oneshot(request()), router.oneshot(request()));
        [first.unwrap().status().as_u16(), second.unwrap().status().as_u16()]
    });
    statuses.sort();
    let active = app.db().count_active_live_rooms(user, Some(client_id)).unwrap();
    assert_eq!(statuses, [201, 429], "active rooms: {active}");
    assert_eq!(active, 1);
}

#[test]
fn simultaneous_guest_creation_respects_room_limit() {
    let app = billing_app();
    for i in 0..5 {
        assert_simultaneous_create_limit(&app, None, &format!("parallel-guest-{i}"));
    }
}

#[test]
fn simultaneous_free_account_creation_respects_room_limit() {
    let app = billing_app();
    for i in 0..5 {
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

    async fn connect(&self, code: &str, origin: &str) -> Result<Socket, Error> {
        let mut request = format!("ws://{}/rooms/{code}/ws", self.address).into_client_request().unwrap();
        request.headers_mut().insert("origin", origin.parse().unwrap());
        let (header, ip) = fresh_ip();
        request.headers_mut().insert(header.parse::<axum::http::HeaderName>().unwrap(), ip.parse().unwrap());
        tokio::time::timeout(TIMEOUT, connect_async(request))
            .await
            .expect("WebSocket handshake timed out")
            .map(|(socket, _)| socket)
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
                    assert_eq!(value["type"], "presence", "unexpected frame waiting for {kind}: {value}");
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
    send(&mut socket, json!({"type": "auth", "token": room[format!("{role}_token")], "display_name": role})).await;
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
        assert_eq!(drafting["red_ready"], true);
        assert_eq!(drafting["step_index"], 0);
        let rev = drafting["rev"].as_u64().unwrap();

        send(&mut blue, json!({"type": "hover", "hero": first})).await;
        for socket in [&mut host, &mut blue, &mut red, &mut spectator] {
            let message = receive(socket, "hover").await;
            assert_eq!(message["blue_hover"], first.as_str());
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
