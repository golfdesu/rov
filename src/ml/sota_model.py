"""SOTA model: GPU batcher, relational hero GNN, attention, value head, RoVDraftGNNTransformer,
policy loss, value-head temperature calibration and vectorized evaluation.

Re-exported by src.ml.train_sota_model; import from there in scripts and jobs.
"""

import math

import numpy as np
import torch
import torch.nn.functional as F
from torch import nn
from torch.utils.data import TensorDataset

from src.ml.sota_common import (
    PERFORMANCE_GLOBAL_LEAGUE_WEIGHTS,
)


class GPUTensorBatcher:
    """Zero-overhead in-VRAM mini-batcher for fast H100 training and Optuna HPO."""

    def __init__(self, dataset: TensorDataset, batch_size: int, shuffle: bool, device: torch.device):
        self.tensors = [t.to(device, non_blocking=True) for t in dataset.tensors]
        self.n = self.tensors[0].size(0)
        self.batch_size = batch_size
        self.shuffle = shuffle
        self.device = device

    def __len__(self):
        return (self.n + self.batch_size - 1) // self.batch_size

    def __iter__(self):
        if self.shuffle:
            perm = torch.randperm(self.n, device=self.device)
            for i in range(0, self.n, self.batch_size):
                idx = perm[i : i + self.batch_size]
                yield [t[idx] for t in self.tensors]
        else:
            for i in range(0, self.n, self.batch_size):
                yield [t[i : i + self.batch_size] for t in self.tensors]


class RelationalHeroGNN(nn.Module):
    """
    2-Layer Multi-Relational Graph Neural Network (R-GCN) over the 130-Hero Graph.
    """

    def __init__(self, num_heroes, feat_dim, d_model, dropout=0.20):
        super().__init__()
        self.num_heroes = num_heroes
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

        g = torch.sigmoid(self.gate)
        return (1.0 - g) * h0 + g * h2


class CleanMultiheadAttention(nn.Module):
    """ONNX-safe explicit MultiheadAttention without nested-tensor or C++ fastpath ops."""

    def __init__(self, d_model: int, nhead: int, dropout: float = 0.20):
        super().__init__()
        if d_model % nhead != 0:
            raise ValueError(f"d_model={d_model} must be divisible by nhead={nhead}")
        self.d_model = d_model
        self.nhead = nhead
        self.head_dim = d_model // nhead
        self.scale = 1.0 / math.sqrt(self.head_dim)
        self.q_proj = nn.Linear(d_model, d_model)
        self.k_proj = nn.Linear(d_model, d_model)
        self.v_proj = nn.Linear(d_model, d_model)
        self.out_proj = nn.Linear(d_model, d_model)
        self.attn_drop = nn.Dropout(dropout)

    def forward(
        self,
        query: torch.Tensor,
        key: torch.Tensor,
        value: torch.Tensor,
        key_padding_mask: torch.Tensor | None = None,
    ) -> torch.Tensor:
        bsz, q_len, _ = query.size()
        k_len = key.size(1)
        q = self.q_proj(query).view(bsz, q_len, self.nhead, self.head_dim).transpose(1, 2)
        k = self.k_proj(key).view(bsz, k_len, self.nhead, self.head_dim).transpose(1, 2)
        v = self.v_proj(value).view(bsz, k_len, self.nhead, self.head_dim).transpose(1, 2)

        scores = torch.matmul(q, k.transpose(-2, -1)) * self.scale
        if key_padding_mask is not None:
            scores = scores.masked_fill(key_padding_mask.unsqueeze(1).unsqueeze(2), -1e4)
        attn = self.attn_drop(F.softmax(scores, dim=-1))
        ctx = torch.matmul(attn, v).transpose(1, 2).contiguous().view(bsz, q_len, self.d_model)
        return self.out_proj(ctx)


class DraftCrossValueHead(nn.Module):
    """Anti-symmetric 5v5 Set-Interaction + Cross-Attention Value Evaluator.

    Models higher-order ally-ally synergy, enemy-enemy synergy, and ally<->enemy
    cross-matchup interactions without collapsing team structure to simple sums.
    """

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

        # Anti-symmetric state evaluation: [a_rep, e_rep, a_rep - e_rep, a_rep * e_rep, skill_diff, cnt_diff]
        state_in_dim = d_model * 4 + skill_dim + 1
        self.state_mlp = nn.Sequential(
            nn.Linear(state_in_dim, d_model),
            nn.LayerNorm(d_model),
            nn.GELU(),
            nn.Dropout(dropout),
            nn.Linear(d_model, 1),
        )

        # Action-conditioned advantage: candidate vs (ally_rep, enemy_rep, draft_ctx)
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
        valid = vals > 0.5  # (B, 5)
        hero_embs = H_gnn[idx] * valid.unsqueeze(-1).float()  # (B, 5, D)
        seed = self.seed_token.expand(B, 1, -1)
        set_seq = torch.cat([seed, hero_embs], dim=1)  # (B, 6, D)
        seed_pad = torch.zeros((B, 1), dtype=torch.bool, device=picks_vec.device)
        pad_mask = torch.cat([seed_pad, ~valid], dim=1)  # False where valid (seed always valid)
        return set_seq, pad_mask, valid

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
        # Detach backbone representations so win-value noise does not corrupt policy accuracy
        H_gnn_v = H_gnn.detach()
        joint_v = joint_state.detach()

        a_seq, a_pad, a_valid = self._gather_team_set(ally_picks_vec, H_gnn_v)
        e_seq, e_pad, e_valid = self._gather_team_set(enemy_picks_vec, H_gnn_v)

        a_sa = self.team_self_attn(a_seq, a_seq, a_seq, key_padding_mask=a_pad)
        e_sa = self.team_self_attn(e_seq, e_seq, e_seq, key_padding_mask=e_pad)
        a_ctx = self.ln_self(a_seq + self.drop(a_sa))
        e_ctx = self.ln_self(e_seq + self.drop(e_sa))

        a_ca = self.cross_attn(a_ctx, e_ctx, e_ctx, key_padding_mask=e_pad)
        e_ca = self.cross_attn(e_ctx, a_ctx, a_ctx, key_padding_mask=a_pad)
        a_cross = self.ln_cross(a_ctx + self.drop(a_ca))
        e_cross = self.ln_cross(e_ctx + self.drop(e_ca))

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
        neural_adv_raw = torch.matmul(adv_query, H_gnn_v.t()) * (scale * torch.clamp(self.adv_scale, min=0.1, max=2.0))
        neural_adv = 1.5 * torch.tanh(neural_adv_raw)

        es = self.edge_scale
        pick_win_edge = es[0] * hero_base_win_adv.unsqueeze(0) + es[1] * syn_score + es[2] * cnt_score
        ban_win_edge = -0.5 * es[0] * hero_base_win_adv.unsqueeze(0) - 0.67 * es[2] * cnt_score
        domain_win_edge = torch.where(is_pick, pick_win_edge, ban_win_edge)

        raw_q = v_state + self.hero_support.unsqueeze(0) * (neural_adv + domain_win_edge)
        return raw_q * self.win_logit_scale


class RoVDraftGNNTransformer(nn.Module):
    """
    State-of-the-Art MOBA Draft AI Architecture:
      1. Multi-Relational Hero Graph Neural Network (RelationalHeroGNN)
      2. Contextual Multi-Head Self-Attention Draft Transformer
      3. Bounded Cosine-Gated Neural Residual + Explicit Role/Skill & Graph Priors
      4. Dual Policy Head (Next-Pick/Ban) & Action-Value Head (Counterfactual Win-Probability Q(s, a))
    """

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
            zeros_mat = np.zeros((num_heroes, num_heroes), dtype=np.float32)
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
        self.has_league_conditioning = "league_pick_log_priors" in priors
        if self.has_league_conditioning:
            self.register_buffer(
                "league_pick_log_priors",
                torch.tensor(priors["league_pick_log_priors"], dtype=torch.float32),
            )
            self.register_buffer(
                "league_ban_p1_log_priors",
                torch.tensor(priors["league_ban_p1_log_priors"], dtype=torch.float32),
            )
            self.register_buffer(
                "league_ban_p2_log_priors",
                torch.tensor(priors["league_ban_p2_log_priors"], dtype=torch.float32),
            )

        self.gnn = RelationalHeroGNN(num_heroes, hero_features.shape[1], d_model, dropout=dropout)

        self.token_type_embed = nn.Embedding(5, d_model, padding_idx=0)
        self.step_pos_embed = nn.Embedding(18, d_model)

        self.meta_dim = 11 if self.has_league_conditioning else 7
        if self.use_dual_global_ban:
            gb_dim = d_model + 12
        elif self.use_global_ban_context:
            gb_dim = d_model + 6
        else:
            gb_dim = 0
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
        self._cached_h_gnn: torch.Tensor | None = None

    def invalidate_gnn_cache(self) -> None:
        self._cached_h_gnn = None

    def precompute_gnn_embeddings(self) -> torch.Tensor:
        with torch.no_grad():
            self._cached_h_gnn = self.gnn(
                self.hero_features,
                self.adj_copick,
                self.adj_synergy,
                self.adj_counter,
                self.adj_countered_by,
            ).detach()
        return self._cached_h_gnn

    def train(self, mode: bool = True):
        if mode:
            self._cached_h_gnn = None
        return super().train(mode)

    def _apply(self, fn):
        self._cached_h_gnn = None
        return super()._apply(fn)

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
                torch.tensor(
                    PERFORMANCE_GLOBAL_LEAGUE_WEIGHTS,
                    dtype=meta_ctx.dtype,
                    device=device,
                )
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
                self.hero_features,
                self.adj_copick,
                self.adj_synergy,
                self.adj_counter,
                self.adj_countered_by,
            )

        ally_p_emb = torch.matmul(ally_picks_vec, H_gnn)
        enemy_p_emb = torch.matmul(enemy_picks_vec, H_gnn)
        ally_b_emb = torch.matmul(ally_bans_vec, H_gnn)
        enemy_b_emb = torch.matmul(enemy_bans_vec, H_gnn)

        ally_lanes = torch.matmul(ally_picks_vec, self.lane_probs)
        enemy_lanes = torch.matmul(enemy_picks_vec, self.lane_probs)
        ally_missing_lanes = torch.clamp(1.0 - ally_lanes, min=0.0, max=1.0)
        enemy_missing_lanes = torch.clamp(1.0 - enemy_lanes, min=0.0, max=1.0)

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
                agb = acting_gb * is_pick_f
                egb = acting_gb * (1.0 - is_pick_f)
            else:
                agb = ally_gb_vec.float() * not_board
                egb = enemy_gb_vec.float() * not_board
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
        macro_in = torch.cat(macro_parts, dim=-1)
        cls_tok = self.cls_proj(macro_in)

        hist_tokens = (H_gnn[tok_heroes] + self.token_type_embed(tok_types) + self.step_pos_embed(tok_steps)) * (
            (~tok_pad_mask).unsqueeze(-1).float()
        )
        seq_in = torch.cat([cls_tok.unsqueeze(1), hist_tokens], dim=1)
        cls_mask = torch.zeros((B, 1), dtype=torch.bool, device=device)
        full_pad_mask = torch.cat([cls_mask, tok_pad_mask], dim=1)

        seq_out = self.transformer(seq_in, src_key_padding_mask=full_pad_mask)
        trans_cls = seq_out[:, 0, :]
        joint_state = self.joint_drop(torch.cat([trans_cls, cls_tok], dim=-1))

        scale = 1.0 / math.sqrt(self.d_model)
        if self.cosine_policy:

            def _l2_norm(x: torch.Tensor) -> torch.Tensor:
                return x / torch.sqrt(torch.clamp((x * x).sum(dim=-1, keepdim=True), min=1e-12))

            H_unit = _l2_norm(H_gnn)
            cos_scale = math.sqrt(self.d_model)
            temps = torch.clamp(self.neural_temp, min=0.10, max=4.00)
            neural_pick_logits = torch.matmul(_l2_norm(self.pick_query(joint_state)), H_unit.t()) * (
                cos_scale * temps[0]
            )
            neural_ban1_logits = torch.matmul(_l2_norm(self.ban1_query(joint_state)), H_unit.t()) * (
                cos_scale * temps[1]
            )
            neural_ban2_logits = torch.matmul(_l2_norm(self.ban2_query(joint_state)), H_unit.t()) * (
                cos_scale * temps[2]
            )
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

        wp = self.w_pick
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

        wb1 = self.w_ban1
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

        wb2 = self.w_ban2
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
            league_weights = meta_ctx_macro[:, 7:11]
            lg_pick_prior = torch.matmul(league_weights, self.league_pick_log_priors)
            lg_ban1_prior = torch.matmul(league_weights, self.league_ban_p1_log_priors)
            lg_ban2_prior = torch.matmul(league_weights, self.league_ban_p2_log_priors)
            pick_logits = pick_logits + wp[8] * lg_pick_prior
            ban1_logits = ban1_logits + wb1[8] * lg_ban1_prior
            ban2_logits = ban2_logits + wb2[8] * lg_ban2_prior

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

        is_pick = (action_type == 1).unsqueeze(-1)
        is_phase2 = (phase == 2).unsqueeze(-1)
        ban_logits = torch.where(is_phase2, ban2_logits, ban1_logits)
        policy_logits = torch.where(is_pick, pick_logits, ban_logits)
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
            neural_adv = torch.matmul(self.action_adv_proj(joint_state.detach()), H_gnn.detach().t()) * scale
            es = self.win_edge_scale
            pick_win_edge = es[0] * self.hero_base_win_adv.unsqueeze(0) + es[1] * syn_score + es[2] * cnt_score
            ban_win_edge = -0.5 * es[0] * self.hero_base_win_adv.unsqueeze(0) - 0.67 * es[2] * cnt_score
            domain_win_edge = torch.where(is_pick, pick_win_edge, ban_win_edge)
            raw_q = v_state + self.hero_support.unsqueeze(0) * (0.35 * torch.tanh(neural_adv) + domain_win_edge)
            q_win_logits = raw_q * self.win_logit_scale
        else:
            v_state = self.state_value_head(joint_state)
            neural_adv = torch.matmul(self.action_adv_proj(joint_state), H_gnn.t()) * scale
            pick_win_edge = self.hero_base_win_adv.unsqueeze(0) + 1.5 * syn_score + 1.5 * cnt_score
            ban_win_edge = -0.5 * self.hero_base_win_adv.unsqueeze(0) - 1.0 * cnt_score
            domain_win_edge = torch.where(is_pick, pick_win_edge, ban_win_edge)

            q_win_logits = v_state + 0.35 * torch.tanh(neural_adv) + domain_win_edge
        return policy_logits, q_win_logits


def compute_policy_step_loss(
    policy_logits: torch.Tensor,
    target: torch.Tensor,
    unavailable_mask: torch.Tensor,
    partner_target: torch.Tensor | None = None,
    label_smoothing: float = 0.0,
) -> torch.Tensor:
    """Vectorized masked policy loss with partner-guided label smoothing on simultaneous double-picks."""
    log_probs = F.log_softmax(policy_logits, dim=-1)
    nll_main = -log_probs.gather(1, target.unsqueeze(1)).squeeze(1)

    if label_smoothing > 0.0:
        valid_mask = (~unavailable_mask).to(log_probs.dtype)
        valid_count = torch.clamp(valid_mask.sum(dim=-1), min=1.0)
        smooth_nll = -(log_probs * valid_mask).sum(dim=-1) / valid_count
        if partner_target is not None:
            has_partner = partner_target >= 0
            safe_partner = torch.clamp(partner_target, min=0)
            nll_partner = -log_probs.gather(1, safe_partner.unsqueeze(1)).squeeze(1)
            smooth_target = torch.where(has_partner, 0.5 * nll_partner + 0.5 * smooth_nll, smooth_nll)
        else:
            smooth_target = smooth_nll
        return (1.0 - label_smoothing) * nll_main + label_smoothing * smooth_target
    return nll_main


def calibrate_value_head_temperature(model, loader, device) -> tuple[float, float]:
    """Fit post-training scalar win_logit_scale on validation terminal states to minimize Brier score."""
    if getattr(model, "use_cross_value_head", False) and hasattr(model, "cross_value_head"):
        scale_buf = model.cross_value_head.win_logit_scale
    elif getattr(model, "use_anti_sym_value", False) and hasattr(model, "win_logit_scale"):
        scale_buf = model.win_logit_scale
    else:
        return 1.0, 0.25
    model.eval()
    scale_buf.fill_(1.0)
    raw_q_list: list[torch.Tensor] = []
    y_list: list[torch.Tensor] = []
    with torch.no_grad():
        for batch in loader:
            if batch[0].device != device:
                batch = [x.to(device, non_blocking=True) for x in batch]
            ap, ep, ab, eb, mask, th, tt, ts, tpad, mctx, act, ph, target, win_lbl = batch[:14]
            step_idx = batch[17] if len(batch) > 17 else torch.full_like(act, -1)
            agb = batch[18] if len(batch) > 18 else None
            egb = batch[19] if len(batch) > 19 else None
            if getattr(model, "use_dual_global_ban", False) and agb is not None and egb is not None:
                _, q_win = model(ap, ep, ab, eb, mask, th, tt, ts, tpad, mctx, act, ph, agb, egb)
            else:
                _, q_win = model(ap, ep, ab, eb, mask, th, tt, ts, tpad, mctx, act, ph)
            term_mask = step_idx == 17
            if term_mask.any():
                chosen_q = q_win.gather(1, target.unsqueeze(1)).squeeze(1)[term_mask]
                raw_q_list.append(chosen_q.float().cpu())
                y_list.append(win_lbl[term_mask].float().cpu())
    if not raw_q_list:
        return 1.0, 0.25
    q_term = torch.cat(raw_q_list, dim=0)
    y_term = torch.cat(y_list, dim=0)
    scales = torch.linspace(0.20, 1.50, 131)
    probs = torch.sigmoid(scales.unsqueeze(1) * q_term.unsqueeze(0))
    briers = ((probs - y_term.unsqueeze(0)) ** 2).mean(dim=1)
    best_idx = int(torch.argmin(briers).item())
    best_scale = float(scales[best_idx].item())
    best_brier = float(briers[best_idx].item())
    scale_buf.fill_(best_scale)
    return best_scale, best_brier


def evaluate_sota_model(model, loader, device, elo_alpha: float = 0.0):
    """Fully vectorized GPU evaluation (zero per-sample Python loops or CUDA syncs)."""
    model.eval()
    bucket_defs = [
        ("ban_p1", 0, 1),
        ("pick_p1", 1, 1),
        ("ban_p2", 0, 2),
        ("pick_p2", 1, 2),
    ]
    metrics = {
        k: {"top1": 0, "top3": 0, "top5": 0, "top10": 0, "total": 0}
        for k in ["ban_p1", "pick_p1", "ban_p2", "pick_p2", "overall"]
    }
    metrics["overall"]["set_top1"] = 0
    total_loss = 0.0
    total_count = 0
    win_correct_late = 0
    win_total_late = 0
    term_correct_draft = 0
    term_correct_elo = 0
    term_correct_combined = 0
    term_brier_draft = 0.0
    term_brier_combined = 0.0
    term_total = 0

    with torch.no_grad():
        for batch in loader:
            if batch[0].device != device:
                batch = [x.to(device, non_blocking=True) for x in batch]
            ap, ep, ab, eb, mask, th, tt, ts, tpad, mctx, act, ph, target, win_lbl = batch[:14]
            pol_w = batch[14] if len(batch) > 14 else torch.ones_like(win_lbl)
            elo_diff = batch[16] if len(batch) > 16 else torch.zeros_like(win_lbl)
            step_idx = batch[17] if len(batch) > 17 else torch.full_like(act, -1)
            agb = batch[18] if len(batch) > 18 else None
            egb = batch[19] if len(batch) > 19 else None
            partner_t = batch[20] if len(batch) > 20 else None

            if getattr(model, "use_dual_global_ban", False) and agb is not None and egb is not None:
                policy_logits, q_win_logits = model(ap, ep, ab, eb, mask, th, tt, ts, tpad, mctx, act, ph, agb, egb)
            else:
                policy_logits, q_win_logits = model(ap, ep, ab, eb, mask, th, tt, ts, tpad, mctx, act, ph)

            # Evaluate policy loss and top-k on clean ground-truth steps (pol_w > 0)
            eval_mask = pol_w > 0
            n_eval = int(eval_mask.sum().item())
            if n_eval > 0:
                loss = F.cross_entropy(policy_logits[eval_mask], target[eval_mask], reduction="sum")
                total_loss += loss.item()
                total_count += n_eval

            chosen_q = q_win_logits.gather(1, target.unsqueeze(1)).squeeze(1)
            prob_draft = torch.sigmoid(chosen_q)
            pred_win = (prob_draft >= 0.5).float()

            late_mask = (act == 1) & (ph == 2)
            n_late = int(late_mask.sum().item())
            if n_late > 0:
                win_total_late += n_late
                win_correct_late += int((pred_win[late_mask] == win_lbl[late_mask]).sum().item())

            term_mask = step_idx == 17
            n_term = int(term_mask.sum().item())
            if n_term > 0:
                term_total += n_term
                p_d = prob_draft[term_mask]
                y_t = win_lbl[term_mask]
                term_correct_draft += int(((p_d >= 0.5).float() == y_t).sum().item())
                term_brier_draft += float(((p_d - y_t) ** 2).sum().item())

                e_t = elo_diff[term_mask]
                term_correct_elo += int(((e_t >= 0.0).float() == y_t).sum().item())
                p_c = torch.sigmoid(chosen_q[term_mask] + elo_alpha * e_t)
                term_correct_combined += int(((p_c >= 0.5).float() == y_t).sum().item())
                term_brier_combined += float(((p_c - y_t) ** 2).sum().item())

            top10_preds = torch.topk(policy_logits, k=10, dim=-1).indices
            hits = top10_preds == target.unsqueeze(1)
            h1 = hits[:, :1].any(dim=1) & eval_mask
            h3 = hits[:, :3].any(dim=1) & eval_mask
            h5 = hits[:, :5].any(dim=1) & eval_mask
            h10 = hits.any(dim=1) & eval_mask

            metrics["overall"]["total"] += n_eval
            metrics["overall"]["top1"] += int(h1.sum().item())
            metrics["overall"]["top3"] += int(h3.sum().item())
            metrics["overall"]["top5"] += int(h5.sum().item())
            metrics["overall"]["top10"] += int(h10.sum().item())
            if partner_t is not None:
                p_hit = (top10_preds[:, :1].squeeze(1) == partner_t) & (partner_t >= 0)
                metrics["overall"]["set_top1"] += int(((h1 | p_hit) & eval_mask).sum().item())
            else:
                metrics["overall"]["set_top1"] += int(h1.sum().item())

            for b_key, a_val, p_val in bucket_defs:
                b_mask = (act == a_val) & (ph == p_val) & eval_mask
                cnt = int(b_mask.sum().item())
                if cnt > 0:
                    metrics[b_key]["total"] += cnt
                    metrics[b_key]["top1"] += int(h1[b_mask].sum().item())
                    metrics[b_key]["top3"] += int(h3[b_mask].sum().item())
                    metrics[b_key]["top5"] += int(h5[b_mask].sum().item())
                    metrics[b_key]["top10"] += int(h10[b_mask].sum().item())

    avg_loss = total_loss / max(1, total_count)
    win_acc = (win_correct_late / max(1, win_total_late)) * 100.0
    metrics["win_eval"] = {
        "phase2_acc": win_acc,
        "terminal_acc": (term_correct_draft / max(1, term_total)) * 100.0 if term_total else 0.0,
        "terminal_brier": (term_brier_draft / max(1, term_total)) if term_total else 0.0,
        "elo_only_acc": (term_correct_elo / max(1, term_total)) * 100.0 if term_total else 0.0,
        "draft_plus_elo_acc": (term_correct_combined / max(1, term_total)) * 100.0 if term_total else 0.0,
        "draft_plus_elo_brier": (term_brier_combined / max(1, term_total)) if term_total else 0.0,
        "terminal_total": term_total,
    }
    return avg_loss, metrics, win_acc
