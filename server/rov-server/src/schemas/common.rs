//! Shared schema constants, literal enum OpenAPI wrappers, and deserialization helpers.

use serde::{Deserialize, Deserializer, Serialize, de};
use serde_json::json;
use utoipa::ToSchema;
use utoipa::openapi::RefOr;
use utoipa::openapi::schema::{ObjectBuilder, Schema, SchemaType, Type};

pub use rov_core::predictor::tables::canon_hero_key;
pub use rov_db::MAX_EPOCH_MS;

pub const SQLITE_MAX_INT: i64 = i64::MAX;

/// Single-series Global Ban limits enforced consistently across editor, import, and prediction.
pub const MAX_TEAM_GLOBAL_BANS: usize = 30;
pub const MAX_UNIVERSAL_GLOBAL_BANS: usize = 20;
pub const MAX_EFFECTIVE_GLOBAL_BANS: usize = 40;

pub const LEAGUES: [&str; 7] = ["RPL", "AOG", "GCS", "INTL", "APL", "AIC", "GLOBAL"];
pub const PRO_POOLS_LEAGUES: [&str; 4] = ["RPL", "AOG", "GCS", "INTL"];
pub const PRO_POOLS_ATTRIBUTIONS: [&str; 4] = ["verified", "inferred", "shared_lane", "unknown"];
pub const BILLING_TIERS: [&str; 3] = ["pro", "duo", "business"];
pub const GROUP_TIERS: [&str; 2] = ["duo", "business"];
pub const BILLING_CURRENCIES: [&str; 2] = ["thb", "usd"];
pub const PAYMENT_METHODS: [&str; 2] = ["promptpay", "card"];
pub const BILLING_ORDER_STATUSES: [&str; 3] = ["pending", "paid", "closed"];
pub const PASS_SOURCES: [&str; 5] = ["paid", "promo_free", "gift", "team_member", "manual"];
pub const GIFT_BLOCKED_REASONS: [&str; 4] =
    ["group_member", "duo_transition", "higher_tier_active", "paid_pass_active"];
pub const DELETED_GAME_STATUSES: [&str; 3] = ["ready", "pass_required", "number_taken"];
pub const HISTORY_SCOPES: [&str; 2] = ["personal", "team"];
pub const DUEL_VERDICTS: [&str; 3] = ["ahead", "even", "behind"];
pub const RANKED_VERDICTS: [&str; 3] = ["advantage", "even", "disadvantage"];
pub const SIDE_TEAMS: [&str; 2] = ["A", "B"];
pub const DRAFT_SIDES: [&str; 2] = ["blue", "red"];
pub const DRAFT_MODES: [&str; 2] = ["pick", "ban"];
pub const SURVEY_CHOICES: [&str; 2] = ["willing", "not_willing"];
pub const INBOX_CATEGORIES: [&str; 4] = ["update", "direct", "billing", "promo"];
pub const AUTH_PROVIDERS: [&str; 3] = ["password", "google", "discord"];
pub const TIER_COLORS: [&str; 7] = ["gold", "amber", "sky", "emerald", "violet", "rose", "slate"];
pub const RANKED_POOL_MODES: [&str; 3] = ["off", "boost", "only"];
pub const DRAFT_POOL_MODES: [&str; 3] = ["off", "low", "high"];
pub const ROOM_STATUSES: [&str; 5] = ["lobby", "drafting", "paused", "game_complete", "series_complete"];
pub const ROOM_AI_MODES: [&str; 2] = ["off", "private"];
pub const ROOM_TIMEOUT_MODES: [&str; 2] = ["hover_or_pause", "tournament"];
pub const RANKED_REASON_CODES: [&str; 12] = [
    "safe_first",
    "comfort_pool",
    "counter_enemy",
    "survives_lane",
    "anti_phys_burst",
    "anti_cc",
    "combo_ally",
    "comp_magic",
    "comp_physical",
    "comp_frontline",
    "anti_threat",
    "fits_position",
];
pub const TRIGGER_REASONS: [&str; 4] = ["counter", "combo", "ban_unlock", "protect"];
pub const PREDICT_QUOTA_SCOPES: [&str; 2] = ["week", "day"];
pub const GAME_PLAN_ARCHETYPES: [&str; 5] = ["wombo_combo", "dive_mobility", "poke_siege", "hyper_sustain", "balanced"];
pub const GAME_PLAN_ALERT_KINDS: [&str; 5] = ["anti_heal", "cleanse", "suppress", "physical_defense", "magic_defense"];
pub const GAME_PLAN_COMBO_KINDS: [&str; 4] = ["chain_control", "follow_up", "protect_carry", "coordinate"];
pub const GAME_PLAN_LANE_EDGES: [&str; 4] = ["strong", "weak", "even", "unassigned"];
pub const GAME_PLAN_MACRO_KINDS: [&str; 4] = ["mid_prio", "river_control", "jungle_invade", "first_objective"];
pub const GAME_PLAN_LATE_MACRO_KINDS: [&str; 3] = ["split_push", "objective_setup", "global_pressure"];
pub const GAME_PLAN_MACRO_STATUSES: [&str; 3] = ["advantage", "caution", "even"];
pub const GAME_PLAN_TEMPO_PHASES: [&str; 3] = ["early", "mid", "late"];
pub const GAME_PLAN_TEMPO_ADVANTAGES: [&str; 3] = ["ally", "enemy", "even"];
pub const GAME_PLAN_LOCKS: [&str; 2] = ["sign_in", "quota"];
pub const DEVICE_TYPES: [&str; 2] = ["mobile", "desktop"];
pub const TRACKED_PAGES: [&str; 10] =
    ["draft", "practice", "rank", "tier", "meta", "counter", "room", "analytics", "plans", "profile"];
pub const TEAM_RENAME_TARGETS: [&str; 3] = ["tournament", "series", "game"];

/// Build a JSON Schema string enum from a static slice (single source of truth).
pub fn str_enum_schema(values: &[&str]) -> RefOr<Schema> {
    RefOr::T(Schema::Object(
        ObjectBuilder::new()
            .schema_type(SchemaType::Type(Type::String))
            .enum_values(Some(values.iter().copied()))
            .build(),
    ))
}

/// Build a JSON Schema integer enum from a static slice.
pub fn int_enum_schema(values: &[i64]) -> RefOr<Schema> {
    RefOr::T(Schema::Object(
        ObjectBuilder::new()
            .schema_type(SchemaType::Type(Type::Integer))
            .enum_values(Some(values.iter().map(|v| json!(*v))))
            .build(),
    ))
}

/// Generate a transparent string newtype backed by a canonical static slice for both validation and OpenAPI.
macro_rules! define_str_enum {
    ($name:ident, $values:expr) => {
        #[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize)]
        #[serde(transparent)]
        pub struct $name(pub String);

        impl<'de> Deserialize<'de> for $name {
            fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
                let s = String::deserialize(deserializer)?;
                if $values.contains(&s.as_str()) {
                    Ok($name(s))
                } else {
                    Err(de::Error::custom(format!("invalid value '{s}'")))
                }
            }
        }

        impl utoipa::__dev::ComposeSchema for $name {
            fn compose(_: Vec<RefOr<Schema>>) -> RefOr<Schema> {
                str_enum_schema($values)
            }
        }

        impl ToSchema for $name {}
    };
}

define_str_enum!(LaneKey, &rov_core::predictor::tables::LANE_KEYS);
define_str_enum!(TierCode, &rov_core::seo::TIERS);
define_str_enum!(ReasonCode, rov_core::matchup_reasons::REASON_CODE_STRINGS);
define_str_enum!(LeagueCode, &LEAGUES);
define_str_enum!(ProPoolsLeague, &PRO_POOLS_LEAGUES);
define_str_enum!(ProPoolsAttribution, &PRO_POOLS_ATTRIBUTIONS);
define_str_enum!(BillingTier, &BILLING_TIERS);
define_str_enum!(GroupTier, &GROUP_TIERS);
define_str_enum!(BillingCurrency, &BILLING_CURRENCIES);
define_str_enum!(PaymentMethod, &PAYMENT_METHODS);
define_str_enum!(BillingOrderStatus, &BILLING_ORDER_STATUSES);
define_str_enum!(PassSource, &PASS_SOURCES);
define_str_enum!(GiftBlockedReason, &GIFT_BLOCKED_REASONS);
define_str_enum!(DeletedGameStatus, &DELETED_GAME_STATUSES);
define_str_enum!(HistoryScope, &HISTORY_SCOPES);
define_str_enum!(DuelVerdict, &DUEL_VERDICTS);
define_str_enum!(RankedVerdict, &RANKED_VERDICTS);
define_str_enum!(SideTeam, &SIDE_TEAMS);
define_str_enum!(DraftSide, &DRAFT_SIDES);
define_str_enum!(DraftMode, &DRAFT_MODES);
define_str_enum!(SurveyChoice, &SURVEY_CHOICES);
define_str_enum!(InboxCategory, &INBOX_CATEGORIES);
define_str_enum!(AuthProvider, &AUTH_PROVIDERS);
define_str_enum!(ThemeName, &rov_db::VALID_THEMES);
define_str_enum!(TierColor, &TIER_COLORS);
define_str_enum!(RankedPoolMode, &RANKED_POOL_MODES);
define_str_enum!(DraftPoolMode, &DRAFT_POOL_MODES);
define_str_enum!(RoomStatusEnum, &ROOM_STATUSES);
define_str_enum!(RoomAiMode, &ROOM_AI_MODES);
define_str_enum!(RoomTimeoutMode, &ROOM_TIMEOUT_MODES);
define_str_enum!(RoomLeague, &rov_core::draft_room::ROOM_LEAGUES);
define_str_enum!(RankedReasonCode, &RANKED_REASON_CODES);
define_str_enum!(TriggerReason, &TRIGGER_REASONS);
define_str_enum!(PredictQuotaScope, &PREDICT_QUOTA_SCOPES);
define_str_enum!(GamePlanArchetype, &GAME_PLAN_ARCHETYPES);
define_str_enum!(GamePlanAlertKind, &GAME_PLAN_ALERT_KINDS);
define_str_enum!(GamePlanComboKind, &GAME_PLAN_COMBO_KINDS);
define_str_enum!(GamePlanLaneEdge, &GAME_PLAN_LANE_EDGES);
define_str_enum!(GamePlanMacroKind, &GAME_PLAN_MACRO_KINDS);
define_str_enum!(GamePlanLateMacroKind, &GAME_PLAN_LATE_MACRO_KINDS);
define_str_enum!(GamePlanMacroStatus, &GAME_PLAN_MACRO_STATUSES);
define_str_enum!(GamePlanTempoPhase, &GAME_PLAN_TEMPO_PHASES);
define_str_enum!(GamePlanTempoAdvantage, &GAME_PLAN_TEMPO_ADVANTAGES);
define_str_enum!(GamePlanLock, &GAME_PLAN_LOCKS);
define_str_enum!(AdminNotifKind, &rov_db::ADMIN_NOTIFICATION_KINDS);
define_str_enum!(AdminNotifSection, &rov_db::ADMIN_NOTIFICATION_SECTIONS);
define_str_enum!(AnnouncementTone, &rov_db::ANNOUNCEMENT_TONES);
define_str_enum!(AnnouncementAudience, &rov_db::ANNOUNCEMENT_AUDIENCES);
define_str_enum!(DeviceType, &DEVICE_TYPES);
define_str_enum!(TrackedPage, &TRACKED_PAGES);
define_str_enum!(TeamRenameTarget, &TEAM_RENAME_TARGETS);
define_str_enum!(EngineKind, &["sota"]);

/// Billing duration literal (`7 | 30 | 90`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(transparent)]
pub struct BillingDays(pub i64);

impl<'de> Deserialize<'de> for BillingDays {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let n = i64::deserialize(deserializer)?;
        if matches!(n, 7 | 30 | 90) {
            Ok(BillingDays(n))
        } else {
            Err(de::Error::custom(format!("invalid billing days {n}")))
        }
    }
}

impl utoipa::__dev::ComposeSchema for BillingDays {
    fn compose(_: Vec<RefOr<Schema>>) -> RefOr<Schema> {
        int_enum_schema(&[7, 30, 90])
    }
}

impl ToSchema for BillingDays {}

/// Best-of literal (`1 | 3 | 5 | 7`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(transparent)]
pub struct BestOfCount(pub u8);

impl<'de> Deserialize<'de> for BestOfCount {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let n = u8::deserialize(deserializer)?;
        if matches!(n, 1 | 3 | 5 | 7) {
            Ok(BestOfCount(n))
        } else {
            Err(de::Error::custom(format!("invalid best_of {n}")))
        }
    }
}

impl utoipa::__dev::ComposeSchema for BestOfCount {
    fn compose(_: Vec<RefOr<Schema>>) -> RefOr<Schema> {
        int_enum_schema(&[1, 3, 5, 7])
    }
}

impl ToSchema for BestOfCount {}

/// Accept canonical `pro | duo | business` plus the temporary `team_pro` input alias (until 2027-01-01).
pub fn de_billing_tier_input<'de, D: Deserializer<'de>>(deserializer: D) -> Result<String, D::Error> {
    let raw = String::deserialize(deserializer)?;
    let norm = rov_db::normalize_tier(&raw);
    if BILLING_TIERS.contains(&norm) {
        Ok(norm.to_string())
    } else {
        Err(de::Error::custom(format!("invalid tier '{raw}'")))
    }
}

/// Accept canonical `duo | business` plus the temporary `team_pro` input alias (until 2027-01-01).
pub fn de_group_tier_input<'de, D: Deserializer<'de>>(deserializer: D) -> Result<String, D::Error> {
    let raw = String::deserialize(deserializer)?;
    let norm = rov_db::normalize_tier(&raw);
    if GROUP_TIERS.contains(&norm) {
        Ok(norm.to_string())
    } else {
        Err(de::Error::custom(format!("invalid group tier '{raw}'")))
    }
}

pub fn default_true() -> bool {
    true
}

/// Deserialize a boolean returned by SQLite (either JSON `bool` or `0`/`1` integer).
pub fn de_sqlite_bool<'de, D: Deserializer<'de>>(deserializer: D) -> Result<bool, D::Error> {
    match serde_json::Value::deserialize(deserializer)? {
        serde_json::Value::Bool(b) => Ok(b),
        serde_json::Value::Number(n) if n.as_i64().is_some() => Ok(n.as_i64() != Some(0)),
        other => Err(de::Error::custom(format!("expected bool or 0/1 integer, got {other}"))),
    }
}
