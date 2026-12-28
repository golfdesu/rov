"""SOTA model: GPU batcher (with exact simultaneous-pair swap), relational hero GNN,
attention, value heads, and RoVDraftGNNTransformer (including SOTA v2.1 ablation flags).

Loss, calibration, and evaluation live in src/ml/sota_eval.py and are re-exported here.
Re-exported by src.ml.train_sota_model; import from there in scripts and jobs.
"""

from __future__ import annotations

import itertools
import math

import numpy as np
import torch
import torch.nn.functional as F
from torch import nn

from src.ml.sota_common import PERFORMANCE_GLOBAL_LEAGUE_WEIGHTS
from src.ml.sota_eval import (
    CleanMultiheadAttention,
    GPUTensorBatcher,
    calibrate_grouped_value_temperatures,
    calibrate_value_head_temperature,
    compute_policy_step_loss,
    evaluate_sota_model,
)

__all__ = [
    "CleanMultiheadAttention",
    "DraftCrossValueHead",
    "GPUTensorBatcher",
    "RelationalHeroGNN",
    "RoVDraftGNNTransformer",
    "calibrate_grouped_value_temperatures",
    "calibrate_value_head_temperature",
    "compute_policy_step_loss",
    "evaluate_sota_model",
]


class RelationalHeroGNN(nn.Module):
    """2-Layer Multi-Relational Graph Neural Network (R-GCN) over the 130-Hero Graph."""

    def __init__(self, num_heroes, feat_dim, d_model, dropout=0.20, use_channel_gate: bool = False):
        super().__init__()
        self.num_heroes = num_heroes
        self.use_channel_gate = bool(use_channel_gate)
        self.hero_embed = nn.Embedding(num_heroes, d_model)
        self.feat_proj = nn.Sequential(
            nn.Linear(feat_dim, d_model),
            nn.LayerNorm(d_model),
            nn.GELU(),
        )
        self.drop = nn.Dropout(dropout)

        self.w1_self = nn.Linear(d_model, d_model)
        self.w1_cp = nn.Linear(d_model, d_model, bias=False)
        self.w1_syn = nn.Linear(d_model, d_model, bias=False)
        self.w1_cnt = nn.Linear(d_model, d_model, bias=False)
        self.w1_cby = nn.Linear(d_model, d_model, bias=False)
        self.ln1 = nn.LayerNorm(d_model)

        self.w2_self = nn.Linear(d_model, d_model)
        self.w2_cp = nn.Linear(d_model, d_model, bias=False)
        self.w2_syn = nn.Linear(d_model, d_model, bias=False)
        self.w2_cnt = nn.Linear(d_model, d_model, bias=False)
        self.w2_cby = nn.Linear(d_model, d_model, bias=False)
        self.ln2 = nn.LayerNorm(d_model)

        if self.use_channel_gate:
            self.channel_gate = nn.Parameter(torch.zeros(d_model))
        else:
            self.gate = nn.Parameter(torch.tensor(0.0))

    def forward(self, hero_features, adj_cp, adj_syn, adj_cnt, adj_cby):
        ids = torch.arange(self.num_heroes, device=hero_features.device)
        h0 = self.hero_embed(ids) + self.feat_proj(hero_features)

        m1 = (
            self.w1_self(h0)
            + torch.matmul(adj_cp, self.w1_cp(h0))
            + torch.matmul(adj_syn, self.w1_syn(h0))
            + torch.matmul(adj_cnt, self.w1_cnt(h0))
            + torch.matmul(adj_cby, self.w1_cby(h0))
        )
        h1 = self.ln1(h0 + self.drop(F.gelu(m1)))

        m2 = (
            self.w2_self(h1)
            + torch.matmul(adj_cp, self.w2_cp(h1))
            + torch.matmul(adj_syn, self.w2_syn(h1))
            + torch.matmul(adj_cnt, self.w2_cnt(h1))
            + torch.matmul(adj_cby, self.w2_cby(h1))
        )
        h2 = self.ln2(h1 + self.drop(F.gelu(m2)))

        g = torch.sigmoid(self.channel_gate).unsqueeze(0) if self.use_channel_gate else torch.sigmoid(self.gate)
        return (1.0 - g) * h0 + g * h2


class DraftCrossValueHead(nn.Module):
    """Anti-symmetric 5v5 Set-Interaction + Cross-Attention Value Evaluator."""

    def __init__(
        self,
        d_model: int,
        nhead: int = 4,
        dropout: float = 0.20,
        skill_dim: int = 10,
        hero_support: np.ndarray | None = None,
    ):
        super().__init__()
        self.d_model = d_model
        self.seed_token = nn.Parameter(torch.zeros(1, 1, d_model))
        nn.init.normal_(self.seed_token, std=0.02)
        self.team_self_attn = CleanMultiheadAttention(d_model, nhead, dropout=dropout)
        self.cross_attn = CleanMultiheadAttention(d_model, nhead, dropout=dropout)
        self.ln_self = nn.LayerNorm(d_model)
        self.ln_cross = nn.LayerNorm(d_model)
        self.drop = nn.Dropout(dropout)
        state_in_dim = d_model * 4 + skill_dim + 1
        self.state_mlp = nn.Sequential(
            nn.Linear(state_in_dim, d_model),
            nn.LayerNorm(d_model),
            nn.GELU(),
            nn.Dropout(dropout),
            nn.Linear(d_model, 1),
        )
        self.adv_ctx_proj = nn.Linear(d_model * 2, d_model)
        self.adv_ally_proj = nn.Linear(d_model, d_model, bias=False)
        self.adv_enemy_proj = nn.Linear(d_model, d_model, bias=False)
        self.adv_scale = nn.Parameter(torch.tensor(1.0, dtype=torch.float32))
        self.edge_scale = nn.Parameter(torch.tensor([1.0, 1.0, 1.0], dtype=torch.float32))
        supp_tensor = (
            torch.tensor(hero_support, dtype=torch.float32)
            if hero_support is not None
            else torch.ones(130, dtype=torch.float32)
        )
        self.register_buffer("hero_support", supp_tensor)
        self.register_buffer("win_logit_scale", torch.tensor(1.0, dtype=torch.float32))

    def _gather_team_set(
        self, picks_vec: torch.Tensor, H_gnn: torch.Tensor
    ) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor]:
        B = picks_vec.size(0)
        vals, idx = torch.topk(picks_vec, k=5, dim=-1)
        valid = vals > 0.5
        hero_embs = H_gnn[idx] * valid.unsqueeze(-1).float()
        seed = self.seed_token.expand(B, 1, -1)
        set_seq = torch.cat([seed, hero_embs], dim=1)
        seed_pad = torch.zeros((B, 1), dtype=torch.bool, device=picks_vec.device)
        return set_seq, torch.cat([seed_pad, ~valid], dim=1), valid

    @staticmethod
    def _masked_mean(seq: torch.Tensor, pad_mask: torch.Tensor) -> torch.Tensor:
        valid_f = (~pad_mask).unsqueeze(-1).float()
        return (seq * valid_f).sum(dim=1) / torch.clamp(valid_f.sum(dim=1), min=1.0)

    def forward(
        self,
        H_gnn: torch.Tensor,
        ally_picks_vec: torch.Tensor,
        enemy_picks_vec: torch.Tensor,
        ally_skills: torch.Tensor,
        enemy_skills: torch.Tensor,
        joint_state: torch.Tensor,
        is_pick: torch.Tensor,
        hero_base_win_adv: torch.Tensor,
        syn_score: torch.Tensor,
        cnt_score: torch.Tensor,
    ) -> torch.Tensor:
        H_gnn_v = H_gnn.detach()
        joint_v = joint_state.detach()
        a_seq, a_pad, a_valid = self._gather_team_set(ally_picks_vec, H_gnn_v)
        e_seq, e_pad, e_valid = self._gather_team_set(enemy_picks_vec, H_gnn_v)
        a_ctx = self.ln_self(a_seq + self.drop(self.team_self_attn(a_seq, a_seq, a_seq, key_padding_mask=a_pad)))
        e_ctx = self.ln_self(e_seq + self.drop(self.team_self_attn(e_seq, e_seq, e_seq, key_padding_mask=e_pad)))
        a_cross = self.ln_cross(a_ctx + self.drop(self.cross_attn(a_ctx, e_ctx, e_ctx, key_padding_mask=e_pad)))
        e_cross = self.ln_cross(e_ctx + self.drop(self.cross_attn(e_ctx, a_ctx, a_ctx, key_padding_mask=a_pad)))
        a_rep = self._masked_mean(a_cross, a_pad)
        e_rep = self._masked_mean(e_cross, e_pad)
        a_cnt = a_valid.float().sum(dim=1, keepdim=True) / 5.0
        e_cnt = e_valid.float().sum(dim=1, keepdim=True) / 5.0
        in_ae = torch.cat(
            [a_rep, e_rep, a_rep - e_rep, a_rep * e_rep, ally_skills - enemy_skills, a_cnt - e_cnt], dim=-1
        )
        in_ea = torch.cat(
            [e_rep, a_rep, e_rep - a_rep, e_rep * a_rep, enemy_skills - ally_skills, e_cnt - a_cnt], dim=-1
        )
        v_state = 0.5 * (self.state_mlp(in_ae) - self.state_mlp(in_ea))
        scale = 1.0 / math.sqrt(self.d_model)
        adv_query = self.adv_ctx_proj(joint_v) + self.adv_ally_proj(a_rep) - self.adv_enemy_proj(e_rep)
        neural_adv = 1.5 * torch.tanh(
            torch.matmul(adv_query, H_gnn_v.t()) * (scale * torch.clamp(self.adv_scale, min=0.1, max=2.0))
        )
        es = self.edge_scale
        pick_win_edge = es[0] * hero_base_win_adv.unsqueeze(0) + es[1] * syn_score + es[2] * cnt_score
        ban_win_edge = -0.5 * es[0] * hero_base_win_adv.unsqueeze(0) - 0.67 * es[2] * cnt_score
        domain_win_edge = torch.where(is_pick, pick_win_edge, ban_win_edge)
        raw_q = v_state + self.hero_support.unsqueeze(0) * (neural_adv + domain_win_edge)
        return raw_q * self.win_logit_scale


class RoVDraftGNNTransformer(nn.Module):
    """Multi-Relational Hero GNN + Draft Sequence Transformer + Dual Policy-Value Head."""

    def __init__(
        self,
        num_heroes,
        hero_features,
        lane_probs,
        graphs,
        priors,
        d_model=64,
        nhead=4,
        num_layers=2,
        dropout=0.20,
        neural_scale=0.65,
        use_cross_value_head=False,
        use_global_ban_context=False,
        pre_norm: bool = False,
        cosine_policy: bool = False,
        use_ban_unlock_edges: bool = False,
        use_dual_global_ban: bool = False,
        max_neural_temp: float = 1.50,
        use_anti_sym_value: bool = False,
        *,
        use_v21_ban2_features: bool = False,
        use_bipartite_lane_deficit: bool = False,
        use_channel_gnn_gate: bool = False,
        omit_dead_value_head: bool = False,
        use_dueling_centering: bool = False,
        use_skew_sym_value: bool = False,
        skew_sym_rank: int = 8,
        use_grouped_value_calibration: bool = False,
    ):
        super().__init__()
        self.num_heroes = num_heroes
        self.d_model = d_model
        self.dropout_rate = dropout
        self.neural_scale_init = neural_scale
        self.use_cross_value_head = bool(use_cross_value_head)
        self.use_global_ban_context = bool(use_global_ban_context)
        self.pre_norm = bool(pre_norm)
        self.cosine_policy = bool(cosine_policy)
        self.use_ban_unlock_edges = bool(use_ban_unlock_edges)
        self.use_dual_global_ban = bool(use_dual_global_ban)
        self.max_neural_temp = float(max_neural_temp)
        self.use_anti_sym_value = bool(use_anti_sym_value)
        self.use_v21_ban2_features = bool(use_v21_ban2_features)
        self.use_bipartite_lane_deficit = bool(use_bipartite_lane_deficit)
        self.use_channel_gnn_gate = bool(use_channel_gnn_gate)
        self.omit_dead_value_head = bool(omit_dead_value_head)
        self.use_dueling_centering = bool(use_dueling_centering)
        self.use_skew_sym_value = bool(use_skew_sym_value)
        self.skew_sym_rank = int(skew_sym_rank)
        self.use_grouped_value_calibration = bool(use_grouped_value_calibration)

        zeros_mat = np.zeros((num_heroes, num_heroes), dtype=np.float32)
        zeros_vec = np.zeros(num_heroes, dtype=np.float32)

        self.register_buffer("hero_features", torch.tensor(hero_features, dtype=torch.float32))
        self.register_buffer("lane_probs", torch.tensor(lane_probs, dtype=torch.float32))
        self.register_buffer("skill_matrix", torch.tensor(graphs["skill_matrix"], dtype=torch.float32))
        self.register_buffer("adj_copick", torch.tensor(graphs["adj_copick"], dtype=torch.float32))
        self.register_buffer("adj_synergy", torch.tensor(graphs["adj_synergy"], dtype=torch.float32))
        self.register_buffer("adj_counter", torch.tensor(graphs["adj_counter"], dtype=torch.float32))
        self.register_buffer("adj_countered_by", torch.tensor(graphs["adj_countered_by"], dtype=torch.float32))

        self.register_buffer("co_pick_mat", torch.tensor(graphs["co_pick_mat"], dtype=torch.float32))
        self.register_buffer("counter_pick_mat", torch.tensor(graphs["counter_pick_mat"], dtype=torch.float32))
        self.register_buffer("ban_target_mat", torch.tensor(graphs["ban_target_mat"], dtype=torch.float32))
        self.register_buffer("synergy_mat", torch.tensor(graphs["synergy_mat"], dtype=torch.float32))
        self.register_buffer("counter_mat", torch.tensor(graphs["counter_mat"], dtype=torch.float32))
        if self.use_ban_unlock_edges:
            self.register_buffer(
                "ban_unlock_mat", torch.tensor(graphs.get("ban_unlock_mat", zeros_mat), dtype=torch.float32)
            )
            self.register_buffer(
                "ban_chain_mat", torch.tensor(graphs.get("ban_chain_mat", zeros_mat), dtype=torch.float32)
            )
            self.w_ban_edges = nn.Parameter(torch.zeros(3, dtype=torch.float32))

        self.register_buffer("pick_log_prior", torch.tensor(priors["pick_log_prior"], dtype=torch.float32))
        self.register_buffer("ban_p1_log_prior", torch.tensor(priors["ban_p1_log_prior"], dtype=torch.float32))
        self.register_buffer("ban_p2_log_prior", torch.tensor(priors["ban_p2_log_prior"], dtype=torch.float32))
        self.register_buffer("pick_2026_log_prior", torch.tensor(priors["pick_2026_log_prior"], dtype=torch.float32))
        self.register_buffer(
            "ban_p1_2026_log_prior", torch.tensor(priors["ban_p1_2026_log_prior"], dtype=torch.float32)
        )
        self.register_buffer(
            "ban_p2_2026_log_prior", torch.tensor(priors["ban_p2_2026_log_prior"], dtype=torch.float32)
        )
        self.register_buffer("hero_base_win_adv", torch.tensor(priors["hero_base_win_adv"], dtype=torch.float32))
        if self.use_v21_ban2_features:
            self.register_buffer("protect_mat", torch.tensor(graphs.get("protect_mat", zeros_mat), dtype=torch.float32))
            self.register_buffer(
                "ban_p1_exposure_log_prior",
                torch.tensor(priors.get("ban_p1_exposure_log_prior", priors["ban_p1_log_prior"]), dtype=torch.float32),
            )
            self.register_buffer(
                "ban_p2_exposure_log_prior",
                torch.tensor(priors.get("ban_p2_exposure_log_prior", priors["ban_p2_log_prior"]), dtype=torch.float32),
            )
            self.register_buffer(
                "pick_momentum", torch.tensor(priors.get("pick_momentum", zeros_vec), dtype=torch.float32)
            )
            self.register_buffer(
                "ban_p1_momentum", torch.tensor(priors.get("ban_p1_momentum", zeros_vec), dtype=torch.float32)
            )
            self.register_buffer(
                "ban_p2_momentum", torch.tensor(priors.get("ban_p2_momentum", zeros_vec), dtype=torch.float32)
            )
            self.w_ban2_v21 = nn.Parameter(torch.zeros(6, dtype=torch.float32))
            self.w_momentum = nn.Parameter(torch.zeros(3, dtype=torch.float32))
            self.w_ban_win_v21 = nn.Parameter(torch.zeros(3, dtype=torch.float32))

        if self.use_bipartite_lane_deficit:
            perms = list(itertools.permutations(range(5)))
            perm_t = torch.tensor(perms, dtype=torch.long)
            perm_oh = F.one_hot(perm_t, num_classes=5).float().view(120, 25)
            slot_offsets = torch.arange(5, dtype=torch.long).unsqueeze(0) * 5
            gather_idx = (slot_offsets + perm_t).reshape(600)
            self.register_buffer("perm_5", perm_t)
            self.register_buffer("perm_one_hot", perm_oh)
            self.register_buffer("perm_gather_idx", gather_idx)

        self.has_league_conditioning = "league_pick_log_priors" in priors
        if self.has_league_conditioning:
            self.register_buffer(
                "league_pick_log_priors", torch.tensor(priors["league_pick_log_priors"], dtype=torch.float32)
            )
            self.register_buffer(
                "league_ban_p1_log_priors", torch.tensor(priors["league_ban_p1_log_priors"], dtype=torch.float32)
            )
            self.register_buffer(
                "league_ban_p2_log_priors", torch.tensor(priors["league_ban_p2_log_priors"], dtype=torch.float32)
            )

        self.gnn = RelationalHeroGNN(
            num_heroes, hero_features.shape[1], d_model, dropout=dropout, use_channel_gate=self.use_channel_gnn_gate
        )
        self.token_type_embed = nn.Embedding(5, d_model, padding_idx=0)
        self.step_pos_embed = nn.Embedding(18, d_model)

        self.meta_dim = 11 if self.has_league_conditioning else 7
        gb_dim = (d_model + 12) if self.use_dual_global_ban else ((d_model + 6) if self.use_global_ban_context else 0)
        macro_dim = 4 * d_model + 10 + 20 + self.meta_dim + gb_dim
        self.cls_proj = nn.Sequential(
            nn.Linear(macro_dim, d_model * 2),
            nn.LayerNorm(d_model * 2),
            nn.GELU(),
            nn.Dropout(dropout),
            nn.Linear(d_model * 2, d_model),
            nn.LayerNorm(d_model),
        )
        encoder_layer = nn.TransformerEncoderLayer(
            d_model=d_model,
            nhead=nhead,
            dim_feedforward=d_model * 2,
            dropout=dropout,
            activation="gelu",
            batch_first=True,
            norm_first=self.pre_norm,
        )
        self.transformer = nn.TransformerEncoder(encoder_layer, num_layers=num_layers)
        self.joint_drop = nn.Dropout(dropout)

        def _make_query_head():
            layers = [nn.Dropout(dropout), nn.Linear(d_model * 2, d_model), nn.LayerNorm(d_model)]
            if not self.cosine_policy:
                layers.append(nn.GELU())
            return nn.Sequential(*layers)

        self.pick_query = _make_query_head()
        self.ban1_query = _make_query_head()
        self.ban2_query = _make_query_head()
        self.neural_temp = nn.Parameter(torch.tensor([neural_scale, neural_scale, neural_scale], dtype=torch.float32))
        if self.use_dual_global_ban:
            self.w_pinch = nn.Parameter(torch.zeros(2, dtype=torch.float32))

        if self.has_league_conditioning:
            self.w_pick = nn.Parameter(
                torch.tensor([0.35, 0.35, 2.30, 0.00, 1.25, 0.85, 0.00, 0.90, 0.35], dtype=torch.float32)
            )
            self.w_ban1 = nn.Parameter(
                torch.tensor([0.30, 0.45, 0.00, 0.15, 0.20, 0.20, 0.30, -0.40, 0.35], dtype=torch.float32)
            )
            self.w_ban2 = nn.Parameter(
                torch.tensor([0.25, 0.40, 0.00, 1.95, 0.35, 0.30, 1.15, -0.60, 0.30], dtype=torch.float32)
            )
        else:
            self.w_pick = nn.Parameter(
                torch.tensor([0.45, 0.55, 2.30, 0.00, 1.25, 0.85, 0.00, 0.90], dtype=torch.float32)
            )
            self.w_ban1 = nn.Parameter(
                torch.tensor([0.40, 0.65, 0.00, 0.15, 0.20, 0.20, 0.30, -0.40], dtype=torch.float32)
            )
            self.w_ban2 = nn.Parameter(
                torch.tensor([0.35, 0.55, 0.00, 1.95, 0.35, 0.30, 1.15, -0.60], dtype=torch.float32)
            )

        if not (self.use_anti_sym_value and self.omit_dead_value_head):
            self.state_value_head = nn.Sequential(
                nn.Linear(d_model * 2, 64),
                nn.LayerNorm(64),
                nn.GELU(),
                nn.Dropout(dropout),
                nn.Linear(64, 1),
            )
        self.action_adv_proj = nn.Linear(d_model * 2, d_model)
        if self.use_cross_value_head:
            self.cross_value_head = DraftCrossValueHead(
                d_model=d_model,
                nhead=nhead,
                dropout=dropout,
                skill_dim=int(self.skill_matrix.size(1)),
                hero_support=priors.get("hero_support", np.ones(num_heroes, dtype=np.float32)),
            )
        if self.use_anti_sym_value:
            self.register_buffer(
                "hero_support",
                torch.tensor(priors.get("hero_support", np.ones(num_heroes, dtype=np.float32)), dtype=torch.float32),
            )
            self.register_buffer("win_logit_scale", torch.tensor(1.0, dtype=torch.float32))
            anti_in = 2 * d_model + int(self.skill_matrix.size(1)) + int(self.lane_probs.size(1))
            self.anti_sym_mlp = nn.Sequential(
                nn.Linear(anti_in, 64),
                nn.LayerNorm(64),
                nn.GELU(),
                nn.Dropout(dropout),
                nn.Linear(64, 1),
            )
            self.win_edge_scale = nn.Parameter(torch.tensor([1.0, 1.5, 1.5], dtype=torch.float32))
        if self.use_skew_sym_value:
            team_repr_dim = d_model + int(self.skill_matrix.size(1)) + int(self.lane_probs.size(1))
            self.skew_u = nn.Linear(team_repr_dim, self.skew_sym_rank, bias=False)
            self.skew_v = nn.Linear(team_repr_dim, self.skew_sym_rank, bias=False)
            self.skew_gate = nn.Parameter(torch.zeros(1, dtype=torch.float32))
        if self.use_grouped_value_calibration:
            self.register_buffer("win_logit_group_scales", torch.ones(5, dtype=torch.float32))
        self._cached_h_gnn: torch.Tensor | None = None

    def invalidate_gnn_cache(self) -> None:
        self._cached_h_gnn = None

    def precompute_gnn_embeddings(self) -> torch.Tensor:
        with torch.no_grad():
            self._cached_h_gnn = self.gnn(
                self.hero_features, self.adj_copick, self.adj_synergy, self.adj_counter, self.adj_countered_by
            ).detach()
        return self._cached_h_gnn

    def train(self, mode: bool = True):
        if mode:
            self._cached_h_gnn = None
        return super().train(mode)

    def _apply(self, fn):
        self._cached_h_gnn = None
        return super()._apply(fn)

    def _compute_missing_lanes(self, picks_vec: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor]:
        """Return (lane_occupancy, missing_lanes) using soft 1-to-1 bipartite assignment when enabled."""
        if not self.use_bipartite_lane_deficit:
            occ = torch.matmul(picks_vec, self.lane_probs)
            return occ, torch.clamp(1.0 - occ, min=0.0, max=1.0)
        vals, ids = torch.topk(picks_vec, k=5, dim=-1)
        p_lanes = self.lane_probs[ids] * vals.unsqueeze(-1)  # (B, 5, 5)
        p_flat = p_lanes.reshape(p_lanes.size(0), 25)
        perm_scores = torch.index_select(p_flat, 1, self.perm_gather_idx).view(-1, 120, 5)
        log_total = (torch.log(perm_scores.clamp_min(1e-2)) * vals.unsqueeze(1)).sum(dim=-1)
        assign_w = torch.softmax(log_total / 0.50, dim=-1)  # (B, 120)
        w_slots = torch.matmul(assign_w, self.perm_one_hot).view(-1, 5, 5)  # (B, 5, 5)
        occ = (w_slots * vals.unsqueeze(-1)).sum(dim=1)  # (B, 5); sum == vals.sum() exactly
        return occ, torch.clamp(1.0 - occ, min=0.0, max=1.0)

    def forward(
        self,
        ally_picks_vec,
        enemy_picks_vec,
        ally_bans_vec,
        enemy_bans_vec,
        unavailable_mask,
        tok_heroes,
        tok_types,
        tok_steps,
        tok_pad_mask,
        meta_ctx,
        action_type,
        phase,
        ally_gb_vec=None,
        enemy_gb_vec=None,
    ):
        B = ally_picks_vec.size(0)
        device = ally_picks_vec.device

        if meta_ctx.size(-1) > self.meta_dim:
            meta_ctx_macro = meta_ctx[:, : self.meta_dim]
        elif meta_ctx.size(-1) < self.meta_dim:
            default_lg = (
                torch.tensor(PERFORMANCE_GLOBAL_LEAGUE_WEIGHTS, dtype=meta_ctx.dtype, device=device)
                .unsqueeze(0)
                .expand(B, -1)
            )
            meta_ctx_macro = torch.cat([meta_ctx, default_lg], dim=-1)
        else:
            meta_ctx_macro = meta_ctx

        if not self.training and self._cached_h_gnn is not None and self._cached_h_gnn.device == device:
            H_gnn = self._cached_h_gnn
        else:
            H_gnn = self.gnn(
                self.hero_features, self.adj_copick, self.adj_synergy, self.adj_counter, self.adj_countered_by
            )

        ally_p_emb = torch.matmul(ally_picks_vec, H_gnn)
        enemy_p_emb = torch.matmul(enemy_picks_vec, H_gnn)
        ally_b_emb = torch.matmul(ally_bans_vec, H_gnn)
        enemy_b_emb = torch.matmul(enemy_bans_vec, H_gnn)

        ally_lanes, ally_missing_lanes = self._compute_missing_lanes(ally_picks_vec)
        enemy_lanes, enemy_missing_lanes = self._compute_missing_lanes(enemy_picks_vec)
        ally_skills = torch.matmul(ally_picks_vec, self.skill_matrix) * 0.2
        enemy_skills = torch.matmul(enemy_picks_vec, self.skill_matrix) * 0.2

        macro_parts = [
            ally_p_emb,
            enemy_p_emb,
            ally_b_emb,
            enemy_b_emb,
            ally_missing_lanes,
            enemy_missing_lanes,
            ally_skills,
            enemy_skills,
            meta_ctx_macro,
        ]
        egb_lanes = None
        if self.use_dual_global_ban:
            board_used = (
                (ally_picks_vec > 0.5) | (enemy_picks_vec > 0.5) | (ally_bans_vec > 0.5) | (enemy_bans_vec > 0.5)
            )
            not_board = (~board_used).float()
            acting_gb = (unavailable_mask & ~board_used).float()
            if ally_gb_vec is None or enemy_gb_vec is None:
                is_pick_f = (action_type == 1).unsqueeze(-1).float()
                agb, egb = acting_gb * is_pick_f, acting_gb * (1.0 - is_pick_f)
            else:
                agb, egb = ally_gb_vec.float() * not_board, enemy_gb_vec.float() * not_board
            acting_gb_emb = torch.matmul(acting_gb, H_gnn) * 0.1
            agb_lanes = torch.clamp(torch.matmul(agb, self.lane_probs) / 3.0, min=0.0, max=2.0)
            agb_count = torch.clamp(agb.sum(dim=-1, keepdim=True) / 25.0, min=0.0, max=1.5)
            egb_lanes = torch.clamp(torch.matmul(egb, self.lane_probs) / 3.0, min=0.0, max=2.0)
            egb_count = torch.clamp(egb.sum(dim=-1, keepdim=True) / 25.0, min=0.0, max=1.5)
            macro_parts.extend([acting_gb_emb, agb_lanes, agb_count, egb_lanes, egb_count])
        elif self.use_global_ban_context:
            board_used = (
                (ally_picks_vec > 0.5) | (enemy_picks_vec > 0.5) | (ally_bans_vec > 0.5) | (enemy_bans_vec > 0.5)
            )
            acting_gb_vec = (unavailable_mask & ~board_used).float()
            gb_emb = torch.matmul(acting_gb_vec, H_gnn) * 0.1
            gb_lanes = torch.clamp(torch.matmul(acting_gb_vec, self.lane_probs) / 3.0, min=0.0, max=2.0)
            gb_count = torch.clamp(acting_gb_vec.sum(dim=-1, keepdim=True) / 25.0, min=0.0, max=1.5)
            macro_parts.extend([gb_emb, gb_lanes, gb_count])

        cls_tok = self.cls_proj(torch.cat(macro_parts, dim=-1))
        hist_tokens = (H_gnn[tok_heroes] + self.token_type_embed(tok_types) + self.step_pos_embed(tok_steps)) * (
            (~tok_pad_mask).unsqueeze(-1).float()
        )
        seq_in = torch.cat([cls_tok.unsqueeze(1), hist_tokens], dim=1)
        full_pad_mask = torch.cat([torch.zeros((B, 1), dtype=torch.bool, device=device), tok_pad_mask], dim=1)
        trans_cls = self.transformer(seq_in, src_key_padding_mask=full_pad_mask)[:, 0, :]
        joint_state = self.joint_drop(torch.cat([trans_cls, cls_tok], dim=-1))

        scale = 1.0 / math.sqrt(self.d_model)
        if self.cosine_policy:
            _l2 = lambda x: x / torch.sqrt(torch.clamp((x * x).sum(dim=-1, keepdim=True), min=1e-12))  # noqa: E731
            H_unit = _l2(H_gnn)
            cos_scale = math.sqrt(self.d_model)
            temps = torch.clamp(self.neural_temp, min=0.10, max=4.00)
            neural_pick_logits = torch.matmul(_l2(self.pick_query(joint_state)), H_unit.t()) * (cos_scale * temps[0])
            neural_ban1_logits = torch.matmul(_l2(self.ban1_query(joint_state)), H_unit.t()) * (cos_scale * temps[1])
            neural_ban2_logits = torch.matmul(_l2(self.ban2_query(joint_state)), H_unit.t()) * (cos_scale * temps[2])
        else:
            temps = torch.clamp(self.neural_temp, min=0.10, max=self.max_neural_temp)
            neural_pick_logits = torch.matmul(self.pick_query(joint_state), H_gnn.t()) * (scale * temps[0])
            neural_ban1_logits = torch.matmul(self.ban1_query(joint_state), H_gnn.t()) * (scale * temps[1])
            neural_ban2_logits = torch.matmul(self.ban2_query(joint_state), H_gnn.t()) * (scale * temps[2])

        ally_lane_fit = torch.matmul(ally_missing_lanes, self.lane_probs.t())
        enemy_lane_fit = torch.matmul(enemy_missing_lanes, self.lane_probs.t())
        copick_score = torch.matmul(ally_picks_vec, self.co_pick_mat.t())
        counter_pick_score = torch.matmul(enemy_picks_vec, self.counter_pick_mat.t())
        ban_target_score = torch.matmul(enemy_picks_vec, self.ban_target_mat.t())
        syn_score = torch.matmul(ally_picks_vec, self.synergy_mat.t())
        cnt_score = torch.matmul(enemy_picks_vec, self.counter_mat.t())
        syn_plus_cnt = syn_score + cnt_score

        wp, wb1, wb2 = self.w_pick, self.w_ban1, self.w_ban2
        pick_logits = (
            neural_pick_logits
            + wp[0] * self.pick_log_prior.unsqueeze(0)
            + wp[1] * self.pick_2026_log_prior.unsqueeze(0)
            + wp[2] * ally_lane_fit
            + wp[3] * enemy_lane_fit
            + wp[4] * copick_score
            + wp[5] * counter_pick_score
            + wp[6] * ban_target_score
            + wp[7] * syn_plus_cnt
        )
        ban1_logits = (
            neural_ban1_logits
            + wb1[0] * self.ban_p1_log_prior.unsqueeze(0)
            + wb1[1] * self.ban_p1_2026_log_prior.unsqueeze(0)
            + wb1[2] * ally_lane_fit
            + wb1[3] * enemy_lane_fit
            + wb1[4] * copick_score
            + wb1[5] * counter_pick_score
            + wb1[6] * ban_target_score
            + wb1[7] * syn_plus_cnt
        )
        ban2_logits = (
            neural_ban2_logits
            + wb2[0] * self.ban_p2_log_prior.unsqueeze(0)
            + wb2[1] * self.ban_p2_2026_log_prior.unsqueeze(0)
            + wb2[2] * ally_lane_fit
            + wb2[3] * enemy_lane_fit
            + wb2[4] * copick_score
            + wb2[5] * counter_pick_score
            + wb2[6] * ban_target_score
            + wb2[7] * syn_plus_cnt
        )

        if self.has_league_conditioning and wp.numel() >= 9:
            lw = meta_ctx_macro[:, 7:11]
            pick_logits = pick_logits + wp[8] * torch.matmul(lw, self.league_pick_log_priors)
            ban1_logits = ban1_logits + wb1[8] * torch.matmul(lw, self.league_ban_p1_log_priors)
            ban2_logits = ban2_logits + wb2[8] * torch.matmul(lw, self.league_ban_p2_log_priors)

        if self.use_ban_unlock_edges:
            pick_logits = (
                pick_logits
                + self.w_ban_edges[0] * torch.matmul(ally_bans_vec, self.ban_unlock_mat.t())
                + self.w_ban_edges[1] * torch.matmul(enemy_bans_vec, self.ban_unlock_mat.t())
            )
            all_bans_vec = torch.clamp(ally_bans_vec + enemy_bans_vec, max=1.0)
            ban1_logits = ban1_logits + self.w_ban_edges[2] * torch.matmul(all_bans_vec, self.ban_chain_mat.t())

        if self.use_dual_global_ban and egb_lanes is not None:
            enemy_pinch_fit = torch.matmul(egb_lanes * enemy_missing_lanes, self.lane_probs.t())
            pick_logits = pick_logits + self.w_pinch[0] * enemy_pinch_fit
            ban1_logits = ban1_logits + self.w_pinch[1] * enemy_pinch_fit
            ban2_logits = ban2_logits + self.w_pinch[1] * enemy_pinch_fit

        enemy_synergy_v21 = None
        threat_to_ally_v21 = None
        if self.use_v21_ban2_features:
            enemy_copick = torch.matmul(enemy_picks_vec, self.co_pick_mat.t())
            enemy_synergy_v21 = torch.matmul(enemy_picks_vec, self.synergy_mat.t())
            threat_to_ally_v21 = torch.matmul(ally_picks_vec, self.counter_mat.t())
            protect_score = torch.matmul(ally_picks_vec, self.protect_mat.t())
            ban_p1_exp_diff = (self.ban_p1_exposure_log_prior - self.ban_p1_log_prior).unsqueeze(0)
            ban_p2_exp_diff = (self.ban_p2_exposure_log_prior - self.ban_p2_log_prior).unsqueeze(0)
            wb21 = self.w_ban2_v21
            ban2_logits = (
                ban2_logits
                + wb21[0] * enemy_copick
                + wb21[1] * enemy_synergy_v21
                + wb21[2] * threat_to_ally_v21
                + wb21[3] * protect_score
                + wb21[4] * ban_p2_exp_diff
                + wb21[5] * self.ban_p2_momentum.unsqueeze(0)
            )
            pick_logits = pick_logits + self.w_momentum[0] * self.pick_momentum.unsqueeze(0)
            ban1_logits = (
                ban1_logits
                + self.w_momentum[1] * self.ban_p1_momentum.unsqueeze(0)
                + self.w_momentum[2] * ban_p1_exp_diff
            )

        is_pick = (action_type == 1).unsqueeze(-1)
        is_phase2 = (phase == 2).unsqueeze(-1)
        policy_logits = torch.where(is_pick, pick_logits, torch.where(is_phase2, ban2_logits, ban1_logits))
        policy_logits = policy_logits.masked_fill(unavailable_mask, -1e4)

        if self.use_cross_value_head:
            q_win_logits = self.cross_value_head(
                H_gnn=H_gnn,
                ally_picks_vec=ally_picks_vec,
                enemy_picks_vec=enemy_picks_vec,
                ally_skills=ally_skills,
                enemy_skills=enemy_skills,
                joint_state=joint_state,
                is_pick=is_pick,
                hero_base_win_adv=self.hero_base_win_adv,
                syn_score=syn_score,
                cnt_score=cnt_score,
            )
        elif self.use_anti_sym_value:
            diff_ae = torch.cat(
                [
                    (ally_p_emb - enemy_p_emb).detach(),
                    (ally_b_emb - enemy_b_emb).detach(),
                    ally_skills - enemy_skills,
                    ally_lanes - enemy_lanes,
                ],
                dim=-1,
            )
            v_state = 0.5 * (self.anti_sym_mlp(diff_ae) - self.anti_sym_mlp(-diff_ae))
            if self.use_skew_sym_value:
                a_norm = ally_p_emb.detach() / torch.clamp(ally_picks_vec.sum(dim=-1, keepdim=True), min=1.0)
                e_norm = enemy_p_emb.detach() / torch.clamp(enemy_picks_vec.sum(dim=-1, keepdim=True), min=1.0)
                repr_a = torch.cat([a_norm, ally_skills, ally_lanes], dim=-1)
                repr_b = torch.cat([e_norm, enemy_skills, enemy_lanes], dim=-1)
                z_skew = (self.skew_u(repr_a) * self.skew_v(repr_b)).sum(dim=-1, keepdim=True) - (
                    self.skew_u(repr_b) * self.skew_v(repr_a)
                ).sum(dim=-1, keepdim=True)
                v_state = v_state + self.skew_gate * torch.tanh(z_skew)
            neural_adv = torch.matmul(self.action_adv_proj(joint_state.detach()), H_gnn.detach().t()) * scale
            es = self.win_edge_scale
            pick_win_edge = es[0] * self.hero_base_win_adv.unsqueeze(0) + es[1] * syn_score + es[2] * cnt_score
            ban_win_edge = -0.5 * es[0] * self.hero_base_win_adv.unsqueeze(0) - 0.67 * es[2] * cnt_score
            if self.use_v21_ban2_features and enemy_synergy_v21 is not None and threat_to_ally_v21 is not None:
                gw = self.w_ban_win_v21
                ban_win_edge = (
                    ban_win_edge + gw[0] * enemy_synergy_v21 + gw[1] * threat_to_ally_v21 + gw[2] * enemy_lane_fit
                )
            domain_win_edge = torch.where(is_pick, pick_win_edge, ban_win_edge)
            cand_adv = self.hero_support.unsqueeze(0) * (0.35 * torch.tanh(neural_adv) + domain_win_edge)
            if self.use_dueling_centering:
                legal_f = (~unavailable_mask).to(cand_adv.dtype)
                legal_mean = (cand_adv * legal_f).sum(dim=-1, keepdim=True) / legal_f.sum(
                    dim=-1, keepdim=True
                ).clamp_min(1.0)
                cand_adv = cand_adv - legal_mean
            raw_q = v_state + cand_adv
            q_win_logits = raw_q * self.win_logit_scale
        else:
            v_state = self.state_value_head(joint_state)
            neural_adv = torch.matmul(self.action_adv_proj(joint_state), H_gnn.t()) * scale
            pick_win_edge = self.hero_base_win_adv.unsqueeze(0) + 1.5 * syn_score + 1.5 * cnt_score
            ban_win_edge = -0.5 * self.hero_base_win_adv.unsqueeze(0) - 1.0 * cnt_score
            if self.use_v21_ban2_features and enemy_synergy_v21 is not None and threat_to_ally_v21 is not None:
                gw = self.w_ban_win_v21
                ban_win_edge = (
                    ban_win_edge + gw[0] * enemy_synergy_v21 + gw[1] * threat_to_ally_v21 + gw[2] * enemy_lane_fit
                )
            domain_win_edge = torch.where(is_pick, pick_win_edge, ban_win_edge)
            cand_adv = 0.35 * torch.tanh(neural_adv) + domain_win_edge
            if self.use_dueling_centering:
                legal_f = (~unavailable_mask).to(cand_adv.dtype)
                legal_mean = (cand_adv * legal_f).sum(dim=-1, keepdim=True) / legal_f.sum(
                    dim=-1, keepdim=True
                ).clamp_min(1.0)
                cand_adv = cand_adv - legal_mean
            q_win_logits = v_state + cand_adv

        if self.use_grouped_value_calibration:
            is_pick_i = (action_type == 1).long()
            is_p2_i = (phase == 2).long()
            is_term_i = (meta_ctx[:, 0] > (16.5 / 17.0)).long()
            group_idx = torch.where(
                is_p2_i == 0,
                is_pick_i,
                torch.where(
                    is_pick_i == 0,
                    torch.full_like(is_pick_i, 2),
                    torch.where(is_term_i == 1, torch.full_like(is_pick_i, 4), torch.full_like(is_pick_i, 3)),
                ),
            )
            q_win_logits = q_win_logits * self.win_logit_group_scales[group_idx].unsqueeze(1)

        return policy_logits, q_win_logits
