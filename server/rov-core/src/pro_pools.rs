//! Precomputed 2026 Pro Player & Team Hero Pool loader and lightweight SSR summary.

use std::path::Path;

use anyhow::{Context, Result, bail};
use serde::Deserialize;

#[derive(Deserialize)]
struct RawProPools {
    season: u16,
    source_updated_at: String,
    total_games: u64,
    tournaments: Vec<RawTournament>,
    teams: Vec<RawTeam>,
    team_tournaments: Vec<RawTeamTournament>,
    players: Vec<RawPlayer>,
    lane_pools: Vec<RawLanePool>,
}

#[derive(Deserialize)]
struct RawTournament {
    name: String,
    league: String,
    games: u64,
}

#[derive(Deserialize)]
struct RawTeam {
    code: String,
    name: String,
    league: String,
}

#[derive(Deserialize)]
struct RawTeamTournament {
    team: String,
    games: u64,
    wins: u64,
}

#[derive(Deserialize)]
struct RawPlayer {
    name: String,
    primary_lane: String,
    latest_team: String,
    latest_league: String,
}

#[derive(Deserialize)]
struct RawLanePool {
    attribution: String,
}

#[derive(Clone, Debug)]
pub struct ProPoolsTeamSummary {
    pub code: String,
    pub name: String,
    pub league: String,
    pub games: u64,
    pub wins: u64,
}

#[derive(Clone, Debug)]
pub struct ProPoolsPlayerSummary {
    pub name: String,
    pub primary_lane: String,
    pub latest_team: String,
    pub latest_league: String,
}

#[derive(Clone, Debug)]
pub struct ProPoolsTournamentSummary {
    pub name: String,
    pub league: String,
    pub games: u64,
}

/// Compact metadata retained in memory for `/pro-pools` SSR and `/sitemap.xml` (no raw archive or Value tree).
#[derive(Clone, Debug)]
pub struct ProPoolsSummary {
    pub season: u16,
    pub source_updated_at: String,
    pub total_games: u64,
    pub total_teams: usize,
    pub total_players: usize,
    pub verified_lanes: usize,
    pub inferred_lanes: usize,
    pub shared_lanes: usize,
    pub tournaments: Vec<ProPoolsTournamentSummary>,
    pub top_teams: Vec<ProPoolsTeamSummary>,
    pub sample_players: Vec<ProPoolsPlayerSummary>,
}

/// Read, validate, and summarize `data/pro_hero_pools_2026.json`, returning raw JSON bytes + compact SSR summary.
pub fn load_pro_pools_artifact(data_dir: &Path) -> Result<(Vec<u8>, ProPoolsSummary)> {
    let path = data_dir.join("pro_hero_pools_2026.json");
    let raw = std::fs::read(&path).with_context(|| format!("reading {}", path.display()))?;
    let parsed: RawProPools = serde_json::from_slice(&raw).with_context(|| format!("parsing {}", path.display()))?;
    if parsed.total_games == 0 || parsed.teams.is_empty() || parsed.players.is_empty() || parsed.lane_pools.is_empty() {
        bail!("pro_hero_pools_2026.json is empty or incomplete");
    }

    let mut team_totals: std::collections::HashMap<&str, (u64, u64)> = std::collections::HashMap::new();
    for tt in &parsed.team_tournaments {
        let entry = team_totals.entry(tt.team.as_str()).or_insert((0, 0));
        entry.0 += tt.games;
        entry.1 += tt.wins;
    }

    let mut top_teams: Vec<ProPoolsTeamSummary> = parsed
        .teams
        .iter()
        .map(|t| {
            let (games, wins) = team_totals.get(t.code.as_str()).copied().unwrap_or((0, 0));
            ProPoolsTeamSummary { code: t.code.clone(), name: t.name.clone(), league: t.league.clone(), games, wins }
        })
        .collect();
    top_teams.sort_by(|a, b| b.games.cmp(&a.games).then_with(|| a.code.cmp(&b.code)));
    top_teams.truncate(16);

    let sample_players = parsed
        .players
        .iter()
        .take(24)
        .map(|p| ProPoolsPlayerSummary {
            name: p.name.clone(),
            primary_lane: p.primary_lane.clone(),
            latest_team: p.latest_team.clone(),
            latest_league: p.latest_league.clone(),
        })
        .collect();

    let tournaments = parsed
        .tournaments
        .iter()
        .map(|t| ProPoolsTournamentSummary { name: t.name.clone(), league: t.league.clone(), games: t.games })
        .collect();

    let verified_lanes = parsed.lane_pools.iter().filter(|lp| lp.attribution == "verified").count();
    let inferred_lanes = parsed.lane_pools.iter().filter(|lp| lp.attribution == "inferred").count();
    let shared_lanes = parsed.lane_pools.iter().filter(|lp| lp.attribution == "shared_lane").count();

    let summary = ProPoolsSummary {
        season: parsed.season,
        source_updated_at: parsed.source_updated_at,
        total_games: parsed.total_games,
        total_teams: parsed.teams.len(),
        total_players: parsed.players.len(),
        verified_lanes,
        inferred_lanes,
        shared_lanes,
        tournaments,
        top_teams,
        sample_players,
    };
    Ok((raw, summary))
}
