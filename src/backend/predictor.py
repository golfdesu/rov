import json
import os
import re
import threading
from collections import OrderedDict
from functools import cached_property
from pathlib import Path
from typing import Any, Literal

import numpy as np
import pandas as pd

from src.backend.config import config
from src.backend.league_utils import get_league_vector
from src.backend.predictor_common import (
    _LANE_INDEX,
    ALL_LANE_KEYS,
    EMERGING_FLEX_LANE_PROB,
    EMERGING_FLEX_MIN_PROB,
    EMERGING_FLEX_MIN_WEIGHTED_PICKS,
    FLEX_MIN_LANE_PROB,
    LANE_KEYS,
    LANE_LABELS,
    STANDARD_FLEX_LANE_PROB,
    STANDARD_FLEX_MIN_PROB,
    TeamDraft,
)
from src.backend.predictor_common import (  # re-exported for existing importers
    EMERGING_FLEX_WEIGHT as EMERGING_FLEX_WEIGHT,
)
from src.backend.predictor_forecast import ForecastMixin
from src.backend.predictor_lanes import LaneForecastMixin
from src.backend.predictor_matrix import MatrixMixin
from src.backend.schemas import (
    DraftPredictionResponse,
    DraftStateRequest,
    HeroRecommendation,
    RankedPredictRequest,
    RankedPredictResponse,
)
from src.backend.search.draft_mcts import (
    DraftMinimaxSearch,
    DraftSearchState,
    ModelInput,
    OnnxDraftModel,
    encode_batch,
    run_model,
)


class RoVDraftPredictor(LaneForecastMixin, ForecastMixin, MatrixMixin):
    """Production OOP Inference Engine for SOTA RoVDraftGNNTransformer."""

    _CANONICAL_TO_LEGACY = {"Mortos": "Arthur", "Celica": "Brunhilda", "Riktor": "Richter"}

    @classmethod
    def _apply_hero_aliases(cls, hero_to_id: dict[str, int]) -> dict[str, int]:
        for can, leg in cls._CANONICAL_TO_LEGACY.items():
            if leg in hero_to_id and can not in hero_to_id:
                hero_to_id[can] = hero_to_id[leg]
            elif can in hero_to_id and leg not in hero_to_id:
                hero_to_id[leg] = hero_to_id[can]
        return hero_to_id

    @property
    def ckpt(self) -> dict[str, Any]:
        if self._ckpt is None:
            self._load_torch_checkpoint(set_active=False)
        assert self._ckpt is not None
        return self._ckpt

    @property
    def model(self) -> Any:
        if self._torch_model is None:
            self._load_torch_checkpoint(set_active=False)
        return self._torch_model

    def _load_torch_checkpoint(self, set_active: bool = False) -> None:
        if not self.model_path.exists():
            raise FileNotFoundError(
                f"PyTorch checkpoint not found at {self.model_path}. Please run training on HPC first."
            )
        import torch

        # Dev-only PyTorch fallback (never in prod); allowlisted in tests/test_architecture_boundaries.py.
        from src.ml.train_sota_model import RoVDraftGNNTransformer  # noqa: TID251

        ckpt = torch.load(self.model_path, map_location="cpu", weights_only=False)
        hero_names: list[str] = list(ckpt["hero_names"])
        hero_to_id = self._apply_hero_aliases(dict(ckpt["hero_to_id"]))
        model_cfg = ckpt.get(
            "model_config",
            {"d_model": config.model.d_model, "nhead": config.model.nhead, "num_layers": config.model.num_layers},
        )
        torch_model = RoVDraftGNNTransformer(
            num_heroes=len(hero_names),
            hero_features=ckpt["hero_features"],
            lane_probs=ckpt["lane_probs"],
            graphs=ckpt["graphs"],
            priors=ckpt["priors"],
            **model_cfg,
        )
        torch_model.load_state_dict(ckpt["model_state_dict"])
        device = torch.device("cpu")
        torch_model.to(device)
        torch_model.eval()
        torch_model.precompute_gnn_embeddings()
        if self._num_threads is not None:
            torch.set_num_threads(self._num_threads)

        self._ckpt = ckpt
        self._torch_model = torch_model
        self.device = device
        if set_active or not hasattr(self, "hero_names"):
            self.hero_names = hero_names
            self.hero_to_id = hero_to_id
            self.architecture = str(ckpt.get("architecture", "RoVDraftGNNTransformer"))
            self.val_loss = float(ckpt.get("val_loss", 0.0))
            self._lane_probs = np.asarray(ckpt["lane_probs"], dtype=np.float32)
            self._synergy_mat = np.asarray(ckpt["graphs"]["synergy_mat"], dtype=np.float32)
            self._counter_mat = np.asarray(ckpt["graphs"]["counter_mat"], dtype=np.float32)
        if set_active:
            self.inference_model = torch_model
            self.inference_backend = "torch"
            self.use_dual_global_ban = bool(getattr(torch_model, "use_dual_global_ban", False))

    def __init__(self, model_path: Path | str | None = None):
        default_onnx = config.paths.sota_model_path.with_suffix(".onnx")
        archive_pt = config.paths.models_dir / "archive" / "sota_draft_gnn_transformer.pt"
        if model_path is not None:
            self.model_path = Path(model_path)
        elif config.paths.sota_model_path.exists() or (
            default_onnx.exists() and default_onnx.with_suffix(".meta.npz").exists()
        ):
            self.model_path = config.paths.sota_model_path
        elif archive_pt.exists():
            self.model_path = archive_pt
        else:
            self.model_path = config.paths.sota_model_path

        onnx_path = self.model_path.with_suffix(".onnx")
        meta_path = self.model_path.with_suffix(".meta.npz")
        pt_exists = self.model_path.exists()
        onnx_ready = onnx_path.exists() and meta_path.exists()
        if not pt_exists and not onnx_ready:
            raise FileNotFoundError(
                f"SOTA model artifact not found at {self.model_path} (or {onnx_path}). Please run training on HPC first."
            )

        raw_threads = os.getenv("ROV_TORCH_NUM_THREADS", "").strip()
        self._num_threads: int | None = int(raw_threads) if raw_threads.isdigit() and int(raw_threads) > 0 else None

        backend = os.getenv("ROV_INFERENCE_BACKEND", "auto").strip().lower() or "auto"
        if backend not in ("auto", "onnx", "torch"):
            raise ValueError(f"Unsupported ROV_INFERENCE_BACKEND={backend!r}; expected 'auto', 'onnx', or 'torch'")

        self._ckpt: dict[str, Any] | None = None
        self._torch_model: Any = None
        self.device: Any = None
        self.onnx_model: OnnxDraftModel | None = None
        self.inference_backend = "torch"
        self.inference_model: Any = None

        loaded_onnx = False
        if backend in ("auto", "onnx"):
            if onnx_ready:
                try:
                    ort_threads = self._num_threads
                    if ort_threads is None:
                        omp_raw = os.getenv("OMP_NUM_THREADS", "").strip()
                        ort_threads = int(omp_raw) if omp_raw.isdigit() and int(omp_raw) > 0 else 1
                    with np.load(meta_path, allow_pickle=False) as meta_npz:
                        meta_info = json.loads(str(meta_npz["metadata_json"].item()))
                        self._lane_probs = np.asarray(meta_npz["lane_probs"], dtype=np.float32)
                        self._synergy_mat = np.asarray(meta_npz["synergy_mat"], dtype=np.float32)
                        self._counter_mat = np.asarray(meta_npz["counter_mat"], dtype=np.float32)
                    self.hero_names = list(meta_info["hero_names"])
                    self.hero_to_id = self._apply_hero_aliases(dict(meta_info["hero_to_id"]))
                    self.architecture = str(meta_info.get("architecture", "RoVDraftGNNTransformer"))
                    self.val_loss = float(meta_info.get("val_loss", 0.0))
                    self.onnx_model = OnnxDraftModel(onnx_path, num_threads=ort_threads)
                    self.inference_model = self.onnx_model
                    self.inference_backend = "onnx"
                    self.use_dual_global_ban = bool(self.onnx_model.use_dual_global_ban)
                    loaded_onnx = True
                except Exception:
                    if backend == "onnx":
                        raise
            elif backend == "onnx":
                raise FileNotFoundError(f"ONNX model artifact or metadata not found at {onnx_path} / {meta_path}")

        if not loaded_onnx:
            self._load_torch_checkpoint(set_active=True)

        self._predict_cache: OrderedDict[tuple, DraftPredictionResponse] = OrderedDict()
        self._predict_cache_lock = threading.Lock()
        self._predict_cache_maxsize = 512
        self._ranked_cache: OrderedDict[tuple, RankedPredictResponse] = OrderedDict()
        self._ranked_cache_maxsize = 256

        self.heroes_df = pd.read_csv(config.paths.heroes_csv_path).set_index("name")
        self.stats_df = pd.read_csv(config.paths.hero_stats_csv_path).set_index("name")
        for can, leg in self._CANONICAL_TO_LEGACY.items():
            if leg in self.heroes_df.index and can not in self.heroes_df.index:
                self.heroes_df.loc[can] = self.heroes_df.loc[leg]
            elif can in self.heroes_df.index and leg not in self.heroes_df.index:
                self.heroes_df.loc[leg] = self.heroes_df.loc[can]
            if leg in self.stats_df.index and can not in self.stats_df.index:
                self.stats_df.loc[can] = self.stats_df.loc[leg]
            elif can in self.stats_df.index and leg not in self.stats_df.index:
                self.stats_df.loc[leg] = self.stats_df.loc[can]

        self._build_hero_tables()
        self._lookup = self._build_alias_lookup()
        self.ban_to_pick_score, self.pick_to_ban_score = self._build_ban_pick_intel_tables()
        self.search_engine = DraftMinimaxSearch(self)
        _ = self._ranked_scorer

    def _build_hero_tables(self) -> None:
        """Per-hero display fields as lists indexed by hero id, so hot paths avoid pandas row lookups."""
        heroes = self.heroes_df.loc[self.hero_names]
        stats = self.stats_df.loc[self.hero_names]
        self._main_lane: list[str] = [str(v) for v in stats["main_pro_lane"]]
        self._lane_key: list[str] = [lane.split(" ")[0] for lane in self._main_lane]
        self._lane_hero_mask: dict[str, np.ndarray] = {
            lk: np.array([h_lk == lk for h_lk in self._lane_key], dtype=np.bool_) for lk in LANE_KEYS
        }
        # The checkpoint can use role priors for heroes without lane observations.
        lane_picks = stats[[f"{lk.lower()}_picks" for lk in LANE_KEYS]].to_numpy(dtype=np.float32)
        self._supported_emerging_flex = (self._lane_probs >= EMERGING_FLEX_LANE_PROB) & (
            lane_picks >= EMERGING_FLEX_MIN_WEIGHTED_PICKS
        )
        established_flex = (self._lane_probs >= FLEX_MIN_LANE_PROB) & (lane_picks > 0)
        self._flex_lanes: list[list[str]] = [
            ([primary] if primary in _LANE_INDEX else [])
            + [
                lane
                for j, lane in enumerate(LANE_KEYS)
                if lane != primary and (established_flex[i, j] or self._supported_emerging_flex[i, j])
            ]
            for i, primary in enumerate(self._lane_key)
        ]
        role_aliases = {"Warrior": "Fighter", "Marksman": "Carry"}
        self._primary_role: list[str] = [role_aliases.get(str(v), str(v)) for v in heroes["primary_role"]]
        self._capabilities: list[list[str]] = []
        for row in heroes.itertuples():
            caps = []
            if row.has_suppress:
                caps.append("Suppress")
            elif row.has_hard_cc:
                caps.append("Hard CC")
            if row.has_mobility:
                caps.append("Mobility")
            if row.has_true_damage:
                caps.append("True Dmg")
            if row.has_immunity:
                caps.append("Iron Body/Immune")
            if row.has_heal_sustain or row.has_shield:
                caps.append("Sustain/Shield")
            self._capabilities.append(caps)

    def _build_ban_pick_intel_tables(self) -> tuple[np.ndarray, np.ndarray]:
        """Build statistical Ban->Pick Lift and Pick->Phase2-Ban Lift matrices from pro matches."""
        num_heroes = len(self.hero_names)
        ban_to_pick = np.zeros((num_heroes, num_heroes), dtype=np.float32)
        pick_to_ban = np.zeros((num_heroes, num_heroes), dtype=np.float32)

        training_path = getattr(config.paths, "matches_training_path", None)
        matches_path = training_path if (training_path and training_path.exists()) else config.paths.matches_json_path
        if not matches_path.exists():
            return ban_to_pick, pick_to_ban

        raw_matches = json.loads(matches_path.read_text(encoding="utf-8"))
        matches = [
            m
            for m in raw_matches
            if (
                int(m["year"]) >= 2025
                if "year" in m
                else not ("2024" in m.get("series_id", "") or "2024" in m.get("date", ""))
            )
        ]
        if not matches:
            matches = raw_matches
        n_team_games = max(1, len(matches) * 2)

        # One row per (game, team): one-hot matrices turn every pairwise count into a matrix product
        n_rows = len(matches) * 2
        bans = np.zeros((n_rows, num_heroes), dtype=np.float32)
        p2_bans = np.zeros((n_rows, num_heroes), dtype=np.float32)
        picks = np.zeros((n_rows, num_heroes), dtype=np.float32)
        opp_picks = np.zeros((n_rows, num_heroes), dtype=np.float32)
        won = np.zeros(n_rows, dtype=np.bool_)
        picks_2026 = np.zeros(num_heroes, dtype=np.int64)
        ids = self.hero_to_id

        for g, m in enumerate(matches):
            is_2026 = int(m.get("year", 0)) == 2026 or "2026" in m.get("series_id", "") or "2026" in m.get("date", "")
            for row, side, opp in ((2 * g, "blue", "red"), (2 * g + 1, "red", "blue")):
                bw = m.get("blue_win")
                won[row] = (bw == 1) if side == "blue" else (bw == 0)
                side_bans = m.get(f"{side}_bans", [])
                side_picks = m.get(f"{side}_picks", [])
                bans[row, [ids[h] for h in side_bans if h in ids]] = 1.0
                p2_bans[row, [ids[h] for h in side_bans[2:4] if h in ids]] = 1.0
                picks[row, [ids[h] for h in side_picks if h in ids]] = 1.0
                opp_picks[row, [ids[h] for h in m.get(f"{opp}_picks", []) if h in ids]] = 1.0
                if is_2026:
                    for h in side_picks:
                        if h in ids:
                            picks_2026[ids[h]] += 1

        # float32 sums of 0/1 values are exact well past this dataset's size (< 2**24)
        ban_cnt = bans.sum(axis=0).astype(np.int64)
        p2ban_cnt = p2_bans.sum(axis=0).astype(np.int64)
        pick_cnt = picks.sum(axis=0).astype(np.int64)
        co_ban_pick = (bans.T @ picks).astype(np.int64)  # [b, p] = team games with ban b and pick p
        co_pick_p2ban = (picks.T @ p2_bans).astype(np.int64)
        vs_games = (picks.T @ opp_picks).astype(np.int64)  # [p, e] = games where p faced e
        vs_wins = (picks[won].T @ opp_picks[won]).astype(np.int64)

        not_self = ~np.eye(num_heroes, dtype=np.bool_)
        active_2026 = picks_2026 >= 15 if picks_2026.max() >= 15 else np.ones(num_heroes, dtype=np.bool_)

        # Ban b -> pick p: teams pick p more often after banning b; boosted when p tends to lose to b
        co = co_ban_pick.astype(np.float64)
        with np.errstate(divide="ignore", invalid="ignore"):
            lift = co * n_team_games / (ban_cnt[:, None] * pick_cnt[None, :])
            games_vs_ban = vs_games.T  # [b, p] = games where p faced b
            loss_rate = np.where(games_vs_ban >= 5, 1.0 - vs_wins.T / np.maximum(games_vs_ban, 1), 0.5)
        keep = (
            (ban_cnt[:, None] >= 20)
            & (pick_cnt[None, :] >= 30)
            & active_2026[None, :]
            & (co_ban_pick >= 5)
            & not_self
            & (lift >= 1.15)
        )
        score = lift * (1.0 + np.maximum(0.0, loss_rate - 0.48) * 3.0) * np.log1p(co)
        ban_to_pick[keep] = score[keep]

        # Pick p -> phase-2 ban b: what teams that picked p go on to ban in phase 2
        co_p2 = co_pick_p2ban.astype(np.float64)
        with np.errstate(divide="ignore", invalid="ignore"):
            lift_p2 = co_p2 * n_team_games / (pick_cnt[:, None] * p2ban_cnt[None, :])
        keep = (
            (pick_cnt[:, None] >= 25)
            & (p2ban_cnt[None, :] >= 20)
            & active_2026[None, :]
            & (co_pick_p2ban >= 5)
            & not_self
            & (lift_p2 >= 1.15)
        )
        score = (co_p2**0.75) * lift_p2
        pick_to_ban[keep] = score[keep]

        return ban_to_pick, pick_to_ban

    def _sum_contributions(
        self,
        table: np.ndarray,
        source_names: list[str],
        unavail_row: np.ndarray,
        multi_source_bonus: float = 1.0,
    ) -> tuple[np.ndarray, dict[int, list[str]]]:
        """Sums table[source, target] over the source heroes for every available target.

        Returns per-target scores plus, for each scored target, its top-2 source heroes
        (largest contribution first, ties broken by name descending).
        """
        num_heroes = len(self.hero_names)
        scores = np.zeros(num_heroes, dtype=np.float32)
        triggers: dict[int, list[str]] = {}
        sources = list(dict.fromkeys(source_names))
        if not sources:
            return scores, triggers

        rows = table[[self.hero_to_id[h] for h in sources]].astype(np.float64)  # (sources, targets)
        rows[:, unavail_row] = 0.0
        name_rank = np.argsort(np.argsort(sources))[:, None]  # alphabetical position of each source
        order = np.lexsort((np.broadcast_to(-name_rank, rows.shape), -rows), axis=0)
        sorted_rows = np.take_along_axis(rows, order, axis=0)
        raw_sum = sorted_rows.sum(axis=0)
        if multi_source_bonus != 1.0 and rows.shape[0] >= 2:
            n_pos = (rows > 0).sum(axis=0)
            raw_sum = raw_sum * np.where(n_pos >= 2, multi_source_bonus, 1.0)
        scores[:] = raw_sum

        for target in np.flatnonzero(sorted_rows[0] > 0):
            triggers[int(target)] = [
                sources[i] for i, v in zip(order[:2, target], sorted_rows[:2, target], strict=True) if v > 0
            ]
        return scores, triggers

    def _compute_ban_unlocked_scores(
        self,
        bans: list[str],
        unavail_row: np.ndarray,
    ) -> tuple[np.ndarray, dict[int, list[str]]]:
        """Compute statistical unlock/pick scores and triggering bans for each available hero."""
        return self._sum_contributions(self.ban_to_pick_score, bans, unavail_row, multi_source_bonus=1.5)

    def _compute_pick_to_ban_scores(
        self,
        picks: list[str],
        unavail_row: np.ndarray,
    ) -> tuple[np.ndarray, dict[int, list[str]]]:
        """Compute statistical Phase-2 target ban scores and triggering picks for each available hero."""
        return self._sum_contributions(self.pick_to_ban_score, picks, unavail_row)

    def _build_alias_lookup(self) -> dict[str, str]:
        lookup = {k.lower(): k for k in self.hero_to_id}
        lookup.update(
            {
                "riktor": "Riktor",
                "richter": "Riktor",
                "mortos": "Mortos",
                "arthur": "Mortos",
                "celica": "Celica",
                "brunhilda": "Celica",
                "diaochan": "Diao Chan",
                "diao chan": "Diao Chan",
                "kaine": "Kaine",
                "batman": "Kaine",
                "stuart": "Stuart",
                "joker": "Stuart",
                "the joker": "Stuart",
                "helen": "Helen",
                "payna": "Helen",
                "peura": "Helen",
                "kilgroth": "Kil'Groth",
                "kil'groth": "Kil'Groth",
                "kilgrooth": "Kil'Groth",
                "kil'grooth": "Kil'Groth",
                "lubu": "Lu Bu",
                "telannas": "Tel'Annas",
                "flowborn": "Flowborn (Marksman)",
                "flowborn mm": "Flowborn (Marksman)",
                "flowborn archer": "Flowborn (Marksman)",
                "flowborn (archer)": "Flowborn (Marksman)",
                "flowborn marksman": "Flowborn (Marksman)",
                "flowborn (marksman)": "Flowborn (Marksman)",
                "flowborn mage": "Flowborn (Mage)",
                "flowborn (mage)": "Flowborn (Mage)",
                "doria": "Dolia",
                "jinna": "Jinnar",
                "illumia": "Ilumia",
                "wiro sableng": "Wiro",
                "ming shiyin": "Ming",
                "sikong zhen": "Bolt Baron",
            }
        )
        for k, v in list(lookup.items()):
            lookup[re.sub(r"[^a-z0-9]", "", k.lower())] = v
        return lookup

    def resolve_heroes(self, names: list[str]) -> list[str]:
        resolved = []
        for raw in names:
            s = raw.strip().lower()
            if not s:
                continue
            alnum = re.sub(r"[^a-z0-9]", "", s)
            if s in self._lookup:
                resolved.append(self._lookup[s])
            elif alnum in self._lookup:
                resolved.append(self._lookup[alnum])
            else:
                raise ValueError(f"Unknown hero name: '{raw}'")
        return resolved

    def draft_pair_edges(self, hero: str, other: str) -> tuple[float, float]:
        """Read the draft graph's co-pick and directional counter edges without inference."""
        a, b = self.hero_to_id[hero], self.hero_to_id[other]
        synergy = float(self._synergy_mat[a, b])
        counter = float(self._counter_mat[a, b] - self._counter_mat[b, a]) / 2
        return synergy, counter

    def draft_primary_lane(self, hero: str) -> str:
        return self._lane_key[self.hero_to_id[hero]]

    def draft_lane_probability(self, hero: str, lane: str) -> float:
        return float(self._lane_probs[self.hero_to_id[hero], _LANE_INDEX[lane]])

    @cached_property
    def _ranked_scorer(self):
        from src.backend.ranked_assistant import RankedScorer

        return RankedScorer(self)

    @staticmethod
    def _ranked_cache_key(req: RankedPredictRequest, stamp: tuple | None = None) -> tuple:
        return (
            stamp,
            req.position,
            tuple(sorted(req.enemy_picks)),
            tuple(sorted(req.enemy_pick_lanes.items())),
            tuple(sorted(req.ally_picks)),
            tuple(sorted(req.ally_pick_lanes.items())),
            tuple(sorted(req.excluded_heroes)),
            tuple(sorted(req.pool_heroes)),
            req.pool_mode,
            int(req.top_k),
        )

    def _lru_cache_get(self, cache: OrderedDict[tuple, Any], key: tuple):
        with self._predict_cache_lock:
            cached = cache.get(key)
            if cached is not None:
                cache.move_to_end(key)
        return cached.model_copy(deep=True) if cached is not None else None

    def _lru_cache_set(self, cache: OrderedDict[tuple, Any], key: tuple, value: Any, maxsize: int) -> None:
        cached_copy = value.model_copy(deep=True)
        with self._predict_cache_lock:
            cache[key] = cached_copy
            cache.move_to_end(key)
            while len(cache) > maxsize:
                cache.popitem(last=False)

    def predict_ranked(self, req: RankedPredictRequest) -> RankedPredictResponse:
        from src.backend.ranked_assistant import matchup_index_stamp

        cache_key = self._ranked_cache_key(req, matchup_index_stamp())
        cached = self._lru_cache_get(self._ranked_cache, cache_key)
        if cached is not None:
            return cached
        result = self._ranked_scorer.predict(req)
        self._lru_cache_set(self._ranked_cache, cache_key, result, self._ranked_cache_maxsize)
        return result

    def _model_input(
        self,
        ally_picks: list[str],
        enemy_picks: list[str],
        ally_bans: list[str],
        enemy_bans: list[str],
        global_bans: list[str],
        *,
        is_pick: bool,
        is_red: bool,
        phase: int,
        league: str = "GLOBAL",
        step_idx: int | None = None,
        ally_global_bans: list[str] | None = None,
        enemy_global_bans: list[str] | None = None,
    ) -> ModelInput:
        """Encodes one draft position from the acting team's point of view."""
        if step_idx is None:
            step_idx = len(ally_picks) + len(enemy_picks) + len(ally_bans) + len(enemy_bans)
        model_step = min(step_idx, 17)
        meta = (
            model_step / 17.0,
            float(phase == 2),
            float(is_pick),
            float(is_red),
            1.0,
            len(ally_picks) / 5.0,
            len(enemy_picks) / 5.0,
            *get_league_vector(league),
        )
        ids = self.hero_to_id
        ally_gb_src = global_bans if ally_global_bans is None else ally_global_bans
        enemy_gb_src = global_bans if enemy_global_bans is None else enemy_global_bans
        return ModelInput(
            [ids[h] for h in ally_picks],
            [ids[h] for h in enemy_picks],
            [ids[h] for h in ally_bans],
            [ids[h] for h in enemy_bans],
            [ids[h] for h in global_bans],
            meta,
            int(is_pick),
            phase,
            ally_global_bans=[ids[h] for h in ally_gb_src],
            enemy_global_bans=[ids[h] for h in enemy_gb_src],
        )

    def _build_hero_recommendation(
        self,
        rank_idx: int,
        h_idx: int,
        probs: np.ndarray,
        win_probs: np.ndarray,
        ap_row: np.ndarray,
        ep_row: np.ndarray,
        lookahead_val: float | None = None,
        triggered_by: list[str] | None = None,
        trigger_reason: Literal["counter", "combo", "ban_unlock", "protect"] | None = None,
    ) -> HeroRecommendation:
        syn_mat = self._synergy_mat
        cnt_mat = self._counter_mat

        syn_edge = float(ap_row @ syn_mat[h_idx]) * 100.0
        cnt_edge = float(ep_row @ cnt_mat[h_idx]) * 100.0

        return HeroRecommendation(
            rank=rank_idx,
            hero_name=self.hero_names[h_idx],
            probability_pct=round(float(probs[h_idx] * 100.0), 2),
            predicted_win_rate_pct=round(float(win_probs[h_idx] * 100.0), 2),
            lookahead_win_rate_pct=lookahead_val,
            primary_lane=self._main_lane[h_idx],
            flex_lanes=list(self._flex_lanes[h_idx]),
            primary_role=self._primary_role[h_idx],
            synergy_edge_pct=round(syn_edge, 2),
            counter_edge_pct=round(cnt_edge, 2),
            capabilities=list(self._capabilities[h_idx]),
            triggered_by=triggered_by or [],
            trigger_reason=trigger_reason,
        )

    def _find_pick_triggers_and_reason(
        self,
        h_idx: int,
        ally_picks: list[str],
        enemy_picks: list[str],
        ban_triggers: dict[int, list[str]],
    ) -> tuple[list[str], Literal["counter", "combo", "ban_unlock", "protect"] | None]:
        cnt_mat = self._counter_mat
        syn_mat = self._synergy_mat
        ids = self.hero_to_id

        # 1. Counter priority: Check if this hero counters any picked enemy hero
        if enemy_picks:
            enemy_edges = [(e, float(cnt_mat[h_idx, ids[e]])) for e in enemy_picks if e in ids]
            enemy_edges.sort(key=lambda x: x[1], reverse=True)
            if enemy_edges and enemy_edges[0][1] >= 0.02:
                top_counters = [e for e, edge in enemy_edges if edge >= 0.02][:2]
                return top_counters, "counter"

        # 2. Synergy/Combo priority: Check if this hero synergizes well with any picked ally
        if ally_picks:
            ally_edges = [(a, float(syn_mat[h_idx, ids[a]])) for a in ally_picks if a in ids]
            ally_edges.sort(key=lambda x: x[1], reverse=True)
            if ally_edges and ally_edges[0][1] >= 0.02:
                top_allies = [a for a, edge in ally_edges if edge >= 0.02][:2]
                return top_allies, "combo"

        # 3. Ban-unlock priority: Check if this hero was unlocked by bans
        unlocked = ban_triggers.get(h_idx, [])
        if unlocked:
            return unlocked, "ban_unlock"

        return [], None

    def predict(self, req: DraftStateRequest) -> DraftPredictionResponse:
        cache_key = self._predict_cache_key(req)
        cached = self._lru_cache_get(self._predict_cache, cache_key)
        if cached is not None:
            return cached
        result = self._predict_uncached(req)
        self._lru_cache_set(self._predict_cache, cache_key, result, self._predict_cache_maxsize)
        return result

    def _predict_uncached(self, req: DraftStateRequest) -> DraftPredictionResponse:
        ally_picks = self.resolve_heroes(req.ally_picks)
        enemy_picks = self.resolve_heroes(req.enemy_picks)
        ally_bans = self.resolve_heroes(req.ally_bans)
        enemy_bans = self.resolve_heroes(req.enemy_bans)
        global_bans = self.resolve_heroes(req.global_bans)
        blue_gb = self.resolve_heroes(req.blue_global_bans)
        red_gb = self.resolve_heroes(req.red_global_bans)

        blue_effective_gb = list(dict.fromkeys([*global_bans, *blue_gb]))
        red_effective_gb = list(dict.fromkeys([*global_bans, *red_gb]))
        ally_pick_lanes = self._resolve_pick_lanes(req.ally_pick_lanes, set(ally_picks))
        enemy_pick_lanes = self._resolve_pick_lanes(req.enemy_pick_lanes, set(enemy_picks))

        act_type = 1 if req.mode == "pick" else 0
        side_val = 0 if req.side == "blue" else 1

        if act_type == 0:  # ban mode: unavailable to ban are opponent's used heroes
            acting_gb = red_effective_gb if req.side == "blue" else blue_effective_gb
        else:  # pick mode: unavailable to pick are acting team's used heroes
            acting_gb = blue_effective_gb if req.side == "blue" else red_effective_gb
        ally_gb_all = blue_effective_gb if req.side == "blue" else red_effective_gb
        enemy_gb_all = red_effective_gb if req.side == "blue" else blue_effective_gb

        if req.side == "blue":
            blue_picks, red_picks = ally_picks, enemy_picks
            blue_bans, red_bans = ally_bans, enemy_bans
            pick_lanes_by_side = {"blue": ally_pick_lanes, "red": enemy_pick_lanes}
        else:
            blue_picks, red_picks = enemy_picks, ally_picks
            blue_bans, red_bans = enemy_bans, ally_bans
            pick_lanes_by_side = {"blue": enemy_pick_lanes, "red": ally_pick_lanes}
        teams = [
            TeamDraft("blue", blue_picks, red_picks, blue_bans, red_bans),
            TeamDraft("red", red_picks, blue_picks, red_bans, blue_bans),
        ]

        step_idx = self.search_engine.find_matching_step(
            side_val,
            act_type,
            req.phase,
            len(blue_picks),
            len(red_picks),
            len(blue_bans),
            len(red_bans),
        )
        win_heroes_resolved = (
            list(dict.fromkeys(self.resolve_heroes(req.series_winning_heroes))) if req.series_winning_heroes else []
        )
        main_input = self._model_input(
            ally_picks,
            enemy_picks,
            ally_bans,
            enemy_bans,
            acting_gb,
            is_pick=act_type == 1,
            is_red=side_val == 1,
            phase=req.phase,
            league=req.league,
            step_idx=step_idx,
            ally_global_bans=ally_gb_all,
            enemy_global_bans=enemy_gb_all,
        )
        arrays, probs, win_probs, forecasts, pick_rows = self._evaluate_with_forecasts(
            main_input,
            teams,
            {"blue": blue_effective_gb, "red": red_effective_gb},
            league=req.league,
            series_winning_heroes=win_heroes_resolved,
            pick_lanes_by_side=pick_lanes_by_side,
        )
        ap_row, ep_row, unavail_row = arrays[0][0], arrays[1][0], arrays[4][0]

        # Completed 5v5 board: evaluate exact 5v5 win rate at the final Red Pick 5 turn
        # so the 10th picked hero is never truncated by MAX_HISTORY_LEN = 17.
        if len(blue_picks) == 5 and len(red_picks) == 5:
            step17_input = self._model_input(
                red_picks[:4],
                blue_picks,
                red_bans,
                blue_bans,
                red_effective_gb,
                is_pick=True,
                is_red=True,
                phase=2,
                league=req.league,
                step_idx=17,
                ally_global_bans=red_effective_gb,
                enemy_global_bans=blue_effective_gb,
            )
            step17_arrays = encode_batch(
                [step17_input],
                len(self.hero_names),
                dual_global_ban=getattr(self, "use_dual_global_ban", False),
            )
            _, step17_win = run_model(self.inference_model, step17_arrays, self.device)
            red_final_win = float(step17_win[0, self.hero_to_id[red_picks[4]]])
            acting_final_win = (1.0 - red_final_win) if req.side == "blue" else red_final_win
            win_probs = np.full(len(self.hero_names), acting_final_win, dtype=np.float32)

        has_pool_input = bool(req.ally_pool or req.enemy_pool or req.ally_pool_lanes)
        if req.pool_mode is not None:
            effective_pool_mode = req.pool_mode
        elif req.pool_only:
            effective_pool_mode = "high"
        elif has_pool_input:
            effective_pool_mode = "low"
        else:
            effective_pool_mode = "off"

        pool_hero_lanes = (
            self._resolve_pool_hero_lanes(req.ally_pool_lanes)
            if (req.mode == "pick" and effective_pool_mode != "off")
            else {}
        )
        pool_lanes_by_id = {self.hero_to_id[h]: lanes for h, lanes in pool_hero_lanes.items() if h in self.hero_to_id}

        ally_needed_lanes = self._needed_lanes_for_picks(
            ally_picks,
            ap_row,
            explicit_lanes=ally_pick_lanes,
            pool_hero_lanes=pool_hero_lanes,
        )
        enemy_needed_lanes = self._needed_lanes_for_picks(enemy_picks, ep_row, explicit_lanes=enemy_pick_lanes)
        target_needed_lanes = ally_needed_lanes if req.mode == "pick" else enemy_needed_lanes

        supported_pick_flex = None
        if req.mode == "pick" and "Dragon_Lane" in target_needed_lanes:
            supported_pick_flex = self._supported_emerging_flex[:, _LANE_INDEX["Dragon_Lane"]]

        def hero_fits_needed_lanes(h_idx: int) -> bool:
            if not target_needed_lanes or len(target_needed_lanes) >= len(ALL_LANE_KEYS):
                return True
            if req.mode == "pick" and h_idx in pool_lanes_by_id:
                return bool(pool_lanes_by_id[h_idx] & target_needed_lanes)
            if self._lane_key[h_idx] in target_needed_lanes:
                return True
            flex_prob = max(
                (float(self._lane_probs[h_idx, _LANE_INDEX[lk]]) for lk in target_needed_lanes if lk in _LANE_INDEX),
                default=0.0,
            )
            score = float(probs[h_idx])
            return (
                flex_prob >= FLEX_MIN_LANE_PROB
                or (flex_prob >= STANDARD_FLEX_LANE_PROB and score >= STANDARD_FLEX_MIN_PROB)
                or (supported_pick_flex is not None and supported_pick_flex[h_idx] and score >= EMERGING_FLEX_MIN_PROB)
            )

        # Outcome-weighted policy modulation:
        # 1. Weight pick policy by predicted win-value advantage so outdraft/comfort-trap picks are penalized
        if req.mode == "pick" and (len(blue_picks) < 5 or len(red_picks) < 5):
            win_adv = np.clip(win_probs - 0.5, -0.20, 0.20)
            probs = probs * np.exp(0.60 * win_adv)

        # 2. In-series winner adaptation boost (steal-pick / target-ban heroes that won earlier games in the series)
        if win_heroes_resolved:
            for h_win in win_heroes_resolved:
                h_id = self.hero_to_id[h_win]
                if not unavail_row[h_id]:
                    probs[h_id] *= 1.12

        total_p = float(probs.sum())
        if total_p > 0:
            probs = probs / total_p

        probs = self._apply_lane_filter(
            probs,
            target_needed_lanes,
            pool_lanes_by_id=pool_lanes_by_id if req.mode == "pick" else None,
            supported_pick_flex=supported_pick_flex,
        )

        # 3. Hero Pool prioritization (HIGH = strict pool filter in pick/ban mode, LOW = mixture prior boost, OFF = pure meta)
        raw_pool = req.ally_pool if req.mode == "pick" else req.enemy_pool
        pool_only_active = False
        active_pool_ids: list[int] = []
        if effective_pool_mode != "off" and (raw_pool or (req.mode == "pick" and pool_lanes_by_id)):
            resolved_pool = self.resolve_heroes(raw_pool) if raw_pool else []
            ordered_ids = [self.hero_to_id[h] for h in dict.fromkeys(resolved_pool)]
            if req.mode == "pick":
                for h_id in pool_lanes_by_id:
                    if h_id not in ordered_ids:
                        ordered_ids.append(h_id)
            active_pool_ids = [h_id for h_id in ordered_ids if not unavail_row[h_id]]

        needed_pool_ids = (
            [h_id for h_id in active_pool_ids if hero_fits_needed_lanes(h_id)]
            if req.mode == "pick" and target_needed_lanes
            else active_pool_ids
        )

        if effective_pool_mode != "off" and active_pool_ids:
            if effective_pool_mode == "high":
                # Pick mode: restrict strictly to pool heroes fitting a missing lane (graceful open-lane fallback).
                # Ban mode: restrict strictly to available enemy_pool target-ban candidates.
                strict_ids = needed_pool_ids if req.mode == "pick" else active_pool_ids
                if strict_ids:
                    pool_only_active = True
                    masked = np.zeros_like(probs)
                    for h_id in strict_ids:
                        masked[h_id] = max(float(probs[h_id]), 1e-9)
                    masked_total = float(masked.sum())
                    if masked_total > 0:
                        probs = masked / masked_total
            else:
                boost_ids = needed_pool_ids if (req.mode == "pick" and target_needed_lanes) else active_pool_ids
                if boost_ids:
                    pool_dist = np.zeros_like(probs)
                    for h_id in boost_ids:
                        pool_dist[h_id] = max(float(probs[h_id]), 1e-9) ** 0.35
                    pool_total = float(pool_dist.sum())
                    if pool_total > 0:
                        pool_dist = pool_dist / pool_total
                        probs = 0.75 * probs + 0.25 * pool_dist
                        mixed_total = float(probs.sum())
                        if mixed_total > 0:
                            probs = probs / mixed_total

        def is_needed_lane(h_idx: int) -> int:
            return int(hero_fits_needed_lanes(h_idx))

        missing_lanes = [label for label in LANE_LABELS if label.split(" ")[0] in ally_needed_lanes]

        ban_unlocked_heroes, unlocked_triggers = self._compute_ban_unlocked_heroes(
            all_bans=ally_bans + enemy_bans,
            unavail_row=unavail_row,
            probs=probs,
            win_probs=win_probs,
            ap_row=ap_row,
            ep_row=ep_row,
            needed_lanes=target_needed_lanes,
            top_n=5,
        )
        _, p2b_triggers = self._compute_pick_to_ban_scores(ally_picks, unavail_row) if req.mode == "ban" else (None, {})

        avail_sorted = sorted(
            (int(i) for i in np.flatnonzero(probs > 0)),
            key=lambda h_idx: (is_needed_lane(h_idx), float(probs[h_idx])),
            reverse=True,
        )

        lookahead_win_rates: dict[int, float] = {}
        if req.use_lookahead and len(blue_picks) + len(red_picks) < 10:
            ids = self.hero_to_id
            b_p = tuple(ids[h] for h in blue_picks)
            r_p = tuple(ids[h] for h in red_picks)
            b_b = tuple(ids[h] for h in blue_bans)
            r_b = tuple(ids[h] for h in red_bans)

            root_state = DraftSearchState(
                blue_picks=b_p,
                red_picks=r_p,
                blue_bans=b_b,
                red_bans=r_b,
                global_bans=tuple(ids[h] for h in global_bans),
                blue_global_bans=tuple(ids[h] for h in blue_gb),
                red_global_bans=tuple(ids[h] for h in red_gb),
                series_winning_heroes=tuple(ids[h] for h in win_heroes_resolved if h in ids),
                blue_pick_lanes=tuple(sorted(pick_lanes_by_side["blue"].items())),
                red_pick_lanes=tuple(sorted(pick_lanes_by_side["red"].items())),
                step_idx=step_idx,
                league=req.league,
            )
            search_pool = avail_sorted[: min(max(req.top_k * 2, 8), 60)]
            lookahead_win_rates = self.search_engine.search_lookahead_win_rates(
                root_state,
                search_pool,
                depth=req.lookahead_depth,
                branch_factor=5,
                root_win_probs=win_probs,
                pool_hero_lanes=pool_hero_lanes if req.mode == "pick" else None,
                pool_lanes_by_id=pool_lanes_by_id if req.mode == "pick" else None,
            )

            # Re-rank candidates by blending policy prior and adversarial lookahead win rate,
            # while strictly keeping needed-lane candidates ahead of already-filled lanes.
            def rank_score(h_idx: int) -> tuple[int, float]:
                p_score = float(probs[h_idx])
                l_score = lookahead_win_rates.get(h_idx, float(win_probs[h_idx] * 100.0)) / 100.0
                return (is_needed_lane(h_idx), 0.40 * p_score + 0.60 * l_score)

            pool_for_top_k = avail_sorted[: max(req.top_k, len(search_pool))]
            top_indices = sorted(pool_for_top_k, key=rank_score, reverse=True)[: req.top_k]
        else:
            top_indices = avail_sorted[: req.top_k]

        if not pool_only_active:
            top_indices = self._ensure_lane_quota(top_indices, avail_sorted, req.top_k)

        recs: list[HeroRecommendation] = []
        for rank_idx, h_idx in enumerate(top_indices, start=1):
            lookahead_val = (
                lookahead_win_rates.get(h_idx, round(float(win_probs[h_idx] * 100.0), 2)) if req.use_lookahead else None
            )
            if req.mode == "ban":
                triggers = p2b_triggers.get(int(h_idx), [])
                reason: Literal["counter", "combo", "ban_unlock", "protect"] | None = "protect" if triggers else None
            else:
                triggers, reason = self._find_pick_triggers_and_reason(
                    int(h_idx), ally_picks, enemy_picks, unlocked_triggers
                )
            recs.append(
                self._build_hero_recommendation(
                    rank_idx=rank_idx,
                    h_idx=int(h_idx),
                    probs=probs,
                    win_probs=win_probs,
                    ap_row=ap_row,
                    ep_row=ep_row,
                    lookahead_val=lookahead_val,
                    triggered_by=triggers,
                    trigger_reason=reason,
                )
            )

        # While banning, Blue picks next in phase 1 (B1) and Red in phase 2 (R4).
        first_side = req.side if req.mode == "pick" else ("blue" if req.phase == 1 else "red")
        self._settle_next_picks(forecasts, pick_rows, first_side, recs[0] if req.mode == "pick" and recs else None)

        return DraftPredictionResponse(
            architecture=self.architecture,
            mode=req.mode,
            side=req.side,
            phase=req.phase,
            missing_ally_lanes=missing_lanes,
            recommendations=recs,
            ban_unlocked_heroes=ban_unlocked_heroes,
            **self._side_pick_lanes(req, ally_picks, enemy_picks, ally_pick_lanes, enemy_pick_lanes),
            **forecasts,
        )
