"""Next-ban forecasts, forecast evaluation, ban-unlock heroes and the predict cache key (RoVDraftPredictor mixin)."""

from typing import Literal

import numpy as np

from src.backend.predictor_common import (
    TeamDraft,
)
from src.backend.schemas import (
    DraftStateRequest,
    HeroRecommendation,
)
from src.backend.search.draft_mcts import (
    ModelInput,
    encode_batch,
    run_model,
)

# (side, forecast rank) -> team, policy, win rates, ally picks, enemy picks, unavailable heroes, pinned lanes
PickRows = dict[
    tuple[str, int],
    tuple[TeamDraft, np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray, dict[str, str] | None],
]


class ForecastMixin:
    """Next-ban forecasts, forecast evaluation, ban-unlock heroes and the predict cache key. Mixed into ``RoVDraftPredictor``; uses its tables and model helpers."""

    def _forecast_bans(
        self,
        team: TeamDraft,
        slots: int,
        probs: np.ndarray,
        win_probs: np.ndarray,
        ap_row: np.ndarray,
        ep_row: np.ndarray,
        unavail_row: np.ndarray,
        opp_explicit_lanes: dict[str, str] | None = None,
    ) -> list[HeroRecommendation]:
        """Top `slots` ban targets, blending the policy with pick -> phase-2 ban statistics."""
        p2b_scores, p2b_triggers = self._compute_pick_to_ban_scores(team.picks, unavail_row)
        if p2b_scores.max() > 0:
            p2b_dist = p2b_scores / float(p2b_scores.sum())
            p2b_weight = 0.15 if team.opp_picks else 0.75
            blended_probs = (1.0 - p2b_weight) * probs + p2b_weight * p2b_dist
        else:
            blended_probs = probs

        opp_needed_lanes = self._needed_lanes_for_picks(team.opp_picks, ep_row, explicit_lanes=opp_explicit_lanes)
        filtered_probs = self._apply_lane_filter(blended_probs, opp_needed_lanes)

        sorted_order = np.argsort(filtered_probs)[::-1]
        chosen_set: set[int] = set()
        forecast: list[HeroRecommendation] = []

        def _append_ban_cand(c_idx: int, score_probs: np.ndarray) -> None:
            triggers = p2b_triggers.get(c_idx, list(team.picks[:1]))
            reason: Literal["counter", "combo", "ban_unlock", "protect"] | None = "protect" if triggers else None
            forecast.append(
                self._build_hero_recommendation(
                    rank_idx=len(forecast) + 1,
                    h_idx=c_idx,
                    probs=score_probs,
                    win_probs=win_probs,
                    ap_row=ap_row,
                    ep_row=ep_row,
                    triggered_by=triggers,
                    trigger_reason=reason,
                )
            )
            chosen_set.add(c_idx)

        for cand_idx in sorted_order:
            if filtered_probs[cand_idx] <= 0 or len(forecast) >= slots:
                break
            c_idx = int(cand_idx)
            if opp_needed_lanes and self._lane_key[c_idx] not in opp_needed_lanes:
                continue
            _append_ban_cand(c_idx, filtered_probs)

        # Fallback if opponent's strictly needed lanes are all banned/picked
        if len(forecast) < slots:
            for cand_idx in np.argsort(blended_probs)[::-1]:
                if len(forecast) >= slots or blended_probs[cand_idx] <= 0:
                    break
                c_idx = int(cand_idx)
                if c_idx in chosen_set or unavail_row[c_idx]:
                    continue
                _append_ban_cand(c_idx, blended_probs)
        return forecast

    def _evaluate_with_forecasts(
        self,
        main_input: ModelInput,
        teams: list[TeamDraft],
        global_bans: list[str] | dict[str, list[str]],
        max_slots: int = 2,
        league: str = "GLOBAL",
        series_winning_heroes: list[str] | None = None,
        pick_lanes_by_side: dict[str, dict[str, str]] | None = None,
    ) -> tuple[tuple[np.ndarray, ...], np.ndarray, np.ndarray, dict[str, list[HeroRecommendation]], PickRows]:
        """Runs the main position and every team's pick/ban forecasts in as few batched passes as possible.

        Bans and the first forecast pick of each team only depend on the current board, so they share
        one batch with the main position; each later pick depends on the previous one and gets its own
        batch (shared between teams). Returns (main arrays, main probs, main win probs, forecasts, pick rows); the pick
        rows hold the model output behind each forecast pick so ``_settle_next_picks`` can choose again.
        """
        forecasts: dict[str, list[HeroRecommendation]] = {}
        pick_rows: PickRows = {}
        sim_picks = {t.side: list(t.picks) for t in teams}
        pick_slots = {t.side: self._next_pick_slots(t, max_slots) for t in teams}
        gb_by_side = global_bans if isinstance(global_bans, dict) else {t.side: global_bans for t in teams}
        win_hero_ids = [
            self.hero_to_id[h] for h in set(self.resolve_heroes(series_winning_heroes or [])) if h in self.hero_to_id
        ]

        inputs = [main_input]
        jobs: list[tuple[str, TeamDraft]] = []
        for t in teams:
            forecasts[f"{t.side}_next_bans"] = []
            if self._next_ban_slots(t, max_slots):
                opp_side = "red" if t.side == "blue" else "blue"
                inputs.append(
                    self._next_ban_input(
                        t,
                        gb_by_side.get(opp_side, []),
                        league=league,
                        own_global_bans=gb_by_side.get(t.side, []),
                    )
                )
                jobs.append(("ban", t))
        main_arrays: tuple[np.ndarray, ...] | None = None
        main_probs = main_win = np.empty(0)

        for rank in range(1, max_slots + 1):
            for t in teams:
                if rank == 1:
                    forecasts[f"{t.side}_next_picks"] = []
                if pick_slots[t.side] >= rank:
                    opp_side = "red" if t.side == "blue" else "blue"
                    inputs.append(
                        self._next_pick_input(
                            t,
                            sim_picks[t.side],
                            gb_by_side.get(t.side, []),
                            league=league,
                            opp_global_bans=gb_by_side.get(opp_side, []),
                        )
                    )
                    jobs.append(("pick", t))
            if not inputs:
                break

            arrays = encode_batch(
                inputs,
                len(self.hero_names),
                dual_global_ban=getattr(self, "use_dual_global_ban", False),
            )
            probs, win = run_model(self.inference_model, arrays, self.device)
            ap, ep, unavail = arrays[0], arrays[1], arrays[4]

            offset = 0
            if main_arrays is None:
                main_arrays = tuple(a[:1] for a in arrays)
                main_probs, main_win = probs[0], win[0]
                offset = 1
            for row, (kind, t) in enumerate(jobs, start=offset):
                row_probs = probs[row]
                if win_hero_ids:
                    row_probs = row_probs.copy()
                    for h_id in win_hero_ids:
                        if not unavail[row, h_id]:
                            row_probs[h_id] *= 1.12
                    row_sum = float(row_probs.sum())
                    if row_sum > 0:
                        row_probs = row_probs / row_sum
                opp_side = "red" if t.side == "blue" else "blue"
                side_pick_lanes = (pick_lanes_by_side or {}).get(t.side)
                opp_pick_lanes = (pick_lanes_by_side or {}).get(opp_side)
                if kind == "ban":
                    forecasts[f"{t.side}_next_bans"] = self._forecast_bans(
                        t,
                        self._next_ban_slots(t, max_slots),
                        row_probs,
                        win[row],
                        ap[row],
                        ep[row],
                        unavail[row],
                        opp_explicit_lanes=opp_pick_lanes,
                    )
                else:
                    pick_rows[t.side, rank] = (t, row_probs, win[row], ap[row], ep[row], unavail[row], side_pick_lanes)
                    rec = self._choose_next_pick(
                        t,
                        sim_picks[t.side],
                        rank,
                        row_probs,
                        win[row],
                        ap[row],
                        ep[row],
                        unavail[row],
                        explicit_lanes=side_pick_lanes,
                    )
                    forecasts[f"{t.side}_next_picks"].append(rec)
                    sim_picks[t.side].append(rec.hero_name)
            inputs, jobs = [], []

        assert main_arrays is not None
        return main_arrays, main_probs, main_win, forecasts, pick_rows

    def _settle_next_picks(
        self,
        forecasts: dict[str, list[HeroRecommendation]],
        pick_rows: PickRows,
        first_side: str,
        top_pick: HeroRecommendation | None,
    ) -> None:
        """Make the forecast picks agree with the recommendations and with each other.

        ``top_pick`` (the #1 recommendation, when ``first_side`` is picking now) becomes that side's first
        forecast. A hero forecast for the side that picks first is not forecast for the other side too.
        """
        taken: list[str] = []
        for side in (first_side, "red" if first_side == "blue" else "blue"):
            settled: list[HeroRecommendation] = []
            changed = False
            rank_1_changed = False
            raw_forecasts = forecasts[f"{side}_next_picks"]
            for rank, forecast in enumerate(raw_forecasts, start=1):
                if rank == 1 and side == first_side and top_pick is not None:
                    changed = forecast.hero_name != top_pick.hero_name
                    rank_1_changed = changed
                    forecast = top_pick
                elif changed or forecast.hero_name in taken:
                    changed = True
                    # If rank 1 on this side was replaced, pick_rows[side, rank] reflects the old rank-1 hero;
                    # rebuild from rank 1's vectors with the actual chosen rank-1 hero(es) instead.
                    base_rank = 1 if rank_1_changed else rank
                    team, probs, win_probs, ap_row, ep_row, unavail_row, lanes = pick_rows[side, base_rank]
                    chosen = [rec.hero_name for rec in settled]
                    if rank_1_changed and chosen:
                        ap_row = ap_row.copy()
                        ap_row[[self.hero_to_id[h] for h in chosen]] = 1.0
                    blocked = unavail_row.copy()
                    blocked[[self.hero_to_id[h] for h in (*taken, *chosen)]] = True
                    forecast = self._choose_next_pick(
                        team,
                        [*team.picks, *chosen],
                        rank,
                        np.where(blocked, 0.0, probs),
                        win_probs,
                        ap_row,
                        ep_row,
                        blocked,
                        explicit_lanes=lanes,
                    )
                    if rank == 1:
                        rank_1_changed = forecast.hero_name != raw_forecasts[0].hero_name
                settled.append(forecast)
            forecasts[f"{side}_next_picks"] = settled
            taken += [rec.hero_name for rec in settled]

    def _compute_ban_unlocked_heroes(
        self,
        all_bans: list[str],
        unavail_row: np.ndarray,
        probs: np.ndarray,
        win_probs: np.ndarray,
        ap_row: np.ndarray,
        ep_row: np.ndarray,
        needed_lanes: set[str] | None = None,
        top_n: int = 5,
    ) -> tuple[list[HeroRecommendation], dict[int, list[str]]]:
        """Return top heroes unlocked / made stronger by current bans on the board."""
        ban_scores, ban_triggers = self._compute_ban_unlocked_scores(all_bans, unavail_row)
        if ban_scores.max() <= 0:
            return [], {}

        filtered_ban_scores = (
            self._apply_lane_filter(ban_scores, needed_lanes) if needed_lanes is not None else ban_scores
        )
        if filtered_ban_scores.max() <= 0:
            return [], ban_triggers

        ban_dist = filtered_ban_scores / float(filtered_ban_scores.sum())
        blended_probs = 0.30 * probs + 0.70 * ban_dist
        sorted_indices = np.argsort(filtered_ban_scores)[::-1]
        unlocked: list[HeroRecommendation] = []
        for cand_idx in sorted_indices:
            c_idx = int(cand_idx)
            if filtered_ban_scores[c_idx] <= 0 or len(unlocked) >= top_n:
                break
            if needed_lanes and self._lane_key[c_idx] not in needed_lanes:
                continue
            unlocked.append(
                self._build_hero_recommendation(
                    rank_idx=len(unlocked) + 1,
                    h_idx=c_idx,
                    probs=blended_probs,
                    win_probs=win_probs,
                    ap_row=ap_row,
                    ep_row=ep_row,
                    triggered_by=ban_triggers.get(c_idx, []),
                    trigger_reason="ban_unlock",
                )
            )
        return unlocked, ban_triggers

    @staticmethod
    def _predict_cache_key(req: DraftStateRequest) -> tuple:
        return (
            req.mode,
            req.side,
            req.phase,
            tuple(req.ally_picks),
            tuple(req.enemy_picks),
            tuple(req.ally_bans),
            tuple(req.enemy_bans),
            tuple(req.global_bans),
            tuple(req.blue_global_bans),
            tuple(req.red_global_bans),
            req.top_k,
            req.use_lookahead,
            req.lookahead_depth,
            req.league,
            tuple(req.series_winning_heroes),
            tuple(sorted(req.ally_pick_lanes.items())),
            tuple(sorted(req.enemy_pick_lanes.items())),
            tuple(req.ally_pool),
            tuple(req.enemy_pool),
            req.pool_only,
            req.pool_mode,
            tuple((k, tuple(v)) for k, v in sorted(req.ally_pool_lanes.items())),
            tuple((k, tuple(v)) for k, v in sorted(req.enemy_pool_lanes.items())),
        )
