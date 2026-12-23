//! Live Draft Room request and response schemas for OpenAPI and validation.

use serde_json::{Value, json};

use super::common::*;
use crate::model::*;

fn d_best_of() -> Value {
    json!(3)
}
fn d_false() -> Value {
    json!(false)
}
fn d_true() -> Value {
    json!(true)
}
fn d_timer() -> Value {
    json!(rov_core::draft_room::BAN_TIMER_SECONDS)
}
fn d_ai_off() -> Value {
    json!("off")
}
fn d_timeout_hover_pause() -> Value {
    json!("hover_or_pause")
}
fn d_team_a() -> Value {
    json!("Team A")
}
fn d_team_b() -> Value {
    json!("Team B")
}
fn d_side_a() -> Value {
    json!("A")
}
fn d_global() -> Value {
    json!("GLOBAL")
}

static TIMER_SEC: Ty = Ty::Int(int_c(false, Some(15), Some(120)));

pub static ROOM_CONFIG_MODEL: Model = Model {
    name: "LiveRoomConfig",
    fields: &[
        field("best_of", Ty::IntLit(&[1, 3, 5, 7])),
        field("global_ban", Ty::Bool),
        field("timer_seconds", Ty::Opt(&TIMER_SEC)),
        field("ai_mode", Ty::StrLit(&["off", "private"])),
        field("timeout_mode", Ty::StrLit(&["hover_or_pause", "tournament"])),
        field("team_a_name", Ty::Str(StrC { min: Some(1), max: Some(32), pattern: None, strip: true })),
        field("team_b_name", Ty::Str(StrC { min: Some(1), max: Some(32), pattern: None, strip: true })),
        field("blue_side_team", Ty::StrLit(&["A", "B"])),
        field("league", Ty::StrLit(&rov_core::draft_room::ROOM_LEAGUES)),
        field("reveal_hover", Ty::Bool),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static CREATE_ROOM_REQ: Model = Model {
    name: "CreateLiveRoomRequest",
    fields: &[
        opt("best_of", Ty::IntLit(&[1, 3, 5, 7]), d_best_of),
        opt("global_ban", Ty::Bool, d_true),
        opt("timer_seconds", Ty::Opt(&TIMER_SEC), d_timer),
        opt("ai_mode", Ty::StrLit(&["off", "private"]), d_ai_off),
        opt("timeout_mode", Ty::StrLit(&["hover_or_pause", "tournament"]), d_timeout_hover_pause),
        opt("team_a_name", Ty::Str(StrC { min: Some(1), max: Some(32), pattern: None, strip: true }), d_team_a),
        opt("team_b_name", Ty::Str(StrC { min: Some(1), max: Some(32), pattern: None, strip: true }), d_team_b),
        opt("blue_side_team", Ty::StrLit(&["A", "B"]), d_side_a),
        opt("league", Ty::StrLit(&rov_core::draft_room::ROOM_LEAGUES), d_global),
        opt("reveal_hover", Ty::Bool, d_false),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static CREATE_ROOM_RESP: Model = Model {
    name: "CreateLiveRoomResponse",
    fields: &[
        field("room_code", Ty::Str(str_c(Some(8), Some(8)))),
        field("expires_at", Ty::Int(int_c(false, Some(0), Some(SQLITE_MAX_INT)))),
        field("host_token", Ty::Str(str_c(Some(1), Some(128)))),
        field("blue_token", Ty::Str(str_c(Some(1), Some(128)))),
        field("red_token", Ty::Str(str_c(Some(1), Some(128)))),
        field("spectator_token", Ty::Str(str_c(Some(1), Some(128)))),
        field("config", Ty::Model(&ROOM_CONFIG_MODEL)),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static ROOM_PUBLIC_INFO: Model = Model {
    name: "LiveRoomPublicInfo",
    fields: &[
        field("room_code", Ty::Str(str_c(Some(8), Some(8)))),
        field("status", Ty::StrLit(&["lobby", "drafting", "paused", "game_complete", "series_complete"])),
        field("team_a_name", Ty::Str(str_c(Some(1), Some(32)))),
        field("team_b_name", Ty::Str(str_c(Some(1), Some(32)))),
        field("best_of", Ty::IntLit(&[1, 3, 5, 7])),
        field("global_ban", Ty::Bool),
        field("ai_mode", Ty::StrLit(&["off", "private"])),
        field("expires_at", Ty::Int(int_c(false, Some(0), Some(SQLITE_MAX_INT)))),
        field("active_connections", Ty::Int(int_c(false, Some(0), Some(1000)))),
    ],
    extra: Extra::Ignore,
    after: None,
};
