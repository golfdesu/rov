//! One hero build and the stats it produces (port of `combat_build.Build` and the `build_stats` result).

use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::Value;

fn twelve() -> i64 {
    12
}
fn yes() -> bool {
    true
}

/// `Build` dataclass: level, items, arcana, enchantments and skill choices.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Build {
    pub hero: String,
    #[serde(default = "twelve")]
    pub level: i64,
    #[serde(default)]
    pub items: Vec<String>,
    #[serde(default)]
    pub arcana: IndexMap<String, i64>,
    #[serde(default)]
    pub primary_faction: Option<String>,
    #[serde(default)]
    pub primary_enchantments: Vec<String>,
    #[serde(default)]
    pub secondary_faction: Option<String>,
    #[serde(default)]
    pub secondary_enchantments: Vec<String>,
    #[serde(default)]
    pub skill_levels: IndexMap<String, i64>,
    #[serde(default)]
    pub skill_hits: IndexMap<String, i64>,
    #[serde(default)]
    pub skill_charges: IndexMap<String, f64>,
    #[serde(default)]
    pub active_combo_slots: Option<Vec<String>>,
    #[serde(default = "yes")]
    pub enable_kiting: bool,
    #[serde(default = "yes")]
    pub enable_actives: bool,
    #[serde(default)]
    pub yan_recast_config: Option<IndexMap<String, Value>>,
}

impl Build {
    pub fn new(hero: &str, level: i64) -> Self {
        Build {
            hero: hero.into(),
            level,
            items: vec![],
            arcana: IndexMap::new(),
            primary_faction: None,
            primary_enchantments: vec![],
            secondary_faction: None,
            secondary_enchantments: vec![],
            skill_levels: IndexMap::new(),
            skill_hits: IndexMap::new(),
            skill_charges: IndexMap::new(),
            active_combo_slots: None,
            enable_kiting: true,
            enable_actives: true,
            yan_recast_config: None,
        }
    }

    pub fn enchantments(&self) -> impl Iterator<Item = &String> {
        self.primary_enchantments.iter().chain(&self.secondary_enchantments)
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct StatSources {
    /// Level stats as stored in the catalog (numbers kept as JSON values).
    pub level: IndexMap<String, Value>,
    pub items: IndexMap<String, f64>,
    pub arcana: IndexMap<String, f64>,
    pub enchantments: IndexMap<String, f64>,
}

impl StatSources {
    pub fn level_f(&self, key: &str) -> f64 {
        self.level.get(key).and_then(Value::as_f64).unwrap_or(0.0)
    }
}

/// `build_stats` result.
#[derive(Clone, Debug, Serialize)]
pub struct BuildStats {
    pub hero: String,
    pub level: i64,
    pub is_ranged: bool,
    pub stats: IndexMap<String, f64>,
    pub sources: StatSources,
    pub build_cost: Value,
    pub items_missing_price: Vec<String>,
    pub item_warnings: Vec<String>,
    pub enchantments_modeled: Vec<String>,
    pub enchantments_unmodeled: Vec<String>,
}

impl BuildStats {
    /// `stats[key]` (every stat key is present after `build_stats`).
    pub fn s(&self, key: &str) -> f64 {
        self.stats.get(key).copied().unwrap_or(0.0)
    }
}
