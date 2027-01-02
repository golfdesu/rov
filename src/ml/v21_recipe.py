"""Shared SOTA v2.1 recipe dataclass, AdamW parameter-group builder, and training-step loss."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any

import torch
import torch.nn.functional as F
from torch import nn

from src.ml.sota_eval import compute_policy_step_loss
from src.ml.sota_refit import NO_DECAY_KEYS


@dataclass
class V21Recipe:
    """Typed SOTA v2.1 data, supervision, architecture, and Stage-2 refit recipe."""

    target_independent_gb: bool = True
    heuristic_ban_p2_weight: float = 1.0
    order_mode: str = "legacy"
    verified_only_ban_response: bool = False
    use_inlane_counter_pooling: bool = False
    use_signed_patch_features: bool = False
    use_mechanical_duel_prior: bool = False
    pick_weight_mode: str = "win_fixed"
    pick_prior_weight_mode: str = "win_fixed"
    elo_residual_beta: float = 0.5
    use_v21_ban2_features: bool = False
    use_bipartite_lane_deficit: bool = False
    use_channel_gnn_gate: bool = False
    omit_dead_value_head: bool = False
    use_dueling_centering: bool = False
    use_skew_sym_value: bool = False
    skew_sym_rank: int = 8
    use_grouped_value_calibration: bool = False
    sim_swap_prob: float = 0.0
    set_mass_loss_weight: float = 0.0

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> V21Recipe:
        fields = set(cls.__dataclass_fields__)
        return cls(**{k: v for k, v in data.items() if k in fields})

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def build_adamw_optimizer(
    model: nn.Module,
    *,
    lr: float,
    weight_decay: float,
    use_elo_deconfound: bool,
    device: torch.device,
) -> tuple[torch.optim.AdamW, nn.Parameter | None, nn.Parameter | None]:
    """Build AdamW with decoupled no-decay scalar scales and optional Elo/side deconfounding params."""
    elo_alpha_param = (
        nn.Parameter(torch.tensor(0.5, dtype=torch.float32, device=device)) if use_elo_deconfound else None
    )
    side_bias_param = (
        nn.Parameter(torch.tensor(0.0, dtype=torch.float32, device=device)) if use_elo_deconfound else None
    )
    decay_params = [
        p for n, p in model.named_parameters() if p.requires_grad and not any(k in n for k in NO_DECAY_KEYS)
    ]
    no_decay_params = [p for n, p in model.named_parameters() if p.requires_grad and any(k in n for k in NO_DECAY_KEYS)]
    if elo_alpha_param is not None:
        no_decay_params.append(elo_alpha_param)
    if side_bias_param is not None:
        no_decay_params.append(side_bias_param)
    param_groups = [
        g
        for g in (
            {"params": decay_params, "weight_decay": weight_decay},
            {"params": no_decay_params, "weight_decay": 0.0},
        )
        if g["params"]
    ]
    return torch.optim.AdamW(param_groups, lr=lr), elo_alpha_param, side_bias_param


def compute_sota_step_loss(
    model: nn.Module,
    batch_tensors: tuple[torch.Tensor, ...] | list[torch.Tensor],
    *,
    use_v2: bool,
    label_smoothing: float,
    win_loss_weight: float,
    set_mass_loss_weight: float = 0.0,
    elo_alpha_param: nn.Parameter | None = None,
    side_bias_param: nn.Parameter | None = None,
) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor]:
    """Shared forward pass + weighted policy & deconfounded value loss for trainer and Optuna HPO."""
    ap, ep, ab, eb, mask, th, tt, ts, tpad, mctx, act, ph, target, win_lbl = batch_tensors[:14]
    sw_pol = batch_tensors[14] if len(batch_tensors) > 14 else torch.ones_like(win_lbl)
    sw_win = batch_tensors[15] if len(batch_tensors) > 15 else sw_pol
    elo_diff = batch_tensors[16] if len(batch_tensors) > 16 else torch.zeros_like(win_lbl)
    agb = batch_tensors[18] if len(batch_tensors) > 18 else None
    egb = batch_tensors[19] if len(batch_tensors) > 19 else None
    partner_t = batch_tensors[20] if (use_v2 and len(batch_tensors) > 20) else None

    if getattr(model, "use_dual_global_ban", False) and agb is not None and egb is not None:
        policy_logits, q_win_logits = model(ap, ep, ab, eb, mask, th, tt, ts, tpad, mctx, act, ph, agb, egb)
    else:
        policy_logits, q_win_logits = model(ap, ep, ab, eb, mask, th, tt, ts, tpad, mctx, act, ph)

    if use_v2:
        pol_raw = compute_policy_step_loss(
            policy_logits,
            target,
            mask,
            partner_target=partner_t,
            label_smoothing=label_smoothing,
            set_mass_loss_weight=set_mass_loss_weight,
        )
    else:
        pol_raw = F.cross_entropy(policy_logits, target, label_smoothing=label_smoothing, reduction="none")
    pol_loss = (pol_raw * sw_pol).sum() / torch.clamp(sw_pol.sum(), min=1e-5)

    chosen_q = q_win_logits.gather(1, target.unsqueeze(1)).squeeze(1)
    if elo_alpha_param is not None:
        chosen_q = chosen_q + F.softplus(elo_alpha_param) * elo_diff
    if side_bias_param is not None:
        chosen_q = chosen_q + side_bias_param * (1.0 - 2.0 * mctx[:, 3])
    win_raw = F.binary_cross_entropy_with_logits(chosen_q, win_lbl, reduction="none")
    win_loss = (win_raw * sw_win).sum() / torch.clamp(sw_win.sum(), min=1e-5)
    return policy_logits, pol_loss + win_loss_weight * win_loss, sw_pol, target
