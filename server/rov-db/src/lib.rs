//! SQLite-backed accounts, sessions and per-user state for minidraft.app.
//! The schema, migrations and the meaning of every column match the Python backend,
//! so the production database opens unchanged.

/// A Duo/Business seat (`team_memberships tm`) joined to its owner's pass of the same tier (`billing_passes bp`).
/// The seat counts while `bp.expires_at > now`; every query about live seats starts from this join.
macro_rules! team_seat_pass_join {
    () => {
        "team_memberships tm JOIN billing_passes bp ON bp.user_id = tm.owner_id AND bp.tier = tm.tier"
    };
}

mod accounts;
mod admin_notifications;
mod admin_reports;
mod admin_stats;
mod analytics;
mod analytics_stats;
mod announcements;
mod billing;
mod clock;
mod conn;
pub mod dispatch;
mod gifts;
mod grants;
mod history_log;
mod inbox;
mod owner;
mod rooms;
mod schema;
mod teams;
mod telemetry;
mod usage;
mod user_state;
mod util;

use std::sync::LazyLock;

use chrono::{DateTime, FixedOffset, NaiveDateTime, TimeZone, Timelike};
use regex::Regex;
use serde_json::Value;
use sha2::{Digest, Sha256};

pub use admin_notifications::AdminNotificationInput;
pub use admin_reports::UsageDelta;
pub use announcements::AnnouncementInput;
pub use billing::{
    AuthUserContext, BillingSnapshot, PassStatus, PredictQuota, SettledBillingOrder, bangkok_date,
    predict_daily_window, quota_week, quotas_active,
};
pub use clock::{Clock, FixedTokens, SystemClock, SystemTokens, TestClock, TokenSource};
pub use conn::GameNormalizer;
pub use conn::UserDatabase;
pub use history_log::{DELETED_GAME_RETENTION_DAYS, SaveOrigin};
pub use rooms::{LiveRoomRecord, NewLiveRoom, hash_room_token, is_room_code_conflict};
pub use telemetry::valid_predict_client_id;
pub use usage::{USAGE_WEEKS, UsageCounts, UsageWeek, UserUsage};
pub use user_state::{DraftSaveOptions, MAX_CLOCK_SKEW_MS};
pub use util::Obj;

pub const SESSION_COOKIE_NAME: &str = "rov_session";
/// 30 days (longer than the 15-day open window).
pub const SESSION_TTL_SECONDS: i64 = 30 * 24 * 60 * 60;
pub const MAX_USERS_DEFAULT: i64 = 2000;
/// Client-reported per-user game counters are capped per day so a scripted client cannot inflate admin figures.
pub const USER_DAILY_PRACTICE_COMPLETE_CAP: i64 = 100;
pub const USER_DAILY_RANK_GAME_CAP: i64 = 100;
pub const PAGE_VISIT_RETENTION_DAYS: i64 = 90;
pub const ADMIN_GROWTH_WINDOW_DAYS: i64 = 30;
pub const ADMIN_GROWTH_PROMO_LIST_LIMIT: i64 = 300;
pub const DISPLAY_NAME_FREE_CHANGES: i64 = 3;
pub const DISPLAY_NAME_COOLDOWN_SECONDS: i64 = 14 * 24 * 60 * 60;
pub const USERNAME_COOLDOWN_SECONDS: i64 = 30 * 24 * 60 * 60;
pub const VALID_THEMES: [&str; 9] =
    ["violet", "onyx", "navy", "slate", "obsidian", "forest", "crimson", "rose", "ember"];
pub const DEFAULT_THEME: &str = "violet";

/// Normalize a `#RRGGBB` hex color string to lowercase `#rrggbb`, returning `None` if invalid.
pub fn normalize_hex_color(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let bytes = trimmed.as_bytes();
    if bytes.len() == 7 && bytes[0] == b'#' && bytes[1..].iter().all(|b| b.is_ascii_hexdigit()) {
        Some(trimmed.to_ascii_lowercase())
    } else {
        None
    }
}
/// Seats per group pass (owner included).
pub const GROUP_CAPACITY: [(&str, i64); 2] = [("duo", 2), ("business", 5)];
pub const TEAM_HISTORY_LIMIT: i64 = 500;
pub const GUEST_HISTORY_LIMIT: i64 = 3;
pub const FREE_HISTORY_LIMIT: i64 = 7;
pub const PAID_HISTORY_LIMIT: i64 = 500;
pub const UNBILLED_HISTORY_LIMIT: i64 = 100;
pub const FREE_PRACTICE_HISTORY_LIMIT: i64 = 100;
pub const PAID_PRACTICE_HISTORY_LIMIT: i64 = 1000;
pub const FREE_WEEKLY_PRACTICE_LIMIT: i64 = 35;
/// Draft vs AI games a guest browser (client id) may start each quota week.
pub const GUEST_WEEKLY_PRACTICE_LIMIT: i64 = 3;
/// Distinct finished drafts a Free account can open the full Game Plan for each Bangkok week.
pub const FREE_WEEKLY_GAME_PLAN_LIMIT: i64 = 20;
pub const FREE_WEEKLY_PREDICT_LIMIT: i64 = 360;
pub const GUEST_DAILY_PREDICT_LIMIT: i64 = 36;
/// Practice AI predictions allowed per started Draft vs AI game this week, plus slack.
pub const PRACTICE_PREDICTS_PER_GAME: i64 = 20;
pub const PRACTICE_PREDICT_SLACK: i64 = 20;
/// Bangkok date every Free and Guest usage limit starts on: AI suggestions, Draft vs AI, Game Plan and the guest
/// daily and IP caps. Before it nothing is charged or locked; usage statistics are still recorded.
pub const QUOTA_START_DATE: &str = "2026-12-21";
pub const FREE_HERO_POOL_LIMIT: i64 = 2;
pub const PAID_HERO_POOL_LIMIT: i64 = 50;
pub const TEAM_HERO_POOL_LIMIT: i64 = 50;
pub use rov_core::predictor::tables::LANE_KEYS as HERO_POOL_LANES;
pub const INBOX_LIMIT: i64 = 30;
pub const INBOX_CATEGORIES: [&str; 4] = ["update", "direct", "billing", "promo"];
pub const ADMIN_NOTIFICATION_LIMIT: i64 = 50;
pub const ADMIN_NOTIFICATION_RETENTION: i64 = 500;
pub const ADMIN_NOTIFICATION_KINDS: [&str; 6] = ["feedback", "subscription", "signup", "promo", "gift", "survey"];
pub const ADMIN_NOTIFICATION_SECTIONS: [&str; 4] = ["overview", "messages", "revenue", "members"];
pub const ANNOUNCEMENT_LIMIT: i64 = 10;
pub const ANNOUNCEMENT_TONES: [&str; 4] = ["update", "promo", "warn", "critical"];
pub const ANNOUNCEMENT_AUDIENCES: [&str; 4] = ["all", "guest", "free", "paid"];
pub const PASS_REMINDER_SECONDS: i64 = 72 * 60 * 60;

pub fn group_capacity(tier: &str) -> Option<i64> {
    GROUP_CAPACITY.iter().find(|(t, _)| *t == tier).map(|(_, c)| *c)
}

// The schema migration still needs the historical value after the input alias is removed.
pub(crate) const LEGACY_BUSINESS_TIER: &str = "team_pro";

// TODO(2027-01-01): remove the team_pro alias
pub fn normalize_tier(tier: &str) -> &str {
    if tier == LEGACY_BUSINESS_TIER { "business" } else { tier }
}

/// Display name of a pass tier.
pub fn pass_tier_name(tier: &str) -> Option<&'static str> {
    match tier {
        "pro" => Some("Pro"),
        "duo" => Some("Duo"),
        "business" => Some("Business"),
        _ => None,
    }
}

/// Bangkok, UTC+7.
pub fn thailand_tz() -> FixedOffset {
    FixedOffset::east_opt(7 * 3600).unwrap()
}

/// Errors the routes turn into HTTP answers; Python raised ValueError, RuntimeError or a named exception.
#[derive(Debug)]
pub enum DbError {
    /// Python `ValueError(msg)`: bad input, usually a 400/409/422.
    Value(String),
    /// Python `RuntimeError(msg)`.
    Runtime(String),
    /// pydantic `ValidationError` from the installed game normalizer (the error list as JSON).
    Validation(String),
    /// Python `PermissionError(msg)`: a 403.
    Permission(String),
    /// Python `LookupError(msg)`: a 404.
    Lookup(String),
    /// A draft session write was based on an older version than the stored one.
    DraftStateConflict(Value),
    /// A Ranked comfort-pool write was based on an older version than the stored one.
    RankedPoolConflict(Option<Value>),
    /// The display name can change again at `available_at` (in `retry_after` seconds).
    DisplayNameCooldown {
        available_at: i64,
        retry_after: i64,
    },
    /// The username can change again at `available_at` (in `retry_after` seconds).
    UsernameCooldown {
        available_at: i64,
        retry_after: i64,
    },
    Sqlite(rusqlite::Error),
}

impl DbError {
    /// `sqlite3.IntegrityError`: a constraint rejected the write.
    pub fn is_integrity(&self) -> bool {
        matches!(self, DbError::Sqlite(e) if is_integrity(e))
    }
}

impl std::fmt::Display for DbError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            DbError::Value(m)
            | DbError::Runtime(m)
            | DbError::Validation(m)
            | DbError::Permission(m)
            | DbError::Lookup(m) => f.write_str(m),
            DbError::DraftStateConflict(_) => f.write_str("stale_draft_session"),
            DbError::RankedPoolConflict(_) => f.write_str("stale_ranked_pool"),
            DbError::DisplayNameCooldown { .. } => f.write_str("Display name is on cooldown"),
            DbError::UsernameCooldown { .. } => f.write_str("Username is on cooldown"),
            DbError::Sqlite(e) => write!(f, "{e}"),
        }
    }
}

impl std::error::Error for DbError {}

impl From<rusqlite::Error> for DbError {
    fn from(e: rusqlite::Error) -> Self {
        DbError::Sqlite(e)
    }
}

pub type DbResult<T> = Result<T, DbError>;

pub(crate) fn value_err<T>(msg: impl Into<String>) -> DbResult<T> {
    Err(DbError::Value(msg.into()))
}

pub(crate) fn permission_err<T>(msg: &str) -> DbResult<T> {
    Err(DbError::Permission(msg.into()))
}

pub(crate) fn lookup_err<T>(msg: impl Into<String>) -> DbResult<T> {
    Err(DbError::Lookup(msg.into()))
}

/// 3000-01-01T00:00:00Z in epoch milliseconds (upper bound of client timestamps).
pub const MAX_EPOCH_MS: i64 = 32_503_680_000_000;
/// Comfort picks per lane in the Ranked Helper.
pub const RANKED_POOL_LANE_LIMIT: usize = 10;
/// Free accounts' comfort picks per lane.
pub const FREE_RANKED_POOL_LANE_LIMIT: usize = 5;
/// Hides a free account keeps on the Ranked Helper.
pub const FREE_RANK_HIDE_ALLOWANCE: usize = 2;

/// PromptPay prices in satang by (tier, days).
pub const PRICE_SATANG: [((&str, i64), i64); 7] = [
    (("pro", 7), 1900),
    (("pro", 30), 5900),
    (("pro", 90), 13900),
    (("duo", 30), 10900),
    (("duo", 90), 25900),
    (("business", 30), 23900),
    (("business", 90), 56900),
];

pub fn price_satang(tier: &str, days: i64) -> Option<i64> {
    billing_package(tier, days, "promptpay").map(|p| p.amount)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BillingPackageSpec {
    pub tier: &'static str,
    pub days: i64,
    pub amount: i64,
    pub currency: &'static str,
    pub payment_method: &'static str,
}

/// Canonical prepaid pass catalog: PromptPay (THB satang) and Card / Apple Pay / Google Pay (USD cents).
pub const BILLING_PACKAGES: [BillingPackageSpec; 13] = [
    BillingPackageSpec { tier: "pro", days: 7, amount: 1900, currency: "thb", payment_method: "promptpay" },
    BillingPackageSpec { tier: "pro", days: 30, amount: 5900, currency: "thb", payment_method: "promptpay" },
    BillingPackageSpec { tier: "pro", days: 90, amount: 13900, currency: "thb", payment_method: "promptpay" },
    BillingPackageSpec { tier: "duo", days: 30, amount: 10900, currency: "thb", payment_method: "promptpay" },
    BillingPackageSpec { tier: "duo", days: 90, amount: 25900, currency: "thb", payment_method: "promptpay" },
    BillingPackageSpec { tier: "business", days: 30, amount: 23900, currency: "thb", payment_method: "promptpay" },
    BillingPackageSpec { tier: "business", days: 90, amount: 56900, currency: "thb", payment_method: "promptpay" },
    BillingPackageSpec { tier: "pro", days: 30, amount: 249, currency: "usd", payment_method: "card" },
    BillingPackageSpec { tier: "pro", days: 90, amount: 499, currency: "usd", payment_method: "card" },
    BillingPackageSpec { tier: "duo", days: 30, amount: 399, currency: "usd", payment_method: "card" },
    BillingPackageSpec { tier: "duo", days: 90, amount: 899, currency: "usd", payment_method: "card" },
    BillingPackageSpec { tier: "business", days: 30, amount: 799, currency: "usd", payment_method: "card" },
    BillingPackageSpec { tier: "business", days: 90, amount: 1899, currency: "usd", payment_method: "card" },
];

pub fn billing_package(tier: &str, days: i64, payment_method: &str) -> Option<BillingPackageSpec> {
    BILLING_PACKAGES.iter().copied().find(|p| p.tier == tier && p.days == days && p.payment_method == payment_method)
}

pub fn expected_currency_for_method(payment_method: &str) -> Option<&'static str> {
    match payment_method {
        "promptpay" => Some("thb"),
        "card" => Some("usd"),
        _ => None,
    }
}

/// True for a UNIQUE/CHECK/FOREIGN KEY violation (Python `sqlite3.IntegrityError`).
pub(crate) fn is_integrity(e: &rusqlite::Error) -> bool {
    matches!(e, rusqlite::Error::SqliteFailure(f, _) if f.code == rusqlite::ErrorCode::ConstraintViolation)
}

/// Read a stored epoch in milliseconds; values below 10**12 are legacy seconds and are scaled up.
pub fn epoch_ms(stamp: i64) -> i64 {
    if 0 < stamp && stamp < 1_000_000_000_000 { stamp * 1000 } else { stamp }
}

pub fn billing_purchase_block(active_tier: Option<&str>, requested_tier: &str) -> Option<&'static str> {
    match active_tier {
        Some(t) if t == requested_tier => Some("pass_active"),
        Some("pro") => None,
        Some("business") => Some("team_active"),
        Some(t) if t == "duo" || requested_tier == "duo" => Some("duo_transition"),
        _ => None,
    }
}

static USERNAME_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[a-zA-Z0-9_.-]{3,32}$").unwrap());

/// Validate and normalize a username to lowercase ASCII.
pub fn normalize_username(username: &str) -> DbResult<String> {
    let cleaned = py_strip(username);
    if !USERNAME_RE.is_match(cleaned) {
        return value_err("Username must be 3-32 characters using only letters, numbers, '_', '-', or '.'");
    }
    Ok(cleaned.to_lowercase())
}

/// Python `str.strip()` (Unicode whitespace).
pub fn py_strip(s: &str) -> &str {
    s.trim_matches(|c: char| c.is_whitespace() || ('\u{1c}'..='\u{1f}').contains(&c))
}

/// scrypt with a random 16-byte salt, stored as `scrypt$16384$8$1$<salt hex>$<digest hex>`.
pub fn hash_password_with_salt(password: &str, salt: &[u8]) -> DbResult<String> {
    let chars = password.chars().count();
    if !(6..=128).contains(&chars) {
        return value_err("Password must be between 6 and 128 characters");
    }
    let digest =
        scrypt_digest(password.as_bytes(), salt, 14, 8, 1, 32).ok_or_else(|| DbError::Runtime("scrypt".into()))?;
    Ok(format!("scrypt$16384$8$1${}${}", hex::encode(salt), hex::encode(digest)))
}

fn scrypt_digest(password: &[u8], salt: &[u8], log_n: u8, r: u32, p: u32, len: usize) -> Option<Vec<u8>> {
    let params = scrypt::Params::new(log_n, r, p).ok()?;
    let mut out = vec![0u8; len];
    scrypt::scrypt(password, salt, &params, &mut out).ok()?;
    Some(out)
}

/// Verify a plaintext password against a stored scrypt digest in constant time.
pub fn verify_password(password: &str, stored_hash: &str) -> bool {
    let parts: Vec<&str> = stored_hash.splitn(6, '$').collect();
    let [algo, n_s, r_s, p_s, salt_hex, digest_hex] = parts[..] else { return false };
    if algo != "scrypt" {
        return false;
    }
    let (Ok(n), Ok(r), Ok(p), Ok(salt), Ok(expected)) =
        (n_s.parse::<u64>(), r_s.parse::<u32>(), p_s.parse::<u32>(), hex::decode(salt_hex), hex::decode(digest_hex))
    else {
        return false;
    };
    if n < 2 || !n.is_power_of_two() || expected.is_empty() {
        return false;
    }
    let Some(actual) = scrypt_digest(password.as_bytes(), &salt, n.trailing_zeros() as u8, r, p, expected.len()) else {
        return false;
    };
    actual.len() == expected.len() && actual.iter().zip(&expected).fold(0u8, |acc, (a, b)| acc | (a ^ b)) == 0
}

/// SHA-256 hex of an opaque session token, as stored and queried.
pub fn hash_session_token(token: &str) -> String {
    hex::encode(Sha256::digest(token.as_bytes()))
}

#[derive(Clone, Debug, PartialEq)]
pub struct AuthUser {
    pub id: i64,
    pub username: String,
    pub display_name: String,
    pub created_at: i64,
    pub email: Option<String>,
    pub auth_provider: String,
    pub display_name_is_custom: bool,
    pub display_name_change_count: i64,
    pub display_name_changed_at: i64,
    pub username_changed_at: i64,
    pub theme: String,
    pub name_frame_color: Option<String>,
}

impl AuthUser {
    pub fn new(id: i64, username: &str, display_name: &str, created_at: i64) -> Self {
        Self {
            id,
            username: username.into(),
            display_name: display_name.into(),
            created_at,
            email: None,
            auth_provider: "password".into(),
            display_name_is_custom: false,
            display_name_change_count: 0,
            display_name_changed_at: 0,
            username_changed_at: 0,
            theme: DEFAULT_THEME.into(),
            name_frame_color: None,
        }
    }

    pub fn display_label(&self) -> String {
        let name = py_strip(&self.display_name);
        if self.display_name_is_custom && !name.is_empty() {
            return name.to_string();
        }
        if self.auth_provider == "google"
            && let Some(first) = name.split_whitespace().next()
            && !first.contains('@')
        {
            return first.to_string();
        }
        format!("@{}", self.username)
    }

    pub fn display_name_changes_remaining(&self) -> i64 {
        (DISPLAY_NAME_FREE_CHANGES - self.display_name_change_count).max(0)
    }

    pub fn display_name_next_change_at(&self) -> Option<i64> {
        (self.display_name_changes_remaining() == 0)
            .then_some(self.display_name_changed_at + DISPLAY_NAME_COOLDOWN_SECONDS)
    }

    pub fn username_next_change_at(&self) -> Option<i64> {
        (self.username_changed_at > 0).then_some(self.username_changed_at + USERNAME_COOLDOWN_SECONDS)
    }
}

/// Python `json.loads(raw)` that rejects NaN/Infinity and anything but an object.
pub fn safe_json_loads(raw: &str) -> Option<serde_json::Map<String, Value>> {
    match serde_json::from_str::<Value>(raw) {
        Ok(Value::Object(m)) => Some(m),
        _ => None,
    }
}

/// `recordedAt` of a history entry as epoch milliseconds (naive times are UTC).
pub fn entry_recorded_ms(entry: &serde_json::Map<String, Value>) -> Option<i64> {
    let raw = entry.get("recordedAt")?.as_str()?;
    let text = py_strip(raw);
    if text.is_empty() {
        return None;
    }
    let text = text.replace('Z', "+00:00");
    let dt = parse_py_isoformat(&text)?;
    Some((py_timestamp(&dt) * 1000.0) as i64)
}

/// Python `aware_datetime.timestamp()`: whole microseconds since the epoch divided by 10**6.
pub fn py_timestamp<Tz: TimeZone>(dt: &DateTime<Tz>) -> f64 {
    let micros = dt.timestamp() * 1_000_000 + i64::from(dt.timestamp_subsec_micros());
    micros as f64 / 1e6
}

/// Python `datetime.fromisoformat` for the common forms (date, date + time, optional fraction and offset);
/// a naive value is taken as UTC.
pub fn parse_py_isoformat(text: &str) -> Option<DateTime<FixedOffset>> {
    if let Ok(dt) = DateTime::parse_from_rfc3339(text) {
        return Some(dt);
    }
    for fmt in ["%Y-%m-%dT%H:%M:%S%.f%:z", "%Y-%m-%d %H:%M:%S%.f%:z", "%Y-%m-%dT%H:%M%:z"] {
        if let Ok(dt) = DateTime::parse_from_str(text, fmt) {
            return Some(dt);
        }
    }
    let utc = FixedOffset::east_opt(0).unwrap();
    for fmt in ["%Y-%m-%dT%H:%M:%S%.f", "%Y-%m-%d %H:%M:%S%.f", "%Y-%m-%dT%H:%M", "%Y-%m-%d %H:%M"] {
        if let Ok(dt) = NaiveDateTime::parse_from_str(text, fmt) {
            return utc.from_local_datetime(&dt).single();
        }
    }
    let d = chrono::NaiveDate::parse_from_str(text, "%Y-%m-%d").ok()?;
    utc.from_local_datetime(&d.and_hms_opt(0, 0, 0)?).single()
}

/// Python `datetime.isoformat()` of an aware UTC time: microseconds only when non-zero.
pub fn py_isoformat_utc(dt: DateTime<chrono::Utc>) -> String {
    if dt.nanosecond() / 1000 == 0 {
        dt.format("%Y-%m-%dT%H:%M:%S+00:00").to_string()
    } else {
        format!("{}.{:06}+00:00", dt.format("%Y-%m-%dT%H:%M:%S"), dt.nanosecond() / 1000)
    }
}
