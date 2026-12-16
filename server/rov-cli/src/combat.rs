//! `rov-cli combat`: the combat engine over JSON lines, for scripts and tests that are not Rust.
//!
//! Each stdin line is `{"method": ..., "args": {...}}`; each reply is `{"ok": value}` or
//! `{"error": {"error": kind, "msg": text}}`. Builds are the `/combat/stats` build objects. A method that takes a
//! build also returns it as the engine normalized it (`"build"`: aliases resolved, defaults filled).

use std::io::{BufRead, Write};

use anyhow::{Context, Result, anyhow, bail};
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use rov_core::combat::data::{CDR_CAP, auto_skill_levels, compute_kite_params, mitigation_multiplier, normalize_ratio};
use rov_core::combat::duel::{kite_meta, sim_skills_for};
use rov_core::combat::presets::{
    PresetsByHero, STAGE_GOLD_BUDGETS, load_hero_meta_builds, preset_to_build, select_hero_preset,
};
use rov_core::combat::sim::{SimInput, simulate_duel};
use rov_core::combat::skill_damage::combo_has;
use rov_core::combat::{Build, CombatEngine};
use serde_json::{Map, Value, json};

fn build_arg(args: &Map<String, Value>, key: &str) -> Result<Build> {
    let raw = args.get(key).ok_or_else(|| anyhow!("missing {key}"))?;
    serde_json::from_value(raw.clone()).with_context(|| format!("bad build {key}"))
}

fn f(args: &Map<String, Value>, key: &str, default: f64) -> f64 {
    args.get(key).and_then(Value::as_f64).unwrap_or(default)
}

fn s(args: &Map<String, Value>, key: &str) -> String {
    args.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

/// The engine data tables tests read (`level_stats`, `items`, `arcana`, `skills`, `hero_meta`).
fn table(engine: &CombatEngine, name: &str) -> Result<Value> {
    Ok(match name {
        "level_stats" => Value::Object(engine.level_stats.clone()),
        "items" => json!(engine.items),
        "arcana" => json!(engine.arcana),
        "skills" => Value::Object(engine.skills.clone()),
        "hero_meta" => {
            Value::Object(engine.hero_meta.iter().map(|(hero, m)| (hero.clone(), Value::Object(m.to_json()))).collect())
        }
        other => bail!("no table {other}"),
    })
}

fn run(engine: &CombatEngine, method: &str, args: &Map<String, Value>) -> Result<Value> {
    Ok(match method {
        "constants" => {
            let budgets: Map<String, Value> =
                STAGE_GOLD_BUDGETS.iter().map(|(k, v)| (k.to_string(), json!(v))).collect();
            json!({"CDR_CAP": CDR_CAP, "STAGE_GOLD_BUDGETS": budgets})
        }
        "auto_skill_levels" => json!(auto_skill_levels(args.get("level").and_then(Value::as_i64).unwrap_or(1))),
        "mitigation_multiplier" => {
            json!(mitigation_multiplier(
                f(args, "defense", 0.0),
                f(args, "flat_pierce", 0.0),
                f(args, "pct_pierce", 0.0)
            ))
        }
        "normalize_ratio" => json!(normalize_ratio(f(args, "value", 0.0))),
        "table" => table(engine, &s(args, "name"))?,
        "build_stats" => {
            let mut build = build_arg(args, "build")?;
            let stats = engine.build_stats(&mut build)?;
            json!({"result": stats, "build": build})
        }
        "skill_levels_for" => {
            let mut build = build_arg(args, "build")?;
            engine.build_stats(&mut build)?;
            json!(engine.skill_levels_for(&build))
        }
        "skill_damage" | "basic_attack" | "burst" | "procs" => {
            let (mut build, mut target) = (build_arg(args, "build")?, build_arg(args, "target")?);
            let stats = engine.build_stats(&mut build)?;
            let target_stats = engine.build_stats(&mut target)?;
            let rows = engine.skill_damage(&stats, &target_stats, &build, f(args, "target_hp_ratio", 1.0));
            match method {
                "skill_damage" => json!(rows),
                "basic_attack" => json!(CombatEngine::basic_attack(&stats, &target_stats)),
                "burst" => json!(engine.burst(&mut build, &target_stats)?.value),
                _ => {
                    let with_skills = args.get("with_skills").and_then(Value::as_bool).unwrap_or(false);
                    let skills = if with_skills { rows.as_slice() } else { &[] };
                    let procs = engine.procs(&stats, &build, &target_stats, skills);
                    Value::Array(procs.iter().map(|p| p.to_json(&build.hero)).collect())
                }
            }
        }
        "duel" => {
            let (mut a, mut b) = (build_arg(args, "a")?, build_arg(args, "b")?);
            let summary = args.get("include_summary").and_then(Value::as_bool).unwrap_or(true);
            engine.duel(&mut a, &mut b, summary, args.get("scenario").filter(|v| !v.is_null()))?
        }
        "catalog" => engine.catalog(),
        "fast_duel" => fast_duel(engine, build_arg(args, "a")?, build_arg(args, "b")?)?,
        "select_hero_preset" => {
            static PRESETS: OnceLock<Mutex<HashMap<String, PresetsByHero>>> = OnceLock::new();
            let path = s(args, "path");
            let mut cache = PRESETS.get_or_init(Default::default).lock().unwrap();
            let presets =
                cache.entry(path.clone()).or_insert_with(|| load_hero_meta_builds(std::path::Path::new(&path)));
            json!(select_hero_preset(&s(args, "hero"), &s(args, "lane"), presets))
        }
        "preset_to_build" => {
            let preset = args.get("preset").and_then(Value::as_object).ok_or_else(|| anyhow!("missing preset"))?;
            let custom: Option<Vec<String>> = match args.get("custom_items") {
                Some(Value::Array(items)) => Some(items.iter().filter_map(|i| i.as_str().map(String::from)).collect()),
                _ => None,
            };
            let (build, info) =
                preset_to_build(&s(args, "hero"), preset, &s(args, "stage"), &engine.items, custom.as_deref());
            json!([build, info])
        }
        "recommend_matchup_runes" => {
            let level = args.get("level").and_then(Value::as_i64).unwrap_or(1);
            engine.recommend_matchup_runes(&s(args, "my_hero"), &s(args, "enemy_hero"), &s(args, "lane"), level)?
        }
        other => bail!("rov-cli combat has no method {other}"),
    })
}

/// The matchup-discovery duel (`scripts/discover_mechanical_matchups.py`): skills without the duel's default
/// charge, kiting always on, and the combo burst (skills in the combo, or every active slot).
fn fast_duel(engine: &CombatEngine, mut a: Build, mut b: Build) -> Result<Value> {
    let (stats_a, stats_b) = (engine.build_stats(&mut a)?, engine.build_stats(&mut b)?);
    let skills_a = engine.skill_damage(&stats_a, &stats_b, &a, 1.0);
    let skills_b = engine.skill_damage(&stats_b, &stats_a, &b, 1.0);
    let (km_a, km_b) = (kite_meta(engine.hero_meta.get(&a.hero)), kite_meta(engine.hero_meta.get(&b.hero)));
    let ms = |st: &rov_core::combat::build::BuildStats| st.s("movement_speed");
    let kite = |me: &rov_core::combat::build::BuildStats, en: &rov_core::combat::build::BuildStats, mk, ek| {
        compute_kite_params(&me.hero, me.is_ranged, ms(me), &en.hero, en.is_ranged, ms(en), mk, ek, true)
    };
    let (kite_a, kite_b) = (kite(&stats_a, &stats_b, &km_a, &km_b), kite(&stats_b, &stats_a, &km_b, &km_a));
    let input = |stats, skills: &[_], build: &Build, opp| SimInput {
        stats,
        skills: sim_skills_for(skills, build),
        ba: CombatEngine::basic_attack(stats, opp),
        procs: engine.procs(stats, build, opp, skills),
    };
    let sim = simulate_duel(
        engine,
        input(&stats_a, &skills_a, &a, &stats_b),
        input(&stats_b, &skills_b, &b, &stats_a),
        kite_a,
        kite_b,
        &engine.sim_meta(&a),
        &engine.sim_meta(&b),
        None,
    );
    let burst = |rows: &[rov_core::combat::skill_damage::SkillRow], build: &Build| -> f64 {
        rows.iter().filter(|r| combo_has(build, &r.slot)).map(|r| r.final_damage).sum()
    };
    Ok(json!({
        "simulation": sim,
        "burst_a": burst(&skills_a, &a),
        "burst_b": burst(&skills_b, &b),
        "max_hp_a": stats_a.s("max_hp"),
        "max_hp_b": stats_b.s("max_hp"),
    }))
}

fn reply(engine: &CombatEngine, line: &str) -> Value {
    let request: Value = match serde_json::from_str(line) {
        Ok(v) => v,
        Err(e) => return json!({"error": {"error": "BadRequest", "msg": e.to_string()}}),
    };
    let method = request["method"].as_str().unwrap_or_default().to_string();
    let args = request["args"].as_object().cloned().unwrap_or_default();
    match std::panic::catch_unwind(|| run(engine, &method, &args)) {
        Ok(Ok(v)) => json!({"ok": v}),
        // The engine's errors are Python's ValueError.
        Ok(Err(e)) => json!({"error": {"error": "ValueError", "msg": e.to_string()}}),
        Err(_) => json!({"error": {"error": "Panic", "msg": format!("{method} panicked")}}),
    }
}

pub fn main() -> i32 {
    std::panic::set_hook(Box::new(|_| {}));
    let base = std::env::var("ROV_BASE_DIR")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|_| std::env::current_dir().unwrap_or_default());
    let engine = match CombatEngine::load(&base) {
        Ok(e) => e,
        Err(e) => {
            eprintln!("combat engine: {e:#}");
            return 1;
        }
    };
    let stdin = std::io::stdin();
    let mut out = std::io::stdout().lock();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        if writeln!(out, "{}", reply(&engine, &line)).and_then(|_| out.flush()).is_err() {
            break;
        }
    }
    0
}
