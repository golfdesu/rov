//! One entry per FastAPI route, in the order FastAPI registers them, for the OpenAPI spec (`openapi.rs`).
//! Split across `core_ops` and `app_ops` to stay well under the file-size budget.

mod app_ops;
mod core_ops;

use serde_json::{Value, json};

use crate::model::Ty;
use crate::openapi::{Loc, Op, Param};
use crate::schemas::common::str_c;

pub(super) static OPT_STR: Ty = Ty::Opt(&Ty::Str(str_c(None, None)));

pub(super) const fn header(name: &'static str) -> Param {
    Param { loc: Loc::Header, name, ty: &OPT_STR, required: false, default: None, doc: None }
}

pub(super) const fn cookie(name: &'static str) -> Param {
    Param { loc: Loc::Cookie, name, ty: &OPT_STR, required: false, default: None, doc: None }
}

pub(super) const SESSION: Param = cookie("rov_session");
pub(super) const OAUTH_STATE: Param = cookie("rov_oauth_state");
pub(super) const EXPECTED: Param = header("x-expected-user");
pub(super) const EXPECTED_SYNC: Param = header("X-Expected-User");
pub(super) const CLIENT_BUILD: Param = header("X-Client-Build");
pub(super) const USER_AGENT: Param = header("user-agent");
pub(super) const CLIENT_ID: Param = header("X-Client-Id");

pub(super) fn d_personal() -> Value {
    json!("personal")
}
pub(super) fn d_300() -> Value {
    json!(300)
}
pub(super) fn d_50() -> Value {
    json!(50)
}
pub(super) fn d_30() -> Value {
    json!(30)
}
pub(super) fn d_100() -> Value {
    json!(100)
}
pub(super) fn d_ds_lane() -> Value {
    json!("DS_Lane")
}
pub(super) fn d_2() -> Value {
    json!(2)
}
pub(super) fn d_all() -> Value {
    json!("all")
}
pub(super) fn d_all_teams() -> Value {
    json!("ALL")
}
pub(super) fn d_split_half() -> Value {
    json!("split_half")
}
pub(super) fn d_rpl_2026_winter() -> Value {
    json!("rpl-2026-winter")
}

pub static OPS_GROUPS: [&[Op]; 2] = [core_ops::OPS, app_ops::OPS];

pub fn all_ops() -> impl Iterator<Item = &'static Op> {
    OPS_GROUPS.into_iter().flat_map(|group| group.iter())
}
