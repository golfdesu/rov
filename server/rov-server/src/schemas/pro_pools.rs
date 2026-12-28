//! Typed OpenAPI response schema for `GET /meta/pro-pools`.

use super::common::*;
use crate::model::*;

const LANES: &[&str] = &["DS_Lane", "Jungle", "Mid", "Dragon_Lane", "Roam"];
const ATTRIBUTIONS: &[&str] = &["verified", "inferred", "shared_lane", "unknown"];
const LEAGUES: &[&str] = &["RPL", "AOG", "GCS", "INTL"];

pub static PRO_POOLS_TOURNAMENT: Model = Model {
    name: "ProPoolsTournament",
    fields: &[
        field("id", Ty::Str(str_c(None, None))),
        field("league", Ty::StrLit(LEAGUES)),
        field("name", Ty::Str(str_c(None, None))),
        field("games", Ty::Int(int_c(false, Some(0), None))),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static PRO_POOLS_TEAM: Model = Model {
    name: "ProPoolsTeam",
    fields: &[
        field("code", Ty::Str(str_c(None, None))),
        field("name", Ty::Str(str_c(None, None))),
        field("league", Ty::StrLit(LEAGUES)),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static PRO_POOLS_OPPONENT_BAN: Model = Model {
    name: "ProPoolsOpponentBan",
    fields: &[field("hero", Ty::Str(str_c(None, None))), field("bans", Ty::Int(int_c(false, Some(0), None)))],
    extra: Extra::Ignore,
    after: None,
};

static OPP_BAN_TY: Ty = Ty::Model(&PRO_POOLS_OPPONENT_BAN);

pub static PRO_POOLS_TEAM_TOURNAMENT: Model = Model {
    name: "ProPoolsTeamTournament",
    fields: &[
        field("tournament_id", Ty::Str(str_c(None, None))),
        field("league", Ty::StrLit(LEAGUES)),
        field("team", Ty::Str(str_c(None, None))),
        field("games", Ty::Int(int_c(false, Some(0), None))),
        field("wins", Ty::Int(int_c(false, Some(0), None))),
        field("ban_slots_recorded", Ty::Int(int_c(false, Some(0), None))),
        field("ban_slots_expected", Ty::Int(int_c(false, Some(0), None))),
        field("opponent_bans", Ty::List { item: &OPP_BAN_TY, min: None, max: None }),
    ],
    extra: Extra::Ignore,
    after: None,
};

static STR_TY: Ty = Ty::Str(str_c(None, None));

pub static PRO_POOLS_PLAYER: Model = Model {
    name: "ProPoolsPlayer",
    fields: &[
        field("id", Ty::Str(str_c(None, None))),
        field("name", Ty::Str(str_c(None, None))),
        field("flag", Ty::Str(str_c(None, None))),
        field("primary_lane", Ty::StrLit(LANES)),
        field("latest_team", Ty::Str(str_c(None, None))),
        field("latest_league", Ty::StrLit(LEAGUES)),
        field("teams", Ty::List { item: &STR_TY, min: None, max: None }),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static PRO_POOLS_HERO_STAT: Model = Model {
    name: "ProPoolsHeroStat",
    fields: &[
        field("hero", Ty::Str(str_c(None, None))),
        field("games", Ty::Int(int_c(false, Some(0), None))),
        field("wins", Ty::Int(int_c(false, Some(0), None))),
    ],
    extra: Extra::Ignore,
    after: None,
};

static HERO_STAT_TY: Ty = Ty::Model(&PRO_POOLS_HERO_STAT);

pub static PRO_POOLS_LANE_POOL: Model = Model {
    name: "ProPoolsLanePool",
    fields: &[
        field("tournament_id", Ty::Str(str_c(None, None))),
        field("league", Ty::StrLit(LEAGUES)),
        field("team", Ty::Str(str_c(None, None))),
        field("lane", Ty::StrLit(LANES)),
        field("games", Ty::Int(int_c(false, Some(0), None))),
        field("wins", Ty::Int(int_c(false, Some(0), None))),
        field("attribution", Ty::StrLit(ATTRIBUTIONS)),
        field("player_ids", Ty::List { item: &STR_TY, min: None, max: None }),
        field("heroes", Ty::List { item: &HERO_STAT_TY, min: None, max: None }),
    ],
    extra: Extra::Ignore,
    after: None,
};

static TOURNAMENT_TY: Ty = Ty::Model(&PRO_POOLS_TOURNAMENT);
static TEAM_TY: Ty = Ty::Model(&PRO_POOLS_TEAM);
static TEAM_TOURNAMENT_TY: Ty = Ty::Model(&PRO_POOLS_TEAM_TOURNAMENT);
static PLAYER_TY: Ty = Ty::Model(&PRO_POOLS_PLAYER);
static LANE_POOL_TY: Ty = Ty::Model(&PRO_POOLS_LANE_POOL);

pub static PRO_POOLS_RESPONSE: Model = Model {
    name: "ProPoolsResponse",
    fields: &[
        field("season", Ty::Int(int_c(false, Some(2024), None))),
        field("source_updated_at", Ty::Str(str_c(None, None))),
        field("total_games", Ty::Int(int_c(false, Some(0), None))),
        field("tournaments", Ty::List { item: &TOURNAMENT_TY, min: None, max: None }),
        field("teams", Ty::List { item: &TEAM_TY, min: None, max: None }),
        field("team_tournaments", Ty::List { item: &TEAM_TOURNAMENT_TY, min: None, max: None }),
        field("players", Ty::List { item: &PLAYER_TY, min: None, max: None }),
        field("lane_pools", Ty::List { item: &LANE_POOL_TY, min: None, max: None }),
    ],
    extra: Extra::Ignore,
    after: None,
};
