//! UserDatabase scenarios against the Python backend (fixture written by
//! `scripts/rust_parity/dump_db_scenarios.py`): every return value or error, then sqlite_master and every table.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

use rov_db::{AuthUser, FixedTokens, TestClock, UserDatabase, dispatch};
use rusqlite::types::ValueRef;
use serde_json::{Map, Value, json};

fn repo() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}

/// Strict JSON comparison: an integer never equals a float (SQLite storage classes must match).
fn diff(e: &Value, a: &Value, path: &str, out: &mut Vec<String>) {
    match (e, a) {
        (Value::Object(x), Value::Object(y)) => {
            let (kx, ky): (Vec<_>, Vec<_>) = (x.keys().collect(), y.keys().collect());
            if kx != ky {
                out.push(format!("{path}: keys {kx:?} != {ky:?}"));
                return;
            }
            for (k, v) in x {
                diff(v, &y[k], &format!("{path}.{k}"), out);
            }
        }
        (Value::Array(x), Value::Array(y)) => {
            if x.len() != y.len() {
                out.push(format!("{path}: len {} != {}", x.len(), y.len()));
            }
            for (i, (p, q)) in x.iter().zip(y).enumerate() {
                diff(p, q, &format!("{path}[{i}]"), out);
            }
        }
        _ if e != a => out.push(format!("{path}: {e} != {a}")),
        _ => {}
    }
}

fn dump_db(path: &std::path::Path) -> Value {
    let conn = rusqlite::Connection::open(path).unwrap();
    let mut stmt = conn.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name").unwrap();
    let master: Vec<(String, String, String, Option<String>)> = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    let mut tables = Map::new();
    for (kind, name, _, _) in &master {
        if kind != "table" || name.starts_with("sqlite_") {
            continue;
        }
        let mut stmt = conn.prepare(&format!("SELECT * FROM {name} ORDER BY rowid")).unwrap();
        let cols: Vec<String> = stmt.column_names().map(|c| c.to_string()).collect();
        let rows: Vec<Value> = stmt
            .query_map([], |r| {
                let mut m = Map::new();
                for (i, c) in cols.iter().enumerate() {
                    let v = match r.get_ref(i)? {
                        ValueRef::Null => Value::Null,
                        ValueRef::Integer(n) => json!(n),
                        ValueRef::Real(f) => json!(f),
                        ValueRef::Text(t) => json!(String::from_utf8_lossy(t)),
                        ValueRef::Blob(b) => json!({"$bytes": hex_lower(b)}),
                    };
                    m.insert(c.clone(), v);
                }
                Ok(Value::Object(m))
            })
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        tables.insert(name.clone(), Value::Array(rows));
    }
    let master: Vec<Value> =
        master.into_iter().map(|(t, n, tb, s)| json!({"type": t, "name": n, "tbl_name": tb, "sql": s})).collect();
    json!({"master": master, "tables": tables})
}

fn hex_lower(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// `RecordedDraftGameSchema.model_validate(game).model_dump()` for valid games: schema field order and defaults,
/// unknown fields dropped. The full schema (validation included) belongs to rov-server.
fn recorded_game_dump(game: &Value) -> Result<Value, String> {
    let g = game.as_object().ok_or("game must be an object")?;
    let fields: [(&str, Value); 23] = [
        ("id", Value::Null),
        ("gameNumber", json!(1)),
        ("timestamp", Value::Null),
        ("seriesName", json!("")),
        ("seriesId", Value::Null),
        ("seriesTitle", Value::Null),
        ("gameName", Value::Null),
        ("gameNameShared", json!(false)),
        ("teamNamesShared", json!(false)),
        ("tournament", Value::Null),
        ("blueTeamName", Value::Null),
        ("redTeamName", Value::Null),
        ("blueSideTeam", json!("A")),
        ("blueBans", json!([])),
        ("redBans", json!([])),
        ("bluePicks", json!([])),
        ("redPicks", json!([])),
        ("pickLanes", json!({})),
        ("shownLanes", Value::Null),
        ("globalBans", Value::Null),
        ("blueWinRate", json!(50.0)),
        ("winner", Value::Null),
        ("locked", json!(false)),
    ];
    let mut out = Map::new();
    for (k, default) in fields {
        let mut v = g.get(k).cloned().unwrap_or(default);
        if k == "blueWinRate" {
            v = json!(v.as_f64().unwrap_or(50.0));
        }
        if k == "tournament" && v.is_object() {
            v = json!({"id": v["id"], "name": v["name"]});
        }
        out.insert(k.to_string(), v);
    }
    Ok(Value::Object(out))
}

#[test]
fn db_scenarios_match_python() {
    let raw = std::fs::read_to_string(repo().join("tests/fixtures/rust_parity/db_scenarios.json")).unwrap();
    let fx: Value = serde_json::from_str(&raw).unwrap();
    let t0 = fx["t0"].as_f64().unwrap();
    let tmp = std::env::temp_dir().join(format!("rov-db-scenarios-{}", std::process::id()));
    let mut failures = Vec::new();
    let mut actual = Vec::new();
    for (si, sc) in fx["scenarios"].as_array().unwrap().iter().enumerate() {
        let name = sc["name"].as_str().unwrap();
        let path = tmp.join(format!("{si}-{name}.db"));
        let _ = std::fs::remove_file(&path);
        let clock = Arc::new(TestClock::new(t0));
        let max_users = sc.get("max_users").and_then(Value::as_i64).unwrap_or(rov_db::MAX_USERS_DEFAULT);
        let mut db = UserDatabase::with_sources(&path, max_users, clock.clone(), Arc::new(FixedTokens::default()));
        db.game_normalizer = Some(Arc::new(recorded_game_dump));
        let mut users: HashMap<i64, AuthUser> = HashMap::new();
        let mut saved: HashMap<String, Value> = HashMap::new();
        let mut results = Vec::new();
        for step in sc["steps"].as_array().unwrap() {
            if let Some(t) = step.get("clock") {
                clock.set(t.as_f64().unwrap());
                continue;
            }
            let method = step["call"].as_str().unwrap();
            let args = step["args"].as_object().unwrap();
            let out = dispatch::call(&db, method, args, &users, &saved);
            let out = match out {
                Ok((v, user)) => {
                    if let Some(u) = user {
                        users.insert(u.id, u);
                    }
                    if let Some(s) = step.get("save").and_then(Value::as_str) {
                        saved.insert(s.to_string(), v.clone());
                    }
                    v
                }
                Err(e) => dispatch::error_json(&e),
            };
            results.push(out);
        }
        db.close();
        drop(db);
        let dump = dump_db(&path);
        diff(&sc["results"], &json!(results), &format!("{name}.results"), &mut failures);
        diff(&sc["dump"], &dump, &format!("{name}.dump"), &mut failures);
        actual.push(json!({"results": results, "dump": dump}));
    }
    // For an intended change: write what Rust produced, merge it into the fixture, then review the diff.
    if let Ok(out) = std::env::var("DB_SCENARIOS_ACTUAL") {
        std::fs::write(out, serde_json::to_string(&actual).unwrap()).unwrap();
    }
    let _ = std::fs::remove_dir_all(&tmp);
    eprintln!("mismatches={}", failures.len());
    for f in failures.iter().take(40) {
        eprintln!("{f}");
    }
    assert!(failures.is_empty());
}
