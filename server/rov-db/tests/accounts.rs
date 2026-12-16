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
