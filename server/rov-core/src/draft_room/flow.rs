//! Game flow for Live Draft Rooms: ready-up, the start countdown, next games, and series restarts.

use super::{Actor, RoomActionError, RoomConfig, RoomState, RoomStatus, arm_deadline};

/// Countdown shown to every client before the first turn of each game.
pub const START_COUNTDOWN_MS: i64 = 5_000;

impl RoomState {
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
                self.begin_draft_with_countdown(cfg, now_ms);
            } else {
                self.advance_game(cfg, now_ms);
            }
        }
        self.rev += 1;
        Ok(())
    }

    /// Resume drafting at the current step without a countdown (used by undo).
    pub(super) fn begin_draft(&mut self, cfg: &RoomConfig, now_ms: i64) {
        self.status = RoomStatus::Drafting;
        self.pending_swap = None;
        self.countdown_until_ms = None;
        self.turn_deadline_ms = arm_deadline(cfg, self.step_index, now_ms);
        self.paused_remaining_ms = None;
    }

    /// Start a game: every client shows the countdown, and the first turn timer starts when it ends.
    fn begin_draft_with_countdown(&mut self, cfg: &RoomConfig, now_ms: i64) {
        let starts_at = now_ms.saturating_add(START_COUNTDOWN_MS);
        self.begin_draft(cfg, starts_at);
        self.countdown_until_ms = Some(starts_at);
    }

    /// True while the start countdown is still running.
    pub fn countdown_active(&self, now_ms: i64) -> bool {
        self.countdown_until_ms.is_some_and(|until| now_ms < until)
    }

    pub fn start_draft(&mut self, cfg: &RoomConfig, actor: Actor, now_ms: i64) -> Result<(), RoomActionError> {
        if !actor.is_owner {
            return Err(RoomActionError::Forbidden);
        }
        if self.status != RoomStatus::Lobby {
            return Err(RoomActionError::InvalidState("draft can only be started from lobby"));
        }
        self.begin_draft_with_countdown(cfg, now_ms);
        self.rev += 1;
        Ok(())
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
        self.begin_draft_with_countdown(cfg, now_ms);
    }

    /// Owner-only rematch after a finished series: back to the Game 1 lobby with the same seats and rules.
    pub fn restart_series(&mut self, cfg: &RoomConfig, actor: Actor) -> Result<(), RoomActionError> {
        if !actor.is_owner {
            return Err(RoomActionError::Forbidden);
        }
        if self.status != RoomStatus::SeriesComplete {
            return Err(RoomActionError::InvalidState("series is not complete"));
        }
        let seats = std::mem::take(&mut self.seats);
        let rev = self.rev;
        *self = RoomState::new(cfg);
        self.seats = seats;
        self.rev = rev + 1;
        Ok(())
    }
}
