//! Per-hero tables for Ranked scoring. The old numpy dtypes
//! are kept: graph tables are float32, the rest float64.

use super::tips::MatchupIndex;
use crate::dates::{match_date, rework_date};
use crate::game_plan::facts::{hero_facts, load_macro_knowledge};
use crate::predictor::Predictor;
use crate::predictor::tables::{CsvTable, LANE_KEYS};
use anyhow::Result;
use serde_json::{Map, Value};
use std::path::Path;
use std::sync::Arc;

pub const COUNTER_SCALE: f64 = 0.12;
pub const PRO_COORD_HEROES: [&str; 2] = ["Rouie", "Zip"];

pub struct RankedScorer {
    pub n: usize,
    pub names: Vec<String>,
    pub primary: Vec<i64>,
    pub exposure: Vec<f32>,
    pub pair_games: Vec<f64>,
    pub adv: Vec<f64>,
    pub knowledge: Value,
    pub damage: Vec<[f64; 3]>,
    pub frontline: Vec<bool>,
    pub diver: Vec<bool>,
    pub suppress: Vec<bool>,
    pub control: Vec<bool>,
    pub escape: Vec<bool>,
    pub peel: Vec<bool>,
    pub tank: Vec<bool>,
    pub phys_immune: Vec<bool>,
    pub cc_shield_or_cleanse: Vec<bool>,
    pub hook_or_heavy_cc: Vec<bool>,
    pub phys_burst_threat: Vec<bool>,
    pub picks: Vec<f64>,
    pub presence: Vec<f64>,
    pub is_recent_window: Vec<bool>,
    pub meta_matchup_mask: Vec<bool>,
    pub safety_confidence: Vec<f64>,
    pub meta: Vec<f64>,
    pub matchups: Arc<MatchupIndex>,
}

use super::{b2f, clip};

/// Python `str(value).lower()` for a JSON skill field.
fn py_str_lower(v: Option<&Value>) -> String {
    match v {
        None => String::new(),
        Some(Value::String(s)) => s.to_lowercase(),
        Some(Value::Null) => "none".into(),
        Some(Value::Bool(b)) => if *b { "true" } else { "false" }.into(),
        Some(other) => other.to_string().to_lowercase(),
    }
}

impl RankedScorer {
    /// `base` is the repository root (holds `data/` and `configs/`).
    pub fn new(p: &Predictor, base: &Path) -> Result<Self> {
        let matchups = Arc::new(MatchupIndex::load(&base.join("data")));
        Self::new_with_matchups(p, base, matchups)
    }

    /// Build a scorer sharing an already-loaded `MatchupIndex` (used by `rov-server` to avoid duplicate loads).
    pub fn new_with_matchups(p: &Predictor, base: &Path, matchups: Arc<MatchupIndex>) -> Result<Self> {
        let n = p.n();
        let data = base.join("data");
        let names = p.hero_names.clone();
        let lanes = |h: usize, l: usize| p.lane_prob(h, l);
        let primary: Vec<i64> =
            p.tables.lane_key.iter().map(|k| LANE_KEYS.iter().position(|l| l == k).map_or(-1, |i| i as i64)).collect();
        let exposure: Vec<f32> = p.counter.iter().map(|&c| c.max(0.0) / COUNTER_SCALE as f32).collect();
        let pair_games = load_pair_games(p, &data.join("matches_training.json"))?;
        let mut adv = vec![0.0f64; n * n];
        for a in 0..n {
            for b in 0..n {
                let pg = pair_games[a * n + b];
                if pg >= 20.0 {
                    let raw = p.counter[a * n + b] - p.counter[b * n + a].max(0.0);
                    adv[a * n + b] = f64::from(raw) * (pg / (pg + 25.0));
                }
            }
        }
        let knowledge = load_macro_knowledge(base);
        let facts_by_name =
            hero_facts(&data.join("heroes_130_full.json"), &data.join("hero_skills_full.json"), &knowledge)?;
        let facts: Vec<_> = names.iter().map(|nm| facts_by_name.get(nm)).collect();
        let roles = &p.tables.primary_role;
        let damage: Vec<[f64; 3]> = facts.iter().map(|f| f.map_or([0.0; 3], |f| f.damage)).collect();
        let flag = |g: fn(&crate::game_plan::facts::HeroFacts) -> bool| -> Vec<bool> {
            facts.iter().map(|f| f.is_some_and(g)).collect()
        };
        let frontline: Vec<bool> = roles
            .iter()
            .zip(&facts)
            .map(|(r, f)| r == "Tank" || (r == "Fighter" && f.is_some_and(|f| f.engage)))
            .collect();
        let diver = flag(|f| f.diver);
        let suppress = flag(|f| f.suppress);
        let control = flag(|f| f.control);
        let escape = flag(|f| f.mobile);
        let peel = flag(|f| f.mobile || f.shield || f.control);
        let tank: Vec<bool> = roles.iter().map(|r| r == "Tank").collect();

        let skills_doc: Value = std::fs::read_to_string(data.join("hero_skills_full.json"))
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or(Value::Null);
        let empty = Map::new();
        let skills = skills_doc.get("heroes").and_then(Value::as_object).unwrap_or(&empty);
        let descriptions: Vec<String> = names
            .iter()
            .map(|nm| {
                skills
                    .get(nm)
                    .and_then(Value::as_array)
                    .map(|l| l.iter().map(|s| py_str_lower(s.get("description"))).collect::<Vec<_>>().join(" "))
                    .unwrap_or_default()
            })
            .collect();
        let phys_immune: Vec<bool> = descriptions
            .iter()
            .map(|d| d.contains("immunity to all physical damage") || d.contains("immune to physical damage"))
            .collect();
        let cc_shield_or_cleanse: Vec<bool> = (0..n)
            .map(|i| {
                let d = &descriptions[i];
                d.contains("cleansing all debuffs") || d.contains("cc immunity") || (tank[i] && control[i])
            })
            .collect();
        let hook_or_heavy_cc: Vec<bool> = (0..n)
            .map(|i| {
                let d = &descriptions[i];
                suppress[i] || (control[i] && ["hook", "pull", "taunt"].iter().any(|t| d.contains(t)))
            })
            .collect();
        let phys_burst_threat: Vec<bool> = (0..n)
            .map(|i| damage[i][0] >= 0.65 && (diver[i] || lanes(i, 1) >= 0.35f32 || lanes(i, 0) >= 0.45f32))
            .collect();

        let stats = CsvTable::load(&data.join("hero_draft_stats.csv"))?;
        let col = |name: &str, c: &str, fill: f64| -> Result<f64> {
            let v = stats.get(name, c)?;
            Ok(if v.is_empty() { fill } else { v.trim().parse::<f64>()? })
        };
        let mut picks = Vec::with_capacity(n);
        let mut presence = Vec::with_capacity(n);
        let mut base_presence = Vec::with_capacity(n);
        let mut win_pct = Vec::with_capacity(n);
        for nm in &names {
            picks.push(col(nm, "picks", 0.0)?);
            presence.push(col(nm, "eligible_presence_pct", 0.0)? / 100.0);
            base_presence.push(col(nm, "presence_pct", 0.0)? / 100.0);
            win_pct.push(col(nm, "smoothed_win_rate_pct", 50.0)?);
        }
        let is_recent_window: Vec<bool> = (0..n)
            .map(|i| (rework_date(&names[i]).is_some() || presence[i] > base_presence[i] + 0.005) && picks[i] < 100.0)
            .collect();
        let eff_picks: Vec<f64> = (0..n).map(|i| if is_recent_window[i] { picks[i] * 2.5 } else { picks[i] }).collect();
        let meta_matchup_mask: Vec<bool> = presence.iter().map(|&x| x >= 0.08).collect();
        let safety_confidence: Vec<f64> = (0..n)
            .map(|b| {
                let nz = (0..n).filter(|&a| exposure[a * n + b] > 0.12f32).count() as f64;
                let e = eff_picks[b];
                (e / (e + 120.0)).min(clip(presence[b] / 0.12, 0.15, 1.0)).min(clip(nz / 18.0, 0.15, 1.0))
            })
            .collect();

        let mut probs = vec![0.0f64; n];
        for is_red in [false, true] {
            let mi = p.model_input(&[], &[], &[], &[], &[], true, is_red, 1, "GLOBAL", None, None, None);
            let row = &p.run_rows(&[mi])?[0];
            for (acc, &pr) in probs.iter_mut().zip(&row.probs) {
                *acc += f64::from(pr / 2.0);
            }
        }
        let log_p: Vec<f64> = probs.iter().map(|&x| (x * 100.0).ln_1p()).collect();
        let max = log_p.iter().copied().fold(f64::NEG_INFINITY, f64::max).max(1e-6);
        let sota_prior: Vec<f64> = log_p.iter().map(|&x| clip(x / max, 0.0, 1.0)).collect();

        let meta: Vec<f64> = (0..n)
            .map(|i| {
                let e = eff_picks[i];
                let raw_win = (win_pct[i] - 50.0) / 12.0;
                let shrunk = clip(raw_win, -1.0, 1.0) * (e / (e + 150.0));
                let off_meta = 0.14 * clip((0.06 - presence[i]) / 0.06, 0.0, 1.0);
                let mut m = 0.34
                    + 0.32 * clip(presence[i], 0.0, 1.0).powf(0.65)
                    + 0.14 * sota_prior[i]
                    + 0.08 * shrunk
                    + 0.025 * b2f(escape[i])
                    + 0.015 * b2f(control[i])
                    - off_meta;
                if PRO_COORD_HEROES.contains(&names[i].as_str()) {
                    m -= 0.12;
                }
                m
            })
            .collect();

        Ok(RankedScorer {
            n,
            names,
            primary,
            exposure,
            pair_games,
            adv,
            knowledge,
            damage,
            frontline,
            diver,
            suppress,
            control,
            escape,
            peel,
            tank,
            phys_immune,
            cc_shield_or_cleanse,
            hook_or_heavy_cc,
            phys_burst_threat,
            picks,
            presence,
            is_recent_window,
            meta_matchup_mask,
            safety_confidence,
            meta,
            matchups,
        })
    }
}

/// Blue-vs-red co-occurrence counts from the training games, skipping picks made before a hero's rework.
fn load_pair_games(p: &Predictor, path: &Path) -> Result<Vec<f64>> {
    let n = p.n();
    let mut pg = vec![0.0f64; n * n];
    if !path.is_file() {
        return Ok(pg);
    }
    let matches: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(path)?)?;
    for m in &matches {
        let raw = match m.get("date") {
            Some(Value::String(s)) => s.clone(),
            Some(Value::Null) | None => String::new(),
            Some(other) if !crate::pyjson::truthy(other) => String::new(),
            Some(other) => other.to_string(),
        };
        let played = match_date(&raw);
        let side = |k: &str| -> Vec<usize> {
            m.get(k)
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .filter(|name| {
                    p.hero_to_id.contains_key(*name)
                        && !matches!((rework_date(name), played), (Some(r), Some(d)) if d < r)
                })
                .map(|name| p.hero_to_id[name])
                .collect()
        };
        let (blue, red) = (side("blue_picks"), side("red_picks"));
        for &b in &blue {
            for &r in &red {
                pg[b * n + r] += 1.0;
                pg[r * n + b] += 1.0;
            }
        }
    }
    Ok(pg)
}
