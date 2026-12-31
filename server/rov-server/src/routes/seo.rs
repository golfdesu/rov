//! Pages that search engines read too: `/tier`, `/counter/{slug}` and `/sitemap.xml`, plus the JSON the app
//! reads for them. Pages are the same for every visitor and the files behind them only change
//! with a deploy, so each page is rendered once per version of `index.html`.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

use axum::body::Bytes;
use axum::extract::{Path as UrlPath, Query, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use indexmap::IndexMap;
use rov_core::meta::{build_meta_explorer, normalize_meta_league};
use rov_core::pro_pools::{ProPoolsSummary, load_pro_pools_artifact};
use rov_core::pyjson::dumps_compact;
use rov_core::seo::{SeoData, hero_slug, load_seo_data_with_matchups, pages, payloads};
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::ctx::Ctx;
use crate::error::{ApiError, ApiResult};
use crate::routes::basic::{public_text, revalidated_bytes};
use crate::state::{AppState, blocking};

/// Used when the frontend is not built (tests, API-only runs).
const BARE_SHELL: &str = "<!doctype html>\n<html lang=\"th\">\n  <head>\n    <meta charset=\"UTF-8\" />\n  </head>\n  <body>\n    <div id=\"root\"></div>\n  </body>\n</html>\n";
const HTML: &str = "text/html; charset=utf-8";
/// Like every page of the app: the HTML names the hashed bundles.
const PAGE_CACHE: &str = "no-cache";
const CACHE: &str = "public, max-age=3600";
const COUNTER_PAGES_MAX: usize = 256;

/// A JSON body (zero-copy `Bytes` clone) and its weak ETag.
type Payload = (Bytes, String);

/// Precomputed pro-pools JSON bytes (zero-copy `Bytes` clone), weak ETag, and compact SSR summary.
type ProPoolsPayload = (Bytes, String, ProPoolsSummary);

/// Cached `index.html` text and its SHA-256 hex key, validated by file `(mtime, len)`.
#[derive(Clone)]
struct CachedShell {
    stamp: (std::time::SystemTime, u64),
    text: String,
    key: String,
}

/// The SEO data and every rendered page or payload, built on first use.
#[derive(Default)]
pub struct SeoState {
    data: OnceLock<Result<SeoData, String>>,
    asset_hrefs: Mutex<HashMap<String, String>>,
    shell_cache: Mutex<Option<CachedShell>>,
    /// Keyed by the shell's hash (at most 2, like the Python cache).
    tier_pages: Mutex<IndexMap<String, Bytes>>,
    meta_pages: Mutex<IndexMap<String, Bytes>>,
    pro_pools_pages: Mutex<IndexMap<String, Bytes>>,
    meta_explorer: Mutex<IndexMap<String, Payload>>,
    meta_explorer_build: Mutex<()>,
    pro_pools: OnceLock<Result<ProPoolsPayload, String>>,
    counter_pages: Mutex<IndexMap<(String, String), Bytes>>,
    counters: Mutex<IndexMap<String, Option<Payload>>>,
    tier_stats: OnceLock<Result<Payload, String>>,
}

fn data(st: &AppState) -> ApiResult<&SeoData> {
    let built = st.seo.data.get_or_init(|| {
        let details: Vec<Value> = serde_json::from_slice::<Value>(&st.heroes_json_dev.0)
            .ok()
            .and_then(|v| v.get("hero_details").and_then(Value::as_array).cloned())
            .unwrap_or_default();
        let cards = public_text(st, "hero_cards.json")
            .and_then(|t| serde_json::from_str::<Value>(&t).ok())
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default();
        let meta = st.dataset_metadata();
        let updated_at = meta.as_ref().and_then(|m| m.get("updated_at")).and_then(Value::as_str);
        let matchups = st.matchups();
        load_seo_data_with_matchups(&st.config.base_dir, &details, &cards, updated_at, &matchups)
            .map_err(|e| e.to_string())
    });
    built.as_ref().map_err(|e| {
        eprintln!("SEO data failed to load: {e}");
        ApiError::new(500, "Internal Server Error")
    })
}

/// A public asset's URL with an 8-character content hash, fixed at its first use.
fn asset_href(st: &AppState, name: &str) -> String {
    let mut hrefs = st.seo.asset_hrefs.lock().unwrap_or_else(|p| p.into_inner());
    hrefs
        .entry(name.to_string())
        .or_insert_with(|| {
            let content = public_text(st, name).unwrap_or_default();
            format!("/{name}?v={}", &hex::encode(Sha256::digest(content.as_bytes()))[..8])
        })
        .clone()
}

fn shell_with_key(st: &AppState) -> (String, String) {
    let candidates = [st.config.frontend_dist().join("index.html"), st.config.frontend_dir().join("index.html")];
    for path in candidates {
        let Ok(meta) = std::fs::metadata(&path) else { continue };
        if !meta.is_file() {
            continue;
        }
        if let Ok(mtime) = meta.modified() {
            let stamp = (mtime, meta.len());
            if let Some(hit) = st.seo.shell_cache.lock().unwrap_or_else(|p| p.into_inner()).as_ref()
                && hit.stamp == stamp
            {
                return (hit.text.clone(), hit.key.clone());
            }
            if let Ok(text) = std::fs::read_to_string(&path) {
                let key = hex::encode(Sha256::digest(text.as_bytes()));
                *st.seo.shell_cache.lock().unwrap_or_else(|p| p.into_inner()) =
                    Some(CachedShell { stamp, text: text.clone(), key: key.clone() });
                return (text, key);
            }
        }
    }
    // Never cache the fallback BARE_SHELL so a freshly built index.html is picked up immediately.
    let text = BARE_SHELL.to_string();
    let key = hex::encode(Sha256::digest(text.as_bytes()));
    (text, key)
}

fn with_headers(status: StatusCode, body: Bytes, content_type: &'static str, cache: &'static str) -> Response {
    let mut r = (status, body).into_response();
    let h = r.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    r
}

fn redirect(location: &str) -> Response {
    let mut r = StatusCode::MOVED_PERMANENTLY.into_response();
    let h = r.headers_mut();
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static(CACHE));
    h.insert(header::LOCATION, HeaderValue::from_str(location).unwrap_or(HeaderValue::from_static("/tier")));
    r
}

fn remember<K: std::hash::Hash + Eq, V: Clone>(
    map: &Mutex<IndexMap<K, V>>,
    key: K,
    max: usize,
    make: impl FnOnce() -> V,
) -> V {
    if let Some(v) = map.lock().unwrap_or_else(|p| p.into_inner()).get(&key) {
        return v.clone();
    }
    // Build outside the cache mutex so concurrent cache hits are never blocked.
    let v = make();
    let mut m = map.lock().unwrap_or_else(|p| p.into_inner());
    if let Some(existing) = m.get(&key) {
        return existing.clone();
    }
    if m.len() >= max {
        m.shift_remove_index(0);
    }
    m.insert(key, v.clone());
    v
}

/// Like [`remember`], but a miss (`None`) is not kept: unknown names must not push real entries out of the cache.
fn remember_found<K: std::hash::Hash + Eq, V: Clone>(
    map: &Mutex<IndexMap<K, Option<V>>>,
    key: K,
    max: usize,
    make: impl FnOnce() -> Option<V>,
) -> Option<V> {
    if let Some(v) = map.lock().unwrap_or_else(|p| p.into_inner()).get(&key) {
        return v.clone();
    }
    let v = make()?;
    remember(map, key, max, || Some(v.clone()))
}

pub async fn tier_page(State(st): State<Arc<AppState>>) -> ApiResult<Response> {
    blocking(&st, move |st| {
        let data = data(st)?;
        let (shell, skey) = shell_with_key(st);
        let page = remember(&st.seo.tier_pages, skey, 2, || {
            Bytes::from(pages::render_tier_list(
                &shell,
                data,
                &asset_href(st, "seo.css"),
                &asset_href(st, "seo-tier-startup.js"),
            ))
        });
        Ok(with_headers(StatusCode::OK, page, HTML, PAGE_CACHE))
    })
    .await
}

pub async fn meta_page(State(st): State<Arc<AppState>>) -> ApiResult<Response> {
    blocking(&st, move |st| {
        let data = data(st)?;
        let (shell, skey) = shell_with_key(st);
        let page = remember(&st.seo.meta_pages, skey, 2, || {
            Bytes::from(pages::render_meta_explorer(
                &shell,
                data,
                &asset_href(st, "seo.css"),
                &asset_href(st, "seo-tier-startup.js"),
            ))
        });
        Ok(with_headers(StatusCode::OK, page, HTML, PAGE_CACHE))
    })
    .await
}

fn pro_pools_cached(st: &AppState) -> ApiResult<&ProPoolsPayload> {
    let built = st.seo.pro_pools.get_or_init(|| {
        load_pro_pools_artifact(&st.config.data_dir())
            .map(|(raw, summary)| {
                let etag = format!("W/\"{}\"", &hex::encode(Sha256::digest(&raw))[..20]);
                (Bytes::from(raw), etag, summary)
            })
            .map_err(|e| e.to_string())
    });
    built.as_ref().map_err(|e| {
        eprintln!("Pro hero pools artifact failed to load: {e}");
        ApiError::new(500, "Internal Server Error")
    })
}

pub async fn pro_pools_page(State(st): State<Arc<AppState>>) -> ApiResult<Response> {
    blocking(&st, move |st| {
        let (_, _, summary) = pro_pools_cached(st)?;
        let (shell, skey) = shell_with_key(st);
        let page = remember(&st.seo.pro_pools_pages, skey, 2, || {
            Bytes::from(pages::render_pro_pools(
                &shell,
                summary,
                &asset_href(st, "seo.css"),
                &asset_href(st, "seo-tier-startup.js"),
            ))
        });
        Ok(with_headers(StatusCode::OK, page, HTML, PAGE_CACHE))
    })
    .await
}

pub async fn pro_pools_redirect() -> Response {
    redirect("/pro-pools")
}

pub async fn pro_pools(State(st): State<Arc<AppState>>, ctx: Ctx) -> ApiResult<Response> {
    blocking(&st, move |st| {
        let (body, etag, _) = pro_pools_cached(st)?;
        Ok(revalidated_bytes(&ctx, body, etag))
    })
    .await
}

pub async fn meta_redirect() -> Response {
    redirect("/meta")
}

pub async fn meta_explorer(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    Query(params): Query<HashMap<String, String>>,
) -> ApiResult<Response> {
    blocking(&st, move |st| {
        let Some(league) = normalize_meta_league(params.get("league").map(String::as_str)) else {
            return Err(ApiError::new(422, "invalid_league"));
        };
        let cached = st.seo.meta_explorer.lock().unwrap_or_else(|p| p.into_inner()).get(league).cloned();
        let (body, etag) = match cached {
            Some(pair) => pair,
            None => {
                let _build_guard = st.seo.meta_explorer_build.lock().unwrap_or_else(|p| p.into_inner());
                if let Some(pair) = st.seo.meta_explorer.lock().unwrap_or_else(|p| p.into_inner()).get(league).cloned()
                {
                    pair
                } else {
                    let value = build_meta_explorer(&st.config.data_dir(), league).map_err(|e| {
                        eprintln!("Meta explorer failed: {e}");
                        ApiError::new(500, "Internal Server Error")
                    })?;
                    let pair = payload_and_etag(&value);
                    st.seo
                        .meta_explorer
                        .lock()
                        .unwrap_or_else(|p| p.into_inner())
                        .insert(league.to_string(), pair.clone());
                    pair
                }
            }
        };
        Ok(revalidated_bytes(&ctx, &body, &etag))
    })
    .await
}

pub async fn tier_redirect() -> Response {
    redirect("/tier")
}

pub async fn counter_page(State(st): State<Arc<AppState>>, UrlPath(slug): UrlPath<String>) -> ApiResult<Response> {
    blocking(&st, move |st| {
        let data = data(st)?;
        if let Some(hero) = data.by_slug(&slug) {
            let (shell, skey) = shell_with_key(st);
            let page = remember(&st.seo.counter_pages, (skey, slug.clone()), COUNTER_PAGES_MAX, || {
                Bytes::from(pages::render_counter(&shell, data, hero, &asset_href(st, "seo.css")))
            });
            return Ok(with_headers(StatusCode::OK, page, HTML, PAGE_CACHE));
        }
        // Old names, capitals, spaces and a trailing slash move to the one canonical URL.
        let names = if slug.trim_end_matches('/').contains('/') {
            vec![]
        } else {
            st.predictor.resolve_heroes(std::slice::from_ref(&slug)).unwrap_or_default()
        };
        match names.first().and_then(|n| data.by_slug(&hero_slug(n))) {
            Some(hero) => Ok(redirect(&pages::counter_path(hero))),
            None => {
                let (shell, _) = shell_with_key(st);
                let page = Bytes::from(pages::render_not_found(&shell, &asset_href(st, "seo.css")));
                Ok(with_headers(StatusCode::NOT_FOUND, page, HTML, PAGE_CACHE))
            }
        }
    })
    .await
}

fn payload_and_etag(v: &Value) -> Payload {
    let raw = dumps_compact(v).into_bytes();
    let etag = format!("W/\"{}\"", &hex::encode(Sha256::digest(&raw))[..20]);
    (Bytes::from(raw), etag)
}

pub async fn hero_counters(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    UrlPath(hero): UrlPath<String>,
) -> ApiResult<Response> {
    blocking(&st, move |st| {
        let data = data(st)?;
        let cached = remember_found(&st.seo.counters, hero.clone(), COUNTER_PAGES_MAX, || {
            payloads::hero_counters(data, &hero).map(|v| payload_and_etag(&v))
        });
        let Some((body, etag)) = cached else { return Err(ApiError::new(404, "unknown_hero")) };
        Ok(revalidated_bytes(&ctx, &body, &etag))
    })
    .await
}

pub async fn tier_stats(State(st): State<Arc<AppState>>, ctx: Ctx) -> ApiResult<Response> {
    blocking(&st, move |st| {
        let data = data(st)?;
        let built = st.seo.tier_stats.get_or_init(|| {
            payloads::tier_stats(data, &st.config.data_dir()).map(|v| payload_and_etag(&v)).map_err(|e| e.to_string())
        });
        let (body, etag) = built.as_ref().map_err(|e| {
            eprintln!("Tier stats failed: {e}");
            ApiError::new(500, "Internal Server Error")
        })?;
        Ok(revalidated_bytes(&ctx, body, etag))
    })
    .await
}

pub async fn sitemap(State(st): State<Arc<AppState>>) -> ApiResult<Response> {
    blocking(&st, move |st| {
        let pp_lastmod = pro_pools_cached(st).ok().map(|(_, _, s)| s.source_updated_at.as_str());
        let body = Bytes::from(pages::render_sitemap_with_pro_pools(data(st)?, pp_lastmod));
        Ok(with_headers(StatusCode::OK, body, "application/xml; charset=utf-8", CACHE))
    })
    .await
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use indexmap::IndexMap;

    use super::remember_found;

    #[test]
    fn unknown_names_do_not_push_cached_heroes_out() {
        let cache: Mutex<IndexMap<String, Option<u32>>> = Mutex::default();
        assert_eq!(remember_found(&cache, "florentino".into(), 2, || Some(1)), Some(1));
        for i in 0..10 {
            assert_eq!(remember_found(&cache, format!("bogus-{i}"), 2, || None), None);
        }
        // Still cached: the maker is not called again.
        assert_eq!(remember_found(&cache, "florentino".into(), 2, || panic!("evicted")), Some(1));
        assert_eq!(cache.lock().unwrap().len(), 1);
    }
}
