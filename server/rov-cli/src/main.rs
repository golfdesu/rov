//! `rov-cli`: offline commands for scripts and tests.
//!
//! `rov-cli db <db_path>` reads JSON lines `{"method": "<UserDatabase method>", "args": {...}}` on stdin and
//! writes one JSON line per call: `{"ok": <result>}` or `{"error": {...}}` (the Python exception's name and
//! message). Method names and keyword arguments are the Python `UserDatabase` ones; a user argument is
//! `{"$user": <id>}`. The Python test harness keeps one such process per test database.

use std::collections::HashMap;
use std::io::{BufRead, Write};

use rov_db::{UserDatabase, dispatch};
use serde_json::{Map, Value, json};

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

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.iter().map(String::as_str).collect::<Vec<_>>().as_slice() {
        ["db", path] => db_loop(path),
        _ => {
            eprintln!("usage: rov-cli db <db_path>   (JSON lines on stdin)");
            std::process::exit(2);
        }
    }
}
