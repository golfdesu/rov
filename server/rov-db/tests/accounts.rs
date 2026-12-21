//! Account rules that need a small user cap (`test_security.py`).

use std::sync::Arc;

use rov_db::{DbError, SystemClock, SystemTokens, UserDatabase};
use serde_json::json;

/// Abandoned accounts (older than the session lifetime, no live session, nothing saved) make room when the site
/// is full; active or recent accounts never do.
#[test]
fn stale_unused_account_is_pruned_at_max_users() {
    let dir = std::env::temp_dir().join(format!("rov-db-prune-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("prune.db");
    let db = UserDatabase::with_sources(&path, 2, Arc::new(SystemClock), Arc::new(SystemTokens));
    let old = db.register_user("oldbot", "password123", None).unwrap();
    let active = db.register_user("keeper", "password123", None).unwrap();
    let state = json!({"bluePicks": ["Tulen"]}).as_object().unwrap().clone();
    db.save_user_draft_state(active.id, &state, db.now(), &Default::default()).unwrap();
    let conn = rusqlite::Connection::open(&path).unwrap();
    let old_ts = db.now() - rov_db::SESSION_TTL_SECONDS - 3600;
    conn.execute("UPDATE users SET created_at = ? WHERE id = ?", (old_ts, old.id)).unwrap();
    drop(conn);

    assert_eq!(db.register_user("newplayer", "password123", None).unwrap().username, "newplayer");
    assert_eq!(db.get_user_draft_state(active.id).unwrap(), Some(state));
    assert!(matches!(db.register_user("overflow", "password123", None), Err(DbError::Runtime(_))));
    let _ = std::fs::remove_dir_all(&dir);
}

/// Three free display-name changes, then one every 14 days; the wait counts from the last change.
#[test]
fn display_name_cooldown_opens_exactly_14_days_after_the_last_free_change() {
    use rov_db::{DISPLAY_NAME_COOLDOWN_SECONDS as COOLDOWN, FixedTokens, TestClock};
    let dir = std::env::temp_dir().join(format!("rov-db-cooldown-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let start = 1_800_000_000;
    let clock = Arc::new(TestClock::new(start as f64));
    let db = UserDatabase::with_sources(dir.join("app.db"), 100, clock.clone(), Arc::new(FixedTokens::default()));
    let user = db.register_user("profile_cooldown", "password123", None).unwrap();
    let mut current = user.clone();
    for name in ["First name", "Second name", "Third name"] {
        current = db.update_display_name(&current, name).unwrap().unwrap();
    }
    let unlock = start + COOLDOWN;
    assert_eq!(current.display_name_next_change_at(), Some(unlock));
    // The same name again is not a change.
    assert_eq!(db.update_display_name(&current, "Third name").unwrap().unwrap().display_name_change_count, 3);

    clock.set((unlock - 1) as f64);
    match db.update_display_name(&current, "Too early") {
        Err(DbError::DisplayNameCooldown { available_at, retry_after }) => {
            assert_eq!((available_at, retry_after), (unlock, 1))
        }
        other => panic!("expected the cooldown, got {other:?}"),
    }
    clock.set(unlock as f64);
    let changed = db.update_display_name(&current, "New name after two weeks").unwrap().unwrap();
    assert_eq!(changed.display_name_next_change_at(), Some(unlock + COOLDOWN));
    assert!(matches!(db.update_display_name(&changed, "Another"), Err(DbError::DisplayNameCooldown { .. })));
    let _ = std::fs::remove_dir_all(&dir);
}

/// First username change succeeds immediately, no-op does not consume cooldown, duplicate fails,
/// and subsequent changes require a full 30-day cooldown.
#[test]
fn username_cooldown_enforces_30_days_and_uniqueness() {
    use rov_db::{FixedTokens, TestClock, USERNAME_COOLDOWN_SECONDS as COOLDOWN};
    let dir = std::env::temp_dir().join(format!("rov-db-username-cooldown-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let start = 1_800_000_000;
    let clock = Arc::new(TestClock::new(start as f64));
    let db = UserDatabase::with_sources(dir.join("app.db"), 100, clock.clone(), Arc::new(FixedTokens::default()));
    let other = db.register_user("taken_name", "password123", None).unwrap();
    assert_eq!(other.username, "taken_name");
    let user = db.register_user("original_name", "password123", None).unwrap();
    assert_eq!(user.username_next_change_at(), None);

    // No-op rename (case-insensitive) does not trigger cooldown.
    let noop = db.update_username(&user, "ORIGINAL_NAME").unwrap().unwrap();
    assert_eq!(noop.username, "original_name");
    assert_eq!(noop.username_next_change_at(), None);

    // Invalid format fails.
    assert!(matches!(db.update_username(&user, "ab"), Err(DbError::Value(_))));
    assert!(matches!(db.update_username(&user, "bad name!"), Err(DbError::Value(_))));

    // Duplicate name fails without consuming cooldown.
    assert!(matches!(db.update_username(&user, "taken_name"), Err(DbError::Value(_))));

    // Valid first rename succeeds and starts the 30-day cooldown.
    let renamed = db.update_username(&user, "Coach.Pro_01").unwrap().unwrap();
    let unlock = start + COOLDOWN;
    assert_eq!(renamed.username, "coach.pro_01");
    assert_eq!(renamed.username_next_change_at(), Some(unlock));
    assert_eq!(db.get_user_by_id(user.id).unwrap().unwrap().username, "coach.pro_01");

    // Too early by 1 second.
    clock.set((unlock - 1) as f64);
    match db.update_username(&renamed, "too_early") {
        Err(DbError::UsernameCooldown { available_at, retry_after }) => {
            assert_eq!((available_at, retry_after), (unlock, 1));
        }
        other => panic!("expected username cooldown, got {other:?}"),
    }

    // Exactly 30 days later succeeds.
    clock.set(unlock as f64);
    let again = db.update_username(&renamed, "after_30_days").unwrap().unwrap();
    assert_eq!(again.username, "after_30_days");
    assert_eq!(again.username_next_change_at(), Some(unlock + COOLDOWN));
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn appearance_persists_normalizes_resets_and_migrates_legacy_users_table() {
    let dir = std::env::temp_dir().join(format!("rov-db-appearance-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("legacy.db");
    // Simulate a legacy users table before theme / name_frame_color existed.
    let conn = rusqlite::Connection::open(&path).unwrap();
    conn.execute_batch(
        "CREATE TABLE users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT NOT NULL UNIQUE,
            display_name TEXT NOT NULL,
            password_hash TEXT NOT NULL,
            created_at INTEGER NOT NULL
        );
        INSERT INTO users (username, display_name, password_hash, created_at)
        VALUES ('legacy_player', 'Legacy', 'x', 1700000000);",
    )
    .unwrap();
    drop(conn);

    let db = UserDatabase::with_sources(&path, 100, Arc::new(SystemClock), Arc::new(SystemTokens));
    let legacy = db.get_user_by_id(1).unwrap().unwrap();
    assert_eq!(legacy.theme, "violet");
    assert_eq!(legacy.name_frame_color, None);

    // Invalid theme / hex rejected without mutating DB.
    assert!(matches!(db.update_appearance(&legacy, Some("neon"), None), Err(DbError::Value(_))));
    assert!(matches!(db.update_appearance(&legacy, None, Some(Some("#12345"))), Err(DbError::Value(_))));
    assert!(matches!(db.update_appearance(&legacy, None, Some(Some("f5c451"))), Err(DbError::Value(_))));
    assert!(matches!(db.update_appearance(&legacy, None, Some(Some("#zzzzzz"))), Err(DbError::Value(_))));

    // Update theme only.
    let themed = db.update_appearance(&legacy, Some("crimson"), None).unwrap().unwrap();
    assert_eq!(themed.theme, "crimson");
    assert_eq!(themed.name_frame_color, None);

    // Update custom hex (with whitespace + uppercase) -> normalized lowercase, theme preserved.
    let framed = db.update_appearance(&themed, None, Some(Some("  #3B9EFF "))).unwrap().unwrap();
    assert_eq!(framed.theme, "crimson");
    assert_eq!(framed.name_frame_color.as_deref(), Some("#3b9eff"));

    // Read fresh by id.
    let reloaded = db.get_user_by_id(legacy.id).unwrap().unwrap();
    assert_eq!(reloaded.theme, "crimson");
    assert_eq!(reloaded.name_frame_color.as_deref(), Some("#3b9eff"));

    // Reset frame color back to None; theme preserved.
    let reset = db.update_appearance(&reloaded, None, Some(None)).unwrap().unwrap();
    assert_eq!(reset.theme, "crimson");
    assert_eq!(reset.name_frame_color, None);

    let _ = std::fs::remove_dir_all(&dir);
}
