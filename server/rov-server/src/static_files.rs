//! The built UI and the in-game media folders: Starlette `StaticFiles` (html mode) and the SPA page routes
//! of `api.py`, with the same content types, ETag, Last-Modified and conditional 304s.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::UNIX_EPOCH;

use axum::extract::{Request, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use md5::{Digest, Md5};
use percent_encoding::percent_decode_str;
use rov_core::pyfloat::py_repr;

use crate::error::ApiError;
use crate::state::AppState;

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

/// Python `mimetypes.guess_type` for the files a web build holds; unknown types are `text/plain` as in Starlette.
fn media_type(path: &Path) -> String {
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    let t = match ext.as_str() {
        "html" | "htm" => "text/html",
        "js" | "mjs" => "text/javascript",
        "css" => "text/css",
        "json" | "map" => "application/json",
        "txt" => "text/plain",
        "xml" => "text/xml",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "ico" => "image/vnd.microsoft.icon",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "webmanifest" => "application/manifest+json",
        "pdf" => "application/pdf",
        "wasm" => "application/wasm",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mp3" => "audio/mpeg",
        _ => "text/plain",
    };
    if t.starts_with("text/") { format!("{t}; charset=utf-8") } else { t.to_string() }
}

/// Starlette `FileResponse`: body plus content type, length, Last-Modified and ETag (md5 of mtime and size).
fn file_response(path: &Path, req_headers: &HeaderMap, head: bool, content_type: Option<&str>) -> Option<Response> {
    let meta = std::fs::metadata(path).ok()?;
    let modified = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
    // os.stat st_mtime: seconds plus nanoseconds * 1e-9 as a double.
    let mtime = modified.as_secs() as f64 + f64::from(modified.subsec_nanos()) * 1e-9;
    let etag = format!("\"{}\"", hex::encode(Md5::digest(format!("{}-{}", py_repr(mtime), meta.len()))));
    let last_modified = httpdate::fmt_http_date(UNIX_EPOCH + std::time::Duration::from_secs(mtime as u64));
    let ct = match content_type {
        Some(t) if t.starts_with("text/") && !t.contains("charset") => format!("{t}; charset=utf-8"),
        Some(t) => t.to_string(),
        None => media_type(path),
    };
    let not_modified = req_headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok())
        .map(|v| v.split(',').any(|t| t.trim().trim_start_matches("W/") == etag))
        .unwrap_or_else(|| {
            let since = req_headers.get(header::IF_MODIFIED_SINCE).and_then(|v| v.to_str().ok());
            since
                .and_then(|s| httpdate::parse_http_date(s).ok())
                .is_some_and(|s| s.duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) >= mtime as u64)
        });
    let mut r = if not_modified {
        StatusCode::NOT_MODIFIED.into_response()
    } else if head {
        StatusCode::OK.into_response()
    } else {
        std::fs::read(path).ok()?.into_response()
    };
    let h = r.headers_mut();
    if !not_modified {
        h.insert(header::CONTENT_TYPE, HeaderValue::from_str(&ct).ok()?);
        h.insert(header::LAST_MODIFIED, HeaderValue::from_str(&last_modified).ok()?);
    }
    h.insert(header::ETAG, HeaderValue::from_str(&etag).ok()?);
    Some(r)
}

/// A request path inside `dir`, or None for traversal attempts.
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

/// `StaticFiles(directory, html=html)`: a file, a folder's `index.html`, else `404.html` or the JSON 404.
fn serve_dir(dir: &Path, url_path: &str, req_headers: &HeaderMap, head: bool, html: bool) -> Response {
    if let Some(mut p) = resolve(dir, url_path) {
        if html && p.is_dir() {
            p.push("index.html");
        }
        if p.is_file()
            && let Some(r) = file_response(&p, req_headers, head, None)
        {
            return r;
        }
    }
    if html {
        let page = dir.join("404.html");
        if let Some(mut r) = page.is_file().then(|| file_response(&page, &HeaderMap::new(), head, None)).flatten() {
            *r.status_mut() = StatusCode::NOT_FOUND;
            return r;
        }
    }
    ApiError::not_found().into_response()
}

/// The SPA entry page for client-side routes.
pub async fn spa_index(State(st): State<Arc<AppState>>, req: Request) -> Response {
    let index = st.config.frontend_dist().join("index.html");
    let head = req.method() == Method::HEAD;
    match file_response(&index, req.headers(), head, Some("text/html")) {
        Some(mut r) => {
            r.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
            r
        }
        None => ApiError::not_found().into_response(),
    }
}

/// The SPA entry page for Live Draft Rooms (`/room`, `/room/{code}`): never cached or indexed.
pub async fn spa_room_index(State(st): State<Arc<AppState>>, req: Request) -> Response {
    let index = st.config.frontend_dist().join("index.html");
    let head = req.method() == Method::HEAD;
    match file_response(&index, req.headers(), head, Some("text/html")) {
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
}

/// Everything no route matched: the media folders, then files of the built UI.
pub async fn fallback(State(st): State<Arc<AppState>>, req: Request) -> Response {
    let path = req.uri().path().to_string();
    let head = req.method() == Method::HEAD;
    let get_or_head = head || req.method() == Method::GET;
    for (prefix, dir) in [("/heroes-media", &st.config.heroes_dir), ("/items-media", &st.config.items_dir)] {
        if dir.is_dir() && (path == prefix || path.starts_with(&format!("{prefix}/"))) {
            if !get_or_head {
                return ApiError::new(405, "Method Not Allowed").into_response();
            }
            return serve_dir(dir, &path[prefix.len()..], req.headers(), head, false);
        }
    }
    let dist = st.config.frontend_dist();
    if !dist.is_dir() || !get_or_head {
        return ApiError::not_found().into_response();
    }
    let mut resp = serve_dir(&dist, &path, req.headers(), head, true);
    // A 304 repeats the Cache-Control of the 200 it stands for (RFC 9110 15.4.5), or the copy goes stale early.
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
