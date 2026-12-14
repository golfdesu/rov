"""Side-by-side comparison of two candidate picks (POST /draft/compare).

Locks each candidate, then follows DRAFT_STEPS through the opponent's next pick turn and the acting team's reply.
The model runs through ``DraftMinimaxSearch.evaluate_batch``; every simulated step shares one batch between branches.
"""

from __future__ import annotations

import dataclasses
from typing import TYPE_CHECKING, Literal

import numpy as np

from src.backend.predictor_common import LANE_KEYS
from src.backend.schemas_draft_compare import (
    DraftCompareBranch,
    DraftCompareLine,
    DraftComparePoolLeft,
    DraftCompareRequest,
    DraftCompareResponse,
    DraftCompareStep,
)
from src.backend.search.draft_mcts import DRAFT_STEPS, DraftSearchState

if TYPE_CHECKING:
    from src.backend.predictor import RoVDraftPredictor

# Responses searched for the worst case: five for a single pick, three first picks times two partners for a double pick.
SINGLE_PICK_BRANCHES = 5
DOUBLE_PICK_BRANCHES = (3, 2)
# The value head calls the winner right in under 60% of games, so a smaller lead counts as even.
VERDICT_MIN_LEAD_PCT = 3.0
COUNTER_MIN_EDGE = 0.02  # same cut-off as the "counter" badge in /predict
POOL_HEROES_SHOWN = 6
_SIDES = ("blue", "red")

Role = Literal["partner", "response", "ban", "follow_up", "reply"]


class DraftCompareError(ValueError):
    """The board or the chosen heroes cannot be compared; ``code`` is sent to the client."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


@dataclasses.dataclass(frozen=True)
class _Line:
    candidate: int
    state: DraftSearchState
    steps: tuple[tuple[int, Role, int], ...] = ()  # (step_idx, role, hero_id)
    prior: float = 1.0
    win: float = 0.5  # acting team, after the opponent's response

    def heroes(self, *roles: Role) -> list[int]:
        return [hero for _, role, hero in self.steps if role in roles]


@dataclasses.dataclass(frozen=True)
class _TeamPool:
    hero_lanes: dict[str, set[str]]
    lanes_by_id: dict[int, set[str]]
    hero_ids: frozenset[int]


def plan_steps(root_step: int) -> list[tuple[int, Role]]:
    """Steps to simulate after the root pick, with the part each one plays. Empty when no opponent pick is left."""
    root_side = DRAFT_STEPS[root_step][3]
    plan: list[tuple[int, Role]] = []
    answered = replied = False
    last_useful = 0
    for step_idx, _, action, side in DRAFT_STEPS[root_step + 1 :]:
        role: Role
        if action == 0:
            if replied:
                break
            role = "ban"
        elif side != root_side:
            if replied:
                break
            # A ban after the first answer ends the opponent's turn.
            role = "response" if not answered or plan[-1][1] == "response" else "follow_up"
            answered = True
        else:
            role = "reply" if answered else "partner"
            replied = answered
        plan.append((step_idx, role))
        if role in ("response", "reply"):
            last_useful = len(plan)
    return plan[:last_useful]


class DraftComparer:
    def __init__(self, predictor: RoVDraftPredictor, req: DraftCompareRequest):
        self.predictor = predictor
        self.search = predictor.search_engine
        self.root = self._root_state(req)
        self.side = self.root.acting_side
        self.plan = plan_steps(self.root.step_idx)
        self.pool_mode = self._pool_mode(req)
        self.pools = {
            self.side: self._team_pool(req.ally_pool, req.ally_pool_lanes),
            1 - self.side: self._team_pool(req.enemy_pool, req.enemy_pool_lanes),
        }
        ids = predictor.hero_to_id
        self.candidates = [ids[h] for h in self._resolve([req.candidate_a, req.candidate_b])]
        self.overrides = [ids[h] for h in self._resolve(req.opponent_override_picks)]
        self._check_heroes()
        self.needed_cache: dict = {}

    def _resolve(self, names: list[str]) -> list[str]:
        try:
            return self.predictor.resolve_heroes(names)
        except ValueError as exc:
            raise DraftCompareError("unknown_hero") from exc

    def _root_state(self, req: DraftCompareRequest) -> DraftSearchState:
        ids = self.predictor.hero_to_id

        def hero_ids(names: list[str]) -> tuple[int, ...]:
            return tuple(ids[h] for h in dict.fromkeys(self._resolve(names)))

        ally, enemy = hero_ids(req.ally_picks), hero_ids(req.enemy_picks)
        ally_bans, enemy_bans = hero_ids(req.ally_bans), hero_ids(req.enemy_bans)
        ally_lanes = self._pick_lanes(req.ally_pick_lanes, ally)
        enemy_lanes = self._pick_lanes(req.enemy_pick_lanes, enemy)
        is_blue = req.side == "blue"
        blue, red = (ally, enemy) if is_blue else (enemy, ally)
        blue_bans, red_bans = (ally_bans, enemy_bans) if is_blue else (enemy_bans, ally_bans)
        counts = (len(blue), len(red), len(blue_bans), len(red_bans))
        step_idx = self.search.find_matching_step(0 if is_blue else 1, 1, req.phase, *counts)
        done = DRAFT_STEPS[:step_idx]
        expected = [sum(1 for _, _, a, s in done if (a, s) == key) for key in ((1, 0), (1, 1), (0, 0), (0, 1))]
        # Picks must match the step; bans may be missing (a skipped ban) but never ahead of it.
        if list(counts[:2]) != expected[:2] or counts[2] > expected[2] or counts[3] > expected[3]:
            raise DraftCompareError("not_a_pick_turn")
        return DraftSearchState(
            blue_picks=blue,
            red_picks=red,
            blue_bans=blue_bans,
            red_bans=red_bans,
            global_bans=hero_ids(req.global_bans),
            blue_global_bans=hero_ids(req.blue_global_bans),
            red_global_bans=hero_ids(req.red_global_bans),
            series_winning_heroes=hero_ids(req.series_winning_heroes),
            blue_pick_lanes=ally_lanes if is_blue else enemy_lanes,
            red_pick_lanes=enemy_lanes if is_blue else ally_lanes,
            step_idx=step_idx,
            league=req.league,
        )

    def _pick_lanes(self, lanes: dict, picks: tuple[int, ...]) -> tuple[tuple[str, str], ...]:
        names = {self.predictor.hero_names[i] for i in picks}
        self._resolve(list(lanes))
        return tuple(sorted(self.predictor._resolve_pick_lanes(lanes, names).items()))

    @staticmethod
    def _pool_mode(req: DraftCompareRequest) -> str:
        if req.pool_mode is not None:
            return req.pool_mode
        if req.pool_only:
            return "high"
        return "low" if req.ally_pool or req.enemy_pool or req.ally_pool_lanes or req.enemy_pool_lanes else "off"

    def _team_pool(self, heroes: list[str], lanes: dict) -> _TeamPool:
        names = self._resolve(heroes)
        for lane_heroes in lanes.values():
            names += self._resolve(lane_heroes)
        hero_lanes = self.predictor._resolve_pool_hero_lanes(lanes)
        if self.pool_mode == "off":
            return _TeamPool({}, {}, frozenset())
        ids = self.predictor.hero_to_id
        return _TeamPool(hero_lanes, {ids[h]: ln for h, ln in hero_lanes.items()}, frozenset(ids[h] for h in names))

    def _check_heroes(self) -> None:
        unavailable = self.root.get_unavailable_set()
        if len(set(self.candidates)) != 2 or unavailable.intersection(self.candidates):
            raise DraftCompareError("illegal_candidate")
        if not self.overrides:
            return
        enemy_steps = [step for step, role in self.plan if role in ("response", "follow_up")]
        if len(self.overrides) > len(enemy_steps):
            raise DraftCompareError("too_many_opponent_picks")
        opponent_view = dataclasses.replace(self.root, step_idx=enemy_steps[0])
        blocked = opponent_view.get_unavailable_set() | set(self.candidates)
        if len(set(self.overrides)) != len(self.overrides) or blocked.intersection(self.overrides):
            raise DraftCompareError("illegal_opponent_pick")

    # ------------------------------------------------------------------
    # Simulation
    # ------------------------------------------------------------------

    def _team(self, state: DraftSearchState, side: int) -> tuple[list[str], dict[str, str]]:
        picks = state.blue_picks if side == 0 else state.red_picks
        lanes = state.blue_pick_lanes if side == 0 else state.red_pick_lanes
        return [self.predictor.hero_names[i] for i in picks], dict(lanes)

    def _lanes(self, state: DraftSearchState, side: int, extra: int | None = None) -> dict[str, str]:
        """Lane of each pick; a hero without an entry has no free lane left."""
        names, explicit = self._team(state, side)
        if extra is not None:
            names = [*names, self.predictor.hero_names[extra]]
        return self.predictor._solve_flex_lanes(names, explicit, pool_hero_lanes=self.pools[side].hero_lanes)

    def _prefer_pool(self, probs: np.ndarray, side: int) -> np.ndarray:
        """Hero Pool influence as in /predict: "high" keeps to the pool, "low" mixes it in."""
        pool_ids = [i for i in self.pools[side].hero_ids if probs[i] > 0]
        if not pool_ids:
            return probs
        pool = np.zeros_like(probs)
        if self.pool_mode == "high":
            pool[pool_ids] = probs[pool_ids]
            return pool / pool.sum()
        pool[pool_ids] = probs[pool_ids] ** 0.35
        return 0.75 * probs / probs.sum() + 0.25 * pool / pool.sum()

    def _options(self, state: DraftSearchState, raw: np.ndarray, count: int) -> list[tuple[int, float]]:
        """The ``count`` most likely legal actions; picks must also fit a lane the team still needs."""
        side = state.acting_side
        pool = self.pools[side]
        probs, _ = self.search._filtered_action_dist(
            state,
            raw,
            1,
            root_side=side,
            pool_hero_lanes=pool.hero_lanes,
            pool_lanes_by_id=pool.lanes_by_id,
            needed_cache=self.needed_cache,
        )
        probs = probs.copy()
        blocked = state.get_unavailable_set() | set(self.overrides)
        probs[list(blocked)] = 0.0
        if float(probs.sum()) <= 0:
            return []
        is_pick = state.action_type == 1
        by_rank = [int(i) for i in np.argsort(-probs, kind="stable") if probs[i] > 0]
        if not is_pick:
            return [(i, float(probs[i])) for i in by_rank[:count]]

        # A team whose picks already clash cannot gain from the lane rule, so it only compares against itself.
        filled = len(self._lanes(state, side))

        def fitting(ids: list[int]) -> list[int]:
            out: list[int] = []
            for hero in ids:
                if len(self._lanes(state, side, hero)) > filled:
                    out.append(hero)
                    if len(out) == count:
                        break
            return out

        pooled = self._prefer_pool(probs, side)
        chosen = fitting([int(i) for i in np.argsort(-pooled, kind="stable") if pooled[i] > 0])
        # A strict pool may have no hero left for the open lanes.
        return [(i, float(pooled[i])) for i in chosen] or [(i, float(probs[i])) for i in (fitting(by_rank) or by_rank)]

    def _advance(self, lines: list[_Line], step: int, role: Role, width: int, forced: int | None) -> list[_Line]:
        """Play one step on every line, with ``width`` alternatives each."""
        probs, wins = self.search.evaluate_batch([line.state for line in lines])
        out: list[_Line] = []
        for row, line in enumerate(lines):
            options = [(forced, 1.0)] if forced is not None else self._options(line.state, probs[row], width)[:width]
            for hero, prior in options:
                win = 1.0 - float(wins[row, hero]) if role == "response" else line.win
                out.append(
                    _Line(
                        line.candidate,
                        line.state.transition(hero),
                        (*line.steps, (step, role, hero)),
                        line.prior * prior if role == "response" else line.prior,
                        win,
                    )
                )
        return out

    @staticmethod
    def _likely_and_threat(lines: list[_Line], candidate: int) -> tuple[_Line, _Line | None]:
        """The most likely response and the worst one. R1+R2 in either order is one response."""
        unique: dict[frozenset[int], _Line] = {}
        for line in lines:
            if line.candidate != candidate:
                continue
            key = frozenset(line.heroes("response"))
            if key not in unique or line.prior > unique[key].prior:
                unique[key] = line
        likely = max(unique.values(), key=lambda line: line.prior)
        threat = min(unique.values(), key=lambda line: line.win)
        return likely, threat if threat.win < likely.win else None

    def run(self) -> list[tuple[_Line, _Line | None]]:
        lines = [_Line(i, self.root.transition(hero)) for i, hero in enumerate(self.candidates)]
        if not self.plan:
            _, wins = self.search.evaluate_batch([self.root])
            return [
                (dataclasses.replace(line, win=float(wins[0, hero])), None)
                for line, hero in zip(lines, self.candidates, strict=True)
            ]
        forced = list(self.overrides)
        response_steps = [step for step, role in self.plan if role == "response"]
        widths = DOUBLE_PICK_BRANCHES if len(response_steps) == 2 else (SINGLE_PICK_BRANCHES,)
        answered: list[tuple[_Line, _Line | None]] = []
        for step, role in self.plan:
            hero = forced.pop(0) if forced and role in ("response", "follow_up") else None
            width = widths[response_steps.index(step)] if role == "response" else 1
            next_lines = self._advance(lines, step, role, width, hero)
            if {line.candidate for line in next_lines} != {0, 1}:
                if not answered:
                    raise DraftCompareError("no_legal_response")
                break  # no hero left for a later step: keep the response found so far
            lines = next_lines
            if step == response_steps[-1]:
                answered = [self._likely_and_threat(lines, i) for i in (0, 1)]
                lines = [line for pair in answered for line in pair if line is not None]
        # Later steps kept the order and number of lines, so each response finds its continuation by its picks.
        final = {(line.candidate, tuple(line.heroes("response"))): line for line in lines}

        def finished(line: _Line | None) -> _Line | None:
            return line and final.get((line.candidate, tuple(line.heroes("response"))), line)

        return [(finished(likely) or likely, finished(threat)) for likely, threat in answered]

    # ------------------------------------------------------------------
    # Response
    # ------------------------------------------------------------------

    def _line_out(self, line: _Line) -> DraftCompareLine:
        names = self.predictor.hero_names
        lanes = self._lanes(line.state, 0) | self._lanes(line.state, 1)
        return DraftCompareLine(
            win_rate_pct=round(line.win * 100.0, 1),
            steps=[
                DraftCompareStep(
                    step_idx=step,
                    side=_SIDES[DRAFT_STEPS[step][3]],
                    role=role,
                    hero_name=names[hero],
                    lane=None if role == "ban" else lanes.get(names[hero]),
                )
                for step, role, hero in line.steps
            ],
        )

    def _pool_left(self, hero: int, lane: str | None, pool_lanes: dict) -> DraftComparePoolLeft | None:
        """Global Ban: what this team still has for the lane next game once the hero is used."""
        pool = self._resolve(pool_lanes.get(lane) or []) if lane else []
        if not pool:
            return None
        root = self.root
        own_picks, own_bans = (
            (root.blue_picks, root.blue_global_bans) if self.side == 0 else (root.red_picks, root.red_global_bans)
        )
        used = {hero, *own_picks, *own_bans, *root.global_bans}
        left = [name for name in dict.fromkeys(pool) if self.predictor.hero_to_id[name] not in used]
        return DraftComparePoolLeft(count=len(left), heroes=left[:POOL_HEROES_SHOWN])

    def branch(self, index: int, likely: _Line, threat: _Line | None, pool_lanes: dict) -> DraftCompareBranch:
        hero, other = self.candidates[index], self.candidates[1 - index]
        name = self.predictor.hero_names[hero]
        lanes = self._lanes(self.root, self.side, hero)
        enemy: tuple[Role, ...] = ("response", "follow_up")
        if other in likely.heroes("partner", "reply"):
            status = "kept"
        elif other in likely.heroes(*enemy):
            status = "taken"
        elif threat is not None and other in threat.heroes(*enemy):
            status = "at_risk"
        else:
            status = "open"
        seen = dict.fromkeys([*likely.heroes(*enemy), *(threat.heroes(*enemy) if threat else [])])
        edges = sorted(((float(self.predictor._counter_mat[e, hero]), e) for e in seen), reverse=True)
        return DraftCompareBranch(
            hero_name=name,
            lane=lanes.get(name),
            open_lanes=[lane for lane in LANE_KEYS if lane not in lanes.values()],
            likely=self._line_out(likely),
            threat=self._line_out(threat) if threat else None,
            other_candidate=status,
            countered_by=[self.predictor.hero_names[e] for edge, e in edges if edge >= COUNTER_MIN_EDGE][:2],
            pool_left=self._pool_left(hero, lanes.get(name), pool_lanes),
        )


def compare_picks(predictor: RoVDraftPredictor, req: DraftCompareRequest) -> DraftCompareResponse:
    """Compare two candidate picks; raises DraftCompareError for a board or hero that cannot be compared."""
    comparer = DraftComparer(predictor, req)
    a, b = (
        comparer.branch(i, likely, threat, req.ally_pool_lanes) for i, (likely, threat) in enumerate(comparer.run())
    )
    likely_delta = round(a.likely.win_rate_pct - b.likely.win_rate_pct, 1)
    threat_delta = round((a.threat or a.likely).win_rate_pct - (b.threat or b.likely).win_rate_pct, 1)
    if min(likely_delta, threat_delta) >= VERDICT_MIN_LEAD_PCT:
        verdict = "a"
    elif max(likely_delta, threat_delta) <= -VERDICT_MIN_LEAD_PCT:
        verdict = "b"
    else:
        verdict = "even"
    return DraftCompareResponse(
        side=req.side,
        candidate_a=a,
        candidate_b=b,
        verdict=verdict,
        likely_delta_pct=likely_delta,
        threat_delta_pct=threat_delta,
        opponent_slots=min(2, sum(1 for _, role in comparer.plan if role in ("response", "follow_up"))),
    )
