import numpy as np
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from src.backend.api import app, predictor
from src.backend.ranked_assistant import _lane_marginals
from src.backend.schemas import RankedPredictRequest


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
    baseline = predictor.predict_ranked(
        RankedPredictRequest(
            position="Jungle",
            enemy_picks=["Billow"],
            pool_mode="off",
            limit=40,
        )
    )
    counter_hero = next((row.hero_name for row in baseline.recommendations if row.reason_code == "survives_lane"), None)
    assert counter_hero is not None
    result = predictor.predict_ranked(
        RankedPredictRequest(
            position="Jungle",
            enemy_picks=["Billow"],
            pool_heroes=[counter_hero],
            pool_mode="boost",
        )
    )
    top_pool = next((row for row in result.recommendations if row.hero_name == counter_hero), None)
    assert top_pool is not None
    assert top_pool.reason_code == "survives_lane"


def test_pro_coord_dampener_applies_to_solo_ranked_meta():
    scorer = predictor._ranked_scorer
    rouie_idx = predictor.hero_to_id["Rouie"]
    stats = predictor.stats_df.loc[scorer.names]
    raw_win = (stats["smoothed_win_rate_pct"].fillna(50).to_numpy() - 50.0) / 12.0
    shrunk_win = np.clip(raw_win, -1.0, 1.0) * (scorer.picks / (scorer.picks + 150.0))
    baseline = (
        0.34
        + 0.32 * np.power(np.clip(scorer.presence[rouie_idx], 0.0, 1.0), 0.65)
        + 0.14 * scorer.sota_prior[rouie_idx]
        + 0.08 * shrunk_win[rouie_idx]
        + 0.025 * scorer.escape[rouie_idx]
        + 0.015 * scorer.control[rouie_idx]
    )
    # Even with S+ smooth override, the -0.12 solo-coordination dampener reduces Rouie below uncapped meta.
    assert scorer.meta[rouie_idx] < baseline + 0.12 - 0.08


def test_low_sample_heroes_no_longer_saturate_first_pick_safety():
    off_meta = {"Teeri", "Kaine", "Aleister", "Helen", "Kriknak", "Zanis"}
    for pos in ("DS_Lane", "Jungle", "Mid", "Dragon_Lane", "Roam"):
        result = predictor.predict_ranked(RankedPredictRequest(position=pos))  # type: ignore[arg-type]
        top3 = result.recommendations[:3]
        assert all(row.early_safety_pct < 95.0 for row in top3)
        assert not off_meta.intersection({row.hero_name for row in top3})
    jg = predictor.predict_ranked(RankedPredictRequest(position="Jungle"))
    assert all(row.hero_name not in {"Wukong", "Quillen"} for row in jg.recommendations[:3])
    roam = predictor.predict_ranked(RankedPredictRequest(position="Roam"))
    assert roam.recommendations[0].hero_name != "Dextra"


def test_off_lane_pool_heroes_do_not_leak_in_boost_mode():
    pool = ["Liliana", "Thane", "Paine", "Florentino", "Aoi", "Dolia", "Zip", "Aleister"]
    boost = predictor.predict_ranked(RankedPredictRequest(position="Dragon_Lane", pool_heroes=pool, pool_mode="boost"))
    assert all(
        predictor.draft_lane_probability(row.hero_name, "Dragon_Lane") >= 0.04
        or predictor.draft_primary_lane(row.hero_name) == "Dragon_Lane"
        for row in boost.recommendations
    )
    assert all(row.hero_name not in {"Aleister", "Paine"} for row in boost.recommendations[:3])


def test_squishy_mages_not_flagged_as_frontline_and_explicit_open_lanes_excluded():
    scorer = predictor._ranked_scorer
    for mage in ("Aleister", "D'Arcy", "The Flash"):
        assert not scorer.frontline[predictor.hero_to_id[mage]]

    result = predictor.predict_ranked(
        RankedPredictRequest(position="Mid", enemy_picks=["Allain"], enemy_pick_lanes={"Allain": "DS_Lane"})
    )
    assert "DS_Lane" not in result.open_enemy_lanes

    ap_allies = ["Krixi", "Liliana", "Iggy", "Alice"]
    phys = predictor.predict_ranked(RankedPredictRequest(position="Dragon_Lane", ally_picks=ap_allies))
    assert phys.needs_physical_damage is True
    for row in phys.recommendations:
        assert str(row.matchup_delta_pct) != "-0.0"
        assert str(row.synergy_delta_pct) != "-0.0"


def test_ranked_pool_sync_isolated_from_tournament_hero_pools(tmp_path, monkeypatch):
    from src.backend.config import config

    monkeypatch.setattr(config.paths, "app_db_path", tmp_path / "ranked_sync.db")
    client = TestClient(app)

    assert client.get("/draft/ranked-pool").status_code == 401
    reg = client.post("/auth/register", json={"username": "rank_sync_user", "password": "strong-password-123"})
    assert reg.status_code == 201

    initial = client.get("/draft/ranked-pool")
    assert initial.status_code == 200
    assert initial.headers.get("Cache-Control") == "no-store"
    assert initial.json()["updated_at"] == 0

    mismatch = client.get("/draft/ranked-pool", headers={"X-Expected-User": "other_user"})
    assert mismatch.status_code == 409

    payload = {
        "position": "Mid",
        "mode": "only",
        "lanes": {"Mid": ["Liliana", "Krixi"], "DS_Lane": ["Florentino"]},
    }
    mismatch_put = client.put("/draft/ranked-pool", json=payload, headers={"X-Expected-User": "other_user"})
    assert mismatch_put.status_code == 409

    saved = client.put("/draft/ranked-pool", json=payload)
    assert saved.status_code == 200
    data = saved.json()
    assert data["position"] == "Mid"
    assert data["mode"] == "only"
    assert data["lanes"]["Mid"] == ["Liliana", "Krixi"]
    assert data["lanes"]["DS_Lane"] == ["Florentino"]
    assert data["updated_at"] > 0

    reloaded = client.get("/draft/ranked-pool")
    assert reloaded.status_code == 200
    assert reloaded.json()["lanes"]["Mid"] == ["Liliana", "Krixi"]

    # Comfort picks hold up to RANKED_POOL_LANE_LIMIT (10) heroes per lane.
    from src.backend.schemas import RANKED_POOL_LANE_LIMIT

    ten = sorted(predictor.hero_names)[:RANKED_POOL_LANE_LIMIT]
    version = data["updated_at"]
    full = client.put("/draft/ranked-pool", json={**payload, "lanes": {"Mid": ten}, "base_updated_at": version})
    assert full.status_code == 200
    assert full.json()["lanes"]["Mid"] == ten
    assert client.get("/draft/ranked-pool").json()["lanes"]["Mid"] == ten
    version = full.json()["updated_at"]
    too_many = sorted(predictor.hero_names)[: RANKED_POOL_LANE_LIMIT + 1]
    assert client.put("/draft/ranked-pool", json={**payload, "lanes": {"Mid": too_many}}).status_code == 422
    assert client.put("/draft/ranked-pool", json={**payload, "base_updated_at": version}).status_code == 200

    # Confirm tournament hero_pools table remains completely untouched.
    from src.backend.api import get_user_db

    user = get_user_db().authenticate_user("rank_sync_user", "strong-password-123")
    assert user is not None
    tourn_pools = get_user_db().list_hero_pools(user.id)
    assert tourn_pools["personal"] == [] and tourn_pools["team"] == []


def test_predict_ranked_cache_order_independent_and_isolated():
    req_a = RankedPredictRequest(
        position="Mid",
        ally_picks=["Murad", "Valhein"],
        enemy_picks=["Liliana", "Florentino"],
        enemy_pick_lanes={"Florentino": "DS_Lane", "Liliana": "Mid"},
        excluded_heroes=["Krixi", "Veera"],
        pool_heroes=["Tulen", "Zata"],
    )
    req_b = RankedPredictRequest(
        position="Mid",
        ally_picks=["Valhein", "Murad"],
        enemy_picks=["Florentino", "Liliana"],
        enemy_pick_lanes={"Liliana": "Mid", "Florentino": "DS_Lane"},
        excluded_heroes=["Veera", "Krixi"],
        pool_heroes=["Zata", "Tulen"],
    )
    res_a = predictor.predict_ranked(req_a)
    res_a.recommendations[0].hero_name = "MUTATED_TEST_SENTINEL"
    res_b = predictor.predict_ranked(req_b)
    assert res_b.recommendations[0].hero_name != "MUTATED_TEST_SENTINEL"


def test_ranked_recommendations_include_available_matchup_and_synergy_insights():
    empty = predictor.predict_ranked(RankedPredictRequest(position="DS_Lane"))
    top = empty.recommendations[0]
    assert len(top.strong_against) >= 1
    assert len(top.watch_out) >= 1
    assert len(top.synergizes_with) >= 1

    # Excluded/picked heroes must never appear in insights.
    banned_or_picked = set(top.strong_against + top.watch_out + top.synergizes_with)
    filtered = predictor.predict_ranked(
        RankedPredictRequest(position="DS_Lane", excluded_heroes=sorted(banned_or_picked))
    )
    for row in filtered.recommendations:
        assert not banned_or_picked.intersection(row.strong_against + row.watch_out + row.synergizes_with)


def test_ranked_synergies_exclude_filled_ally_lanes_and_user_position():
    res = predictor.predict_ranked(
        RankedPredictRequest(
            position="Roam",
            ally_picks=["Hayate"],
            ally_pick_lanes={"Hayate": "Dragon_Lane"},
        )
    )
    for row in res.recommendations:
        if row.synergizes_with_on_board:
            assert set(row.synergizes_with) <= {"Hayate"}
            continue
        for ally_name in row.synergizes_with:
            assert ally_name != "Violet"
            assert predictor.draft_lane_probability(ally_name, "DS_Lane") >= 0.15 or (
                predictor.draft_lane_probability(ally_name, "Jungle") >= 0.15
                or predictor.draft_lane_probability(ally_name, "Mid") >= 0.15
            )


def test_low_sample_enemy_does_not_emit_false_counter_label():
    for position in ("Dragon_Lane", "Mid", "Jungle", "Roam", "DS_Lane"):
        res = predictor.predict_ranked(RankedPredictRequest(position=position, enemy_picks=["D'Arcy"], top_k=5))
        assert all(
            row.reason_code not in ("counter_enemy", "survives_lane", "anti_phys_burst") for row in res.recommendations
        ), f"Unexpected counter label in {position}: {res.recommendations}"


def test_enzo_chaugnar_and_immobile_adc_do_not_emit_false_counters():
    roam = predictor.predict_ranked(RankedPredictRequest(position="Roam", enemy_picks=["Chaugnar"], top_k=5))
    enzo = next((row for row in roam.recommendations if row.hero_name == "Enzo"), None)
    assert enzo is None or enzo.reason_code not in ("counter_enemy", "survives_lane")

    for enemy in ("Zata", "Enzo", "Keera"):
        adc = predictor.predict_ranked(RankedPredictRequest(position="Dragon_Lane", enemy_picks=[enemy], top_k=5))
        for row in adc.recommendations:
            if row.hero_name in ("Capheny", "Wisp"):
                assert row.reason_code != "counter_enemy"


def test_kit_grounded_counters_and_pairwise_insight_floors():
    scorer = predictor._ranked_scorer
    for threat in ("Aoi", "Nakroth"):
        adc = predictor.predict_ranked(RankedPredictRequest(position="Dragon_Lane", enemy_picks=[threat], top_k=5))
        by_name = {row.hero_name: row for row in adc.recommendations}
        assert "Eland'orr" in by_name
        assert "Stuart" in by_name
        assert by_name["Stuart"].reason_code == "anti_phys_burst"
        assert by_name["Stuart"].reason_heroes == [threat]

    roam = predictor.predict_ranked(RankedPredictRequest(position="Roam", enemy_picks=["Grakk"], top_k=5))
    roam_by_name = {row.hero_name: row for row in roam.recommendations}
    assert any(
        roam_by_name[hero].reason_code == "anti_cc" and roam_by_name[hero].reason_heroes == ["Grakk"]
        for hero in ("Toro", "Thane")
        if hero in roam_by_name
    )

    arduin = predictor.predict_ranked(RankedPredictRequest(position="Roam", enemy_picks=["Arduin"], top_k=5))
    assert any(row.reason_code == "survives_lane" for row in arduin.recommendations)

    for pos in ("DS_Lane", "Dragon_Lane"):
        res = predictor.predict_ranked(RankedPredictRequest(position=pos, top_k=5))
        for row in res.recommendations:
            assert set(row.lane_strong_against).issubset(set(row.strong_against))
            for same_hero in row.lane_strong_against:
                assert predictor.draft_lane_probability(same_hero, pos) >= 0.30
            for strong_hero in row.strong_against:
                if predictor.draft_lane_probability(strong_hero, pos) < 0.30:
                    assert strong_hero not in row.lane_strong_against
            hid = predictor.hero_to_id[row.hero_name]
            for related in row.strong_against + row.watch_out:
                rid = predictor.hero_to_id[related]
                assert scorer.pair_games[hid, rid] >= 20


def test_related_heroes_prefer_board_picks_and_flag_scope():
    enemy = ["Bonnie", "Elsu", "Maloch"]
    ally = ["Annette", "Violet"]
    result = predictor.predict_ranked(RankedPredictRequest(position="Mid", enemy_picks=enemy, ally_picks=ally, top_k=5))
    for rec in result.recommendations:
        for names, on_board, board in (
            (rec.strong_against, rec.strong_against_on_board, enemy),
            (rec.watch_out, rec.watch_out_on_board, enemy),
            (rec.synergizes_with, rec.synergizes_with_on_board, ally),
        ):
            if on_board:
                assert names and set(names) <= set(board)
            else:
                assert not set(names) & set(board)
    assert any(rec.strong_against_on_board or rec.watch_out_on_board for rec in result.recommendations)

    blind = predictor.predict_ranked(RankedPredictRequest(position="Mid", top_k=5))
    assert all(
        not (rec.strong_against_on_board or rec.watch_out_on_board or rec.synergizes_with_on_board)
        for rec in blind.recommendations
    )


def test_enemy_matchups_cover_board_and_default_to_lane_opponent():
    enemy = ["Zata", "Murad", "Ryoma"]
    result = predictor.predict_ranked(
        RankedPredictRequest(position="Mid", enemy_picks=enemy, enemy_pick_lanes={"Zata": "Mid"}, top_k=5)
    )
    for rec in result.recommendations:
        opponents = [m.opponent for m in rec.enemy_matchups]
        assert opponents == [e for e in enemy if e in opponents]  # board order, no strangers
        assert len(opponents) == len(enemy)  # 130x130 CSV covers every pair
        by_name = {m.opponent: m for m in rec.enemy_matchups}
        assert by_name["Zata"].same_lane  # explicit lane matches the user's position
        if rec.power_curve and rec.power_curve.focus_opponent == "Zata":
            zata = by_name["Zata"]
            assert (rec.power_curve.lv4, rec.power_curve.lv10, rec.power_curve.lv15) == (zata.lv4, zata.lv10, zata.lv15)
        for m in rec.enemy_matchups:
            if m.counter_item is not None:
                assert m.counter_item.against_hero == m.opponent
        assert rec.team_power_curve is not None and rec.team_power_curve.focus_opponent is None

    solo = predictor.predict_ranked(RankedPredictRequest(position="Mid", enemy_picks=["Zata"], top_k=3))
    assert all(len(rec.enemy_matchups) == 1 and rec.team_power_curve is None for rec in solo.recommendations)
    blind = predictor.predict_ranked(RankedPredictRequest(position="Mid", top_k=3))
    assert all(rec.enemy_matchups == [] and rec.team_power_curve is None for rec in blind.recommendations)


def test_new_hero_presence_is_rated_on_post_release_games():
    """Evita (debut 2026-10-23) must not be diluted by pre-release games in the Mid helper."""
    from src.ml.hero_releases import HERO_REWORKS, NEW_HERO_RELEASES

    stats = predictor.stats_df
    assert "eligible_presence_pct" in stats.columns
    assert stats.loc["Evita", "eligible_presence_pct"] > 2 * stats.loc["Evita", "presence_pct"]
    legacy = stats.drop(index=[*NEW_HERO_RELEASES, *HERO_REWORKS])
    assert (legacy["eligible_presence_pct"] == legacy["presence_pct"]).all()

    recs = [
        r.hero_name
        for r in predictor._ranked_scorer.predict(RankedPredictRequest(position="Mid", top_k=12)).recommendations
    ]
    assert "Evita" in recs[:8]


def test_load_pair_games_excludes_pre_rework_games():
    """Pair game counts must exclude pre-rework games for Zanis/Preyta/Astrid cleanly."""
    import json

    from src.backend.config import config
    from src.backend.seo_data import HERO_REWORKS, _match_date

    scorer = predictor._ranked_scorer
    matches = json.loads(config.paths.matches_training_path.read_text(encoding="utf-8"))
    for hero in ("Zanis", "Preyta"):
        hid = predictor.hero_to_id[hero]
        expected_total = 0
        for m in matches:
            played = _match_date(str(m.get("date") or ""))
            if played is not None and played < HERO_REWORKS[hero]:
                continue
            bp = m.get("blue_picks", [])
            rp = m.get("red_picks", [])
            if hero in bp:
                expected_total += sum(
                    1
                    for o in rp
                    if o in predictor.hero_to_id
                    and not (o in HERO_REWORKS and played is not None and played < HERO_REWORKS[o])
                )
            elif hero in rp:
                expected_total += sum(
                    1
                    for o in bp
                    if o in predictor.hero_to_id
                    and not (o in HERO_REWORKS and played is not None and played < HERO_REWORKS[o])
                )
        assert int(scorer.pair_games[hid].sum()) == expected_total


def test_live_model_blend_is_order_independent_and_dampens_pro_coord():
    scorer = predictor._ranked_scorer
    if predictor.inference_model is None:
        pytest.skip("ONNX inference model not loaded")
    s1 = scorer._live_model_score(["Tamyn", "Liliana"], ["Zata", "Baldum"], ["Rouie", "Aleister"])
    s2 = scorer._live_model_score(["Liliana", "Tamyn"], ["Baldum", "Zata"], ["Aleister", "Rouie"])
    assert s1 is not None and s2 is not None
    assert np.allclose(s1, s2, atol=1e-6)
    # _PRO_COORD_HEROES guardrail keeps Rouie/Zip dampened in Ranked
    roam = scorer.predict(RankedPredictRequest(position="Roam", top_k=5))
    assert roam.recommendations[0].hero_name not in {"Rouie", "Zip"}
