//! Billing, team, and hero pool request and response schemas.

use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use super::common::*;
use super::history::{ArchivedDraftGameSchema, RecordedDraftGameSchema, TournamentRefSchema};
use crate::extract::{PatchField, Validate, ValidationErrors, de_bounded_vec, de_opt_bounded_vec};

pub use rov_db::{BILLING_PACKAGES, PRICE_SATANG, billing_package};

pub fn price(tier: &str, days: i64) -> Option<i64> {
    rov_db::price_satang(tier, days)
}

fn default_promptpay() -> String {
    "promptpay".into()
}
fn default_personal() -> String {
    "personal".into()
}

// --- Requests ---

#[derive(Debug, Deserialize, ToSchema)]
pub struct CheckoutRequest {
    #[serde(deserialize_with = "de_billing_tier_input")]
    #[schema(value_type = BillingTier, inline)]
    pub tier: String,
    #[schema(inline)]
    pub days: BillingDays,
    pub expected_username: String,
    #[serde(default = "default_promptpay")]
    #[schema(value_type = PaymentMethod, inline)]
    pub payment_method: String,
}

impl Validate for CheckoutRequest {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        errs.check_str("expected_username", &self.expected_username, Some(3), Some(32), None);
        if !PAYMENT_METHODS.contains(&self.payment_method.as_str()) {
            errs.push("literal_error", &["body", "payment_method"], "payment_method must be 'promptpay' or 'card'");
        } else if billing_package(&self.tier, self.days.0, &self.payment_method).is_none() {
            errs.push("value_error", &["body"], "Unsupported tier, duration and payment method combination");
        }
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct PromoClaimRequest {
    pub expected_username: String,
}

impl Validate for PromoClaimRequest {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        errs.check_str("expected_username", &self.expected_username, Some(3), Some(32), None);
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct CancelCheckoutRequest {
    pub expected_username: String,
}

impl Validate for CancelCheckoutRequest {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        errs.check_str("expected_username", &self.expected_username, Some(3), Some(32), None);
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct GiftClaimRequest {
    pub gift_id: i64,
}

impl Validate for GiftClaimRequest {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        errs.check_i64("gift_id", self.gift_id, Some(0), None, Some(SQLITE_MAX_INT));
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct TeamInviteRequest {
    pub username: String,
}

impl Validate for TeamInviteRequest {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        errs.check_str("username", &self.username, Some(3), Some(32), Some("^[a-zA-Z0-9_.-]+$"));
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct TeamGameRequest {
    pub owner_id: i64,
    #[serde(deserialize_with = "de_group_tier_input")]
    #[schema(value_type = GroupTier, inline)]
    pub tier: String,
    pub source_id: String,
    #[serde(default)]
    pub game: Option<RecordedDraftGameSchema>,
}

impl Validate for TeamGameRequest {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        errs.check_i64("owner_id", self.owner_id, Some(0), None, Some(SQLITE_MAX_INT));
        errs.check_str("source_id", &self.source_id, Some(1), Some(128), None);
        if let Some(ref mut game) = self.game {
            if let Err(e) = game.validate() {
                errs.merge_prefix("game", e);
            }
            if game.0.id != self.source_id {
                errs.push("value_error", &["body"], "The game ID must match the source ID");
            }
        }
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct TeamSeriesCopyRequest {
    pub owner_id: i64,
    #[serde(deserialize_with = "de_group_tier_input")]
    #[schema(value_type = GroupTier, inline)]
    pub tier: String,
    #[serde(deserialize_with = "de_bounded_vec::<_, String, 50>")]
    pub source_ids: Vec<String>,
    #[serde(default, deserialize_with = "de_opt_bounded_vec::<_, RecordedDraftGameSchema, 50>")]
    pub games: Option<Vec<RecordedDraftGameSchema>>,
}

impl Validate for TeamSeriesCopyRequest {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        errs.check_i64("owner_id", self.owner_id, Some(0), None, Some(SQLITE_MAX_INT));
        if self.source_ids.is_empty() {
            errs.push("too_short", &["body", "source_ids"], "List should have at least 1 item");
        }
        let mut cleaned = Vec::with_capacity(self.source_ids.len());
        for raw in &self.source_ids {
            let n = raw.chars().count();
            if !(1..=128).contains(&n) {
                errs.push(
                    "value_error",
                    &["body", "source_ids"],
                    "Each source ID must be between 1 and 128 characters",
                );
                break;
            }
            if !cleaned.contains(raw) {
                cleaned.push(raw.clone());
            }
        }
        self.source_ids = cleaned;
        if let Some(ref mut games) = self.games {
            for g in games {
                if let Err(e) = g.validate() {
                    errs.merge_prefix("games", e);
                    break;
                }
            }
        }
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct TeamTournamentAssignment {
    #[schema(required = true)]
    pub tournament: Option<TournamentRefSchema>,
}

impl Validate for TeamTournamentAssignment {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        if let Some(ref mut t) = self.tournament {
            t.validate()?;
        }
        Ok(())
    }
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct TeamTournamentBatchAssignment {
    #[schema(required = true)]
    pub tournament: Option<TournamentRefSchema>,
    #[serde(deserialize_with = "de_bounded_vec::<_, i64, 500>")]
    pub game_ids: Vec<i64>,
}

impl Validate for TeamTournamentBatchAssignment {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        if let Some(ref mut t) = self.tournament
            && let Err(e) = t.validate()
        {
            errs.merge_prefix("tournament", e);
        }
        if self.game_ids.is_empty() {
            errs.push("too_short", &["body", "game_ids"], "List should have at least 1 item");
        }
        if self.game_ids.len() > rov_db::TEAM_HISTORY_LIMIT as usize {
            errs.push("too_long", &["body", "game_ids"], "Too many game IDs");
        }
        for &id in &self.game_ids {
            if id <= 0 {
                errs.push("greater_than", &["body", "game_ids"], "Each game ID must be positive");
                break;
            }
        }
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct TeamHistoryRename {
    #[schema(value_type = TeamRenameTarget, inline)]
    pub target: String,
    #[schema(required = true, min_length = 1, max_length = 64)]
    pub name: Option<String>,
}

impl Validate for TeamHistoryRename {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        if !TEAM_RENAME_TARGETS.contains(&self.target.as_str()) {
            errs.push("literal_error", &["body", "target"], "target must be 'tournament', 'series', or 'game'");
        }
        if let Some(ref mut name) = self.name {
            *name = name.trim().to_string();
            errs.check_str("name", name, Some(1), Some(64), None);
        }
        if self.target != "game" && self.name.is_none() {
            errs.push("value_error", &["body"], "A tournament or series name is required");
        }
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[allow(non_snake_case)]
pub struct HistorySeriesTeams {
    pub teamAName: String,
    pub teamBName: String,
}

impl Validate for HistorySeriesTeams {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        self.teamAName = self.teamAName.trim().to_string();
        self.teamBName = self.teamBName.trim().to_string();
        errs.check_str("teamAName", &self.teamAName, Some(1), Some(64), None);
        errs.check_str("teamBName", &self.teamBName, Some(1), Some(64), None);
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
#[allow(non_snake_case)]
pub struct HistorySeriesEdit {
    #[serde(default)]
    #[schema(value_type = Option<String>)]
    pub seriesTitle: PatchField<String>,
    #[serde(default)]
    #[schema(value_type = Option<String>)]
    pub gameName: PatchField<String>,
    #[serde(default)]
    #[schema(value_type = Option<HistorySeriesTeams>)]
    pub teams: PatchField<HistorySeriesTeams>,
    #[serde(default)]
    #[schema(value_type = Option<TournamentRefSchema>)]
    pub tournament: PatchField<TournamentRefSchema>,
}

impl Validate for HistorySeriesEdit {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        let any_present = self.seriesTitle.is_present()
            || self.gameName.is_present()
            || self.teams.is_present()
            || self.tournament.is_present();
        if !any_present {
            errs.push("value_error", &["body"], "Provide at least one change");
            return Err(errs);
        }
        if self.seriesTitle.is_null() || self.teams.is_null() {
            errs.push("value_error", &["body"], "Series and team names cannot be empty");
        }
        if let PatchField::Value(ref mut title) = self.seriesTitle {
            *title = title.trim().to_string();
            errs.check_str("seriesTitle", title, Some(1), Some(64), None);
        }
        if let PatchField::Value(ref mut name) = self.gameName {
            *name = name.trim().to_string();
            errs.check_str("gameName", name, Some(1), Some(64), None);
        }
        if let PatchField::Value(ref mut teams) = self.teams
            && let Err(e) = teams.validate()
        {
            errs.merge_prefix("teams", e);
        }
        if let PatchField::Value(ref mut tournament) = self.tournament
            && let Err(e) = tournament.validate()
        {
            errs.merge_prefix("tournament", e);
        }
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct HeroPoolUpsertRequest {
    #[serde(default = "default_personal")]
    #[schema(value_type = HistoryScope, inline)]
    pub scope: String,
    #[schema(min_length = 1, max_length = 32)]
    pub team_name: String,
    #[serde(default)]
    pub lanes: IndexMap<String, Vec<String>>,
    #[serde(default)]
    pub create_only: bool,
    #[serde(default)]
    pub pool_id: Option<i64>,
    #[serde(default)]
    pub base_updated_at: Option<i64>,
}

impl Validate for HeroPoolUpsertRequest {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        if !HISTORY_SCOPES.contains(&self.scope.as_str()) {
            errs.push("literal_error", &["body", "scope"], "scope must be 'personal' or 'team'");
        }
        errs.check_str("team_name", &self.team_name, Some(1), Some(32), None);
        for (lane, heroes) in &self.lanes {
            if !rov_core::predictor::tables::LANE_KEYS.contains(&lane.as_str()) {
                errs.push("literal_error", &["body", "lanes"], format!("Invalid lane '{lane}'"));
                break;
            }
            errs.check_str_list("lanes", heroes, None, Some(60), Some(1), Some(64));
        }
        if let Some(id) = self.pool_id {
            errs.check_i64("pool_id", id, Some(0), None, Some(SQLITE_MAX_INT));
        }
        if let Some(base) = self.base_updated_at {
            errs.check_i64("base_updated_at", base, None, Some(0), Some(MAX_EPOCH_MS));
        }
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

// --- OpenAPI response schemas ---

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct BillingPackage {
    #[schema(inline)]
    pub tier: BillingTier,
    #[schema(inline)]
    pub days: BillingDays,
    pub amount: i64,
    #[schema(inline)]
    pub currency: BillingCurrency,
    #[schema(inline)]
    pub payment_method: PaymentMethod,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct BillingOrder {
    #[schema(inline)]
    pub tier: BillingTier,
    #[schema(inline)]
    pub days: BillingDays,
    pub amount: i64,
    #[schema(inline)]
    pub currency: BillingCurrency,
    #[schema(inline)]
    pub payment_method: PaymentMethod,
    pub id: String,
    #[schema(inline)]
    pub status: BillingOrderStatus,
    #[schema(required = true)]
    pub paid_at: Option<i64>,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct BillingPass {
    #[schema(inline)]
    pub tier: BillingTier,
    pub expires_at: i64,
    #[serde(default = "default_true", deserialize_with = "de_sqlite_bool")]
    pub is_owner: bool,
    #[serde(default)]
    #[schema(inline)]
    pub source: Option<PassSource>,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct PassGift {
    pub id: i64,
    #[schema(inline)]
    pub tier: BillingTier,
    pub days: i64,
    pub claim_by: i64,
    #[serde(default)]
    #[schema(inline)]
    pub blocked_reason: Option<GiftBlockedReason>,
    #[serde(default)]
    pub blocked_until: Option<i64>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct BillingSummary {
    pub packages: Vec<BillingPackage>,
    #[schema(required = true)]
    pub active_pass: Option<BillingPass>,
    pub orders: Vec<BillingOrder>,
    pub promo_claimable: bool,
    pub promo_expires_at: Option<i64>,
    pub is_owner_account: bool,
    #[schema(required = true)]
    pub gift: Option<PassGift>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct CheckoutResponse {
    #[schema(required = true)]
    pub url: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct PracticeQuotaConsumeResponse {
    pub used: i64,
    pub limit: Option<i64>,
    pub reset_at: i64,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct TeamAccount {
    pub id: i64,
    pub username: String,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct TeamInvitation {
    pub owner_id: i64,
    pub owner_username: String,
    #[schema(inline)]
    pub tier: GroupTier,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct TeamDetails {
    pub owner_id: i64,
    pub owner_username: String,
    #[schema(inline)]
    pub tier: GroupTier,
    pub expires_at: i64,
    #[serde(deserialize_with = "de_sqlite_bool")]
    pub is_owner: bool,
    pub capacity: i64,
    pub members: Vec<TeamAccount>,
    pub sent: Vec<TeamAccount>,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct TeamOverview {
    #[schema(required = true)]
    pub team: Option<TeamDetails>,
    pub received: Vec<TeamInvitation>,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct TeamGame {
    pub id: i64,
    #[schema(required = true)]
    pub author: Option<String>,
    pub game: ArchivedDraftGameSchema,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct TeamSeriesCopyResponse {
    pub copied: i64,
    pub skipped: i64,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct HeroPoolItem {
    pub id: i64,
    #[schema(inline)]
    pub scope: HistoryScope,
    pub team_name: String,
    pub lanes: IndexMap<String, Vec<String>>,
    pub updated_at: i64,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct HeroPoolOverview {
    pub personal: Vec<HeroPoolItem>,
    pub team: Vec<HeroPoolItem>,
    pub personal_limit: i64,
    pub team_limit: i64,
    #[serde(deserialize_with = "de_sqlite_bool")]
    pub is_paid: bool,
    #[schema(required = true, inline)]
    pub team_tier: Option<GroupTier>,
}
