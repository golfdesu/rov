use std::sync::Arc;

use rov_db::{
    FixedTokens, LiveRoomRecord, NewLiveRoom, TestClock, UserDatabase, hash_room_token, is_room_code_conflict,
};

const NOW: i64 = 1_800_000_000;

fn database(name: &str) -> (UserDatabase, Arc<TestClock>) {
    let dir = std::env::temp_dir().join(format!("rov-db-live-rooms-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let clock = Arc::new(TestClock::new(NOW as f64));
    let db = UserDatabase::with_sources(
        dir.join("app.db"),
        rov_db::MAX_USERS_DEFAULT,
        clock.clone(),
        Arc::new(FixedTokens::default()),
    );
    (db, clock)
}

fn room(code: &str, user_id: Option<i64>, client_id: Option<&str>, status: &str, expires_at: i64) -> NewLiveRoom {
    NewLiveRoom {
        room_code: code.to_string(),
        host_user_id: user_id,
        host_client_id: client_id.map(String::from),
        is_paid: user_id.is_some(),
        host_token_hash: hash_room_token("host-token"),
        blue_token_hash: hash_room_token("blue-token"),
        red_token_hash: hash_room_token("red-token"),
        spectator_token_hash: hash_room_token("spectator-token"),
        config_json: r#"{"best_of":3}"#.to_string(),
        state_json: r#"{"rev":1}"#.to_string(),
        status: status.to_string(),
        expires_at,
    }
}

#[test]
fn room_token_hash_is_stable_lowercase_sha256() {
    let digest = hash_room_token("abc");
    assert_eq!(digest.len(), 64);
    assert!(digest.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)));
    assert_eq!(digest, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    assert_eq!(digest, hash_room_token("abc"));
    assert_ne!(digest, hash_room_token("ABC"));
}

#[test]
fn create_read_and_update_room_preserve_metadata() {
    let (db, clock) = database("roundtrip");
    let user_id = db.register_user("room_host", "secret1234", None).unwrap().id;
    let new = room("ABCD2345", Some(user_id), None, "lobby", NOW + 3600);
    assert_eq!(db.get_live_room(&new.room_code).unwrap(), None);
    let created = db.create_live_room(&new).unwrap();
    assert_eq!(
        created,
        LiveRoomRecord {
            room_code: new.room_code.clone(),
            host_user_id: new.host_user_id,
            host_client_id: new.host_client_id,
            is_paid: true,
            host_token_hash: new.host_token_hash,
            blue_token_hash: new.blue_token_hash,
            red_token_hash: new.red_token_hash,
            spectator_token_hash: new.spectator_token_hash,
            config_json: new.config_json,
            state_json: new.state_json,
            status: new.status,
            created_at: NOW,
            updated_at: NOW,
            expires_at: new.expires_at,
        }
    );
    assert_eq!(db.get_live_room(&new.room_code).unwrap(), Some(created.clone()));
    assert_eq!(db.get_live_room("MISSING1").unwrap(), None);

    clock.set((NOW + 30) as f64);
    let state_json = r#"{"rev":2,"status":"drafting"}"#;
    assert!(db.update_live_room_state(&new.room_code, state_json, "drafting").unwrap());
    assert_eq!(
        db.get_live_room(&new.room_code).unwrap(),
        Some(LiveRoomRecord {
            state_json: state_json.to_string(),
            status: "drafting".to_string(),
            updated_at: NOW + 30,
            ..created
        })
    );
    assert!(!db.update_live_room_state("MISSING1", state_json, "drafting").unwrap());
}

#[test]
fn active_room_counts_are_scoped_to_host_and_exclude_finished_or_expired() {
    let (db, clock) = database("counts");
    let user = db.register_user("room_host", "secret1234", None).unwrap().id;
    let other = db.register_user("other_host", "secret1234", None).unwrap().id;
    let guest = "guest-client";
    for (code, owner, client, status, expiry) in [
        ("USER0001", Some(user), None, "lobby", NOW + 10),
        ("USER0002", Some(user), Some(guest), "drafting", NOW + 100),
        ("USER0003", Some(user), None, "series_complete", NOW + 100),
        ("USER0004", Some(user), None, "drafting", NOW),
        ("USER0005", Some(user), None, "paused", NOW - 1),
        ("OTHER001", Some(other), None, "lobby", NOW + 100),
        ("GUEST001", None, Some(guest), "game_complete", NOW + 10),
        ("GUEST002", None, Some(guest), "lobby", NOW + 100),
        ("GUEST003", None, Some(guest), "series_complete", NOW + 100),
        ("GUEST004", None, Some(guest), "lobby", NOW),
        ("GUEST005", None, Some(guest), "drafting", NOW - 1),
        ("GUEST006", None, Some("another-guest"), "lobby", NOW + 100),
    ] {
        db.create_live_room(&room(code, owner, client, status, expiry)).unwrap();
    }
    assert_eq!(db.count_active_live_rooms(Some(user), None).unwrap(), 2);
    assert_eq!(db.count_active_live_rooms(Some(other), Some(guest)).unwrap(), 1);
    assert_eq!(db.count_active_live_rooms(None, Some(guest)).unwrap(), 2);
    assert_eq!(db.count_active_live_rooms(None, Some("another-guest")).unwrap(), 1);
    assert_eq!(db.count_active_live_rooms(None, Some("missing")).unwrap(), 0);
    assert_eq!(db.count_active_live_rooms(None, Some("")).unwrap(), 0);
    assert_eq!(db.count_active_live_rooms(None, None).unwrap(), 0);
    clock.set((NOW + 10) as f64);
    assert_eq!(db.count_active_live_rooms(Some(user), None).unwrap(), 1);
    assert_eq!(db.count_active_live_rooms(None, Some(guest)).unwrap(), 1);
}

#[test]
fn purge_removes_only_expired_rooms_and_returns_deleted_count() {
    let (db, clock) = database("purge");
    for (code, status, expiry) in [
        ("EXPIRED1", "drafting", NOW - 1),
        ("EXPIRED2", "series_complete", NOW),
        ("ACTIVE01", "lobby", NOW + 1),
        ("FINISHED", "series_complete", NOW + 100),
    ] {
        db.create_live_room(&room(code, None, Some("guest-client"), status, expiry)).unwrap();
    }
    assert_eq!(db.purge_expired_live_rooms().unwrap(), 2);
    for code in ["EXPIRED1", "EXPIRED2"] {
        assert!(db.get_live_room(code).unwrap().is_none());
    }
    for code in ["ACTIVE01", "FINISHED"] {
        assert!(db.get_live_room(code).unwrap().is_some());
    }
    assert_eq!(db.purge_expired_live_rooms().unwrap(), 0);
    clock.set((NOW + 1) as f64);
    assert_eq!(db.purge_expired_live_rooms().unwrap(), 1);
    assert!(db.get_live_room("ACTIVE01").unwrap().is_none());
    assert!(db.get_live_room("FINISHED").unwrap().is_some());
}

#[test]
fn config_and_state_update_are_atomic_and_bump_timestamp() {
    let (db, clock) = database("config-and-state");
    let created = db.create_live_room(&room("CONFIG01", None, Some("guest-client"), "lobby", NOW + 100)).unwrap();
    clock.set((NOW + 10) as f64);
    let config = r#"{"best_of":1,"timer_seconds":null}"#;
    let state = r#"{"rev":2,"status":"drafting"}"#;
    assert!(db.update_live_room_config_and_state("CONFIG01", config, state, "drafting").unwrap());
    assert_eq!(
        db.get_live_room("CONFIG01").unwrap(),
        Some(LiveRoomRecord {
            config_json: config.into(),
            state_json: state.into(),
            status: "drafting".into(),
            updated_at: NOW + 10,
            ..created
        })
    );
    assert!(!db.update_live_room_config_and_state("MISSING1", config, state, "drafting").unwrap());
}

#[test]
fn duplicate_room_code_is_reported_as_a_code_conflict() {
    let (db, _) = database("code-conflict");
    db.create_live_room(&room("TAKEN234", None, Some("first-guest"), "lobby", NOW + 3600)).unwrap();

    let err = db
        .create_live_room_if_under_limit(&room("TAKEN234", None, Some("second-guest"), "lobby", NOW + 3600), Some(1))
        .unwrap_err();
    assert!(is_room_code_conflict(&err), "{err:?}");
    // The per-host limit is still a normal `None`, never a conflict.
    let limited = db
        .create_live_room_if_under_limit(&room("OTHER234", None, Some("first-guest"), "lobby", NOW + 3600), Some(1))
        .unwrap();
    assert!(limited.is_none());
    assert!(!is_room_code_conflict(&rov_db::DbError::Runtime("live_rooms.room_code".into())));
}
