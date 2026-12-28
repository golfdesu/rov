"""Policy loss, value-head calibration (global & grouped), and vectorized GPU evaluation.

Split from src/ml/sota_model.py to keep modules modular and under the 800-line guideline.
Re-exported by src.ml.sota_model and src.ml.train_sota_model for backward compatibility.
"""

from __future__ import annotations

import math

import torch
import torch.nn.functional as F
from torch import nn
from torch.utils.data import TensorDataset

VALUE_GROUP_NAMES = ("ban_p1", "pick_p1", "ban_p2", "pick_p2_mid", "terminal")
_SIM_PAIR_STARTS = (5, 7, 15)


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


class GPUTensorBatcher:
    """Zero-overhead in-VRAM mini-batcher with optional exact simultaneous-pair swapping."""

    def __init__(
        self,
        dataset: TensorDataset,
        batch_size: int,
        shuffle: bool,
        device: torch.device,
        *,
        sim_swap_prob: float = 0.0,
        true_order_game_mask: torch.Tensor | None = None,
        swap_seed: int = 1337,
    ):
        self.tensors = [t.to(device, non_blocking=True) for t in dataset.tensors]
        self.n = self.tensors[0].size(0)
        self.batch_size = batch_size
        self.shuffle = shuffle
        self.device = device
        self.sim_swap_prob = float(sim_swap_prob)
        self.num_games = self.n // 18 if (self.n % 18 == 0 and self.n > 0) else 0
        if true_order_game_mask is None:
            true_order_game_mask = getattr(dataset, "true_order_game_mask", None)
        self.true_order_game_mask = (
            true_order_game_mask.to(device=device, dtype=torch.bool)
            if true_order_game_mask is not None and true_order_game_mask.numel() == self.num_games
            else None
        )
        self._swap_seed = int(swap_seed)
        self._swap_gen: torch.Generator | None = None
        if self.sim_swap_prob > 0.0 and self.true_order_game_mask is not None and self.num_games > 0:
            self._swap_gen = torch.Generator(device=device)
            self._swap_gen.manual_seed(self._swap_seed)

    def reset_swap_rng(self, seed: int | None = None) -> None:
        """Reset private simultaneous-swap RNG for deterministic cross-trial HPO comparisons."""
        if self._swap_gen is not None:
            self._swap_gen.manual_seed(self._swap_seed if seed is None else int(seed))

    def _build_epoch_tensors(self) -> list[torch.Tensor]:
        if (
            self._swap_gen is None
            or not self.shuffle
            or self.sim_swap_prob <= 0.0
            or self.true_order_game_mask is None
            or len(self.tensors) < 21
        ):
            return self.tensors

        bufs = [t.clone() for t in self.tensors]
        ap, mask, th, ts = bufs[0], bufs[4], bufs[5], bufs[7]
        target, pol_w, partner_t = bufs[12], bufs[14], bufs[20]
        base_rows = torch.arange(self.num_games, device=self.device, dtype=torch.long) * 18

        for s in _SIM_PAIR_STARTS:
            draws = torch.rand(self.num_games, generator=self._swap_gen, device=self.device)
            swap_games = self.true_order_game_mask & (draws < self.sim_swap_prob)
            if not swap_games.any():
                continue
            r_s = base_rows[swap_games] + s
            r_s1 = r_s + 1
            h_a, h_b = target[r_s].clone(), target[r_s1].clone()
            valid = (h_a != h_b) & (pol_w[r_s] > 0) & (pol_w[r_s1] > 0) & (~mask[r_s, h_a]) & (~mask[r_s, h_b])
            if not valid.any():
                continue
            r_s, r_s1, h_a, h_b = r_s[valid], r_s1[valid], h_a[valid], h_b[valid]
            g_base = base_rows[swap_games][valid]
            target[r_s] = h_b
            partner_t[r_s] = h_a
            ap[r_s1, h_a] = 0.0
            ap[r_s1, h_b] = 1.0
            mask[r_s1, h_a] = False
            mask[r_s1, h_b] = True
            # Reconstruct both dual Global Ban vectors on r_s1 from r_s, clearing the newly placed h_b.
            for gb in (bufs[18], bufs[19]):
                gb[r_s1] = gb[r_s]
                gb[r_s1, h_b] = 0.0
            th[r_s1] = torch.where(ts[r_s1] == s, h_b.unsqueeze(1), th[r_s1])
            target[r_s1] = h_a
            k_down = 18 - (s + 2)
            offsets = torch.arange(s + 2, 18, device=self.device, dtype=torch.long)
            down_rows = (g_base.unsqueeze(1) + offsets.unsqueeze(0)).reshape(-1)
            ha_exp = h_a.unsqueeze(1).expand(-1, k_down).reshape(-1, 1)
            hb_exp = h_b.unsqueeze(1).expand(-1, k_down).reshape(-1, 1)
            ts_d, th_d = ts[down_rows], th[down_rows]
            th[down_rows] = torch.where(ts_d == (s + 1), ha_exp, torch.where(ts_d == s, hb_exp, th_d))

        return bufs

    def __len__(self):
        return (self.n + self.batch_size - 1) // self.batch_size

    def __iter__(self):
        active = self._build_epoch_tensors()
        if self.shuffle:
            perm = torch.randperm(self.n, device=self.device)
            for i in range(0, self.n, self.batch_size):
                idx = perm[i : i + self.batch_size]
                yield [t[idx] for t in active]
        else:
            for i in range(0, self.n, self.batch_size):
                yield [t[i : i + self.batch_size] for t in active]


def compute_policy_step_loss(
    policy_logits: torch.Tensor,
    target: torch.Tensor,
    unavailable_mask: torch.Tensor,
    partner_target: torch.Tensor | None = None,
    label_smoothing: float = 0.0,
    set_mass_loss_weight: float = 0.0,
) -> torch.Tensor:
    """Vectorized masked policy loss with partner smoothing and optional set-mass loss."""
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
        base_loss = (1.0 - label_smoothing) * nll_main + label_smoothing * smooth_target
    else:
        base_loss = nll_main

    if set_mass_loss_weight > 0.0 and partner_target is not None:
        has_partner = partner_target >= 0
        probs = torch.softmax(policy_logits.float(), dim=-1)
        safe_partner = torch.clamp(partner_target, min=0)
        p_main = probs.gather(1, target.unsqueeze(1)).squeeze(1)
        p_partner = probs.gather(1, safe_partner.unsqueeze(1)).squeeze(1)
        set_loss = -torch.log((p_main + p_partner).clamp_min(1e-7)).to(base_loss.dtype)
        pair_loss = torch.where(has_partner, set_loss, base_loss)
        w = float(set_mass_loss_weight)
        return (1.0 - w) * base_loss + w * pair_loss
    return base_loss


def _get_value_scale_buffer(model) -> torch.Tensor | None:
    if getattr(model, "use_cross_value_head", False) and hasattr(model, "cross_value_head"):
        return model.cross_value_head.win_logit_scale
    if getattr(model, "use_anti_sym_value", False) and hasattr(model, "win_logit_scale"):
        return model.win_logit_scale
    return None


def _collect_raw_value_predictions(model, loader, device):
    """Collect unscaled chosen-action value logits and metadata across loader."""
    model.eval()
    raw_q_list: list[torch.Tensor] = []
    y_list: list[torch.Tensor] = []
    act_list: list[torch.Tensor] = []
    ph_list: list[torch.Tensor] = []
    step_list: list[torch.Tensor] = []
    w_list: list[torch.Tensor] = []

    with torch.no_grad():
        for batch in loader:
            if batch[0].device != device:
                batch = [x.to(device, non_blocking=True) for x in batch]
            ap, ep, ab, eb, mask, th, tt, ts, tpad, mctx, act, ph, target, win_lbl = batch[:14]
            win_w = batch[15] if len(batch) > 15 else torch.ones_like(win_lbl)
            step_idx = batch[17] if len(batch) > 17 else torch.full_like(act, -1)
            agb = batch[18] if len(batch) > 18 else None
            egb = batch[19] if len(batch) > 19 else None
            if getattr(model, "use_dual_global_ban", False) and agb is not None and egb is not None:
                _, q_win = model(ap, ep, ab, eb, mask, th, tt, ts, tpad, mctx, act, ph, agb, egb)
            else:
                _, q_win = model(ap, ep, ab, eb, mask, th, tt, ts, tpad, mctx, act, ph)
            chosen_q = q_win.gather(1, target.unsqueeze(1)).squeeze(1)
            raw_q_list.append(chosen_q.float().cpu())
            y_list.append(win_lbl.float().cpu())
            act_list.append(act.long().cpu())
            ph_list.append(ph.long().cpu())
            step_list.append(step_idx.long().cpu())
            w_list.append(win_w.float().cpu())

    if not raw_q_list:
        return None
    return (
        torch.cat(raw_q_list, dim=0),
        torch.cat(y_list, dim=0),
        torch.cat(act_list, dim=0),
        torch.cat(ph_list, dim=0),
        torch.cat(step_list, dim=0),
        torch.cat(w_list, dim=0),
    )


def _best_scale_brier(
    q_vec: torch.Tensor, y_vec: torch.Tensor, w_vec: torch.Tensor | None = None
) -> tuple[float, float]:
    scales = torch.linspace(0.20, 1.50, 131)
    probs = torch.sigmoid(scales.unsqueeze(1) * q_vec.unsqueeze(0))
    sq = (probs - y_vec.unsqueeze(0)) ** 2
    if w_vec is not None and float(w_vec.sum().item()) > 0.0:
        w = w_vec / w_vec.sum()
        briers = (sq * w.unsqueeze(0)).sum(dim=1)
    else:
        briers = sq.mean(dim=1)
    best_idx = int(torch.argmin(briers).item())
    return float(scales[best_idx].item()), float(briers[best_idx].item())


def _weighted_brier_and_logloss(q_vec: torch.Tensor, y_vec: torch.Tensor, w_vec: torch.Tensor) -> tuple[float, float]:
    w_sum = float(w_vec.sum().item())
    if w_sum <= 0.0:
        return 0.0, 0.0
    probs = torch.sigmoid(q_vec).clamp(1e-6, 1.0 - 1e-6)
    brier = float((((probs - y_vec) ** 2) * w_vec).sum().item() / w_sum)
    bce = float((F.binary_cross_entropy(probs, y_vec, reduction="none") * w_vec).sum().item() / w_sum)
    return brier, bce


def calibrate_value_head_temperature(model, loader, device) -> tuple[float, float]:
    """Fit post-training scalar win_logit_scale on validation terminal states to minimize Brier score."""
    scale_buf = _get_value_scale_buffer(model)
    if scale_buf is None:
        return 1.0, 0.25
    scale_buf.fill_(1.0)
    if getattr(model, "use_grouped_value_calibration", False) and hasattr(model, "win_logit_group_scales"):
        model.win_logit_group_scales.fill_(1.0)
    collected = _collect_raw_value_predictions(model, loader, device)
    if collected is None:
        return 1.0, 0.25
    q_all, y_all, _act, _ph, step_all, w_all = collected
    term_mask = (step_all == 17) & (w_all > 0.0)
    if not term_mask.any():
        return 1.0, 0.25
    best_scale, best_brier = _best_scale_brier(q_all[term_mask], y_all[term_mask])
    scale_buf.fill_(best_scale)
    return best_scale, best_brier


def calibrate_grouped_value_temperatures(
    model,
    loader,
    device,
    shrink_strength: float = 25.0,
) -> dict:
    """Fit 5 phase-group temperature scales shrunk toward the global scale to minimize Brier score.

    Groups: 0=ban_p1, 1=pick_p1, 2=ban_p2, 3=pick_p2_mid (steps 14..16), 4=terminal (step 17).
    """
    scale_buf = _get_value_scale_buffer(model)
    has_group = hasattr(model, "win_logit_group_scales")
    if scale_buf is None and not has_group:
        return {"global_scale": 1.0, "group_scales": [1.0] * 5, "groups": {}}

    with torch.no_grad():
        if scale_buf is not None:
            scale_buf.fill_(1.0)
        if has_group:
            model.win_logit_group_scales.fill_(1.0)

    collected = _collect_raw_value_predictions(model, loader, device)
    if collected is None:
        return {"global_scale": 1.0, "group_scales": [1.0] * 5, "groups": {}}

    q_all, y_all, act_all, ph_all, step_all, w_all = collected
    valid = w_all > 0.0
    term_mask = (step_all == 17) & valid
    global_mask = term_mask if term_mask.any() else valid
    if not global_mask.any():
        return {"global_scale": 1.0, "group_scales": [1.0] * 5, "groups": {}}

    global_scale, _ = _best_scale_brier(q_all[global_mask], y_all[global_mask], w_all[global_mask])
    is_pick = act_all == 1
    is_p2 = ph_all == 2
    is_term = step_all == 17
    group_ids = torch.where(
        ~is_p2,
        is_pick.long(),
        torch.where(
            ~is_pick,
            torch.full_like(act_all, 2),
            torch.where(is_term, torch.full_like(act_all, 4), torch.full_like(act_all, 3)),
        ),
    )

    fitted_scales: list[float] = []
    group_report: dict[str, dict] = {}
    for g_idx, g_name in enumerate(VALUE_GROUP_NAMES):
        gm = (group_ids == g_idx) & valid
        n_g = int(gm.sum().item())
        if n_g == 0:
            fitted_scales.append(global_scale)
            group_report[g_name] = {"count": 0, "scale": round(global_scale, 4)}
            continue
        qg, yg, wg = q_all[gm], y_all[gm], w_all[gm]
        pre_brier, pre_bce = _weighted_brier_and_logloss(qg, yg, wg)
        raw_scale, _ = _best_scale_brier(qg, yg, wg)
        w_sum = float(wg.sum().item())
        w_sq = float((wg * wg).sum().item())
        n_eff = (w_sum * w_sum / max(w_sq, 1e-12)) if w_sq > 0 else float(n_g)
        alpha = n_eff / (n_eff + max(0.0, float(shrink_strength)))
        shrunk_scale = float(alpha * raw_scale + (1.0 - alpha) * global_scale)
        post_brier, post_bce = _weighted_brier_and_logloss(qg * shrunk_scale, yg, wg)
        fitted_scales.append(shrunk_scale)
        group_report[g_name] = {
            "count": n_g,
            "n_eff": round(n_eff, 1),
            "raw_scale": round(raw_scale, 4),
            "scale": round(shrunk_scale, 4),
            "pre_brier": round(pre_brier, 5),
            "post_brier": round(post_brier, 5),
            "pre_logloss": round(pre_bce, 5),
            "post_logloss": round(post_bce, 5),
        }

    with torch.no_grad():
        if has_group:
            model.win_logit_group_scales.copy_(
                torch.tensor(
                    fitted_scales, dtype=model.win_logit_group_scales.dtype, device=model.win_logit_group_scales.device
                )
            )
            if scale_buf is not None:
                scale_buf.fill_(1.0)
        elif scale_buf is not None:
            scale_buf.fill_(global_scale)

    return {
        "global_scale": float(global_scale),
        "group_scales": [float(s) for s in fitted_scales],
        "groups": group_report,
    }


def evaluate_sota_model(
    model,
    loader,
    device,
    elo_alpha: float = 0.0,
    return_per_row_losses: bool = False,
):
    """Fully vectorized GPU evaluation with a single end-of-epoch GPU->CPU scalar transfer."""
    model.eval()
    bucket_defs = (
        ("ban_p1", 0, 1),
        ("pick_p1", 1, 1),
        ("ban_p2", 0, 2),
        ("pick_p2", 1, 2),
    )

    z = lambda: torch.zeros((), dtype=torch.float64, device=device)  # noqa: E731
    total_loss_t = z()
    total_count_t = z()
    win_correct_late_t = z()
    win_total_late_t = z()
    inter_brier_t = z()
    inter_total_t = z()
    term_correct_draft_t = z()
    term_correct_elo_t = z()
    term_correct_combined_t = z()
    term_brier_draft_t = z()
    term_brier_combined_t = z()
    term_total_t = z()
    ov_hits = [z(), z(), z(), z(), z()]  # top1, top3, top5, top10, set_top1
    b_stats = [[z(), z(), z(), z(), z()] for _ in range(4)]  # top1, top3, top5, top10, total per bucket

    row_losses_dev: list[torch.Tensor] = []
    row_valid_dev: list[torch.Tensor] = []

    with torch.no_grad():
        for batch in loader:
            if batch[0].device != device:
                batch = [x.to(device, non_blocking=True) for x in batch]
            ap, ep, ab, eb, mask, th, tt, ts, tpad, mctx, act, ph, target, win_lbl = batch[:14]
            pol_w = batch[14] if len(batch) > 14 else torch.ones_like(win_lbl)
            win_w = batch[15] if len(batch) > 15 else pol_w
            elo_diff = batch[16] if len(batch) > 16 else torch.zeros_like(win_lbl)
            step_idx = batch[17] if len(batch) > 17 else torch.full_like(act, -1)
            agb = batch[18] if len(batch) > 18 else None
            egb = batch[19] if len(batch) > 19 else None
            partner_t = batch[20] if len(batch) > 20 else None

            if getattr(model, "use_dual_global_ban", False) and agb is not None and egb is not None:
                policy_logits, q_win_logits = model(ap, ep, ab, eb, mask, th, tt, ts, tpad, mctx, act, ph, agb, egb)
            else:
                policy_logits, q_win_logits = model(ap, ep, ab, eb, mask, th, tt, ts, tpad, mctx, act, ph)

            eval_mask = pol_w > 0
            eval_f = eval_mask.to(torch.float64)
            per_row_ce = F.cross_entropy(policy_logits, target, reduction="none")
            total_loss_t = total_loss_t + (per_row_ce.to(torch.float64) * eval_f).sum()
            total_count_t = total_count_t + eval_f.sum()

            if return_per_row_losses:
                row_losses_dev.append(per_row_ce.float())
                row_valid_dev.append(eval_mask)

            chosen_q = q_win_logits.gather(1, target.unsqueeze(1)).squeeze(1)
            prob_draft = torch.sigmoid(chosen_q)
            pred_win = (prob_draft >= 0.5).to(win_lbl.dtype)

            late_f = ((act == 1) & (ph == 2) & (win_w > 0)).to(torch.float64)
            win_total_late_t = win_total_late_t + late_f.sum()
            win_correct_late_t = win_correct_late_t + ((pred_win == win_lbl).to(torch.float64) * late_f).sum()

            # Intermediate pick steps: Pick P1 (4..9) + Pick P2 mid (14..16)
            inter_f = ((act == 1) & (step_idx != 17) & (win_w > 0)).to(torch.float64)
            inter_total_t = inter_total_t + inter_f.sum()
            inter_brier_t = inter_brier_t + (((prob_draft - win_lbl).to(torch.float64) ** 2) * inter_f).sum()

            term_f = ((step_idx == 17) & (win_w > 0)).to(torch.float64)
            term_total_t = term_total_t + term_f.sum()
            term_correct_draft_t = (
                term_correct_draft_t
                + (((prob_draft >= 0.5).to(win_lbl.dtype) == win_lbl).to(torch.float64) * term_f).sum()
            )
            term_brier_draft_t = term_brier_draft_t + (((prob_draft - win_lbl).to(torch.float64) ** 2) * term_f).sum()
            term_correct_elo_t = (
                term_correct_elo_t + (((elo_diff >= 0.0).to(win_lbl.dtype) == win_lbl).to(torch.float64) * term_f).sum()
            )
            p_c = torch.sigmoid(chosen_q + elo_alpha * elo_diff)
            term_correct_combined_t = (
                term_correct_combined_t + (((p_c >= 0.5).to(win_lbl.dtype) == win_lbl).to(torch.float64) * term_f).sum()
            )
            term_brier_combined_t = term_brier_combined_t + (((p_c - win_lbl).to(torch.float64) ** 2) * term_f).sum()

            top10_preds = torch.topk(policy_logits, k=10, dim=-1).indices
            hits = top10_preds == target.unsqueeze(1)
            h1 = hits[:, :1].any(dim=1) & eval_mask
            h3 = hits[:, :3].any(dim=1) & eval_mask
            h5 = hits[:, :5].any(dim=1) & eval_mask
            h10 = hits.any(dim=1) & eval_mask

            h1_f, h3_f, h5_f, h10_f = (
                h1.to(torch.float64),
                h3.to(torch.float64),
                h5.to(torch.float64),
                h10.to(torch.float64),
            )
            ov_hits[0] = ov_hits[0] + h1_f.sum()
            ov_hits[1] = ov_hits[1] + h3_f.sum()
            ov_hits[2] = ov_hits[2] + h5_f.sum()
            ov_hits[3] = ov_hits[3] + h10_f.sum()
            if partner_t is not None:
                p_hit = (top10_preds[:, :1].squeeze(1) == partner_t) & (partner_t >= 0)
                ov_hits[4] = ov_hits[4] + (((h1 | p_hit) & eval_mask).to(torch.float64)).sum()
            else:
                ov_hits[4] = ov_hits[4] + h1_f.sum()

            for b_i, (_b_key, a_val, p_val) in enumerate(bucket_defs):
                bf = ((act == a_val) & (ph == p_val) & eval_mask).to(torch.float64)
                b_stats[b_i][0] = b_stats[b_i][0] + (h1_f * bf).sum()
                b_stats[b_i][1] = b_stats[b_i][1] + (h3_f * bf).sum()
                b_stats[b_i][2] = b_stats[b_i][2] + (h5_f * bf).sum()
                b_stats[b_i][3] = b_stats[b_i][3] + (h10_f * bf).sum()
                b_stats[b_i][4] = b_stats[b_i][4] + bf.sum()

    packed = (
        torch.stack(
            [
                total_loss_t,
                total_count_t,
                win_correct_late_t,
                win_total_late_t,
                inter_brier_t,
                inter_total_t,
                term_correct_draft_t,
                term_correct_elo_t,
                term_correct_combined_t,
                term_brier_draft_t,
                term_brier_combined_t,
                term_total_t,
                *ov_hits,
                *(val for row in b_stats for val in row),
            ]
        )
        .cpu()
        .tolist()
    )

    (
        total_loss,
        total_count,
        win_correct_late,
        win_total_late,
        inter_brier_sum,
        inter_total,
        term_correct_draft,
        term_correct_elo,
        term_correct_combined,
        term_brier_draft,
        term_brier_combined,
        term_total,
    ) = packed[:12]
    ov_vals = [int(round(v)) for v in packed[12:17]]
    metrics: dict = {
        "overall": {
            "top1": ov_vals[0],
            "top3": ov_vals[1],
            "top5": ov_vals[2],
            "top10": ov_vals[3],
            "set_top1": ov_vals[4],
            "total": int(round(total_count)),
        }
    }
    offset = 17
    for b_key, _a_val, _p_val in bucket_defs:
        bv = [int(round(v)) for v in packed[offset : offset + 5]]
        offset += 5
        metrics[b_key] = {"top1": bv[0], "top3": bv[1], "top5": bv[2], "top10": bv[3], "total": bv[4]}

    avg_loss = float(total_loss / max(1.0, total_count))
    win_acc = float((win_correct_late / max(1.0, win_total_late)) * 100.0)
    term_tot_i = int(round(term_total))
    inter_tot_i = int(round(inter_total))
    metrics["win_eval"] = {
        "phase2_acc": win_acc,
        "terminal_acc": float((term_correct_draft / max(1.0, term_total)) * 100.0) if term_tot_i else 0.0,
        "terminal_brier": float(term_brier_draft / max(1.0, term_total)) if term_tot_i else 0.0,
        "intermediate_pick_brier": float(inter_brier_sum / max(1.0, inter_total)) if inter_tot_i else 0.0,
        "intermediate_pick_total": inter_tot_i,
        "elo_only_acc": float((term_correct_elo / max(1.0, term_total)) * 100.0) if term_tot_i else 0.0,
        "draft_plus_elo_acc": float((term_correct_combined / max(1.0, term_total)) * 100.0) if term_tot_i else 0.0,
        "draft_plus_elo_brier": float(term_brier_combined / max(1.0, term_total)) if term_tot_i else 0.0,
        "terminal_total": term_tot_i,
    }
    if return_per_row_losses:
        losses_cat = torch.cat(row_losses_dev, dim=0).cpu() if row_losses_dev else torch.empty(0)
        valid_cat = torch.cat(row_valid_dev, dim=0).cpu() if row_valid_dev else torch.empty(0, dtype=torch.bool)
        metrics["_per_row_losses"] = (losses_cat, valid_cat)
    return avg_loss, metrics, win_acc
