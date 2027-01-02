//! Combat lab routes (development only via sub-router middleware), synced combat builds and sample scrim analytics.

use std::cmp::Ordering;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::extract::{Path as UrlPath, RawQuery, State};
use axum::http::{HeaderValue, header};
use axum::response::{IntoResponse, Response};
use rov_core::catalog::HERO_DATA_ALIASES as HERO_FOLDER_ALIASES;
use rov_core::combat::build::Build;
use rov_core::combat::engine::CombatEngine;
use serde_json::{Value, json};

use crate::ctx::Ctx;
use crate::error::{ApiError, ApiResult, PyJson};
use crate::extract::{AuthUserExt, Validate, ValidatedJson, ValidationErrors, parse_query_i64, parse_query_map};
use crate::routes::auth::verify_expected_user;
use crate::schemas::combat::{CombatBuildsSyncSchema, CombatDuelRequest, CombatStatsRequest};
use crate::state::{AppState, blocking};

const RUNE_LANES: [&str; 6] = ["DS_Lane", "Jungle", "Mid", "Dragon_Lane", "Roam", "Support"];
const SAMPLE_DATE_PRESETS: [&str; 3] = ["all", "last7", "last30"];
const SAMPLE_PERIOD_MODES: [&str; 2] = ["split_half", "last7_vs_prev"];
const SAMPLE_DATASETS: [&str; 3] = ["rpl-2026-winter", "rpl-2026-summer", "sample-league-2026"];

fn engine_error(e: impl ToString) -> ApiError {
    ApiError::new(422, e.to_string())
}

pub async fn combat_catalog(State(st): State<Arc<AppState>>) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let engine = st.combat_engine()?;
        let catalog = st.combat_catalog.get_or_init(|| engine.catalog());
        Ok(PyJson::ok(catalog.clone()))
    })
    .await
}

fn stats_value(engine: &CombatEngine, req: CombatStatsRequest) -> ApiResult<Value> {
    let mut build: Build = req.build.into();
    let result = engine.build_stats(&mut build).map_err(engine_error)?;
    let mut out = serde_json::to_value(&result).map_err(engine_error)?;
    if let Some(target_req) = req.target {
        let mut target_build: Build = target_req.into();
        let target = engine.build_stats(&mut target_build).map_err(engine_error)?;
        let skills = engine.skill_damage(&result, &target, &build, 1.0);
        out["skills"] = serde_json::to_value(&skills).map_err(engine_error)?;
        out["basic_attack"] =
            serde_json::to_value(CombatEngine::basic_attack(&result, &target)).map_err(engine_error)?;
        let burst = engine.burst(&mut build, &target).map_err(engine_error)?;
        out["burst"] = json!(rov_core::pyfloat::py_round(burst.value, 1));
        let procs = engine.procs(&result, &build, &target, &skills);
        out["procs"] = Value::Array(procs.iter().map(|p| p.to_json(&build.hero)).collect());
    } else {
        out["skills"] = Value::Null;
        out["basic_attack"] = Value::Null;
        out["burst"] = Value::Null;
        out["procs"] = Value::Null;
    }
    Ok(out)
}

pub async fn combat_stats(
    State(st): State<Arc<AppState>>,
    ValidatedJson(req): ValidatedJson<CombatStatsRequest>,
) -> ApiResult<PyJson> {
    blocking(&st, move |st| Ok(PyJson::ok(stats_value(st.combat_engine()?, req)?))).await
}

pub async fn combat_duel(
    State(st): State<Arc<AppState>>,
    ValidatedJson(req): ValidatedJson<CombatDuelRequest>,
) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let engine = st.combat_engine()?;
        let mut a: Build = req.a.into();
        let mut b: Build = req.b.into();
        let scenario_val = req
            .scenario
            .map(|s| serde_json::to_value(&s).map_err(|e| ApiError::new(500, e.to_string())))
            .transpose()?;
        let result = engine.duel(&mut a, &mut b, true, scenario_val.as_ref()).map_err(engine_error)?;
        Ok(PyJson::ok(result))
    })
    .await
}

pub async fn rune_recommendation(State(st): State<Arc<AppState>>, RawQuery(q): RawQuery) -> ApiResult<PyJson> {
    let query = parse_query_map(q.as_deref());
    let mut errs = ValidationErrors::new();
    let my_hero = match query.get("my_hero") {
        Some(v) => v.clone(),
        None => {
            errs.push("missing", &["query", "my_hero"], "Field required");
            String::new()
        }
    };
    let enemy_hero = match query.get("enemy_hero") {
        Some(v) => v.clone(),
        None => {
            errs.push("missing", &["query", "enemy_hero"], "Field required");
            String::new()
        }
    };
    let lane = query.get("lane").cloned().unwrap_or_else(|| "DS_Lane".into());
    if !RUNE_LANES.contains(&lane.as_str()) {
        errs.push("literal_error", &["query", "lane"], "Invalid lane");
    }
    errs.finish()?;
    let level = parse_query_i64(&query, "level", 2, 1, 15)?;
    blocking(&st, move |st| {
        let engine = st.combat_engine()?;
        let result = engine.recommend_matchup_runes(&my_hero, &enemy_hero, &lane, level).map_err(engine_error)?;
        Ok(PyJson::ok(result))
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

fn resolve(p: &Path) -> PathBuf {
    if let Ok(c) = std::fs::canonicalize(p) {
        return c;
    }
    match (p.parent(), p.file_name()) {
        (Some(parent), Some(name)) if !parent.as_os_str().is_empty() => resolve(parent).join(name),
        _ => p.to_path_buf(),
    }
}

fn contained(base: &Path, target: &Path) -> bool {
    resolve(target).parent() == Some(resolve(base).as_path())
}

pub async fn hero_screenshots(State(st): State<Arc<AppState>>, UrlPath(hero): UrlPath<String>) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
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

pub async fn sample_analytics(State(st): State<Arc<AppState>>, ctx: Ctx, RawQuery(q): RawQuery) -> ApiResult<Response> {
    let query = parse_query_map(q.as_deref());
    let mut errs = ValidationErrors::new();
    let team_raw = query.get("team").cloned().unwrap_or_default();
    let opp_raw = query.get("opponent").cloned().unwrap_or_else(|| "ALL".into());
    let preset = query.get("date_preset").cloned().unwrap_or_else(|| "all".into());
    let mode = query.get("period_mode").cloned().unwrap_or_else(|| "split_half".into());
    let dataset = query.get("dataset").cloned().unwrap_or_else(|| "rpl-2026-winter".into());
    if team_raw.chars().count() > 32 {
        errs.push("string_too_long", &["query", "team"], "team must be at most 32 characters");
    }
    if opp_raw.chars().count() > 32 {
        errs.push("string_too_long", &["query", "opponent"], "opponent must be at most 32 characters");
    }
    if !SAMPLE_DATE_PRESETS.contains(&preset.as_str()) {
        errs.push("literal_error", &["query", "date_preset"], "Invalid date_preset");
    }
    if !SAMPLE_PERIOD_MODES.contains(&mode.as_str()) {
        errs.push("literal_error", &["query", "period_mode"], "Invalid period_mode");
    }
    if !SAMPLE_DATASETS.contains(&dataset.as_str()) {
        errs.push("literal_error", &["query", "dataset"], "Invalid dataset");
    }
    errs.finish()?;

    blocking(&st, move |st| {
        if !st.limiters.sample_analytics.check_and_record(&format!("sample:{}", ctx.client_ip(&st.config))) {
            return Err(ApiError::new(429, "Too many analytics requests. Please slow down."));
        }
        let (team, opponent) = (team_raw.trim().to_lowercase(), opp_raw.trim().to_lowercase());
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
                let body = axum::body::Bytes::from(rov_core::pyjson::dumps_compact(&payload).into_bytes());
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

fn parse_stored_builds(raw: Option<rov_db::Obj>) -> Value {
    let default_val = || serde_json::to_value(CombatBuildsSyncSchema::default()).unwrap();
    let Some(map) = raw.filter(|m| !m.is_empty()) else {
        return default_val();
    };
    serde_json::from_value::<CombatBuildsSyncSchema>(Value::Object(map))
        .ok()
        .and_then(|mut s| s.validate().ok().and_then(|()| serde_json::to_value(&s).ok()))
        .unwrap_or_else(default_val)
}

pub async fn get_combat_builds(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    AuthUserExt(user): AuthUserExt,
) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        verify_expected_user(Some(&user), &ctx)?;
        let raw = st.db.get_user_combat_builds(user.id)?;
        Ok(PyJson::ok(parse_stored_builds(raw)))
    })
    .await
}

pub async fn save_combat_builds(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    AuthUserExt(user): AuthUserExt,
    ValidatedJson(builds): ValidatedJson<CombatBuildsSyncSchema>,
) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        verify_expected_user(Some(&user), &ctx)?;
        let updated_at = builds.updatedAt;
        let payload = serde_json::to_value(&builds)
            .map_err(|_| ApiError::new(500, "Internal Server Error"))?
            .as_object()
            .cloned()
            .unwrap_or_default();
        let stored = st.db.save_user_combat_builds(user.id, &payload, updated_at)?;
        let validated: CombatBuildsSyncSchema =
            serde_json::from_value(Value::Object(stored)).map_err(|_| ApiError::new(500, "Internal Server Error"))?;
        Ok(PyJson::ok(serde_json::to_value(&validated).map_err(|_| ApiError::new(500, "Internal Server Error"))?))
    })
    .await
}

pub async fn clear_combat_builds(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    AuthUserExt(user): AuthUserExt,
) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        verify_expected_user(Some(&user), &ctx)?;
        st.db.clear_user_combat_builds(user.id)?;
        Ok(PyJson::ok(serde_json::to_value(CombatBuildsSyncSchema::default()).unwrap()))
    })
    .await
}
