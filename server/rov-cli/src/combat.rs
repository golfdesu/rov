//! `rov-cli combat`: the combat engine over JSON lines, for scripts and tests that are not Rust.
//!
//! Each stdin line is `{"method": ..., "args": {...}}`; each reply is `{"ok": value}` or
//! `{"error": {"error": kind, "msg": text}}`. Builds are the `/combat/stats` build objects. A method that takes a
//! build also returns it as the engine normalized it (`"build"`: aliases resolved, defaults filled).

use std::io::{BufRead, Write};

use anyhow::{Context, Result, anyhow, bail};
use rov_core::combat::data::{CDR_CAP, auto_skill_levels, mitigation_multiplier, normalize_ratio};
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
        "constants" => json!({"CDR_CAP": CDR_CAP}),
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
        "recommend_matchup_runes" => {
            let level = args.get("level").and_then(Value::as_i64).unwrap_or(1);
            engine.recommend_matchup_runes(&s(args, "my_hero"), &s(args, "enemy_hero"), &s(args, "lane"), level)?
        }
        other => bail!("rov-cli combat has no method {other}"),
    })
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
