//! Per-hero display tables and name resolution.

use anyhow::{Context, Result, bail};
use indexmap::IndexMap;
use std::collections::HashMap;
use std::path::Path;

pub const LANE_LABELS: [&str; 5] =
    ["DS_Lane (ออฟเลน)", "Jungle (ป่า)", "Mid (เมจ)", "Dragon_Lane (แครี่)", "Roam (โรมมิ่ง)"];
pub const LANE_KEYS: [&str; 5] = ["DS_Lane", "Jungle", "Mid", "Dragon_Lane", "Roam"];
pub const FLEX_MIN_LANE_PROB: f64 = 0.04;
pub const ESTABLISHED_FLEX_LANE_PROB: f64 = 0.12;
pub const ESTABLISHED_FLEX_MIN_WEIGHTED_PICKS: f64 = 2.0;
pub const SITUATIONAL_FLEX_MIN_WEIGHTED_PICKS: f64 = 2.0;
pub const STANDARD_FLEX_LANE_PROB: f64 = 0.015;
pub const EMERGING_FLEX_LANE_PROB: f64 = 0.012;
pub const EMERGING_FLEX_MIN_WEIGHTED_PICKS: f64 = 9.0;
pub const EMERGING_FLEX_WEIGHT: f64 = 0.50;
pub const STANDARD_FLEX_MIN_PROB: f64 = 0.025;
pub const EMERGING_FLEX_MIN_PROB: f64 = 0.015;

pub use crate::catalog::HERO_DATA_ALIASES as CANONICAL_TO_LEGACY;

pub fn lane_index(key: &str) -> Option<usize> {
    LANE_KEYS.iter().position(|k| *k == key)
}

/// One CSV as rows keyed by `name`, with the legacy/canonical alias rows copied like the Python loader does.
pub struct CsvTable {
    pub rows: HashMap<String, HashMap<String, String>>,
}

impl CsvTable {
    pub fn load(path: &Path) -> Result<Self> {
        let text = std::fs::read_to_string(path).with_context(|| format!("read {}", path.display()))?;
        let mut rdr = crate::csv_reader_without_bom(&text);
        let headers = rdr.headers()?.clone();
        let mut rows = HashMap::new();
        for rec in rdr.records() {
            let rec = rec?;
            let row: HashMap<String, String> =
                headers.iter().zip(rec.iter()).map(|(h, v)| (h.to_string(), v.to_string())).collect();
            if let Some(name) = row.get("name").cloned() {
                rows.insert(name, row);
            }
        }
        for &(can, leg) in CANONICAL_TO_LEGACY {
            if rows.contains_key(leg) && !rows.contains_key(can) {
                let r = rows[leg].clone();
                rows.insert(can.to_string(), r);
            } else if rows.contains_key(can) && !rows.contains_key(leg) {
                let r = rows[can].clone();
                rows.insert(leg.to_string(), r);
            }
        }
        Ok(Self { rows })
    }

    pub fn get(&self, name: &str, col: &str) -> Result<&str> {
        let row = self.rows.get(name).with_context(|| format!("no row for hero {name}"))?;
        Ok(row.get(col).map(String::as_str).unwrap_or(""))
    }

    pub fn get_f32(&self, name: &str, col: &str) -> Result<f32> {
        let v = self.get(name, col)?;
        if v.is_empty() { Ok(f32::NAN) } else { Ok(v.parse()?) }
    }

    pub fn get_bool(&self, name: &str, col: &str) -> Result<bool> {
        Ok(matches!(self.get(name, col)?, "True" | "true" | "1"))
    }
}

/// Display fields as lists indexed by hero id.
pub struct HeroTables {
    pub main_lane: Vec<String>,
    pub lane_key: Vec<String>,
    pub flex_lanes: Vec<Vec<String>>,
    pub primary_role: Vec<String>,
    pub capabilities: Vec<Vec<String>>,
    /// `[hero][lane]`: secondary lane with probability >= 12% and >= 2 weighted pro picks.
    pub established_flex: Vec<[bool; 5]>,
    /// `[hero][lane]`: secondary lane with probability in [4%, 12%) and >= 2 weighted pro picks.
    pub situational_flex: Vec<[bool; 5]>,
    /// `[hero][lane]`: lane probability >= 1.2% with at least 9 weighted pro picks there.
    pub supported_emerging_flex: Vec<[bool; 5]>,
}

impl HeroTables {
    pub fn build(hero_names: &[String], lane_probs: &[f32], heroes: &CsvTable, stats: &CsvTable) -> Result<Self> {
        let n = hero_names.len();
        let mut t = HeroTables {
            main_lane: Vec::with_capacity(n),
            lane_key: Vec::with_capacity(n),
            flex_lanes: Vec::with_capacity(n),
            primary_role: Vec::with_capacity(n),
            capabilities: Vec::with_capacity(n),
            established_flex: Vec::with_capacity(n),
            situational_flex: Vec::with_capacity(n),
            supported_emerging_flex: Vec::with_capacity(n),
        };
        for (i, name) in hero_names.iter().enumerate() {
            let main = stats.get(name, "main_pro_lane")?.to_string();
            let primary = main.split(' ').next().unwrap_or("").to_string();
            let mut established = [false; 5];
            let mut situational = [false; 5];
            let mut emerging = [false; 5];
            let mut flex = if lane_index(&primary).is_some() { vec![primary.clone()] } else { vec![] };
            for (j, lane) in LANE_KEYS.iter().enumerate() {
                let picks = stats.get_f32(name, &format!("{}_picks", lane.to_lowercase()))?;
                let prob = lane_probs[i * 5 + j];
                // numpy compares the float32 table against float32 thresholds.
                emerging[j] =
                    prob >= EMERGING_FLEX_LANE_PROB as f32 && picks >= EMERGING_FLEX_MIN_WEIGHTED_PICKS as f32;
                if *lane != primary {
                    established[j] = prob >= ESTABLISHED_FLEX_LANE_PROB as f32
                        && picks >= ESTABLISHED_FLEX_MIN_WEIGHTED_PICKS as f32;
                    situational[j] = !established[j]
                        && prob >= FLEX_MIN_LANE_PROB as f32
                        && picks >= SITUATIONAL_FLEX_MIN_WEIGHTED_PICKS as f32;
                    if established[j] || situational[j] || emerging[j] {
                        flex.push((*lane).to_string());
                    }
                }
            }
            let role = heroes.get(name, "primary_role")?;
            let role = match role {
                "Warrior" => "Fighter",
                "Marksman" => "Carry",
                r => r,
            };
            let mut caps = Vec::new();
            if heroes.get_bool(name, "has_suppress")? {
                caps.push("Suppress".to_string());
            } else if heroes.get_bool(name, "has_hard_cc")? {
                caps.push("Hard CC".to_string());
            }
            if heroes.get_bool(name, "has_mobility")? {
                caps.push("Mobility".to_string());
            }
            if heroes.get_bool(name, "has_true_damage")? {
                caps.push("True Dmg".to_string());
            }
            if heroes.get_bool(name, "has_immunity")? {
                caps.push("Iron Body/Immune".to_string());
            }
            if heroes.get_bool(name, "has_heal_sustain")? || heroes.get_bool(name, "has_shield")? {
                caps.push("Sustain/Shield".to_string());
            }
            t.main_lane.push(main);
            t.lane_key.push(primary);
            t.flex_lanes.push(flex);
            t.primary_role.push(role.to_string());
            t.capabilities.push(caps);
            t.established_flex.push(established);
            t.situational_flex.push(situational);
            t.supported_emerging_flex.push(emerging);
        }
        Ok(t)
    }
}

/// Copy legacy names onto canonical ones and back, like `_apply_hero_aliases`.
pub fn apply_hero_aliases(hero_to_id: &mut IndexMap<String, usize>) {
    for &(can, leg) in CANONICAL_TO_LEGACY {
        if let Some(&id) = hero_to_id.get(leg) {
            hero_to_id.entry(can.to_string()).or_insert(id);
        } else if let Some(&id) = hero_to_id.get(can) {
            hero_to_id.entry(leg.to_string()).or_insert(id);
        }
    }
}

const EXTRA_ALIASES: [(&str, &str); 36] = [
    ("riktor", "Riktor"),
    ("richter", "Riktor"),
    ("mortos", "Mortos"),
    ("arthur", "Mortos"),
    ("celica", "Celica"),
    ("brunhilda", "Celica"),
    ("diaochan", "Diao Chan"),
    ("diao chan", "Diao Chan"),
    ("kaine", "Kaine"),
    ("batman", "Kaine"),
    ("stuart", "Stuart"),
    ("joker", "Stuart"),
    ("the joker", "Stuart"),
    ("helen", "Helen"),
    ("payna", "Helen"),
    ("peura", "Helen"),
    ("kilgroth", "Kil'Groth"),
    ("kil'groth", "Kil'Groth"),
    ("kilgrooth", "Kil'Groth"),
    ("kil'grooth", "Kil'Groth"),
    ("lubu", "Lu Bu"),
    ("telannas", "Tel'Annas"),
    ("flowborn", "Flowborn (Marksman)"),
    ("flowborn mm", "Flowborn (Marksman)"),
    ("flowborn archer", "Flowborn (Marksman)"),
    ("flowborn (archer)", "Flowborn (Marksman)"),
    ("flowborn marksman", "Flowborn (Marksman)"),
    ("flowborn (marksman)", "Flowborn (Marksman)"),
    ("flowborn mage", "Flowborn (Mage)"),
    ("flowborn (mage)", "Flowborn (Mage)"),
    ("doria", "Dolia"),
    ("jinna", "Jinnar"),
    ("illumia", "Ilumia"),
    ("wiro sableng", "Wiro"),
    ("ming shiyin", "Ming"),
    ("sikong zhen", "Bolt Baron"),
];

/// `re.sub(r"[^a-z0-9]", "", s)` on an already lower-cased string.
pub fn alnum(s: &str) -> String {
    s.chars().filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit()).collect()
}

/// Canonical alphanumeric hero key with all known aliases resolved (single source of truth for schema & predictor).
pub fn canon_hero_key(name: &str) -> String {
    let cleaned = alnum(&name.trim().to_lowercase());
    EXTRA_ALIASES.iter().find(|(k, _)| alnum(k) == cleaned).map_or(cleaned, |(_, v)| alnum(&v.to_lowercase()))
}

/// Lower-cased and punctuation-free spellings of every hero name and alias.
pub fn build_alias_lookup(hero_to_id: &IndexMap<String, usize>) -> IndexMap<String, String> {
    let mut lookup: IndexMap<String, String> = hero_to_id.keys().map(|k| (k.to_lowercase(), k.clone())).collect();
    for (k, v) in EXTRA_ALIASES {
        if hero_to_id.contains_key(v) {
            lookup.insert(k.to_string(), v.to_string());
        }
    }
    let snapshot: Vec<(String, String)> = lookup.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
    for (k, v) in snapshot {
        lookup.insert(alnum(&k.to_lowercase()), v);
    }
    lookup
}

pub fn resolve_heroes(lookup: &IndexMap<String, String>, names: &[String]) -> Result<Vec<String>> {
    let mut out = Vec::with_capacity(names.len());
    for raw in names {
        let s = raw.trim().to_lowercase();
        if s.is_empty() {
            continue;
        }
        if let Some(v) = lookup.get(&s) {
            out.push(v.clone());
        } else if let Some(v) = lookup.get(&alnum(&s)) {
            out.push(v.clone());
        } else {
            bail!("Unknown hero name: '{raw}'");
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn alias_lookup_skips_targets_missing_from_model() {
        let mut heroes = IndexMap::new();
        heroes.insert("Mortos".to_string(), 0);
        let lookup = build_alias_lookup(&heroes);
        assert_eq!(lookup.get("arthur").map(String::as_str), Some("Mortos"));
        assert!(lookup.values().all(|target| heroes.contains_key(target)));
    }

    #[test]
    fn canon_hero_key_resolves_all_known_aliases() {
        assert_eq!(canon_hero_key("Arthur"), "mortos");
        assert_eq!(canon_hero_key("The Joker"), "stuart");
        assert_eq!(canon_hero_key("Flowborn (Mage)"), "flowbornmage");
        assert_eq!(canon_hero_key("Flowborn MM"), "flowbornmarksman");
        assert_eq!(canon_hero_key("Sikong Zhen"), "boltbaron");
        assert_eq!(canon_hero_key("Tel'Annas"), "telannas");
    }
}
