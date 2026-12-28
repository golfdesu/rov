"""Tests for the SOTA v2.1 ablation, data hygiene, neural invariants, ONNX parity, and refit pipeline."""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import torch

ROOT = Path(__file__).resolve().parents[1]
SOTA_PT = ROOT / "models" / "sota_draft_gnn_transformer.pt"


def _base_game(series_id: str = "SYN_V21", game_number: int = 1, date: str = "December 10, 2026 - 18:00") -> dict:
    return {
        "series_id": series_id,
        "game_number": game_number,
        "year": "2026",
        "date": date,
        "league": "RPL",
        "blue_win": 1,
        "is_true_order": True,
        "blue_picks": ["Yena", "Nakroth", "Liliana", "Violet", "Thane"],
        "red_picks": ["Airi", "Billow", "Iggy", "Valhein", "TeeMee"],
        "blue_bans": ["Evita", "Riktor", "Alice", "Elsu"],
        "red_bans": ["Keera", "Capheny", "Lorion", "Mina"],
        "blue_global_bans": ["Hayate", "Dolia", "Toro"],
        "red_global_bans": ["Toro", "Marja", "Florentino"],  # Toro intentionally overlaps both GB pools
    }


def _tiny_graphs_and_priors(n: int = 130, feat_dim: int = 37):
    rng = np.random.default_rng(7)
    hero_features = rng.normal(0.0, 0.2, size=(n, feat_dim)).astype(np.float32)
    lane_probs = rng.dirichlet(np.ones(5), size=n).astype(np.float32)
    zmat = np.zeros((n, n), dtype=np.float32)
    zvec = np.zeros(n, dtype=np.float32)
    graphs = {
        "adj_copick": zmat.copy(),
        "adj_synergy": zmat.copy(),
        "adj_counter": zmat.copy(),
        "adj_countered_by": zmat.copy(),
        "co_pick_mat": zmat.copy(),
        "counter_pick_mat": zmat.copy(),
        "ban_target_mat": zmat.copy(),
        "ban_unlock_mat": zmat.copy(),
        "ban_chain_mat": zmat.copy(),
        "protect_mat": zmat.copy(),
        "synergy_mat": zmat.copy(),
        "counter_mat": zmat.copy(),
        "skill_matrix": rng.integers(0, 2, size=(n, 10)).astype(np.float32),
    }
    priors = {
        "pick_log_prior": np.full(n, -4.8, dtype=np.float32),
        "ban_p1_log_prior": np.full(n, -4.8, dtype=np.float32),
        "ban_p2_log_prior": np.full(n, -4.8, dtype=np.float32),
        "pick_2026_log_prior": np.full(n, -4.8, dtype=np.float32),
        "ban_p1_2026_log_prior": np.full(n, -4.8, dtype=np.float32),
        "ban_p2_2026_log_prior": np.full(n, -4.8, dtype=np.float32),
        "ban_p1_exposure_log_prior": np.full(n, -4.8, dtype=np.float32),
        "ban_p2_exposure_log_prior": np.full(n, -4.8, dtype=np.float32),
        "pick_momentum": zvec.copy(),
        "ban_p1_momentum": zvec.copy(),
        "ban_p2_momentum": zvec.copy(),
        "league_pick_log_priors": np.full((4, n), -4.8, dtype=np.float32),
        "league_ban_p1_log_priors": np.full((4, n), -4.8, dtype=np.float32),
        "league_ban_p2_log_priors": np.full((4, n), -4.8, dtype=np.float32),
        "hero_base_win_adv": zvec.copy(),
        "hero_support": np.ones(n, dtype=np.float32),
    }
    return hero_features, lane_probs, graphs, priors


def test_target_independence_and_shared_encoder_parity():
    """Changing a target hero leaves all 14 encoded input tensors bit-identical and matches encode_batch."""
    from src.ml.sota_data import load_sota_data_and_graphs
    from src.ml.sota_tensors import build_tensor_dataset
    from src.shared.draft_mcts import DRAFT_STEPS, ModelInput, encode_batch

    _, hero_to_id, _, lane_probs, priority_scores, *_ = load_sota_data_and_graphs(train_ratio=1.0)
    g1 = _base_game("TI_1", 1)
    # Swap step 4 target (Blue Pick 1: Yena -> Florentino, which is in Red's GB pool) and also test overlapping Toro
    g2 = _base_game("TI_2", 1)
    g2["blue_picks"] = ["Toro", "Nakroth", "Liliana", "Violet", "Thane"]

    ds1 = build_tensor_dataset([g1], hero_to_id, lane_probs, priority_scores, target_independent_gb=True)
    ds2 = build_tensor_dataset([g2], hero_to_id, lane_probs, priority_scores, target_independent_gb=True)
    # Input tensor indices: 0..11 plus 18 (agb) and 19 (egb)
    input_indices = (*range(12), 18, 19)
    for row in range(5):  # steps 0..4 share identical prefix
        for idx in input_indices:
            assert torch.equal(ds1.tensors[idx][row], ds2.tensors[idx][row]), f"Mismatch at row={row}, tensor={idx}"

    # Verify exact match with src.shared.draft_mcts.encode_batch on step 4 (Blue Pick 1)
    b_gb = [hero_to_id[h] for h in g1["blue_global_bans"]]
    r_gb = [hero_to_id[h] for h in g1["red_global_bans"]]
    b_b = [hero_to_id[h] for h in g1["blue_bans"][:2]]
    r_b = [hero_to_id[h] for h in g1["red_bans"][:2]]
    step_idx, phase, act_type, side = DRAFT_STEPS[4]
    meta = [
        step_idx / 17.0,
        float(phase == 2),
        float(act_type == 1),
        float(side == 1),
        1.0,
        0.0,
        0.0,
        1.0,
        0.0,
        0.0,
        0.0,
    ]
    enc = encode_batch(
        [
            ModelInput(
                ally_picks=[],
                enemy_picks=[],
                ally_bans=b_b,
                enemy_bans=r_b,
                global_bans=b_gb,
                meta=meta,
                act_type=act_type,
                phase=phase,
                ally_global_bans=b_gb,
                enemy_global_bans=r_gb,
            )
        ],
        num_heroes=len(hero_to_id),
        dual_global_ban=True,
    )
    assert np.array_equal(ds1.tensors[4][4].numpy(), enc[4][0])
    assert np.array_equal(ds1.tensors[18][4].numpy(), enc[12][0])
    assert np.array_equal(ds1.tensors[19][4].numpy(), enc[13][0])


def test_anomalous_duplicate_target_is_quarantined_without_nan():
    """An illegal duplicate target already on board keeps inputs unmutated and gets zero loss weight."""
    from src.ml.sota_data import load_sota_data_and_graphs
    from src.ml.sota_eval import evaluate_sota_model
    from src.ml.sota_model import RoVDraftGNNTransformer
    from src.ml.sota_tensors import build_tensor_dataset

    hero_names, hero_to_id, hero_features, lane_probs, priority_scores, graphs, priors, *_ = load_sota_data_and_graphs(
        train_ratio=1.0
    )
    bad = _base_game("BAD_DUP", 1)
    bad["red_picks"] = ["Yena", "Billow", "Iggy", "Valhein", "TeeMee"]  # duplicates Blue Pick 1 'Yena'
    ds = build_tensor_dataset([bad], hero_to_id, lane_probs, priority_scores, target_independent_gb=True)
    yena_id = hero_to_id["Yena"]
    # Step 5 is Red Pick 1 attempting to pick already-picked Yena
    assert bool(ds.tensors[4][5, yena_id])
    assert float(ds.tensors[14][5]) == 0.0
    assert float(ds.tensors[15][5]) == 0.0

    model = RoVDraftGNNTransformer(
        num_heroes=len(hero_names),
        hero_features=hero_features,
        lane_probs=lane_probs,
        graphs=graphs,
        priors=priors,
        d_model=64,
        nhead=4,
        num_layers=1,
        use_dual_global_ban=True,
        use_anti_sym_value=True,
    )
    loss, _, win_acc = evaluate_sota_model(model, torch.utils.data.DataLoader(ds, batch_size=18), torch.device("cpu"))
    assert np.isfinite(loss) and np.isfinite(win_acc)


def test_chronological_missing_ban_slot_invariant(tmp_path):
    """A missing Phase-1 ban must never shift Phase-2 bans into Phase 1."""
    from src.ml.sota_data import load_sota_data_and_graphs

    g = _base_game("MISS_B1", 1)
    g["blue_bans"] = ["", "Riktor", "Marja", "Dolia"]
    g["red_bans"] = ["Keera", "Capheny", "Lorion", "Mina"]
    p = tmp_path / "miss.json"
    p.write_text(json.dumps([g]), encoding="utf-8")

    _, hero_to_id, _, _, _, graphs, priors, *_ = load_sota_data_and_graphs(dataset_path=p, train_ratio=1.0)
    marja = hero_to_id["Marja"]
    dolia = hero_to_id["Dolia"]
    riktor = hero_to_id["Riktor"]
    # Marja and Dolia must sit in Phase 2 (higher ban_p2_log_prior than Riktor), never Phase 1!
    assert priors["ban_p2_log_prior"][marja] > priors["ban_p1_log_prior"][marja]
    assert priors["ban_p2_log_prior"][dolia] > priors["ban_p1_log_prior"][dolia]
    assert priors["ban_p1_log_prior"][riktor] > priors["ban_p2_log_prior"][riktor]
    # Dolia is an eligible Blue Phase-2 ban (not in Red's GB) protecting Blue Phase-1 ally Yena;
    # Marja is already in Red's GB pool (ineligible to ban against Red) and Riktor is a Phase-1 ban.
    assert graphs["protect_mat"][dolia, hero_to_id["Yena"]] > 0.0
    assert graphs["protect_mat"][marja, hero_to_id["Yena"]] == 0.0
    assert graphs["protect_mat"][riktor, hero_to_id["Yena"]] == 0.0


def test_cutoff_ratio_before_full_refit_has_zero_future_leakage():
    """cutoff_ratio=0.70 with train_ratio=1.0 returns only the historical 70% prefix with val_games=[]."""
    from src.ml.sota_data import load_sota_data_and_graphs

    *_, full_train, _ = load_sota_data_and_graphs(train_ratio=1.0, cutoff_ratio=1.0)
    *_, scoped_train, scoped_val = load_sota_data_and_graphs(train_ratio=1.0, cutoff_ratio=0.70)
    assert scoped_val == []
    assert len(scoped_train) < len(full_train)
    tail_series = {(g["series_id"], g["game_number"]) for g in full_train[-200:]}
    scoped_keys = {(g["series_id"], g["game_number"]) for g in scoped_train}
    assert not (scoped_keys & tail_series)


def test_elo_2025_boundary_and_future_ban_free_propensity(tmp_path):
    """compute_rolling_team_elo excludes pre-2025-08-01 games; propensity ordering ignores enemy P2 bans."""
    from src.ml.sota_data import compute_rolling_team_elo
    from src.ml.sota_tensors import order_team_picks_by_propensity

    games = [
        {
            "series_id": "OLD_2024",
            "game_number": 1,
            "year": "2024",
            "date": "2024-06-01",
            "blue_team": "TEAM_A",
            "red_team": "TEAM_B",
            "blue_win": 1,
        },
        {
            "series_id": "NEW_2026",
            "game_number": 1,
            "year": "2026",
            "date": "2026-03-01",
            "blue_team": "TEAM_A",
            "red_team": "TEAM_B",
            "blue_win": 0,
        },
    ]
    p = tmp_path / "elo.json"
    p.write_text(json.dumps(games), encoding="utf-8")
    elos = compute_rolling_team_elo(matches_path=p, min_date="2025-08-01")
    assert ("OLD_2024", 1) not in elos
    assert elos[("NEW_2026", 1)] == (1500.0, 1500.0)

    prop = np.full((2, 10), 0.5, dtype=np.float32)
    prop[0, [0, 1, 2, 3, 4]] = [0.90, 0.80, 0.70, 0.25, 0.15]
    lane_probs = np.eye(5, dtype=np.float32)
    lane_probs = np.vstack([lane_probs, lane_probs])
    out = order_team_picks_by_propensity([4, 3, 2, 1, 0], side=0, p1_propensity=prop, lane_probs=lane_probs)
    assert out[:3] == [0, 1, 2]
    assert set(out[3:]) == {3, 4}


def test_gpu_batcher_sim_swap_matches_manual_swap():
    """GPUTensorBatcher(..., sim_swap_prob=1.0) matches manual swaps across ALL 21 tensors including enemy GB."""
    from src.ml.sota_data import load_sota_data_and_graphs
    from src.ml.sota_model import GPUTensorBatcher
    from src.ml.sota_tensors import build_tensor_dataset

    _, hero_to_id, _, lane_probs, priority_scores, *_ = load_sota_data_and_graphs(train_ratio=1.0)
    orig = _base_game("SWAP_1", 1)
    # Place pair members into the opposing team's GB pool (valid picks for acting side, enemy GB for opponent):
    # Blue GB contains Airi (Red P1 at step 5); Red GB contains Nakroth (Blue P2 at step 7) & Violet (Blue P4 at step 15).
    orig["blue_global_bans"] = ["Hayate", "Dolia", "Airi"]
    orig["red_global_bans"] = ["Toro", "Nakroth", "Violet"]
    swapped = {**orig}
    # Swap all 3 simultaneous pairs: Blue (P2<->P3, P4<->P5) and Red (P1<->P2)
    swapped["blue_picks"] = ["Yena", "Liliana", "Nakroth", "Thane", "Violet"]
    swapped["red_picks"] = ["Billow", "Airi", "Iggy", "Valhein", "TeeMee"]

    ds_orig = build_tensor_dataset([orig], hero_to_id, lane_probs, priority_scores, target_independent_gb=True)
    ds_manual = build_tensor_dataset([swapped], hero_to_id, lane_probs, priority_scores, target_independent_gb=True)
    batcher = GPUTensorBatcher(ds_orig, batch_size=18, shuffle=True, device=torch.device("cpu"), sim_swap_prob=1.0)
    epoch_bufs = batcher._build_epoch_tensors()
    assert len(epoch_bufs) == len(ds_manual.tensors) == 21
    for t_idx in range(21):
        assert torch.equal(epoch_bufs[t_idx], ds_manual.tensors[t_idx]), f"Mismatch in tensor {t_idx}"

    # Verify reset_swap_rng reproduces identical stochastic epoch swaps
    b2 = GPUTensorBatcher(
        ds_orig, batch_size=18, shuffle=True, device=torch.device("cpu"), sim_swap_prob=0.5, swap_seed=99
    )
    b2.reset_swap_rng(99)
    first_draw = [t.clone() for t in b2._build_epoch_tensors()]
    b2.reset_swap_rng(99)
    second_draw = b2._build_epoch_tensors()
    for t_idx in range(21):
        assert torch.equal(first_draw[t_idx], second_draw[t_idx])


def test_v21_neural_invariants_and_onnx_realistic_parity(tmp_path):
    """Verify bipartite lanes, skew symmetry, dueling centering, grouped calib, dead-head omission, and ONNX parity."""
    from scripts.export_onnx import export_model
    from src.ml.sota_eval import calibrate_grouped_value_temperatures
    from src.ml.sota_model import RoVDraftGNNTransformer

    feat, lanes, graphs, priors = _tiny_graphs_and_priors(130, 37)
    # Make heroes 0 and 1 both flex DS/Roam so marginal clipping would lose occupancy (< 2.0)
    lanes[0] = np.array([0.55, 0.0, 0.0, 0.0, 0.45], dtype=np.float32)
    lanes[1] = np.array([0.55, 0.0, 0.0, 0.0, 0.45], dtype=np.float32)

    cfg = {
        "d_model": 256,
        "nhead": 4,
        "num_layers": 1,
        "dropout": 0.1,
        "use_global_ban_context": True,
        "use_dual_global_ban": True,
        "use_ban_unlock_edges": True,
        "use_anti_sym_value": True,
        "use_v21_ban2_features": True,
        "use_bipartite_lane_deficit": True,
        "use_channel_gnn_gate": True,
        "omit_dead_value_head": True,
        "use_dueling_centering": True,
        "use_skew_sym_value": True,
        "skew_sym_rank": 8,
        "use_grouped_value_calibration": True,
    }
    base_model = RoVDraftGNNTransformer(130, feat, lanes, graphs, priors, **{**cfg, "omit_dead_value_head": False})
    model = RoVDraftGNNTransformer(130, feat, lanes, graphs, priors, **cfg)
    model.eval()

    # 1. Dead value head omission saves exactly 33,025 params at d_model=256
    p_base = sum(p.numel() for p in base_model.parameters())
    p_v21 = sum(p.numel() for p in model.parameters())
    assert p_base - p_v21 == 33025

    # 2. Bipartite lane occupancy conserves total hero count (= 2.0)
    picks_two_flex = torch.zeros((1, 130), dtype=torch.float32)
    picks_two_flex[0, [0, 1]] = 1.0
    occ, missing = model._compute_missing_lanes(picks_two_flex)
    assert abs(float(occ.sum().item()) - 2.0) < 1e-5
    assert abs(float(missing.sum().item()) - 3.0) < 1e-5

    # 3. Skew-symmetric bilinear value term satisfies exact anti-symmetry and zero diagonal
    with torch.no_grad():
        torch.nn.init.normal_(model.skew_u.weight, std=0.2)
        torch.nn.init.normal_(model.skew_v.weight, std=0.2)
        model.skew_gate.fill_(0.5)
        ap = torch.zeros((3, 130))
        ep = torch.zeros((3, 130))
        ap[0, [2, 3, 4]] = 1.0
        ep[0, [5, 6, 7]] = 1.0
        ap[1, [5, 6, 7]] = 1.0
        ep[1, [2, 3, 4]] = 1.0
        ap[2, [2, 3, 4]] = 1.0
        ep[2, [2, 3, 4]] = 1.0
        ab = torch.zeros((3, 130))
        eb = torch.zeros((3, 130))
        mask = torch.zeros((3, 130), dtype=torch.bool)
        mask[:, :2] = True  # mask first 2 heroes to verify legal-only centering
        th = torch.zeros((3, 17), dtype=torch.long)
        tt = torch.zeros((3, 17), dtype=torch.long)
        ts = torch.zeros((3, 17), dtype=torch.long)
        tpad = torch.ones((3, 17), dtype=torch.bool)
        mctx = torch.zeros((3, 11))
        act = torch.ones(3, dtype=torch.long)
        ph = torch.ones(3, dtype=torch.long)
        _, q_win = model(ap, ep, ab, eb, mask, th, tt, ts, tpad, mctx, act, ph, ab, eb)

        # Independently compute v_state (anti_sym_mlp + skew_sym) to verify non-tautological dueling centering!
        h_gnn = model.precompute_gnn_embeddings()
        ap_e, ep_e = torch.matmul(ap, h_gnn), torch.matmul(ep, h_gnn)
        al, _ = model._compute_missing_lanes(ap)
        el, _ = model._compute_missing_lanes(ep)
        as_, es_ = torch.matmul(ap, model.skill_matrix) * 0.2, torch.matmul(ep, model.skill_matrix) * 0.2
        diff_ae = torch.cat([ap_e - ep_e, torch.zeros_like(ap_e), as_ - es_, al - el], dim=-1)
        v_indep = 0.5 * (model.anti_sym_mlp(diff_ae) - model.anti_sym_mlp(-diff_ae))
        ra = torch.cat([ap_e / ap.sum(dim=-1, keepdim=True).clamp_min(1.0), as_, al], dim=-1)
        rb = torch.cat([ep_e / ep.sum(dim=-1, keepdim=True).clamp_min(1.0), es_, el], dim=-1)
        z_sk = (model.skew_u(ra) * model.skew_v(rb)).sum(dim=-1, keepdim=True) - (
            model.skew_u(rb) * model.skew_v(ra)
        ).sum(dim=-1, keepdim=True)
        v_indep = (v_indep + model.skew_gate * torch.tanh(z_sk)).squeeze(-1)

        legal_means = q_win[:, 2:].mean(dim=-1)
        assert torch.allclose(legal_means, v_indep, atol=1e-5)
        assert abs(float(v_indep[0] + v_indep[1])) < 1e-5
        assert abs(float(v_indep[2])) < 1e-6

    # 4. Grouped value calibration fits 5 finite positive scales with consistent step metadata
    n_rows = 18
    mctx_cal = torch.zeros((n_rows, 11))
    mctx_cal[:, 0] = torch.arange(n_rows, dtype=torch.float32) / 17.0
    dummy_ds = torch.utils.data.TensorDataset(
        torch.zeros((n_rows, 130)),
        torch.zeros((n_rows, 130)),
        torch.zeros((n_rows, 130)),
        torch.zeros((n_rows, 130)),
        torch.zeros((n_rows, 130), dtype=torch.bool),
        torch.zeros((n_rows, 17), dtype=torch.long),
        torch.zeros((n_rows, 17), dtype=torch.long),
        torch.zeros((n_rows, 17), dtype=torch.long),
        torch.ones((n_rows, 17), dtype=torch.bool),
        mctx_cal,
        torch.tensor([0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 1, 1, 1, 1], dtype=torch.long),
        torch.tensor([1] * 10 + [2] * 8, dtype=torch.long),
        torch.arange(n_rows, dtype=torch.long),
        torch.randint(0, 2, (n_rows,)).float(),
        torch.ones(n_rows),
        torch.ones(n_rows),
        torch.zeros(n_rows),
        torch.arange(n_rows, dtype=torch.long),
        torch.zeros((n_rows, 130)),
        torch.zeros((n_rows, 130)),
        torch.full((n_rows,), -1, dtype=torch.long),
    )
    cal_rep = calibrate_grouped_value_temperatures(
        model, torch.utils.data.DataLoader(dummy_ds, batch_size=18), torch.device("cpu")
    )
    assert len(cal_rep["group_scales"]) == 5
    assert all(0.1 <= s <= 2.0 for s in cal_rep["group_scales"])
    assert cal_rep["groups"]["terminal"]["count"] == 1

    # 5. Export full SOTA v2.1 checkpoint to 14-input ONNX and verify parity on 24-row realistic draft corpus
    pt_path = tmp_path / "v21.pt"
    onnx_path = tmp_path / "v21.onnx"
    torch.save(
        {
            "architecture": "RoVDraftGNNTransformer",
            "model_config": cfg,
            "model_state_dict": model.state_dict(),
            "hero_names": [f"Hero_{i}" for i in range(130)],
            "hero_to_id": {f"Hero_{i}": i for i in range(130)},
            "hero_features": feat,
            "lane_probs": lanes,
            "graphs": graphs,
            "priors": priors,
            "val_loss": 2.75,
        },
        pt_path,
    )
    export_model(pt_path, onnx_path, max_diff=1e-4)
    assert onnx_path.exists()

    # 6. Default checkpoint backward compatibility (strict=True) AND exact parity with served ONNX
    served_onnx = ROOT / "models" / "sota_draft_gnn_transformer.onnx"
    if SOTA_PT.exists() and served_onnx.exists():
        import onnxruntime as ort

        from scripts.export_onnx import _realistic_draft_arrays, _sample_arrays
        from src.shared.draft_mcts import ONNX_INPUT_NAMES_DUAL_GB, ONNX_OUTPUT_NAMES

        ckpt = torch.load(SOTA_PT, map_location="cpu", weights_only=False)
        served = RoVDraftGNNTransformer(
            num_heroes=len(ckpt["hero_names"]),
            hero_features=ckpt["hero_features"],
            lane_probs=ckpt["lane_probs"],
            graphs=ckpt["graphs"],
            priors=ckpt["priors"],
            **ckpt["model_config"],
        )
        served.load_state_dict(ckpt["model_state_dict"], strict=True)
        served.eval()
        sess = ort.InferenceSession(str(served_onnx), providers=["CPUExecutionProvider"])
        for arrs in (
            _sample_arrays(1, len(ckpt["hero_names"]), int(served.meta_dim), seed=11, dual_global_ban=True),
            _sample_arrays(8, len(ckpt["hero_names"]), int(served.meta_dim), seed=12, dual_global_ban=True),
            _realistic_draft_arrays(len(ckpt["hero_names"]), int(served.meta_dim), dual_global_ban=True),
        ):
            with torch.inference_mode():
                pt_l, pt_w = served(*(torch.from_numpy(a) for a in arrs))
            ort_l, ort_w = sess.run(list(ONNX_OUTPUT_NAMES), dict(zip(ONNX_INPUT_NAMES_DUAL_GB, arrs, strict=True)))
            assert float(np.max(np.abs(pt_l.numpy() - ort_l))) < 1e-3
            assert float(np.max(np.abs(pt_w.numpy() - ort_w))) < 1e-3


def test_stage2_weight_averager_and_step_budget():
    """ModelWeightAverager updates float weights cleanly without touching bool/int buffers."""
    from src.ml.sota_refit import ModelWeightAverager, compute_stage2_step_budget

    target_steps, t_max_steps = compute_stage2_step_budget(
        best_epoch=8, stage1_rows=43000, batch_size=512, base_epochs=30
    )
    assert target_steps == 8 * 84
    assert t_max_steps == 30 * 84

    class TinyNet(torch.nn.Module):
        def __init__(self):
            super().__init__()
            self.w = torch.nn.Parameter(torch.ones(2))
            self.register_buffer("idx", torch.tensor([1, 2, 3], dtype=torch.long))
            self.register_buffer("flag", torch.tensor([True, False], dtype=torch.bool))

    for mode in ("ema", "tail"):
        net = TinyNet()
        avg = ModelWeightAverager(net, mode=mode, ema_decay=0.5, start_frac=0.0, tail_steps=2, total_planned_steps=2)
        avg.update(net)
        with torch.no_grad():
            net.w.fill_(3.0)
        avg.update(net)
        assert avg.apply_to(net)
        assert torch.allclose(net.w, torch.tensor([2.0, 2.0]), atol=1e-6)
        assert torch.equal(net.idx, torch.tensor([1, 2, 3], dtype=torch.long))
        assert torch.equal(net.flag, torch.tensor([True, False], dtype=torch.bool))


def test_bf16_backward_and_scalar_calibration_quarantine_and_rework_cutoff(tmp_path):
    """Verify bf16 backward stability on quarantined/zero-weighted rows, scalar calib quarantine, and rework cutoff."""
    import torch.nn.functional as F

    from src.ml.sota_data import load_sota_data_and_graphs
    from src.ml.sota_eval import calibrate_value_head_temperature, compute_policy_step_loss
    from src.ml.sota_model import RoVDraftGNNTransformer
    from src.ml.sota_tensors import build_tensor_dataset

    feat, lanes, graphs, priors = _tiny_graphs_and_priors(130, 37)
    model = RoVDraftGNNTransformer(
        130,
        feat,
        lanes,
        graphs,
        priors,
        d_model=64,
        nhead=4,
        num_layers=1,
        use_dual_global_ban=True,
        use_anti_sym_value=True,
        use_v21_ban2_features=True,
        use_bipartite_lane_deficit=True,
        use_dueling_centering=True,
        use_skew_sym_value=True,
        omit_dead_value_head=True,
    )
    model.train()

    B = 4
    ap = torch.zeros((B, 130))
    ep = torch.zeros((B, 130))
    ab = torch.zeros((B, 130))
    eb = torch.zeros((B, 130))
    mask = torch.zeros((B, 130), dtype=torch.bool)
    mask[0, 0] = True  # quarantined/masked target
    th = torch.zeros((B, 17), dtype=torch.long)
    tt = torch.zeros((B, 17), dtype=torch.long)
    ts = torch.zeros((B, 17), dtype=torch.long)
    tpad = torch.ones((B, 17), dtype=torch.bool)
    mctx = torch.zeros((B, 11))
    act = torch.tensor([1, 1, 0, 1], dtype=torch.long)
    ph = torch.tensor([1, 2, 2, 2], dtype=torch.long)
    target = torch.tensor([0, 1, 2, 3], dtype=torch.long)
    partner = torch.tensor([4, -1, -1, 5], dtype=torch.long)
    sw_zero = torch.zeros(B)
    win_lbl = torch.tensor([1.0, 0.0, 1.0, 0.0])

    with torch.amp.autocast("cpu", dtype=torch.bfloat16):
        logits, q_win = model(ap, ep, ab, eb, mask, th, tt, ts, tpad, mctx, act, ph, ab, eb)
        pol = compute_policy_step_loss(
            logits, target, mask, partner_target=partner, label_smoothing=0.08, set_mass_loss_weight=0.10
        )
        pol_loss = (pol * sw_zero).sum() / torch.clamp(sw_zero.sum(), min=1e-5)
        win_loss = (
            F.binary_cross_entropy_with_logits(
                q_win.gather(1, target.unsqueeze(1)).squeeze(1), win_lbl, reduction="none"
            )
            * sw_zero
        ).sum() / torch.clamp(sw_zero.sum(), min=1e-5)
        total = pol_loss + 0.04 * win_loss
    total.backward()
    for name, p in model.named_parameters():
        if p.grad is not None:
            assert torch.isfinite(p.grad).all(), f"Non-finite gradient in {name}"

    # Scalar calibration must ignore quarantined terminal rows (win_w == 0)
    cal_ds = torch.utils.data.TensorDataset(
        ap,
        ep,
        ab,
        eb,
        mask,
        th,
        tt,
        ts,
        tpad,
        mctx,
        act,
        ph,
        target,
        win_lbl,
        torch.zeros(B),
        torch.zeros(B),
        torch.zeros(B),
        torch.full((B,), 17, dtype=torch.long),
        ab,
        eb,
        partner,
    )
    sc, brier = calibrate_value_head_temperature(
        model, torch.utils.data.DataLoader(cal_ds, batch_size=B), torch.device("cpu")
    )
    assert sc == 1.0 and brier == 0.25

    # Historical graph & tensor rework eligibility agree when passing priors["rework_ord_by_id"]
    pre_g = _base_game("PRE_Z", 1, date="September 10, 2026 - 18:00")
    pre_g["blue_picks"] = ["Yena", "Zanis", "Liliana", "Violet", "Thane"]
    p_file = tmp_path / "pre_z.json"
    p_file.write_text(json.dumps([pre_g]), encoding="utf-8")
    _, hero_to_id, _, lp, ps, _, pr, tr_g, _ = load_sota_data_and_graphs(dataset_path=p_file, train_ratio=1.0)
    zanis_id = hero_to_id["Zanis"]
    assert zanis_id not in pr["rework_ord_by_id"]
    ds_cut = build_tensor_dataset(tr_g, hero_to_id, lp, ps, rework_ord_by_id=pr["rework_ord_by_id"])
    assert not bool(ds_cut.tensors[4][0, zanis_id])

    # P1-A & P1-B: duplicate-board games must not pollute denominators/propensity,
    # and opponent-GB-ineligible bans must not enter exposure ban numerators.
    g_clean = _base_game("EXP_OK", 1)
    g_clean["blue_bans"] = ["Evita", "Riktor", "Alice", "Elsu"]
    g_clean["red_bans"] = ["Keera", "Capheny", "Lorion", "Mina"]
    g_clean["red_global_bans"] = ["Toro", "Florentino"]
    g_inelig = _base_game("EXP_INELIG", 2)
    g_inelig["blue_bans"] = ["Evita", "Riktor", "Marja", "Elsu"]  # Marja is in Red's GB -> ineligible!
    g_inelig["red_global_bans"] = ["Toro", "Marja", "Florentino"]
    g_dup = _base_game("EXP_DUP", 3)
    g_dup["blue_bans"] = ["Yena", "Riktor", "Alice", "Elsu"]  # Yena duplicates Blue Pick 1 -> malformed!

    p_clean = tmp_path / "exp_clean.json"
    p_with_dup = tmp_path / "exp_with_dup.json"
    p_clean.write_text(json.dumps([g_clean, g_inelig]), encoding="utf-8")
    p_with_dup.write_text(json.dumps([g_clean, g_inelig, g_dup]), encoding="utf-8")
    _, h2i, feat_a, _, _, _, pr_a, *_ = load_sota_data_and_graphs(dataset_path=p_clean, train_ratio=1.0)
    _, _, feat_b, _, _, _, pr_b, *_ = load_sota_data_and_graphs(dataset_path=p_with_dup, train_ratio=1.0)
    # Adding the duplicate-board game must leave presence features & Phase-1 propensities identical!
    assert np.allclose(feat_a, feat_b, atol=1e-6)
    assert np.allclose(pr_a["p1_pick_propensity"], pr_b["p1_pick_propensity"], atol=1e-6)
    # Ineligible ban (Marja in Red GB) must have LOWER exposure ban prior than eligible ban (Elsu, banned twice)
    assert pr_a["ban_p2_exposure_log_prior"][h2i["Elsu"]] > pr_a["ban_p2_exposure_log_prior"][h2i["Marja"]]
    # Marja's ineligible ban should equal an unbanned hero with the same eligibility count (0 eligible bans)
    assert pr_a["ban_p2_exposure_log_prior"][h2i["Marja"]] <= pr_a["ban_p2_exposure_log_prior"][h2i["Alice"]]
