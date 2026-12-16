"""Draft step table, model input encoding and ONNX inference shared by the predictor.

- The 18 canonical tournament draft steps (Phase 1 and Phase 2 bans and picks).
- Encodes draft states into model input arrays and runs the served ONNX model.
- Matches a draft query to its step index, even when bans are entered out of order.
"""

from __future__ import annotations

import os
from collections.abc import Sequence
from typing import TYPE_CHECKING, Any, NamedTuple

import numpy as np

if TYPE_CHECKING:
    pass

# 18 canonical draft steps in tournament mode:
# (step_idx, phase, action_type, side) where action_type: 0=BAN, 1=PICK; side: 0=BLUE, 1=RED
DRAFT_STEPS = [
    (0, 1, 0, 0),  # Blue Ban 1
    (1, 1, 0, 1),  # Red Ban 1
    (2, 1, 0, 0),  # Blue Ban 2
    (3, 1, 0, 1),  # Red Ban 2
    (4, 1, 1, 0),  # Blue Pick 1
    (5, 1, 1, 1),  # Red Pick 1
    (6, 1, 1, 1),  # Red Pick 2
    (7, 1, 1, 0),  # Blue Pick 2
    (8, 1, 1, 0),  # Blue Pick 3
    (9, 1, 1, 1),  # Red Pick 3
    (10, 2, 0, 1),  # Red Ban 3
    (11, 2, 0, 0),  # Blue Ban 3
    (12, 2, 0, 1),  # Red Ban 4
    (13, 2, 0, 0),  # Blue Ban 4
    (14, 2, 1, 1),  # Red Pick 4
    (15, 2, 1, 0),  # Blue Pick 4
    (16, 2, 1, 0),  # Blue Pick 5
    (17, 2, 1, 1),  # Red Pick 5
]

MAX_HISTORY_LEN = 17


def _build_step_lookup() -> tuple[
    dict[tuple[int, int, int, int, int, int, int], int],
    list[tuple[int, int, int, int, int, int, int, int]],
]:
    """Maps exact and pick/ban-count descriptors -> DRAFT_STEPS index."""
    lookup: dict[tuple[int, int, int, int, int, int, int], int] = {}
    step_counts: list[tuple[int, int, int, int, int, int, int, int]] = []
    done = {(side, act): 0 for side in (0, 1) for act in (0, 1)}
    for step_idx, phase, act, side in DRAFT_STEPS:
        bp, rp, bb, rb = done[(0, 1)], done[(1, 1)], done[(0, 0)], done[(1, 0)]
        key = (phase, act, side, bp, rp, bb, rb)
        lookup.setdefault(key, step_idx)
        step_counts.append((step_idx, phase, act, side, bp, rp, bb, rb))
        done[(side, act)] += 1
    return lookup, step_counts


_STEP_LOOKUP, _STEP_COUNTS = _build_step_lookup()


class ModelInput(NamedTuple):
    """One draft position from the acting team's point of view (hero ids, not names)."""

    ally_picks: Sequence[int]
    enemy_picks: Sequence[int]
    ally_bans: Sequence[int]
    enemy_bans: Sequence[int]
    global_bans: Sequence[int]
    meta: Sequence[float]
    act_type: int
    phase: int
    ally_global_bans: Sequence[int] = ()
    enemy_global_bans: Sequence[int] = ()


def sequence_events(inp: ModelInput) -> list[tuple[int, int, int]]:
    """Reconstruct (hero_id, token_type, step_idx) in exact DRAFT_STEPS turn order matching training."""
    acting_side = 1 if (len(inp.meta) > 3 and inp.meta[3] >= 0.5) else 0
    if acting_side == 0:
        b_picks, r_picks = inp.ally_picks, inp.enemy_picks
        b_bans, r_bans = inp.ally_bans, inp.enemy_bans
    else:
        b_picks, r_picks = inp.enemy_picks, inp.ally_picks
        b_bans, r_bans = inp.enemy_bans, inp.ally_bans

    bp_i = rp_i = bb_i = rb_i = 0
    events: list[tuple[int, int, int]] = []
    for step_idx, _phase, act_ev, side_ev in DRAFT_STEPS:
        h: int | None = None
        if act_ev == 0:
            if side_ev == 0 and bb_i < len(b_bans):
                h = b_bans[bb_i]
                bb_i += 1
            elif side_ev == 1 and rb_i < len(r_bans):
                h = r_bans[rb_i]
                rb_i += 1
        else:
            if side_ev == 0 and bp_i < len(b_picks):
                h = b_picks[bp_i]
                bp_i += 1
            elif side_ev == 1 and rp_i < len(r_picks):
                h = r_picks[rp_i]
                rp_i += 1
        if h is not None and h != -1:
            same_side = side_ev == acting_side
            ttype = (1 if same_side else 2) if act_ev == 1 else (3 if same_side else 4)
            events.append((h, ttype, step_idx))

    # Append any overflow tokens from custom/non-standard board states
    for h in b_bans[bb_i:]:
        if h is not None and h != -1:
            events.append((h, 3 if acting_side == 0 else 4, 17))
    for h in r_bans[rb_i:]:
        if h is not None and h != -1:
            events.append((h, 4 if acting_side == 0 else 3, 17))
    for h in b_picks[bp_i:]:
        if h is not None and h != -1:
            events.append((h, 1 if acting_side == 0 else 2, 17))
    for h in r_picks[rp_i:]:
        if h is not None and h != -1:
            events.append((h, 2 if acting_side == 0 else 1, 17))
    return events


def encode_batch(
    inputs: Sequence[ModelInput],
    num_heroes: int,
    dual_global_ban: bool = False,
) -> tuple[np.ndarray, ...]:
    """Builds the 12 (or 14 with dual Global Ban) model input arrays in RoVDraftGNNTransformer.forward order."""
    n = len(inputs)
    ap = np.zeros((n, num_heroes), dtype=np.float32)
    ep = np.zeros((n, num_heroes), dtype=np.float32)
    ab = np.zeros((n, num_heroes), dtype=np.float32)
    eb = np.zeros((n, num_heroes), dtype=np.float32)
    unavail = np.zeros((n, num_heroes), dtype=np.bool_)
    agb = np.zeros((n, num_heroes), dtype=np.float32) if dual_global_ban else None
    egb = np.zeros((n, num_heroes), dtype=np.float32) if dual_global_ban else None
    tok_heroes = np.zeros((n, MAX_HISTORY_LEN), dtype=np.int64)
    tok_types = np.zeros((n, MAX_HISTORY_LEN), dtype=np.int64)
    tok_steps = np.zeros((n, MAX_HISTORY_LEN), dtype=np.int64)
    tok_pad = np.ones((n, MAX_HISTORY_LEN), dtype=np.bool_)
    meta_dim = len(inputs[0].meta) if inputs else 11
    meta = np.zeros((n, meta_dim), dtype=np.float32)
    act_types = np.zeros(n, dtype=np.int64)
    phases = np.zeros(n, dtype=np.int64)

    for row, inp in enumerate(inputs):
        # list() matters: a tuple index would be read as a multi-dimensional index
        ap[row, list(inp.ally_picks)] = 1.0
        ep[row, list(inp.enemy_picks)] = 1.0
        ab[row, list(inp.ally_bans)] = 1.0
        eb[row, list(inp.enemy_bans)] = 1.0
        on_board = [*inp.ally_picks, *inp.enemy_picks, *inp.ally_bans, *inp.enemy_bans]
        unavail[row, [*on_board, *inp.global_bans]] = True
        if agb is not None and egb is not None:
            if inp.ally_global_bans:
                agb[row, list(inp.ally_global_bans)] = 1.0
            if inp.enemy_global_bans:
                egb[row, list(inp.enemy_global_bans)] = 1.0
            if on_board:
                agb[row, on_board] = 0.0
                egb[row, on_board] = 0.0

        events = sequence_events(inp)[:MAX_HISTORY_LEN]
        if events:
            k = len(events)
            tok_heroes[row, :k], tok_types[row, :k], tok_steps[row, :k] = zip(*events)
            tok_pad[row, :k] = False

        meta[row] = inp.meta
        act_types[row] = inp.act_type
        phases[row] = inp.phase

    base = (ap, ep, ab, eb, unavail, tok_heroes, tok_types, tok_steps, tok_pad, meta, act_types, phases)
    if agb is not None and egb is not None:
        return (*base, agb, egb)
    return base


ONNX_INPUT_NAMES = (
    "ally_picks_vec",
    "enemy_picks_vec",
    "ally_bans_vec",
    "enemy_bans_vec",
    "unavailable_mask",
    "tok_heroes",
    "tok_types",
    "tok_steps",
    "tok_pad_mask",
    "meta_ctx",
    "action_type",
    "phase",
)
ONNX_INPUT_NAMES_DUAL_GB = (*ONNX_INPUT_NAMES, "ally_gb_vec", "enemy_gb_vec")
ONNX_OUTPUT_NAMES = ["policy_logits", "q_win_logits"]


class OnnxDraftModel:
    """ONNX Runtime inference wrapper matching the run_model() batch contract."""

    def __init__(self, onnx_path: str | os.PathLike[str], num_threads: int | None = None):
        import onnxruntime as ort

        sess_opts = ort.SessionOptions()
        if num_threads is not None and num_threads > 0:
            sess_opts.intra_op_num_threads = int(num_threads)
            sess_opts.inter_op_num_threads = 1
        self.onnx_path = str(onnx_path)
        self.session = ort.InferenceSession(
            self.onnx_path,
            sess_options=sess_opts,
            providers=["CPUExecutionProvider"],
        )
        self.input_names = tuple(inp.name for inp in self.session.get_inputs())
        self.use_dual_global_ban = "ally_gb_vec" in self.input_names

    def run_arrays(self, arrays: tuple[np.ndarray, ...]) -> tuple[np.ndarray, np.ndarray]:
        """Run one batched ONNX Runtime forward pass using numpy arrays from encode_batch()."""
        inputs = dict(zip(self.input_names, arrays[: len(self.input_names)], strict=True))
        logits, win_logits = self.session.run(ONNX_OUTPUT_NAMES, inputs)
        return logits, win_logits


def _masked_softmax_np(logits: np.ndarray, unavail: np.ndarray) -> np.ndarray:
    """Compute numerically stable masked softmax along the hero axis in pure NumPy."""
    masked = np.where(unavail, -1e9, logits.astype(np.float32, copy=False))
    shifted = masked - np.max(masked, axis=-1, keepdims=True)
    exp = np.exp(np.clip(shifted, -80.0, 0.0))
    exp = np.where(unavail, 0.0, exp)
    sums = exp.sum(axis=-1, keepdims=True)
    return np.where(sums > 0.0, exp / np.maximum(sums, 1e-12), 0.0).astype(np.float32, copy=False)


def _sigmoid_np(x: np.ndarray) -> np.ndarray:
    """Compute numerically stable sigmoid in pure NumPy."""
    clipped = np.clip(x.astype(np.float32, copy=False), -60.0, 60.0)
    return (1.0 / (1.0 + np.exp(-clipped))).astype(np.float32, copy=False)


def run_model(
    model: Any,
    arrays: tuple[np.ndarray, ...],
    device: Any = None,
) -> tuple[np.ndarray, np.ndarray]:
    """Runs one batched forward pass; returns (policy probs, acting-team win probs) numpy arrays."""
    if isinstance(model, OnnxDraftModel):
        logits_np, q_win_np = model.run_arrays(arrays)
    else:
        import torch

        with torch.inference_mode():
            tensors = tuple(
                torch.from_numpy(a).to(device) if device is not None else torch.from_numpy(a) for a in arrays
            )
            logits_t, q_win_t = model(*tensors)
            logits_np = logits_t.detach().cpu().numpy()
            q_win_np = q_win_t.detach().cpu().numpy()
    return _masked_softmax_np(logits_np, arrays[4]), _sigmoid_np(q_win_np)


def find_matching_step(
    side_val: int,
    act_type: int,
    phase: int,
    b_picks_len: int,
    r_picks_len: int,
    b_bans_len: int,
    r_bans_len: int,
) -> int:
    """Find the exact step index matching current draft configuration.

    When bans are omitted or entered out-of-order (partial-ban query), match by
    phase, action_type, side_val, and pick counts first so pick queries never
    collapse onto Ban steps 0/1.
    """
    key = (phase, act_type, side_val, b_picks_len, r_picks_len, b_bans_len, r_bans_len)
    if key in _STEP_LOOKUP:
        return _STEP_LOOKUP[key]

    candidates = [row for row in _STEP_COUNTS if row[1] == phase and row[2] == act_type and row[3] == side_val]
    if not candidates:
        candidates = [row for row in _STEP_COUNTS if row[2] == act_type and row[3] == side_val]
    if not candidates:
        return min(b_picks_len + r_picks_len + b_bans_len + r_bans_len, 17)

    def _distance(row: tuple[int, int, int, int, int, int, int, int]) -> tuple[int, int, int]:
        step_idx, _p, _a, _s, bp, rp, bb, rb = row
        pick_diff = abs(bp - b_picks_len) + abs(rp - r_picks_len)
        ban_diff = abs(bb - b_bans_len) + abs(rb - r_bans_len)
        primary = pick_diff if act_type == 1 else ban_diff
        secondary = ban_diff if act_type == 1 else pick_diff
        return (primary, secondary, step_idx)

    return min(candidates, key=_distance)[0]
