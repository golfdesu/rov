//! Combat engine: data loading, catalog, build validation and stats.
//! Stats = level base stats + items + Tier 3 arcana + enchantments.

use super::build::{Build, BuildStats, StatSources};
use super::data::{
    ARCANA_SLOTS_PER_COLOR, ATTACK_SPEED_CAP, BASE_ATTACKS_PER_SEC, BASE_CRIT_DAMAGE, CDR_CAP, MAX_LEVEL, PierceRule,
    TABLES, compile_item_pierce_rules, is_enchantment_modeled, lerp, lerp_by_level, vf,
};
use super::skill_mechanics::{Effect, extract_all};
use crate::pyfloat::{py_repr, py_round};
use crate::pyjson::truthy_opt as truthy;
use anyhow::{Context, Result, bail};
use indexmap::{IndexMap, IndexSet};
use regex::Regex;
use serde_json::{Map, Value, json};
use std::collections::HashSet;
use std::path::Path;
use std::sync::LazyLock;

/// Catalog traits of one hero (`hero_meta`).
#[derive(Clone, Debug)]
pub struct HeroMeta {
    pub role: Option<String>,
    pub primary_role: Option<String>,
    pub secondary_role: Option<String>,
    pub ranged: bool,
    pub damage_type: &'static str,
    pub has_true_damage: bool,
    pub has_hard_cc: bool,
    pub has_mobility: bool,
    pub has_heal_sustain: bool,
    pub has_shield: bool,
}

impl HeroMeta {
    pub fn to_json(&self) -> Map<String, Value> {
        let v = json!({
            "role": self.role, "primary_role": self.primary_role, "secondary_role": self.secondary_role,
            "ranged": self.ranged, "damage_type": self.damage_type, "has_true_damage": self.has_true_damage,
            "has_hard_cc": self.has_hard_cc, "has_mobility": self.has_mobility,
            "has_heal_sustain": self.has_heal_sustain, "has_shield": self.has_shield,
        });
        v.as_object().cloned().unwrap_or_default()
    }
}

/// Pre-parsed passive entry of an item (compiled once at `CombatEngine::load()`).
#[derive(Clone, Debug)]
pub struct ParsedPassive {
    pub text: String,
    pub group: Option<String>,
    pub is_unique_or_passive: bool,
    pub pierce_rules: Vec<PierceRule>,
}

/// Pre-parsed immutable item metadata used by `build_stats()` without per-call regexes.
#[derive(Clone, Debug)]
pub struct ParsedItem {
    pub is_boots: bool,
    pub is_support: bool,
    pub tier: i64,
    pub stats: Vec<(String, f64)>,
    pub boots_ms: f64,
    pub passives: Vec<ParsedPassive>,
    pub has_genesis: bool,
    pub has_magical_shadow: bool,
}

pub struct CombatEngine {
    pub level_stats: Map<String, Value>,
    pub skills: Map<String, Value>,
    pub items: IndexMap<String, Value>,
    pub parsed_items: IndexMap<String, ParsedItem>,
    pub item_aliases: IndexMap<String, String>,
    pub arcana: IndexMap<String, Value>,
    pub factions: Vec<String>,
    pub enchantments: IndexMap<String, Value>,
    pub enchantment_aliases: IndexMap<String, String>,
    pub hero_meta: IndexMap<String, HeroMeta>,
    /// `HERO_SKILL_EFFECTS` after the constructor merged auto-extracted mechanics in.
    pub skill_effects: IndexMap<(String, String), Effect>,
}

fn read_json(path: &Path) -> Result<Value> {
    let text = std::fs::read_to_string(path).with_context(|| format!("read {}", path.display()))?;
    Ok(serde_json::from_str(&text)?)
}

/// Python `repr()` of a list of strings, as used in error messages.
pub fn py_repr_list<S: AsRef<str>>(items: &[S]) -> String {
    let parts: Vec<String> = items
        .iter()
        .map(|s| {
            let s = s.as_ref();
            if s.contains('\'') && !s.contains('"') {
                format!("\"{s}\"")
            } else {
                format!("'{}'", s.replace('\\', "\\\\").replace('\'', "\\'"))
            }
        })
        .collect();
    format!("[{}]", parts.join(", "))
}

pub(crate) fn s<'a>(v: &'a Value, k: &str) -> Option<&'a str> {
    v.get(k).and_then(Value::as_str)
}

pub(crate) fn str_list(v: Option<&Value>) -> Vec<String> {
    v.and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(String::from).collect()
}

static PASSIVE_GROUP: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^(?:Unique\s+)?Passive\s*-\s*([^:]+):").expect("regex"));
static ARMOR_BREAK: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^(?:Unique\s+)?Passive:\s*Armor Pierce\s*\+\s*60\b").expect("regex"));

fn passive_group_name(text: &str) -> Option<String> {
    if let Some(c) = PASSIVE_GROUP.captures(text) {
        return Some(c[1].trim().to_string());
    }
    ARMOR_BREAK.is_match(text).then(|| "Armor Break".to_string())
}

fn add(map: &mut IndexMap<String, f64>, key: &str, v: f64) {
    let cur = map.get(key).copied().unwrap_or(0.0);
    map.insert(key.to_string(), cur + v);
}

fn round2(m: &IndexMap<String, f64>) -> IndexMap<String, f64> {
    m.iter().map(|(k, v)| (k.clone(), py_round(*v, 2))).collect()
}

impl CombatEngine {
    /// `base` is the repository root (holds `data/`).
    pub fn load(base: &Path) -> Result<Self> {
        let data = base.join("data");
        let level_stats =
            read_json(&data.join("hero_level_stats.json"))?["heroes"].as_object().cloned().unwrap_or_default();
        let skills = read_json(&data.join("hero_skills_full.json"))?["heroes"].as_object().cloned().unwrap_or_default();
        let items_list = read_json(&data.join("items.json"))?["items"].as_array().cloned().unwrap_or_default();
        let mut items = IndexMap::new();
        let mut parsed_items = IndexMap::new();
        let mut item_aliases = TABLES.default_item_aliases.clone();
        for i in &items_list {
            let name = s(i, "name").unwrap_or_default().to_string();
            let category = s(i, "category");
            let is_boots = category == Some("movement");
            let is_support = category == Some("support");
            let tier = i.get("tier").and_then(Value::as_i64).unwrap_or(0);
            let mut stats = Vec::new();
            let mut boots_ms = 0.0;
            for (k, v) in i.get("stats").and_then(Value::as_object).into_iter().flatten() {
                let val = vf(v);
                if is_boots && k == "movement_speed" {
                    boots_ms = val;
                }
                stats.push((k.clone(), val));
            }
            let raw_passives = str_list(i.get("passives"));
            let has_genesis = raw_passives.iter().any(|p| p.contains("Genesis:"));
            let has_magical_shadow = raw_passives.iter().any(|p| p.contains("Magical Shadow"));
            let passives = raw_passives
                .into_iter()
                .map(|text| {
                    let group = passive_group_name(&text);
                    let is_unique_or_passive = text.starts_with("Unique") || text.starts_with("Passive");
                    let pierce_rules = compile_item_pierce_rules(&text);
                    ParsedPassive { text, group, is_unique_or_passive, pierce_rules }
                })
                .collect();
            parsed_items.insert(
                name.clone(),
                ParsedItem { is_boots, is_support, tier, stats, boots_ms, passives, has_genesis, has_magical_shadow },
            );
            items.insert(name, i.clone());
        }
        for i in &items_list {
            let name = s(i, "name").unwrap_or_default();
            for old in str_list(i.get("alias")) {
                item_aliases.insert(old, name.to_string());
            }
        }
        let arcana_doc = read_json(&data.join("arcana.json"))?;
        let arcana: IndexMap<String, Value> = arcana_doc["arcana"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|a| a.get("tier").and_then(Value::as_i64) == Some(3))
            .map(|a| (s(a, "name").unwrap_or_default().to_string(), a.clone()))
            .collect();
        let ench = read_json(&data.join("enchantments.json"))?;
        let factions: Vec<String> =
            str_list(ench.get("factions")).into_iter().filter(|f| f != "League of Humans").collect();
        let ench_list = ench["enchantments"].as_array().cloned().unwrap_or_default();
        let enchantments: IndexMap<String, Value> =
            ench_list.iter().map(|e| (s(e, "name").unwrap_or_default().to_string(), e.clone())).collect();
        let mut enchantment_aliases = TABLES.enchantment_aliases.clone();
        for e in &ench_list {
            if let Some(Value::String(alias)) = e.get("alias") {
                enchantment_aliases.insert(alias.clone(), s(e, "name").unwrap_or_default().to_string());
            }
        }
        let heroes = read_json(&data.join("heroes_130_full.json"))?;

        let mut skill_effects: IndexMap<(String, String), Effect> = TABLES
            .hero_skill_effects
            .iter()
            .map(|(k, v)| {
                let (h, sl) = k.split_once('|').unwrap_or((k, ""));
                ((h.to_string(), sl.to_string()), v.clone())
            })
            .collect();
        for (k, eff) in extract_all(&skills) {
            let merged = match skill_effects.get(&k) {
                Some(cur) => {
                    let mut m = eff;
                    for (ck, cv) in cur {
                        m.insert(ck.clone(), cv.clone());
                    }
                    m
                }
                None => eff,
            };
            skill_effects.insert(k, merged);
        }

        let mut hero_meta = IndexMap::new();
        let empty = Value::Object(Map::new());
        for h in heroes.as_array().into_iter().flatten() {
            let feat = h.get("features").unwrap_or(&empty);
            let flag = |k: &str| truthy(h.get(k)) || truthy(feat.get(k));
            let name = s(h, "name").unwrap_or_default().to_string();
            let h_skills: Vec<Value> = skills.get(&name).and_then(Value::as_array).cloned().unwrap_or_default();
            let scale_sum = |keys: [&str; 2]| -> f64 {
                let mut total = 0.0;
                for sk in &h_skills {
                    for k in keys {
                        let v = sk.get("scaling").and_then(|sc| sc.get(k));
                        if matches!(v, Some(Value::Array(_))) {
                            continue;
                        }
                        if truthy(v) {
                            total += v.map_or(0.0, vf);
                        }
                    }
                }
                total
            };
            let ap_sc = scale_sum(["ap_pct", "bonus_ap_pct"]);
            let ad_sc = scale_sum(["ad_pct", "bonus_ad_pct"]);
            let has_mag = flag("has_magic_damage");
            let has_phys = flag("has_physical_damage");
            let magic_dom = has_mag && (!has_phys || (ap_sc > ad_sc && ap_sc >= 100.0));
            let role = s(h, "primary_role").map(String::from);
            hero_meta.insert(
                name,
                HeroMeta {
                    role: role.clone(),
                    primary_role: role,
                    secondary_role: s(h, "secondary_role").map(String::from),
                    ranged: s(h, "attack_range").unwrap_or("").to_lowercase().contains("rang"),
                    damage_type: if magic_dom { "Magic" } else { "Physical" },
                    has_true_damage: flag("has_true_damage"),
                    has_hard_cc: flag("has_hard_cc"),
                    has_mobility: flag("has_mobility"),
                    has_heal_sustain: flag("has_heal_sustain"),
                    has_shield: flag("has_shield"),
                },
            );
        }
        Ok(CombatEngine {
            level_stats,
            skills,
            items,
            parsed_items,
            item_aliases,
            arcana,
            factions,
            enchantments,
            enchantment_aliases,
            hero_meta,
            skill_effects,
        })
    }

    pub fn canonical_enchantment(&self, name: &str) -> String {
        self.enchantment_aliases.get(name).cloned().unwrap_or_else(|| name.to_string())
    }

    pub fn normalize_faction(faction: Option<&str>) -> Option<String> {
        let f = faction.filter(|f| !f.is_empty())?;
        Some(TABLES.faction_aliases.get(f).cloned().unwrap_or_else(|| f.to_string()))
    }

    pub fn hero_skills(&self, hero: &str) -> &[Value] {
        self.skills.get(hero).and_then(Value::as_array).map_or(&[], Vec::as_slice)
    }

    pub fn skill_effect(&self, hero: &str, slot: &str) -> Option<&Effect> {
        self.skill_effects.get(&(hero.to_string(), slot.to_string()))
    }

    pub fn catalog(&self) -> Value {
        let mut names: Vec<&String> = self.level_stats.keys().collect();
        names.sort();
        let heroes: Vec<Value> = names
            .iter()
            .map(|n| {
                let mut m = Map::new();
                m.insert("name".into(), json!(n));
                match self.hero_meta.get(*n) {
                    Some(meta) => m.extend(meta.to_json()),
                    None => {
                        m.insert("role".into(), Value::Null);
                        m.insert("ranged".into(), json!(false));
                    }
                }
                Value::Object(m)
            })
            .collect();
        let items: Vec<Value> = self
            .items
            .iter()
            .map(|(name, i)| {
                let mut m = Map::new();
                for k in ["name", "category", "tier", "price", "stats", "passives", "icon_url", "alias", "desc_th"] {
                    m.insert(k.into(), i.get(k).cloned().unwrap_or(Value::Null));
                }
                let mut pierce: IndexMap<&'static str, f64> = IndexMap::new();
                if let Some(parsed) = self.parsed_items.get(name) {
                    for passive in &parsed.passives {
                        for rule in &passive.pierce_rules {
                            let (k, v) = rule.eval(MAX_LEVEL, false, 0.0);
                            pierce.insert(k, v);
                        }
                    }
                }
                m.insert("pierce".into(), json!(pierce));
                Value::Object(m)
            })
            .collect();
        let arcana: Vec<Value> = self
            .arcana
            .values()
            .map(|a| {
                let mut m = Map::new();
                for k in ["name", "name_th", "color", "stats", "icon"] {
                    m.insert(k.into(), a.get(k).cloned().unwrap_or(Value::Null));
                }
                Value::Object(m)
            })
            .collect();
        let enchantments: Vec<Value> = self
            .enchantments
            .values()
            .map(|e| {
                let name = s(e, "name").unwrap_or_default();
                let effect = TABLES.enchantment_effects.get(&self.canonical_enchantment(name));
                json!({
                    "name": e.get("name"),
                    "alias": e.get("alias"),
                    "faction": e.get("faction"),
                    "tier": e.get("tier"),
                    "category": e.get("category_th"),
                    "description": e.get("description"),
                    "icon_url": e.get("icon_url"),
                    "modeled": is_enchantment_modeled(effect),
                    "note": effect.and_then(|x| x.get("note")),
                })
            })
            .collect();
        json!({
            "heroes": heroes,
            "max_level": MAX_LEVEL,
            "skills": self.skills,
            "items": items,
            "arcana": arcana,
            "arcana_slots_per_color": ARCANA_SLOTS_PER_COLOR,
            "factions": self.factions,
            "enchantments": enchantments,
        })
    }

    /// Normalizes aliases in place and rejects invalid builds (messages match the Python engine).
    pub fn validate(&self, build: &mut Build) -> Result<()> {
        if let Some(c) = TABLES.hero_aliases.get(&build.hero) {
            build.hero = c.clone();
        }
        if !self.level_stats.contains_key(&build.hero) {
            bail!("Unknown hero: {}", build.hero);
        }
        if !(1..=MAX_LEVEL).contains(&build.level) {
            bail!("Level must be 1-{MAX_LEVEL}");
        }
        if build.items.len() > 6 {
            bail!("At most 6 items");
        }
        build.items =
            build.items.iter().map(|n| self.item_aliases.get(n).cloned().unwrap_or_else(|| n.clone())).collect();
        for name in &build.items {
            if !self.items.contains_key(name) {
                bail!("Unknown item: {name}");
            }
        }
        let mut norm: IndexMap<String, i64> = IndexMap::new();
        for (name, count) in &build.arcana {
            let canonical = TABLES.arcana_aliases.get(name).cloned().unwrap_or_else(|| name.clone());
            *norm.entry(canonical).or_insert(0) += count;
        }
        build.arcana = norm;
        let mut per_color: IndexMap<String, i64> = IndexMap::new();
        for (name, count) in &build.arcana {
            let Some(a) = self.arcana.get(name) else { bail!("Unknown Tier 3 arcana: {name}") };
            if *count < 0 {
                bail!("Negative arcana count: {name}");
            }
            *per_color.entry(s(a, "color").unwrap_or_default().to_string()).or_insert(0) += count;
        }
        for (color, total) in &per_color {
            if *total > ARCANA_SLOTS_PER_COLOR {
                bail!("{color} arcana exceeds {ARCANA_SLOTS_PER_COLOR} slots ({total})");
            }
        }
        for (slot, val) in &build.skill_levels {
            if *val < 0 {
                bail!("Invalid skill level for {slot}: {val}");
            }
        }
        for (slot, val) in &build.skill_hits {
            if *val < 1 {
                bail!("Invalid skill hits for {slot}: {val}");
            }
        }
        for (slot, val) in &build.skill_charges {
            if !(0.0..=1.0).contains(val) {
                bail!("Invalid skill charge for {slot}: {}", py_repr(*val));
            }
        }
        self.validate_enchantments(build)
    }

    fn validate_enchantments(&self, build: &Build) -> Result<()> {
        let prim = Self::normalize_faction(build.primary_faction.as_deref());
        let canonical: HashSet<&String> = self.factions.iter().collect();
        if let Some(p) = &prim
            && !canonical.contains(p)
        {
            bail!("Unknown primary faction: {}", build.primary_faction.as_deref().unwrap_or(""));
        }
        let ench_of = |raw: &str| -> Result<(Option<String>, i64)> {
            let e = self
                .enchantments
                .get(&self.canonical_enchantment(raw))
                .with_context(|| format!("Unknown enchantment: {raw}"))?;
            Ok((Self::normalize_faction(s(e, "faction")), e.get("tier").and_then(Value::as_i64).unwrap_or(0)))
        };
        if !build.primary_enchantments.is_empty() {
            let Some(p) = prim.as_ref().filter(|p| canonical.contains(p)) else {
                bail!("primary faction required (one of {})", py_repr_list(&self.factions));
            };
            let mut seen: HashSet<i64> = HashSet::new();
            for raw in &build.primary_enchantments {
                let (f, tier) = ench_of(raw)?;
                if f.as_ref() != Some(p) {
                    bail!("{raw} is not a {p} enchantment");
                }
                if !(1..=3).contains(&tier) {
                    bail!("primary faction cannot take tier {tier} enchantment {raw}");
                }
                if !seen.insert(tier) {
                    bail!("Only one tier {tier} enchantment allowed in primary faction");
                }
            }
        }
        let mut sec: IndexSet<String> = IndexSet::new();
        if let Some(sf_all) = build.secondary_faction.as_deref().filter(|x| !x.is_empty()) {
            for sf in sf_all.split(',') {
                let Some(n) = Self::normalize_faction(Some(sf.trim())) else { continue };
                if !canonical.contains(&n) {
                    bail!("Unknown secondary faction: {}", sf.trim());
                }
                if prim.as_ref() == Some(&n) {
                    bail!("Primary and secondary factions must differ");
                }
                sec.insert(n);
            }
        }
        if !build.secondary_enchantments.is_empty() {
            if build.secondary_enchantments.len() > 2 {
                bail!("secondary faction cannot have more than 2 enchantments");
            }
            let mut picked: Vec<(Option<String>, i64)> = Vec::new();
            for raw in &build.secondary_enchantments {
                let (f, tier) = ench_of(raw)?;
                if !(1..=2).contains(&tier) {
                    bail!("secondary faction cannot take tier {tier} enchantment {raw}");
                }
                if prim.is_some() && f == prim {
                    bail!("Primary and secondary factions must differ");
                }
                if !sec.is_empty() && !f.as_ref().is_some_and(|x| sec.contains(x)) {
                    let mut sorted: Vec<&String> = sec.iter().collect();
                    sorted.sort();
                    let shown = f.clone().unwrap_or_else(|| "None".into());
                    bail!("{raw} ({shown}) does not match secondary faction {}", py_repr_list(&sorted));
                }
                picked.push((f, tier));
            }
            if picked.len() == 2 {
                let ((f1, t1), (f2, t2)) = (&picked[0], &picked[1]);
                if f1 == f2 {
                    if t1 == t2 {
                        bail!("Only one tier {t1} enchantment allowed in secondary faction");
                    }
                } else if *t1 != 1 || *t2 != 1 {
                    bail!("When choosing secondary enchantments from different factions, both must be tier 1");
                }
            }
        }
        Ok(())
    }

    /// `build_stats`: validates (normalizing `build` in place) and totals every stat source.
    pub fn build_stats(&self, build: &mut Build) -> Result<BuildStats> {
        self.validate(build)?;
        let levels = &self.level_stats[&build.hero]["levels"];
        let lv = &levels[build.level.to_string()];
        let lv15 = &levels[MAX_LEVEL.to_string()];
        let or0 = |v: Option<&Value>| match v {
            Some(x) if truthy(Some(x)) => x.clone(),
            _ => json!(0),
        };
        let is_mana_hero = vf(&or0(lv15.get("max_resource"))) >= 350.0;
        let mut base: IndexMap<String, Value> = IndexMap::new();
        base.insert("max_hp".into(), lv["hp"].clone());
        base.insert("max_mana".into(), if is_mana_hero { or0(lv.get("max_resource")) } else { json!(0) });
        base.insert("armor".into(), lv["armor"].clone());
        base.insert("magic_defense".into(), lv["magic_defense"].clone());
        base.insert("attack_damage".into(), lv["attack_damage"].clone());
        base.insert("movement_speed".into(), lv["movement_speed"].clone());
        base.insert("attack_speed".into(), or0(lv.get("attack_speed")));
        base.insert("critical_chance".into(), or0(lv.get("critical_chance")));
        let crit = lv.get("critical_damage").cloned().unwrap_or(json!(BASE_CRIT_DAMAGE));
        base.insert("critical_damage".into(), if truthy(Some(&crit)) { crit } else { json!(BASE_CRIT_DAMAGE) });
        base.insert("hp_regen_5s".into(), or0(lv.get("hp_regen_5s")));
        let regen = or0(lv.get("resource_regen_5s"));
        let mana_regen = if is_mana_hero && vf(&regen) > 0.0 { regen } else { json!(0) };
        base.insert("mana_regen_5s".into(), mana_regen);

        let mut item_stats: IndexMap<String, f64> = IndexMap::new();
        let mut warnings: Vec<String> = Vec::new();
        let mut seen_items: HashSet<String> = HashSet::new();
        let mut seen_unique: HashSet<&str> = HashSet::new();
        let mut groups: HashSet<String> = HashSet::new();
        let mut pierce_by_group: IndexMap<&str, Vec<&[PierceRule]>> = IndexMap::new();
        let mut pierce_ungrouped: Vec<&[PierceRule]> = Vec::new();
        let (mut boots_ms, mut boots_count) = (0.0f64, 0);
        let meta = self.hero_meta.get(&build.hero);
        let dmg_type = meta.map_or("Physical", |m| m.damage_type);
        let is_ranged = meta.is_some_and(|m| m.ranged);
        let level = build.level;

        for name in &build.items {
            let parsed = &self.parsed_items[name];
            let is_dup = !seen_items.insert(name.clone());
            if parsed.is_boots {
                boots_count += 1;
                boots_ms = boots_ms.max(parsed.boots_ms);
            }
            for (k, v) in &parsed.stats {
                if parsed.is_boots && (k == "movement_speed" || is_dup) {
                    continue;
                }
                if is_dup && name == "Claves Sancti" && (k == "critical_chance" || k == "critical_damage") {
                    continue;
                }
                if is_dup && name == "Magic Ring" && k == "cooldown_reduction" {
                    continue;
                }
                add(&mut item_stats, k, *v);
            }
            for passive in &parsed.passives {
                match passive.group.as_deref() {
                    Some(group) => {
                        if group == "Stab" {
                            pierce_by_group.entry(group).or_default().push(&passive.pierce_rules);
                        }
                        if !groups.insert(group.to_string()) {
                            continue;
                        }
                        if group != "Stab" {
                            pierce_ungrouped.push(&passive.pierce_rules);
                        }
                    }
                    None => {
                        if passive.is_unique_or_passive && seen_unique.contains(passive.text.as_str()) {
                            continue;
                        }
                        seen_unique.insert(passive.text.as_str());
                        pierce_ungrouped.push(&passive.pierce_rules);
                    }
                }
            }
            let mut once = |key: &str| groups.insert(key.to_string());
            if name == "Medallion of Troy" && once("Harmony_applied") {
                add(&mut item_stats, "magic_defense", lerp(8.0, 112.0, level));
            }
            if name == "Gilded Greaves" && once("GildedRes_applied") {
                add(&mut item_stats, "resistance", 35.0);
            }
            if name == "Sonic Boots" && once("SonicDR_applied") {
                add(&mut item_stats, "physical_damage_taken_pct", -10.0);
            }
            if name == "Blade of Eternity" && once("WarRage_applied") {
                add(&mut item_stats, "damage_dealt_pct", 10.0);
            }
            if parsed.is_support && parsed.tier >= 2 && once("Reward_applied") {
                let (prim_val, hp_val) = if parsed.tier == 3 {
                    (lerp(32.0, 60.0, level), lerp(400.0, 820.0, level))
                } else {
                    (lerp(16.0, 30.0, level), lerp(200.0, 410.0, level))
                };
                add(&mut item_stats, "max_hp", hp_val);
                if dmg_type == "Magic" {
                    add(&mut item_stats, "ability_power", prim_val * 2.0);
                } else {
                    add(&mut item_stats, "attack_damage", prim_val);
                }
            }
            if parsed.has_genesis && once("Genesis_applied") {
                let d = lerp(32.0, 60.0, level);
                add(&mut item_stats, "armor", d);
                add(&mut item_stats, "magic_defense", d);
            }
            if parsed.has_magical_shadow && once("MagicalShadow_applied") {
                add(&mut item_stats, "cooldown_reduction", 5.0);
                add(&mut item_stats, "attack_speed", 5.0);
            }
            if name == "Hecate's Diadem" && once("Kich_applied") {
                add(&mut item_stats, "ability_power_pct", 35.0);
            }
            if name == "Omni Arms" && once("OmniArms_warned") {
                warnings.push(
                    "Omni Arms (Five Forces): รูป item_card.jpg ไม่ระบุตัวเลข %AD โบนัส จึงคำนวณเฉพาะค่าสถานะพื้นฐานและ Speed Up (+10% MS)"
                        .into(),
                );
            }
        }
        if boots_ms > 0.0 {
            add(&mut item_stats, "movement_speed", boots_ms);
        }
        if boots_count > 1 {
            warnings.push("รองเท้าหลายคู่: โบนัสความเร็วเคลื่อนที่ไม่ทับซ้อน (คิดเฉพาะคู่ที่เร็วที่สุด)".into());
        }

        let mut arcana_stats: IndexMap<String, f64> = IndexMap::new();
        for (name, count) in &build.arcana {
            for (k, v) in self.arcana[name]["stats"].as_object().into_iter().flatten() {
                let key = TABLES.arcana_key_map.get(k).cloned().unwrap_or_else(|| k.clone());
                add(&mut arcana_stats, &key, vf(v) * *count as f64);
            }
        }

        let mut ench_stats: IndexMap<String, f64> = IndexMap::new();
        let (mut modeled, mut unmodeled) = (Vec::new(), Vec::new());
        for raw in build.enchantments() {
            let effect = TABLES.enchantment_effects.get(&self.canonical_enchantment(raw));
            let Some(effect) = effect.filter(|e| is_enchantment_modeled(Some(e))) else {
                unmodeled.push(raw.clone());
                continue;
            };
            modeled.push(raw.clone());
            let side_key = if is_ranged { "ranged_stats" } else { "melee_stats" };
            for group in ["stats", side_key] {
                for (k, v) in effect.get(group).and_then(Value::as_object).into_iter().flatten() {
                    add(&mut ench_stats, k, lerp_by_level(v, level));
                }
            }
            for (k, mult) in effect.get("item_multipliers").and_then(Value::as_object).into_iter().flatten() {
                let gain = item_stats.get(k).copied().unwrap_or(0.0) * (vf(mult) - 1.0);
                add(&mut ench_stats, k, gain);
            }
        }

        let basef = |k: &str| base.get(k).map_or(0.0, vf);
        let get = |m: &IndexMap<String, f64>, k: &str| m.get(k).copied().unwrap_or(0.0);
        let mut stats: IndexMap<String, f64> = TABLES
            .stat_keys
            .iter()
            .map(|k| (k.clone(), basef(k) + get(&item_stats, k) + get(&arcana_stats, k) + get(&ench_stats, k)))
            .collect();
        let hp_pct = get(&item_stats, "max_hp_pct");
        if hp_pct != 0.0 {
            let gain = get(&stats, "max_hp") * (hp_pct / 100.0);
            add(&mut stats, "max_hp", gain);
            add(&mut item_stats, "max_hp", gain);
        }
        let bonus_hp = get(&stats, "max_hp") - basef("max_hp");
        for rules in &pierce_ungrouped {
            for rule in *rules {
                let (k, v) = rule.eval(level, is_ranged, bonus_hp);
                add(&mut item_stats, k, v);
                add(&mut stats, k, v);
            }
        }
        for rule_lists in pierce_by_group.values() {
            let mut best: IndexMap<&'static str, f64> = IndexMap::new();
            for rules in rule_lists {
                for rule in *rules {
                    let (k, v) = rule.eval(level, is_ranged, bonus_hp);
                    let cur = best.get(k).copied().unwrap_or(0.0);
                    best.insert(k, cur.max(v));
                }
            }
            for (k, v) in best {
                add(&mut item_stats, k, v);
                add(&mut stats, k, v);
            }
        }
        if seen_items.contains("Mage Robe") {
            let repl = 100.0f64.min(lerp(26.0, 40.0, level) + 0.02 * bonus_hp);
            add(&mut item_stats, "ability_power", repl);
            add(&mut stats, "ability_power", repl);
        }
        let ap_pct = get(&item_stats, "ability_power_pct");
        if ap_pct != 0.0 {
            let gain = get(&stats, "ability_power") * (ap_pct / 100.0);
            add(&mut stats, "ability_power", gain);
            add(&mut item_stats, "ability_power", gain);
        }
        if seen_items.contains("Frostguard") {
            let d = 230.0f64.min(0.5 * get(&stats, "ability_power"));
            for k in ["armor", "magic_defense"] {
                add(&mut item_stats, k, d);
                add(&mut stats, k, d);
            }
        }
        if seen_items.contains("Holy of Holies") {
            let pct = 0.5 * (get(&stats, "ability_power") / 100.0);
            add(&mut item_stats, "damage_dealt_pct", pct);
            add(&mut item_stats, "damage_taken_pct", -pct);
            add(&mut stats, "damage_dealt_pct", pct);
            add(&mut stats, "damage_taken_pct", -pct);
        }
        if seen_items.contains("Rhea's Blessing") && get(&stats, "magic_life_steal") > 0.0 {
            let cdr = 0.5 * get(&stats, "magic_life_steal");
            add(&mut item_stats, "cooldown_reduction", cdr);
            add(&mut stats, "cooldown_reduction", cdr);
        }
        let ms_pct = basef("movement_speed_pct")
            + get(&item_stats, "movement_speed_pct")
            + get(&arcana_stats, "movement_speed_pct")
            + get(&ench_stats, "movement_speed_pct");
        let ms = get(&stats, "movement_speed") * (1.0 + ms_pct / 100.0);
        stats.insert("movement_speed".into(), ms);
        let base_ad = basef("attack_damage");
        stats.insert("base_attack_damage".into(), base_ad);
        stats.insert("bonus_attack_damage".into(), get(&stats, "attack_damage") - base_ad);
        stats.insert("critical_chance".into(), 100.0f64.min(get(&stats, "critical_chance")));
        stats.insert("attack_speed".into(), ATTACK_SPEED_CAP.min(get(&stats, "attack_speed")));
        stats.insert("cooldown_reduction_uncapped".into(), get(&stats, "cooldown_reduction"));
        stats.insert("cooldown_reduction".into(), CDR_CAP.min(get(&stats, "cooldown_reduction")));
        for k in ["armor_pierce_pct", "magic_pierce_pct", "resistance"] {
            stats.insert(k.into(), 100.0f64.min(get(&stats, k)));
        }
        stats.insert("attacks_per_sec".into(), BASE_ATTACKS_PER_SEC * (1.0 + get(&stats, "attack_speed") / 100.0));
        let stats = round2(&stats);

        let prices: Vec<Option<&Value>> = build.items.iter().map(|n| self.items[n].get("price")).collect();
        let paid: Vec<&Value> = prices.iter().flatten().copied().filter(|p| truthy(Some(p))).collect();
        let build_cost = if paid.iter().all(|p| p.is_i64()) {
            json!(paid.iter().filter_map(|p| p.as_i64()).sum::<i64>())
        } else {
            json!(paid.iter().map(|p| vf(p)).sum::<f64>())
        };
        Ok(BuildStats {
            hero: build.hero.clone(),
            level,
            is_ranged,
            stats,
            sources: StatSources {
                level: base,
                items: round2(&item_stats),
                arcana: round2(&arcana_stats),
                enchantments: round2(&ench_stats),
            },
            build_cost,
            items_missing_price: build
                .items
                .iter()
                .zip(&prices)
                .filter(|(_, p)| !truthy(**p))
                .map(|(n, _)| n.clone())
                .collect(),
            item_warnings: warnings,
            enchantments_modeled: modeled,
            enchantments_unmodeled: unmodeled,
        })
    }
}
