"""Next pick/ban slot inputs, lane resolution, flex-lane assignment and lane quotas (RoVDraftPredictor mixin)."""

import math

import numpy as np

from src.backend.predictor_common import (
    _LANE_INDEX,
    ALL_LANE_KEYS,
    EMERGING_FLEX_WEIGHT,
    FLEX_MIN_LANE_PROB,
    LANE_KEYS,
    STANDARD_FLEX_LANE_PROB,
    TeamDraft,
)
from src.backend.schemas import (
    DraftStateRequest,
    HeroRecommendation,
)
from src.backend.search.draft_mcts import (
    ModelInput,
)


class LaneForecastMixin:
    """Next pick/ban slot inputs, lane resolution, flex-lane assignment and lane quotas. Mixed into ``RoVDraftPredictor``; uses its tables and model helpers."""

    # ------------------------------------------------------------------
    # Next-pick / next-ban forecasts for both teams
    # ------------------------------------------------------------------

    @staticmethod
    def _next_pick_slots(team: TeamDraft, max_slots: int) -> int:
        """Picks to forecast; starts once the team has acted (Ban 1) and stops at 5 picks."""
        if len(team.picks) >= 5 or (not team.picks and not team.bans):
            return 0
        return min(max_slots, 5 - len(team.picks))

    @staticmethod
    def _next_ban_slots(team: TeamDraft, max_slots: int) -> int:
        """Bans to forecast; needs at least one pick to reason from and stops at 4 bans."""
        if not team.picks or len(team.bans) >= 4:
            return 0
        return min(max_slots, 4 - len(team.bans))

    def _next_pick_input(
        self,
        team: TeamDraft,
        sim_picks: list[str],
        global_bans: list[str],
        league: str = "GLOBAL",
        opp_global_bans: list[str] | None = None,
    ) -> ModelInput:
        return self._model_input(
            sim_picks,
            team.opp_picks,
            team.bans,
            team.opp_bans,
            global_bans,
            is_pick=True,
            is_red=team.side == "red",
            phase=1 if len(sim_picks) < 3 else 2,
            league=league,
            ally_global_bans=global_bans,
            enemy_global_bans=opp_global_bans,
        )

    def _next_ban_input(
        self,
        team: TeamDraft,
        global_bans: list[str],
        league: str = "GLOBAL",
        own_global_bans: list[str] | None = None,
    ) -> ModelInput:
        return self._model_input(
            team.picks,
            team.opp_picks,
            team.bans,
            team.opp_bans,
            global_bans,
            is_pick=False,
            is_red=team.side == "red",
            phase=1 if len(team.bans) < 2 else 2,
            league=league,
            ally_global_bans=own_global_bans,
            enemy_global_bans=global_bans,
        )

    def _resolve_pick_lanes(self, raw_lanes: dict[str, str], valid_picks: set[str]) -> dict[str, str]:
        """Resolve hero keys in a manual pick-lane map, enforcing <=1 hero per lane on the team."""
        resolved: dict[str, str] = {}
        used_lanes: set[str] = set()
        for raw_hero, lane in (raw_lanes or {}).items():
            if lane not in ALL_LANE_KEYS or lane in used_lanes:
                continue
            matches = self.resolve_heroes([raw_hero])
            if matches and matches[0] in valid_picks and matches[0] not in resolved:
                resolved[matches[0]] = lane
                used_lanes.add(lane)
        return resolved

    def _resolve_pool_hero_lanes(self, raw_pool_lanes: dict[str, list[str]] | None) -> dict[str, set[str]]:
        """Map canonical hero name -> set of lane keys assigned in the team's Hero Pool."""
        out: dict[str, set[str]] = {}
        for lane, raw_heroes in (raw_pool_lanes or {}).items():
            if lane not in ALL_LANE_KEYS or not raw_heroes:
                continue
            for hero in self.resolve_heroes(raw_heroes):
                out.setdefault(hero, set()).add(lane)
        return out

    def _solve_flex_lanes(
        self,
        picks: list[str],
        explicit_lanes: dict[str, str] | None = None,
        pool_hero_lanes: dict[str, set[str]] | None = None,
    ) -> dict[str, str]:
        """Assign picked heroes to distinct lanes: most lanes covered, then most Hero Pool lanes kept, then log-probability."""
        explicit = explicit_lanes or {}
        fixed = {h: explicit[h] for h in picks if h in explicit and explicit[h] in ALL_LANE_KEYS}
        covered = set(fixed.values())
        auto_picks = [h for h in picks if h not in explicit]
        if not auto_picks or len(covered) >= len(LANE_KEYS):
            return fixed

        lane_probs = self._lane_probs
        options_per_hero: list[list[tuple[str, float, bool]]] = []
        for h in auto_picks:
            hid = self.hero_to_id[h]
            primary = self._lane_key[hid]
            pool_lanes = (pool_hero_lanes or {}).get(h)
            cands: list[tuple[str, float, bool]] = []
            for lane_idx, lane_key in enumerate(LANE_KEYS):
                if lane_key in covered:
                    continue
                prob = float(lane_probs[hid, lane_idx])
                in_pool_lane = bool(pool_lanes and lane_key in pool_lanes)
                if in_pool_lane or lane_key == primary or prob >= FLEX_MIN_LANE_PROB:
                    eff_prob = max(prob, 0.35 if in_pool_lane else 1e-4)
                    score = math.log(eff_prob) + (0.5 if in_pool_lane else 0.0) + (1e-3 if lane_key == primary else 0.0)
                    cands.append((lane_key, score, in_pool_lane))
            cands.sort(key=lambda item: item[1], reverse=True)
            options_per_hero.append(cands)

        best_key: tuple[int, int, float] = (-1, -1, float("-inf"))
        best_lanes: dict[str, str] = {}
        used: dict[str, str] = {}  # lane -> hero

        def dfs(idx: int, cur_count: int, pool_count: int, cur_score: float) -> None:
            nonlocal best_key, best_lanes
            if idx == len(options_per_hero):
                key = (cur_count, pool_count, cur_score)
                if key > best_key:
                    best_key = key
                    best_lanes = {hero: lane for lane, hero in used.items()}
                return
            if cur_count + (len(options_per_hero) - idx) < best_key[0]:
                return
            took_any = False
            for lane_key, score, in_pool_lane in options_per_hero[idx]:
                if lane_key in used:
                    continue
                took_any = True
                used[lane_key] = auto_picks[idx]
                dfs(idx + 1, cur_count + 1, pool_count + in_pool_lane, cur_score + score)
                del used[lane_key]
            if not took_any or len(options_per_hero) > len(LANE_KEYS) - len(covered):
                dfs(idx + 1, cur_count, pool_count, cur_score)

        dfs(0, 0, 0, 0.0)
        return fixed | best_lanes

    def _assign_pick_lanes(
        self,
        picks: list[str],
        explicit_lanes: dict[str, str] | None = None,
        pool_hero_lanes: dict[str, set[str]] | None = None,
    ) -> dict[str, str]:
        """Lane shown for each pick: the one its recommendation named when it was picked.

        Follows the pick order, so a hero keeps its lane unless the team's missing lanes say otherwise or a later
        pick only fits if someone moves. Heroes that fit no free lane are left out. Must use
        the same order as ``matchingHeroLane`` in the UI, which names the lane on the recommendation card.
        """
        explicit = explicit_lanes or {}
        lanes = {h: explicit[h] for h in picks if h in explicit}
        placed = list(lanes)
        for hero in picks:
            if hero in explicit:
                continue
            solved = self._solve_flex_lanes(placed, explicit, pool_hero_lanes)
            if len(lanes) != len(solved) or set(lanes.values()) != set(solved.values()):
                lanes = solved
            placed.append(hero)
            pool_lanes = (pool_hero_lanes or {}).get(hero)
            options = (
                [lane for lane in LANE_KEYS if lane in pool_lanes]
                if pool_lanes
                else self._flex_lanes[self.hero_to_id[hero]]
            )
            lane = next((lane for lane in options if lane not in lanes.values()), None)
            if lane is not None:
                lanes = {**lanes, hero: lane}
            else:
                moved = self._solve_flex_lanes(placed, explicit, pool_hero_lanes)
                if len(moved) > len(lanes):
                    lanes = moved
        return {h: lanes[h] for h in picks if h in lanes}

    def saved_game_lanes(self, picks: list[str], pick_lanes: dict[str, str]) -> dict[str, str]:
        """Lane per pick of one team in a saved game, as the board shows it. Keys are the names as saved.

        Old saves can hold empty slots or heroes that no longer exist; those are left out.
        """
        names: dict[str, str] = {}
        for raw in picks:
            try:
                resolved = self.resolve_heroes([raw])
            except ValueError:
                continue
            if resolved:
                names.setdefault(resolved[0], raw)
        explicit = {hero: pick_lanes[raw] for hero, raw in names.items() if raw in pick_lanes}
        lanes = self._assign_pick_lanes(list(names), explicit)
        return {raw: lanes.get(hero) or self.draft_primary_lane(hero) for hero, raw in names.items()}

    def _side_pick_lanes(
        self,
        req: DraftStateRequest,
        ally_picks: list[str],
        enemy_picks: list[str],
        ally_pick_lanes: dict[str, str],
        enemy_pick_lanes: dict[str, str],
    ) -> dict[str, dict[str, str]]:
        """``blue_pick_lanes`` and ``red_pick_lanes`` of a /predict response."""
        ally = self._assign_pick_lanes(ally_picks, ally_pick_lanes, self._resolve_pool_hero_lanes(req.ally_pool_lanes))
        enemy = self._assign_pick_lanes(
            enemy_picks, enemy_pick_lanes, self._resolve_pool_hero_lanes(req.enemy_pool_lanes)
        )
        blue, red = (ally, enemy) if req.side == "blue" else (enemy, ally)
        return {"blue_pick_lanes": blue, "red_pick_lanes": red}

    def _needed_lanes_for_picks(
        self,
        picks: list[str],
        pick_vec_row: np.ndarray | None = None,
        explicit_lanes: dict[str, str] | None = None,
        pool_hero_lanes: dict[str, set[str]] | None = None,
    ) -> set[str]:
        """Return the set of lane keys still needed by a team given flex, Hero Pool, and manual lane coverage."""
        if not picks:
            return set(ALL_LANE_KEYS)
        explicit = explicit_lanes or {}
        has_pool_override = bool(pool_hero_lanes and any(h in pool_hero_lanes for h in picks))
        covered_lanes = set(self._solve_flex_lanes(picks, explicit, pool_hero_lanes=pool_hero_lanes).values())
        if explicit or has_pool_override or pick_vec_row is None:
            lane_cov = np.zeros(len(LANE_KEYS), dtype=np.float32)
            lane_probs = self._lane_probs
            for h in picks:
                if h in explicit and explicit[h] in _LANE_INDEX:
                    lane_cov[_LANE_INDEX[explicit[h]]] += 1.0
                elif pool_hero_lanes and h in pool_hero_lanes:
                    valid_pool_lanes = [lk for lk in pool_hero_lanes[h] if lk in _LANE_INDEX]
                    share = 1.0 / len(valid_pool_lanes) if valid_pool_lanes else 0.0
                    for lk in valid_pool_lanes:
                        lane_cov[_LANE_INDEX[lk]] += share
                else:
                    lane_cov += lane_probs[self.hero_to_id[h]]
        else:
            lane_cov = pick_vec_row @ self._lane_probs
        open_lanes = {LANE_KEYS[i] for i in range(5) if lane_cov[i] < 0.65}
        needed = open_lanes - covered_lanes
        remaining_slots = max(0, len(ALL_LANE_KEYS) - len(picks))
        unfilled = set(ALL_LANE_KEYS - covered_lanes)
        if len(needed) < min(remaining_slots, len(unfilled)):
            needed = unfilled
        return needed

    def _apply_lane_filter(
        self,
        probs: np.ndarray,
        needed_lanes: set[str],
        penalty: float = 0.05,
        pool_lanes_by_id: dict[int, set[str]] | None = None,
        supported_pick_flex: np.ndarray | None = None,
    ) -> np.ndarray:
        """Down-weight heroes outside `needed_lanes` while allowing empirical pro flex picks."""
        if not needed_lanes or len(needed_lanes) >= len(ALL_LANE_KEYS):
            return probs
        mask_map = getattr(self, "_lane_hero_mask", None)
        if mask_map is not None:
            primary_keep = np.zeros(len(self._lane_key), dtype=np.bool_)
            for lk in needed_lanes:
                mask = mask_map.get(lk)
                if mask is not None:
                    primary_keep |= mask
        else:
            primary_keep = np.array([lk in needed_lanes for lk in self._lane_key], dtype=np.bool_)

        weights = np.where(primary_keep, 1.0, penalty).astype(np.float32)
        lane_probs = getattr(self, "_lane_probs", None)
        needed_lane_indices = [_LANE_INDEX[lk] for lk in needed_lanes if lk in _LANE_INDEX]
        if lane_probs is not None and needed_lane_indices:
            max_flex_prob = np.asarray(lane_probs, dtype=np.float32)[:, needed_lane_indices].max(axis=1)
            emerging = max_flex_prob >= STANDARD_FLEX_LANE_PROB
            if supported_pick_flex is not None:
                emerging |= supported_pick_flex
            emerging &= ~primary_keep
            weights = np.where(emerging, EMERGING_FLEX_WEIGHT, weights)

        if pool_lanes_by_id:
            for idx, p_lanes in pool_lanes_by_id.items():
                weights[idx] = 1.0 if (p_lanes & needed_lanes) else penalty

        filtered = probs * weights
        total = float(filtered.sum())
        if total > 0:
            filtered = filtered / total * float(probs.sum())
        return filtered

    def _ensure_lane_quota(
        self,
        top_indices: list[int],
        avail_sorted: list[int],
        top_k: int,
        min_per_lane: int = 5,
    ) -> list[int]:
        """Guarantee at least `min_per_lane` candidates per lane when `top_k >= 25` without evicting scarce lanes."""
        if top_k < min_per_lane * len(ALL_LANE_KEYS):
            return top_indices

        selected_set = set(top_indices)
        lane_counts: dict[str, int] = dict.fromkeys(ALL_LANE_KEYS, 0)
        for i in top_indices:
            lk = self._lane_key[i]
            lane_counts[lk] = lane_counts.get(lk, 0) + 1

        lane_extras: list[int] = []
        for lk in LANE_KEYS:  # a fixed order, unlike the ALL_LANE_KEYS set, which differs per process
            needed_count = min_per_lane - lane_counts.get(lk, 0)
            if needed_count > 0:
                for cand_i in avail_sorted:
                    if cand_i not in selected_set and self._lane_key[cand_i] == lk:
                        lane_extras.append(cand_i)
                        selected_set.add(cand_i)
                        lane_counts[lk] = lane_counts.get(lk, 0) + 1
                        needed_count -= 1
                        if needed_count <= 0:
                            break

        if not lane_extras:
            return top_indices

        to_evict = max(0, len(top_indices) + len(lane_extras) - top_k)
        if to_evict > 0:
            evicted_positions: set[int] = set()
            for pos in range(len(top_indices) - 1, -1, -1):
                if to_evict <= 0:
                    break
                lk = self._lane_key[top_indices[pos]]
                if lane_counts.get(lk, 0) > min_per_lane:
                    evicted_positions.add(pos)
                    lane_counts[lk] -= 1
                    to_evict -= 1
            top_indices = [idx for pos, idx in enumerate(top_indices) if pos not in evicted_positions]

        combined = top_indices + lane_extras
        if len(combined) > top_k:
            overflow = len(combined) - top_k
            top_indices = top_indices[:-overflow] if overflow < len(top_indices) else []
            combined = top_indices + lane_extras
        return combined[:top_k]

    def _choose_next_pick(
        self,
        team: TeamDraft,
        sim_picks: list[str],
        rank: int,
        probs: np.ndarray,
        win_probs: np.ndarray,
        ap_row: np.ndarray,
        ep_row: np.ndarray,
        unavail_row: np.ndarray,
        explicit_lanes: dict[str, str] | None = None,
    ) -> HeroRecommendation:
        """Picks the likeliest hero that fills a still-open lane, anchored on the SOTA GNN-Transformer policy."""
        ban_scores, ban_triggers = self._compute_ban_unlocked_scores(team.bans, unavail_row)
        max_ban_score = float(ban_scores.max())
        top_ban_idx = int(np.argmax(ban_scores)) if max_ban_score > 0 else -1
        is_targeted_combo = (
            max_ban_score >= 30.0
            and len(sim_picks) == 0
            and not team.opp_picks
            and len(ban_triggers.get(top_ban_idx, [])) >= 2
        )
        if is_targeted_combo:
            sharpened = np.power(ban_scores / max_ban_score, 2.5)
            ban_dist = sharpened / float(sharpened.sum())
            blended_probs = 0.25 * probs + 0.75 * ban_dist
        else:
            blended_probs = probs

        needed_lanes = self._needed_lanes_for_picks(sim_picks, ap_row, explicit_lanes=explicit_lanes)
        blended_probs = self._apply_lane_filter(blended_probs, needed_lanes)

        sorted_indices = np.argsort(blended_probs)[::-1]
        avail_indices = np.flatnonzero(~unavail_row)
        chosen_idx = (
            int(sorted_indices[0])
            if not unavail_row[sorted_indices[0]]
            else (int(avail_indices[0]) if len(avail_indices) else 0)
        )
        for cand_idx in sorted_indices:
            if unavail_row[cand_idx] or blended_probs[cand_idx] <= 0:
                break
            if not needed_lanes or self._lane_key[cand_idx] in needed_lanes:
                chosen_idx = int(cand_idx)
                break

        triggers, reason = self._find_pick_triggers_and_reason(chosen_idx, sim_picks, team.opp_picks, ban_triggers)

        return self._build_hero_recommendation(
            rank_idx=rank,
            h_idx=chosen_idx,
            probs=blended_probs,
            win_probs=win_probs,
            ap_row=ap_row,
            ep_row=ep_row,
            triggered_by=triggers,
            trigger_reason=reason,
        )
