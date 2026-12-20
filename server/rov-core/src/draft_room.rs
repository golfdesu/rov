//! Pure state machine and contracts for Live Draft Rooms (18-step Global Ban Pick, Bo1–Bo7).
//!
//! Kept free of HTTP, WebSocket, and database code so `rov-core` remains strictly pure.

use std::collections::{BTreeMap, HashSet};

use serde::{Deserialize, Serialize};

use crate::draft_steps::{DRAFT_STEPS, DraftStep};

pub const ROOM_LANES: [&str; 5] = ["DS_Lane", "Jungle", "Mid", "Dragon_Lane", "Roam"];
pub const ROOM_LEAGUES: [&str; 5] = ["GLOBAL", "RPL", "GCS", "AOG", "INTL"];
pub const BAN_TIMER_SECONDS: u16 = 40;
pub const PICK_TIMER_SECONDS: u16 = 60;
pub const MIN_TIMER_SECONDS: u16 = 15;
pub const MAX_TIMER_SECONDS: u16 = 120;
pub const MAX_TEAM_NAME_CHARS: usize = 32;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RoomRole {
    Host,
    Blue,
    Red,
    Spectator,
}

impl RoomRole {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Host => "host",
            Self::Blue => "blue",
            Self::Red => "red",
            Self::Spectator => "spectator",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RoomStatus {
    Lobby,
    Drafting,
    Paused,
    GameComplete,
    SeriesComplete,
}

impl RoomStatus {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Lobby => "lobby",
            Self::Drafting => "drafting",
            Self::Paused => "paused",
            Self::GameComplete => "game_complete",
            Self::SeriesComplete => "series_complete",
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AiMode {
    #[default]
    Off,
    Private,
}

impl AiMode {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::Private => "private",
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TimeoutMode {
    #[default]
    HoverOrPause,
    Tournament,
}

impl TimeoutMode {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::HoverOrPause => "hover_or_pause",
            Self::Tournament => "tournament",
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum TeamId {
    #[default]
    A,
    B,
}

impl TeamId {
    pub const fn flip(self) -> Self {
        match self {
            Self::A => Self::B,
            Self::B => Self::A,
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::A => "A",
            Self::B => "B",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SeatId {
    TeamA,
    TeamB,
    Spectator,
}

impl SeatId {
    pub fn team(self) -> Option<TeamId> {
        match self {
            Self::TeamA => Some(TeamId::A),
            Self::TeamB => Some(TeamId::B),
            Self::Spectator => None,
        }
    }

    pub fn from_team(team: Option<TeamId>) -> Self {
        match team {
            Some(TeamId::A) => Self::TeamA,
            Some(TeamId::B) => Self::TeamB,
            None => Self::Spectator,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SeatHolder {
    pub client_key: String,
    pub display_name: String,
    pub is_owner: bool,
    #[serde(default)]
    pub ephemeral: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct RoomSeats {
    pub team_a: Option<SeatHolder>,
    pub team_b: Option<SeatHolder>,
}

impl RoomSeats {
    pub fn get(&self, team: TeamId) -> Option<&SeatHolder> {
        match team {
            TeamId::A => self.team_a.as_ref(),
            TeamId::B => self.team_b.as_ref(),
        }
    }

    fn get_mut(&mut self, team: TeamId) -> &mut Option<SeatHolder> {
        match team {
            TeamId::A => &mut self.team_a,
            TeamId::B => &mut self.team_b,
        }
    }

    pub fn team_for_key(&self, client_key: &str) -> Option<TeamId> {
        [TeamId::A, TeamId::B].into_iter().find(|&team| self.get(team).is_some_and(|h| h.client_key == client_key))
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SwapRequest {
    pub from_team: TeamId,
    pub requested_at_ms: i64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Actor {
    pub is_owner: bool,
    pub seat: Option<TeamId>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RoomConfig {
    pub best_of: u8,
    pub global_ban: bool,
    pub timer_seconds: Option<u16>,
    pub ai_mode: AiMode,
    pub timeout_mode: TimeoutMode,
    pub team_a_name: String,
    pub team_b_name: String,
    pub blue_side_team: TeamId,
    pub league: String,
}

impl Default for RoomConfig {
    fn default() -> Self {
        Self {
            best_of: 3,
            global_ban: true,
            timer_seconds: Some(45),
            ai_mode: AiMode::Off,
            timeout_mode: TimeoutMode::HoverOrPause,
            team_a_name: "Team A".to_string(),
            team_b_name: "Team B".to_string(),
            blue_side_team: TeamId::A,
            league: "GLOBAL".to_string(),
        }
    }
}

impl RoomConfig {
    /// Validate and normalize room configuration values.
    pub fn validate(&self) -> Result<Self, RoomActionError> {
        if !matches!(self.best_of, 1 | 3 | 5 | 7) {
            return Err(RoomActionError::InvalidConfig("best_of must be 1, 3, 5, or 7"));
        }
        if let Some(sec) = self.timer_seconds
            && !(MIN_TIMER_SECONDS..=MAX_TIMER_SECONDS).contains(&sec)
        {
            return Err(RoomActionError::InvalidConfig("timer_seconds must be between 15 and 120"));
        }
        let team_a = self.team_a_name.trim();
        let team_b = self.team_b_name.trim();
        if team_a.is_empty() || team_a.chars().count() > MAX_TEAM_NAME_CHARS {
            return Err(RoomActionError::InvalidConfig("team_a_name must be 1..=32 characters"));
        }
        if team_b.is_empty() || team_b.chars().count() > MAX_TEAM_NAME_CHARS {
            return Err(RoomActionError::InvalidConfig("team_b_name must be 1..=32 characters"));
        }
        let league = self.league.trim().to_ascii_uppercase();
        if !ROOM_LEAGUES.contains(&league.as_str()) {
            return Err(RoomActionError::InvalidConfig("unsupported league code"));
        }
        Ok(Self {
            best_of: self.best_of,
            global_ban: self.global_ban,
            timer_seconds: self.timer_seconds,
            ai_mode: self.ai_mode,
            timeout_mode: self.timeout_mode,
            team_a_name: team_a.to_string(),
            team_b_name: team_b.to_string(),
            blue_side_team: self.blue_side_team,
            league,
        })
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct GlobalBanPools {
    pub team_a_used: Vec<String>,
    pub team_b_used: Vec<String>,
    pub universal_bans: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RecordedRoomGame {
    pub game_number: u8,
    pub blue_side_team: TeamId,
    pub blue_picks: Vec<String>,
    pub red_picks: Vec<String>,
    pub blue_bans: Vec<String>,
    pub red_bans: Vec<String>,
    pub pick_lanes: BTreeMap<String, String>,
    pub winner_side: Option<String>,
    pub completed_at_ms: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RoomState {
    pub status: RoomStatus,
    pub game_number: u8,
    pub blue_side_team: TeamId,
    pub step_index: usize,
    pub blue_picks: Vec<String>,
    pub red_picks: Vec<String>,
    pub blue_bans: Vec<String>,
    pub red_bans: Vec<String>,
    pub pick_lanes: BTreeMap<String, String>,
    pub blue_hover: Option<String>,
    pub red_hover: Option<String>,
    pub blue_ready: bool,
    pub red_ready: bool,
    pub global_bans: GlobalBanPools,
    pub games: Vec<RecordedRoomGame>,
    pub rev: u64,
    pub turn_deadline_ms: Option<i64>,
    pub paused_remaining_ms: Option<i64>,
    #[serde(default)]
    pub seats: RoomSeats,
    #[serde(default)]
    pub pending_swap: Option<SwapRequest>,
    #[serde(default)]
    pub next_blue_side_team: Option<TeamId>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RoomActionError {
    Forbidden,
    InvalidConfig(&'static str),
    InvalidState(&'static str),
    RevConflict { expected: u64, actual: u64 },
    InvalidHero(String),
    HeroUnavailable(String),
    InvalidLane(String),
    SeatTaken,
    SwapPending,
    NoPendingSwap,
    ConfigLocked,
    PaidRequired(&'static str),
}

impl RoomActionError {
    pub const fn code(&self) -> &'static str {
        match self {
            Self::Forbidden => "forbidden",
            Self::InvalidConfig(_) => "invalid_config",
            Self::InvalidState(_) => "invalid_state",
            Self::RevConflict { .. } => "rev_conflict",
            Self::InvalidHero(_) => "invalid_hero",
            Self::HeroUnavailable(_) => "hero_unavailable",
            Self::InvalidLane(_) => "invalid_lane",
            Self::SeatTaken => "seat_taken",
            Self::SwapPending => "swap_pending",
            Self::NoPendingSwap => "no_pending_swap",
            Self::ConfigLocked => "config_locked",
            Self::PaidRequired(code) => code,
        }
    }

    pub fn message(&self) -> String {
        match self {
            Self::Forbidden => "You do not have permission for this action".to_string(),
            Self::InvalidConfig(msg) => (*msg).to_string(),
            Self::InvalidState(msg) => (*msg).to_string(),
            Self::RevConflict { expected, actual } => {
                format!("Draft state changed (expected rev {expected}, actual rev {actual})")
            }
            Self::InvalidHero(hero) => format!("Unknown hero: {hero}"),
            Self::HeroUnavailable(hero) => format!("Hero is unavailable: {hero}"),
            Self::InvalidLane(lane) => format!("Invalid lane: {lane}"),
            Self::SeatTaken => "This seat is taken".to_string(),
            Self::SwapPending => "A side swap request is already pending".to_string(),
            Self::NoPendingSwap => "No side swap request is pending".to_string(),
            Self::ConfigLocked => "Rules can only change before Game 1 starts".to_string(),
            Self::PaidRequired(_) => "This option requires paid access".to_string(),
        }
    }
}

fn push_unique(list: &mut Vec<String>, hero: &str) {
    if !hero.is_empty() && !list.iter().any(|h| h == hero) {
        list.push(hero.to_string());
    }
}

pub fn step_timer_seconds(cfg: &RoomConfig, step_index: usize) -> Option<u16> {
    cfg.timer_seconds?;
    Some(if DRAFT_STEPS.get(step_index).is_some_and(|s| s.action == 0) {
        BAN_TIMER_SECONDS
    } else {
        PICK_TIMER_SECONDS
    })
}

fn arm_deadline(cfg: &RoomConfig, step_index: usize, now_ms: i64) -> Option<i64> {
    step_timer_seconds(cfg, step_index).map(|s| now_ms.saturating_add(i64::from(s) * 1000))
}

pub fn global_ban_active(cfg: &RoomConfig, game_number: u8) -> bool {
    cfg.global_ban && !(cfg.best_of == 7 && game_number == 7)
}

impl RoomState {
    pub fn new(cfg: &RoomConfig) -> Self {
        Self {
            status: RoomStatus::Lobby,
            game_number: 1,
            blue_side_team: cfg.blue_side_team,
            step_index: 0,
            blue_picks: Vec::new(),
            red_picks: Vec::new(),
            blue_bans: Vec::new(),
            red_bans: Vec::new(),
            pick_lanes: BTreeMap::new(),
            blue_hover: None,
            red_hover: None,
            blue_ready: false,
            red_ready: false,
            global_bans: GlobalBanPools::default(),
            games: Vec::new(),
            rev: 1,
            turn_deadline_ms: None,
            paused_remaining_ms: None,
            seats: RoomSeats::default(),
            pending_swap: None,
            next_blue_side_team: None,
        }
    }

    pub fn current_step(&self) -> Option<DraftStep> {
        DRAFT_STEPS.get(self.step_index).copied()
    }

    /// Returns `RoomRole::Blue` or `RoomRole::Red` while actively drafting.
    pub fn active_side(&self) -> Option<RoomRole> {
        if self.status != RoomStatus::Drafting {
            return None;
        }
        self.current_step().map(|st| if st.side == 0 { RoomRole::Blue } else { RoomRole::Red })
    }

    fn slot_list_mut(&mut self, step: DraftStep) -> &mut Vec<String> {
        match step.list_slot() {
            0 => &mut self.blue_picks,
            1 => &mut self.red_picks,
            2 => &mut self.blue_bans,
            _ => &mut self.red_bans,
        }
    }

    fn acting_team(&self, step: DraftStep) -> TeamId {
        self.team_on_side(step.side)
    }

    pub fn team_on_side(&self, side: u8) -> TeamId {
        if side == 0 { self.blue_side_team } else { self.blue_side_team.flip() }
    }

    pub fn side_of_team(&self, team: TeamId) -> RoomRole {
        if team == self.blue_side_team { RoomRole::Blue } else { RoomRole::Red }
    }

    pub fn controls_side(&self, actor: Actor, side: u8) -> bool {
        let team = self.team_on_side(side);
        actor.seat == Some(team) || (actor.is_owner && self.seats.get(team).is_none())
    }

    fn clear_ready(&mut self, team: TeamId) {
        if team == self.blue_side_team {
            self.blue_ready = false;
        } else {
            self.red_ready = false;
        }
    }

    fn reset_ready_and_swap(&mut self) {
        self.blue_ready = false;
        self.red_ready = false;
        self.pending_swap = None;
    }

    fn vacate_seat(&mut self, team: TeamId) {
        *self.seats.get_mut(team) = None;
        self.clear_ready(team);
        if self.pending_swap.as_ref().is_some_and(|swap| swap.from_team == team) {
            self.pending_swap = None;
        }
    }

    pub fn claim_seat(&mut self, seat: SeatId, holder: SeatHolder) -> Result<(), RoomActionError> {
        let previous = self.seats.team_for_key(&holder.client_key);
        let target = seat.team();
        if let Some(team) = target {
            if self.seats.get(team).is_some_and(|h| h.client_key != holder.client_key) {
                return Err(RoomActionError::SeatTaken);
            }
            if previous.is_some_and(|old| old != team)
                && matches!(self.status, RoomStatus::Drafting | RoomStatus::Paused)
            {
                return Err(RoomActionError::InvalidState("cannot switch teams during a draft"));
            }
        }
        if previous != target {
            if let Some(team) = previous {
                self.vacate_seat(team);
            }
            if let Some(team) = target {
                self.clear_ready(team);
            }
        }
        if let Some(team) = target {
            *self.seats.get_mut(team) = Some(holder);
        }
        Ok(())
    }

    pub fn clear_seat(&mut self, actor: Actor, team: TeamId) -> Result<(), RoomActionError> {
        if !actor.is_owner {
            return Err(RoomActionError::Forbidden);
        }
        self.vacate_seat(team);
        Ok(())
    }

    pub fn release_ephemeral_seats(&mut self, client_key: &str) -> bool {
        if let Some(team) = self.seats.team_for_key(client_key)
            && self.seats.get(team).is_some_and(|h| h.ephemeral)
        {
            self.vacate_seat(team);
            return true;
        }
        false
    }

    pub fn normalize_legacy(&mut self) {
        if self.status == RoomStatus::GameComplete && self.games.len() < usize::from(self.game_number) {
            self.record_current_game(0);
            self.reset_ready_and_swap();
        }
        // Ephemeral connection IDs cannot survive a hub restart.
        for team in [TeamId::A, TeamId::B] {
            if self.seats.get(team).is_some_and(|holder| holder.ephemeral) {
                self.vacate_seat(team);
            }
        }
    }

    pub fn update_config(
        &mut self,
        cfg: &mut RoomConfig,
        actor: Actor,
        new_cfg: RoomConfig,
        is_paid: bool,
    ) -> Result<(), RoomActionError> {
        if !actor.is_owner {
            return Err(RoomActionError::Forbidden);
        }
        if self.status != RoomStatus::Lobby || self.game_number != 1 || self.step_index != 0 {
            return Err(RoomActionError::ConfigLocked);
        }
        let mut new_cfg = new_cfg;
        new_cfg.blue_side_team = cfg.blue_side_team;
        let new_cfg = new_cfg.validate()?;
        if !is_paid && new_cfg.best_of > 3 {
            return Err(RoomActionError::PaidRequired("paid_required_best_of"));
        }
        if !is_paid && new_cfg.ai_mode == AiMode::Private {
            return Err(RoomActionError::PaidRequired("paid_required_private_ai"));
        }
        if *cfg != new_cfg {
            if cfg.global_ban != new_cfg.global_ban || cfg.best_of != new_cfg.best_of {
                self.rebuild_global_bans(&new_cfg);
            }
            *cfg = new_cfg;
            self.reset_ready_and_swap();
        }
        self.rev += 1;
        Ok(())
    }

    fn check_swap_status(&self, cfg: &RoomConfig) -> Result<(), RoomActionError> {
        if (self.status == RoomStatus::Lobby && self.game_number == 1 && self.step_index == 0)
            || (self.status == RoomStatus::GameComplete && !self.series_decided(cfg))
        {
            Ok(())
        } else {
            Err(RoomActionError::InvalidState("cannot swap sides in current status"))
        }
    }

    fn apply_swap(&mut self) {
        if self.status == RoomStatus::Lobby {
            self.blue_side_team = self.blue_side_team.flip();
        } else {
            self.next_blue_side_team = Some(self.next_blue_side_team.unwrap_or(self.blue_side_team).flip());
        }
        self.reset_ready_and_swap();
    }

    pub fn request_swap(&mut self, cfg: &RoomConfig, actor: Actor, now_ms: i64) -> Result<(), RoomActionError> {
        let team = actor.seat.ok_or(RoomActionError::Forbidden)?;
        self.check_swap_status(cfg)?;
        if self.pending_swap.is_some() {
            return Err(RoomActionError::SwapPending);
        }
        if actor.is_owner && self.seats.get(team.flip()).is_none() {
            self.apply_swap();
        } else {
            self.pending_swap = Some(SwapRequest { from_team: team, requested_at_ms: now_ms });
        }
        self.rev += 1;
        Ok(())
    }

    pub fn respond_swap(&mut self, cfg: &RoomConfig, actor: Actor, accept: bool) -> Result<(), RoomActionError> {
        self.check_swap_status(cfg)?;
        let requester = self.pending_swap.as_ref().ok_or(RoomActionError::NoPendingSwap)?.from_team;
        let opponent = requester.flip();
        let approver = if self.seats.get(opponent).is_some() { actor.seat == Some(opponent) } else { actor.is_owner };
        if !(approver || (!accept && actor.seat == Some(requester))) {
            return Err(RoomActionError::Forbidden);
        }
        if accept {
            self.apply_swap();
        } else {
            self.reset_ready_and_swap();
        }
        self.rev += 1;
        Ok(())
    }

    pub fn is_hero_available(&self, cfg: &RoomConfig, step: DraftStep, hero: &str) -> Result<(), RoomActionError> {
        if self.blue_picks.iter().any(|h| h == hero)
            || self.red_picks.iter().any(|h| h == hero)
            || self.blue_bans.iter().any(|h| h == hero)
            || self.red_bans.iter().any(|h| h == hero)
        {
            return Err(RoomActionError::HeroUnavailable(hero.to_string()));
        }
        if global_ban_active(cfg, self.game_number) && step.action == 1 {
            if self.global_bans.universal_bans.iter().any(|h| h == hero) {
                return Err(RoomActionError::HeroUnavailable(hero.to_string()));
            }
            let team_used = match self.acting_team(step) {
                TeamId::A => &self.global_bans.team_a_used,
                TeamId::B => &self.global_bans.team_b_used,
            };
            if team_used.iter().any(|h| h == hero) {
                return Err(RoomActionError::HeroUnavailable(hero.to_string()));
            }
        }
        Ok(())
    }

    pub fn set_ready(
        &mut self,
        cfg: &RoomConfig,
        actor: Actor,
        ready: bool,
        now_ms: i64,
    ) -> Result<(), RoomActionError> {
        let team = actor.seat.ok_or(RoomActionError::Forbidden)?;
        if self.status != RoomStatus::Lobby
            && !(self.status == RoomStatus::GameComplete && self.game_number < cfg.best_of && !self.series_decided(cfg))
        {
            return Err(RoomActionError::InvalidState("cannot ready in current status"));
        }
        if team == self.blue_side_team {
            self.blue_ready = ready;
        } else {
            self.red_ready = ready;
        }
        if self.blue_ready && self.red_ready && self.seats.team_a.is_some() && self.seats.team_b.is_some() {
            if self.status == RoomStatus::Lobby {
                self.begin_draft(cfg, now_ms);
            } else {
                self.advance_game(cfg, now_ms);
            }
        }
        self.rev += 1;
        Ok(())
    }

    fn begin_draft(&mut self, cfg: &RoomConfig, now_ms: i64) {
        self.status = RoomStatus::Drafting;
        self.pending_swap = None;
        self.turn_deadline_ms = arm_deadline(cfg, self.step_index, now_ms);
        self.paused_remaining_ms = None;
    }

    pub fn start_draft(&mut self, cfg: &RoomConfig, actor: Actor, now_ms: i64) -> Result<(), RoomActionError> {
        if !actor.is_owner {
            return Err(RoomActionError::Forbidden);
        }
        if self.status != RoomStatus::Lobby {
            return Err(RoomActionError::InvalidState("draft can only be started from lobby"));
        }
        self.begin_draft(cfg, now_ms);
        self.rev += 1;
        Ok(())
    }

    /// Ephemeral hover preview: does not increment `rev` so previewing never collides with locking.
    pub fn set_hover(
        &mut self,
        cfg: &RoomConfig,
        actor: Actor,
        hero: Option<String>,
        valid_heroes: &HashSet<String>,
    ) -> Result<(), RoomActionError> {
        if !matches!(self.status, RoomStatus::Drafting | RoomStatus::Paused) {
            return Err(RoomActionError::InvalidState("hover is only allowed during draft"));
        }
        let step = self.current_step().ok_or(RoomActionError::InvalidState("draft already finished"))?;
        let target_side = if self.controls_side(actor, step.side) {
            if step.side == 0 { RoomRole::Blue } else { RoomRole::Red }
        } else {
            self.side_of_team(actor.seat.ok_or(RoomActionError::Forbidden)?)
        };
        if let Some(ref h) = hero {
            if !valid_heroes.contains(h) {
                return Err(RoomActionError::InvalidHero(h.clone()));
            }
            // Enforce board uniqueness for every hover, and Global Ban pool rules when hovering the active step.
            let step_side = if step.side == 0 { RoomRole::Blue } else { RoomRole::Red };
            if target_side == step_side {
                self.is_hero_available(cfg, step, h)?;
            } else if self.blue_picks.iter().any(|x| x == h)
                || self.red_picks.iter().any(|x| x == h)
                || self.blue_bans.iter().any(|x| x == h)
                || self.red_bans.iter().any(|x| x == h)
            {
                return Err(RoomActionError::HeroUnavailable(h.clone()));
            }
        }
        match target_side {
            RoomRole::Blue => self.blue_hover = hero,
            RoomRole::Red => self.red_hover = hero,
            RoomRole::Host | RoomRole::Spectator => unreachable!(),
        }
        Ok(())
    }

    pub fn lock_hero(
        &mut self,
        cfg: &RoomConfig,
        actor: Actor,
        hero: &str,
        expected_rev: u64,
        valid_heroes: &HashSet<String>,
        now_ms: i64,
    ) -> Result<(), RoomActionError> {
        if self.status != RoomStatus::Drafting {
            return Err(RoomActionError::InvalidState("cannot lock while not drafting"));
        }
        if expected_rev != self.rev {
            return Err(RoomActionError::RevConflict { expected: expected_rev, actual: self.rev });
        }
        let step = self.current_step().ok_or(RoomActionError::InvalidState("draft already finished"))?;
        if !self.controls_side(actor, step.side) {
            return Err(RoomActionError::Forbidden);
        }
        if !valid_heroes.contains(hero) {
            return Err(RoomActionError::InvalidHero(hero.to_string()));
        }
        self.is_hero_available(cfg, step, hero)?;
        self.commit_step_value(cfg, step, hero.to_string(), now_ms);
        Ok(())
    }

    fn commit_step_value(&mut self, cfg: &RoomConfig, step: DraftStep, hero: String, now_ms: i64) {
        self.slot_list_mut(step).push(hero);
        self.blue_hover = None;
        self.red_hover = None;
        self.step_index += 1;
        self.rev += 1;
        if self.step_index >= DRAFT_STEPS.len() {
            self.record_current_game(now_ms);
            self.rebuild_global_bans(cfg);
            self.reset_ready_and_swap();
            self.status = if self.series_decided(cfg) { RoomStatus::SeriesComplete } else { RoomStatus::GameComplete };
            self.turn_deadline_ms = None;
            self.paused_remaining_ms = None;
        } else {
            self.turn_deadline_ms = arm_deadline(cfg, self.step_index, now_ms);
            self.paused_remaining_ms = None;
        }
    }

    /// Resolve an expired turn timer. Returns `Ok(true)` if the state changed.
    pub fn on_timeout(
        &mut self,
        cfg: &RoomConfig,
        valid_heroes: &[String],
        valid_set: &HashSet<String>,
        now_ms: i64,
        seed: u64,
    ) -> Result<bool, RoomActionError> {
        if self.status != RoomStatus::Drafting {
            return Ok(false);
        }
        let Some(deadline) = self.turn_deadline_ms else {
            return Ok(false);
        };
        if now_ms < deadline {
            return Ok(false);
        }
        let step = self.current_step().ok_or(RoomActionError::InvalidState("draft already finished"))?;
        let hovered = if step.side == 0 { self.blue_hover.clone() } else { self.red_hover.clone() };
        if let Some(hero) = hovered
            && valid_set.contains(&hero)
            && self.is_hero_available(cfg, step, &hero).is_ok()
        {
            self.commit_step_value(cfg, step, hero, now_ms);
            return Ok(true);
        }
        match cfg.timeout_mode {
            TimeoutMode::HoverOrPause => {
                self.status = RoomStatus::Paused;
                self.turn_deadline_ms = None;
                self.paused_remaining_ms = Some(0);
                self.rev += 1;
                Ok(true)
            }
            TimeoutMode::Tournament => {
                if step.action == 0 {
                    // Skipped ban is stored as an empty slot so step counts stay aligned.
                    self.commit_step_value(cfg, step, String::new(), now_ms);
                    Ok(true)
                } else {
                    let candidates: Vec<&String> =
                        valid_heroes.iter().filter(|h| self.is_hero_available(cfg, step, h).is_ok()).collect();
                    let Some(chosen) = candidates.get((seed as usize) % candidates.len().max(1)) else {
                        return Err(RoomActionError::InvalidState("no available heroes left"));
                    };
                    let hero = (*chosen).clone();
                    self.commit_step_value(cfg, step, hero, now_ms);
                    Ok(true)
                }
            }
        }
    }

    pub fn assign_lane(&mut self, actor: Actor, hero: &str, lane: &str) -> Result<(), RoomActionError> {
        if !ROOM_LANES.contains(&lane) {
            return Err(RoomActionError::InvalidLane(lane.to_string()));
        }
        let in_blue = self.blue_picks.iter().any(|h| h == hero);
        let in_red = self.red_picks.iter().any(|h| h == hero);
        if !((in_blue && self.controls_side(actor, 0)) || (in_red && self.controls_side(actor, 1))) {
            return Err(RoomActionError::Forbidden);
        }
        if self.status == RoomStatus::Lobby {
            return Err(RoomActionError::InvalidState("cannot assign lanes in lobby"));
        }
        self.pick_lanes.insert(hero.to_string(), lane.to_string());
        if let Some(game) = self.games.last_mut().filter(|game| game.game_number == self.game_number) {
            game.pick_lanes = self.pick_lanes.clone();
        }
        self.rev += 1;
        Ok(())
    }

    pub fn pause(&mut self, actor: Actor, now_ms: i64) -> Result<(), RoomActionError> {
        if !actor.is_owner && actor.seat.is_none() {
            return Err(RoomActionError::Forbidden);
        }
        if self.status != RoomStatus::Drafting {
            return Err(RoomActionError::InvalidState("can only pause while drafting"));
        }
        self.paused_remaining_ms = self.turn_deadline_ms.map(|d| (d - now_ms).max(0));
        self.turn_deadline_ms = None;
        self.status = RoomStatus::Paused;
        self.rev += 1;
        Ok(())
    }

    pub fn resume(&mut self, cfg: &RoomConfig, actor: Actor, now_ms: i64) -> Result<(), RoomActionError> {
        if !actor.is_owner && actor.seat.is_none() {
            return Err(RoomActionError::Forbidden);
        }
        if self.status != RoomStatus::Paused {
            return Err(RoomActionError::InvalidState("can only resume while paused"));
        }
        let remaining = self.paused_remaining_ms.filter(|&ms| ms > 0);
        self.turn_deadline_ms =
            remaining.map(|ms| now_ms.saturating_add(ms)).or_else(|| arm_deadline(cfg, self.step_index, now_ms));
        self.paused_remaining_ms = None;
        self.status = RoomStatus::Drafting;
        self.rev += 1;
        Ok(())
    }

    pub fn undo(&mut self, cfg: &RoomConfig, actor: Actor, now_ms: i64) -> Result<(), RoomActionError> {
        if !actor.is_owner {
            return Err(RoomActionError::Forbidden);
        }
        if !matches!(
            self.status,
            RoomStatus::Drafting | RoomStatus::Paused | RoomStatus::GameComplete | RoomStatus::SeriesComplete
        ) {
            return Err(RoomActionError::InvalidState("cannot undo in current room status"));
        }
        if self.step_index == 0 {
            return Err(RoomActionError::InvalidState("nothing to undo"));
        }
        if matches!(self.status, RoomStatus::GameComplete | RoomStatus::SeriesComplete) {
            if self.games.last().is_some_and(|game| game.game_number == self.game_number) {
                self.games.pop();
                self.rebuild_global_bans(cfg);
            }
            self.reset_ready_and_swap();
        }
        let prev_step = DRAFT_STEPS[self.step_index - 1];
        if let Some(removed) = self.slot_list_mut(prev_step).pop()
            && prev_step.action == 1
        {
            self.pick_lanes.remove(&removed);
        }
        self.step_index -= 1;
        self.blue_hover = None;
        self.red_hover = None;
        if self.status == RoomStatus::Paused {
            self.paused_remaining_ms = step_timer_seconds(cfg, self.step_index).map(|s| i64::from(s) * 1000);
            self.turn_deadline_ms = None;
        } else {
            self.begin_draft(cfg, now_ms);
        }
        self.rev += 1;
        Ok(())
    }

    fn record_current_game(&mut self, now_ms: i64) {
        self.games.push(RecordedRoomGame {
            game_number: self.game_number,
            blue_side_team: self.blue_side_team,
            blue_picks: self.blue_picks.clone(),
            red_picks: self.red_picks.clone(),
            blue_bans: self.blue_bans.clone(),
            red_bans: self.red_bans.clone(),
            pick_lanes: self.pick_lanes.clone(),
            winner_side: None,
            completed_at_ms: now_ms,
        });
    }

    pub fn rebuild_global_bans(&mut self, cfg: &RoomConfig) {
        self.global_bans.team_a_used.clear();
        self.global_bans.team_b_used.clear();
        for game in &self.games {
            if !global_ban_active(cfg, game.game_number) {
                continue;
            }
            let (blue_pool, red_pool) = match game.blue_side_team {
                TeamId::A => (&mut self.global_bans.team_a_used, &mut self.global_bans.team_b_used),
                TeamId::B => (&mut self.global_bans.team_b_used, &mut self.global_bans.team_a_used),
            };
            for h in &game.blue_picks {
                push_unique(blue_pool, h);
            }
            for h in &game.red_picks {
                push_unique(red_pool, h);
            }
        }
    }

    fn series_decided(&self, cfg: &RoomConfig) -> bool {
        let (wins_a, wins_b) = self.series_score();
        let wins_needed = cfg.best_of / 2 + 1;
        wins_a >= wins_needed || wins_b >= wins_needed || self.games.len() >= usize::from(cfg.best_of)
    }

    pub fn set_winner(
        &mut self,
        cfg: &RoomConfig,
        actor: Actor,
        winner_side: Option<&str>,
    ) -> Result<(), RoomActionError> {
        if !actor.is_owner {
            return Err(RoomActionError::Forbidden);
        }
        if !matches!(self.status, RoomStatus::GameComplete | RoomStatus::SeriesComplete) {
            return Err(RoomActionError::InvalidState("draft is not complete"));
        }
        if winner_side.is_some_and(|side| !matches!(side, "blue" | "red")) {
            return Err(RoomActionError::InvalidState("winner_side must be blue, red, or null"));
        }
        let game = self
            .games
            .last_mut()
            .filter(|g| g.game_number == self.game_number)
            .ok_or(RoomActionError::InvalidState("current game is not recorded"))?;
        game.winner_side = winner_side.map(String::from);
        self.status = if self.series_decided(cfg) { RoomStatus::SeriesComplete } else { RoomStatus::GameComplete };
        if self.status == RoomStatus::SeriesComplete {
            self.reset_ready_and_swap();
        }
        self.rev += 1;
        Ok(())
    }

    pub fn series_score(&self) -> (u8, u8) {
        let mut wins_a = 0u8;
        let mut wins_b = 0u8;
        for g in &self.games {
            let winner_team = match g.winner_side.as_deref() {
                Some("blue") => Some(g.blue_side_team),
                Some("red") => Some(g.blue_side_team.flip()),
                _ => None,
            };
            match winner_team {
                Some(TeamId::A) => wins_a += 1,
                Some(TeamId::B) => wins_b += 1,
                None => {}
            }
        }
        (wins_a, wins_b)
    }

    pub fn force_next_game(
        &mut self,
        cfg: &RoomConfig,
        actor: Actor,
        swap_sides: bool,
        now_ms: i64,
    ) -> Result<(), RoomActionError> {
        if !actor.is_owner {
            return Err(RoomActionError::Forbidden);
        }
        if self.status != RoomStatus::GameComplete || self.game_number >= cfg.best_of || self.series_decided(cfg) {
            return Err(RoomActionError::InvalidState("cannot start next game in current status"));
        }
        if swap_sides {
            self.next_blue_side_team = Some(self.blue_side_team.flip());
        }
        self.advance_game(cfg, now_ms);
        self.rev += 1;
        Ok(())
    }

    fn advance_game(&mut self, cfg: &RoomConfig, now_ms: i64) {
        if let Some(team) = self.next_blue_side_team.take() {
            self.blue_side_team = team;
        }
        self.game_number += 1;
        self.step_index = 0;
        self.blue_picks.clear();
        self.red_picks.clear();
        self.blue_bans.clear();
        self.red_bans.clear();
        self.pick_lanes.clear();
        self.blue_hover = None;
        self.red_hover = None;
        self.reset_ready_and_swap();
        self.begin_draft(cfg, now_ms);
    }
}
