//! Maps a scenario step (Python method name + keyword arguments) to the Rust call and its JSON result.

use std::collections::HashMap;

use rov_db::{AuthUser, DbError, DbResult, UserDatabase};
use serde_json::{Map, Value, json};

pub type Out = DbResult<(Value, Option<AuthUser>)>;

pub fn user_json(u: &AuthUser) -> Value {
    json!({
        "id": u.id, "username": u.username, "display_name": u.display_name, "created_at": u.created_at,
        "email": u.email, "auth_provider": u.auth_provider, "display_name_is_custom": u.display_name_is_custom,
        "display_name_change_count": u.display_name_change_count,
        "display_name_changed_at": u.display_name_changed_at, "display_label": u.display_label(),
        "changes_remaining": u.display_name_changes_remaining(), "next_change_at": u.display_name_next_change_at(),
    })
}

pub fn error_json(e: &DbError) -> Value {
    match e {
        DbError::Value(m) => json!({"error": "ValueError", "msg": m}),
        DbError::Runtime(m) => json!({"error": "RuntimeError", "msg": m}),
        DbError::DisplayNameCooldown { available_at, retry_after } => json!({
            "error": "DisplayNameCooldownError", "msg": e.to_string(),
            "available_at": available_at, "retry_after": retry_after,
        }),
        DbError::DraftStateConflict(cur) => {
            json!({"error": "DraftStateConflict", "msg": e.to_string(), "current": cur})
        }
        DbError::RankedPoolConflict(cur) => {
            json!({"error": "RankedPoolConflict", "msg": e.to_string(), "current": cur})
        }
        DbError::Sqlite(err) => json!({"error": "sqlite", "msg": err.to_string()}),
    }
}

struct Args<'a> {
    m: &'a Map<String, Value>,
    users: &'a HashMap<i64, AuthUser>,
    saved: &'a HashMap<String, Value>,
}

impl Args<'_> {
    fn get(&self, k: &str) -> Option<Value> {
        let v = self.m.get(k)?;
        if let Some(name) = v.get("$var").and_then(Value::as_str) {
            return self.saved.get(name).cloned();
        }
        Some(v.clone())
    }

    fn s(&self, k: &str) -> String {
        self.get(k).and_then(|v| v.as_str().map(String::from)).unwrap_or_default()
    }

    fn os(&self, k: &str) -> Option<String> {
        self.get(k).and_then(|v| v.as_str().map(String::from))
    }

    fn i(&self, k: &str) -> i64 {
        self.get(k).and_then(|v| v.as_i64()).unwrap()
    }

    fn oi(&self, k: &str) -> Option<i64> {
        self.get(k).and_then(|v| v.as_i64())
    }

    fn b(&self, k: &str) -> bool {
        self.get(k).and_then(|v| v.as_bool()).unwrap_or(false)
    }

    fn user(&self, k: &str) -> AuthUser {
        let id = self.m[k]["$user"].as_i64().unwrap();
        self.users[&id].clone()
    }
}

fn user_out(u: AuthUser) -> Out {
    Ok((user_json(&u), Some(u)))
}

fn opt_user_out(u: Option<AuthUser>) -> Out {
    match u {
        Some(u) => user_out(u),
        None => Ok((Value::Null, None)),
    }
}

fn plain(v: impl serde::Serialize) -> Out {
    Ok((serde_json::to_value(v).unwrap(), None))
}

pub fn call(
    db: &UserDatabase,
    method: &str,
    args: &Map<String, Value>,
    users: &HashMap<i64, AuthUser>,
    saved: &HashMap<String, Value>,
) -> Out {
    let a = Args { m: args, users, saved };
    match method {
        "register_user" => {
            user_out(db.register_user(&a.s("username"), &a.s("password"), a.os("display_name").as_deref())?)
        }
        "authenticate_user" => opt_user_out(db.authenticate_user(&a.s("username"), &a.s("password"))?),
        "create_session" => plain(db.create_session(a.i("user_id"), a.oi("ttl_seconds"))?),
        "get_user_by_token" => opt_user_out(db.get_user_by_token(a.os("token").as_deref())?),
        "delete_session" => plain(db.delete_session(a.os("token").as_deref())?),
        "update_display_name" => opt_user_out(db.update_display_name(&a.user("user"), &a.s("display_name"))?),
        "upsert_oauth_user" => user_out(db.upsert_oauth_user(
            &a.s("provider"),
            &a.s("provider_user_id"),
            a.os("email").as_deref(),
            a.os("preferred_username").as_deref(),
            a.os("display_name").as_deref(),
            a.b("email_verified"),
        )?),
        "upsert_google_user" => {
            user_out(db.upsert_google_user(&a.s("google_sub"), &a.s("email"), a.os("display_name").as_deref())?)
        }
        other => panic!("no dispatch for {other}"),
    }
}
