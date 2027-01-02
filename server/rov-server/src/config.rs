//! Server settings from the environment.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use chrono::{DateTime, NaiveDateTime, TimeZone};

/// Environment reader backed by process env first, falling back to parsed `.env` entries (no `unsafe set_var`).
struct EnvLookup {
    dotenv: HashMap<String, String>,
}

impl EnvLookup {
    fn from_process_only() -> Self {
        Self { dotenv: HashMap::new() }
    }

    fn with_dotenv(base: &Path) -> Self {
        Self { dotenv: parse_dotenv(base) }
    }

    fn raw(&self, key: &str) -> Option<String> {
        std::env::var(key).ok().or_else(|| self.dotenv.get(key).cloned())
    }

    fn get(&self, key: &str) -> String {
        self.raw(key).unwrap_or_default().trim().to_string()
    }

    fn get_or(&self, key: &str, default: &str) -> String {
        self.raw(key).map(|v| v.trim().to_string()).unwrap_or_else(|| default.to_string())
    }

    fn path_or(&self, key: &str, default: PathBuf) -> PathBuf {
        let value = self.get(key);
        if value.is_empty() { default } else { PathBuf::from(value) }
    }
}

/// Parse `KEY=VALUE` lines from `<base>/.env` into a map without mutating process environment variables.
pub fn parse_dotenv(base: &Path) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let Ok(text) = std::fs::read_to_string(base.join(".env")) else { return map };
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let line = line.strip_prefix("export ").unwrap_or(line);
        if let Some((k, v)) = line.split_once('=') {
            let (k, v) = (k.trim(), v.trim().trim_matches(|c| c == '"' || c == '\''));
            if !k.is_empty() {
                map.entry(k.to_string()).or_insert_with(|| v.to_string());
            }
        }
    }
    map
}

#[derive(Clone, Debug)]
pub struct Config {
    /// Repository root (or `/app` in the container): `data/`, `models/`, `heroes/`, `item/` live under it.
    pub base_dir: PathBuf,
    pub app_db_path: PathBuf,
    pub host: String,
    pub port: u16,
    pub request_log_dir: Option<PathBuf>,
    pub env: String,
    pub cors_origins: Vec<String>,
    pub trusted_proxies: Vec<String>,
    pub google_client_id: String,
    pub google_client_secret: String,
    pub google_redirect_uri: String,
    pub discord_client_id: String,
    pub discord_client_secret: String,
    pub discord_redirect_uri: String,
    pub stripe_secret_key: String,
    pub stripe_webhook_secret: String,
    pub stripe_live_enabled: bool,
    pub free_promo_until: String,
    /// Optional signup campaign gift (`ROV_SIGNUP_GIFT_CAMPAIGN`: `key|days|claim_until[|reason[|title_en[|title_th]]]`).
    pub signup_gift_campaign: String,
    /// Stripe API address (tests point it at a local stand-in; not an environment variable).
    pub stripe_api_base: String,
    /// OAuth provider endpoints (tests point them at a local stand-in; not environment variables).
    pub google_token_url: String,
    pub google_certs_url: String,
    pub discord_api_base: String,
    /// Prediction latency to record instead of the measured one (tests only; not an environment variable).
    pub fixed_predict_elapsed_ms: Option<i64>,
    pub admin_usernames: Vec<String>,
    /// Demo accounts for testing the live site: left out of owner reports, with no admin rights.
    pub test_usernames: Vec<String>,
    pub cf_api_token: String,
    pub cf_account_id: String,
    pub cf_zone_id: String,
    pub frontend_dist_override: Option<PathBuf>,
    /// Guest draft session file used in development (`data/draft_session_state.json`; `ROV_DRAFT_SESSION_PATH`).
    pub draft_session_path: PathBuf,
    /// Owner-captured hero screenshots (`heroes/`; `ROV_HEROES_DIR`).
    pub heroes_dir: PathBuf,
    /// Owner-captured item card screenshots (`item/`; `ROV_ITEMS_DIR`).
    pub items_dir: PathBuf,
}

impl Config {
    /// Read every setting from the process environment only, with `base_dir` as the repository root.
    pub fn from_env(base_dir: &Path) -> Self {
        Self::from_lookup(base_dir, &EnvLookup::from_process_only())
    }

    /// Read settings from the process environment with `<base_dir>/.env` as fallback unless `ROV_DOTENV_DISABLED` is set.
    pub fn from_env_and_dotenv(base_dir: &Path) -> Self {
        let lookup = if std::env::var_os("ROV_DOTENV_DISABLED").is_some() {
            EnvLookup::from_process_only()
        } else {
            EnvLookup::with_dotenv(base_dir)
        };
        Self::from_lookup(base_dir, &lookup)
    }

    fn from_lookup(base_dir: &Path, env: &EnvLookup) -> Self {
        let env_name = env.get_or("ROV_ENV", "development").to_lowercase();
        let raw_origins = env.get("ROV_CORS_ORIGINS");
        let cors_origins: Vec<String> = if !raw_origins.is_empty() {
            raw_origins.split(',').map(str::trim).filter(|o| !o.is_empty()).map(String::from).collect()
        } else if env_name == "production" {
            vec!["https://minidraft.app".into(), "https://www.minidraft.app".into()]
        } else {
            ["localhost:3000", "127.0.0.1:3000", "localhost:5173", "127.0.0.1:5173", "localhost:8000", "127.0.0.1:8000"]
                .iter()
                .map(|h| format!("http://{h}"))
                .collect()
        };
        let mut trusted_proxies: Vec<String> = env
            .get_or("ROV_TRUSTED_PROXIES", "loopback")
            .split(',')
            .map(|p| p.trim().to_lowercase())
            .filter(|p| !p.is_empty())
            .collect();
        if trusted_proxies.is_empty() {
            trusted_proxies.push("loopback".into());
        }
        let log_dir = env.get("ROV_LOG_DIR");
        let db = env.raw("ROV_DB_PATH").map(PathBuf::from);
        let dist = env.get("ROV_FRONTEND_DIST");
        let host = env.get_or("ROV_HOST", "0.0.0.0");
        let port = env.raw("ROV_PORT").and_then(|p| p.trim().parse().ok()).unwrap_or(8000u16);
        Config {
            base_dir: base_dir.to_path_buf(),
            app_db_path: db.unwrap_or_else(|| base_dir.join("data").join("rov_app.db")),
            host,
            port,
            request_log_dir: (!log_dir.is_empty()).then(|| PathBuf::from(log_dir)),
            env: env_name,
            cors_origins,
            trusted_proxies,
            google_client_id: env.get("ROV_GOOGLE_CLIENT_ID"),
            google_client_secret: env.get("ROV_GOOGLE_CLIENT_SECRET"),
            google_redirect_uri: env.get("ROV_GOOGLE_REDIRECT_URI"),
            discord_client_id: env.get("ROV_DISCORD_CLIENT_ID"),
            discord_client_secret: env.get("ROV_DISCORD_CLIENT_SECRET"),
            discord_redirect_uri: env.get("ROV_DISCORD_REDIRECT_URI"),
            stripe_secret_key: env.get("STRIPE_SECRET_KEY"),
            stripe_webhook_secret: env.get("STRIPE_WEBHOOK_SECRET"),
            stripe_live_enabled: !matches!(
                env.get_or("ROV_STRIPE_LIVE_ENABLED", "true").to_lowercase().as_str(),
                "0" | "false" | "no" | "off"
            ),
            free_promo_until: env.get_or("ROV_FREE_PROMO_UNTIL", "2026-12-07T00:00:00+07:00"),
            signup_gift_campaign: env.get("ROV_SIGNUP_GIFT_CAMPAIGN"),
            fixed_predict_elapsed_ms: None,
            stripe_api_base: env.get_or("ROV_STRIPE_API_BASE", "https://api.stripe.com"),
            google_token_url: env.get_or("ROV_GOOGLE_TOKEN_URL", "https://oauth2.googleapis.com/token"),
            google_certs_url: env.get_or("ROV_GOOGLE_CERTS_URL", "https://www.googleapis.com/oauth2/v3/certs"),
            discord_api_base: env.get_or("ROV_DISCORD_API_BASE", "https://discord.com/api"),
            admin_usernames: env
                .get("ROV_ADMIN_USERNAMES")
                .split(',')
                .map(|u| u.trim().to_lowercase())
                .filter(|u| !u.is_empty())
                .collect(),
            test_usernames: vec!["minidraft".into()],
            cf_api_token: env.get("ROV_CF_API_TOKEN"),
            cf_account_id: env.get("ROV_CF_ACCOUNT_ID"),
            cf_zone_id: env.get("ROV_CF_ZONE_ID"),
            frontend_dist_override: (!dist.is_empty()).then(|| PathBuf::from(dist)),
            draft_session_path: env
                .path_or("ROV_DRAFT_SESSION_PATH", base_dir.join("data").join("draft_session_state.json")),
            heroes_dir: env.path_or("ROV_HEROES_DIR", base_dir.join("heroes")),
            items_dir: env.path_or("ROV_ITEMS_DIR", base_dir.join("item")),
        }
    }

    pub fn is_admin_username(&self, username: &str) -> bool {
        let name = username.trim().to_lowercase();
        !name.is_empty() && self.admin_usernames.contains(&name)
    }

    /// Accounts left out of owner reports. Never use this for access checks.
    pub fn unreported_usernames(&self) -> Vec<&str> {
        self.admin_usernames.iter().chain(&self.test_usernames).map(String::as_str).collect()
    }

    pub fn google_oauth_enabled(&self) -> bool {
        !self.google_client_id.is_empty() && !self.google_client_secret.is_empty()
    }

    pub fn discord_oauth_enabled(&self) -> bool {
        !self.discord_client_id.is_empty() && !self.discord_client_secret.is_empty()
    }

    pub fn is_production(&self) -> bool {
        self.env == "production"
    }

    pub fn stripe_livemode(&self) -> bool {
        self.env == "production"
            && self.stripe_live_enabled
            && (self.stripe_secret_key.starts_with("sk_live_") || self.stripe_secret_key.starts_with("rk_live_"))
            && self.stripe_webhook_secret.starts_with("whsec_")
    }

    pub fn billing_enabled(&self) -> bool {
        let test = self.env == "development"
            && (self.stripe_secret_key.starts_with("sk_test_") || self.stripe_secret_key.starts_with("rk_test_"))
            && self.stripe_webhook_secret.starts_with("whsec_");
        test || self.stripe_livemode()
    }

    /// End of the free Pro promotion (epoch seconds), or None when it is switched off or unreadable.
    pub fn free_promo_until_ts(&self) -> Option<i64> {
        let raw = self.free_promo_until.as_str();
        if raw.is_empty() || matches!(raw.to_lowercase().as_str(), "0" | "false" | "no" | "off" | "none") {
            return None;
        }
        if raw.chars().all(|c| c.is_ascii_digit()) {
            return raw.parse().ok();
        }
        if let Ok(dt) = DateTime::parse_from_rfc3339(raw) {
            return Some(dt.timestamp());
        }
        let naive = ["%Y-%m-%dT%H:%M:%S", "%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M", "%Y-%m-%d"].iter().find_map(|f| {
            NaiveDateTime::parse_from_str(raw, f)
                .ok()
                .or_else(|| chrono::NaiveDate::parse_from_str(raw, f).ok().and_then(|d| d.and_hms_opt(0, 0, 0)))
        })?;
        let tz = rov_db::thailand_tz();
        tz.from_local_datetime(&naive).single().map(|d| d.timestamp())
    }

    pub fn free_promo_active(&self, now: i64) -> bool {
        self.billing_enabled() && self.free_promo_until_ts().is_some_and(|ts| now < ts)
    }

    /// Parse `ROV_SIGNUP_GIFT_CAMPAIGN` (`key|days|claim_until[|reason[|title_en[|title_th]]]`).
    pub fn parsed_signup_gift_campaign(&self) -> Option<rov_db::SignupGiftCampaign> {
        let raw = self.signup_gift_campaign.trim();
        if raw.is_empty() || matches!(raw.to_lowercase().as_str(), "0" | "false" | "no" | "off" | "none") {
            return None;
        }
        let parts: Vec<&str> = raw.split('|').map(str::trim).collect();
        if parts.len() < 3 {
            return None;
        }
        let campaign_key = parts[0];
        if !rov_db::SignupGiftCampaign::is_valid_key(campaign_key) {
            return None;
        }
        let days: i64 = parts[1].parse().ok().filter(|d| (1..=90).contains(d))?;
        let claim_raw = parts[2];
        let claim_until = if claim_raw.chars().all(|c| c.is_ascii_digit()) && !claim_raw.is_empty() {
            claim_raw.parse::<i64>().ok()?
        } else {
            DateTime::parse_from_rfc3339(claim_raw).ok()?.timestamp()
        };
        let reason = parts.get(3).copied().filter(|s| !s.is_empty()).unwrap_or("Signup celebration gift");
        let title_en =
            parts.get(4).copied().filter(|s| !s.is_empty()).unwrap_or("You have a gift from the MiniDraft team");
        let title_th = parts.get(5).copied().filter(|s| !s.is_empty()).unwrap_or("คุณได้รับของขวัญจากทีมงาน");
        Some(rov_db::SignupGiftCampaign {
            campaign_key: campaign_key.to_string(),
            days,
            claim_until,
            reason: reason.to_string(),
            title_en: title_en.to_string(),
            title_th: title_th.to_string(),
        })
    }

    /// The built UI: `ROV_FRONTEND_DIST`, else `dist-prod` in production and `dist` otherwise.
    pub fn frontend_dist(&self) -> PathBuf {
        if let Some(p) = &self.frontend_dist_override {
            return p.clone();
        }
        let dir = if self.is_production() { "dist-prod" } else { "dist" };
        self.base_dir.join("src").join("frontend").join(dir)
    }

    pub fn frontend_dir(&self) -> PathBuf {
        self.base_dir.join("src").join("frontend")
    }

    pub fn data_dir(&self) -> PathBuf {
        self.base_dir.join("data")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg(env: &str, key: &str, live_switch: bool) -> Config {
        let mut c = Config::from_env(Path::new("."));
        c.env = env.into();
        c.stripe_secret_key = key.into();
        c.stripe_webhook_secret = "whsec_fixture".into();
        c.stripe_live_enabled = live_switch;
        c
    }

    /// Live billing needs production, a live key and the switch; a test key in production or a live key in
    /// development never turns billing on.
    #[test]
    fn live_billing_needs_production_a_live_key_and_the_switch() {
        assert!(!cfg("production", "", true).billing_enabled());
        let live = cfg("production", "rk_live_fixture", true);
        assert!(live.stripe_livemode() && live.billing_enabled());
        for (env, key, switch) in [
            ("production", "sk_test_fixture", true),
            ("development", "rk_live_fixture", true),
            ("production", "rk_live_fixture", false),
        ] {
            let c = cfg(env, key, switch);
            assert!(!c.billing_enabled() && !c.stripe_livemode(), "{env} {key} {switch}");
        }
        assert!(cfg("development", "sk_test_fixture", false).billing_enabled());
    }
}
