//! `rov-cli`: offline commands for scripts and tests.
//!
//! `rov-cli subscription ...`: support tool for passes and PromptPay orders (see subscription.rs).
//!
//! `rov-cli restore-games list <username>` / `rov-cli restore-games restore <username> <row id>...`: list or
//! restore the games an account lost in the last 30 days. The username is the account whose
//! history it is; for team history, the team owner. The database is ROV_DB_PATH (default `data/rov_app.db`).
//!
//! `rov-cli backup <db_path> <dir>`: an online, consistent copy of the database (`VACUUM INTO` from a read-only
//! connection) written next to it as `<dir>/rov_app.db.bak-<time>-<pid>`, checked with `PRAGMA integrity_check`;
//! prints the copy's path. A failed copy is removed. The release backup step runs it inside the app container.
//!
//! `rov-cli db <db_path>` reads JSON lines `{"method": "<UserDatabase method>", "args": {...}}` on stdin and
//! writes one JSON line per call: `{"ok": <result>}` or `{"error": {...}}` (the Python exception's name and
//! message). Method names and keyword arguments are the Python `UserDatabase` ones; a user argument is
//! `{"$user": <id>}`. The Python test harness keeps one such process per test database.

mod combat;
mod subscription;

use std::collections::HashMap;
use std::io::{BufRead, Write};

use rov_db::{UserDatabase, dispatch};
use serde_json::{Map, Value, json};

fn backup(db_path: &str, dir: &str) -> i32 {
    let stamp = chrono::Utc::now().format("%Y%m%d%H%M%S");
    let target = std::path::Path::new(dir).join(format!("rov_app.db.bak-{stamp}-{}", std::process::id()));
    let copy = || -> rusqlite::Result<String> {
        let flags = rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_URI;
        let source = rusqlite::Connection::open_with_flags(db_path, flags)?;
        source.busy_timeout(std::time::Duration::from_secs(30))?;
        source.execute("VACUUM INTO ?1", [target.to_string_lossy()])?;
        rusqlite::Connection::open(&target)?.query_row("PRAGMA integrity_check", [], |r| r.get(0))
    };
    match copy() {
        Ok(check) if check == "ok" => {
            println!("{}", target.display());
            0
        }
        outcome => {
            let _ = std::fs::remove_file(&target);
            match outcome {
                Ok(check) => eprintln!("Backup integrity check failed: {check}"),
                Err(e) => eprintln!("Backup failed: {e}"),
            }
            1
        }
    }
}

fn user_ids(v: &Value, out: &mut Vec<i64>) {
    match v {
        Value::Object(m) => {
            if let Some(id) = m.get("$user").and_then(Value::as_i64) {
                out.push(id);
            }
            m.values().for_each(|x| user_ids(x, out));
        }
        Value::Array(a) => a.iter().for_each(|x| user_ids(x, out)),
        _ => {}
    }
}

fn call(db: &UserDatabase, line: &str) -> Value {
    let req: Value = match serde_json::from_str(line) {
        Ok(v) => v,
        Err(e) => return json!({"error": {"error": "BadRequest", "msg": e.to_string()}}),
    };
    let method = req["method"].as_str().unwrap_or_default();
    let args = req["args"].as_object().cloned().unwrap_or_else(Map::new);
    let mut ids = Vec::new();
    user_ids(&Value::Object(args.clone()), &mut ids);
    let mut users = HashMap::new();
    for id in ids {
        match db.get_user_by_id(id) {
            Ok(Some(u)) => {
                users.insert(id, u);
            }
            Ok(None) => return json!({"error": {"error": "LookupError", "msg": format!("no user {id}")}}),
            Err(e) => return json!({"error": dispatch::error_json(&e)}),
        }
    }
    let saved = HashMap::new();
    let result =
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| dispatch::call(db, method, &args, &users, &saved)));
    match result {
        Ok(Ok((v, _))) => json!({"ok": v}),
        Ok(Err(e)) => json!({"error": dispatch::error_json(&e)}),
        Err(_) => json!({"error": {"error": "NotImplemented", "msg": format!("rov-cli db has no method {method}")}}),
    }
}

fn db_loop(path: &str) {
    // A method rov-cli cannot call (or bad arguments) becomes an error reply, not a panic message.
    std::panic::set_hook(Box::new(|_| {}));
    let db = UserDatabase::new(std::path::Path::new(path));
    let stdin = std::io::stdin();
    let mut out = std::io::stdout().lock();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let reply = call(&db, &line);
        if writeln!(out, "{reply}").and_then(|_| out.flush()).is_err() {
            break;
        }
    }
}

fn db_path() -> std::path::PathBuf {
    match std::env::var("ROV_DB_PATH") {
        Ok(p) if !p.trim().is_empty() => p.trim().into(),
        _ => std::env::var("ROV_BASE_DIR").map(std::path::PathBuf::from).unwrap_or_default().join("data/rov_app.db"),
    }
}

fn restore_games(action: &str, username: &str, ids: &[String]) -> i32 {
    let path = db_path();
    if !path.exists() {
        eprintln!("Database not found; check ROV_DB_PATH.");
        return 1;
    }
    let db = UserDatabase::new(&path);
    if action == "list" {
        let rows = match db.list_deleted_games(username) {
            Ok(rows) => rows,
            Err(e) => {
                eprintln!("{e}");
                return 1;
            }
        };
        for row in rows {
            let ms = row.get("deleted_at").and_then(Value::as_i64).unwrap_or(0);
            let when =
                chrono::DateTime::from_timestamp_millis(ms).unwrap_or_default().with_timezone(&rov_db::thailand_tz());
            let text = |k: &str| row.get(k).and_then(Value::as_str).unwrap_or("").to_string();
            let restored = row.get("restored_at").is_some_and(|v| !v.is_null() && v != &json!(0));
            println!(
                "{:>6}  {}  {:<8} {:<13} {}{}",
                row.get("id").and_then(Value::as_i64).unwrap_or(0),
                when.format("%Y-%m-%d %H:%M"),
                text("scope"),
                text("cause"),
                text("label"),
                if restored { " (restored)" } else { "" }
            );
        }
        return 0;
    }
    let Ok(ids) = ids.iter().map(|s| s.parse::<i64>()).collect::<Result<Vec<_>, _>>() else {
        eprintln!("rov-cli restore-games: row ids must be integers");
        return 2;
    };
    if ids.is_empty() {
        eprintln!("rov-cli restore-games: restore needs at least one row id from `list`");
        return 2;
    }
    match db.restore_deleted_games(username, &ids) {
        Ok(restored) => {
            println!("Restored {} game(s):", restored.len());
            for id in restored {
                println!("  {id}");
            }
            0
        }
        Err(e @ (rov_db::DbError::Lookup(_) | rov_db::DbError::Value(_))) => {
            eprintln!("Nothing restored: {e}");
            1
        }
        Err(e) => {
            eprintln!("{e}");
            1
        }
    }
}

const USAGE: &str = "usage: rov-cli db <db_path>   (JSON lines on stdin)
       rov-cli backup <db_path> <dir>   (checked online copy; prints its path)
       rov-cli combat   (combat engine, JSON lines on stdin; data from ROV_BASE_DIR or the current folder)
       rov-cli restore-games list <username>
       rov-cli restore-games restore <username> <row id> [<row id> ...]
       rov-cli subscription inspect|orders|grant|revoke|reconcile-order ...   (see `rov-cli subscription`)";

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let code = match args.iter().map(String::as_str).collect::<Vec<_>>().as_slice() {
        ["db", path] => {
            db_loop(path);
            0
        }
        ["backup", db_path, dir] => backup(db_path, dir),
        ["restore-games", action @ ("list" | "restore"), username, ..] => restore_games(action, username, &args[3..]),
        ["subscription", ..] => subscription::main(&args[1..]),
        ["combat"] => combat::main(),
        ["--help" | "-h"] => {
            println!("{USAGE}");
            0
        }
        _ => {
            eprintln!("{USAGE}");
            2
        }
    };
    std::process::exit(code);
}
