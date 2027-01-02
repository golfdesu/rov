//! Per-request metadata extracted once per request without cloning the full `HeaderMap`.

use std::sync::Arc;

use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use rov_db::SESSION_COOKIE_NAME;

use crate::auth::cookie;
use crate::config::Config;
use crate::request_log::UserSlot;
use crate::security;
use crate::state::AppState;

const OAUTH_STATE_COOKIE: &str = "rov_oauth_state";

#[derive(Clone)]
pub struct Ctx {
    pub client_ip: String,
    pub is_https: bool,
    pub session_token: Option<String>,
    pub oauth_state_cookie: Option<String>,
    pub origin: Option<String>,
    pub host: Option<String>,
    pub expected_user: Option<String>,
    pub client_id: Option<String>,
    pub room_token: Option<String>,
    pub client_build: Option<String>,
    pub user_agent: Option<String>,
    pub if_none_match: Option<String>,
    pub stripe_signature: Option<String>,
    pub slot: Option<UserSlot>,
}

fn header_opt(parts: &Parts, name: &str) -> Option<String> {
    parts.headers.get(name).and_then(|v| v.to_str().ok()).map(str::to_owned)
}

impl FromRequestParts<Arc<AppState>> for Ctx {
    type Rejection = std::convert::Infallible;

    async fn from_request_parts(parts: &mut Parts, state: &Arc<AppState>) -> Result<Self, Self::Rejection> {
        let peer = security::peer(&parts.extensions);
        let cfg = &state.config;
        Ok(Ctx {
            client_ip: security::client_ip(cfg, &parts.headers, &peer),
            is_https: security::is_https(cfg, &parts.headers, &peer),
            session_token: cookie(&parts.headers, SESSION_COOKIE_NAME).filter(|t| !t.is_empty()).map(str::to_owned),
            oauth_state_cookie: cookie(&parts.headers, OAUTH_STATE_COOKIE).map(str::to_owned),
            origin: header_opt(parts, "origin"),
            host: header_opt(parts, "host"),
            expected_user: header_opt(parts, "x-expected-user"),
            client_id: header_opt(parts, "x-client-id"),
            room_token: header_opt(parts, "x-room-token"),
            client_build: header_opt(parts, "x-client-build"),
            user_agent: header_opt(parts, "user-agent"),
            if_none_match: header_opt(parts, "if-none-match"),
            stripe_signature: header_opt(parts, "stripe-signature"),
            slot: parts.extensions.get::<UserSlot>().cloned(),
        })
    }
}

impl Ctx {
    pub fn header(&self, name: &str) -> Option<&str> {
        match name.to_ascii_lowercase().as_str() {
            "origin" => self.origin.as_deref(),
            "host" => self.host.as_deref(),
            "x-expected-user" => self.expected_user.as_deref(),
            "x-client-id" => self.client_id.as_deref(),
            "x-room-token" => self.room_token.as_deref(),
            "x-client-build" => self.client_build.as_deref(),
            "user-agent" => self.user_agent.as_deref(),
            "if-none-match" => self.if_none_match.as_deref(),
            "stripe-signature" => self.stripe_signature.as_deref(),
            _ => None,
        }
    }

    pub fn client_ip(&self, _cfg: &Config) -> String {
        self.client_ip.clone()
    }

    pub fn is_https(&self, _cfg: &Config) -> bool {
        self.is_https
    }

    pub fn is_same_or_allowed_origin(&self, cfg: &Config, candidate: &str) -> bool {
        let mut allowed: Vec<String> =
            cfg.cors_origins.iter().map(|o| o.trim_end_matches('/').to_lowercase()).collect();
        let host = self.host.as_deref().unwrap_or("").trim().to_lowercase();
        if !host.is_empty() {
            let scheme = if self.is_https { "https" } else { "http" };
            allowed.push(format!("{scheme}://{host}"));
            allowed.push(format!("http://{host}"));
        }
        allowed.contains(&candidate.trim_end_matches('/').to_lowercase())
    }
}
