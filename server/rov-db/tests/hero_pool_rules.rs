//! Hero pool versions: every save gets a newer `updated_at`, whether it names the pool by id or by team name.

use std::sync::Arc;

use rov_db::{FixedTokens, Obj, TestClock, UserDatabase};

#[test]
fn saving_a_pool_by_name_twice_in_one_second_still_moves_its_version_forward() {
    let dir = std::env::temp_dir().join(format!("rov-db-hero-pool-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    // A clock that stands still: both saves happen in the same second.
    let clock = Arc::new(TestClock::new(1_800_000_000.0));
    let db = UserDatabase::with_sources(dir.join("app.db"), 100, clock, Arc::new(FixedTokens::default()));
    let user = db.register_user("pool_owner", "secret1234", None).unwrap().id;

    let version = |pool: &Obj| pool["updated_at"].as_i64().unwrap();
    let first = db.upsert_hero_pool(user, "personal", "Alpha", &Obj::new(), false, None, None).unwrap();
    let second = db.upsert_hero_pool(user, "personal", "alpha", &Obj::new(), false, None, None).unwrap();
    assert_eq!(first["id"], second["id"], "the same name (any case) is the same pool");
    assert!(version(&second) > version(&first), "{first:?} then {second:?}");
}
