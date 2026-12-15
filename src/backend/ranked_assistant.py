"""Order-independent Ranked recommendations from pro draft evidence and hero kits."""

import csv
import json
import threading
from itertools import permutations
from pathlib import Path

import numpy as np

from src.backend.config import config
from src.backend.game_plan import _hero_facts, _lookup_lane_matchup, _macro_knowledge
from src.backend.predictor import FLEX_MIN_LANE_PROB, LANE_KEYS, RoVDraftPredictor
from src.backend.schemas import (
    LaneKey,
    RankedCounterItem,
    RankedEnemyMatchup,
    RankedPowerCurve,
    RankedPredictRequest,
    RankedPredictResponse,
    RankedReason,
    RankedRecommendation,
    RankedStageVerdict,
)
from src.backend.search.draft_mcts import encode_batch, run_model
from src.backend.seo_data import HERO_REWORKS, _match_date

_LANE_ASSIGNMENTS = tuple(np.array(list(permutations(range(5), size))) for size in range(1, 6))
_PRO_COORD_HEROES = frozenset({"Rouie", "Zip"})
_COUNTER_SCALE = 0.12
_STAGE_EDGE_THRESHOLD = 10.0
# Score bonus for comfort picks in "boost" mode (scores span roughly 0.2-0.9).
_COMFORT_BOOST = 0.15


def _stage_verdict(margin: float) -> RankedStageVerdict:
    if margin >= _STAGE_EDGE_THRESHOLD:
        return "advantage"
    if margin <= -_STAGE_EDGE_THRESHOLD:
        return "disadvantage"
    return "even"


_MatchupIndex = tuple[
    dict[tuple[str, str], tuple[float, float, float, bool]],
    dict[tuple[str, str], tuple[float, str, str]],
]
_matchup_index_lock = threading.Lock()
_matchup_index_cache: tuple[tuple, _MatchupIndex] | None = None


def _file_stamp(path: Path) -> tuple[int, int] | None:
    try:
        stat = path.stat()
    except OSError:
        return None
    return stat.st_mtime_ns, stat.st_size


def matchup_index_stamp() -> tuple:
    """Return file-stat stamps for the matchup CSVs so caller caches invalidate on disk updates."""
    data_dir = config.paths.data_dir
    return (
        _file_stamp(data_dir / "mechanical_matchups_130x130.csv"),
        _file_stamp(data_dir / "counter_item_flips.csv"),
    )


def _load_mechanical_matchup_index() -> _MatchupIndex:
    """Return the cached matchup index, reloading when either CSV changes on disk."""
    global _matchup_index_cache
    data_dir = config.paths.data_dir
    matchups_path = data_dir / "mechanical_matchups_130x130.csv"
    flips_path = data_dir / "counter_item_flips.csv"
    stamp = matchup_index_stamp()
    cached = _matchup_index_cache
    if cached is not None and cached[0] == stamp:
        return cached[1]
    with _matchup_index_lock:
        cached = _matchup_index_cache
        if cached is None or cached[0] != stamp:
            cached = (stamp, _read_mechanical_matchup_index(matchups_path, flips_path))
            _matchup_index_cache = cached
        return cached[1]


def _read_mechanical_matchup_index(matchups_path: Path, flips_path: Path) -> _MatchupIndex:
    """Load 1v1 Lv.4/10/15 margins and counter-item reversals into memory."""
    margins_by_pair: dict[tuple[str, str], tuple[float, float, float, bool]] = {}
    flips_by_pair: dict[tuple[str, str], tuple[float, str, str]] = {}

    if matchups_path.is_file():
        with matchups_path.open(encoding="utf-8-sig", newline="") as f:
            for row in csv.DictReader(f):
                hero = (row.get("hero") or "").strip()
                opp = (row.get("opponent") or "").strip()
                if not hero or not opp:
                    continue
                try:
                    lv4 = float(row.get("margin_lv4") or 0.0)
                    lv10 = float(row.get("margin_lv10") or 0.0)
                    lv15 = float(row.get("margin_lv15") or 0.0)
                except ValueError:
                    continue
                same_lane = str(row.get("same_main_lane") or "").strip().lower() == "true"
                margins_by_pair[(hero, opp)] = (lv4, lv10, lv15, same_lane)

    if flips_path.is_file():
        with flips_path.open(encoding="utf-8-sig", newline="") as f:
            for row in csv.DictReader(f):
                hero = (row.get("hero") or "").strip()
                opp = (row.get("opponent") or "").strip()
                item_name = (row.get("counter_item") or "").strip()
                reason = (row.get("reason") or "").strip()
                if not hero or not opp or not item_name:
                    continue
                try:
                    swing = float(row.get("swing") or 0.0)
                except ValueError:
                    swing = 0.0
                prev = flips_by_pair.get((hero, opp))
                if prev is None or swing > prev[0]:
                    flips_by_pair[(hero, opp)] = (swing, item_name, reason)

    return margins_by_pair, flips_by_pair


def _sort_enemy_picks(enemy_picks: list[str], enemy_pick_lanes: dict[str, LaneKey]) -> list[str]:
    # Board order (lane, then name), never entry order: the result is cached order-independently.
    lane_rank = {lane: idx for idx, lane in enumerate(LANE_KEYS)}
    return sorted(
        enemy_picks, key=lambda enemy: (lane_rank.get(enemy_pick_lanes.get(enemy, ""), len(LANE_KEYS)), enemy)
    )


def _build_matchup_tips(
    hero_name: str,
    position: LaneKey,
    enemy_picks: list[str],
    enemy_pick_lanes: dict[str, LaneKey],
    matchup_index: tuple[
        dict[tuple[str, str], tuple[float, float, float, bool]], dict[tuple[str, str], tuple[float, str, str]]
    ]
    | None = None,
) -> tuple[RankedPowerCurve | None, list[RankedCounterItem], list[RankedEnemyMatchup], RankedPowerCurve | None]:
    if not enemy_picks:
        return None, [], [], None
    margins_by_pair, flips_by_pair = matchup_index if matchup_index is not None else _load_mechanical_matchup_index()
    if matchup_index is None:
        enemy_picks = _sort_enemy_picks(enemy_picks, enemy_pick_lanes)

    focus_enemy = next(
        (
            enemy
            for enemy in enemy_picks
            if enemy_pick_lanes.get(enemy) == position and (hero_name, enemy) in margins_by_pair
        ),
        None,
    )
    if focus_enemy is None:
        focus_enemy = next(
            (
                enemy
                for enemy in enemy_picks
                if (hero_name, enemy) in margins_by_pair and margins_by_pair[(hero_name, enemy)][3]
            ),
            None,
        )

    power_curve: RankedPowerCurve | None = None
    if focus_enemy is not None:
        lv4, lv10, lv15, _ = margins_by_pair[(hero_name, focus_enemy)]
        power_curve = RankedPowerCurve(
            lv4=_stage_verdict(lv4),
            lv10=_stage_verdict(lv10),
            lv15=_stage_verdict(lv15),
            focus_opponent=focus_enemy,
        )
    else:
        matched = [
            margins_by_pair[(hero_name, enemy)] for enemy in enemy_picks if (hero_name, enemy) in margins_by_pair
        ]
        if matched:
            n = len(matched)
            power_curve = RankedPowerCurve(
                lv4=_stage_verdict(sum(m[0] for m in matched) / n),
                lv10=_stage_verdict(sum(m[1] for m in matched) / n),
                lv15=_stage_verdict(sum(m[2] for m in matched) / n),
                focus_opponent=enemy_picks[0] if len(enemy_picks) == 1 else None,
            )

    candidates: list[tuple[float, str, str, str]] = []
    for enemy in enemy_picks:
        flip = flips_by_pair.get((hero_name, enemy))
        if flip is not None:
            swing, item_name, reason = flip
            candidates.append((swing, enemy, item_name, reason))
    candidates.sort(key=lambda entry: entry[0], reverse=True)
    counter_items: list[RankedCounterItem] = []
    seen_items: set[str] = set()
    for _, enemy, item_name, reason in candidates:
        if item_name in seen_items:
            continue
        seen_items.add(item_name)
        counter_items.append(RankedCounterItem(item_name=item_name, against_hero=enemy, reason=reason))
        if len(counter_items) >= 2:
            break

    enemy_matchups: list[RankedEnemyMatchup] = []
    for enemy in enemy_picks:
        margins = margins_by_pair.get((hero_name, enemy))
        if margins is None:
            continue
        flip = flips_by_pair.get((hero_name, enemy))
        enemy_matchups.append(
            RankedEnemyMatchup(
                opponent=enemy,
                lv4=_stage_verdict(margins[0]),
                lv10=_stage_verdict(margins[1]),
                lv15=_stage_verdict(margins[2]),
                same_lane=(enemy_pick_lanes[enemy] == position) if enemy in enemy_pick_lanes else margins[3],
                counter_item=(
                    RankedCounterItem(item_name=flip[1], against_hero=enemy, reason=flip[2]) if flip else None
                ),
            )
        )

    team_power_curve: RankedPowerCurve | None = None
    matched_all = [margins_by_pair[(hero_name, e)] for e in enemy_picks if (hero_name, e) in margins_by_pair]
    if len(matched_all) >= 2:
        n_all = len(matched_all)
        team_power_curve = RankedPowerCurve(
            lv4=_stage_verdict(sum(m[0] for m in matched_all) / n_all),
            lv10=_stage_verdict(sum(m[1] for m in matched_all) / n_all),
            lv15=_stage_verdict(sum(m[2] for m in matched_all) / n_all),
        )

    return power_curve, counter_items, enemy_matchups, team_power_curve


def _lane_marginals(probabilities: np.ndarray, locked: dict[int, int] | None = None) -> np.ndarray:
    """Marginalize distinct-lane assignments, keeping flex uncertainty when a flex hero is slotted."""
    count = len(probabilities)
    if not count:
        return np.empty((0, 5))
    assignments = _LANE_ASSIGNMENTS[count - 1]
    soft_locks: list[tuple[int, int]] = []
    if locked:
        hard_locks: list[tuple[int, int]] = []
        for row, lane in locked.items():
            is_flex = int((probabilities[row] >= 0.15).sum()) >= 2 and float(probabilities[row, lane]) >= 0.10
            if is_flex:
                soft_locks.append((row, lane))
            else:
                hard_locks.append((row, lane))
        if hard_locks:
            rows, lanes = zip(*hard_locks, strict=True)
            assignments = assignments[(assignments[:, rows] == lanes).all(axis=1)]
    weights = np.maximum(probabilities[np.arange(count), assignments], 1e-4).prod(axis=1)
    for row, lane in soft_locks:
        weights *= np.where(assignments[:, row] == lane, 2.5, 1.0)
    weights /= weights.sum()
    return np.stack([np.bincount(lanes, weights=weights, minlength=5) for lanes in assignments.T])


class RankedScorer:
    def __init__(self, predictor: RoVDraftPredictor):
        self.predictor = predictor
        self.names = predictor.hero_names
        self.lanes = predictor._lane_probs
        self.primary = np.array([LANE_KEYS.index(lane) if lane in LANE_KEYS else -1 for lane in predictor._lane_key])
        self.counter = predictor._counter_mat
        self.synergy = predictor._synergy_mat
        self.exposure = np.maximum(self.counter, 0) / _COUNTER_SCALE
        self.pair_games = self._load_pair_games(predictor)
        pair_conf = self.pair_games / (self.pair_games + 25.0)
        raw_adv = self.counter - np.maximum(self.counter.T, 0)
        self.adv_mat = np.where(self.pair_games >= 20, raw_adv * pair_conf, 0.0)
        self.knowledge = _macro_knowledge()
        facts_by_name = _hero_facts(config.paths.heroes_json_path, config.paths.hero_skills_json_path)
        facts = [facts_by_name.get(name) for name in self.names]
        self.damage = np.array([fact.damage if fact else (0.0, 0.0, 0.0) for fact in facts])
        self.frontline = np.array(
            [
                role == "Tank" or (role == "Fighter" and fact is not None and fact.engage)
                for role, fact in zip(predictor._primary_role, facts, strict=True)
            ]
        )
        self.diver = np.array([bool(fact and fact.diver) for fact in facts])
        self.suppress = np.array([bool(fact and fact.suppress) for fact in facts])
        self.control = np.array([bool(fact and fact.control) for fact in facts])
        self.escape = np.array([bool(fact and fact.mobile) for fact in facts])
        self.peel = np.array([bool(fact and (fact.mobile or fact.shield or fact.control)) for fact in facts])
        self.tank = np.array([role == "Tank" for role in predictor._primary_role])
        skills_data = (
            json.loads(config.paths.hero_skills_json_path.read_text(encoding="utf-8")).get("heroes", {})
            if config.paths.hero_skills_json_path.is_file()
            else {}
        )
        descriptions = [
            " ".join(str(skill.get("description", "")).lower() for skill in skills_data.get(name, []))
            for name in self.names
        ]
        self.phys_immune = np.array(
            [
                ("immunity to all physical damage" in desc) or ("immune to physical damage" in desc)
                for desc in descriptions
            ]
        )
        self.cc_shield_or_cleanse = np.array(
            [
                ("cleansing all debuffs" in desc) or ("cc immunity" in desc) or bool(self.tank[i] and self.control[i])
                for i, desc in enumerate(descriptions)
            ]
        )
        self.hook_or_heavy_cc = np.array(
            [
                bool(self.suppress[i])
                or (bool(self.control[i]) and any(token in desc for token in ("hook", "pull", "taunt")))
                for i, desc in enumerate(descriptions)
            ]
        )
        self.phys_burst_threat = (self.damage[:, 0] >= 0.65) & (
            self.diver | (self.lanes[:, 1] >= 0.35) | (self.lanes[:, 0] >= 0.45)
        )
        stats = predictor.stats_df.loc[self.names]
        self.picks = stats["picks"].fillna(0).to_numpy(dtype=float)
        # New heroes are rated on games since their release (eligible_presence_pct, src/ml/build_draft_stats.py).
        presence_col = "eligible_presence_pct" if "eligible_presence_pct" in stats.columns else "presence_pct"
        self.presence = stats[presence_col].fillna(0).to_numpy() / 100.0
        base_presence = (
            stats["presence_pct"].fillna(0).to_numpy() / 100.0 if "presence_pct" in stats.columns else self.presence
        )
        self.is_recent_window = np.array(
            [
                ((name in HERO_REWORKS) or (float(el) > float(bp) + 0.005)) and float(pk) < 100.0
                for name, el, bp, pk in zip(self.names, self.presence, base_presence, self.picks, strict=True)
            ],
            dtype=bool,
        )
        eff_picks = np.where(self.is_recent_window, self.picks * 2.5, self.picks)
        self.meta_matchup_mask = self.presence >= 0.08
        nz_counter = (self.exposure > 0.12).sum(axis=0)
        self.safety_confidence = np.minimum(
            np.minimum(eff_picks / (eff_picks + 120.0), np.clip(self.presence / 0.12, 0.15, 1.0)),
            np.clip(nz_counter / 18.0, 0.15, 1.0),
        )

        sota_prior = np.zeros(len(self.names), dtype=float)
        if predictor.inference_model is not None:
            probs = np.zeros(len(self.names), dtype=float)
            dual_gb = getattr(predictor, "use_dual_global_ban", False)
            for is_red in (False, True):
                mi = predictor._model_input([], [], [], [], [], is_pick=True, is_red=is_red, phase=1)
                arrays = encode_batch([mi], len(self.names), dual_global_ban=dual_gb)
                pr, _ = run_model(predictor.inference_model, arrays, predictor.device)
                probs += pr[0] / 2.0
            log_p = np.log1p(probs * 100.0)
            sota_prior = np.clip(log_p / max(float(log_p.max()), 1e-6), 0.0, 1.0)
        self.sota_prior = sota_prior

        raw_win = (stats["smoothed_win_rate_pct"].fillna(50).to_numpy() - 50.0) / 12.0
        shrunk_win = np.clip(raw_win, -1.0, 1.0) * (eff_picks / (eff_picks + 150.0))
        off_meta_penalty = 0.14 * np.clip((0.06 - self.presence) / 0.06, 0.0, 1.0)
        self.meta = (
            0.34
            + 0.32 * np.power(np.clip(self.presence, 0.0, 1.0), 0.65)
            + 0.14 * sota_prior
            + 0.08 * shrunk_win
            + 0.025 * self.escape
            + 0.015 * self.control
            - off_meta_penalty
        )
        for idx, name in enumerate(self.names):
            if name in _PRO_COORD_HEROES:
                self.meta[idx] -= 0.12

    @staticmethod
    def _load_pair_games(predictor: RoVDraftPredictor) -> np.ndarray:
        size = len(predictor.hero_names)
        pair_games = np.zeros((size, size), dtype=float)
        path = config.paths.matches_training_path
        if not path.is_file():
            return pair_games
        hero_to_id = predictor.hero_to_id
        for match in json.loads(path.read_text(encoding="utf-8")):
            played = _match_date(str(match.get("date") or ""))
            blue = [
                hero_to_id[name]
                for name in match.get("blue_picks", [])
                if name in hero_to_id
                and not (name in HERO_REWORKS and played is not None and played < HERO_REWORKS[name])
            ]
            red = [
                hero_to_id[name]
                for name in match.get("red_picks", [])
                if name in hero_to_id
                and not (name in HERO_REWORKS and played is not None and played < HERO_REWORKS[name])
            ]
            for b in blue:
                for r in red:
                    pair_games[b, r] += 1.0
                    pair_games[r, b] += 1.0
        return pair_games

    def _live_model_score(
        self,
        ally_names: list[str],
        enemy_names: list[str],
        excluded_names: list[str],
    ) -> np.ndarray | None:
        """Query the ONNX draft model live on the current Ranked board (no global bans, order-independent)."""
        if self.predictor.inference_model is None:
            return None
        allies_sorted = sorted(ally_names)
        enemies_sorted = sorted(enemy_names)
        bans_sorted = sorted(excluded_names)
        phase = 1 if (len(allies_sorted) + len(enemies_sorted)) < 6 else 2
        dual_gb = getattr(self.predictor, "use_dual_global_ban", False)
        batch = [
            self.predictor._model_input(
                allies_sorted,
                enemies_sorted,
                bans_sorted,
                [],
                [],
                is_pick=True,
                is_red=is_red,
                phase=phase,
            )
            for is_red in (False, True)
        ]
        arrays = encode_batch(batch, len(self.names), dual_global_ban=dual_gb)
        probs_batch, _ = run_model(self.predictor.inference_model, arrays, self.predictor.device)
        probs = (probs_batch[0] + probs_batch[1]) / 2.0
        log_p = np.log1p(probs * 100.0)
        live = np.clip(log_p / max(float(log_p.max()), 1e-6), 0.0, 1.0)
        for idx, name in enumerate(self.names):
            if name in _PRO_COORD_HEROES:
                live[idx] = max(0.0, live[idx] - 0.18)
        return live

    def _hero_ids(self, heroes: list[str]) -> np.ndarray:
        resolved = self.predictor.resolve_heroes(heroes)
        ids = sorted(self.predictor.hero_to_id[name] for name in resolved)
        if len(set(ids)) != len(ids):
            raise ValueError("Each Ranked hero list must contain distinct heroes")
        return np.array(ids, dtype=int)

    def _early_safety(self, lane: int, open_lanes: np.ndarray, unavailable: np.ndarray) -> np.ndarray:
        plausible = (self.lanes @ open_lanes) * (0.035 + self.presence)
        plausible *= 1 + 0.15 * self.lanes[:, lane]
        if LANE_KEYS[lane] in {"Mid", "Dragon_Lane"}:
            plausible *= 1 + 0.15 * self.diver
        plausible[unavailable] = 0
        if plausible.sum() <= 1e-8:
            return np.full(len(self.names), 0.5)
        weights = plausible / plausible.sum()
        mean = weights @ self.exposure
        bad_share = weights @ (self.exposure >= 0.5)
        # Limit the tail to plausible threats and keep the most dangerous matchups visible in the rank.
        weighted_exposure = self.exposure * np.sqrt(plausible / plausible.max())[:, None]
        tail = np.partition(weighted_exposure, -5, axis=0)[-5:].mean(axis=0)
        downside = 0.55 * tail + 0.30 * mean + 0.15 * bad_share
        raw_safety = np.clip(0.90 - 0.50 * downside + 0.05 * self.peel, 0.15, 0.96)
        return self.safety_confidence * raw_safety + (1.0 - self.safety_confidence) * 0.52

    def _enemy_matchups(self, enemies, marginals, lane):
        p_conf = self.pair_games[:, enemies] / (self.pair_games[:, enemies] + 25.0)
        matchup = (self.counter[:, enemies] - 1.15 * np.maximum(self.counter[enemies, :].T, 0)) * p_conf
        matchup *= 1 + marginals[:, lane]
        supplements = np.zeros_like(matchup)
        lane_games = np.zeros_like(matchup)
        for column, enemy in enumerate(enemies):
            probability = marginals[column, lane]
            if probability < 0.35:
                continue
            for row, name in enumerate(self.names):
                evidence = _lookup_lane_matchup(self.knowledge, LANE_KEYS[lane], name, self.names[enemy])
                if evidence and evidence[1] >= 5:
                    edge, games = evidence
                    supplements[row, column] = edge * (games / (games + 15)) * probability * 0.45
                    lane_games[row, column] = float(games)
        return matchup + supplements, supplements, lane_games

    @staticmethod
    def _top_related(scores: np.ndarray, mask: np.ndarray, threshold: float = 0.02, limit: int = 3) -> list[int]:
        valid = np.flatnonzero(mask & (scores > threshold))
        if not valid.size:
            return []
        return [int(i) for i in valid[np.argsort(-scores[valid], kind="stable")][:limit]]

    def _resolve_locked_lanes(self, heroes: np.ndarray, lane_map: dict[str, str]) -> dict[int, int]:
        if not lane_map or not len(heroes):
            return {}
        resolved_lanes = {
            self.predictor.hero_to_id[canonical]: LANE_KEYS.index(lane_key)
            for canonical, lane_key in zip(
                self.predictor.resolve_heroes(list(lane_map)), lane_map.values(), strict=True
            )
        }
        return {row: resolved_lanes[hero] for row, hero in enumerate(heroes) if hero in resolved_lanes}

    def predict(self, req: RankedPredictRequest) -> RankedPredictResponse:
        enemy = self._hero_ids(req.enemy_picks)
        ally = self._hero_ids(req.ally_picks)
        excluded = self._hero_ids(req.excluded_heroes)
        pool = self._hero_ids(req.pool_heroes)
        if np.intersect1d(enemy, ally).size:
            raise ValueError("A hero cannot be picked by both teams")

        lane = LANE_KEYS.index(req.position)
        in_pool = np.isin(np.arange(len(self.names)), pool)
        unavailable = np.zeros(len(self.names), dtype=bool)
        unavailable[np.concatenate((enemy, ally, excluded))] = True
        lane_fit = self.lanes[:, lane]
        viable = (lane_fit >= FLEX_MIN_LANE_PROB) | (self.primary == lane) | (in_pool & (req.pool_mode == "only"))
        candidates = np.flatnonzero(viable & ~unavailable)

        locked_rows = self._resolve_locked_lanes(enemy, req.enemy_pick_lanes)
        ally_names = sorted(self.predictor.resolve_heroes(req.ally_picks))
        enemy_names = list(self.predictor.resolve_heroes(req.enemy_picks))
        excluded_names = sorted(self.predictor.resolve_heroes(req.excluded_heroes))
        enemy_lanes_canonical: dict[str, LaneKey] = (
            dict(
                zip(
                    self.predictor.resolve_heroes(list(req.enemy_pick_lanes)),
                    req.enemy_pick_lanes.values(),
                    strict=True,
                )
            )
            if req.enemy_pick_lanes
            else {}
        )
        marginals = _lane_marginals(self.lanes[enemy], locked_rows)
        open_lanes = np.clip(1 - marginals.sum(axis=0), 0, 1)
        known_weight = len(enemy) / 5
        safety = self._early_safety(lane, open_lanes, unavailable) if len(enemy) < 5 else np.full(len(self.names), 0.5)
        matchup, lane_evidence, lane_games = self._enemy_matchups(enemy, marginals, lane)
        known = matchup.mean(axis=1) if len(enemy) else np.zeros(len(self.names))
        synergy = self.synergy[:, ally]
        ally_score = np.clip(synergy.mean(axis=1) / _COUNTER_SCALE, -1, 1) if len(ally) else np.zeros(len(self.names))

        physical, magic, _ = self.damage[ally].sum(axis=0)
        needs_magic = bool(len(ally) >= 2 and physical >= 1.3 and magic < 0.30)
        needs_physical = bool(len(ally) >= 2 and magic >= 1.3 and physical < 0.30)
        needs_frontline = bool(len(ally) >= 2 and not self.frontline[ally].any())
        magic_fit = 0.12 * self.damage[:, 1] if needs_magic else np.zeros(len(self.names))
        physical_fit = 0.10 * self.damage[:, 0] if needs_physical else np.zeros(len(self.names))
        frontline_fit = 0.11 * self.frontline if needs_frontline and lane in (0, 1, 4) else np.zeros(len(self.names))
        dive_remedy = self.suppress[enemy].any() or (
            self.diver[enemy].any() and np.count_nonzero((self.diver | self.control)[enemy]) >= 2
        )
        anti_threat = (
            (0.08 * self.escape + 0.025 * self.control) if dive_remedy and lane in (2, 3) else np.zeros(len(self.names))
        )
        anti_phys_fit = (
            0.03 * self.phys_immune
            if lane == 3 and len(enemy) and self.phys_burst_threat[enemy].any()
            else np.zeros(len(self.names))
        )
        verified_lane_edge = (
            np.where((matchup > 0.045) & (lane_evidence > 0) & (lane_games >= 15), matchup, 0.0).max(axis=1)
            if len(enemy)
            else np.zeros(len(self.names))
        )
        lane_counter_fit = 0.025 * np.tanh(verified_lane_edge / _COUNTER_SCALE)
        tank_penalty = 0.045 * self.tank if self.tank[ally].sum() >= 2 else 0.0
        comfort = _COMFORT_BOOST * in_pool if req.pool_mode != "off" else np.zeros(len(self.names))
        combo = 0.12 * (len(ally) / 4) * ally_score
        base_no_comfort = (
            (0.54 - 0.14 * known_weight) * self.meta
            + 0.28 * (1 - known_weight) * safety
            + 0.64 * known_weight * (0.5 + 0.5 * np.tanh(known / _COUNTER_SCALE))
            + 0.11 * np.clip(lane_fit / 0.50, 0.0, 1.0)
            + 0.05 * (self.primary == lane)
            + combo
            + magic_fit
            + physical_fit
            + frontline_fit
            + anti_threat
            + anti_phys_fit
            + lane_counter_fit
            - tank_penalty
        )
        live_score = self._live_model_score(ally_names, enemy_names, excluded_names)
        if live_score is not None:
            low_sample = np.clip(1.0 - self.picks / 120.0, 0.0, 1.0)
            model_w = np.where(self.is_recent_window, 0.15 + 0.25 * low_sample, 0.12 + 0.10 * low_sample)
            lane_fit_norm = np.clip(lane_fit / 0.50, 0.0, 1.0)
            lane_scale = np.where(self.primary == lane, 1.0, 0.55 + 0.35 * lane_fit_norm)
            model_component = 0.75 * (live_score * lane_scale) + 0.25 * lane_fit_norm
            score = (1.0 - model_w) * base_no_comfort + model_w * model_component + comfort
        else:
            score = base_no_comfort + comfort
        order = candidates[np.argsort(-score[candidates], kind="stable")]
        if req.pool_mode == "only" and len(pool):
            preferred = order[in_pool[order]]
            # Keep reserves behind the pool for immediate replacements when cards are hidden.
            order = np.concatenate((preferred, order[~in_pool[order]]))

        explicit_locked_lanes = set(locked_rows.values())
        eff_open = open_lanes.copy()
        for locked_lane in explicit_locked_lanes:
            eff_open[locked_lane] = 0.0
        opp_meta_mask = (~unavailable) & self.meta_matchup_mask & ((self.lanes @ eff_open) >= 0.15)
        ally_locked_rows = self._resolve_locked_lanes(ally, req.ally_pick_lanes)
        ally_marginals = _lane_marginals(self.lanes[ally], ally_locked_rows)
        eff_ally_open = np.clip(1 - ally_marginals.sum(axis=0), 0, 1)
        eff_ally_open[lane] = 0.0
        for locked_lane in ally_locked_rows.values():
            eff_ally_open[locked_lane] = 0.0
        ally_meta_mask = (~unavailable) & self.meta_matchup_mask & ((self.lanes @ eff_ally_open) >= 0.15)
        not_self_base = np.arange(len(self.names))
        enemy_board = np.zeros(len(self.names), dtype=bool)
        enemy_board[enemy] = True
        ally_board = np.zeros(len(self.names), dtype=bool)
        ally_board[ally] = True

        enemy_matchup_index = _load_mechanical_matchup_index() if enemy_names else None
        sorted_enemy_names = _sort_enemy_picks(enemy_names, enemy_lanes_canonical) if enemy_names else []
        recommendations = []
        for rank, idx in enumerate(order[: req.top_k], 1):
            not_self = not_self_base != idx
            # Prefer heroes already on the board; fall back to meta picks still open to the other side.
            strong_ids = self._top_related(self.adv_mat[idx], enemy_board & not_self)
            strong_on_board = bool(strong_ids)
            if not strong_ids and len(enemy) < 5:
                strong_ids = self._top_related(self.adv_mat[idx], opp_meta_mask & not_self)
            watch_ids = self._top_related(self.adv_mat[:, idx], enemy_board & not_self)
            watch_on_board = bool(watch_ids)
            if not watch_ids and len(enemy) < 5:
                watch_ids = self._top_related(self.adv_mat[:, idx], opp_meta_mask & not_self)
            synergy_ids = self._top_related(self.synergy[idx], ally_board & not_self)
            synergy_on_board = bool(synergy_ids)
            if not synergy_ids and len(ally) < 4:
                synergy_ids = self._top_related(self.synergy[idx], ally_meta_mask & not_self)
            default: RankedReason = (
                "safe_first" if len(enemy) < 5 and safety[idx] >= 0.68 and known[idx] >= -0.035 else "fits_position"
            )
            reasons: list[tuple[float, RankedReason, list[str]]] = [
                (0.022, default, []),
                (0.032 if (in_pool[idx] and req.pool_mode != "off") else 0.0, "comfort_pool", []),
                (magic_fit[idx], "comp_magic", []),
                (physical_fit[idx], "comp_physical", []),
                (frontline_fit[idx], "comp_frontline", []),
                (anti_threat[idx], "anti_threat", []),
            ]
            if len(enemy):
                best = int(np.argmax(matchup[idx]))
                best_edge = float(matchup[idx, best])
                same_lane = bool(marginals[best, lane] >= 0.5)
                if same_lane and lane_evidence[idx, best] > 0 and lane_games[idx, best] >= 15 and best_edge > 0.045:
                    reasons.append(
                        (
                            0.18 * float(np.tanh(best_edge / _COUNTER_SCALE)),
                            "survives_lane",
                            [self.names[enemy[best]]],
                        )
                    )
                if self.phys_immune[idx]:
                    phys_enemies = [e for e in enemy if self.phys_burst_threat[e]]
                    if phys_enemies:
                        target = max(phys_enemies, key=lambda e: float(self.presence[e]))
                        reasons.append((0.11, "anti_phys_burst", [self.names[target]]))
                if lane == 4 and self.cc_shield_or_cleanse[idx]:
                    cc_enemies = [e for e in enemy if self.hook_or_heavy_cc[e]]
                    if cc_enemies:
                        target = max(cc_enemies, key=lambda e: float(self.presence[e]))
                        reasons.append((0.095, "anti_cc", [self.names[target]]))
            if len(ally):
                best = int(np.argmax(synergy[idx]))
                best_syn = float(synergy[idx, best])
                if best_syn > 0.025:
                    reasons.append(
                        (
                            0.14 * float(np.clip(best_syn / _COUNTER_SCALE, 0.0, 1.0)),
                            "combo_ally",
                            [self.names[ally[best]]],
                        )
                    )
            _, code, related = max(reasons, key=lambda item: item[0])
            power_curve, counter_items, enemy_matchups, team_power_curve = _build_matchup_tips(
                self.names[idx],
                req.position,
                sorted_enemy_names,
                enemy_lanes_canonical,
                matchup_index=enemy_matchup_index,
            )
            recommendations.append(
                RankedRecommendation(
                    rank=rank,
                    hero_name=self.names[idx],
                    score=round(float(np.clip(score[idx], 0, 1)) * 100, 2) + 0.0,
                    early_safety_pct=round(float(safety[idx]) * 100, 2) + 0.0,
                    matchup_delta_pct=round(float(known[idx]) * 100, 2) + 0.0,
                    synergy_delta_pct=(round(float(synergy[idx].mean()) * 100, 2) + 0.0) if len(ally) else 0.0,
                    in_pool=bool(in_pool[idx]),
                    is_flex_pick=bool(self.primary[idx] != lane),
                    reason_code=code,
                    reason_heroes=related,
                    strong_against=[self.names[i] for i in strong_ids],
                    lane_strong_against=[self.names[i] for i in strong_ids if float(self.lanes[i, lane]) >= 0.30],
                    watch_out=[self.names[i] for i in watch_ids],
                    synergizes_with=[self.names[i] for i in synergy_ids],
                    strong_against_on_board=strong_on_board,
                    watch_out_on_board=watch_on_board,
                    synergizes_with_on_board=synergy_on_board,
                    power_curve=power_curve,
                    counter_items=counter_items,
                    enemy_matchups=enemy_matchups,
                    team_power_curve=team_power_curve,
                    has_pro_matchup_tips=bool(power_curve is not None or counter_items),
                )
            )

        return RankedPredictResponse(
            position=req.position,
            enemy_count=len(enemy),
            ally_count=len(ally),
            open_enemy_lanes=[
                name
                for lane_idx, (name, probability) in enumerate(zip(LANE_KEYS, open_lanes, strict=True))
                if probability >= 0.15 and lane_idx not in explicit_locked_lanes
            ],
            needs_magic_damage=needs_magic,
            needs_physical_damage=needs_physical,
            needs_frontline=needs_frontline,
            recommendations=recommendations,
        )
