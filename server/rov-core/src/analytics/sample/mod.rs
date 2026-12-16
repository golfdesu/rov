//! Server-side Scrim Analytics for the RPL 2026 sample datasets (port of `sample_analytics*.py`).
//! Raw games stay server-side; only aggregates leave.

mod advanced;
mod league;
mod period;
pub mod stats;
mod team;

pub use advanced::compute_advanced_stats;
pub use league::compute_all_teams_analytics;
pub use period::compute_period_diff;
pub use team::compute_scrim_analytics;

use std::collections::HashMap;
use std::path::Path;
use std::sync::LazyLock;

use anyhow::{Context, Result, bail};
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::{Value, json};

pub const DEFAULT_SAMPLE_DATASET: &str = "rpl-2026-winter";
/// (id, display name, file under configs/).
pub const SAMPLE_DATASETS: [(&str, &str, &str); 2] = [
    ("rpl-2026-winter", "RPL 2026 Winter", "sample_scrim_rpl_2026_winter.json"),
    ("rpl-2026-summer", "RPL 2026 Summer", "sample_scrim_rpl_2026_summer.json"),
];
const DATASET_ALIASES: [(&str, &str); 1] = [("sample-league-2026", "rpl-2026-summer")];
pub const CANONICAL_LANES: [&str; 5] = ["DS_Lane", "Jungle", "Mid", "Dragon_Lane", "Roam"];
/// Draft slot, side, phase.
pub const SLOT_DEFS: [(&str, &str, i64); 7] = [
    ("B1", "blue", 1),
    ("R1-2", "red", 1),
    ("B2-3", "blue", 1),
    ("R3", "red", 1),
    ("R4", "red", 2),
    ("B4-5", "blue", 2),
    ("R5", "red", 2),
];

static NO_LANES: LazyLock<IndexMap<String, String>> = LazyLock::new(IndexMap::new);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SampleGame {
    pub id: String,
    pub game_number: i64,
    pub days_ago: i64,
    #[serde(default)]
    pub series_name: Option<String>,
    #[serde(default)]
    pub blue_team_name: Option<String>,
    #[serde(default)]
    pub red_team_name: Option<String>,
    pub blue_side_team: String,
    pub blue_bans: Vec<String>,
    pub red_bans: Vec<String>,
    pub blue_picks: Vec<String>,
    pub red_picks: Vec<String>,
    #[serde(default)]
    pub pick_lanes: Option<IndexMap<String, String>>,
    #[serde(default)]
    pub winner: Option<String>,
}

impl SampleGame {
    pub fn decided(&self) -> bool {
        matches!(self.winner.as_deref(), Some("A" | "B"))
    }

    pub fn blue_won(&self) -> bool {
        self.decided() && self.winner.as_deref() == Some(self.blue_side_team.as_str())
    }

    pub fn blue(&self) -> &str {
        self.blue_team_name.as_deref().unwrap_or("").trim()
    }

    pub fn red(&self) -> &str {
        self.red_team_name.as_deref().unwrap_or("").trim()
    }

    /// The team letter ("A"/"B") playing red.
    pub fn red_team_id(&self) -> &str {
        if self.blue_side_team == "A" { "B" } else { "A" }
    }

    pub fn lanes(&self) -> &IndexMap<String, String> {
        self.pick_lanes.as_ref().unwrap_or(&NO_LANES)
    }

    pub fn lane_of(&self, hero: &str) -> Option<&str> {
        self.lanes().get(hero).map(String::as_str).filter(|l| !l.is_empty())
    }

    pub fn series_key(&self) -> String {
        let s = self.series_name.as_deref().unwrap_or("").trim().to_lowercase();
        if s.is_empty() { self.id.clone() } else { s }
    }
}

/// Loaded sample datasets and hero roles.
pub struct SampleAnalytics {
    datasets: IndexMap<&'static str, Vec<SampleGame>>,
    hero_roles: HashMap<String, String>,
}

impl SampleAnalytics {
    pub fn load(repo: &Path) -> Result<Self> {
        let mut datasets = IndexMap::new();
        for (id, _, file) in SAMPLE_DATASETS {
            let path = repo.join("configs").join(file);
            let games = if path.is_file() {
                let raw = std::fs::read_to_string(&path)?;
                serde_json::from_str(&raw).with_context(|| format!("parse {}", path.display()))?
            } else {
                Vec::new()
            };
            datasets.insert(id, games);
        }
        let mut hero_roles = HashMap::new();
        let csv_path = repo.join("data/heroes_130_summary.csv");
        if csv_path.is_file() {
            let mut rd = csv::Reader::from_path(&csv_path)?;
            let headers = rd.headers()?.clone();
            let col = |name: &str| headers.iter().position(|h| h == name);
            let (ni, ri) = (col("name"), col("primary_role"));
            for row in rd.records() {
                let row = row?;
                let get = |i: Option<usize>| i.and_then(|i| row.get(i)).unwrap_or("").trim().to_string();
                let (name, role) = (get(ni), get(ri));
                let role = match role.as_str() {
                    "Warrior" => "Fighter".to_string(),
                    "Marksman" => "Carry".to_string(),
                    _ => role,
                };
                if !name.is_empty() && !role.is_empty() {
                    hero_roles.insert(name, role);
                }
            }
        }
        Ok(Self { datasets, hero_roles })
    }

    /// `get_sample_analytics`: aggregates for one dataset, team, opponent, date preset and period mode.
    pub fn get(
        &self,
        team: &str,
        opponent: &str,
        date_preset: &str,
        period_mode: &str,
        dataset: &str,
    ) -> Result<Value> {
        let canonical = DATASET_ALIASES.iter().find(|(a, _)| *a == dataset).map_or(dataset, |(_, c)| *c);
        let Some((ds_id, ds_name, _)) = SAMPLE_DATASETS.iter().find(|(id, _, _)| *id == canonical) else {
            bail!("Unknown sample dataset: {dataset}");
        };
        let all_games = &self.datasets[ds_id];
        let scoped: Vec<&SampleGame> = match date_preset {
            "last7" => all_games.iter().filter(|g| g.days_ago <= 7).collect(),
            "last30" => all_games.iter().filter(|g| g.days_ago <= 30).collect(),
            _ => all_games.iter().collect(),
        };

        let mut team_counts: IndexMap<String, i64> = IndexMap::new();
        for g in all_games {
            for name in [g.blue_team_name.as_deref(), g.red_team_name.as_deref()].into_iter().flatten() {
                if !name.is_empty() {
                    *team_counts.entry(name.to_string()).or_default() += 1;
                }
            }
        }
        let mut known: Vec<&String> = team_counts.keys().collect();
        known.sort_by(|a, b| team_counts[*b].cmp(&team_counts[*a]).then(a.cmp(b)));
        let lookup: HashMap<String, &String> = known.iter().map(|t| (t.to_lowercase(), *t)).collect();

        let req_team = team.trim();
        let canonical_team = if req_team.is_empty() {
            String::new()
        } else {
            match lookup.get(&req_team.to_lowercase()) {
                Some(t) => (*t).clone(),
                None => bail!("Unknown sample team: {team}"),
            }
        };
        let req_opp = if opponent.trim().is_empty() { "ALL" } else { opponent.trim() };
        let canonical_opp = if req_opp.to_uppercase() == "ALL" {
            "ALL".to_string()
        } else {
            match lookup.get(&req_opp.to_lowercase()) {
                Some(t) => (*t).clone(),
                None => bail!("Unknown sample opponent: {opponent}"),
            }
        };

        let mut opponents: Vec<String> = Vec::new();
        if !canonical_team.is_empty() {
            let t_low = canonical_team.to_lowercase();
            let mut set = std::collections::BTreeSet::new();
            for g in all_games {
                let (b, r) = (g.blue(), g.red());
                if b.to_lowercase() == t_low && !r.is_empty() && r.to_lowercase() != t_low {
                    set.insert(r.to_string());
                } else if r.to_lowercase() == t_low && !b.is_empty() && b.to_lowercase() != t_low {
                    set.insert(b.to_string());
                }
            }
            opponents = set.into_iter().collect();
        }

        let stats = if canonical_team.is_empty() {
            Value::Null
        } else {
            team::compute_scrim_analytics(&scoped, &canonical_team, &canonical_opp)
        };
        let all_stats =
            if canonical_team.is_empty() { league::compute_all_teams_analytics(&scoped) } else { Value::Null };
        let adv = advanced::compute_advanced_stats(&scoped, &self.hero_roles, &canonical_team, &canonical_opp);
        let period_diff = period::compute_period_diff(&scoped, &canonical_team, &canonical_opp, period_mode);
        let scoped_count = if stats.is_null() { json!(scoped.len()) } else { stats["total"].clone() };
        let available: Vec<Value> = SAMPLE_DATASETS
            .iter()
            .map(|(id, name, _)| json!({"id": id, "name": name, "totalGames": self.datasets[id].len()}))
            .collect();

        Ok(json!({
            "totalGames": all_games.len(),
            "scopedGameCount": scoped_count,
            "tournament": {"id": ds_id, "name": ds_name},
            "availableTournaments": available,
            "teamNames": known,
            "opponents": opponents,
            "focusTeam": canonical_team,
            "opponent": canonical_opp,
            "datePreset": date_preset,
            "periodMode": period_mode,
            "stats": stats,
            "allStats": all_stats,
            "advanced": adv,
            "periodDiff": period_diff,
        }))
    }
}
