//! Hero catalog served by `/heroes`, built once at start-up from data/heroes_130_summary.csv,
//! data/hero_draft_stats.csv and the frontend's hero_images.json (port of `hero_catalog.py`).

use std::collections::HashMap;
use std::path::Path;

use anyhow::{Context, Result};
use serde_json::{Map, Value, json};

use crate::pyfloat::{py_round, py_sum};

/// Least pick-or-ban share of pro games per tier; anything lower is tier C.
pub const TIER_THRESHOLDS: [(&str, f64); 4] = [("S+", 45.0), ("S", 25.0), ("A", 12.0), ("B", 4.0)];

/// Canonical (Thai server) hero name and the other name players still use for it. The first
/// `DATA_ALIAS_COUNT` also appear in pro data and hero folders, so loaders copy rows between both names;
/// the rest are search and redirect aliases only. The frontend hero search keeps a copy (checked by `tests/frontend_mirrors.rs`).
pub const HERO_OTHER_NAMES: [(&str, &str); 6] = [
    ("Mortos", "Arthur"),
    ("Celica", "Brunhilda"),
    ("Riktor", "Richter"),
    ("Kaine", "Batman"),
    ("Stuart", "Joker"),
    ("Helen", "Payna"),
];
const DATA_ALIAS_COUNT: usize = 3;
/// Canonical name and its legacy name in pro data (Liquipedia) and hero folders.
pub const HERO_DATA_ALIASES: &[(&str, &str)] = HERO_OTHER_NAMES.split_at(DATA_ALIAS_COUNT).0;

const DRAFT_LANE_COLS: [(&str, &str); 5] = [
    ("DS_Lane", "ds_lane_picks"),
    ("Jungle", "jungle_picks"),
    ("Mid", "mid_picks"),
    ("Dragon_Lane", "dragon_lane_picks"),
    ("Roam", "roam_picks"),
];

pub fn tier_for(presence_pct: f64) -> &'static str {
    TIER_THRESHOLDS.iter().find(|(_, least)| presence_pct >= *least).map_or("C", |(t, _)| t)
}

fn role_fallback(role: &str) -> &'static str {
    match role {
        "Assassin" => "Jungle",
        "Mage" => "Mid",
        "Carry" | "Marksman" => "Dragon_Lane",
        "Support" | "Tank" => "Roam",
        _ => "DS_Lane",
    }
}

type Rows = HashMap<String, HashMap<String, String>>;

/// CSV rows by `name`, first row winning (pandas `set_index` + `.loc[...].iloc[0]`).
fn read_rows(path: &Path) -> Result<Option<Rows>> {
    if !path.exists() {
        return Ok(None);
    }
    let text = std::fs::read_to_string(path).with_context(|| format!("read {}", path.display()))?;
    let mut rdr = csv::Reader::from_reader(text.trim_start_matches('\u{feff}').as_bytes());
    let headers = rdr.headers()?.clone();
    let mut rows = Rows::new();
    for rec in rdr.records() {
        let rec = rec?;
        let row: HashMap<String, String> = headers.iter().zip(rec.iter()).map(|(h, v)| (h.into(), v.into())).collect();
        if let Some(name) = row.get("name").cloned() {
            rows.entry(name).or_insert(row);
        }
    }
    Ok(Some(rows))
}

/// pandas `notna` cell: None for a missing column or an empty/NA cell.
fn cell<'a>(row: &'a HashMap<String, String>, col: &str) -> Option<&'a str> {
    row.get(col)
        .map(String::as_str)
        .filter(|v| !v.is_empty() && !matches!(*v, "NA" | "N/A" | "NaN" | "nan" | "null" | "NULL" | "None"))
}

fn cell_f64(row: &HashMap<String, String>, col: &str) -> Result<Option<f64>> {
    cell(row, col).map(|v| v.trim().parse::<f64>().with_context(|| format!("{col}={v}"))).transpose()
}

fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::String(s)) => !s.is_empty(),
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64() != Some(0.0),
        Some(Value::Array(a)) => !a.is_empty(),
        Some(Value::Object(o)) => !o.is_empty(),
    }
}

fn build(repo: &Path, hero_names: &[String]) -> Result<Vec<Value>> {
    let data = repo.join("data");
    let summary = read_rows(&data.join("heroes_130_summary.csv"))?;
    let draft = read_rows(&data.join("hero_draft_stats.csv"))?;
    let images_path = repo.join("src/frontend/public/hero_images.json");
    let images: Map<String, Value> =
        if images_path.exists() { serde_json::from_str(&std::fs::read_to_string(&images_path)?)? } else { Map::new() };
    let to_canonical = |n: &str| HERO_DATA_ALIASES.iter().find(|(_, l)| *l == n).map(|(c, _)| *c);
    let to_legacy = |n: &str| HERO_DATA_ALIASES.iter().find(|(c, _)| *c == n).map(|(_, l)| *l);

    let mut out: Vec<Value> = Vec::with_capacity(hero_names.len());
    for (i, name) in hero_names.iter().enumerate() {
        let lookup = to_canonical(name).unwrap_or(name);
        let (mut role, mut tier, mut main_pro_lane, mut lane) =
            ("Fighter".to_string(), "C", "DS_Lane".to_string(), "DS_Lane".to_string());
        let mut presence = 0.0;
        let mut lane_shares: Vec<(&str, f64)> = Vec::new();
        let (mut presence_rate, mut pick_rate, mut ban_rate, mut win_rate) = (0.0, 0.0, 0.0, 50.0);
        let (mut total_picks, mut total_bans) = (0i64, 0i64);

        if let Some(row) = summary.as_ref().and_then(|s| s.get(lookup)) {
            role = match cell(row, "primary_role") {
                Some("Warrior") => "Fighter".into(),
                Some("Marksman") => "Carry".into(),
                Some(r) => r.into(),
                None => "Fighter".into(),
            };
            lane = role_fallback(&role).into();
            main_pro_lane = lane.clone();
            if let Some(v) = cell_f64(row, "pro_win_rate_2026")? {
                win_rate = py_round(v, 1);
            }
            if let Some(v) = cell_f64(row, "pro_pick_rate_2026")? {
                pick_rate = py_round(v, 1);
            }
            if let Some(v) = cell_f64(row, "pro_ban_rate_2026")? {
                ban_rate = py_round(v, 1);
            }
            presence_rate = py_round(pick_rate + ban_rate, 1);

            if let Some(d) = draft.as_ref().and_then(|s| s.get(lookup)) {
                if let Some(v) = cell_f64(d, "picks")? {
                    total_picks = v.trunc() as i64;
                }
                let b1 = cell_f64(d, "bans_phase1")?.map_or(0, |v| v.trunc() as i64);
                let b2 = cell_f64(d, "bans_phase2")?.map_or(0, |v| v.trunc() as i64);
                total_bans = b1 + b2;
                presence = cell_f64(d, "eligible_presence_pct")?.unwrap_or(f64::NAN);
                tier = tier_for(presence);
                if let Some(main) = cell(d, "main_pro_lane").filter(|m| *m != "Unpicked") {
                    main_pro_lane = main.to_string();
                    let totals: Vec<f64> = DRAFT_LANE_COLS
                        .iter()
                        .map(|(_, col)| cell_f64(d, col).map(|v| v.unwrap_or(0.0)))
                        .collect::<Result<_>>()?;
                    let sum = py_sum(totals.iter().copied());
                    let mut active = vec![main_pro_lane.clone()];
                    if sum > 0.0 {
                        lane_shares = DRAFT_LANE_COLS.iter().zip(&totals).map(|((k, _), v)| (*k, v / sum)).collect();
                        active.extend(
                            lane_shares
                                .iter()
                                .filter(|(k, s)| *k != main_pro_lane && *s >= 0.15)
                                .map(|(k, _)| k.to_string()),
                        );
                    }
                    lane = active.join(", ");
                }
            }
        }

        let mut parts = lane.split(", ");
        let main_lane = parts.next().unwrap_or("");
        let mut lane_tiers = Map::new();
        lane_tiers.insert(main_lane.into(), json!(tier));
        for key in parts {
            let share = lane_shares.iter().find(|(k, _)| *k == key).map(|(_, s)| *s).context("lane share")?;
            lane_tiers.insert(key.into(), json!(tier_for(presence * share)));
        }

        let candidates =
            [Some(name.as_str()), Some(to_canonical(name).unwrap_or("")), Some(to_legacy(name).unwrap_or(""))];
        let mut img = Value::Null;
        for key in candidates.into_iter().flatten() {
            let v = images.get(key);
            img = v.cloned().unwrap_or(Value::Null);
            if truthy(v) {
                break;
            }
        }

        out.push(json!({
            "id": i, "name": name, "role": role, "lane": lane, "main_pro_lane": main_pro_lane, "tier": tier,
            "lane_tiers": lane_tiers, "rank": 999, "presence_rate": presence_rate, "win_rate": win_rate,
            "pick_rate": pick_rate, "ban_rate": ban_rate, "total_picks": total_picks, "total_bans": total_bans,
            "image_url": img,
        }));
    }

    let mut order: Vec<usize> = (0..out.len()).collect();
    let f = |i: usize, k: &str| out[i][k].as_f64().unwrap_or(0.0);
    order.sort_by(|&a, &b| {
        f(b, "presence_rate")
            .partial_cmp(&f(a, "presence_rate"))
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(f(b, "pick_rate").partial_cmp(&f(a, "pick_rate")).unwrap_or(std::cmp::Ordering::Equal))
            .then(out[a]["name"].as_str().cmp(&out[b]["name"].as_str()))
    });
    for (rank, idx) in order.into_iter().enumerate() {
        out[idx]["rank"] = json!(rank + 1);
    }
    Ok(out)
}

/// `build_hero_details`: role, lanes, tier and pro rates per hero, in model index order. On any data error it
/// falls back to a minimal catalog, as the Python startup does.
pub fn build_hero_details(repo: &Path, hero_names: &[String]) -> Vec<Value> {
    build(repo, hero_names).unwrap_or_else(|_| {
        hero_names
            .iter()
            .enumerate()
            .map(|(i, n)| json!({"id": i, "name": n, "role": "Fighter", "lane": "DS_Lane", "tier": "A"}))
            .collect()
    })
}
