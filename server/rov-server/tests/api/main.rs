//! API tests: the app in-process through `common::TestApp` (moved from the pytest suite, which started the
//! `rov-server` binary for each test). One test binary, so the model loads once and linking happens once.
//! New backend tests go here, in the module of their area.

mod bugfix_db;
mod bugfix_http;
mod common;
mod history_log;
mod inbox_game_plan;
mod perf;
mod predictor_golden;
mod security;
mod stripe;
mod tier_lists;
