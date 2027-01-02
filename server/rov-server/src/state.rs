//! Shared server state: settings, database, predictor, hero catalog bytes and rate limiters.

use std::path::Path;
use std::sync::Arc;

use axum::body::Bytes;
use rov_core::predictor::{Paths, Predictor};
use rov_db::UserDatabase;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::config::Config;
use crate::ratelimit::RateLimiter;
use crate::request_log::RequestLog;

/// Every rate limiter, keyed by its purpose.
pub struct Limiters {
    pub auth: RateLimiter,
    pub login_user: RateLimiter,
    pub account_login: RateLimiter,
    pub global_reg: RateLimiter,
    pub predict: RateLimiter,
    pub survey: RateLimiter,
    pub feedback: RateLimiter,
    pub game_plan: RateLimiter,
    pub replay_review: RateLimiter,
    pub billing: RateLimiter,
    pub team: RateLimiter,
    pub practice_start: RateLimiter,
    pub sample_analytics: RateLimiter,
    pub telemetry: RateLimiter,
    pub telemetry_event: RateLimiter,
    /// A real browser sends at most one ping per tracked page a day, so a tight per-IP limit only stops floods.
    pub page_visit: RateLimiter,
    pub page_visit_daily: RateLimiter,
    pub rooms: RateLimiter,
    /// Longer-window per-IP cap for anonymous guest room creation so rotating `X-Client-Id` cannot saturate `MAX_ACTIVE_ROOMS`.
    pub rooms_guest_hourly: RateLimiter,
    /// `GET /rooms/{code}` and `/rooms/{code}/ws` per IP, so room codes cannot be brute-forced.
    pub room_lookup: RateLimiter,
    /// Unmetered Live Room Private AI requests per IP and per room.
    pub room_ai_ip: RateLimiter,
    pub room_ai_room: RateLimiter,
}

impl Limiters {
    fn new() -> Self {
        Limiters {
            auth: RateLimiter::new(20, 60),
            login_user: RateLimiter::new(10, 300),
            account_login: RateLimiter::new(20, 300),
            global_reg: RateLimiter::new(40, 3600),
            predict: RateLimiter::new(120, 60),
            survey: RateLimiter::new(10, 60),
            feedback: RateLimiter::new(6, 60),
            game_plan: RateLimiter::new(120, 60),
            replay_review: RateLimiter::new(10, 60),
            billing: RateLimiter::new(12, 60),
            team: RateLimiter::new(40, 60),
            practice_start: RateLimiter::new(60, 60),
            sample_analytics: RateLimiter::new(60, 60),
            telemetry: RateLimiter::new(30, 60),
            telemetry_event: RateLimiter::new(120, 60),
            page_visit: RateLimiter::new(30, 60),
            page_visit_daily: RateLimiter::new(600, 86400),
            rooms: RateLimiter::new(20, 60),
            rooms_guest_hourly: RateLimiter::new(15, 3600),
            room_lookup: RateLimiter::new(30, 60),
            room_ai_ip: RateLimiter::new(30, 60),
            room_ai_room: RateLimiter::new(20, 60),
        }
    }
}

pub struct AppState {
    pub config: Config,
    pub db: UserDatabase,
    /// Shared outbound HTTP client pool (Stripe, OAuth, Cloudflare) to keep TLS/connection RSS lean on the 1 GiB VM.
    pub http: reqwest::Client,
    pub predictor: Arc<Predictor>,
    pub val_loss: f64,
    /// `/heroes` bodies and precomputed weak ETags: every catalog field in dev, public subset in prod.
    pub heroes_json_dev: (Bytes, String),
    pub heroes_json_public: (Bytes, String),
    pub limiters: Limiters,
    /// At most 4 password hashes at once (scrypt is memory-heavy).
    pub scrypt_permits: tokio::sync::Semaphore,
    /// At most 2 replay review evaluations at once (19 model passes each).
    pub replay_review_permits: Arc<tokio::sync::Semaphore>,
    /// At most 2 concurrent Live Room AI inferences on the 2-vCPU VM.
    pub room_ai_permits: tokio::sync::Semaphore,
    pub request_log: Option<Arc<RequestLog>>,
    /// Combat engine, catalog body and sample analytics, loaded on first use (development routes).
    pub combat: std::sync::OnceLock<Result<rov_core::combat::engine::CombatEngine, String>>,
    pub combat_catalog: std::sync::OnceLock<Value>,
    pub sample_analytics: std::sync::OnceLock<Result<rov_core::analytics::sample::SampleAnalytics, String>>,
    /// Encoded `/analytics/sample` bodies by query (at most 32, oldest dropped first).
    pub sample_bodies: std::sync::Mutex<indexmap::IndexMap<String, Bytes>>,
    /// `items` of `data/screenshots_manifest.json`.
    pub item_manifest: Value,
    /// Shared 1v1 combat matchup index reused by Ranked, Game Plan, SEO, and Draft explanations.
    pub matchups: std::sync::OnceLock<Arc<rov_core::ranked::tips::MatchupIndex>>,
    /// Ranked Helper scorer and game plan tables, loaded on first use.
    pub ranked: std::sync::OnceLock<Result<rov_core::ranked::scorer::RankedScorer, String>>,
    pub plan_tables: std::sync::OnceLock<Result<PlanTables, String>>,
    /// Recent `/predict` and `/predict/ranked` answers by request.
    pub predict_cache: crate::answer_cache::AnswerCache,
    pub ranked_cache: crate::answer_cache::AnswerCache,
    /// Recently counted boards, scoped to an actor and prediction route.
    pub(crate) predict_usage: crate::predict_usage::PredictUsageCache,
    /// Browsers the owner accounts signed in on: client id -> (checked at, used by an owner).
    pub admin_clients: std::sync::Mutex<indexmap::IndexMap<String, (std::time::Instant, bool)>>,
    /// Cloudflare traffic numbers for `/admin/stats`.
    pub cf_stats: Arc<std::sync::Mutex<CfStats>>,
    /// SEO data and rendered pages.
    pub seo: crate::routes::seo::SeoState,
    /// Single bounded cache entry for the built `index.html` SPA shell (zero-copy `Bytes`, keyed by mtime+len).
    pub spa_index_cache: std::sync::Mutex<Option<crate::static_files::CachedSpaIndex>>,
    /// In-memory hub for Live Draft Rooms.
    pub rooms: Arc<crate::rooms::RoomHub>,
}

#[derive(Default)]
pub struct CfStats {
    pub at: Option<std::time::Instant>,
    pub failed_at: Option<std::time::Instant>,
    pub data: Option<Value>,
    pub refreshing: bool,
}

/// Hero facts, macro knowledge, and 1v1 combat matchups for `/draft/game-plan`.
pub struct PlanTables {
    pub facts: indexmap::IndexMap<String, rov_core::game_plan::facts::HeroFacts>,
    pub knowledge: Value,
    pub matchups: Arc<rov_core::ranked::tips::MatchupIndex>,
}

const PUBLIC_HERO_KEYS: [&str; 8] = ["id", "name", "role", "lane", "main_pro_lane", "tier", "lane_tiers", "image_url"];

fn heroes_body(names: &[String], details: Vec<Value>) -> (Bytes, String) {
    let v = json!({ "count": names.len(), "heroes": names, "hero_details": details });
    let bytes = Bytes::from(rov_core::pyjson::dumps(&v).into_bytes());
    let etag = format!("W/\"{}\"", &hex::encode(Sha256::digest(&bytes))[..20]);
    (bytes, etag)
}

impl AppState {
    /// Load the model and data under `config.base_dir` and open the database.
    pub fn load(config: Config, db: UserDatabase) -> anyhow_like::Result<Self> {
        let predictor = Self::load_predictor(&config.base_dir)?;
        Self::with_predictor(config, db, predictor)
    }

    /// The draft model; ONNX Runtime allows one environment per process, so tests share it.
    pub fn load_predictor(base: &Path) -> anyhow_like::Result<Arc<Predictor>> {
        let predictor = Predictor::load(&Paths::under(base), 1).map_err(|e| anyhow_like::Error(e.to_string()))?;
        Ok(Arc::new(predictor))
    }

    pub fn with_predictor(
        config: Config,
        mut db: UserDatabase,
        predictor: Arc<Predictor>,
    ) -> anyhow_like::Result<Self> {
        // Team copies of saved games go through RecordedDraftGameSchema.
        db.game_normalizer = Some(Arc::new(crate::schemas::history::normalize_recorded_game));
        db.set_paid_usernames(&config.admin_usernames);
        db.set_signup_gift_campaign(config.parsed_signup_gift_campaign());
        let base = config.base_dir.clone();
        let val_loss = predictor.model.meta.val_loss;
        let details = rov_core::catalog::build_hero_details(&base, &predictor.hero_names);
        let public: Vec<Value> = details
            .iter()
            .map(|h| {
                let obj = h.as_object().cloned().unwrap_or_default();
                Value::Object(
                    PUBLIC_HERO_KEYS.iter().filter_map(|k| obj.get(*k).map(|v| (k.to_string(), v.clone()))).collect(),
                )
            })
            .collect();
        let heroes_json_public = heroes_body(&predictor.hero_names, public);
        let heroes_json_dev = heroes_body(&predictor.hero_names, details);
        db.ensure_schema().map_err(|e| anyhow_like::Error(format!("{e:?}")))?;
        let item_manifest = std::fs::read_to_string(config.data_dir().join("screenshots_manifest.json"))
            .ok()
            .and_then(|t| serde_json::from_str::<Value>(&t).ok())
            .and_then(|v| v.get("items").cloned())
            .unwrap_or_else(|| json!({}));
        let request_log = config.request_log_dir.as_deref().and_then(RequestLog::open).map(Arc::new);
        let http = crate::stripe::build_http_client();
        let rooms = Arc::new(crate::rooms::RoomHub::new(predictor.hero_names.clone()));
        Ok(AppState {
            config,
            db,
            http,
            predictor,
            val_loss,
            heroes_json_dev,
            heroes_json_public,
            limiters: Limiters::new(),
            scrypt_permits: tokio::sync::Semaphore::new(4),
            replay_review_permits: Arc::new(tokio::sync::Semaphore::new(2)),
            room_ai_permits: tokio::sync::Semaphore::new(2),
            request_log,
            combat: std::sync::OnceLock::new(),
            combat_catalog: std::sync::OnceLock::new(),
            sample_analytics: std::sync::OnceLock::new(),
            sample_bodies: std::sync::Mutex::new(indexmap::IndexMap::new()),
            item_manifest,
            matchups: std::sync::OnceLock::new(),
            ranked: std::sync::OnceLock::new(),
            plan_tables: std::sync::OnceLock::new(),
            predict_cache: crate::answer_cache::AnswerCache::new(crate::answer_cache::PREDICT_CAPACITY),
            ranked_cache: crate::answer_cache::AnswerCache::new(crate::answer_cache::RANKED_CAPACITY),
            predict_usage: Default::default(),
            admin_clients: std::sync::Mutex::new(indexmap::IndexMap::new()),
            cf_stats: Arc::new(std::sync::Mutex::new(CfStats::default())),
            seo: Default::default(),
            spa_index_cache: std::sync::Mutex::new(None),
            rooms,
        })
    }

    /// `data/dataset_metadata.json`, read on each call as the Python does.
    pub fn dataset_metadata(&self) -> Option<Value> {
        let path = self.config.data_dir().join("dataset_metadata.json");
        let text = std::fs::read_to_string(path).ok()?;
        serde_json::from_str(&text).ok()
    }

    pub fn combat_engine(&self) -> Result<&rov_core::combat::engine::CombatEngine, crate::error::ApiError> {
        let loaded = self.combat.get_or_init(|| {
            rov_core::combat::engine::CombatEngine::load(&self.config.base_dir).map_err(|e| e.to_string())
        });
        loaded.as_ref().map_err(|_| crate::error::ApiError::new(500, "Internal Server Error"))
    }

    pub fn matchups(&self) -> Arc<rov_core::ranked::tips::MatchupIndex> {
        Arc::clone(
            self.matchups.get_or_init(|| Arc::new(rov_core::ranked::tips::MatchupIndex::load(&self.config.data_dir()))),
        )
    }

    pub fn ranked_scorer(&self) -> Result<&rov_core::ranked::scorer::RankedScorer, crate::error::ApiError> {
        let loaded = self.ranked.get_or_init(|| {
            rov_core::ranked::scorer::RankedScorer::new_with_matchups(
                &self.predictor,
                &self.config.base_dir,
                self.matchups(),
            )
            .map_err(|e| e.to_string())
        });
        loaded.as_ref().map_err(|_| crate::error::ApiError::new(500, "Internal Server Error"))
    }

    pub fn plan_tables(&self) -> Result<&PlanTables, crate::error::ApiError> {
        let loaded = self.plan_tables.get_or_init(|| {
            let base = &self.config.base_dir;
            let knowledge = rov_core::game_plan::facts::load_macro_knowledge(base);
            let data = self.config.data_dir();
            let matchups = self.matchups();
            rov_core::game_plan::facts::hero_facts(
                &data.join("heroes_130_full.json"),
                &data.join("hero_skills_full.json"),
                &knowledge,
            )
            .map(|facts| PlanTables { facts, knowledge, matchups })
            .map_err(|e| e.to_string())
        });
        loaded.as_ref().map_err(|_| crate::error::ApiError::new(500, "Internal Server Error"))
    }

    /// `is_admin_activity`: owner or demo accounts, or a browser they signed in on (cached 10 minutes).
    pub fn is_admin_activity(&self, user: Option<&rov_db::AuthUser>, client_id: Option<&str>) -> bool {
        let unreported = self.config.unreported_usernames();
        if let Some(u) = user
            && unreported.iter().any(|n| *n == u.username.trim().to_lowercase())
        {
            return true;
        }
        let Some(client_id) = client_id.filter(|c| !c.is_empty()) else { return false };
        if unreported.is_empty() {
            return false;
        }
        let now = std::time::Instant::now();
        if let Some((at, used)) = self.admin_clients.lock().unwrap().get(client_id)
            && now.duration_since(*at).as_secs() < 600
        {
            return *used;
        }
        let used = self.db.client_used_by_admin(client_id, &unreported).unwrap_or(false);
        let mut cache = self.admin_clients.lock().unwrap();
        cache.shift_remove(client_id);
        cache.insert(client_id.to_string(), (now, used));
        while cache.len() > 4096 {
            cache.shift_remove_index(0);
        }
        used
    }

    pub fn cf_stats_handle(&self) -> Arc<std::sync::Mutex<CfStats>> {
        self.cf_stats.clone()
    }

    pub fn repo(&self) -> &Path {
        &self.config.base_dir
    }
}

/// Run blocking work (SQLite, inference) off the async workers, as FastAPI runs sync routes in a thread pool.
pub async fn blocking<T: Send + 'static>(st: &Arc<AppState>, f: impl FnOnce(&AppState) -> T + Send + 'static) -> T {
    let st = st.clone();
    tokio::task::spawn_blocking(move || f(&st)).await.expect("blocking task panicked")
}

/// A small error type for start-up, so the crate does not need anyhow.
pub mod anyhow_like {
    #[derive(Debug)]
    pub struct Error(pub String);

    impl std::fmt::Display for Error {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            f.write_str(&self.0)
        }
    }

    pub type Result<T> = std::result::Result<T, Error>;
}
