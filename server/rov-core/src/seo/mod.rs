//! Facts behind the public SEO pages (/tier, /counter/{slug}): pro results, 1v1 simulation and slugs
//!. HTML lives in `pages.rs`.

pub mod pages;
pub mod payloads;

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::LazyLock;

use anyhow::{Context, Result};
use chrono::{DateTime, NaiveDate, NaiveDateTime};
use indexmap::IndexMap;
use regex::Regex;
use serde_json::Value;

use crate::dates::{HERO_REWORKS, match_date};
use crate::matchup_reasons::{ReasonCode, explain_duel, explain_pro_counter};
use crate::pyfloat::py_max;
use crate::ranked::tips::MatchupIndex;

pub use crate::predictor::tables::LANE_KEYS as LANES;
pub const TIERS: [&str; 5] = ["S+", "S", "A", "B", "C"];
pub const MIN_GAMES: i64 = 10;
const MIN_OPPONENTS: usize = 5;
const PRIOR_GAMES: i64 = 20;
const LIFT_PRIOR_GAMES: i64 = 12;
const MECH_SAME_LANE_WEIGHT: f64 = 0.08;
const MECH_CROSS_LANE_WEIGHT: f64 = 0.03;
const PRO_COUNTER_CSV_WEIGHT: f64 = 0.45;
const PRO_DIRECT_LANE_CSV_WEIGHT: f64 = 0.30;
const PRO_SYNERGY_CSV_WEIGHT: f64 = 0.50;
const TOP_PAIRS: usize = 5;
const DUEL_ROWS: usize = 6;
const MAX_ITEM_HEROES: usize = 4;

/// Shared games of a page's hero and `hero`; whose wins are counted is named on each HeroFacts list.
#[derive(Clone, Debug)]
pub struct Pairing {
    pub hero: String,
    pub wins: i64,
    pub games: i64,
    pub ban_lift: Option<f64>,
    pub reasons: Vec<ReasonCode>,
}

impl Pairing {
    pub fn is_ban_counter(&self) -> bool {
        self.ban_lift.is_some() && (self.games < MIN_GAMES || 2 * self.wins <= self.games)
    }

    pub fn win_pct(&self) -> f64 {
        if self.games != 0 { 100.0 * self.wins as f64 / self.games as f64 } else { 0.0 }
    }
}

#[derive(Clone, Debug)]
pub struct Duel {
    pub opponent: String,
    /// This hero's edge at Lv.4 / Lv.10 / Lv.15.
    pub margins: [f64; 3],
    pub reasons: Vec<ReasonCode>,
}

#[derive(Clone, Debug)]
pub struct ItemTip {
    pub item: String,
    pub reason: String,
    pub heroes: Vec<String>,
}

#[derive(Clone, Debug)]
pub struct HeroFacts {
    pub name: String,
    pub slug: String,
    pub lanes: Vec<String>,
    /// Tier in the main lane.
    pub tier: String,
    pub lane_tiers: IndexMap<String, Value>,
    pub avatar: String,
    pub card: String,
    pub picks: i64,
    pub wins: i64,
    pub bans: i64,
    pub pick_pct: f64,
    pub ban_pct: f64,
    /// Wins of the listed hero against this one.
    pub counters: Vec<Pairing>,
    /// Wins of this hero.
    pub strong_against: Vec<Pairing>,
    /// Wins of the pair.
    pub allies: Vec<Pairing>,
    pub duels: Vec<Duel>,
    /// What others buy to beat this hero.
    pub items_against: Vec<ItemTip>,
    /// What this hero buys to beat others.
    pub items_for: Vec<ItemTip>,
    pub indexable: bool,
}

impl HeroFacts {
    pub fn win_pct(&self) -> Option<f64> {
        (self.picks >= MIN_GAMES).then(|| 100.0 * self.wins as f64 / self.picks as f64)
    }
}

pub struct SeoData {
    /// Canonical name -> facts, in hero catalog order.
    pub heroes: IndexMap<String, HeroFacts>,
    /// Slug -> canonical name.
    pub by_slug: HashMap<String, String>,
    pub games: usize,
    pub years: (String, String),
    pub last_game: Option<NaiveDate>,
    pub updated: Option<NaiveDate>,
}

impl SeoData {
    pub fn by_slug(&self, slug: &str) -> Option<&HeroFacts> {
        self.by_slug.get(slug).map(|n| &self.heroes[n])
    }
}

/// Pro matchup lifts from the data/pro_*.csv sheets, keyed (hero, other).
#[derive(Default)]
pub struct ProIntel {
    pub counters: HashMap<(String, String), f64>,
    pub direct_lane: HashMap<(String, String), f64>,
    pub synergies: HashMap<(String, String), f64>,
    pub ban_lifts: HashMap<(String, String), f64>,
}

static SLUG_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new("[^a-z0-9]+").unwrap());

/// Lowercase ASCII URL slug: "Kil'Groth" -> kilgroth, "Flowborn (Mage)" -> flowborn-mage.
pub fn hero_slug(name: &str) -> String {
    let lowered = name.to_lowercase().replace('\'', "");
    SLUG_RE.replace_all(&lowered, "-").trim_matches('-').to_string()
}

fn bt_vs_expected(a: f64, b: f64) -> f64 {
    let denom = a + b - 2.0 * a * b;
    if denom > 1e-9 { (a * (1.0 - b)) / denom } else { 0.5 }
}

fn bt_ally_expected(a: f64, b: f64) -> f64 {
    let denom = 1.0 - a - b + 2.0 * a * b;
    if denom > 1e-9 { (a * b) / denom } else { 0.5 }
}

type Margins = HashMap<(String, String), (f64, f64, f64, bool)>;

fn mech_bonus(winner: &str, loser: &str, facts: &IndexMap<String, HeroFacts>, margins: &Margins) -> f64 {
    let Some(&(lv4, lv10, lv15, _)) = margins.get(&(winner.to_string(), loser.to_string())) else { return 0.0 };
    let raw = (0.25 * lv4 + 0.35 * lv10 + 0.40 * lv15) / 100.0;
    let same = facts[winner].lanes.iter().any(|l| facts[loser].lanes.contains(l));
    (if same { MECH_SAME_LANE_WEIGHT } else { MECH_CROSS_LANE_WEIGHT }) * raw
}

/// Best pairings first: MIN_GAMES and >50% WR, unless `allow_ban` lets a protective-ban counter in.
fn rank(pairs: Vec<Pairing>, score: impl Fn(&Pairing) -> f64, allow_ban: bool) -> Vec<Pairing> {
    let mut good: Vec<(f64, Pairing)> = pairs
        .into_iter()
        .filter(|p| (p.games >= MIN_GAMES && 2 * p.wins > p.games) || (allow_ban && p.ban_lift.is_some()))
        .map(|p| (score(&p), p))
        .collect();
    good.sort_by(|a, b| {
        b.0.partial_cmp(&a.0)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(b.1.games.cmp(&a.1.games))
            .then(a.1.hero.cmp(&b.1.hero))
    });
    good.into_iter().take(TOP_PAIRS).map(|(_, p)| p).collect()
}

/// Group (swing, hero, item, reason) rows by item, largest swing first.
fn item_tips(mut rows: Vec<(f64, String, String, String)>) -> Vec<ItemTip> {
    rows.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal).then(a.1.cmp(&b.1)));
    let mut grouped: IndexMap<(String, String), Vec<String>> = IndexMap::new();
    for (_, hero, item, reason) in rows {
        grouped.entry((item, reason)).or_default().push(hero);
    }
    grouped
        .into_iter()
        .map(|((item, reason), mut heroes)| {
            heroes.truncate(MAX_ITEM_HEROES);
            ItemTip { item, reason, heroes }
        })
        .collect()
}

/// Python `datetime.fromisoformat(s).date()` for the forms dataset_metadata.json uses.
fn iso_date(s: &str) -> Option<NaiveDate> {
    if let Ok(d) = DateTime::parse_from_rfc3339(s) {
        return Some(d.date_naive());
    }
    for fmt in ["%Y-%m-%dT%H:%M:%S%.f", "%Y-%m-%d %H:%M:%S%.f", "%Y-%m-%dT%H:%M", "%Y-%m-%d %H:%M"] {
        if let Ok(d) = NaiveDateTime::parse_from_str(s, fmt) {
            return Some(d.date());
        }
    }
    NaiveDate::parse_from_str(s, "%Y-%m-%d").ok()
}

fn str_of<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str).filter(|s| !s.is_empty())
}

fn str_list(v: &Value, key: &str) -> Vec<String> {
    v.get(key)
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect())
        .unwrap_or_default()
}

type Counts = HashMap<(String, String), i64>;

fn get2(c: &Counts, a: &str, b: &str) -> i64 {
    *c.get(&(a.to_string(), b.to_string())).unwrap_or(&0)
}

/// `build_seo_data`. `heroes` are hero catalog rows plus `card_url`; `reworks` defaults to HERO_REWORKS.
pub fn build_seo_data(
    heroes: &[Value],
    matches: &[Value],
    index: &MatchupIndex,
    updated_at: Option<&str>,
    reworks: Option<&[(String, NaiveDate)]>,
    pro: &ProIntel,
) -> SeoData {
    let mut facts: IndexMap<String, HeroFacts> = IndexMap::new();
    for hero in heroes {
        let name = hero["name"].as_str().unwrap_or("").to_string();
        let lane_raw = match hero.get("lane") {
            Some(Value::String(s)) => s.clone(),
            _ => String::new(),
        };
        let mut lanes: Vec<String> =
            lane_raw.split(',').map(str::trim).filter(|l| LANES.contains(l)).map(String::from).collect();
        if let Some(main) = hero.get("main_pro_lane").and_then(Value::as_str).filter(|m| LANES.contains(m)) {
            let rest: Vec<String> = lanes.iter().filter(|l| *l != main).cloned().collect();
            lanes = std::iter::once(main.to_string()).chain(rest).collect();
        }
        let tier = str_of(hero, "tier").unwrap_or("C");
        let tier = if TIERS.contains(&tier) { tier } else { "C" }.to_string();
        let lane_tiers_src = hero.get("lane_tiers").and_then(Value::as_object);
        let tier_lanes: Vec<String> = if lanes.is_empty() { vec!["DS_Lane".into()] } else { lanes.clone() };
        let lane_tiers = tier_lanes
            .iter()
            .map(|l| (l.clone(), lane_tiers_src.and_then(|m| m.get(l)).cloned().unwrap_or(Value::String(tier.clone()))))
            .collect();
        let image = str_of(hero, "image_url");
        facts.insert(
            name.clone(),
            HeroFacts {
                slug: hero_slug(&name),
                lanes: if lanes.is_empty() { vec!["DS_Lane".into()] } else { lanes },
                tier,
                lane_tiers,
                avatar: image.unwrap_or("/logo.png").to_string(),
                card: str_of(hero, "card_url").or(image).unwrap_or("/logo.png").to_string(),
                name,
                picks: 0,
                wins: 0,
                bans: 0,
                pick_pct: 0.0,
                ban_pct: 0.0,
                counters: vec![],
                strong_against: vec![],
                allies: vec![],
                duels: vec![],
                items_against: vec![],
                items_for: vec![],
                indexable: false,
            },
        );
    }

    let default_reworks: Vec<(String, NaiveDate)> = HERO_REWORKS
        .iter()
        .map(|(h, (y, m, d))| (h.to_string(), NaiveDate::from_ymd_opt(*y, *m, *d).unwrap()))
        .collect();
    let reworks = reworks.unwrap_or(&default_reworks);
    let mut rework_eligible: IndexMap<&str, usize> = reworks.iter().map(|(h, _)| (h.as_str(), 0)).collect();
    let (mut picks, mut wins, mut bans, mut picked_games) = (
        HashMap::<String, i64>::new(),
        HashMap::<String, i64>::new(),
        HashMap::<String, i64>::new(),
        HashMap::<String, i64>::new(),
    );
    let (mut versus, mut versus_wins, mut allied, mut allied_wins) =
        (Counts::new(), Counts::new(), Counts::new(), Counts::new());
    let mut dates: Vec<NaiveDate> = Vec::new();
    for m in matches {
        let raw_date = match m.get("date") {
            Some(Value::String(s)) => s.clone(),
            Some(Value::Null) | None => String::new(),
            Some(other) => other.to_string(),
        };
        let played = match_date(&raw_date);
        if let Some(d) = played {
            dates.push(d);
        }
        let pre: HashSet<&str> =
            reworks.iter().filter(|(_, cut)| played.is_some_and(|p| p < *cut)).map(|(h, _)| h.as_str()).collect();
        for (hero, n) in rework_eligible.iter_mut() {
            if !pre.contains(hero) {
                *n += 1;
            }
        }
        let keep = |v: Vec<String>| -> Vec<String> {
            v.into_iter().filter(|n| facts.contains_key(n) && !pre.contains(n.as_str())).collect()
        };
        let blue = keep(str_list(m, "blue_picks"));
        let red = keep(str_list(m, "red_picks"));
        let blue_win = match &m["blue_win"] {
            Value::Bool(b) => *b as i64,
            v => v.as_i64().or_else(|| v.as_f64().map(|f| f as i64)).unwrap_or(0),
        };
        let picked: HashSet<&String> = blue.iter().chain(&red).collect();
        for h in picked {
            *picked_games.entry(h.clone()).or_default() += 1;
        }
        let banned: HashSet<String> = str_list(m, "blue_bans").into_iter().chain(str_list(m, "red_bans")).collect();
        for h in banned {
            if facts.contains_key(&h) && !pre.contains(h.as_str()) {
                *bans.entry(h).or_default() += 1;
            }
        }
        for (team, enemies, won) in [(&blue, &red, blue_win), (&red, &blue, 1 - blue_win)] {
            for name in team {
                *picks.entry(name.clone()).or_default() += 1;
                *wins.entry(name.clone()).or_default() += won;
                for enemy in enemies {
                    if enemy != name {
                        *versus.entry((name.clone(), enemy.clone())).or_default() += 1;
                        *versus_wins.entry((name.clone(), enemy.clone())).or_default() += won;
                    }
                }
            }
            for i in 0..team.len() {
                for j in i + 1..team.len() {
                    for (a, b) in [(&team[i], &team[j]), (&team[j], &team[i])] {
                        *allied.entry((a.clone(), b.clone())).or_default() += 1;
                        *allied_wins.entry((a.clone(), b.clone())).or_default() += won;
                    }
                }
            }
        }
    }

    let mut flips_for: HashMap<&str, Vec<(f64, String, String, String)>> = HashMap::new();
    let mut flips_against: HashMap<&str, Vec<(f64, String, String, String)>> = HashMap::new();
    for ((hero, opp), (swing, item, reason)) in &index.flips {
        flips_for.entry(hero).or_default().push((*swing, opp.clone(), item.clone(), reason.clone()));
        flips_against.entry(opp).or_default().push((*swing, hero.clone(), item.clone(), reason.clone()));
    }

    let n = |c: &HashMap<String, i64>, k: &str| *c.get(k).unwrap_or(&0);
    let base_wr: HashMap<&str, f64> = facts
        .keys()
        .map(|k| (k.as_str(), (n(&wins, k) as f64 + (PRIOR_GAMES / 2) as f64) / (n(&picks, k) + PRIOR_GAMES) as f64))
        .collect();
    let lookup =
        |m: &HashMap<(String, String), f64>, a: &str, b: &str| *m.get(&(a.to_string(), b.to_string())).unwrap_or(&0.0);
    let vs_score = |winner: &str, loser: &str, p: &Pairing| -> f64 {
        let mut raw_eb = (p.wins as f64 + LIFT_PRIOR_GAMES as f64 / 2.0) / (p.games + LIFT_PRIOR_GAMES) as f64;
        let expected = bt_vs_expected(base_wr[winner], base_wr[loser]);
        let mut lift = (p.wins as f64 - p.games as f64 * expected) / (p.games + LIFT_PRIOR_GAMES) as f64;
        if p.is_ban_counter() {
            raw_eb = py_max(0.55, raw_eb);
            lift = py_max(0.0, lift);
        }
        let mech = mech_bonus(winner, loser, &facts, &index.margins);
        let csv = PRO_COUNTER_CSV_WEIGHT * lookup(&pro.counters, winner, loser)
            + PRO_DIRECT_LANE_CSV_WEIGHT * lookup(&pro.direct_lane, winner, loser);
        0.40 * raw_eb + lift + mech + csv
    };
    let ally_score = |hero: &str, p: &Pairing| -> f64 {
        let raw_eb = (p.wins as f64 + LIFT_PRIOR_GAMES as f64 / 2.0) / (p.games + LIFT_PRIOR_GAMES) as f64;
        let expected = bt_ally_expected(base_wr[hero], base_wr[p.hero.as_str()]);
        let lift = (p.wins as f64 - p.games as f64 * expected) / (p.games + LIFT_PRIOR_GAMES) as f64;
        0.40 * raw_eb + lift + PRO_SYNERGY_CSV_WEIGHT * lookup(&pro.synergies, hero, &p.hero)
    };
    let ban_lift = |a: &str, b: &str| pro.ban_lifts.get(&(a.to_string(), b.to_string())).copied();

    let total = matches.len();
    let names: Vec<String> = facts.keys().cloned().collect();
    let mut computed: Vec<HeroFacts> = Vec::with_capacity(names.len());
    for name in &names {
        let mut hero = facts[name].clone();
        hero.picks = n(&picks, name);
        hero.wins = n(&wins, name);
        hero.bans = n(&bans, name);
        let hero_total = rework_eligible.get(name.as_str()).copied().unwrap_or(total);
        if hero_total > 0 {
            hero.pick_pct = 100.0 * n(&picked_games, name) as f64 / hero_total as f64;
            hero.ban_pct = 100.0 * hero.bans as f64 / hero_total as f64;
        }
        let others: Vec<&String> = names.iter().filter(|o| *o != name).collect();
        hero.counters = rank(
            others
                .iter()
                .map(|o| Pairing {
                    hero: (*o).clone(),
                    wins: get2(&versus_wins, o, name),
                    games: get2(&versus, o, name),
                    ban_lift: ban_lift(o, name),
                    reasons: Vec::new(),
                })
                .collect(),
            |p| vs_score(&p.hero, name, p),
            true,
        );
        for p in &mut hero.counters {
            p.reasons = explain_pro_counter(&p.hero, name, p.is_ban_counter(), p.wins, p.games, index);
        }
        hero.strong_against = rank(
            others
                .iter()
                .map(|o| Pairing {
                    hero: (*o).clone(),
                    wins: get2(&versus_wins, name, o),
                    games: get2(&versus, name, o),
                    ban_lift: ban_lift(name, o),
                    reasons: Vec::new(),
                })
                .collect(),
            |p| vs_score(name, &p.hero, p),
            true,
        );
        for p in &mut hero.strong_against {
            p.reasons = explain_pro_counter(name, &p.hero, p.is_ban_counter(), p.wins, p.games, index);
        }
        hero.allies = rank(
            others
                .iter()
                .map(|o| Pairing {
                    hero: (*o).clone(),
                    wins: get2(&allied_wins, name, o),
                    games: get2(&allied, name, o),
                    ban_lift: None,
                    reasons: Vec::new(),
                })
                .collect(),
            |p| ally_score(name, p),
            false,
        );
        let mut rivals: Vec<&String> = others
            .iter()
            .filter(|o| {
                index.margins.contains_key(&(name.clone(), (**o).clone())) && facts[**o].lanes[0] == hero.lanes[0]
            })
            .copied()
            .collect();
        let tier_idx = |o: &String| TIERS.iter().position(|t| *t == facts[o].tier).unwrap_or(TIERS.len());
        rivals.sort_by(|a, b| {
            get2(&versus, name, b).cmp(&get2(&versus, name, a)).then(tier_idx(a).cmp(&tier_idx(b))).then(a.cmp(b))
        });
        hero.duels = rivals
            .into_iter()
            .take(DUEL_ROWS)
            .map(|o| {
                let m = index.margins[&(name.clone(), o.clone())];
                Duel { opponent: o.clone(), margins: [m.0, m.1, m.2], reasons: explain_duel(name, o, (m.0, m.1, m.2)) }
            })
            .collect();
        let in_facts = |rows: Option<&Vec<(f64, String, String, String)>>| -> Vec<(f64, String, String, String)> {
            rows.map(|r| r.iter().filter(|row| facts.contains_key(&row.1)).cloned().collect()).unwrap_or_default()
        };
        hero.items_for = item_tips(in_facts(flips_for.get(name.as_str())));
        hero.items_against = item_tips(in_facts(flips_against.get(name.as_str())));
        let enough = others.iter().filter(|o| get2(&versus, name, o) >= MIN_GAMES).count() >= MIN_OPPONENTS;
        hero.indexable = enough && (!hero.counters.is_empty() || !hero.strong_against.is_empty());
        computed.push(hero);
    }
    let facts: IndexMap<String, HeroFacts> = computed.into_iter().map(|h| (h.name.clone(), h)).collect();

    let mut years: Vec<String> = matches
        .iter()
        .filter_map(|m| match m.get("year") {
            Some(Value::String(s)) if !s.is_empty() => Some(s.clone()),
            Some(Value::Number(n)) if n.as_f64() != Some(0.0) => Some(n.to_string()),
            _ => None,
        })
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    years.sort();
    if years.is_empty() {
        years.push(String::new());
    }
    let by_slug = facts.values().map(|h| (h.slug.clone(), h.name.clone())).collect();
    SeoData {
        heroes: facts,
        by_slug,
        games: total,
        years: (years[0].clone(), years[years.len() - 1].clone()),
        last_game: dates.into_iter().max(),
        updated: updated_at.filter(|s| !s.is_empty()).and_then(iso_date),
    }
}

/// `_load_pro_matchup_intelligence`: lifts from data/pro_counter_matchups.csv, pro_direct_lane_counters.csv and
/// pro_synergy_combos.csv (missing files give empty maps).
pub fn load_pro_intel(data_dir: &Path) -> Result<ProIntel> {
    fn rows(path: &Path) -> Result<Vec<HashMap<String, String>>> {
        if !path.is_file() {
            return Ok(vec![]);
        }
        let text = std::fs::read_to_string(path)?;
        let mut rdr = crate::csv_reader_without_bom(&text);
        let headers = rdr.headers()?.clone();
        rdr.records()
            .map(|r| Ok(headers.iter().zip(r?.iter()).map(|(h, v)| (h.to_string(), v.to_string())).collect()))
            .collect()
    }
    fn col<'a>(row: &'a HashMap<String, String>, key: &str) -> Result<&'a str> {
        row.get(key).map(String::as_str).with_context(|| format!("missing column {key}"))
    }
    fn float(s: &str) -> Result<f64> {
        s.trim().parse::<f64>().with_context(|| format!("not a number: {s}"))
    }
    /// Python `float(row.get(key) or 0.0)`.
    fn float_or_zero(row: &HashMap<String, String>, key: &str) -> Result<f64> {
        match row.get(key).map(String::as_str) {
            None | Some("") => Ok(0.0),
            Some(s) => float(s),
        }
    }
    let upsert = |m: &mut HashMap<(String, String), f64>, k: (String, String), v: f64| {
        let cur = m.get(&k).copied().unwrap_or(v);
        m.insert(k, py_max(cur, v));
    };
    let mut pro = ProIntel::default();
    for (file, target, lift_col, which) in [
        ("pro_counter_matchups.csv", "Target_Enemy_Hero", "Counter_Delta2_Lift", 0),
        ("pro_direct_lane_counters.csv", "Lane_Opponent", "InLane_Delta2_Lift", 1),
    ] {
        for row in rows(&data_dir.join(file))? {
            let key = (col(&row, "Counter_Hero")?.trim().to_string(), col(&row, target)?.trim().to_string());
            let val = float(col(&row, lift_col)?)?;
            upsert(if which == 0 { &mut pro.counters } else { &mut pro.direct_lane }, key.clone(), val);
            if float_or_zero(&row, "Censored_Ban_Equiv")? > 0.0 {
                let lift = float_or_zero(&row, "Protective_Ban_Lift")?;
                if lift >= 1.0 {
                    upsert(&mut pro.ban_lifts, key, lift);
                }
            }
        }
    }
    for row in rows(&data_dir.join("pro_synergy_combos.csv"))? {
        let (a, b) = (col(&row, "Hero_A")?.trim().to_string(), col(&row, "Hero_B")?.trim().to_string());
        let val = float(col(&row, "Synergy_Delta2_Lift")?)?;
        upsert(&mut pro.synergies, (a.clone(), b.clone()), val);
        upsert(&mut pro.synergies, (b, a), val);
    }
    Ok(pro)
}

/// The SEO data: catalog rows plus card art, the training matches, the mechanical matchup index
/// and the pro lift sheets.
pub fn load_seo_data(
    repo: &Path,
    hero_details: &[Value],
    cards: &serde_json::Map<String, Value>,
    updated_at: Option<&str>,
) -> Result<SeoData> {
    let index = MatchupIndex::load(&repo.join("data"));
    load_seo_data_with_matchups(repo, hero_details, cards, updated_at, &index)
}

/// Same as [`load_seo_data`], reusing an already-loaded [`MatchupIndex`].
pub fn load_seo_data_with_matchups(
    repo: &Path,
    hero_details: &[Value],
    cards: &serde_json::Map<String, Value>,
    updated_at: Option<&str>,
    index: &MatchupIndex,
) -> Result<SeoData> {
    let data = repo.join("data");
    let path = data.join("matches_training.json");
    let matches: Vec<Value> =
        if path.is_file() { serde_json::from_str(&std::fs::read_to_string(&path)?)? } else { vec![] };
    let heroes: Vec<Value> = hero_details
        .iter()
        .map(|h| {
            let mut h = h.clone();
            let card = h["name"].as_str().and_then(|n| cards.get(n)).cloned().unwrap_or(Value::Null);
            h.as_object_mut().unwrap().insert("card_url".into(), card);
            h
        })
        .collect();
    let pro = load_pro_intel(&data)?;
    Ok(build_seo_data(&heroes, &matches, index, updated_at, None, &pro))
}
