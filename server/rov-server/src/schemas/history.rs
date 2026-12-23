//! Draft session, saved games, trash and Draft vs AI history models.

use serde_json::{Map, Value, json};

use super::common::*;
use crate::model::*;

pub static DRAFT_GROUP_ID: Ty =
    Ty::Str(StrC { min: Some(1), max: Some(64), pattern: Some("^[a-zA-Z0-9_-]+$"), strip: false });
/// `HistoryDisplayName`: stripped, 1 to 64 characters.
pub static HISTORY_NAME: Ty = Ty::Str(StrC { min: Some(1), max: Some(64), pattern: None, strip: true });
pub static GAME_NOTES: Ty = Ty::Str(StrC { min: None, max: Some(500), pattern: None, strip: true });
pub static GAME_TAG: Ty = Ty::Str(StrC { min: Some(1), max: Some(24), pattern: None, strip: true });
static RAW_GAME_TAGS: Ty = list(&GAME_TAG, 8);
fn dedupe_tags(v: Value) -> Result<Value, String> {
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for raw in strs(&v) {
        let key = raw.to_lowercase();
        if seen.insert(key) {
            out.push(Value::String(raw));
        }
    }
    Ok(Value::Array(out))
}
static SIDE_TEAM: Ty = Ty::StrLit(&["A", "B"]);
fn team_a() -> Value {
    json!("TEAM A")
}
fn team_b() -> Value {
    json!("TEAM B")
}
fn side_a() -> Value {
    json!("A")
}
fn fifty() -> Value {
    json!(50.0)
}

pub static DRAFT_HISTORY_ITEM: Model = Model {
    name: "DraftHistoryItemSchema",
    fields: &[
        opt("stepIndex", Ty::Int(int_c(false, Some(0), Some(20))), zero),
        opt("bluePicks", list(&SHORT_STR, 5), empty_list),
        opt("redPicks", list(&SHORT_STR, 5), empty_list),
        opt("blueBans", list(&SHORT_STR, 4), empty_list),
        opt("redBans", list(&SHORT_STR, 4), empty_list),
        opt("pickLanes", Ty::Opt(&PICK_LANES), null),
    ],
    extra: Extra::Ignore,
    after: None,
};

static BAN_LIST_FIELDS: [Field; 3] = [
    opt("teamAUsed", list(&SHORT_STR, 60), empty_list),
    opt("teamBUsed", list(&SHORT_STR, 60), empty_list),
    opt("universalBans", list(&SHORT_STR, 60), empty_list),
];

pub static GLOBAL_BAN_LISTS: Model =
    Model { name: "GlobalBanListsSchema", fields: &BAN_LIST_FIELDS, extra: Extra::Ignore, after: None };

pub static TOURNAMENT_REF: Model = Model {
    name: "TournamentRefSchema",
    fields: &[
        field("id", Ty::Str(StrC { min: Some(1), max: Some(64), pattern: Some("^[a-zA-Z0-9_-]+$"), strip: false })),
        field(
            "name",
            Ty::After(&SHORT_STR, |v| {
                let name = v.as_str().unwrap_or("").trim().to_string();
                if name.is_empty() { Err("Tournament name is required".into()) } else { Ok(Value::String(name)) }
            }),
        ),
    ],
    extra: Extra::Ignore,
    after: None,
};
static TOURNAMENT_MODEL: Ty = Ty::Model(&TOURNAMENT_REF);

pub static GLOBAL_BAN_STATE: Model = Model {
    name: "GlobalBanStateSchema",
    fields: &[
        opt("teamAUsed", list(&SHORT_STR, 60), empty_list),
        opt("teamBUsed", list(&SHORT_STR, 60), empty_list),
        opt("universalBans", list(&SHORT_STR, 60), empty_list),
        opt("seriesName", Ty::Str(str_c(None, Some(132))), empty_str)
            .doc("Optional custom or derived series matchup name e.g. BRU vs FS"),
        opt("seriesId", Ty::Opt(&DRAFT_GROUP_ID), null),
        opt("seriesTitle", Ty::Opt(&HISTORY_NAME), null),
        opt("tournament", Ty::Opt(&TOURNAMENT_MODEL), null),
        opt("teamAName", Ty::Str(str_c(None, Some(64))), team_a),
        opt("teamBName", Ty::Str(str_c(None, Some(64))), team_b),
        opt("blueSideTeam", Ty::StrLit(&["A", "B"]), side_a),
        opt("gameNumber", Ty::Int(int_c(false, Some(1), Some(7))), one),
    ],
    extra: Extra::Ignore,
    after: None,
};

fn global_ban_state_default() -> Value {
    dump(&GLOBAL_BAN_STATE, &json!({})).unwrap()
}

static GLOBAL_BAN_LISTS_TY: Ty = Ty::Model(&GLOBAL_BAN_LISTS);

macro_rules! archived_fields {
    () => {
        [
            field("id", Ty::Str(str_c(None, Some(64)))),
            opt("gameNumber", Ty::Int(int_c(false, Some(1), Some(7))), one),
            field("timestamp", Ty::Str(str_c(None, Some(32)))),
            opt("seriesName", Ty::Str(str_c(None, Some(132))), empty_str)
                .doc("Group or series matchup name e.g. BRU vs FS"),
            opt("seriesId", Ty::Opt(&DRAFT_GROUP_ID), null),
            opt("seriesTitle", Ty::Opt(&HISTORY_NAME), null),
            opt("gameName", Ty::Opt(&HISTORY_NAME), null),
            opt("gameNameShared", Ty::Bool, f_false),
            opt("teamNamesShared", Ty::Bool, f_false),
            opt("tournament", Ty::Opt(&TOURNAMENT_MODEL), null),
            field("blueTeamName", Ty::Str(str_c(None, Some(64)))),
            field("redTeamName", Ty::Str(str_c(None, Some(64)))),
            opt("blueSideTeam", Ty::StrLit(&["A", "B"]), side_a),
            opt("blueBans", list(&SHORT_STR, 4), empty_list),
            opt("redBans", list(&SHORT_STR, 4), empty_list),
            opt("bluePicks", list(&SHORT_STR, 5), empty_list),
            opt("redPicks", list(&SHORT_STR, 5), empty_list),
            opt("pickLanes", Ty::After(&PICK_LANES_DICT, check_pick_lanes), empty_obj),
            // Lanes the board showed when the game was saved. None for older games, so their fingerprint stays.
            opt("shownLanes", Ty::Opt(&PICK_LANES), null),
            opt("globalBans", Ty::Opt(&GLOBAL_BAN_LISTS_TY), null),
            opt(
                "blueWinRate",
                Ty::Float(FloatC { finite: true, gt: None, ge: Some(0.0), lt: None, le: Some(100.0) }),
                fifty,
            ),
            opt("winner", Ty::Opt(&SIDE_TEAM), null),
            opt("locked", Ty::Bool, f_false),
            opt("notes", Ty::Opt(&GAME_NOTES), null),
            opt("tags", Ty::After(&RAW_GAME_TAGS, dedupe_tags), empty_list),
            opt("winHistory", Ty::Opt(&WIN_HISTORY_LIST), null),
        ]
    };
}

static WIN_HISTORY_LIST: Ty = list(&OPT_FINITE_PCT, 25);
static ARCHIVED_FIELDS: [Field; 26] = archived_fields!();
static RECORDED_FIELDS: [Field; 26] = archived_fields!();

pub static HISTORY_GAME_NOTES_EDIT: Model = Model {
    name: "HistoryGameNotesEdit",
    fields: &[
        opt("notes", Ty::Opt(&GAME_NOTES), null),
        opt("tags", Ty::After(&RAW_GAME_TAGS, dedupe_tags), empty_list),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static ARCHIVED_GAME: Model =
    Model { name: "ArchivedDraftGameSchema", fields: &ARCHIVED_FIELDS, extra: Extra::Ignore, after: None };

/// `RecordedDraftGameSchema`: a saved game with no hero twice across its bans and picks.
pub static RECORDED_GAME: Model = Model {
    name: "RecordedDraftGameSchema",
    fields: &RECORDED_FIELDS,
    extra: Extra::Ignore,
    after: Some(unique_game_heroes),
};

fn unique_game_heroes(m: &mut Map<String, Value>, _input: &Map<String, Value>) -> Result<(), String> {
    let mut seen = std::collections::HashSet::new();
    for key in ["blueBans", "redBans", "bluePicks", "redPicks"] {
        for raw in strs(&m[key]) {
            let raw = raw.trim().to_string();
            if raw.is_empty() {
                continue;
            }
            if !seen.insert(canon_hero_key(&raw)) {
                return Err(format!("Duplicate hero within draft game: {raw}"));
            }
        }
    }
    Ok(())
}

static HISTORY_ITEM_TY: Ty = Ty::Model(&DRAFT_HISTORY_ITEM);
static ARCHIVED_TY: Ty = Ty::Model(&ARCHIVED_GAME);
static GLOBAL_BAN_STATE_TY: Ty = Ty::Model(&GLOBAL_BAN_STATE);
static SOTA: Ty = Ty::StrLit(&["sota"]);

fn sota() -> Value {
    json!("sota")
}
fn global_league() -> Value {
    json!("GLOBAL")
}

macro_rules! session_fields {
    ($($extra:expr),*) => {
        [
            opt("stepIndex", Ty::Int(int_c(false, Some(0), Some(20))), zero),
            opt("bluePicks", list(&SHORT_STR, 5), empty_list),
            opt("redPicks", list(&SHORT_STR, 5), empty_list),
            opt("blueBans", list(&SHORT_STR, 4), empty_list),
            opt("redBans", list(&SHORT_STR, 4), empty_list),
            opt("pickLanes", Ty::After(&PICK_LANES_DICT, check_pick_lanes), empty_obj),
            opt("history", list(&HISTORY_ITEM_TY, 25), empty_list),
            opt("winHistory", list(&OPT_FINITE_PCT, 25), empty_list),
            opt("blueWinRate", Ty::Float(FloatC { finite: true, gt: None, ge: Some(0.0), lt: None, le: Some(100.0) }), fifty),
            opt("engine", Ty::Before(|_| json!("sota"), &SOTA), sota),
            opt("league", Ty::StrLit(&["RPL", "AOG", "GCS", "INTL", "APL", "AIC", "GLOBAL"]), global_league),
            opt("globalBans", Ty::Model(&GLOBAL_BAN_STATE), global_ban_state_default),
            opt("fromTeamHistory", Ty::Bool, f_false),
            // Lanes of the team history game on the board, so a reload or another device shows the same ones.
            opt("shownLanes", Ty::Opt(&PICK_LANES), null),
            opt("seriesGames", list(&ARCHIVED_TY, 500), empty_list),
            opt("updatedAt", Ty::Int(int_c(false, Some(0), Some(MAX_EPOCH_MS))), zero).doc("Epoch milliseconds of last state update"),
            $($extra),*
        ]
    };
}

pub static DRAFT_SESSION: Model =
    Model { name: "DraftSessionStateSchema", fields: &session_fields!(), extra: Extra::Ignore, after: None };

static SENT_VERSION: Ty = Ty::Int(int_c(false, Some(0), Some(MAX_EPOCH_MS)));
static REMOVAL_CAUSE: Ty = Ty::StrLit(&["game", "series"]);
static REMOVAL_KEY: Ty = Ty::Str(str_c(None, Some(128)));
static REMOVED_DICT: Ty = Ty::Dict { key: &REMOVAL_KEY, val: &REMOVAL_CAUSE, max: None };
static ANY_STR: Ty = Ty::Str(str_c(None, None));

/// Keep only `{game id: "game" | "series"}` pairs, the last 500.
fn keep_valid_removals(v: &Value) -> Value {
    let Some(m) = v.as_object() else { return json!({}) };
    let valid: Vec<(&String, &Value)> =
        m.iter().filter(|(_, c)| matches!(c.as_str(), Some("game" | "series"))).collect();
    let start = valid.len().saturating_sub(500);
    Value::Object(valid[start..].iter().map(|(k, c)| ((*k).clone(), (*c).clone())).collect())
}

pub static DRAFT_SESSION_SAVE: Model = Model {
    name: "DraftSessionSaveRequest",
    fields: &session_fields!(
        // Server version this edit is based on; a newer stored version gets 409. Old bundles omit it.
        opt("baseUpdatedAt", Ty::Opt(&SENT_VERSION), null),
        // Versions this browser sent since then; the stored one can be its own save.
        opt("sentVersions", list(&SENT_VERSION, 20), empty_list),
        // Which button removed a saved game, by game id.
        opt("removedGames", Ty::Before(keep_valid_removals, &REMOVED_DICT), empty_obj)
    ),
    extra: Extra::Ignore,
    after: None,
};

pub static RESTORE_GAMES: Model = Model {
    name: "RestoreGamesRequest",
    fields: &[
        field("scope", Ty::StrLit(&["personal", "team"])),
        field("ids", Ty::List { item: &RESTORE_ID, min: Some(1), max: Some(500) }),
    ],
    extra: Extra::Ignore,
    after: None,
};
static RESTORE_ID: Ty = Ty::Int(IntC { strict: false, gt: Some(0), ge: None, lt: None, le: Some(SQLITE_MAX_INT) });

pub static DELETED_GAME: Model = Model {
    name: "DeletedGame",
    fields: &[
        field("id", Ty::Int(int_c(false, None, None))),
        field("deleted_at", Ty::Int(int_c(false, None, None))),
        field("expires_at", Ty::Int(int_c(false, None, None))),
        field("lost", Ty::Bool),
        field("status", Ty::StrLit(&["ready", "pass_required", "number_taken"])),
        field("series", Ty::Str(str_c(None, None))),
        field("game_number", Ty::Int(int_c(false, None, None))),
        field("blue_team", Ty::Str(str_c(None, None))),
        field("red_team", Ty::Str(str_c(None, None))),
        field("blue_picks", list(&ANY_STR, usize::MAX)),
        field("red_picks", list(&ANY_STR, usize::MAX)),
    ],
    extra: Extra::Ignore,
    after: None,
};

static PREVIOUS_KEY: Ty = Ty::Int(int_c(false, None, None));
static PREVIOUS_DICT: Ty = Ty::Dict { key: &PREVIOUS_KEY, val: &OPT_FINITE_PCT, max: Some(7) };
static PREVIOUS_CHECKED: Ty = Ty::After(&PREVIOUS_DICT, |v| {
    let bad = v.as_object().is_some_and(|m| m.keys().any(|k| k.parse::<i64>().map_or(true, |n| !(1..=7).contains(&n))));
    if bad { Err("Game number in previousEstimates must be between 1 and 7".into()) } else { Ok(v) }
});
static RECORDED_TY: Ty = Ty::Model(&RECORDED_GAME);
static RECORDED_LIST: Ty = list(&RECORDED_TY, 7);

fn blue() -> Value {
    json!("blue")
}

pub static PRACTICE_ENTRY: Model = Model {
    name: "PracticeHistoryEntrySchema",
    fields: &[
        field("id", Ty::Str(str_c(None, Some(64)))),
        field("signature", Ty::Str(str_c(Some(1), Some(512)))),
        field("recordedAt", Ty::Str(str_c(Some(1), Some(64)))),
        opt("gameNumber", Ty::Int(int_c(false, Some(1), Some(7))), one),
        opt("gameCount", Ty::IntLit(&[1, 3, 5, 7]), one),
        opt("startingSide", Ty::StrLit(&["blue", "red"]), blue),
        opt("playerSide", Ty::StrLit(&["blue", "red"]), blue),
        field("bluePicks", Ty::List { item: &SHORT_STR, min: Some(5), max: Some(5) }),
        field("redPicks", Ty::List { item: &SHORT_STR, min: Some(5), max: Some(5) }),
        opt("blueBans", list(&SHORT_STR, 4), empty_list),
        opt("redBans", list(&SHORT_STR, 4), empty_list),
        opt(
            "playerEstimate",
            Ty::Float(FloatC { finite: true, gt: None, ge: Some(0.0), lt: None, le: Some(100.0) }),
            fifty,
        ),
        opt("previousEstimates", Ty::Opt(&PREVIOUS_CHECKED), null),
        opt("globalBans", Ty::Opt(&GLOBAL_BAN_STATE_TY), null),
        opt("seriesGames", Ty::Opt(&RECORDED_LIST), null),
    ],
    extra: Extra::Ignore,
    after: None,
};
static PRACTICE_ENTRY_TY: Ty = Ty::Model(&PRACTICE_ENTRY);

pub static PRACTICE_SYNC: Model = Model {
    name: "PracticeHistorySyncSchema",
    fields: &[
        opt("entries", list(&PRACTICE_ENTRY_TY, 1000), empty_list),
        opt("updatedAt", Ty::Int(int_c(false, Some(0), Some(MAX_EPOCH_MS))), zero),
        opt("deletedIds", list(&SHORT_STR, 100), empty_list),
        opt("clearedAt", Ty::Int(int_c(false, Some(0), Some(MAX_EPOCH_MS))), zero),
    ],
    extra: Extra::Ignore,
    after: None,
};

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::ARCHIVED_GAME;
    use crate::model::check;

    /// Old saves have no `shownLanes` and keep it unset; new ones keep what the board showed.
    #[test]
    fn saved_games_keep_shown_lanes_and_old_games_stay_unset() {
        let game = json!({"id": "1", "timestamp": "", "blueTeamName": "A", "redTeamName": "B", "bluePicks": ["Murad"]});
        assert_eq!(check(&ARCHIVED_GAME, &game).unwrap()["shownLanes"], json!(null));
        let mut shown = game.clone();
        shown["shownLanes"] = json!({"Murad": "Jungle"});
        let saved = check(&ARCHIVED_GAME, &shown).unwrap();
        assert_eq!((&saved["shownLanes"], &saved["pickLanes"]), (&json!({"Murad": "Jungle"}), &json!({})));
    }
}
