//! Pro Meta Explorer aggregations from production-shipped match and pro CSV datasets.

use std::collections::HashMap;
use std::path::Path;

use anyhow::{Context, Result};
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::league::encode_league_id;
use crate::pyfloat::py_round;

pub const AVAILABLE_LEAGUES: [&str; 5] = ["ALL", "RPL", "GCS", "AOG", "INTL"];
const CANONICAL_LANES: [&str; 5] = ["DS_Lane", "Jungle", "Mid", "Dragon_Lane", "Roam"];
const MIN_HERO_WR_GAMES: u64 = 5;
const MIN_PAIR_GAMES: u64 = 5;

#[derive(Deserialize)]
struct TrainingMatch {
    #[serde(default)]
    league: String,
    #[serde(default)]
    year: Value,
    #[serde(default)]
    blue_win: Value,
    #[serde(default)]
    blue_bans: Vec<String>,
    #[serde(default)]
    red_bans: Vec<String>,
    #[serde(default)]
    blue_picks: Vec<String>,
    #[serde(default)]
    red_picks: Vec<String>,
    #[serde(default)]
    is_true_order: bool,
}

fn league_code_of(raw: &str) -> &'static str {
    match encode_league_id(raw) {
        0 => "RPL",
        1 => "AOG",
        2 => "GCS",
        _ => "INTL",
    }
}

pub fn normalize_meta_league(raw: Option<&str>) -> Option<&'static str> {
    let clean = raw.unwrap_or("ALL").trim().to_uppercase();
    match clean.as_str() {
        "" | "ALL" | "GLOBAL" => Some("ALL"),
        "RPL" => Some("RPL"),
        "GCS" => Some("GCS"),
        "AOG" => Some("AOG"),
        "INTL" | "APL" | "AIC" => Some("INTL"),
        _ => None,
    }
}

fn load_csv_duos(path: &Path, limit: usize) -> Result<Vec<Value>> {
    if !path.is_file() {
        return Ok(vec![]);
    }
    let text = std::fs::read_to_string(path).with_context(|| format!("reading {}", path.display()))?;
    let mut rdr = csv::Reader::from_reader(text.trim_start_matches('\u{feff}').as_bytes());
    let headers = rdr.headers()?.clone();
    let idx = |name: &str| headers.iter().position(|h| h == name);
    let mut out = Vec::new();
    for rec in rdr.records().take(limit) {
        let rec = rec?;
        let get = |name: &str| idx(name).and_then(|i| rec.get(i)).unwrap_or("").trim();
        let hero_a = get("Hero_A");
        let hero_b = get("Hero_B");
        if hero_a.is_empty() || hero_b.is_empty() {
            continue;
        }
        let games = get("Games_Together").parse::<f64>().unwrap_or(0.0).trunc() as u64;
        let wins = get("Wins").parse::<f64>().unwrap_or(0.0).trunc() as u64;
        let wr = get("Raw_Duo_WR").parse::<f64>().unwrap_or(0.0) * 100.0;
        let lift = get("Synergy_Delta2_Lift").parse::<f64>().unwrap_or(0.0) * 100.0;
        out.push(json!({
            "hero_a": hero_a,
            "hero_b": hero_b,
            "lane_pair": get("Primary_Lane_Pair"),
            "games": games,
            "wins": wins,
            "win_rate_pct": py_round(wr, 1),
            "lift_pct": py_round(lift, 1),
            "mechanism": get("Synergy_Mechanism"),
        }));
    }
    Ok(out)
}

fn load_csv_counters(path: &Path, limit: usize) -> Result<Vec<Value>> {
    if !path.is_file() {
        return Ok(vec![]);
    }
    let text = std::fs::read_to_string(path).with_context(|| format!("reading {}", path.display()))?;
    let mut rdr = csv::Reader::from_reader(text.trim_start_matches('\u{feff}').as_bytes());
    let headers = rdr.headers()?.clone();
    let idx = |name: &str| headers.iter().position(|h| h == name);
    let mut out = Vec::new();
    for rec in rdr.records().take(limit) {
        let rec = rec?;
        let get = |name: &str| idx(name).and_then(|i| rec.get(i)).unwrap_or("").trim();
        let counter_hero = get("Counter_Hero");
        let target_hero = get("Target_Enemy_Hero");
        if counter_hero.is_empty() || target_hero.is_empty() {
            continue;
        }
        let games = get("Matchup_Games").parse::<f64>().unwrap_or(0.0).trunc() as u64;
        let wins = get("Wins_vs_Target").parse::<f64>().unwrap_or(0.0).trunc() as u64;
        let wr = get("Raw_WR_vs_Target").parse::<f64>().unwrap_or(0.0) * 100.0;
        let lift = get("Counter_Delta2_Lift").parse::<f64>().unwrap_or(0.0) * 100.0;
        let same_lane_games = get("Same_Lane_Games").parse::<f64>().unwrap_or(0.0).trunc() as u64;
        let same_lane_wr = if same_lane_games > 0 {
            Some(py_round(get("Same_Lane_WR").parse::<f64>().unwrap_or(0.0) * 100.0, 1))
        } else {
            None
        };
        out.push(json!({
            "counter_hero": counter_hero,
            "target_hero": target_hero,
            "games": games,
            "wins": wins,
            "win_rate_pct": py_round(wr, 1),
            "lift_pct": py_round(lift, 1),
            "same_lane_games": same_lane_games,
            "same_lane_wr_pct": same_lane_wr,
            "mechanism": get("Counter_Mechanism"),
        }));
    }
    Ok(out)
}

#[derive(Default)]
struct HeroAcc {
    picks: u64,
    bans: u64,
    wins: u64,
    lanes: [u64; 5],
}

pub fn build_meta_explorer(data_dir: &Path, league: &str) -> Result<Value> {
    let norm = normalize_meta_league(Some(league)).unwrap_or("ALL");
    let matches_path = data_dir.join("matches_training.json");
    let text = std::fs::read_to_string(&matches_path).with_context(|| format!("reading {}", matches_path.display()))?;
    let all_matches: Vec<TrainingMatch> = serde_json::from_str(&text)?;

    let mut total_games: u64 = 0;
    let mut min_year = i32::MAX;
    let mut max_year = i32::MIN;
    let mut heroes: HashMap<String, HeroAcc> = HashMap::new();
    let mut duos: HashMap<(String, String), (u64, u64)> = HashMap::new();
    let mut counters: HashMap<(String, String), (u64, u64)> = HashMap::new();

    for m in &all_matches {
        if norm != "ALL" && league_code_of(&m.league) != norm {
            continue;
        }
        total_games += 1;
        let yr = match &m.year {
            Value::Number(n) => n.as_i64().unwrap_or(0) as i32,
            Value::String(s) => s.trim().parse::<i32>().unwrap_or(0),
            _ => 0,
        };
        if yr > 0 {
            min_year = min_year.min(yr);
            max_year = max_year.max(yr);
        }

        for raw in m.blue_bans.iter().chain(m.red_bans.iter()) {
            let h = raw.trim();
            if !h.is_empty() {
                heroes.entry(h.to_string()).or_default().bans += 1;
            }
        }

        let blue_won = match &m.blue_win {
            Value::Bool(b) => *b,
            Value::Number(n) => n.as_i64().unwrap_or(0) != 0,
            Value::String(s) => matches!(s.trim().to_ascii_lowercase().as_str(), "1" | "true" | "win"),
            _ => false,
        };
        let sides: [(&[String], bool); 2] = [(&m.blue_picks, blue_won), (&m.red_picks, !blue_won)];
        for (picks, won) in sides {
            for (slot, raw) in picks.iter().enumerate() {
                let h = raw.trim();
                if h.is_empty() {
                    continue;
                }
                let acc = heroes.entry(h.to_string()).or_default();
                acc.picks += 1;
                if won {
                    acc.wins += 1;
                }
                // Hard Constraint #1: Liquipedia pick arrays are lane order only when is_true_order is false.
                if !m.is_true_order && slot < 5 {
                    acc.lanes[slot] += 1;
                }
            }
            if norm != "ALL" {
                for i in 0..picks.len() {
                    let a = picks[i].trim();
                    if a.is_empty() {
                        continue;
                    }
                    for b in &picks[i + 1..] {
                        let b = b.trim();
                        if b.is_empty() {
                            continue;
                        }
                        let key = if a <= b { (a.to_string(), b.to_string()) } else { (b.to_string(), a.to_string()) };
                        let entry = duos.entry(key).or_default();
                        entry.0 += 1;
                        if won {
                            entry.1 += 1;
                        }
                    }
                }
            }
        }

        if norm != "ALL" {
            for bp in &m.blue_picks {
                let bp = bp.trim();
                if bp.is_empty() {
                    continue;
                }
                for rp in &m.red_picks {
                    let rp = rp.trim();
                    if rp.is_empty() {
                        continue;
                    }
                    let e1 = counters.entry((bp.to_string(), rp.to_string())).or_default();
                    e1.0 += 1;
                    if blue_won {
                        e1.1 += 1;
                    }
                    let e2 = counters.entry((rp.to_string(), bp.to_string())).or_default();
                    e2.0 += 1;
                    if !blue_won {
                        e2.1 += 1;
                    }
                }
            }
        }
    }

    let denom = total_games.max(1) as f64;
    let mut hero_rows: Vec<(f64, u64, Value)> = Vec::with_capacity(heroes.len());
    let mut flex_rows: Vec<(u64, Value)> = Vec::new();
    for (name, acc) in heroes {
        if acc.picks == 0 && acc.bans == 0 {
            continue;
        }
        let pick_rate = py_round((acc.picks as f64 / denom) * 100.0, 1);
        let ban_rate = py_round((acc.bans as f64 / denom) * 100.0, 1);
        let presence = py_round(((acc.picks + acc.bans) as f64 / denom) * 100.0, 1);
        let win_rate = if acc.picks >= MIN_HERO_WR_GAMES {
            Some(py_round((acc.wins as f64 / acc.picks as f64) * 100.0, 1))
        } else {
            None
        };
        let lane_total: u64 = acc.lanes.iter().sum();
        let mut lanes_map = IndexMap::new();
        let mut flex_lanes = Vec::new();
        for (i, &count) in acc.lanes.iter().enumerate() {
            if count > 0 {
                lanes_map.insert(CANONICAL_LANES[i], count);
                if lane_total > 0 && count >= 2 && (count as f64 / lane_total as f64) >= 0.15 {
                    flex_lanes.push(CANONICAL_LANES[i]);
                }
            }
        }
        let row = json!({
            "hero": name,
            "picks": acc.picks,
            "bans": acc.bans,
            "wins": acc.wins,
            "pick_rate_pct": pick_rate,
            "ban_rate_pct": ban_rate,
            "presence_pct": presence,
            "win_rate_pct": win_rate,
            "lanes": lanes_map,
            "flex_lanes": flex_lanes,
        });
        if flex_lanes.len() >= 2 {
            flex_rows.push((acc.picks, row.clone()));
        }
        hero_rows.push((presence, acc.picks, row));
    }
    hero_rows.sort_by(|a, b| b.0.total_cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
    flex_rows.sort_by_key(|a| std::cmp::Reverse(a.0));

    let duo_rows = if norm == "ALL" {
        load_csv_duos(&data_dir.join("pro_synergy_combos.csv"), 50)?
    } else {
        let mut items: Vec<(f64, u64, Value)> = duos
            .into_iter()
            .filter(|(_, (g, _))| *g >= MIN_PAIR_GAMES)
            .map(|((a, b), (g, w))| {
                let wr = py_round((w as f64 / g as f64) * 100.0, 1);
                (
                    wr,
                    g,
                    json!({
                        "hero_a": a,
                        "hero_b": b,
                        "lane_pair": "",
                        "games": g,
                        "wins": w,
                        "win_rate_pct": wr,
                        "lift_pct": 0.0,
                        "mechanism": "",
                    }),
                )
            })
            .collect();
        items.sort_by(|a, b| b.0.total_cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
        items.into_iter().take(40).map(|(_, _, v)| v).collect()
    };

    let counter_rows = if norm == "ALL" {
        load_csv_counters(&data_dir.join("pro_counter_matchups.csv"), 50)?
    } else {
        let mut items: Vec<(f64, u64, Value)> = counters
            .into_iter()
            .filter(|(_, (g, _))| *g >= MIN_PAIR_GAMES)
            .map(|((c, t), (g, w))| {
                let wr = py_round((w as f64 / g as f64) * 100.0, 1);
                (
                    wr,
                    g,
                    json!({
                        "counter_hero": c,
                        "target_hero": t,
                        "games": g,
                        "wins": w,
                        "win_rate_pct": wr,
                        "lift_pct": 0.0,
                        "same_lane_games": 0,
                        "same_lane_wr_pct": Value::Null,
                        "mechanism": "",
                    }),
                )
            })
            .collect();
        items.sort_by(|a, b| b.0.total_cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
        items.into_iter().take(40).map(|(_, _, v)| v).collect()
    };

    let years = if total_games > 0 && min_year <= max_year { [min_year, max_year] } else { [2025, 2026] };

    Ok(json!({
        "league": norm,
        "total_games": total_games,
        "years": years,
        "available_leagues": AVAILABLE_LEAGUES,
        "heroes": hero_rows.into_iter().map(|(_, _, v)| v).collect::<Vec<_>>(),
        "flex_picks": flex_rows.into_iter().take(30).map(|(_, v)| v).collect::<Vec<_>>(),
        "duos": duo_rows,
        "counters": counter_rows,
    }))
}
