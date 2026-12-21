//! Session cookie, the current-user dependencies and `AuthUserSchema`.

use axum::http::{HeaderMap, HeaderValue, header};
use rov_db::{AuthUser, AuthUserContext, SESSION_COOKIE_NAME, SESSION_TTL_SECONDS};
use serde_json::{Value, json};

use crate::ctx::Ctx;
use crate::error::{ApiError, ApiResult};
use crate::state::AppState;

/// A cookie value from the `Cookie` header. With duplicates the last one wins, as Starlette's `cookie_parser`
/// fills a dict in header order.
pub fn cookie<'a>(h: &'a HeaderMap, name: &str) -> Option<&'a str> {
    h.get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|kv| kv.trim().split_once('='))
        .rfind(|(k, _)| k.trim() == name)
        .map(|(_, v)| v.trim().trim_matches('"'))
}

pub fn session_cookie(h: &HeaderMap) -> Option<&str> {
    cookie(h, SESSION_COOKIE_NAME)
}

/// `get_optional_user`: the signed-in account, or None.
pub fn optional_user(st: &AppState, ctx: &Ctx) -> ApiResult<Option<AuthUser>> {
    let Some(token) = session_cookie(&ctx.headers).filter(|t| !t.is_empty()) else { return Ok(None) };
    let user = st.db.get_user_by_token(Some(token))?;
    if let (Some(u), Some(slot)) = (&user, &ctx.slot) {
        *slot.0.lock().unwrap() = Some(u.id);
    }
    Ok(user)
}

pub fn required_user(st: &AppState, ctx: &Ctx) -> ApiResult<AuthUser> {
    optional_user(st, ctx)?.ok_or_else(|| ApiError::new(401, "Authentication required"))
}

/// Owner accounts only; everyone else gets the same 404 as an unknown path.
pub fn admin_user(st: &AppState, ctx: &Ctx) -> ApiResult<AuthUser> {
    match optional_user(st, ctx)? {
        Some(u) if st.config.is_admin_username(&u.username) => Ok(u),
        _ => Err(ApiError::not_found()),
    }
}

/// `Set-Cookie` for a new session (or for clearing it when `token` is None), as Starlette writes it.
pub fn session_set_cookie(token: Option<&str>, secure: bool) -> HeaderValue {
    let mut s = match token {
        Some(t) => format!("{SESSION_COOKIE_NAME}={t}; HttpOnly; Max-Age={SESSION_TTL_SECONDS}; Path=/; SameSite=lax"),
        None => format!(
            "{SESSION_COOKIE_NAME}=\"\"; expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Max-Age=0; Path=/; SameSite=lax"
        ),
    };
    if secure {
        s.push_str("; Secure");
    }
    HeaderValue::from_str(&s).unwrap()
}

/// Paid access: billing is off, the user is an admin, or the user has an active own or team pass.
/// Guests are paid only when billing is off.
pub fn paid_access(st: &AppState, user: Option<&AuthUser>) -> ApiResult<bool> {
    if !st.config.billing_enabled() {
        return Ok(true);
    }
    let Some(user) = user else { return Ok(false) };
    if st.config.is_admin_username(&user.username) {
        return Ok(true);
    }
    Ok(st.db.user_pass_status(user.id)?.is_some())
}

/// `_to_user_schema`: the account as the UI sees it, with pass and history limits when billing is on.
pub fn user_schema(st: &AppState, user: &AuthUser, ctx: Option<&AuthUserContext>) -> ApiResult<Value> {
    let cfg = &st.config;
    let billing = cfg.billing_enabled();
    let fetched;
    let ctx = match (billing, ctx) {
        (true, Some(c)) => Some(c),
        (true, None) => {
            fetched = st.db.get_auth_user_context(user.id, None, true, false)?;
            Some(&fetched)
        }
        (false, _) => None,
    };
    let pass = ctx.and_then(|c| c.pass_status.as_ref());
    // Same rule as `paid_access`, reusing `pass` from `ctx` instead of reading the database twice.
    let is_paid = !billing || cfg.is_admin_username(&user.username) || pass.is_some();
    Ok(json!({
        "id": user.id,
        "username": user.username,
        "display_name": user.display_name,
        "email": user.email,
        "auth_provider": user.auth_provider,
        "display_name_is_custom": user.display_name_is_custom,
        "display_label": user.display_label(),
        "display_name_changes_remaining": user.display_name_changes_remaining(),
        "display_name_next_change_at": user.display_name_next_change_at(),
        "username_next_change_at": user.username_next_change_at(),
        "theme": user.theme,
        "name_frame_color": user.name_frame_color,
        "stripe_sandbox_enabled": billing,
        "stripe_livemode": cfg.stripe_livemode(),
        "draft_history_limit": ctx.and_then(|c| c.draft_history_limit),
        "practice_history_limit": ctx.and_then(|c| c.practice_history_limit),
        "practice_weekly_used": ctx.and_then(|c| c.practice_weekly_used),
        "practice_weekly_limit": if is_paid { None } else { ctx.and_then(|c| c.practice_weekly_limit) },
        "practice_weekly_reset_at": ctx.and_then(|c| c.practice_weekly_reset_at),
        "predict_weekly_used": ctx.and_then(|c| c.predict_weekly_used),
        "predict_weekly_limit": if is_paid { None } else { ctx.and_then(|c| c.predict_weekly_limit) },
        "predict_weekly_reset_at": ctx.and_then(|c| c.predict_weekly_reset_at),
        "is_paid": is_paid,
        "pass_tier": pass.map(|p| p.tier.clone()),
        "pass_source": pass.map(|p| p.source.clone()),
        "pass_expires_at": pass.map(|p| p.expires_at),
    }))
}

#[cfg(test)]
mod tests {
    use super::cookie;
    use axum::http::{HeaderMap, HeaderValue, header};

    #[test]
    fn a_duplicate_cookie_resolves_to_the_last_value_like_starlette() {
        let mut h = HeaderMap::new();
        h.insert(header::COOKIE, HeaderValue::from_static("rov_session=old; theme=dark; rov_session=\"new\""));
        assert_eq!(cookie(&h, "rov_session"), Some("new"));
        assert_eq!(cookie(&h, "theme"), Some("dark"));
        assert_eq!(cookie(&h, "missing"), None);
    }
}
