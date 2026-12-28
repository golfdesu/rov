//! API tests: the app in-process through `common::TestApp` (moved from the pytest suite, which started the
//! `rov-server` binary for each test). One test binary, so the model loads once and linking happens once.
//! New backend tests go here, in the module of their area.

mod api_accounts;
mod api_admin;
mod api_board;
mod api_media;
mod api_oauth;
mod api_pools;
mod api_predict;
mod billing_admin;
mod billing_checkout;
mod billing_team;
mod bugfix_db;
mod bugfix_http;
mod common;
mod history_log;
mod inbox_game_plan;
mod live_rooms;
mod live_rooms_hardening;
mod perf;
mod predict_quota;
mod predictor_golden;
mod pro_pools;
mod security;
mod stripe;
mod tier_lists;
