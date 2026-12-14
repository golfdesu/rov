import pytest

from src.backend.config import config
from src.backend.predictor import RoVDraftPredictor
from src.backend.schemas import DraftStateRequest


def test_sota_checkpoint_exists_and_loads():
    archive_path = config.paths.models_dir / "archive" / "sota_draft_gnn_transformer.pt"
    if not (config.paths.sota_model_path.exists() or archive_path.exists()):
        pytest.skip("No model checkpoint present (pending training on HPC)")
    predictor = RoVDraftPredictor()
    assert len(predictor.hero_names) == 130
    assert predictor.val_loss < 3.05


def test_predictor_masks_unavailable_heroes():
    predictor = RoVDraftPredictor()
    unavailable = ["Marja", "Hayate", "Billow", "Toro", "TeeMee", "Rouie"]
    req = DraftStateRequest(
        mode="pick",
        side="blue",
        phase=1,
        ally_picks=["Marja"],
        enemy_picks=["Hayate", "Billow"],
        ally_bans=["Toro"],
        enemy_bans=["TeeMee"],
        global_bans=["Rouie"],
        top_k=10,
    )
    resp = predictor.predict(req)
    assert len(resp.recommendations) == 10
    returned_names = {r.hero_name for r in resp.recommendations}
    for banned_or_picked in unavailable:
        assert banned_or_picked not in returned_names

    for r in resp.recommendations:
        assert 0.0 < r.probability_pct <= 100.0
        assert 0.0 < r.predicted_win_rate_pct < 100.0


def test_invalid_hero_raises_value_error():
    predictor = RoVDraftPredictor()
    req = DraftStateRequest(ally_picks=["NotARealHeroName123"])
    with pytest.raises(ValueError):
        predictor.predict(req)


def test_predictor_side_specific_global_bans():
    predictor = RoVDraftPredictor()
    blue_used = ["Florentino", "Liliana", "Hayate"]
    red_used = ["Nakroth", "Thane", "Toro"]
    req_blue = DraftStateRequest(
        mode="pick",
        side="blue",
        phase=1,
        ally_bans=["Billow"],
        enemy_bans=["Dolia"],
        blue_global_bans=blue_used,
        red_global_bans=red_used,
        top_k=20,
    )
    resp_blue = predictor.predict(req_blue)
    blue_recs = {r.hero_name for r in resp_blue.recommendations}
    for h in blue_used:
        assert h not in blue_recs
    for r in resp_blue.blue_next_picks:
        assert r.hero_name not in blue_used
    for r in resp_blue.red_next_picks:
        assert r.hero_name not in red_used


def test_predictor_side_specific_global_bans_in_ban_mode():
    predictor = RoVDraftPredictor()
    blue_used = ["Rouie", "Florentino"]
    red_used = ["Liliana", "Hayate"]
    req_ban = DraftStateRequest(
        mode="ban",
        side="blue",
        phase=1,
        blue_global_bans=blue_used,
        red_global_bans=red_used,
        top_k=20,
    )
    resp = predictor.predict(req_ban)
    rec_names = {r.hero_name for r in resp.recommendations}
    # Opponent (Red) already used Liliana and Hayate, so Blue should not ban them (Red can't pick them)
    for h in red_used:
        assert h not in rec_names
    # When opponent is Red, forecast red bans should not target Blue's already used heroes
    for r in resp.red_next_bans:
        assert r.hero_name not in blue_used


def test_league_conditioning_encoding_and_forward():
    import numpy as np
    import torch

    from src.ml.train_sota_model import (
        PERFORMANCE_GLOBAL_LEAGUE_WEIGHTS,
        RoVDraftGNNTransformer,
        encode_league_id,
        get_league_vector,
    )

    assert encode_league_id("RPL 2026 Winter") == 0
    assert encode_league_id("AOG 2026 Winter") == 1
    assert encode_league_id("GCS 2026 Summer") == 2
    assert encode_league_id("APL 2026") == 3
    assert encode_league_id("AIC 2025") == 3
    assert get_league_vector("RPL") == (1.0, 0.0, 0.0, 0.0)
    assert get_league_vector("GCS") == (0.0, 0.0, 1.0, 0.0)
    assert get_league_vector("GLOBAL") == PERFORMANCE_GLOBAL_LEAGUE_WEIGHTS
    assert abs(sum(PERFORMANCE_GLOBAL_LEAGUE_WEIGHTS) - 1.0) < 1e-6

    predictor = RoVDraftPredictor()
    priors = dict(predictor.ckpt["priors"])
    priors["league_pick_log_priors"] = np.zeros((4, 130), dtype=np.float32)
    priors["league_ban_p1_log_priors"] = np.zeros((4, 130), dtype=np.float32)
    priors["league_ban_p2_log_priors"] = np.zeros((4, 130), dtype=np.float32)
    # Give Hero 0 a strong RPL boost and Hero 1 a strong GCS boost
    priors["league_pick_log_priors"][0, 0] = 3.0
    priors["league_pick_log_priors"][2, 1] = 3.0

    model = RoVDraftGNNTransformer(
        num_heroes=130,
        hero_features=predictor.ckpt["hero_features"],
        lane_probs=predictor.ckpt["lane_probs"],
        graphs=predictor.ckpt["graphs"],
        priors=priors,
        d_model=256,
        nhead=4,
        num_layers=1,
    )
    model.eval()
    assert model.has_league_conditioning is True
    assert model.meta_dim == 11
    assert model.w_pick.numel() == 9

    B = 2
    zeros_vec = torch.zeros((B, 130), dtype=torch.float32)
    unavail = torch.zeros((B, 130), dtype=torch.bool)
    th = torch.zeros((B, 17), dtype=torch.long)
    tt = torch.zeros((B, 17), dtype=torch.long)
    ts = torch.zeros((B, 17), dtype=torch.long)
    tpad = torch.ones((B, 17), dtype=torch.bool)
    meta_rpl_vs_gcs = torch.tensor(
        [
            [0.0, 0.0, 1.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0],
            [0.0, 0.0, 1.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0],
        ],
        dtype=torch.float32,
    )
    act = torch.ones(B, dtype=torch.long)
    ph = torch.ones(B, dtype=torch.long)

    with torch.no_grad():
        logits, q_win = model(
            zeros_vec, zeros_vec, zeros_vec, zeros_vec, unavail, th, tt, ts, tpad, meta_rpl_vs_gcs, act, ph
        )
    assert logits.shape == (2, 130)
    assert q_win.shape == (2, 130)
    # Row 0 (RPL) should favor Hero 0 relative to Row 1 (GCS), and Row 1 (GCS) should favor Hero 1
    assert float(logits[0, 0] - logits[1, 0]) > 0.5
    assert float(logits[1, 1] - logits[0, 1]) > 0.5


def test_heuristic_checkpoint_exists_and_loads():
    heuristic_model_path = config.paths.models_dir / "sota_draft_gnn_transformer_heuristic.pt"
    if not heuristic_model_path.exists():
        pytest.skip("Heuristic model checkpoint not found (pending pull from H100)")
    predictor = RoVDraftPredictor(model_path=heuristic_model_path)
    assert len(predictor.hero_names) == 130
    assert predictor.val_loss < 3.0
    assert predictor.architecture == "RoVDraftGNNTransformer"


def test_partial_ban_find_matching_step():
    from src.backend.search.draft_mcts import DRAFT_STEPS, DraftMinimaxSearch

    predictor = RoVDraftPredictor()
    searcher = DraftMinimaxSearch(predictor)
    # 1/2 phase-1 Blue bans recorded (partial ban) + 2 Blue picks + 1 Red pick; next is Red Pick 2
    step_idx = searcher.find_matching_step(
        side_val=1,
        act_type=1,
        phase=1,
        b_picks_len=2,
        r_picks_len=1,
        b_bans_len=1,
        r_bans_len=2,
    )
    assert DRAFT_STEPS[step_idx] == (6, 1, 1, 1)


def test_lookahead_depth_3_and_4():
    from src.backend.search.draft_mcts import DraftMinimaxSearch, DraftSearchState

    predictor = RoVDraftPredictor()
    ids = predictor.hero_to_id
    searcher = DraftMinimaxSearch(predictor)
    state = DraftSearchState(
        blue_picks=(ids["Marja"],),
        red_picks=(ids["Hayate"], ids["Toro"]),
        blue_bans=(ids["Rouie"], ids["Billow"]),
        red_bans=(ids["Eland'orr"], ids["Valhein"]),
        blue_global_bans=(),
        red_global_bans=(),
        step_idx=7,
        league="RPL",
    )
    cands = [ids["Florentino"], ids["Dolia"]]
    for depth in (3, 4):
        res = searcher.search_lookahead_win_rates(state, cands, depth=depth, branch_factor=2)
        assert set(res) == set(cands)
        assert all(0.0 <= v <= 100.0 for v in res.values())


def test_predict_matrix_ban_mode_and_forecast_sides():
    predictor = RoVDraftPredictor()
    req = DraftStateRequest(
        mode="ban",
        side="blue",
        phase=1,
        ally_picks=["Toro"],
        enemy_picks=["Marja"],
        ally_bans=["Rouie"],
        enemy_bans=["Eland'orr"],
        blue_global_bans=["Florentino"],
        red_global_bans=["Hayate"],
        top_k=5,
    )
    matrix = predictor.predict_matrix(req)
    assert matrix.architecture == "EmpiricalMatrixRules"
    rec_names = {r.hero_name for r in matrix.recommendations}
    assert "Hayate" not in rec_names  # Opponent already used in Global Ban
    for r in matrix.recommendations:
        assert 0.0 < r.predicted_win_rate_pct < 100.0
    for r in matrix.red_next_bans:
        assert r.hero_name not in {"Florentino"}


def test_predictor_top_k_25_and_aliases():
    predictor = RoVDraftPredictor()
    assert predictor.resolve_heroes(["Batman", "The Joker", "Payna", "Kilgrooth"]) == [
        "Kaine",
        "Stuart",
        "Helen",
        "Kil'Groth",
    ]
    req = DraftStateRequest(mode="pick", side="blue", phase=1, ally_picks=["Toro"], enemy_picks=["Marja"], top_k=30)
    resp = predictor.predict(req)
    assert len(resp.recommendations) == 30
    assert abs(sum(r.probability_pct for r in resp.recommendations)) <= 100.1


def test_predict_draft_cli_invocation():
    import subprocess
    import sys

    from src.ml.predict_draft_cli import build_sequence_tokens, load_predictor, predict_next_action, resolve_hero_list

    model, ckpt, hero_names, hero_to_id, heroes_df, stats_df = load_predictor()
    assert model is not None
    assert resolve_hero_list("Batman,Joker,Payna,Kil'grooth", hero_to_id) == ["Kaine", "Stuart", "Helen", "Kil'Groth"]

    th, tt, ts, tpad = build_sequence_tokens(["Toro"], ["Marja"], ["Rouie"], ["Hayate"], hero_to_id, side="red")
    assert th.shape == (1, 17)
    assert not bool(tpad[0, 0]) and bool(tpad[0, 5])
    assert ts[0, 0] < ts[0, 1]

    missing, recs, phase = predict_next_action(
        model,
        ckpt,
        hero_names,
        hero_to_id,
        heroes_df,
        stats_df,
        action_mode="pick",
        side="blue",
        phase=1,
        ally_picks=["Toro"],
        enemy_picks=["Marja"],
        top_k=5,
    )
    assert phase == 1
    assert len(recs) == 5
    assert "Toro" not in {r["hero"] for r in recs}

    proc = subprocess.run(
        [
            sys.executable,
            "src/ml/predict_draft_cli.py",
            "--mode",
            "pick",
            "--side",
            "blue",
            "--phase",
            "1",
            "--ally-picks",
            "Toro",
            "--enemy-picks",
            "Marja",
            "--top-k",
            "3",
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=True,
    )
    assert "#1" in proc.stdout and "#3" in proc.stdout


def test_predict_cli_aliases_ban_phase_and_completed_win_rate():
    from src.backend.predictor import RoVDraftPredictor
    from src.backend.schemas import DraftStateRequest
    from src.ml.predict_draft_cli import load_predictor, predict_next_action

    model, ckpt, hero_names, hero_to_id, heroes_df, stats_df = load_predictor()

    _, recs_alias, phase_alias = predict_next_action(
        model,
        ckpt,
        hero_names,
        hero_to_id,
        heroes_df,
        stats_df,
        action_mode="pick",
        side="blue",
        phase=1,
        ally_picks=["Arthur"],
        top_k=5,
    )
    assert phase_alias == 1
    assert "Mortos" not in {r["hero"] for r in recs_alias}

    _, _, ban_phase_p1 = predict_next_action(
        model,
        ckpt,
        hero_names,
        hero_to_id,
        heroes_df,
        stats_df,
        action_mode="ban",
        side="blue",
        phase=None,
        ally_picks=["Toro", "Marja"],
        enemy_picks=["Rouie", "Hayate"],
        ally_bans=["Heino", "Dolia"],
        enemy_bans=["Goverra", "Dyadia"],
        top_k=3,
    )
    assert ban_phase_p1 == 1

    _, _, ban_phase_p2 = predict_next_action(
        model,
        ckpt,
        hero_names,
        hero_to_id,
        heroes_df,
        stats_df,
        action_mode="ban",
        side="blue",
        phase=None,
        ally_picks=["Toro", "Marja", "Krixi"],
        enemy_picks=["Rouie", "Hayate", "Murad"],
        ally_bans=["Heino", "Dolia"],
        enemy_bans=["Goverra", "Dyadia"],
        top_k=3,
    )
    assert ban_phase_p2 == 2

    blue_5 = ["Toro", "Florentino", "Nakroth", "Krixi", "Hayate"]
    red_5 = ["Thane", "Omen", "Paine", "Liliana", "Violet"]
    blue_bans = ["Rouie", "Heino", "Dolia", "Goverra"]
    red_bans = ["Dyadia", "Stuart", "Billow", "Enzo"]

    _, recs_done, _ = predict_next_action(
        model,
        ckpt,
        hero_names,
        hero_to_id,
        heroes_df,
        stats_df,
        action_mode="pick",
        side="blue",
        phase=2,
        ally_picks=blue_5,
        enemy_picks=red_5,
        ally_bans=blue_bans,
        enemy_bans=red_bans,
        top_k=1,
    )
    predictor = RoVDraftPredictor()
    api_resp = predictor.predict(
        DraftStateRequest(
            mode="pick",
            side="blue",
            phase=2,
            ally_picks=blue_5,
            enemy_picks=red_5,
            ally_bans=blue_bans,
            enemy_bans=red_bans,
            top_k=1,
        )
    )
    assert abs(recs_done[0]["pred_win_pct"] - api_resp.recommendations[0].predicted_win_rate_pct) < 0.05

    # Alphanumeric multi-word aliases & partial-ban completed 5v5 Step-17/18 parity
    from src.ml.predict_draft_cli import resolve_hero_list

    assert predictor.resolve_heroes(["TheJoker", "FlowbornMM"]) == ["Stuart", "Flowborn (Marksman)"]
    assert resolve_hero_list("TheJoker,FlowbornMM", hero_to_id) == ["Stuart", "Flowborn (Marksman)"]

    r17 = predictor.predict(
        DraftStateRequest(
            mode="pick",
            side="red",
            phase=2,
            ally_picks=red_5[:4],
            enemy_picks=blue_5,
            ally_bans=[],
            enemy_bans=[],
            top_k=20,
            use_lookahead=False,
        )
    )
    chosen_red5 = r17.recommendations[0].hero_name
    r18 = predictor.predict(
        DraftStateRequest(
            mode="pick",
            side="blue",
            phase=2,
            ally_picks=blue_5,
            enemy_picks=[*red_5[:4], chosen_red5],
            ally_bans=[],
            enemy_bans=[],
            top_k=1,
            use_lookahead=False,
        )
    )
    assert (
        abs(
            r18.recommendations[0].predicted_win_rate_pct
            - round(100.0 - r17.recommendations[0].predicted_win_rate_pct, 2)
        )
        <= 0.02
    )


def test_compute_rolling_team_elo_leak_free(tmp_path):
    import json

    from src.ml.train_sota_model import compute_rolling_team_elo

    sample_games = [
        {
            "series_id": "S1",
            "game_number": 1,
            "year": "2026",
            "date": "March 1, 2026 - 15:00",
            "blue_team": "ALPHA",
            "red_team": "BETA",
            "blue_win": 1,
        },
        {
            "series_id": "S1",
            "game_number": 2,
            "year": "2026",
            "date": "March 1, 2026 - 15:00",
            "blue_team": "BETA",
            "red_team": "ALPHA",
            "blue_win": 0,
        },
    ]
    p = tmp_path / "matches.json"
    p.write_text(json.dumps(sample_games), encoding="utf-8")

    elos = compute_rolling_team_elo(matches_path=p, k_factor=24.0)
    assert elos[("S1", 1)] == (1500.0, 1500.0)
    b2, r2 = elos[("S1", 2)]
    assert b2 < 1500.0 and r2 > 1500.0
    assert abs((b2 + r2) - 3000.0) < 1e-6


def test_cross_value_head_forward_and_predictor_load(tmp_path):
    import torch

    from src.ml.train_sota_model import RoVDraftGNNTransformer

    base_pred = RoVDraftPredictor()
    cfg = dict(base_pred.ckpt["model_config"])
    cfg["use_cross_value_head"] = True
    model = RoVDraftGNNTransformer(
        num_heroes=len(base_pred.hero_names),
        hero_features=base_pred.ckpt["hero_features"],
        lane_probs=base_pred.ckpt["lane_probs"],
        graphs=base_pred.ckpt["graphs"],
        priors=base_pred.ckpt["priors"],
        **cfg,
    )
    model.eval()

    # Ensure zero-pick board (0 allies, 0 enemies) does not produce NaN in Cross-Attention
    B, N = 2, len(base_pred.hero_names)
    ap = torch.zeros((B, N), dtype=torch.float32)
    ep = torch.zeros((B, N), dtype=torch.float32)
    ap[1, :3] = 1.0
    ep[1, 3:6] = 1.0
    ab = torch.zeros((B, N), dtype=torch.float32)
    eb = torch.zeros((B, N), dtype=torch.float32)
    mask = torch.zeros((B, N), dtype=torch.bool)
    mask[1, :6] = True
    th = torch.zeros((B, 17), dtype=torch.long)
    tt = torch.zeros((B, 17), dtype=torch.long)
    ts = torch.zeros((B, 17), dtype=torch.long)
    tpad = torch.ones((B, 17), dtype=torch.bool)
    mctx = torch.zeros((B, 11), dtype=torch.float32)
    act = torch.tensor([0, 1], dtype=torch.long)
    ph = torch.tensor([1, 2], dtype=torch.long)

    with torch.no_grad():
        pol, q_win = model(ap, ep, ab, eb, mask, th, tt, ts, tpad, mctx, act, ph)
    assert torch.isfinite(pol).all() and torch.isfinite(q_win).all()

    ckpt_path = tmp_path / "exp_cross.pt"
    ckpt = dict(base_pred.ckpt)
    ckpt["model_config"] = cfg
    ckpt["model_state_dict"] = model.state_dict()
    torch.save(ckpt, ckpt_path)

    loaded = RoVDraftPredictor(model_path=ckpt_path)
    resp = loaded.predict(
        DraftStateRequest(mode="pick", side="blue", phase=1, ally_picks=["Florentino"], enemy_picks=["Hayate"])
    )
    assert len(resp.recommendations) == 5
    assert all(0.0 < r.predicted_win_rate_pct < 100.0 for r in resp.recommendations)


def test_rich_hero_features_and_continuous_recency():
    """Verify 37-dim rich hero features and monotonic continuous exponential time decay."""
    import numpy as np

    from src.ml.train_sota_model import _compute_match_recency_weight, load_sota_data_and_graphs

    hero_names, _, hero_features, *_, train_games, val_games = load_sota_data_and_graphs(recency_half_life=150.0)
    assert len(hero_names) == 130
    assert hero_features.shape == (130, 37)
    assert np.isfinite(hero_features).all()

    train_sids = {str(g.get("series_id", "")).strip() for g in train_games if g.get("series_id")}
    val_sids = {str(g.get("series_id", "")).strip() for g in val_games if g.get("series_id")}
    assert train_sids & val_sids == set()

    w_recent = _compute_match_recency_weight({"date": "2026-11-01"}, ref_ordinal=739921, half_life_days=150.0)
    w_older = _compute_match_recency_weight({"date": "2026-06-04"}, ref_ordinal=739921, half_life_days=150.0)
    w_oldest = _compute_match_recency_weight({"date": "2025-01-01"}, ref_ordinal=739921, half_life_days=150.0)
    assert w_recent > w_older > w_oldest > 0.0


def test_trainer_missing_curated_dataset_raises_file_not_found(tmp_path):
    """Ensure load_sota_data_and_graphs never silently falls back to the 2024 archive."""
    import pytest

    from src.ml.train_sota_model import load_sota_data_and_graphs

    with pytest.raises(FileNotFoundError):
        load_sota_data_and_graphs(dataset_path=tmp_path / "missing_training.json")


def test_global_ban_context_forward_and_predictor_load(tmp_path):
    """Verify use_global_ban_context=True forward pass, checkpoint save/load, and inference."""
    import torch

    from src.backend.predictor import RoVDraftPredictor
    from src.backend.schemas import DraftStateRequest
    from src.ml.train_sota_model import RoVDraftGNNTransformer, load_sota_data_and_graphs

    base_pred = RoVDraftPredictor()
    _, _, hero_features, _, _, _, _, _, _ = load_sota_data_and_graphs(recency_half_life=150.0)
    cfg = dict(base_pred.ckpt["model_config"])
    cfg["use_global_ban_context"] = True
    model = RoVDraftGNNTransformer(
        num_heroes=len(base_pred.hero_names),
        hero_features=hero_features,
        lane_probs=base_pred.ckpt["lane_probs"],
        graphs=base_pred.ckpt["graphs"],
        priors=base_pred.ckpt["priors"],
        **cfg,
    )
    model.eval()

    ckpt_path = tmp_path / "exp_gb.pt"
    ckpt = dict(base_pred.ckpt)
    ckpt["hero_features"] = hero_features
    ckpt["model_config"] = cfg
    ckpt["model_state_dict"] = model.state_dict()
    torch.save(ckpt, ckpt_path)

    loaded = RoVDraftPredictor(model_path=ckpt_path)
    resp = loaded.predict(
        DraftStateRequest(
            mode="pick",
            side="blue",
            phase=1,
            ally_picks=["Florentino"],
            enemy_picks=["Hayate"],
            blue_global_bans=["Murad", "Paine"],
            red_global_bans=["Yena"],
        )
    )
    assert len(resp.recommendations) == 5
    assert all(0.0 < r.predicted_win_rate_pct < 100.0 for r in resp.recommendations)


def test_auto_flex_lane_matching_and_manual_lane_override():
    """Verify automatic flex-lane assignment at Pick 5 and manual ally_pick_lanes overrides."""
    predictor = RoVDraftPredictor()

    # Auto flex: Tamyn (Jungle) + Edras (Jungle/Dragon_Lane flex) + Ignis (Mid) + Biron (DS_Lane) -> only Roam missing
    auto_resp = predictor.predict(
        DraftStateRequest(
            mode="pick",
            side="blue",
            phase=2,
            ally_picks=["Tamyn", "Edras", "Ignis", "Biron"],
            enemy_picks=["Rouie", "Y'bneth", "Billow", "Ryoma"],
            ally_bans=["Sinestrea", "Eland'orr", "Taara", "Florentino"],
            enemy_bans=["Marja", "Dolia", "Chaugnar", "Wiro"],
            top_k=5,
        )
    )
    assert auto_resp.missing_ally_lanes == ["Roam (โรมมิ่ง)"]
    assert all(r.primary_lane == "Roam" for r in auto_resp.recommendations)

    # Manual override at Pick 4: explicitly assign Edras -> Dragon_Lane so carries drop out of Top 5
    manual_resp = predictor.predict(
        DraftStateRequest(
            mode="pick",
            side="blue",
            phase=2,
            ally_picks=["Tamyn", "Edras", "Ignis"],
            enemy_picks=["Rouie", "Y'bneth", "Billow", "Ryoma"],
            ally_bans=["Sinestrea", "Eland'orr", "Taara", "Florentino"],
            enemy_bans=["Marja", "Dolia", "Chaugnar", "Wiro"],
            ally_pick_lanes={"Edras": "Dragon_Lane"},
            top_k=5,
        )
    )
    assert manual_resp.missing_ally_lanes == ["DS_Lane (ออฟเลน)", "Roam (โรมมิ่ง)"]
    assert all(r.primary_lane in {"DS_Lane", "Roam"} for r in manual_resp.recommendations)

    # Duplicate manual lane lock guard: second hero on same lane must not double-lock the lane
    deduped = predictor._resolve_pick_lanes({"Tamyn": "Jungle", "Edras": "Jungle"}, {"Tamyn", "Edras"})
    assert deduped == {"Tamyn": "Jungle"}


def test_lookahead_matrix_and_session_pick_lane_validation():
    """Verify pick-lane overrides propagate through minimax search, predict_matrix forecasts, and schema."""
    import pytest
    from pydantic import ValidationError

    from src.backend.schemas import DraftSessionStateSchema
    from src.backend.search.draft_mcts import DraftSearchState

    predictor = RoVDraftPredictor()
    ids = predictor.hero_to_id

    # 1. Minimax tree rollout respects red_pick_lanes / blue_pick_lanes
    import numpy as np

    state = DraftSearchState(
        blue_picks=(ids["Tamyn"], ids["Yena"], ids["Keera"]),
        red_picks=(ids["Omen"], ids["Nakroth"]),
        blue_bans=(ids["Sinestrea"], ids["Eland'orr"]),
        red_bans=(ids["Marja"], ids["Dolia"]),
        red_pick_lanes=(("Omen", "Roam"), ("Nakroth", "Mid")),
        step_idx=9,
    )
    raw_probs = np.full(len(predictor.hero_names), 1.0 / len(predictor.hero_names), dtype=np.float32)
    for hid in state.get_unavailable_set():
        raw_probs[hid] = 0.0
    _, branch_ids = predictor.search_engine._filtered_action_dist(state, raw_probs, branch_factor=5)
    branch_lanes = {predictor._lane_key[hid] for hid in branch_ids}
    assert branch_lanes <= {"DS_Lane", "Jungle", "Dragon_Lane"}

    # 2. predict_matrix forecasts respect ally_pick_lanes and enemy_pick_lanes
    matrix_resp = predictor.predict_matrix(
        DraftStateRequest(
            mode="pick",
            side="blue",
            phase=1,
            ally_picks=["Yena", "Keera"],
            enemy_picks=["Omen", "Nakroth"],
            ally_bans=["Sinestrea", "Eland'orr"],
            enemy_bans=["Marja", "Dolia"],
            ally_pick_lanes={"Yena": "Roam", "Keera": "Mid"},
            enemy_pick_lanes={"Omen": "Roam", "Nakroth": "Mid"},
            top_k=5,
        )
    )
    assert all(r.primary_lane not in {"Roam", "Mid"} for r in matrix_resp.blue_next_picks)
    assert all(r.primary_lane not in {"Roam", "Mid"} for r in matrix_resp.red_next_picks)

    # 3. DraftSessionStateSchema rejects empty or whitespace-only pickLanes hero keys
    for bad_key in ("", "   "):
        with pytest.raises(ValidationError):
            DraftSessionStateSchema(pickLanes={bad_key: "Mid"})


def test_gnn_cache_inference_equivalence_and_train_invalidation():
    """Precomputed GNN embeddings during eval() match uncached forward passes and clear on train(True)."""
    import torch

    from src.backend.predictor import RoVDraftPredictor
    from src.backend.schemas import DraftStateRequest

    predictor = RoVDraftPredictor()
    assert predictor.model._cached_h_gnn is not None

    req = DraftStateRequest(
        mode="pick",
        side="blue",
        phase=1,
        ally_picks=["Yena", "Toro"],
        enemy_picks=["Hayate", "Krixi"],
        ally_bans=["Florentino"],
        enemy_bans=["Nakroth"],
        top_k=5,
        use_lookahead=False,
    )
    cached_resp = predictor.predict(req)

    predictor.model.invalidate_gnn_cache()
    assert predictor.model._cached_h_gnn is None
    uncached_resp = predictor.predict(req)

    assert [r.hero_name for r in cached_resp.recommendations] == [r.hero_name for r in uncached_resp.recommendations]
    for c_rec, u_rec in zip(cached_resp.recommendations, uncached_resp.recommendations, strict=True):
        assert abs(c_rec.probability_pct - u_rec.probability_pct) < 1e-4
        assert abs(c_rec.predicted_win_rate_pct - u_rec.predicted_win_rate_pct) < 1e-4

    # Training mode must clear cached embeddings; re-precompute afterward for serving safety
    predictor.model.train(True)
    assert predictor.model._cached_h_gnn is None
    predictor.model.eval()
    cached = predictor.model.precompute_gnn_embeddings()
    assert torch.isfinite(cached).all()


def test_empirical_dragon_lane_flex_fighters_surface_when_carries_banned():
    from src.backend.predictor import RoVDraftPredictor
    from src.backend.schemas import DraftStateRequest

    predictor = RoVDraftPredictor()
    req = DraftStateRequest(
        mode="pick",
        side="blue",
        phase=2,
        ally_picks=["Florentino", "Billow", "Liliana", "Thane"],
        enemy_picks=["Marja", "Nakroth", "Iggy", "Violet", "Toro"],
        ally_bans=["Rouie", "Tamyn", "Dolia", "Valhein"],
        enemy_bans=["Eland'orr", "Hayate", "Capheny", "Fennik"],
        blue_global_bans=["Stuart", "Elsu", "Flowborn (Marksman)", "Wisp", "Slimz", "Moren"],
        top_k=10,
        use_lookahead=False,
    )
    resp = predictor.predict(req)
    assert resp.missing_ally_lanes == ["Dragon_Lane (แครี่)"]
    top5_names = [r.hero_name for r in resp.recommendations[:5]]
    assert any(r.primary_role != "Carry" for r in resp.recommendations[:5])
    assert any(h in top5_names for h in ("Ryoma", "Taara", "Maloch", "Edras", "Mina", "Murad"))
    assert "Biron" not in top5_names and "Airi" not in top5_names


def test_load_sota_data_and_graphs_full_refit_ratio():
    """Verify train_ratio=1.0 includes 100% of curated games up to the latest date without val holdout."""
    import numpy as np

    from src.ml.train_sota_model import load_sota_data_and_graphs

    hero_names, hero_to_id, hero_features, _, _, _, _, train_games, val_games = load_sota_data_and_graphs(
        recency_half_life=60.0,
        train_ratio=1.0,
    )
    assert len(val_games) == 0
    assert len(train_games) == 2739
    assert "December 13, 2026" in str(train_games[-1].get("date", ""))
    assert hero_features.shape == (130, 37)
    assert np.isfinite(hero_features).all()
    evita_id = hero_to_id["Evita"]
    assert hero_features[evita_id, 21] > 0.0 or hero_features[evita_id, 23] > 0.0


def test_train_sota_ablate_half_life_and_refit_full_smoke(tmp_path):
    """Verify two-stage half-life ablation + full-data refit produces a valid checkpoint."""
    import json
    import subprocess
    import sys

    import torch

    with open("data/matches_training.json", "r", encoding="utf-8") as f:
        all_games = json.load(f)
    mini_games = all_games[-40:]
    mini_dataset = tmp_path / "mini_train.json"
    mini_dataset.write_text(json.dumps(mini_games, ensure_ascii=False), encoding="utf-8")
    out_ckpt = tmp_path / "mini_refit.pt"

    proc = subprocess.run(
        [
            sys.executable,
            "src/ml/train_sota_model.py",
            "--dataset-path",
            str(mini_dataset),
            "--output-model-path",
            str(out_ckpt),
            "--epochs",
            "1",
            "--batch-size",
            "256",
            "--d-model",
            "32",
            "--nhead",
            "4",
            "--num-layers",
            "1",
            "--ablate-half-life",
            "45",
            "90",
            "--refit-full",
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, f"Training failed:\n{proc.stdout}\n{proc.stderr}"
    assert out_ckpt.exists()
    ckpt = torch.load(out_ckpt, map_location="cpu", weights_only=False)
    assert ckpt["refit_full"] is True
    assert ckpt["refit_num_games"] == 40
    assert ckpt["refit_epochs"] == 1
    assert ckpt["recency_half_life"] in (45.0, 90.0)
    assert ckpt["val_loss"] > 0.0


def test_new_hero_release_masking_and_eligible_presence():
    """Pre-release games mask new heroes; their presence feature uses post-release games only."""
    from datetime import date

    import numpy as np

    from src.ml.hero_releases import NEW_HERO_RELEASES, game_ordinal, load_hero_release_ordinals
    from src.ml.train_sota_model import build_tensor_dataset, load_sota_data_and_graphs

    releases = load_hero_release_ordinals()
    assert date.fromordinal(releases["Evita"]) == date(2026, 10, 23)
    # Legacy heroes that were merely unpicked for a while are never treated as new releases.
    assert not {"Quillen", "D'Arcy", "Wukong", "Allain"} & set(NEW_HERO_RELEASES)

    hero_names, hero_to_id, hero_features, lane_probs, priority_scores, *_, train_games, _ = load_sota_data_and_graphs(
        recency_half_life=45.0, train_ratio=1.0
    )
    evita = hero_to_id["Evita"]
    quillen = hero_to_id["Quillen"]

    def without(g: dict, names: set[str]) -> bool:
        seen = set(g["blue_picks"] + g["red_picks"] + g["blue_bans"] + g["red_bans"])
        seen |= set(g.get("blue_global_bans") or []) | set(g.get("red_global_bans") or [])
        return not seen & names

    pre = next(g for g in train_games if game_ordinal(g) < releases["Evita"] and without(g, {"Evita", "Quillen"}))
    post = next(g for g in train_games if game_ordinal(g) >= releases["Evita"] and without(g, {"Evita", "Quillen"}))
    for game, evita_masked in ((pre, True), (post, False)):
        ds = build_tensor_dataset([game], hero_to_id, lane_probs, priority_scores)
        mask = ds.tensors[4].numpy()
        assert mask.shape[0] == 18
        assert bool(mask[:, evita].all()) is evita_masked
        assert not mask[:, quillen].any()

    # Presence feature (index 23 = presence / 100) reflects the post-release rate, not the archive rate.
    post_games = [g for g in train_games if game_ordinal(g) >= releases["Evita"]]
    raw_post_presence = sum(not without(g, {"Evita"}) for g in post_games) / len(post_games)
    archive_presence = sum(not without(g, {"Evita"}) for g in train_games) / len(train_games)
    assert hero_features[evita, 23] > 3 * archive_presence
    assert abs(float(hero_features[evita, 23]) - raw_post_presence) < 0.25
    assert np.isfinite(hero_features).all()


def test_reworked_hero_meta_reset_and_pre_rework_softmax_mask(tmp_path):
    """HERO_REWORKS excludes pre-rework stats and masks pre-rework heroes from softmax (zero policy loss on target)."""
    import json

    import numpy as np

    from src.ml.hero_releases import HERO_REWORKS, game_ordinal, load_hero_rework_ordinals
    from src.ml.train_sota_model import build_tensor_dataset, load_sota_data_and_graphs

    assert set(HERO_REWORKS) == {"Astrid", "Preyta", "Zanis"}
    assert "Butterfly" not in HERO_REWORKS
    reworks = load_hero_rework_ordinals()

    hero_names, hero_to_id, hero_features, lane_probs, priority_scores, *_, train_games, _ = load_sota_data_and_graphs(
        recency_half_life=60.0, train_ratio=1.0
    )
    assert np.isfinite(hero_features).all()

    # Pre-rework games containing Astrid mask Astrid at step 0 and zero policy weight if picked/banned as target.
    astrid_id = hero_to_id["Astrid"]
    pre_astrid = next(
        g for g in train_games if game_ordinal(g) < reworks["Astrid"] and "Astrid" in (g["blue_picks"] + g["red_picks"])
    )
    ds = build_tensor_dataset([pre_astrid], hero_to_id, lane_probs, priority_scores)
    masks = ds.tensors[4].numpy()
    targets = ds.tensors[12].numpy()
    pol_weights = ds.tensors[14].numpy()
    astrid_step = int(np.where(targets == astrid_id)[0][0])
    assert bool(masks[0, astrid_id])
    assert not bool(masks[astrid_step, astrid_id])
    assert float(pol_weights[astrid_step]) == 0.0

    # Synthetic check: 8 pre-rework Preyta games before 2026-09-24 + 2 post-rework games without Preyta -> 0 presence.
    preyta_id = hero_to_id["Preyta"]
    base_game = dict(train_games[0])
    pre_games = []
    for i in range(8):
        g = dict(base_game)
        g["series_id"] = f"PRE_{i}"
        g["game_number"] = 1
        g["date"] = "September 10, 2026 - 15:00"
        g["blue_picks"] = ["Preyta", "Nakroth", "Y'bneth", "Violet", "Thane"]
        g["red_picks"] = ["Airi", "Billow", "Iggy", "Valhein", "TeeMee"]
        g["blue_bans"] = ["Evita", "Riktor", "Alice", "Elsu"]
        g["red_bans"] = ["Keera", "Capheny", "Lorion", "Mina"]
        pre_games.append(g)

    pre_only_path = tmp_path / "pre_only.json"
    pre_only_path.write_text(json.dumps(pre_games), encoding="utf-8")
    _, _, feats_pre, *_ = load_sota_data_and_graphs(dataset_path=pre_only_path, train_ratio=1.0)
    # Cutoff before 2026-09-24: rework reset must not activate yet.
    assert float(feats_pre[preyta_id, 23]) > 0.5

    post_games = list(pre_games)
    for i in range(2):
        g = dict(base_game)
        g["series_id"] = f"POST_{i}"
        g["game_number"] = 1
        g["date"] = "October 10, 2026 - 15:00"
        g["blue_picks"] = ["Yena", "Nakroth", "Iggy", "Violet", "Thane"]
        g["red_picks"] = ["Airi", "Billow", "Liliana", "Valhein", "TeeMee"]
        g["blue_bans"] = ["Evita", "Riktor", "Alice", "Elsu"]
        g["red_bans"] = ["Keera", "Capheny", "Lorion", "Mina"]
        post_games.append(g)

    mixed_path = tmp_path / "mixed.json"
    mixed_path.write_text(json.dumps(post_games), encoding="utf-8")
    _, _, feats_mixed, *_ = load_sota_data_and_graphs(dataset_path=mixed_path, train_ratio=1.0)
    assert float(feats_mixed[preyta_id, 23]) == 0.0


def test_train_from_filters_train_games_while_fixing_val_window():
    """Tournament-boundary train_from shrinks train_games without changing val_games."""
    import numpy as np

    from src.ml.hero_releases import game_ordinal
    from src.ml.sota_data import build_tensor_dataset, load_sota_data_and_graphs

    _, _, feats_all, *_, tr_all, val_all = load_sota_data_and_graphs(
        recency_half_life=60.0, train_ratio=0.85, train_from=None, recency_floor=0.15
    )
    _, hero_to_id, feats_apl, lane_probs, priority_scores, _, _, tr_apl, val_apl = load_sota_data_and_graphs(
        recency_half_life=60.0, train_ratio=0.85, train_from="2025-11-01", recency_floor=0.05
    )
    _, _, feats_2026, *_, tr_2026, val_2026 = load_sota_data_and_graphs(
        recency_half_life=60.0, train_ratio=0.85, train_from="2026-01-01", recency_floor=0.15
    )

    val_keys = [(g["series_id"], g["game_number"]) for g in val_all]
    assert [(g["series_id"], g["game_number"]) for g in val_apl] == val_keys
    assert [(g["series_id"], g["game_number"]) for g in val_2026] == val_keys
    assert len(tr_all) > len(tr_apl) > len(tr_2026) > 500
    assert all(game_ordinal(g) >= 739773 - 365 for g in tr_2026)  # sanity: all 2026+
    assert all(int(g.get("year", 0)) >= 2026 for g in tr_2026)
    assert np.isfinite(feats_all).all() and np.isfinite(feats_apl).all() and np.isfinite(feats_2026).all()

    ds = build_tensor_dataset(
        tr_apl[:5], hero_to_id, lane_probs, priority_scores, recency_half_life=60.0, recency_floor=0.05
    )
    assert np.isfinite(ds.tensors[7].numpy()).all()  # pol_weights finite with lower floor


def test_build_tensor_dataset_masks_reworked_heroes_before_rework_date():
    """Verify Zanis is masked and zero-weighted pre-rework, but eligible and trained post-rework."""
    import numpy as np

    from src.ml.train_sota_model import build_tensor_dataset, load_sota_data_and_graphs

    _, hero_to_id, _, lane_probs, priority_scores, *_ = load_sota_data_and_graphs(train_ratio=1.0)
    zanis_id = hero_to_id["Zanis"]
    base = {
        "series_id": "SYNTH_ZANIS",
        "game_number": 1,
        "year": "2026",
        "league": "RPL",
        "blue_win": 1,
        "is_true_order": True,
        "blue_picks": ["Yena", "Zanis", "Liliana", "Violet", "Thane"],
        "red_picks": ["Airi", "Billow", "Iggy", "Valhein", "TeeMee"],
        "blue_bans": ["Evita", "Riktor", "Alice", "Elsu"],
        "red_bans": ["Keera", "Capheny", "Lorion", "Mina"],
        "blue_pick_order": ["Yena", "Zanis", "Liliana", "Violet", "Thane"],
        "red_pick_order": ["Airi", "Billow", "Iggy", "Valhein", "TeeMee"],
    }
    pre_game = {**base, "date": "September 10, 2026 - 18:00"}
    post_game = {**base, "series_id": "SYNTH_ZANIS_POST", "date": "November 10, 2026 - 18:00"}

    pre_ds = build_tensor_dataset([pre_game], hero_to_id, lane_probs, priority_scores)
    pre_masks, pre_targets, pre_pol_w = (
        pre_ds.tensors[4].numpy(),
        pre_ds.tensors[12].numpy(),
        pre_ds.tensors[14].numpy(),
    )
    pre_zanis_steps = np.where(pre_targets == zanis_id)[0]
    assert len(pre_zanis_steps) == 1
    z_step = int(pre_zanis_steps[0])
    assert bool(pre_masks[0, zanis_id])
    assert not bool(pre_masks[z_step, zanis_id])
    assert float(pre_pol_w[z_step]) == 0.0

    post_ds = build_tensor_dataset([post_game], hero_to_id, lane_probs, priority_scores)
    post_masks, post_targets, post_pol_w = (
        post_ds.tensors[4].numpy(),
        post_ds.tensors[12].numpy(),
        post_ds.tensors[14].numpy(),
    )
    post_zanis_steps = np.where(post_targets == zanis_id)[0]
    assert len(post_zanis_steps) == 1
    assert not bool(post_masks[0, zanis_id])
    assert not bool(post_masks[int(post_zanis_steps[0]), zanis_id])
    assert float(post_pol_w[int(post_zanis_steps[0])]) > 0.0
