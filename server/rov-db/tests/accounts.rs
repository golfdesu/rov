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
