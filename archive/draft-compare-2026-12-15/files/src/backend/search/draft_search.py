"""Archived draft search state and batch evaluator for the two-pick Draft Comparison.

Moved here on 2026-12-15 when the lookahead search was removed from
`src/backend/search/draft_mcts.py`. Code is verbatim from commit `1eb17d4`;
only the minimax search methods were left out, because Draft Comparison uses
`evaluate_batch` alone. To restore, copy this file to `src/backend/search/draft_search.py`
(see the README in this folder).
"""

from __future__ import annotations

import dataclasses
from typing import TYPE_CHECKING

import numpy as np

from src.backend.league_utils import get_league_vector
from src.backend.search.draft_mcts import DRAFT_STEPS, ModelInput, encode_batch, run_model

if TYPE_CHECKING:
    from src.backend.predictor import RoVDraftPredictor



@dataclasses.dataclass(frozen=True)
class DraftSearchState:
    """Immutable state representation of an in-progress draft."""

    blue_picks: tuple[int, ...] = ()
    red_picks: tuple[int, ...] = ()
    blue_bans: tuple[int, ...] = ()
    red_bans: tuple[int, ...] = ()
    global_bans: tuple[int, ...] = ()
    blue_global_bans: tuple[int, ...] = ()
    red_global_bans: tuple[int, ...] = ()
    series_winning_heroes: tuple[int, ...] = ()
    blue_pick_lanes: tuple[tuple[str, str], ...] = ()
    red_pick_lanes: tuple[tuple[str, str], ...] = ()
    step_idx: int = 0
    league: str = "GLOBAL"

    @property
    def is_terminal(self) -> bool:
        return self.step_idx >= len(DRAFT_STEPS)

    @property
    def is_last_step(self) -> bool:
        return self.step_idx >= len(DRAFT_STEPS) - 1

    @property
    def current_step_info(self) -> tuple[int, int, int, int]:
        if self.is_terminal:
            return (len(DRAFT_STEPS), 2, 1, 1)
        return DRAFT_STEPS[self.step_idx]

    @property
    def phase(self) -> int:
        return self.current_step_info[1]

    @property
    def action_type(self) -> int:
        return self.current_step_info[2]

    @property
    def acting_side(self) -> int:
        return self.current_step_info[3]

    def get_unavailable_set(self) -> set[int]:
        base = (
            set(self.blue_picks)
            | set(self.red_picks)
            | set(self.blue_bans)
            | set(self.red_bans)
            | set(self.global_bans)
        )
        if self.action_type == 0:  # BAN
            # When banning, unavailable heroes are those the opponent cannot pick anyway
            opp_gb = set(self.red_global_bans) if self.acting_side == 0 else set(self.blue_global_bans)
            return base | opp_gb
        # PICK
        # When picking, unavailable heroes are those the acting team cannot pick
        own_gb = set(self.blue_global_bans) if self.acting_side == 0 else set(self.red_global_bans)
        return base | own_gb

    def transition(self, hero_idx: int) -> DraftSearchState:
        """Return the successor state after taking action hero_idx."""
        if self.is_terminal:
            raise ValueError(f"Cannot transition from terminal draft step {self.step_idx}")

        b_p, r_p = list(self.blue_picks), list(self.red_picks)
        b_b, r_b = list(self.blue_bans), list(self.red_bans)

        _, _, action_type, side = DRAFT_STEPS[self.step_idx]

        if side == 0:  # Blue
            if action_type == 1:
                b_p.append(hero_idx)
            else:
                b_b.append(hero_idx)
        else:  # Red
            if action_type == 1:
                r_p.append(hero_idx)
            else:
                r_b.append(hero_idx)

        return DraftSearchState(
            blue_picks=tuple(b_p),
            red_picks=tuple(r_p),
            blue_bans=tuple(b_b),
            red_bans=tuple(r_b),
            global_bans=self.global_bans,
            blue_global_bans=self.blue_global_bans,
            red_global_bans=self.red_global_bans,
            series_winning_heroes=self.series_winning_heroes,
            blue_pick_lanes=self.blue_pick_lanes,
            red_pick_lanes=self.red_pick_lanes,
            step_idx=self.step_idx + 1,
            league=self.league,
        )


class DraftMinimaxSearch:
    """Adversarial Minimax Lookahead Search Engine using Policy and Value heads."""

    def __init__(self, predictor: RoVDraftPredictor):
        self.predictor = predictor
        self.model = predictor.inference_model if hasattr(predictor, "inference_model") else predictor.model
        self.device = predictor.device
        self.num_heroes = len(predictor.hero_names)

    def _to_model_input(self, s: DraftSearchState) -> ModelInput:
        if s.acting_side == 0:  # Blue acting
            ally_picks, enemy_picks, ally_bans, enemy_bans = s.blue_picks, s.red_picks, s.blue_bans, s.red_bans
            own_gb, opp_gb = s.blue_global_bans, s.red_global_bans
        else:  # Red acting
            ally_picks, enemy_picks, ally_bans, enemy_bans = s.red_picks, s.blue_picks, s.red_bans, s.blue_bans
            own_gb, opp_gb = s.red_global_bans, s.blue_global_bans
        side_gb = opp_gb if s.action_type == 0 else own_gb
        effective_gb = tuple(dict.fromkeys([*s.global_bans, *side_gb]))
        ally_gb = tuple(dict.fromkeys([*s.global_bans, *own_gb]))
        enemy_gb = tuple(dict.fromkeys([*s.global_bans, *opp_gb]))
        model_step = min(s.step_idx, 17)
        meta = (
            model_step / 17.0,
            float(s.phase == 2),
            float(s.action_type == 1),
            float(s.acting_side == 1),
            1.0,
            len(ally_picks) / 5.0,
            len(enemy_picks) / 5.0,
            *get_league_vector(s.league),
        )
        return ModelInput(
            ally_picks,
            enemy_picks,
            ally_bans,
            enemy_bans,
            effective_gb,
            meta,
            s.action_type,
            s.phase,
            ally_global_bans=ally_gb,
            enemy_global_bans=enemy_gb,
        )

    def evaluate_batch(self, states: list[DraftSearchState]) -> tuple[np.ndarray, np.ndarray]:
        """Evaluate a batch of draft states through the neural network.

        Returns:
            policy_probs: (batch_size, num_heroes) probabilities from Policy Head
            win_probs: (batch_size, num_heroes) acting team win rates from Value Head
        """
        if not states:
            return np.empty(0, dtype=np.float32), np.empty(0, dtype=np.float32)

        dual_gb = bool(getattr(self.model, "use_dual_global_ban", False))
        arrays = encode_batch([self._to_model_input(s) for s in states], self.num_heroes, dual_global_ban=dual_gb)
        return run_model(self.model, arrays, self.device)
