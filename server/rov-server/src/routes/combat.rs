//! Combat lab routes (development only), synced combat builds and sample scrim analytics (`routes/combat.py`,
//! combat builds from `routes/sync.py`).

use std::cmp::Ordering;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::{Path as UrlPath, RawQuery, State};
use axum::http::{HeaderValue, header};
use axum::response::{IntoResponse, Response};
use rov_core::combat::build::Build;
use rov_core::combat::engine::CombatEngine;
use serde_json::{Value, json};

use crate::auth::required_user;
use crate::ctx::Ctx;
use crate::error::{ApiError, ApiResult, PyJson};
use crate::model::{self, Extra, Model, Ty, field, opt};
use crate::routes::auth::verify_expected_user;
use crate::schemas::combat::*;
use crate::schemas::common::{int_c, str_c};
use crate::state::{AppState, blocking};
use crate::validate::read_body;

/// `require_development`: the combat lab is not served in production.
fn require_development(st: &AppState) -> ApiResult<()> {
    if st.config.is_production() { Err(ApiError::new(404, "Not Found")) } else { Ok(()) }
}

/// Validate `value` as the response model and send its dump.
fn respond(m: &Model, value: &Value) -> ApiResult<PyJson> {
    model::dump(m, value).map(PyJson::ok).ok_or_else(|| ApiError::new(500, "Internal Server Error"))
}

fn engine_error(e: impl ToString) -> ApiError {
    ApiError::new(422, e.to_string())
}

fn build_of(v: &Value) -> ApiResult<Build> {
    serde_json::from_value(v.clone()).map_err(|e| ApiError::new(500, e.to_string()))
}

pub async fn combat_catalog(State(st): State<Arc<AppState>>) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        require_development(st)?;
        let engine = st.combat_engine()?;
        let catalog = st.combat_catalog.get_or_init(|| engine.catalog());
        respond(&CATALOG_RESP, catalog)
    })
    .await
}

fn stats_value(engine: &CombatEngine, req: &Value) -> ApiResult<Value> {
    let mut build = build_of(&req["build"])?;
    let result = engine.build_stats(&mut build).map_err(engine_error)?;
    let mut out = serde_json::to_value(&result).map_err(engine_error)?;
    if !req["target"].is_null() {
        let mut target_build = build_of(&req["target"])?;
        let target = engine.build_stats(&mut target_build).map_err(engine_error)?;
        let skills = engine.skill_damage(&result, &target, &build, 1.0);
        out["skills"] = serde_json::to_value(&skills).map_err(engine_error)?;
        out["basic_attack"] =
            serde_json::to_value(CombatEngine::basic_attack(&result, &target)).map_err(engine_error)?;
        let burst = engine.burst(&mut build, &target).map_err(engine_error)?;
        out["burst"] = json!(rov_core::pyfloat::py_round(burst.value, 1));
        let procs = engine.procs(&result, &build, &target, &skills);
        out["procs"] = Value::Array(procs.iter().map(|p| p.to_json(&build.hero)).collect());
    }
    Ok(out)
}

pub async fn combat_stats(State(st): State<Arc<AppState>>, ctx: Ctx, body: Bytes) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        require_development(st)?;
        let req = model::body(&COMBAT_STATS_REQ, read_body(&ctx.headers, &body)?)?;
        respond(&STATS_RESP, &stats_value(st.combat_engine()?, &req)?)
    })
    .await
}

pub async fn combat_duel(State(st): State<Arc<AppState>>, ctx: Ctx, body: Bytes) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        require_development(st)?;
        let req = model::body(&COMBAT_DUEL_REQ, read_body(&ctx.headers, &body)?)?;
        let engine = st.combat_engine()?;
        let (mut a, mut b) = (build_of(&req["a"])?, build_of(&req["b"])?);
        let scenario = (!req["scenario"].is_null()).then(|| &req["scenario"]);
        let result = engine.duel(&mut a, &mut b, true, scenario).map_err(engine_error)?;
        respond(&DUEL_RESP, &result)
    })
    .await
}

fn ds_lane() -> Value {
    json!("DS_Lane")
}
fn level_two() -> Value {
    json!(2)
}

static RUNE_QUERY: Model = Model {
    name: "query",
    fields: &[
        field("my_hero", Ty::Str(str_c(None, None))),
        field("enemy_hero", Ty::Str(str_c(None, None))),
        opt("lane", Ty::StrLit(&["DS_Lane", "Jungle", "Mid", "Dragon_Lane", "Roam", "Support"]), ds_lane),
        opt("level", Ty::Int(int_c(false, Some(1), Some(15))), level_two),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub async fn rune_recommendation(State(st): State<Arc<AppState>>, RawQuery(q): RawQuery) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        require_development(st)?;
        let p = model::query(&RUNE_QUERY, q.as_deref())?;
        let s = |k: &str| p[k].as_str().unwrap_or_default().to_string();
        let level = p["level"].as_i64().unwrap_or(2);
        let engine = st.combat_engine()?;
        let result =
            engine.recommend_matchup_runes(&s("my_hero"), &s("enemy_hero"), &s("lane"), level).map_err(engine_error)?;
        respond(&RUNE_RESP, &result)
    })
    .await
}

/// One piece of `_natural_sort_key`: text pieces and digit runs alternate, so like compares with like.
#[derive(PartialEq, Eq)]
enum Piece {
    Text(String),
    Num(String),
}

impl Ord for Piece {
    fn cmp(&self, other: &Self) -> Ordering {
        match (self, other) {
            (Piece::Num(a), Piece::Num(b)) => {
                let (a, b) = (a.trim_start_matches('0'), b.trim_start_matches('0'));
                a.len().cmp(&b.len()).then_with(|| a.cmp(b))
            }
            (Piece::Text(a), Piece::Text(b)) => a.cmp(b),
            (Piece::Text(_), Piece::Num(_)) => Ordering::Less,
            (Piece::Num(_), Piece::Text(_)) => Ordering::Greater,
        }
    }
}

impl PartialOrd for Piece {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

fn natural_key(name: &str) -> Vec<Piece> {
    let mut out = vec![Piece::Text(String::new())];
    for c in name.chars() {
        let digit = c.is_ascii_digit();
        match out.last_mut().unwrap() {
            Piece::Num(s) if digit => s.push(c),
            Piece::Text(s) if !digit => s.extend(c.to_lowercase()),
            _ if digit => out.push(Piece::Num(c.to_string())),
            _ => out.push(Piece::Text(c.to_lowercase().collect())),
        }
    }
    if matches!(out.last(), Some(Piece::Num(_))) {
        out.push(Piece::Text(String::new()));
    }
    out
}

fn skill_key(name: &str) -> (u8, u8, u8, Vec<Piece>) {
    let stem = Path::new(name).file_stem().and_then(|s| s.to_str()).unwrap_or_default().to_lowercase();
    let form = u8::from(["_form2", "_fox", "_awakened"].iter().any(|t| stem.contains(t)));
    let slot =
        [("passive", 0), ("skill1", 1), ("skill2", 2), ("ultimate", 3), ("skill3", 3), ("skill4", 4), ("skill5", 5)]
            .iter()
            .find(|(p, _)| stem.starts_with(p))
            .map_or(9, |(_, r)| *r);
    let variant = if stem.contains("_v2") { 2 } else { u8::from(stem.contains("_cannon")) };
    (form, slot, variant, natural_key(name))
}

/// Image file names in `dir`, sorted by `key`.
fn images<K: Ord>(dir: &Path, key: impl Fn(&str) -> K) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut names: Vec<String> = entries
        .filter_map(|e| e.ok()?.file_name().into_string().ok())
        .filter(|n| {
            let ext = Path::new(n).extension().and_then(|e| e.to_str()).unwrap_or_default().to_lowercase();
            matches!(ext.as_str(), "jpg" | "jpeg" | "png")
        })
        .collect();
    names.sort_by_cached_key(|n| key(n));
    names
}

fn unsafe_name(name: &str) -> bool {
    let trimmed = name.trim();
    trimmed.is_empty() || trimmed == "." || ["..", "/", "\\", ":"].iter().any(|t| name.contains(t))
}

/// `Path.resolve()`: the canonical path, resolving the nearest existing parent when the path itself is missing
/// (canonicalizing only the existing side would compare `\\?\C:\...` with `C:\...` on Windows).
fn resolve(p: &Path) -> PathBuf {
    if let Ok(c) = std::fs::canonicalize(p) {
        return c;
    }
    match (p.parent(), p.file_name()) {
        (Some(parent), Some(name)) if !parent.as_os_str().is_empty() => resolve(parent).join(name),
        _ => p.to_path_buf(),
    }
}

/// `base / name` stays a direct child of `base` once resolved.
fn contained(base: &Path, target: &Path) -> bool {
    resolve(target).parent() == Some(resolve(base).as_path())
}

const HERO_FOLDER_ALIASES: [(&str, &str); 3] = [("Mortos", "Arthur"), ("Celica", "Brunhilda"), ("Riktor", "Richter")];

pub async fn hero_screenshots(State(st): State<Arc<AppState>>, UrlPath(hero): UrlPath<String>) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        require_development(st)?;
        let invalid = || ApiError::new(400, "Invalid hero name");
        if unsafe_name(&hero) {
            return Err(invalid());
        }
        let heroes = st.config.heroes_dir.clone();
        let mut folder =
            HERO_FOLDER_ALIASES.iter().find(|(k, _)| *k == hero).map_or(hero.as_str(), |(_, v)| v).to_string();
        let mut dir: PathBuf = heroes.join(&folder);
        if !dir.is_dir() && heroes.join(&hero).is_dir() {
            dir = heroes.join(&hero);
            folder = hero.clone();
        }
        if !contained(&heroes, &dir) {
            return Err(invalid());
        }
        let (mut skills, mut status) = (Vec::new(), Vec::new());
        if dir.is_dir() {
            skills = images(&dir.join("skill"), skill_key)
                .into_iter()
                .map(|n| format!("/heroes-media/{folder}/skill/{n}"))
                .collect();
            status = images(&dir.join("status"), natural_key)
                .into_iter()
                .map(|n| format!("/heroes-media/{folder}/status/{n}"))
                .collect();
        }
        Ok(PyJson::ok(json!({
            "hero": hero, "folder": folder, "skill_screenshots": skills, "status_screenshots": status,
        })))
    })
    .await
}

pub async fn item_screenshots(State(st): State<Arc<AppState>>, UrlPath(item): UrlPath<String>) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        require_development(st)?;
        let invalid = || ApiError::new(400, "Invalid item name");
        if unsafe_name(&item) {
            return Err(invalid());
        }
        let aliases = &st.combat_engine()?.item_aliases;
        let lower = item.to_lowercase();
        let resolved = aliases
            .get(&item)
            .or_else(|| aliases.iter().rev().find(|(k, _)| k.to_lowercase() == lower).map(|(_, v)| v))
            .cloned()
            .unwrap_or_else(|| item.clone());
        let items_dir = st.config.items_dir.clone();
        let dir = items_dir.join(&resolved);
        if !contained(&items_dir, &dir) {
            return Err(invalid());
        }
        let manifest = &st.item_manifest;
        let pages = manifest.get(&resolved).or_else(|| manifest.get(&item)).cloned().unwrap_or_else(|| json!([]));
        let details = pages.as_array().and_then(|a| a.first()).cloned().unwrap_or(Value::Null);
        let shots: Vec<String> =
            images(&dir, natural_key).into_iter().map(|n| format!("/items-media/{resolved}/{n}")).collect();
        Ok(PyJson::ok(json!({
            "item": item, "folder": resolved, "screenshots": shots, "details": details, "pages_info": pages,
        })))
    })
    .await
}

fn empty_str() -> Value {
    json!("")
}
fn all_opponents() -> Value {
    json!("ALL")
}
fn all_dates() -> Value {
    json!("all")
}
fn split_half() -> Value {
    json!("split_half")
}
fn winter() -> Value {
    json!("rpl-2026-winter")
}

static SAMPLE_QUERY: Model = Model {
    name: "query",
    fields: &[
        opt("team", Ty::Str(str_c(None, Some(32))), empty_str),
        opt("opponent", Ty::Str(str_c(None, Some(32))), all_opponents),
        opt("date_preset", Ty::StrLit(&["all", "last7", "last30"]), all_dates),
        opt("period_mode", Ty::StrLit(&["split_half", "last7_vs_prev"]), split_half),
        opt("dataset", Ty::StrLit(&["rpl-2026-winter", "rpl-2026-summer", "sample-league-2026"]), winter),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub async fn sample_analytics(State(st): State<Arc<AppState>>, ctx: Ctx, RawQuery(q): RawQuery) -> ApiResult<Response> {
    blocking(&st, move |st| {
        let p = model::query(&SAMPLE_QUERY, q.as_deref())?;
        if !st.limiters.sample_analytics.check_and_record(&format!("sample:{}", ctx.client_ip(&st.config))) {
            return Err(ApiError::new(429, "Too many analytics requests. Please slow down."));
        }
        let s = |k: &str| p[k].as_str().unwrap_or_default().to_string();
        let (team, opponent) = (s("team").trim().to_lowercase(), s("opponent").trim().to_lowercase());
        let (preset, mode, dataset) = (s("date_preset"), s("period_mode"), s("dataset"));
        let key = [team.as_str(), &opponent, &preset, &mode, &dataset].join("\u{1f}");
        let cached = st.sample_bodies.lock().unwrap().get(&key).cloned();
        let body = match cached {
            Some(b) => b,
            None => {
                let sa = st
                    .sample_analytics
                    .get_or_init(|| {
                        rov_core::analytics::sample::SampleAnalytics::load(st.repo()).map_err(|e| e.to_string())
                    })
                    .as_ref()
                    .map_err(|_| ApiError::new(500, "Internal Server Error"))?;
                let payload = sa.get(&team, &opponent, &preset, &mode, &dataset).map_err(engine_error)?;
                let body = rov_core::pyjson::dumps_compact(&payload).into_bytes();
                let mut cache = st.sample_bodies.lock().unwrap();
                if cache.len() >= 32 {
                    cache.shift_remove_index(0);
                }
                cache.insert(key, body.clone());
                body
            }
        };
        let mut resp = ([(header::CONTENT_TYPE, HeaderValue::from_static("application/json"))], body).into_response();
        resp.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=300"));
        Ok(resp)
    })
    .await
}

pub async fn get_combat_builds(State(st): State<Arc<AppState>>, ctx: Ctx) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        require_development(st)?;
        let user = required_user(st, &ctx)?;
        verify_expected_user(Some(&user), &ctx)?;
        let empty = || model::dump(&BUILDS_SYNC, &json!({})).unwrap();
        let state = match st.db.get_user_combat_builds(user.id)? {
            Some(raw) if !raw.is_empty() => model::dump(&BUILDS_SYNC, &Value::Object(raw)).unwrap_or_else(empty),
            _ => empty(),
        };
        Ok(PyJson::ok(state))
    })
    .await
}

pub async fn save_combat_builds(State(st): State<Arc<AppState>>, ctx: Ctx, body: Bytes) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        require_development(st)?;
        let user = required_user(st, &ctx)?;
        let builds = model::body(&BUILDS_SYNC, read_body(&ctx.headers, &body)?)?;
        verify_expected_user(Some(&user), &ctx)?;
        let payload = builds.as_object().cloned().unwrap_or_default();
        let updated_at = builds["updatedAt"].as_i64().unwrap_or(0);
        let stored = st.db.save_user_combat_builds(user.id, &payload, updated_at)?;
        respond(&BUILDS_SYNC, &Value::Object(stored))
    })
    .await
}

pub async fn clear_combat_builds(State(st): State<Arc<AppState>>, ctx: Ctx) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        require_development(st)?;
        let user = required_user(st, &ctx)?;
        verify_expected_user(Some(&user), &ctx)?;
        st.db.clear_user_combat_builds(user.id)?;
        Ok(PyJson::ok(model::dump(&BUILDS_SYNC, &json!({})).unwrap()))
    })
    .await
}
