//! Combat engine (stats, skill damage, duels, terrain, rune recommendations) snapshot.
//! Snapshot first recorded from the Python backend; `UPDATE_SNAPSHOTS=1` rewrites it (see `common/mod.rs`).

use rov_core::combat::{Build, CombatEngine};
use serde_json::{Value, json};

mod common;
use common::{diff, read_fixture, repo, updating, write_fixture};

const PASSTHROUGH: [&str; 7] =
    ["description", "desc_th", "icon_url", "base_damage", "scaling", "max_damage", "max_scaling"];

fn strip_rows(rows: &mut Value) {
    for r in rows.as_array_mut().into_iter().flatten() {
        if let Some(m) = r.as_object_mut() {
            for k in PASSTHROUGH {
                m.shift_remove(k);
            }
        }
    }
}

fn build(v: &Value) -> Build {
    serde_json::from_value(v.clone()).unwrap()
}

fn err(e: anyhow::Error) -> Value {
    json!({ "error": format!("ValueError: {e}") })
}

fn stats_case(eng: &CombatEngine, c: &Value) -> anyhow::Result<Value> {
    let (mut a, mut d) = (build(&c["a"]), build(&c["b"]));
    let st = eng.build_stats(&mut a)?;
    let tg = eng.build_stats(&mut d)?;
    let ratio = c["out"]["ratio"].as_f64().unwrap_or(1.0);
    let mut rows = serde_json::to_value(eng.skill_damage(&st, &tg, &a, ratio))?;
    strip_rows(&mut rows);
    let burst = eng.burst(&mut build(&c["a"]), &tg)?;
    let burst = if burst.empty { json!(0) } else { json!(burst.value) };
    Ok(json!({
        "stats": st,
        "ratio": ratio,
        "skills": rows,
        "basic_attack": CombatEngine::basic_attack(&st, &tg),
        "burst": burst,
    }))
}

fn duel_case(eng: &CombatEngine, c: &Value) -> anyhow::Result<Value> {
    let summary = c["summary"].as_bool().unwrap_or(false);
    let scenario = c.get("scenario").filter(|v| !v.is_null());
    let mut res = eng.duel(&mut build(&c["a"]), &mut build(&c["b"]), summary, scenario)?;
    if summary {
        for side in ["a", "b"] {
            strip_rows(&mut res[side]["skills"]);
        }
    }
    Ok(res)
}

#[test]
fn combat_matches_snapshot() {
    let mut fx = read_fixture("combat_cases.json");
    let eng = CombatEngine::load(&repo()).unwrap();
    let mut failures = Vec::new();
    let mut steps = 0;
    for (i, c) in fx["cases"].as_array_mut().unwrap().iter_mut().enumerate() {
        let kind = c["kind"].as_str().unwrap();
        let got = match kind {
            "stats" => stats_case(&eng, c),
            "duel" => duel_case(&eng, c),
            _ => eng.recommend_matchup_runes(
                c["my_hero"].as_str().unwrap(),
                c["enemy_hero"].as_str().unwrap(),
                c["lane"].as_str().unwrap(),
                c["level"].as_i64().unwrap(),
            ),
        }
        .unwrap_or_else(err);
        if updating() {
            c["out"] = got;
            continue;
        }
        diff(&c["out"], &got, &format!("{kind}{i}"), &mut failures, &mut steps);
    }
    if updating() {
        write_fixture("combat_cases.json", &fx);
        return;
    }
    eprintln!("mismatches={} float steps={steps}", failures.len());
    for f in failures.iter().take(40) {
        eprintln!("{f}");
    }
    assert!(failures.is_empty());
}
