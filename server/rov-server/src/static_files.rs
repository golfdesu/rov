//! Static UI, in-game media folders, and SPA entry routes backed by `tower_http::services::ServeDir`
//! with a bounded in-memory cache for `index.html` and lightweight metadata ETags.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use axum::body::{Body, Bytes};
use axum::extract::{Request, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use percent_encoding::percent_decode_str;
use tower_http::services::ServeDir;

use crate::error::ApiError;
use crate::state::{AppState, blocking};

/// Cached SPA `index.html` payload validated by `(mtime, len)`.
#[derive(Clone)]
pub struct CachedSpaIndex {
    path: PathBuf,
    stamp: (SystemTime, u64),
    etag: String,
    last_modified: String,
    mtime_secs: u64,
    body: Bytes,
}

/// Client-side pages served by `index.html`.
pub const SPA_PAGE_PATHS: [&str; 6] = ["/practice", "/rank", "/analytics", "/plans", "/profile", "/admin"];

fn cache_control_for(path: &str, content_type: &str) -> Option<&'static str> {
    const DAY_CACHED: [&str; 7] = [
        "/hero_images.json",
        "/hero_cards.json",
        "/logo.png",
        "/icon-192.png",
        "/favicon.svg",
        "/seo.css",
        "/seo-tier-startup.js",
    ];
    if path.starts_with("/assets/") {
        Some("public, max-age=31536000, immutable")
    } else if path.starts_with("/avatars/") || path.starts_with("/cards/") || DAY_CACHED.contains(&path) {
        Some("public, max-age=86400")
    } else if content_type.contains("text/html") || matches!(path, "" | "/" | "/index.html" | "/sw.js") {
        Some("no-cache")
    } else {
        None
    }
}

/// Lightweight strong metadata ETag (`"{secs:x}-{nanos:x}-{len:x}"`) with no cryptographic hashing.
fn metadata_etag(meta: &std::fs::Metadata) -> Option<(String, u64)> {
    let modified = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
    let secs = modified.as_secs();
    let etag = format!("\"{secs:x}-{:x}-{:x}\"", modified.subsec_nanos(), meta.len());
    Some((etag, secs))
}

fn is_not_modified(req_headers: &HeaderMap, etag: &str, mtime_secs: u64) -> bool {
    req_headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok())
        .map(|v| v.split(',').any(|t| t.trim().trim_start_matches("W/") == etag))
        .unwrap_or_else(|| {
            let since = req_headers.get(header::IF_MODIFIED_SINCE).and_then(|v| v.to_str().ok());
            since
                .and_then(|s| httpdate::parse_http_date(s).ok())
                .is_some_and(|s| s.duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) >= mtime_secs)
        })
}

/// Cached `index.html` response using a single bounded `Bytes` entry validated by `(mtime, len)`.
fn cached_spa_index_response(st: &AppState, path: &Path, req_headers: &HeaderMap, head: bool) -> Option<Response> {
    let Ok(meta) = std::fs::metadata(path) else {
        *st.spa_index_cache.lock().unwrap_or_else(|p| p.into_inner()) = None;
        return None;
    };
    if !meta.is_file() {
        *st.spa_index_cache.lock().unwrap_or_else(|p| p.into_inner()) = None;
        return None;
    }
    let modified_sys = meta.modified().ok()?;
    let stamp = (modified_sys, meta.len());
    let cached = {
        let guard = st.spa_index_cache.lock().unwrap_or_else(|p| p.into_inner());
        guard.as_ref().filter(|entry| entry.path == path && entry.stamp == stamp).cloned()
    };
    let entry = match cached {
        Some(hit) => hit,
        None => {
            let (etag, mtime_secs) = metadata_etag(&meta)?;
            let last_modified = httpdate::fmt_http_date(UNIX_EPOCH + std::time::Duration::from_secs(mtime_secs));
            let body = Bytes::from(std::fs::read(path).ok()?);
            let fresh = CachedSpaIndex { path: path.to_path_buf(), stamp, etag, last_modified, mtime_secs, body };
            *st.spa_index_cache.lock().unwrap_or_else(|p| p.into_inner()) = Some(fresh.clone());
            fresh
        }
    };
    let not_modified = is_not_modified(req_headers, &entry.etag, entry.mtime_secs);
    let mut r = if not_modified {
        StatusCode::NOT_MODIFIED.into_response()
    } else if head {
        StatusCode::OK.into_response()
    } else {
        entry.body.into_response()
    };
    let h = r.headers_mut();
    if !not_modified {
        h.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/html; charset=utf-8"));
        if let Ok(lm) = HeaderValue::from_str(&entry.last_modified) {
            h.insert(header::LAST_MODIFIED, lm);
        }
    }
    if let Ok(et) = HeaderValue::from_str(&entry.etag) {
        h.insert(header::ETAG, et);
    }
    Some(r)
}

/// Resolve a request path strictly inside `dir`, rejecting traversal or drive prefixes.
fn resolve(dir: &Path, url_path: &str) -> Option<PathBuf> {
    let decoded = percent_decode_str(url_path).decode_utf8().ok()?;
    let mut out = dir.to_path_buf();
    for seg in decoded.split('/').filter(|s| !s.is_empty() && *s != ".") {
        if seg == ".." || seg.contains('\\') || seg.contains(':') {
            return None;
        }
        out.push(seg);
    }
    Some(out)
}

fn normalize_text_content_type(resp: &mut Response) {
    let Some(raw) = resp.headers().get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).map(str::to_owned) else {
        return;
    };
    let updated = if raw == "application/javascript" || raw == "text/javascript" {
        Some("text/javascript; charset=utf-8".to_string())
    } else if raw.starts_with("text/") && !raw.contains("charset") {
        Some(format!("{raw}; charset=utf-8"))
    } else {
        None
    };
    if let Some(ct) = updated
        && let Ok(v) = HeaderValue::from_str(&ct)
    {
        resp.headers_mut().insert(header::CONTENT_TYPE, v);
    }
}

async fn serve_dir_async(st: &Arc<AppState>, dir: &Path, sub_path: &str, req: Request, html: bool) -> Response {
    let head = req.method() == Method::HEAD;
    let Some(mut resolved) = resolve(dir, sub_path) else {
        return not_found_response(dir, head, html).await;
    };
    if html && tokio::fs::metadata(&resolved).await.is_ok_and(|m| m.is_dir()) {
        resolved.push("index.html");
    }
    let dist_index = html.then(|| st.config.frontend_dist().join("index.html"));
    if dist_index.as_deref() == Some(resolved.as_path()) {
        let headers = req.headers().clone();
        let path_clone = resolved.clone();
        if let Some(r) = blocking(st, move |st| cached_spa_index_response(st, &path_clone, &headers, head)).await {
            return r;
        }
    }
    let Ok(meta) = tokio::fs::metadata(&resolved).await else {
        return not_found_response(dir, head, html).await;
    };
    if !meta.is_file() {
        return not_found_response(dir, head, html).await;
    }
    let tag = metadata_etag(&meta);
    if let Some((ref etag, mtime_secs)) = tag
        && is_not_modified(req.headers(), etag, mtime_secs)
    {
        let mut r = StatusCode::NOT_MODIFIED.into_response();
        if let Ok(v) = HeaderValue::from_str(etag) {
            r.headers_mut().insert(header::ETAG, v);
        }
        return r;
    }

    let uri_path = if sub_path.is_empty() { "/" } else { sub_path };
    let mut sub_req_builder = Request::builder().method(req.method().clone()).uri(uri_path);
    for (k, v) in req.headers() {
        sub_req_builder = sub_req_builder.header(k, v);
    }
    let Ok(sub_req) = sub_req_builder.body(Body::empty()) else {
        return ApiError::not_found().into_response();
    };
    let mut svc = ServeDir::new(dir).append_index_html_on_directories(html);
    let Ok(resp) = svc.try_call(sub_req).await else {
        return ApiError::not_found().into_response();
    };
    let mut resp = resp.into_response();
    if resp.status() == StatusCode::NOT_FOUND {
        return not_found_response(dir, head, html).await;
    }
    normalize_text_content_type(&mut resp);
    if matches!(resp.status(), StatusCode::OK | StatusCode::NOT_MODIFIED)
        && let Some((etag, _)) = tag
        && let Ok(v) = HeaderValue::from_str(&etag)
    {
        resp.headers_mut().insert(header::ETAG, v);
    }
    resp
}

async fn not_found_response(dir: &Path, head: bool, html: bool) -> Response {
    if html {
        let page = dir.join("404.html");
        if let Ok(bytes) = tokio::fs::read(&page).await {
            let mut r = if head {
                StatusCode::NOT_FOUND.into_response()
            } else {
                (StatusCode::NOT_FOUND, bytes).into_response()
            };
            r.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("text/html; charset=utf-8"));
            return r;
        }
    }
    ApiError::not_found().into_response()
}

/// The SPA entry page for client-side routes.
pub async fn spa_index(State(st): State<Arc<AppState>>, req: Request) -> Response {
    let head = req.method() == Method::HEAD;
    let headers = req.headers().clone();
    blocking(&st, move |st| {
        let index = st.config.frontend_dist().join("index.html");
        match cached_spa_index_response(st, &index, &headers, head) {
            Some(mut r) => {
                r.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
                r
            }
            None => ApiError::not_found().into_response(),
        }
    })
    .await
}

/// The SPA entry page for Live Draft Rooms (`/room`, `/room/{code}`): never cached or indexed.
pub async fn spa_room_index(State(st): State<Arc<AppState>>, req: Request) -> Response {
    let head = req.method() == Method::HEAD;
    let headers = req.headers().clone();
    blocking(&st, move |st| {
        let index = st.config.frontend_dist().join("index.html");
        match cached_spa_index_response(st, &index, &headers, head) {
            Some(mut r) => {
                r.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
                r.headers_mut().insert(
                    axum::http::HeaderName::from_static("x-robots-tag"),
                    HeaderValue::from_static("noindex, nofollow"),
                );
                r
            }
            None => ApiError::not_found().into_response(),
        }
    })
    .await
}

/// Everything no route matched: the media folders, then files of the built UI.
pub async fn fallback(State(st): State<Arc<AppState>>, req: Request) -> Response {
    let path = req.uri().path().to_string();
    let get_or_head = matches!(*req.method(), Method::GET | Method::HEAD);
    for (prefix, dir) in
        [("/heroes-media", st.config.heroes_dir.clone()), ("/items-media", st.config.items_dir.clone())]
    {
        if dir.is_dir() && (path == prefix || path.starts_with(&format!("{prefix}/"))) {
            if !get_or_head {
                return ApiError::new(405, "Method Not Allowed").into_response();
            }
            return serve_dir_async(&st, &dir, &path[prefix.len()..], req, false).await;
        }
    }
    let dist = st.config.frontend_dist();
    if !dist.is_dir() || !get_or_head {
        return ApiError::not_found().into_response();
    }
    let mut resp = serve_dir_async(&st, &dist, &path, req, true).await;
    if matches!(resp.status(), StatusCode::OK | StatusCode::NOT_MODIFIED)
        && !resp.headers().contains_key(header::CACHE_CONTROL)
    {
        let ct = resp.headers().get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
        if let Some(cc) = cache_control_for(&path, &ct) {
            resp.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static(cc));
        }
    }
    resp
}

#[cfg(test)]
mod tests {
    use super::cache_control_for;

    /// Hashed bundles are immutable, media is cached for a day, pages are checked on every use.
    #[test]
    fn cache_control_per_kind_of_file() {
        assert_eq!(
            cache_control_for("/assets/index-1234.js", "application/javascript"),
            Some("public, max-age=31536000, immutable")
        );
        assert_eq!(cache_control_for("/avatars/Valhein.jpg", "image/jpeg"), Some("public, max-age=86400"));
        assert_eq!(cache_control_for("/hero_images.json", "application/json"), Some("public, max-age=86400"));
        assert_eq!(cache_control_for("/", "text/html; charset=utf-8"), Some("no-cache"));
    }
}
