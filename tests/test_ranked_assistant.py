import numpy as np
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from src.api import app, predictor
from src.ranked_assistant import _lane_marginals
from src.schemas import RankedPredictRequest


def test_first_pick_uses_safe_lane_candidates():
    result = predictor.predict_ranked(RankedPredictRequest(position="DS_Lane"))
    assert result.enemy_count == result.ally_count == 0
    assert len(result.open_enemy_lanes) == 5
    assert len(result.recommendations) == 6
    assert [row.rank for row in result.recommendations] == list(range(1, 7))
    assert all(predictor.draft_lane_probability(row.hero_name, "DS_Lane") >= 0.04 for row in result.recommendations)
    assert any(row.reason_code == "safe_first" for row in result.recommendations[:3])


def test_partial_ranked_inputs_are_order_independent_and_hide_entered_heroes():
    request = RankedPredictRequest(position="Dragon_Lane", enemy_picks=["Paine", "Grakk"], ally_picks=["Thane"])
    result = predictor.predict_ranked(request)
    reordered = RankedPredictRequest(position="Dragon_Lane", enemy_picks=["Grakk", "Paine"], ally_picks=["Thane"])
    assert result == predictor.predict_ranked(reordered)
    assert result.enemy_count == 2 and result.ally_count == 1
    assert "Jungle" not in result.open_enemy_lanes and "Roam" not in result.open_enemy_lanes
    assert any(row.reason_code in {"anti_threat", "counter_enemy", "survives_lane"} for row in result.recommendations)
    names = {row.hero_name for row in result.recommendations}
    assert not names.intersection({"Paine", "Grakk", "Thane"})


def test_last_pick_evaluates_full_lineup_and_missing_damage():
    enemies = ["Paine", "Grakk", "Hayate", "Riktor", "Liliana"]
    allies = ["Nakroth", "Valhein", "Florentino", "Yorn"]
    result = predictor.predict_ranked(RankedPredictRequest(position="Mid", enemy_picks=enemies, ally_picks=allies))
    assert result.enemy_count == 5 and result.ally_count == 4
    assert result.open_enemy_lanes == []
    assert result.needs_magic_damage
    assert all(row.hero_name not in enemies + allies for row in result.recommendations)
    assert all(row.reason_code != "safe_first" for row in result.recommendations)


def test_flex_lane_marginals_keep_both_lane_arrangements_possible():
    marginals = _lane_marginals(np.array([[0.5, 0.0, 0.5, 0.0, 0.0], [0.5, 0.0, 0.0, 0.0, 0.5]]))
    assert marginals.sum(axis=1) == pytest.approx([1, 1])
    assert max(marginals.sum(axis=0)) <= 1
    assert marginals[0, 0] > 0.3 and marginals[0, 2] > 0.6
    assert marginals[1, 0] > 0.3 and marginals[1, 4] > 0.6


def test_explicit_ranked_slot_keeps_off_role_hero_in_the_selected_lane():
    result = predictor.predict_ranked(
        RankedPredictRequest(position="Jungle", enemy_picks=["Paine"], enemy_pick_lanes={"Paine": "Roam"})
    )
    assert "Roam" not in result.open_enemy_lanes
    assert "Jungle" in result.open_enemy_lanes


def test_position_change_and_pool_fallback_preserve_exclusions():
    request = RankedPredictRequest(position="DS_Lane", enemy_picks=["Riktor"], pool_heroes=["Allain"], pool_mode="only")
    first = predictor.predict_ranked(request)
    assert first.recommendations[0].hero_name == "Allain"
    assert len(first.recommendations) == 6  # The UI has reserves to promote while the updated request runs.
    assert all(not row.in_pool for row in first.recommendations[1:])
    mid = predictor.predict_ranked(
        request.model_copy(update={"position": "Mid", "pool_heroes": [], "excluded_heroes": ["Allain"]})
    )
    assert mid.position == "Mid" and mid.enemy_count == 1
    assert all(row.hero_name not in {"Allain", "Riktor"} for row in mid.recommendations)


@pytest.mark.parametrize(
    "patch",
    [
        {"enemy_picks": ["Riktor", "Richter"]},
        {"ally_picks": ["Arthur"], "enemy_picks": ["Mortos"]},
        {"enemy_picks": ["Paine"] * 6},
        {"ally_picks": ["Thane"] * 5},
        {"enemy_pick_lanes": {"Paine": "Mid"}},
        {"enemy_picks": ["Paine", "Grakk"], "enemy_pick_lanes": {"Paine": "Mid", "Grakk": "Mid"}},
        {"top_k": 2},
    ],
)
def test_ranked_counts_and_alias_conflicts_are_rejected(patch):
    with pytest.raises(ValidationError):
        RankedPredictRequest(position="Mid", **patch)


def test_ranked_endpoint_accepts_guest_and_rejects_unknown_hero():
    client = TestClient(app)
    response = client.post("/predict/ranked", json={"position": "Mid"})
    assert response.status_code == 200
    assert response.json()["position"] == "Mid"
    invalid = client.post("/predict/ranked", json={"position": "Mid", "enemy_picks": ["Unknown Ranked hero"]})
    assert invalid.status_code == 422


def test_flex_hero_in_enemy_pick_lanes_retains_secondary_lane_mass():
    marginals = _lane_marginals(np.array([[0.5, 0.0, 0.5, 0.0, 0.0]]), locked={0: 2})
    assert marginals[0, 2] > marginals[0, 0] > 0.15
    strict = _lane_marginals(np.array([[0.0, 0.95, 0.0, 0.0, 0.05]]), locked={0: 4})
    assert strict[0, 4] == pytest.approx(1.0)


def test_pool_hero_still_shows_counter_reason_with_one_enemy():
    scorer = predictor._ranked_scorer
    # Find a (candidate, enemy) pair with strong positive counter edge in the loaded matrix.
    cand_idx, enemy_idx = np.unravel_index(int(np.argmax(scorer.counter)), scorer.counter.shape)
    cand_name = scorer.names[int(cand_idx)]
    enemy_name = scorer.names[int(enemy_idx)]
    cand_lane = predictor.draft_primary_lane(cand_name)
    result = predictor.predict_ranked(
        RankedPredictRequest(
            position=cand_lane,  # type: ignore[arg-type]
            enemy_picks=[enemy_name],
            pool_heroes=[cand_name],
            pool_mode="boost",
        )
    )
    top_pool = next((row for row in result.recommendations if row.hero_name == cand_name), None)
    assert top_pool is not None
    assert top_pool.reason_code in {"counter_enemy", "survives_lane"}


def test_pro_coord_dampener_applies_to_solo_ranked_meta():
    scorer = predictor._ranked_scorer
    rouie_idx = predictor.hero_to_id["Rouie"]
    stats = predictor.stats_df.loc[scorer.names]
    win = np.clip((stats["smoothed_win_rate_pct"].fillna(50).to_numpy() - 50) / 12.0, -1, 1)
    baseline = (
        0.48
        + 0.22 * win[rouie_idx]
        + 0.09 * np.sqrt(np.clip(scorer.presence[rouie_idx], 0, 1))
        + 0.035 * scorer.escape[rouie_idx]
        + 0.025 * scorer.control[rouie_idx]
    )
    # Even with S+ smooth override, the -0.06 solo-coordination dampener reduces Rouie below uncapped meta.
    assert scorer.meta[rouie_idx] < baseline + 0.18 - 0.04
