//! JSON bodies of GET /heroes/{hero}/counters and GET /tier/stats (port of `_hero_counters_payload` and
//! `_tier_stats_payload` in `routes/seo.py`), in the field order of their response models.

use std::path::Path;

use anyhow::Result;
use indexmap::IndexMap;
use serde_json::{Map, Value, json};

use super::pages::duel_verdict;
use super::{ItemTip, MIN_GAMES, Pairing, SeoData};
use crate::pyfloat::py_round;

fn pairings(rows: &[Pairing]) -> Vec<Value> {
    rows.iter().map(|p| json!({"hero": p.hero, "wins": p.wins, "games": p.games, "ban_lift": p.ban_lift})).collect()
}

fn items(rows: &[ItemTip]) -> Vec<Value> {
    rows.iter().map(|t| json!({"item": t.item, "reason": t.reason, "heroes": t.heroes})).collect()
}

fn last_game(data: &SeoData) -> Value {
    data.last_game.map_or(Value::Null, |d| json!(d.format("%Y-%m-%d").to_string()))
}

/// `HeroCountersResponse` for one canonical hero name, or None for an unknown hero.
pub fn hero_counters(data: &SeoData, hero: &str) -> Option<Value> {
    let f = data.heroes.get(hero)?;
    let duels: Vec<Value> = f
        .duels
        .iter()
        .map(|d| json!({"opponent": d.opponent, "verdicts": d.margins.iter().map(|m| duel_verdict(*m)).collect::<Vec<_>>()}))
        .collect();
    let lane_tiers: Map<String, Value> = f.lane_tiers.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
    Some(json!({
        "hero": f.name,
        "tier": f.tier,
        "lanes": f.lanes,
        "lane_tiers": lane_tiers,
        "win_pct": f.win_pct(),
        "pick_pct": f.pick_pct,
        "ban_pct": f.ban_pct,
        "picks": f.picks,
        "games": data.games,
        "first_year": data.years.0,
        "last_year": data.years.1,
        "last_game": last_game(data),
        "counters": pairings(&f.counters),
        "strong_against": pairings(&f.strong_against),
        "allies": pairings(&f.allies),
        "duels": duels,
        "items_against": items(&f.items_against),
        "items_for": items(&f.items_for),
    }))
}

/// Python `float(x)` on a CSV cell.
fn float(s: &str) -> Result<f64> {
    Ok(s.trim().parse::<f64>()?)
}

/// `TierStatsResponse`: per-hero pro rates from data/hero_draft_stats.csv plus the SEO data's time span.
pub fn tier_stats(data: &SeoData, data_dir: &Path) -> Result<Value> {
    let mut stats: IndexMap<String, Value> = IndexMap::new();
    let path = data_dir.join("hero_draft_stats.csv");
    if path.is_file() {
        let text = std::fs::read_to_string(&path)?;
        let mut rdr = csv::Reader::from_reader(text.trim_start_matches('\u{feff}').as_bytes());
        let headers = rdr.headers()?.clone();
        for rec in rdr.records() {
            let rec = rec?;
            let get = |k: &str| headers.iter().position(|h| h == k).and_then(|i| rec.get(i));
            // `row.get(k) or default`: a missing or empty cell falls through.
            let or = |k: &str| get(k).filter(|v| !v.is_empty());
            let name = get("name").unwrap_or("").trim();
            if name.is_empty() {
                continue;
            }
            let picks = or("picks").map(float).transpose()?.unwrap_or(0.0).trunc() as i64;
            let win_pct = match get("win_rate_pct") {
                Some(w) if picks >= MIN_GAMES && !w.is_empty() => Some(py_round(float(w)?, 1)),
                _ => None,
            };
            let pick_pct = py_round(or("pick_rate_pct").map(float).transpose()?.unwrap_or(0.0), 1);
            let ban_pct = py_round(or("ban_rate_pct").map(float).transpose()?.unwrap_or(0.0), 1);
            let presence =
                or("eligible_presence_pct").or_else(|| or("presence_pct")).map(float).transpose()?.unwrap_or(0.0);
            stats.insert(
                name.to_string(),
                json!({
                    "win_pct": win_pct, "pick_pct": pick_pct, "ban_pct": ban_pct,
                    "presence_pct": py_round(presence, 1), "picks": picks,
                }),
            );
        }
    }
    Ok(json!({
        "games": data.games,
        "first_year": data.years.0,
        "last_year": data.years.1,
        "last_game": last_game(data),
        "heroes": stats,
    }))
}
