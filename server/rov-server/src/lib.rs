//! MiniDraft HTTP server.

pub mod admin_notify;
pub mod answer_cache;
pub mod auth;
pub mod config;
pub mod ctx;
pub mod error;
pub mod model;
pub mod openapi;
mod openapi_ops;
mod predict_usage;
pub mod ratelimit;
pub mod request_log;
pub mod rooms;
pub mod routes;
pub mod schema;
pub mod schemas;
pub mod security;
pub mod state;
pub mod static_files;
pub mod stripe;
pub mod validate;

use std::sync::Arc;

use axum::Router;
use axum::http::{HeaderName, HeaderValue, Method};
use axum::middleware::from_fn_with_state;
use axum::routing::{delete, get, post, put};

use crate::routes::{admin, billing, billing_team as team, combat, oauth, predict, seo, sync};
use tower_http::cors::{AllowOrigin, CorsLayer};

use crate::routes::{auth as account, basic};
use crate::state::AppState;

fn cors(st: &AppState) -> CorsLayer {
    let origins: Vec<HeaderValue> =
        st.config.cors_origins.iter().filter_map(|o| HeaderValue::from_str(o).ok()).collect();
    CorsLayer::new()
        .allow_origin(AllowOrigin::list(origins))
        .allow_credentials(true)
        .allow_methods([Method::GET, Method::POST, Method::PUT, Method::DELETE, Method::OPTIONS])
        .allow_headers(
            ["content-type", "authorization", "accept", "x-expected-user", "x-client-id"].map(HeaderName::from_static),
        )
}

/// The whole application with its middleware (request log outermost).
pub fn build_app(st: Arc<AppState>) -> Router {
    let mut api = Router::new()
        .route("/health", get(basic::health))
        .route("/heroes", get(basic::heroes))
        .route("/draft/steps", get(basic::draft_steps))
        .route("/privacy", get(basic::privacy))
        .route("/robots.txt", get(basic::robots))
        .route("/tier", get(seo::tier_page))
        .route("/tier/", get(seo::tier_redirect))
        .route("/meta", get(seo::meta_page))
        .route("/meta/", get(seo::meta_redirect))
        .route("/meta/explorer", get(seo::meta_explorer))
        .route("/meta/pro-pools", get(seo::pro_pools))
        .route("/pro-pools", get(seo::pro_pools_page))
        .route("/pro-pools/", get(seo::pro_pools_redirect))
        .route("/counter", get(seo::tier_redirect))
        .route("/counter/", get(seo::tier_redirect))
        .route("/counter/{*slug}", get(seo::counter_page))
        .route("/heroes/{hero}/counters", get(seo::hero_counters))
        .route("/tier/stats", get(seo::tier_stats))
        .route("/sitemap.xml", get(seo::sitemap))
        .route("/billing", get(billing::billing_summary))
        .route("/billing/promo/claim", post(billing::claim_promo))
        .route("/billing/gift/claim", post(billing::claim_gift))
        .route("/billing/checkout", post(billing::start_checkout))
        .route("/billing/orders/{order_id}/cancel", post(billing::cancel_checkout))
        .route("/billing/webhook", post(billing::billing_webhook))
        .route("/billing/team", get(team::team_overview))
        .route("/billing/team/invite", post(team::team_invite))
        .route("/billing/team/history", post(team::save_team_history).get(team::team_history))
        .route("/billing/team/history/batch", post(team::save_team_history_batch))
        .route(
            "/billing/team/history/tournament",
            put(team::assign_team_history_tournament)
                .delete(team::delete_team_history_static)
                .post(team::update_team_history_static),
        )
        .route(
            "/billing/team/history/{game_id}",
            delete(team::delete_team_history).post(team::update_team_history_path),
        )
        .route("/billing/team/history/{game_id}/tournament", put(team::assign_team_series_tournament))
        .route("/billing/team/history/{game_id}/name", put(team::rename_team_history_item))
        .route("/billing/team/history/{game_id}/series", put(team::edit_team_history_series))
        .route("/billing/team/history/{game_id}/notes", put(team::edit_team_history_notes))
        .route("/billing/team/{action}/{account_id}", post(team::update_team))
        .route("/billing/hero-pools", get(team::list_hero_pools).put(team::upsert_hero_pool))
        .route("/billing/hero-pools/{pool_id}", delete(team::delete_hero_pool))
        .route("/rooms", post(rooms::routes::create_room))
        .route("/rooms/{code}", get(rooms::routes::get_room).delete(rooms::routes::delete_room))
        .route("/rooms/{code}/ws", get(rooms::routes::room_ws))
        .route("/practice/start", post(billing::consume_practice_quota))
        .route("/auth/me", get(account::me))
        .route("/auth/me/usage", get(account::my_usage))
        .route("/auth/profile", put(account::update_profile))
        .route("/auth/username", put(account::update_username))
        .route("/auth/appearance", put(account::update_appearance))
        .route("/auth/register", post(account::register))
        .route("/auth/login", post(account::login))
        .route("/auth/google/login", get(oauth::google_login))
        .route("/auth/google/callback", get(oauth::google_callback))
        .route("/auth/discord/login", get(oauth::discord_login))
        .route("/auth/discord/callback", get(oauth::discord_callback))
        .route("/auth/logout", post(account::logout))
        .route("/inbox", get(account::inbox))
        .route("/inbox/read", post(account::inbox_read))
        .route("/announcements", get(admin::public_announcements))
        .route(
            "/draft/session",
            get(sync::get_draft_session).put(sync::save_draft_session).delete(sync::clear_draft_session),
        )
        .route("/draft/session/trash", get(sync::list_trash).put(sync::restore_trash))
        .route(
            "/draft/practice-history",
            get(sync::get_practice_history).put(sync::save_practice_history).delete(sync::clear_practice_history),
        )
        .route("/draft/ranked-pool", get(sync::get_ranked_pool).put(sync::save_ranked_pool))
        .route("/tier-lists", get(sync::get_tier_lists).put(sync::save_tier_lists))
        .route("/telemetry/visit", post(admin::daily_visit))
        .route("/telemetry/event", post(admin::telemetry_events))
        .route("/telemetry/page", post(admin::page_visit))
        .route("/survey/pricing", post(admin::pricing_survey))
        .route("/feedback", post(admin::feedback))
        .route("/admin/stats", get(admin::admin_stats))
        .route("/admin/feedback", get(admin::admin_feedback))
        .route("/admin/inbox/messages", get(admin::admin_inbox_list).post(admin::admin_inbox_send))
        .route("/admin/inbox/messages/{message_id}", axum::routing::delete(admin::admin_inbox_delete))
        .route("/admin/notifications", get(admin::admin_notifications_list))
        .route("/admin/notifications/read", post(admin::admin_notifications_read))
        .route("/admin/announcements", get(admin::admin_announcements_list).post(admin::admin_announcements_create))
        .route(
            "/admin/announcements/{announcement_id}",
            axum::routing::put(admin::admin_announcements_update).delete(admin::admin_announcements_delete),
        )
        .route("/admin/users", get(admin::admin_users))
        .route("/admin/analytics", get(admin::admin_analytics))
        .route("/admin/history-events", get(admin::admin_history_events))
        .route("/admin/growth", get(admin::admin_growth))
        .route("/draft/game-plan", post(predict::game_plan))
        .route("/draft/lanes", post(predict::saved_game_lanes))
        .route("/draft/replay-review", post(predict::replay_review))
        .route("/predict/ranked", post(predict::predict_ranked))
        .route("/predict", post(predict::predict))
        .route("/practice/predict", post(predict::predict_practice))
        .route("/combat/catalog", get(combat::combat_catalog))
        .route("/combat/stats", post(combat::combat_stats))
        .route("/combat/duel", post(combat::combat_duel))
        .route("/combat/rune-recommendation", get(combat::rune_recommendation))
        .route("/combat/hero-screenshots/{hero}", get(combat::hero_screenshots))
        .route("/combat/item-screenshots/{item_name}", get(combat::item_screenshots))
        .route("/analytics/sample", get(combat::sample_analytics))
        .route(
            "/combat/builds",
            get(combat::get_combat_builds).put(combat::save_combat_builds).delete(combat::clear_combat_builds),
        );
    if st.config.frontend_dist().join("index.html").is_file() {
        for path in static_files::SPA_PAGE_PATHS {
            api = api.route(path, get(static_files::spa_index));
        }
        api = api
            .route("/room", get(static_files::spa_room_index))
            .route("/room/{code}", get(static_files::spa_room_index));
    }
    api.fallback(static_files::fallback)
        .method_not_allowed_fallback(static_files::fallback)
        .layer(cors(&st))
        .layer(from_fn_with_state(st.clone(), security::security_and_lockdown))
        .layer(from_fn_with_state(st.clone(), security::max_body_size))
        .layer(from_fn_with_state(st.clone(), request_log::log_requests))
        .with_state(st)
}
