//! Combat lab request, sync, and response schemas.

use indexmap::IndexMap;
use rov_core::combat::build::Build;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;

use super::common::*;
use crate::extract::{Validate, ValidationErrors, de_bounded_vec, de_opt_bounded_vec};

fn default_level_one() -> i64 {
    1
}
fn default_abstract_wall() -> String {
    "abstract_wall".into()
}
fn default_open() -> String {
    "open".into()
}
fn default_open_terrain() -> String {
    "open_terrain".into()
}
fn default_origin() -> (f64, f64) {
    (0.0, 0.0)
}
fn default_two() -> f64 {
    2.0
}
fn default_three_half() -> f64 {
    3.5
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CombatBuildRequest {
    pub hero: String,
    #[serde(default = "default_level_one")]
    pub level: i64,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 6>")]
    pub items: Vec<String>,
    #[serde(default)]
    pub arcana: IndexMap<String, i64>,
    #[serde(default)]
    pub primary_faction: Option<String>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 3>")]
    pub primary_enchantments: Vec<String>,
    #[serde(default)]
    pub secondary_faction: Option<String>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 2>")]
    pub secondary_enchantments: Vec<String>,
    #[serde(default)]
    pub skill_levels: IndexMap<String, i64>,
    #[serde(default)]
    pub skill_hits: IndexMap<String, i64>,
    #[serde(default)]
    pub skill_charges: IndexMap<String, f64>,
    #[serde(default, deserialize_with = "de_opt_bounded_vec::<_, String, 16>")]
    pub active_combo_slots: Option<Vec<String>>,
    #[serde(default = "default_true")]
    pub enable_kiting: bool,
    #[serde(default = "default_true")]
    pub enable_actives: bool,
}

impl Validate for CombatBuildRequest {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        errs.check_str("hero", &self.hero, Some(1), Some(64), None);
        errs.check_i64("level", self.level, None, Some(1), Some(15));
        errs.check_str_list("items", &self.items, None, Some(6), None, Some(64));
        if self.arcana.len() > 30 {
            errs.push("too_long", &["body", "arcana"], "At most 30 arcana entries");
        }
        for (k, &v) in &self.arcana {
            errs.check_str("arcana", k, None, Some(64), None);
            errs.check_i64("arcana", v, None, Some(0), Some(30));
        }
        if let Some(ref f) = self.primary_faction {
            errs.check_str("primary_faction", f, None, Some(64), None);
        }
        errs.check_str_list("primary_enchantments", &self.primary_enchantments, None, Some(3), None, Some(64));
        if let Some(ref f) = self.secondary_faction {
            errs.check_str("secondary_faction", f, None, Some(64), None);
        }
        errs.check_str_list("secondary_enchantments", &self.secondary_enchantments, None, Some(2), None, Some(64));
        if self.skill_levels.len() > 16 {
            errs.push("too_long", &["body", "skill_levels"], "At most 16 skill_levels entries");
        }
        for (k, &v) in &self.skill_levels {
            errs.check_str("skill_levels", k, None, Some(64), None);
            errs.check_i64("skill_levels", v, None, Some(0), Some(10));
        }
        if self.skill_hits.len() > 16 {
            errs.push("too_long", &["body", "skill_hits"], "At most 16 skill_hits entries");
        }
        for (k, &v) in &self.skill_hits {
            errs.check_str("skill_hits", k, None, Some(64), None);
            errs.check_i64("skill_hits", v, None, Some(1), Some(50));
        }
        if self.skill_charges.len() > 16 {
            errs.push("too_long", &["body", "skill_charges"], "At most 16 skill_charges entries");
        }
        for (k, &v) in &self.skill_charges {
            errs.check_str("skill_charges", k, None, Some(64), None);
            errs.check_finite("skill_charges", v, Some(0.0), Some(1.0));
        }
        if let Some(ref slots) = self.active_combo_slots {
            errs.check_str_list("active_combo_slots", slots, None, Some(16), None, Some(64));
        }
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

impl From<CombatBuildRequest> for Build {
    fn from(b: CombatBuildRequest) -> Self {
        Build {
            hero: b.hero,
            level: b.level,
            items: b.items,
            arcana: b.arcana,
            primary_faction: b.primary_faction,
            primary_enchantments: b.primary_enchantments,
            secondary_faction: b.secondary_faction,
            secondary_enchantments: b.secondary_enchantments,
            skill_levels: b.skill_levels,
            skill_hits: b.skill_hits,
            skill_charges: b.skill_charges,
            active_combo_slots: b.active_combo_slots,
            enable_kiting: b.enable_kiting,
            enable_actives: b.enable_actives,
            yan_recast_config: None,
        }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct CombatStatsRequest {
    pub build: CombatBuildRequest,
    #[serde(default)]
    pub target: Option<CombatBuildRequest>,
}

impl Validate for CombatStatsRequest {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        if let Err(e) = self.build.validate() {
            errs.merge_prefix("build", e);
        }
        if let Some(ref mut target) = self.target
            && let Err(e) = target.validate()
        {
            errs.merge_prefix("target", e);
        }
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct WallSegmentSchema {
    pub x_min: f64,
    pub y_min: f64,
    pub x_max: f64,
    pub y_max: f64,
    #[serde(default = "default_abstract_wall")]
    pub label: String,
}

impl Validate for WallSegmentSchema {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        for (name, v) in [("x_min", self.x_min), ("y_min", self.y_min), ("x_max", self.x_max), ("y_max", self.y_max)] {
            errs.check_finite(name, v, Some(-10000.0), Some(10000.0));
        }
        errs.check_str("label", &self.label, None, Some(64), None);
        if errs.is_empty() {
            if self.x_min > self.x_max {
                std::mem::swap(&mut self.x_min, &mut self.x_max);
            }
            if self.y_min > self.y_max {
                std::mem::swap(&mut self.y_min, &mut self.y_max);
            }
            Ok(())
        } else {
            Err(errs)
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CombatScenarioRequest {
    #[serde(default = "default_open")]
    pub terrain_type: String,
    #[serde(default = "default_open_terrain")]
    pub label: String,
    #[serde(default = "default_origin")]
    pub pos_a: (f64, f64),
    #[serde(default = "default_origin")]
    pub pos_b: (f64, f64),
    #[serde(default, deserialize_with = "de_bounded_vec::<_, WallSegmentSchema, 32>")]
    pub walls: Vec<WallSegmentSchema>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, (f64, f64), 32>")]
    pub detour_waypoints: Vec<(f64, f64)>,
    #[serde(default)]
    pub attack_range_a: Option<f64>,
    #[serde(default)]
    pub attack_range_b: Option<f64>,
    #[serde(default = "default_two")]
    pub normal_wall_thickness_limit: f64,
    #[serde(default = "default_three_half")]
    pub thick_wall_thickness_limit: f64,
    #[serde(default)]
    pub dash_overrides: IndexMap<String, IndexMap<String, Value>>,
}

impl Validate for CombatScenarioRequest {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        errs.check_str("terrain_type", &self.terrain_type, None, Some(64), None);
        errs.check_str("label", &self.label, None, Some(64), None);
        for (name, (x, y)) in [("pos_a", self.pos_a), ("pos_b", self.pos_b)] {
            errs.check_finite(name, x, Some(-10000.0), Some(10000.0));
            errs.check_finite(name, y, Some(-10000.0), Some(10000.0));
        }
        for wall in &mut self.walls {
            if let Err(e) = wall.validate() {
                errs.merge_prefix("walls", e);
                break;
            }
        }
        for &(x, y) in &self.detour_waypoints {
            errs.check_finite("detour_waypoints", x, Some(-10000.0), Some(10000.0));
            errs.check_finite("detour_waypoints", y, Some(-10000.0), Some(10000.0));
        }
        if let Some(r) = self.attack_range_a {
            errs.check_finite("attack_range_a", r, Some(0.5), Some(20.0));
        }
        if let Some(r) = self.attack_range_b {
            errs.check_finite("attack_range_b", r, Some(0.5), Some(20.0));
        }
        errs.check_finite("normal_wall_thickness_limit", self.normal_wall_thickness_limit, Some(0.0), Some(20.0));
        errs.check_finite("thick_wall_thickness_limit", self.thick_wall_thickness_limit, Some(0.0), Some(20.0));
        if self.dash_overrides.len() > 16 {
            errs.push("too_long", &["body", "dash_overrides"], "At most 16 dash_overrides");
        }
        for k in self.dash_overrides.keys() {
            errs.check_str("dash_overrides", k, None, Some(64), None);
        }
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct CombatDuelRequest {
    pub a: CombatBuildRequest,
    pub b: CombatBuildRequest,
    #[serde(default)]
    pub scenario: Option<CombatScenarioRequest>,
}

impl Validate for CombatDuelRequest {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        if let Err(e) = self.a.validate() {
            errs.merge_prefix("a", e);
        }
        if let Err(e) = self.b.validate() {
            errs.merge_prefix("b", e);
        }
        if let Some(ref mut s) = self.scenario
            && let Err(e) = s.validate()
        {
            errs.merge_prefix("scenario", e);
        }
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[allow(non_snake_case)]
pub struct CombatBuildsSyncSchema {
    #[serde(default)]
    pub a: Option<CombatBuildRequest>,
    #[serde(default)]
    pub b: Option<CombatBuildRequest>,
    #[serde(default = "default_true")]
    pub enable_kiting: bool,
    #[serde(default = "default_true")]
    pub enable_actives: bool,
    #[serde(default)]
    pub updatedAt: i64,
}

impl Default for CombatBuildsSyncSchema {
    fn default() -> Self {
        Self { a: None, b: None, enable_kiting: true, enable_actives: true, updatedAt: 0 }
    }
}

impl Validate for CombatBuildsSyncSchema {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        if let Some(ref mut a) = self.a
            && let Err(e) = a.validate()
        {
            errs.merge_prefix("a", e);
        }
        if let Some(ref mut b) = self.b
            && let Err(e) = b.validate()
        {
            errs.merge_prefix("b", e);
        }
        errs.check_i64("updatedAt", self.updatedAt, None, Some(0), Some(MAX_EPOCH_MS));
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

// --- OpenAPI response schemas ---

#[derive(Debug, Serialize, ToSchema)]
pub struct CombatCatalogResponse {
    pub heroes: Vec<IndexMap<String, Value>>,
    pub max_level: i64,
    pub skills: IndexMap<String, Vec<IndexMap<String, Value>>>,
    pub items: Vec<IndexMap<String, Value>>,
    pub arcana: Vec<IndexMap<String, Value>>,
    pub arcana_slots_per_color: i64,
    pub factions: Vec<String>,
    pub enchantments: Vec<IndexMap<String, Value>>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct CombatStatsResponse {
    pub hero: String,
    pub level: i64,
    pub is_ranged: bool,
    pub stats: IndexMap<String, f64>,
    pub sources: IndexMap<String, IndexMap<String, f64>>,
    pub build_cost: i64,
    pub items_missing_price: Vec<String>,
    pub item_warnings: Vec<String>,
    pub enchantments_modeled: Vec<String>,
    pub enchantments_unmodeled: Vec<String>,
    pub skills: Option<Vec<IndexMap<String, Value>>>,
    pub basic_attack: Option<IndexMap<String, f64>>,
    pub burst: Option<f64>,
    pub procs: Option<Vec<IndexMap<String, Value>>>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct CombatDuelResponse {
    pub a: IndexMap<String, Value>,
    pub b: IndexMap<String, Value>,
    pub simulation: IndexMap<String, Value>,
    pub assumptions: Vec<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct CombatRuneRecommendationResponse {
    pub my_hero: String,
    pub enemy_hero: String,
    pub lane: String,
    pub level: i64,
    pub standard_preset: IndexMap<String, Value>,
    pub recommended_preset: IndexMap<String, Value>,
    pub hp_advantage: f64,
    pub trade_verdict: String,
    pub detailed_runes: Vec<IndexMap<String, Value>>,
}
