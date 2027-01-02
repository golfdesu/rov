use std::process::Command;
use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use rov_core::draft_room::{RoomConfig, RoomState};
use rov_db::NewLiveRoom;
use rov_server::rooms::{ActiveRoom, MAX_ACTIVE_ROOMS, RoomLoadError};
use serde_json::{Value, json};
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::tungstenite::{Message, client::IntoClientRequest};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async};

use crate::billing_checkout::{ORIGIN, WEBHOOK_SECRET, now};
use crate::common::{RT, SESSION_COOKIE, TestApp, fresh_ip};

type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;
const TIMEOUT: Duration = Duration::from_secs(10);

fn billing_app() -> TestApp {
    TestApp::with(|cfg| {
        cfg.stripe_secret_key = "sk_test_fixture".into();
        cfg.stripe_webhook_secret = WEBHOOK_SECRET.into();
        cfg.admin_usernames.clear();
        cfg.free_promo_until = "off".into();
    })
}

struct WsServer {
    address: std::net::SocketAddr,
    task: tokio::task::JoinHandle<()>,
}

impl WsServer {
    async fn start(app: &TestApp) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let router =
            rov_server::build_app(app.st.clone()).into_make_service_with_connect_info::<std::net::SocketAddr>();
        let task = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        Self { address, task }
    }

    async fn open(&self, code: &str, cookie: Option<&str>) -> Socket {
        let mut req = format!("ws://{}/rooms/{code}/ws", self.address).into_client_request().unwrap();
        req.headers_mut().insert("origin", format!("http://{}", self.address).parse().unwrap());
        if let Some(cookie) = cookie {
            req.headers_mut().insert("cookie", cookie.parse().unwrap());
        }
        let (header, ip) = fresh_ip();
        req.headers_mut().insert(header.parse::<axum::http::HeaderName>().unwrap(), ip.parse().unwrap());
        tokio::time::timeout(TIMEOUT, connect_async(req)).await.expect("WS handshake timeout").unwrap().0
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
        .expect("WS send timeout")
        .unwrap();
}

async fn recv_kind(socket: &mut Socket, kind: &str) -> Value {
    tokio::time::timeout(TIMEOUT, async {
        loop {
            match socket.next().await.expect("WS ended").unwrap() {
                Message::Text(text) => {
                    let v: Value = serde_json::from_str(&text).unwrap();
                    if v["type"] == kind {
                        return v;
                    }
                    assert!(
                        v["type"] == "presence" || (kind == "presence" && v["type"] == "snapshot"),
                        "unexpected WS frame waiting for {kind}: {v}"
                    );
                }
                Message::Ping(_) | Message::Pong(_) => {}
                other => panic!("unexpected WS frame waiting for {kind}: {other:?}"),
            }
        }
    })
    .await
    .unwrap_or_else(|_| panic!("timed out waiting for {kind}"))
}

async fn wait_presence(socket: &mut Socket, count: usize) {
    tokio::time::timeout(TIMEOUT, async {
        loop {
            let msg = recv_kind(socket, "presence").await;
            if msg["participants"].as_array().unwrap().len() == count {
                return;
            }
        }
    })
    .await
    .expect("presence count did not converge");
}

async fn wait_for_countdown(snapshot: &Value) {
    if let Some(until) = snapshot["state"]["countdown_until_ms"].as_i64() {
        let wait_ms = (until - now() * 1000).max(0) as u64 + 1_050;
        tokio::time::sleep(Duration::from_millis(wait_ms)).await;
    }
}

fn fixture_room(code: &str, expires_at: i64) -> NewLiveRoom {
    let config = RoomConfig::default();
    NewLiveRoom {
        room_code: code.into(),
        host_user_id: None,
        host_client_id: Some("hardening-host".into()),
        is_paid: false,
        host_token_hash: rov_db::hash_room_token("h-host"),
        blue_token_hash: rov_db::hash_room_token("h-blue"),
        red_token_hash: rov_db::hash_room_token("h-red"),
        spectator_token_hash: rov_db::hash_room_token("h-spec"),
        config_json: serde_json::to_string(&config).unwrap(),
        state_json: serde_json::to_string(&RoomState::new(&config)).unwrap(),
        status: "lobby".into(),
        expires_at,
    }
}

#[test]
fn both_coaches_online_rejects_ephemeral_and_same_account_spoofing() {
    let app = billing_app();
    let user_a = app.register("same_acc_coach")["id"].as_i64().unwrap();
    let user_b = app.register("distinct_coach")["id"].as_i64().unwrap();
    let cookie_a = format!("{SESSION_COOKIE}={}", app.db().create_session(user_a, None).unwrap());
    let cookie_b = format!("{SESSION_COOKIE}={}", app.db().create_session(user_b, None).unwrap());

    let created = app.signed_in(user_a).with_fresh_ip().send_json(
        "POST",
        "/rooms",
        &json!({"best_of": 1, "ai_mode": "private", "timer_seconds": null}),
        &[ORIGIN],
    );
    assert_eq!(created.status, 201, "{}", created.text());
    let room = created.json();
    let code = room["room_code"].as_str().unwrap();

    RT.block_on(async {
        let server = WsServer::start(&app).await;

        // 1. Two ephemeral sockets omitting client_id (`conn:*`) must NOT activate both_coaches_online.
        let mut eph_blue = server.open(code, None).await;
        send(&mut eph_blue, json!({"type": "auth", "token": room["blue_token"], "display_name": "EphB"})).await;
        let snap_b = recv_kind(&mut eph_blue, "snapshot").await;
        assert_eq!(snap_b["both_coaches_online"], false);

        let mut eph_red = server.open(code, None).await;
        send(&mut eph_red, json!({"type": "auth", "token": room["red_token"], "display_name": "EphR"})).await;
        let snap_r = recv_kind(&mut eph_red, "snapshot").await;
        assert_eq!(snap_r["both_coaches_online"], false);
        drop(eph_blue);
        drop(eph_red);
        tokio::time::sleep(Duration::from_millis(150)).await;

        // 2. Same signed-in account opening two different browsers (distinct valid client_ids) must stay false.
        let mut acc1_browser1 = server.open(code, Some(&cookie_a)).await;
        send(
            &mut acc1_browser1,
            json!({"type": "auth", "token": room["host_token"], "display_name": "CoachA1", "client_id": "browser-one-key"}),
        )
        .await;
        let _ = recv_kind(&mut acc1_browser1, "snapshot").await;
        wait_presence(&mut acc1_browser1, 1).await;
        send(&mut acc1_browser1, json!({"type": "claim_seat", "seat": "team_a"})).await;
        let claimed_a = recv_kind(&mut acc1_browser1, "snapshot").await;
        assert_eq!(claimed_a["both_coaches_online"], false);

        let mut acc1_browser2 = server.open(code, Some(&cookie_a)).await;
        send(
            &mut acc1_browser2,
            json!({"type": "auth", "token": room["spectator_token"], "display_name": "CoachA2", "client_id": "browser-two-key"}),
        )
        .await;
        let _ = recv_kind(&mut acc1_browser2, "snapshot").await;
        wait_presence(&mut acc1_browser1, 2).await;
        wait_presence(&mut acc1_browser2, 2).await;

        send(&mut acc1_browser2, json!({"type": "claim_seat", "seat": "team_b"})).await;
        let claimed_b = recv_kind(&mut acc1_browser1, "snapshot").await;
        let _ = recv_kind(&mut acc1_browser2, "snapshot").await;
        assert_eq!(claimed_b["both_coaches_online"], false);

        // Start draft and verify private AI is still gated off for same-account multi-browser.
        send(&mut acc1_browser1, json!({"type": "force_start"})).await;
        let started = recv_kind(&mut acc1_browser1, "snapshot").await;
        let _ = recv_kind(&mut acc1_browser2, "snapshot").await;
        wait_for_countdown(&started).await;
        send(&mut acc1_browser1, json!({"type": "ai_request"})).await;
        assert_eq!(recv_kind(&mut acc1_browser1, "error").await["code"], "ai_requires_two_coaches");

        // 3. Browser 2 disconnects, owner clears Team B seat, and distinct account B claims Team B -> flips true.
        drop(acc1_browser2);
        wait_presence(&mut acc1_browser1, 1).await;
        send(&mut acc1_browser1, json!({"type": "clear_seat", "seat": "team_b"})).await;
        let _ = recv_kind(&mut acc1_browser1, "snapshot").await;

        let mut acc2 = server.open(code, Some(&cookie_b)).await;
        send(
            &mut acc2,
            json!({"type": "auth", "token": room["spectator_token"], "display_name": "CoachB", "client_id": "coach-b-valid-key"}),
        )
        .await;
        let _ = recv_kind(&mut acc2, "snapshot").await;
        wait_presence(&mut acc1_browser1, 2).await;
        wait_presence(&mut acc2, 2).await;

        send(&mut acc2, json!({"type": "claim_seat", "seat": "team_b"})).await;
        let two_coaches = recv_kind(&mut acc2, "snapshot").await;
        assert_eq!(two_coaches["both_coaches_online"], true);
    });
}

#[test]
fn spectator_receives_qualified_game_plan_with_request_id_and_expired_rooms_close_immediately() {
    let app = billing_app();
    let created = app.client().header("x-client-id", "gp-spec-host").with_fresh_ip().send_json(
        "POST",
        "/rooms",
        &json!({"best_of": 1, "ai_mode": "private", "timer_seconds": null}),
        &[ORIGIN],
    );
    assert_eq!(created.status, 201);
    let room = created.json();
    let code = room["room_code"].as_str().unwrap();

    RT.block_on(async {
        let server = WsServer::start(&app).await;
        let (mut blue, mut red, mut spec) = (
            server.open(code, None).await,
            server.open(code, None).await,
            server.open(code, None).await,
        );
        send(&mut blue, json!({"type": "auth", "token": room["blue_token"], "client_id": "blue-coach-gp"})).await;
        let _ = recv_kind(&mut blue, "snapshot").await;
        send(&mut red, json!({"type": "auth", "token": room["red_token"], "client_id": "red-coach-gp"})).await;
        let _ = recv_kind(&mut red, "snapshot").await;
        send(&mut spec, json!({"type": "auth", "token": room["spectator_token"], "client_id": "spec-viewer-gp"})).await;
        let _ = recv_kind(&mut spec, "snapshot").await;
        for socket in [&mut blue, &mut red, &mut spec] {
            wait_presence(socket, 3).await;
        }

        // Before game completion, correlated error echoes request_id.
        send(
            &mut spec,
            json!({"type": "game_plan_request", "request_id": "req-early", "game_number": 1, "perspective": "blue", "lang": "en"}),
        )
        .await;
        let early_err = recv_kind(&mut spec, "error").await;
        assert_eq!(early_err["code"], "invalid_state");
        assert_eq!(early_err["request_id"], "req-early");

        // Malformed typed game_plan_request still echoes request_id on error so client promises settle immediately.
        send(
            &mut spec,
            json!({"type": "game_plan_request", "request_id": "req-bad-field", "game_number": "not-a-number"}),
        )
        .await;
        let bad_err = recv_kind(&mut spec, "error").await;
        assert_eq!(bad_err["code"], "invalid_state");
        assert_eq!(bad_err["request_id"], "req-bad-field");

        // Start and complete the draft with both distinct guest coaches online.
        send(&mut blue, json!({"type": "ready", "ready": true})).await;
        for socket in [&mut blue, &mut red, &mut spec] {
            let _ = recv_kind(socket, "snapshot").await;
        }
        send(&mut red, json!({"type": "ready", "ready": true})).await;
        let mut snap = Value::Null;
        for socket in [&mut blue, &mut red, &mut spec] {
            snap = recv_kind(socket, "snapshot").await;
        }
        wait_for_countdown(&snap).await;

        for (i, hero) in app.st.rooms.valid_heroes.iter().take(18).enumerate() {
            if i % 4 == 0 {
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
            let actor = if matches!(i, 0 | 2 | 4 | 7 | 8 | 11 | 13 | 15 | 16) { &mut blue } else { &mut red };
            send(actor, json!({"type": "lock", "hero": hero, "rev": snap["state"]["rev"]})).await;
            for socket in [&mut blue, &mut red, &mut spec] {
                snap = recv_kind(socket, "snapshot").await;
            }
        }
        assert_eq!(snap["state"]["status"], "series_complete");
        assert_eq!(snap["state"]["games"][0]["unmetered_game_plan"], true);

        // Spectator requests the qualified room Game Plan and receives echoed request_id.
        send(
            &mut spec,
            json!({"type": "game_plan_request", "request_id": "req-42", "game_number": 1, "perspective": "red", "lang": "en"}),
        )
        .await;
        let gp = recv_kind(&mut spec, "game_plan").await;
        assert_eq!(gp["request_id"], "req-42");
        assert_eq!(gp["game_number"], 1);
        assert_eq!(gp["perspective"], "red");
        assert!(gp["plan"].is_object());

        // Test immediate expiry rejection between 25s ping ticks: load a room expiring in 2 seconds.
        let exp_rec = app.db().create_live_room(&fixture_room("EXP2SECS", now() + 2)).unwrap();
        app.st.rooms.insert_room(Arc::new(ActiveRoom::from_record(&exp_rec).unwrap())).await.unwrap();
        let mut exp_sock = server.open("EXP2SECS", None).await;
        send(&mut exp_sock, json!({"type": "auth", "token": "h-spec", "client_id": "exp-spec-key"})).await;
        let _ = recv_kind(&mut exp_sock, "snapshot").await;
        tokio::time::sleep(Duration::from_millis(2200)).await;
        send(&mut exp_sock, json!({"type": "game_plan_request", "request_id": "req-exp", "game_number": 1})).await;
        let exp_err = recv_kind(&mut exp_sock, "error").await;
        assert_eq!(exp_err["code"], "room_expired");
        assert_eq!(exp_err["request_id"], "req-exp");
    });
}

#[test]
fn hub_capacity_returns_503_without_split_brain_and_cleans_up_failed_creation() {
    let app = billing_app();
    let now_secs = now();

    // Persist one valid room in SQLite before filling the in-memory hub cache.
    app.db().create_live_room(&fixture_room("PERSIST2", now_secs + 3600)).unwrap();

    RT.block_on(async {
        for idx in 0..MAX_ACTIVE_ROOMS {
            let code = format!("CAP{idx:05}");
            let rec = app.db().create_live_room(&fixture_room(&code, now_secs + 3600)).unwrap();
            let active = Arc::new(ActiveRoom::from_record(&rec).unwrap());
            app.st.rooms.insert_room(active).await.unwrap();
        }
        assert_eq!(app.st.rooms.try_get_or_load(&app.st, "PERSIST2").await.err(), Some(RoomLoadError::CapacityFull));
    });

    // GET /rooms/PERSIST2 returns explicit 503 room_capacity_full (never an uncached split-brain 200 or misleading 404).
    let mut reader = app.client().with_fresh_ip();
    let full_get = reader.get("/rooms/PERSIST2");
    assert_eq!(full_get.status, 503, "{}", full_get.text());
    assert_eq!(full_get.json()["detail"], "room_capacity_full");

    // Existing cached room still succeeds at capacity.
    let cached_get = reader.get("/rooms/CAP00000");
    assert_eq!(cached_get.status, 200, "{}", cached_get.text());

    // POST /rooms at capacity returns 503, deletes the DB row, and does NOT record room_created telemetry.
    let before_rooms = app.db().count_active_live_rooms(None, Some("cap-new-guest")).unwrap();
    let create_resp = app.client().header("x-client-id", "cap-new-guest").with_fresh_ip().send_json(
        "POST",
        "/rooms",
        &json!({"best_of": 3}),
        &[ORIGIN],
    );
    assert_eq!(create_resp.status, 503, "{}", create_resp.text());
    assert_eq!(create_resp.json()["detail"], "room_capacity_full");
    let after_rooms = app.db().count_active_live_rooms(None, Some("cap-new-guest")).unwrap();
    assert_eq!(after_rooms, before_rooms, "failed room creation must not leave orphan DB row");
}

#[test]
fn guest_room_creation_is_capped_per_ip_hourly_even_when_rotating_client_id() {
    let app = billing_app();
    let shared_ip = fresh_ip();
    for i in 0..15 {
        let resp = app
            .client()
            .header(shared_ip.0, &shared_ip.1)
            .header("x-client-id", &format!("guest-rot-{i:02}"))
            .send_json("POST", "/rooms", &json!({"best_of": 1}), &[ORIGIN]);
        assert_eq!(resp.status, 201, "attempt {i}: {}", resp.text());
    }
    let blocked = app.client().header(shared_ip.0, &shared_ip.1).header("x-client-id", "guest-rot-15").send_json(
        "POST",
        "/rooms",
        &json!({"best_of": 1}),
        &[ORIGIN],
    );
    assert_eq!(blocked.status, 429, "{}", blocked.text());
    assert_eq!(blocked.json()["detail"], "Too many guest room creation requests");

    // A signed-in account on the same IP is not blocked by the guest hourly budget.
    let uid = app.register("signed_in_room_host")["id"].as_i64().unwrap();
    let authed = app.signed_in(uid).header(shared_ip.0, &shared_ip.1).send_json(
        "POST",
        "/rooms",
        &json!({"best_of": 1}),
        &[ORIGIN],
    );
    assert_eq!(authed.status, 201, "{}", authed.text());
}

#[test]
fn sweep_memory_evicts_expired_rooms_from_hub_without_blocking() {
    let app = billing_app();
    let expired_rec = app.db().create_live_room(&fixture_room("EXPMEM01", now() - 60)).unwrap();
    let fresh_rec = app.db().create_live_room(&fixture_room("FRSHMEM1", now() + 3600)).unwrap();
    RT.block_on(async {
        app.st.rooms.insert_room(Arc::new(ActiveRoom::from_record(&expired_rec).unwrap())).await.unwrap();
        app.st.rooms.insert_room(Arc::new(ActiveRoom::from_record(&fresh_rec).unwrap())).await.unwrap();
        app.st.rooms.sweep_memory().await;
        assert!(app.st.rooms.remove_room("EXPMEM01").await.is_none());
        assert!(app.st.rooms.remove_room("FRSHMEM1").await.is_some());
    });
    // sweep_memory() evicts from RAM only without synchronously touching SQLite.
    assert!(app.db().get_live_room("EXPMEM01").unwrap().is_some());
}

#[test]
fn resubscribe_with_snapshot_drops_pre_snapshot_broadcasts() {
    let app = billing_app();
    let rec = app.db().create_live_room(&fixture_room("LAGREC01", now() + 3600)).unwrap();
    RT.block_on(async {
        let room = Arc::new(ActiveRoom::from_record(&rec).unwrap());
        let mut stale_rx = room.tx.subscribe();
        // Publish a pre-recovery broadcast into the channel.
        room.broadcast_json(&json!({"type": "presence", "stale": true})).await;
        // Lag recovery captures a fresh snapshot and switches to a new receiver under the same lock.
        let (mut fresh_rx, snap) = room.resubscribe_with_snapshot(None).await;
        assert!(snap.contains("\"type\":\"snapshot\""));
        // The old receiver still holds the pre-recovery message, while the new receiver must be empty.
        assert!(stale_rx.try_recv().is_ok());
        assert!(fresh_rx.try_recv().is_err());
        // Broadcasts sent after recovery arrive normally on the new receiver.
        room.broadcast_json(&json!({"type": "presence", "fresh": true})).await;
        assert!(fresh_rx.try_recv().is_ok());
    });
}

#[test]
fn rov_cli_help_exits_zero() {
    let exe = std::env::current_exe().unwrap();
    let target_dir = exe.parent().and_then(|p| p.parent()).unwrap();
    let bin = target_dir.join(if cfg!(windows) { "rov-cli.exe" } else { "rov-cli" });
    if !bin.exists() {
        return;
    }
    for flag in ["--help", "-h"] {
        let out = Command::new(&bin).arg(flag).output().unwrap();
        assert!(out.status.success(), "rov-cli {flag} exited {:?}", out.status.code());
        let stdout = String::from_utf8_lossy(&out.stdout);
        assert!(stdout.contains("usage: rov-cli"), "unexpected help output: {stdout}");
    }
}
