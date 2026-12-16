//! SQLite layout: the indexes the hot queries need, checked by query plan (moved from
//! the old tests/test_perf_optimizations.py).

use std::sync::Arc;

use rov_db::{SystemClock, SystemTokens, UserDatabase};

fn plan(conn: &rusqlite::Connection, sql: &str) -> String {
    let mut stmt = conn.prepare(&format!("EXPLAIN QUERY PLAN {sql}")).unwrap();
    let rows = stmt.query_map([], |r| r.get::<_, String>("detail")).unwrap();
    rows.map(Result::unwrap).collect::<Vec<_>>().join(" | ")
}

#[test]
fn test_sqlite_indexes_and_query_plans() {
    let dir = std::env::temp_dir().join(format!("rov-db-indexes-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("perf_indexes.db");
    let db =
        UserDatabase::with_sources(&path, rov_db::MAX_USERS_DEFAULT, Arc::new(SystemClock), Arc::new(SystemTokens));
    db.register_user("index_probe", "secret-pass", None).unwrap(); // creates the schema
    let conn = rusqlite::Connection::open(&path).unwrap();
    let mut stmt = conn.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").unwrap();
    let indexes: Vec<String> = stmt.query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
    assert!(!indexes.iter().any(|i| i == "idx_hero_pools_owner"));
    for expected in [
        "idx_billing_orders_user_status",
        "idx_billing_orders_created",
        "idx_billing_passes_expires_at",
        "idx_daily_visits_user_date",
        "idx_users_created_at",
        "idx_pricing_survey_updated",
        "idx_team_invites_owner_tier_exp",
    ] {
        assert!(indexes.iter().any(|i| i == expected), "{expected}");
    }
    let orders = plan(&conn, "SELECT 1 FROM billing_orders WHERE user_id = 1 AND status = 'paid' LIMIT 1");
    assert!(orders.contains("USING INDEX") || orders.contains("USING COVERING INDEX"), "{orders}");
    let recent = plan(&conn, "SELECT id FROM billing_orders ORDER BY created_at DESC, id DESC LIMIT 50");
    assert!(!recent.contains("TEMP B-TREE"), "{recent}");
    drop(stmt);
    drop(conn);
    let _ = std::fs::remove_dir_all(&dir);
}
