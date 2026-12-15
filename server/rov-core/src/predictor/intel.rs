//! Ban -> pick and pick -> phase-2 ban statistics from pro games (port of `_build_ban_pick_intel_tables` and
//! `_sum_contributions` in `src/backend/predictor.py`).

use anyhow::Result;
use indexmap::IndexMap;
use serde_json::Value;
use std::collections::HashMap;
use std::path::Path;

/// `[source * n + target]` float32 tables.
pub struct IntelTables {
    pub ban_to_pick: Vec<f32>,
    pub pick_to_ban: Vec<f32>,
}

fn hero_list(m: &Value, key: &str) -> Vec<String> {
    m.get(key)
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
        .unwrap_or_default()
}

fn text(m: &Value, key: &str) -> String {
    m.get(key).and_then(Value::as_str).unwrap_or("").to_string()
}

/// Python `int(m["year"])` for a string or number year.
fn year(m: &Value) -> Option<i64> {
    match m.get("year")? {
        Value::String(s) => s.trim().parse().ok(),
        Value::Number(n) => n.as_i64(),
        _ => None,
    }
}

pub fn build_intel_tables(
    training_path: &Path,
    archive_path: &Path,
    hero_to_id: &IndexMap<String, usize>,
    n: usize,
) -> Result<IntelTables> {
    let mut out = IntelTables { ban_to_pick: vec![0.0; n * n], pick_to_ban: vec![0.0; n * n] };
    let path = if training_path.exists() { training_path } else { archive_path };
    if !path.exists() {
        return Ok(out);
    }
    let raw: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(path)?)?;
    let mut matches: Vec<&Value> = raw
        .iter()
        .filter(|m| match year(m) {
            Some(y) if m.get("year").is_some() => y >= 2025,
            _ if m.get("year").is_some() => false,
            _ => !(text(m, "series_id").contains("2024") || text(m, "date").contains("2024")),
        })
        .collect();
    if matches.is_empty() {
        matches = raw.iter().collect();
    }
    let n_team_games = (matches.len() * 2).max(1) as f64;
    let ids = |names: &[String]| -> Vec<usize> { names.iter().filter_map(|h| hero_to_id.get(h).copied()).collect() };

    let mut ban_cnt = vec![0i64; n];
    let mut p2ban_cnt = vec![0i64; n];
    let mut pick_cnt = vec![0i64; n];
    let mut co_ban_pick = vec![0i64; n * n];
    let mut co_pick_p2ban = vec![0i64; n * n];
    let mut vs_games = vec![0i64; n * n];
    let mut vs_wins = vec![0i64; n * n];
    let mut picks_2026 = vec![0i64; n];

    let dedup = |mut v: Vec<usize>| {
        v.sort_unstable();
        v.dedup();
        v
    };
    for m in &matches {
        let is_2026 =
            year(m) == Some(2026) || text(m, "series_id").contains("2026") || text(m, "date").contains("2026");
        let bw = m.get("blue_win").and_then(Value::as_i64);
        for (side, opp) in [("blue", "red"), ("red", "blue")] {
            let won = if side == "blue" { bw == Some(1) } else { bw == Some(0) };
            let side_bans = hero_list(m, &format!("{side}_bans"));
            let side_picks = hero_list(m, &format!("{side}_picks"));
            let bans = dedup(ids(&side_bans));
            let p2 = dedup(ids(&side_bans[side_bans.len().min(2)..side_bans.len().min(4)]));
            let picks = dedup(ids(&side_picks));
            let opp_picks = dedup(ids(&hero_list(m, &format!("{opp}_picks"))));
            for &b in &bans {
                ban_cnt[b] += 1;
                for &p in &picks {
                    co_ban_pick[b * n + p] += 1;
                }
            }
            for &b in &p2 {
                p2ban_cnt[b] += 1;
            }
            for &p in &picks {
                pick_cnt[p] += 1;
                for &b in &p2 {
                    co_pick_p2ban[p * n + b] += 1;
                }
                for &e in &opp_picks {
                    vs_games[p * n + e] += 1;
                    if won {
                        vs_wins[p * n + e] += 1;
                    }
                }
            }
            if is_2026 {
                for h in &side_picks {
                    if let Some(&id) = hero_to_id.get(h) {
                        picks_2026[id] += 1;
                    }
                }
            }
        }
    }

    let any_active = picks_2026.iter().copied().max().unwrap_or(0) >= 15;
    let active: Vec<bool> = picks_2026.iter().map(|&c| !any_active || c >= 15).collect();

    for b in 0..n {
        for p in 0..n {
            let co = co_ban_pick[b * n + p];
            if b == p || ban_cnt[b] < 20 || pick_cnt[p] < 30 || !active[p] || co < 5 {
                continue;
            }
            let cof = co as f64;
            let lift = cof * n_team_games / (ban_cnt[b] * pick_cnt[p]) as f64;
            if lift < 1.15 {
                continue;
            }
            let games = vs_games[p * n + b];
            let loss_rate = if games >= 5 { 1.0 - vs_wins[p * n + b] as f64 / games.max(1) as f64 } else { 0.5 };
            let score = lift * (1.0 + (loss_rate - 0.48).max(0.0) * 3.0) * cof.ln_1p();
            out.ban_to_pick[b * n + p] = score as f32;
        }
    }
    for p in 0..n {
        for b in 0..n {
            let co = co_pick_p2ban[p * n + b];
            if p == b || pick_cnt[p] < 25 || p2ban_cnt[b] < 20 || !active[b] || co < 5 {
                continue;
            }
            let cof = co as f64;
            let lift = cof * n_team_games / (pick_cnt[p] * p2ban_cnt[b]) as f64;
            if lift < 1.15 {
                continue;
            }
            out.pick_to_ban[p * n + b] = (cof.powf(0.75) * lift) as f32;
        }
    }
    Ok(out)
}

/// Sum `table[source, target]` over the source heroes for every available target.
///
/// Returns float32 scores and, per scored target, its top-2 sources (largest first, ties by name descending).
pub fn sum_contributions(
    table: &[f32],
    n: usize,
    hero_to_id: &IndexMap<String, usize>,
    source_names: &[String],
    unavail: &[bool],
    multi_source_bonus: f64,
) -> (Vec<f32>, HashMap<usize, Vec<String>>) {
    let mut scores = vec![0.0f32; n];
    let mut triggers = HashMap::new();
    let mut sources: Vec<&String> = Vec::new();
    for s in source_names {
        if !sources.contains(&s) {
            sources.push(s);
        }
    }
    if sources.is_empty() {
        return (scores, triggers);
    }
    let rows: Vec<&[f32]> = sources.iter().map(|h| &table[hero_to_id[h.as_str()] * n..][..n]).collect();
    let mut order: Vec<usize> = (0..sources.len()).collect();
    for t in 0..n {
        let val = |i: usize| if unavail[t] { 0.0 } else { f64::from(rows[i][t]) };
        order.sort_by(|&a, &b| val(b).total_cmp(&val(a)).then_with(|| sources[b].cmp(sources[a])));
        let mut sum = 0.0f64;
        for &i in &order {
            sum += val(i);
        }
        if multi_source_bonus != 1.0 && sources.len() >= 2 {
            let n_pos = (0..sources.len()).filter(|&i| val(i) > 0.0).count();
            if n_pos >= 2 {
                sum *= multi_source_bonus;
            }
        }
        scores[t] = sum as f32;
        if val(order[0]) > 0.0 {
            let top: Vec<String> =
                order.iter().take(2).filter(|&&i| val(i) > 0.0).map(|&i| sources[i].clone()).collect();
            triggers.insert(t, top);
        }
    }
    (scores, triggers)
}
