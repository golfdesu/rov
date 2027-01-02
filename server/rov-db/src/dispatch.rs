//! Calls a `UserDatabase` method by its Python name with keyword arguments as JSON, and returns its result as
//! the Python method's JSON. Used by the db scenario parity test and by `rov-cli db` (the Python test harness).

use std::collections::HashMap;

use crate::{AuthUser, DbError, DraftSaveOptions, Obj, PassStatus, SaveOrigin, UsageDelta, UserDatabase};
use serde_json::{Map, Value, json};

pub type Out = Result<(Value, Option<AuthUser>), DispatchError>;

#[derive(Debug)]
pub enum DispatchError {
    Db(DbError),
    UnknownMethod(String),
    BadArgs(String),
}

impl From<DbError> for DispatchError {
    fn from(e: DbError) -> Self {
        Self::Db(e)
    }
}

pub fn dispatch_error_json(e: &DispatchError) -> Value {
    match e {
        DispatchError::Db(err) => error_json(err),
        DispatchError::UnknownMethod(method) => {
            json!({"error": "NotImplemented", "msg": format!("rov-cli db has no method {method}")})
        }
        DispatchError::BadArgs(msg) => json!({"error": "BadRequest", "msg": msg}),
    }
}

pub fn user_json(u: &AuthUser) -> Value {
    json!({
        "id": u.id, "username": u.username, "display_name": u.display_name, "created_at": u.created_at,
        "email": u.email, "auth_provider": u.auth_provider, "display_name_is_custom": u.display_name_is_custom,
        "display_name_change_count": u.display_name_change_count,
        "display_name_changed_at": u.display_name_changed_at, "display_label": u.display_label(),
        "changes_remaining": u.display_name_changes_remaining(), "next_change_at": u.display_name_next_change_at(),
        "username_changed_at": u.username_changed_at, "username_next_change_at": u.username_next_change_at(),
    })
}

pub fn error_json(e: &DbError) -> Value {
    match e {
        DbError::Value(m) => json!({"error": "ValueError", "msg": m}),
        DbError::Validation(m) => json!({"error": "ValidationError", "msg": m}),
        DbError::Runtime(m) => json!({"error": "RuntimeError", "msg": m}),
        DbError::Permission(m) => json!({"error": "PermissionError", "msg": m}),
        DbError::Lookup(m) => json!({"error": "LookupError", "msg": m}),
        DbError::DisplayNameCooldown { available_at, retry_after } => json!({
            "error": "DisplayNameCooldownError", "msg": e.to_string(),
            "available_at": available_at, "retry_after": retry_after,
        }),
        DbError::UsernameCooldown { available_at, retry_after } => json!({
            "error": "UsernameCooldownError", "msg": e.to_string(),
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
            let saved = self.saved.get(name).cloned()?;
            return match v.get("$key").and_then(Value::as_str) {
                Some(key) => saved.get(key).cloned(),
                None => Some(saved),
            };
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

    fn obj(&self, k: &str) -> Obj {
        self.get(k).and_then(|v| v.as_object().cloned()).unwrap_or_default()
    }

    fn ints(&self, k: &str) -> Vec<i64> {
        self.get(k).and_then(|v| v.as_array().cloned()).unwrap_or_default().iter().filter_map(Value::as_i64).collect()
    }

    fn strs(&self, k: &str) -> Vec<String> {
        self.get(k)
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default()
            .iter()
            .filter_map(|v| v.as_str().map(String::from))
            .collect()
    }

    fn b_or(&self, k: &str, default: bool) -> bool {
        self.get(k).and_then(|v| v.as_bool()).unwrap_or(default)
    }

    fn names(&self, k: &str) -> Vec<String> {
        self.strs(k)
    }

    fn origin(&self, k: &str) -> Option<SaveOrigin> {
        let o = self.m.get(k)?.get("$origin")?;
        let s = |f: &str| o.get(f).and_then(Value::as_str).map(String::from);
        let removed = o
            .get("removed")
            .and_then(Value::as_object)
            .map(|m| m.iter().map(|(k, v)| (k.clone(), v.as_str().unwrap_or("").to_string())).collect())
            .unwrap_or_default();
        Some(SaveOrigin { build: s("build"), device: s("device"), removed })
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

fn pass_json(p: Option<PassStatus>) -> Value {
    p.map_or(Value::Null, |p| json!([p.tier, p.source, p.expires_at]))
}

fn obj_out(o: Option<Obj>) -> Value {
    o.map_or(Value::Null, Value::Object)
}

fn objs(v: Vec<Obj>) -> Value {
    Value::Array(v.into_iter().map(Value::Object).collect())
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
        "claim_free_pro_promo" => plain(db.claim_free_pro_promo(a.i("user_id"), a.oi("expires_at"))?),
        "get_auth_user_context" => {
            let c = db.get_auth_user_context(
                a.i("user_id"),
                a.oi("promo_until"),
                a.b("billing_enabled"),
                a.b_or("include_survey", true),
            )?;
            plain(json!({
                "survey_choice": c.survey_choice, "pass_status": pass_json(c.pass_status), "promo_claimable": c.promo_claimable,
                "draft_history_limit": c.draft_history_limit, "practice_history_limit": c.practice_history_limit,
                "practice_weekly_used": c.practice_weekly_used, "practice_weekly_limit": c.practice_weekly_limit,
                "practice_weekly_reset_at": c.practice_weekly_reset_at,
                "predict_weekly_used": c.predict_weekly_used, "predict_weekly_limit": c.predict_weekly_limit,
                "predict_weekly_reset_at": c.predict_weekly_reset_at,
            }))
        }
        "get_billing_snapshot" => {
            let (active, orders, status, promo, _) = db.get_billing_snapshot(a.i("user_id"), a.oi("promo_until"))?;
            plain(json!([obj_out(active), objs(orders), pass_json(status), promo]))
        }
        "billing_summary" => {
            let (active, orders) = db.billing_summary(a.i("user_id"))?;
            plain(json!([obj_out(active), objs(orders)]))
        }
        "reserve_billing_order" => plain(db.reserve_billing_order(
            a.i("user_id"),
            crate::normalize_tier(&a.s("tier")),
            a.i("days"),
            a.i("amount"),
            a.os("currency").as_deref().unwrap_or("thb"),
            a.os("payment_method").as_deref().unwrap_or("promptpay"),
            &a.s("origin"),
        )?),
        "get_billing_order" => plain(obj_out(db.get_billing_order(a.i("user_id"), &a.s("order_id"))?)),
        "attach_billing_session" => plain(db.attach_billing_session(&a.s("order_id"), &a.s("session_id"))?),
        "close_uncreated_billing_order" => plain(db.close_uncreated_billing_order(&a.s("order_id"))?),
        "settle_billing_order" => plain(db.settle_billing_order(
            &a.s("order_id"),
            &a.s("session_id"),
            a.i("amount"),
            a.os("currency").as_deref().unwrap_or("thb"),
            a.os("payment_method").as_deref().unwrap_or("promptpay"),
            a.os("payment_id").as_deref(),
        )?),
        "find_billing_account" => plain(obj_out(db.find_billing_account(&a.s("username"))?)),
        "list_billing_orders" => plain(objs(db.list_billing_orders(
            a.oi("user_id"),
            a.os("status").as_deref(),
            a.os("order_id").as_deref(),
            a.oi("limit").unwrap_or(20),
        )?)),
        "grant_pass" => plain(db.grant_support_pass(
            a.i("user_id"),
            crate::normalize_tier(&a.s("tier")),
            a.i("days"),
            a.os("reason").as_deref(),
        )?),
        "create_pass_gift" => plain(db.create_pass_gift(
            a.oi("created_by_user_id"),
            a.oi("target_user_id"),
            a.os("target_username").as_deref(),
            crate::normalize_tier(&a.s("tier")),
            a.oi("days").unwrap_or_default(),
            a.os("reason").as_deref(),
        )?),
        "claim_pass_gift" => plain(db.claim_pass_gift(a.i("user_id"), a.i("gift_id"))?),
        "revoke_pass" => plain(db.revoke_pass(a.i("user_id"))?),
        "user_pass_status" => plain(pass_json(db.user_pass_status(a.i("user_id"))?)),
        "practice_history_limit" => plain(db.practice_history_limit(a.i("user_id"))?),
        "consume_practice_weekly_quota" => {
            let (used, limit, reset_at) = db.consume_practice_weekly_quota(a.i("user_id"))?;
            plain(json!({"used": used, "limit": limit, "reset_at": reset_at}))
        }
        "get_pricing_survey_choice" => plain(db.get_pricing_survey_choice(a.i("user_id"))?),
        "record_pricing_survey" => {
            plain(db.record_pricing_survey(a.oi("user_id"), a.os("client_id").as_deref(), &a.s("choice"))?)
        }
        "record_user_feedback" => {
            let (id, th) = db.record_user_feedback(
                a.oi("user_id"),
                a.os("client_id").as_deref(),
                &a.s("message"),
                a.os("page_context").as_deref(),
            )?;
            plain(json!({"recorded": true, "id": id, "created_at_th": th}))
        }
        "create_inbox_message" => plain(db.create_inbox_message(
            a.oi("created_by_user_id"),
            &a.s("category"),
            &a.s("title"),
            &a.s("body"),
            a.oi("target_user_id"),
            a.os("target_username").as_deref(),
            a.oi("reply_to_feedback_id"),
        )?),
        "get_inbox_messages" => {
            let (messages, unread) = db.get_inbox_messages(a.oi("user_id"), a.oi("limit").unwrap_or(30))?;
            plain(json!({"messages": objs(messages), "unread_count": unread}))
        }
        "mark_inbox_read" => {
            let ids = a.get("message_ids").filter(|v| !v.is_null()).map(|_| a.ints("message_ids"));
            plain(db.mark_inbox_read(a.i("user_id"), ids.as_deref())?)
        }
        "delete_inbox_message" => plain(db.delete_inbox_message(a.i("message_id"))?),
        "get_admin_inbox_messages" => plain(objs(db.get_admin_inbox_messages(a.oi("limit").unwrap_or(30))?)),
        "team_overview" => plain(db.team_overview(a.i("user_id"))?),
        "invite_team_member" => plain(db.invite_team_member(a.i("owner_id"), &a.s("username"))?),
        "respond_to_team_invite" => plain(db.respond_to_team_invite(a.i("user_id"), a.i("owner_id"), a.b("accept"))?),
        "manage_team_member" => {
            plain(db.manage_team_member(a.i("owner_id"), a.i("member_id"), a.b("revoke_invite"))?)
        }
        "leave_team" => plain(db.leave_team(a.i("user_id"), a.i("owner_id"))?),
        "team_history" => plain(objs(db.team_history(a.i("user_id"))?)),
        "assign_team_series_tournaments" => plain(db.assign_team_series_tournaments(
            a.i("user_id"),
            &a.ints("game_ids"),
            &a.get("tournament").unwrap_or(Value::Null),
        )?),
        "rename_team_history_item" => plain(db.rename_team_history_item(
            a.i("user_id"),
            a.i("game_id"),
            &a.s("target"),
            a.os("name").as_deref(),
        )?),
        "edit_team_history_series" => {
            plain(db.edit_team_history_series(a.i("user_id"), a.i("game_id"), &a.obj("edit"))?)
        }
        "save_team_game" => {
            let game = a.get("game").and_then(|g| g.as_object().cloned());
            plain(db.save_team_game(
                a.i("user_id"),
                a.i("owner_id"),
                crate::normalize_tier(&a.s("tier")),
                &a.s("game_id"),
                game.as_ref(),
            )?)
        }
        "save_team_games" => {
            let games = a.get("games").and_then(|g| g.as_array().cloned());
            let (copied, skipped) = db.save_team_games(
                a.i("user_id"),
                a.i("owner_id"),
                crate::normalize_tier(&a.s("tier")),
                &a.strs("game_ids"),
                games.as_deref(),
            )?;
            plain(json!({"copied": copied, "skipped": skipped}))
        }
        "delete_team_game" => {
            plain(db.delete_team_game(a.i("user_id"), a.i("game_id"), a.origin("origin").as_ref())?)
        }
        "list_hero_pools" => plain(db.list_hero_pools(a.i("user_id"))?),
        "upsert_hero_pool" => plain(db.upsert_hero_pool(
            a.i("user_id"),
            &a.s("scope"),
            &a.s("team_name"),
            &a.obj("lanes"),
            a.b("create_only"),
            a.oi("pool_id"),
            a.oi("base_updated_at"),
        )?),
        "delete_hero_pool" => plain(db.delete_hero_pool(a.i("user_id"), a.i("pool_id"))?),
        "get_user_ranked_pool" => plain(obj_out(db.get_user_ranked_pool(a.i("user_id"))?)),
        "save_user_ranked_pool" => plain(db.save_user_ranked_pool(
            a.i("user_id"),
            &a.s("position"),
            &a.s("mode"),
            &a.obj("lanes"),
            a.oi("base_updated_at"),
        )?),
        "record_rejected_save" => plain(db.record_rejected_save(
            a.i("user_id"),
            &a.s("cause"),
            a.oi("stored"),
            a.i("sent"),
            a.origin("origin").as_ref(),
        )?),
        "get_history_events" => {
            let (items, unknown) =
                db.get_history_events(a.os("username").as_deref(), a.b("only_unknown"), a.oi("limit").unwrap_or(100))?;
            plain(json!({"items": objs(items), "unknown_7d": unknown}))
        }
        "list_deleted_games" => plain(objs(db.list_deleted_games(&a.s("username"))?)),
        "restore_deleted_games" => plain(db.restore_deleted_games(&a.s("username"), &a.ints("row_ids"))?),
        "list_trash" => plain(objs(db.list_trash(a.i("user_id"), &a.s("scope"), a.b_or("enforce_plan", true))?)),
        "restore_from_trash" => plain(db.restore_from_trash(
            a.i("user_id"),
            &a.s("scope"),
            &a.ints("row_ids"),
            a.b_or("enforce_plan", true),
            a.origin("origin").as_ref(),
        )?),
        "get_user_draft_state" => plain(obj_out(db.get_user_draft_state(a.i("user_id"))?)),
        "save_user_draft_state" => {
            let own = a.ints("own_versions");
            let origin = a.origin("origin");
            let opts = DraftSaveOptions {
                limit_draft_history: a.b("limit_draft_history"),
                base_updated_at: a.oi("base_updated_at"),
                own_versions: &own,
                origin: origin.as_ref(),
            };
            plain(db.save_user_draft_state(a.i("user_id"), &a.obj("payload"), a.i("updated_at"), &opts)?)
        }
        "clear_user_draft_state" => plain(db.clear_user_draft_state(a.i("user_id"), a.origin("origin").as_ref())?),
        "get_user_combat_builds" => plain(obj_out(db.get_user_combat_builds(a.i("user_id"))?)),
        "save_user_combat_builds" => {
            plain(db.save_user_combat_builds(a.i("user_id"), &a.obj("payload"), a.i("updated_at"))?)
        }
        "clear_user_combat_builds" => plain(db.clear_user_combat_builds(a.i("user_id"))?),
        "get_user_practice_history" => plain(obj_out(db.get_user_practice_history(a.i("user_id"))?)),
        "save_user_practice_history" => {
            plain(db.save_user_practice_history(a.i("user_id"), &a.obj("payload"), a.i("updated_at"))?)
        }
        "clear_user_practice_history" => plain(db.clear_user_practice_history(a.i("user_id"))?),
        "get_user_tier_lists" => plain(obj_out(db.get_user_tier_lists(a.i("user_id"))?)),
        "save_user_tier_lists" => plain(db.save_user_tier_lists(
            a.i("user_id"),
            &a.obj("payload"),
            a.i("updated_at"),
            a.oi("base_updated_at"),
        )?),
        "record_daily_visit" => plain(db.record_daily_visit(
            &a.s("client_id"),
            a.oi("user_id"),
            a.os("device_type").as_deref(),
            a.os("visit_date_override").as_deref(),
        )?),
        "record_page_visit" => plain(db.record_page_visit(&a.s("client_id"), a.oi("user_id"), &a.s("page"))?),
        "client_used_by_admin" => {
            let names = a.names("admin_usernames");
            let refs: Vec<&str> = names.iter().map(String::as_str).collect();
            plain(db.client_used_by_admin(&a.s("client_id"), &refs)?)
        }
        "record_site_events" => {
            let events: Vec<(String, i64)> =
                a.obj("events").iter().map(|(k, v)| (k.clone(), v.as_i64().unwrap_or(0))).collect();
            plain(db.record_site_events(&events)?)
        }
        "record_predict_telemetry" => plain(db.record_predict_telemetry(
            a.oi("user_id"),
            a.os("client_id").as_deref(),
            a.i("elapsed_ms"),
            false,
        )?),
        "record_user_usage" => {
            let d = |k: &str| a.oi(k).unwrap_or(0);
            let delta = UsageDelta {
                predict: d("predict_delta"),
                draft_save: d("draft_save_delta"),
                practice_complete: d("practice_complete_delta"),
                rank_game: d("rank_game_delta"),
            };
            plain(db.record_user_usage(a.i("user_id"), delta)?)
        }
        "get_admin_feedback" => {
            let names = a.names("admin_usernames");
            let refs: Vec<&str> = names.iter().map(String::as_str).collect();
            plain(db.get_admin_feedback(a.oi("limit").unwrap_or(300), &refs)?)
        }
        "get_admin_stats" => {
            let (admins, tests) = (a.names("admin_usernames"), a.names("test_usernames"));
            let ar: Vec<&str> = admins.iter().map(String::as_str).collect();
            let tr: Vec<&str> = tests.iter().map(String::as_str).collect();
            plain(db.get_admin_stats(&ar, &tr)?)
        }
        "ensure_schema" => plain(db.ensure_schema()?),
        "get_admin_growth_report" => {
            let names = a.names("admin_usernames");
            let refs: Vec<&str> = names.iter().map(String::as_str).collect();
            plain(db.get_admin_growth_report(&refs, a.oi("days").unwrap_or(30))?)
        }
        "get_admin_statistical_analytics" => {
            let names = a.names("admin_usernames");
            let refs: Vec<&str> = names.iter().map(String::as_str).collect();
            plain(db.get_admin_statistical_analytics(&refs)?)
        }
        "get_admin_users_report" => plain(db.get_admin_users_report()?),
        other => Err(DispatchError::UnknownMethod(other.to_string())),
    }
}
