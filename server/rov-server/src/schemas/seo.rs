//! SEO counter, tier stats, and pro hero pool OpenAPI response schemas.

use indexmap::IndexMap;
use serde::Serialize;
use utoipa::ToSchema;

use super::common::*;

/// Evidence-backed matchup or counter pair on `/heroes/{hero}/counters`.
#[derive(Debug, Serialize, ToSchema)]
pub struct HeroPairingSchema {
    pub hero: String,
    /// Whose wins these are is named on each list of HeroCountersResponse.
    pub wins: i64,
    pub games: i64,
    /// Protective ban multiplier when pro teams ban this counter out before enough games are played.
    pub ban_lift: Option<f64>,
    /// Evidence-backed reason codes explaining why the listed counter or matchup works.
    #[schema(inline)]
    pub reasons: Option<Vec<ReasonCode>>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct HeroDuelSchema {
    pub opponent: String,
    /// Simulated 1v1 of this hero at Lv.4, Lv.10 and Lv.15.
    #[schema(inline)]
    pub verdicts: Vec<DuelVerdict>,
    /// Evidence-backed reason codes explaining the simulated 1v1 outcome.
    #[schema(inline)]
    pub reasons: Option<Vec<ReasonCode>>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct HeroItemTipSchema {
    pub item: String,
    pub reason: String,
    pub heroes: Vec<String>,
}

/// The facts of the public `/counter/{slug}` page, for the Tier List inside the app.
#[derive(Debug, Serialize, ToSchema)]
pub struct HeroCountersResponse {
    pub hero: String,
    #[schema(inline)]
    pub tier: TierCode,
    #[schema(inline)]
    pub lanes: Vec<LaneKey>,
    /// Main lane first.
    #[schema(inline)]
    pub lane_tiers: IndexMap<String, TierCode>,
    /// Null when the hero has too few games.
    #[schema(required = true)]
    pub win_pct: Option<f64>,
    pub pick_pct: f64,
    pub ban_pct: f64,
    pub picks: i64,
    /// Pro games behind every count.
    pub games: i64,
    pub first_year: String,
    pub last_year: String,
    /// ISO date of the newest game.
    #[schema(required = true)]
    pub last_game: Option<String>,
    /// Heroes that beat this one; wins are theirs.
    pub counters: Vec<HeroPairingSchema>,
    /// Heroes this one beats; wins are this hero's.
    pub strong_against: Vec<HeroPairingSchema>,
    /// Best partners; wins are the pair's.
    pub allies: Vec<HeroPairingSchema>,
    pub duels: Vec<HeroDuelSchema>,
    /// Items that let the listed heroes beat this one.
    pub items_against: Vec<HeroItemTipSchema>,
    /// Items this hero buys to beat the listed heroes.
    pub items_for: Vec<HeroItemTipSchema>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct TierHeroStatSchema {
    /// Pro win rate (%) when picks >= MIN_GAMES.
    pub win_pct: Option<f64>,
    pub pick_pct: f64,
    pub ban_pct: f64,
    pub presence_pct: f64,
    pub picks: i64,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct TierStatsResponse {
    pub games: i64,
    pub first_year: String,
    pub last_year: String,
    pub last_game: Option<String>,
    pub heroes: IndexMap<String, TierHeroStatSchema>,
}

// --- Pro Hero Pools (`/meta/pro-pools`) ---

#[derive(Debug, Serialize, ToSchema)]
pub struct ProPoolsTournament {
    pub id: String,
    #[schema(inline)]
    pub league: ProPoolsLeague,
    pub name: String,
    pub games: i64,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ProPoolsTeam {
    pub code: String,
    pub name: String,
    #[schema(inline)]
    pub league: ProPoolsLeague,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ProPoolsOpponentBan {
    pub hero: String,
    pub bans: i64,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ProPoolsTeamTournament {
    pub tournament_id: String,
    #[schema(inline)]
    pub league: ProPoolsLeague,
    pub team: String,
    pub games: i64,
    pub wins: i64,
    pub ban_slots_recorded: i64,
    pub ban_slots_expected: i64,
    pub opponent_bans: Vec<ProPoolsOpponentBan>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ProPoolsPlayer {
    pub id: String,
    pub name: String,
    pub flag: String,
    #[schema(inline)]
    pub primary_lane: LaneKey,
    pub latest_team: String,
    #[schema(inline)]
    pub latest_league: ProPoolsLeague,
    pub teams: Vec<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ProPoolsHeroStat {
    pub hero: String,
    pub games: i64,
    pub wins: i64,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ProPoolsLanePool {
    pub tournament_id: String,
    #[schema(inline)]
    pub league: ProPoolsLeague,
    pub team: String,
    #[schema(inline)]
    pub lane: LaneKey,
    pub games: i64,
    pub wins: i64,
    #[schema(inline)]
    pub attribution: ProPoolsAttribution,
    pub player_ids: Vec<String>,
    pub heroes: Vec<ProPoolsHeroStat>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ProPoolsResponse {
    pub season: i64,
    pub source_updated_at: String,
    pub total_games: i64,
    pub tournaments: Vec<ProPoolsTournament>,
    pub teams: Vec<ProPoolsTeam>,
    pub team_tournaments: Vec<ProPoolsTeamTournament>,
    pub players: Vec<ProPoolsPlayer>,
    pub lane_pools: Vec<ProPoolsLanePool>,
}
