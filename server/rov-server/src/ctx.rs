//! Per-request facts the routes need besides the body: headers, the peer address and the log slot.

use axum::extract::FromRequestParts;
use axum::http::HeaderMap;
use axum::http::request::Parts;

use crate::config::Config;
use crate::request_log::UserSlot;
use crate::security;

pub struct Ctx {
    pub headers: HeaderMap,
    pub peer: String,
    pub slot: Option<UserSlot>,
}

impl<S: Send + Sync> FromRequestParts<S> for Ctx {
    type Rejection = std::convert::Infallible;

    async fn from_request_parts(parts: &mut Parts, _state: &S) -> Result<Self, Self::Rejection> {
        Ok(Ctx {
            headers: parts.headers.clone(),
            peer: security::peer(&parts.extensions),
            slot: parts.extensions.get::<UserSlot>().cloned(),
        })
    }
}

impl Ctx {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.get(name).and_then(|v| v.to_str().ok())
    }

    pub fn client_ip(&self, cfg: &Config) -> String {
        security::client_ip(cfg, &self.headers, &self.peer)
    }

    pub fn is_https(&self, cfg: &Config) -> bool {
        security::is_https(cfg, &self.headers, &self.peer)
    }
}
