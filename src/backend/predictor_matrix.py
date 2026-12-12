"""Full pick/ban recommendation matrix (predict_matrix) (RoVDraftPredictor mixin)."""

import numpy as np

from src.backend.predictor_common import (
    LANE_LABELS,
    TeamDraft,
)
from src.backend.schemas import (
    DraftPredictionResponse,
    DraftStateRequest,
    HeroRecommendation,
)


class MatrixMixin:
    """Full pick/ban recommendation matrix (predict_matrix). Mixed into ``RoVDraftPredictor``; uses its tables and model helpers."""

    def predict_matrix(self, req: DraftStateRequest) -> DraftPredictionResponse:
        """Pure Empirical Matrix & Rule-Based Draft Engine.

        Executes ZERO neural network inference. Directly evaluates pairwise synergy_matrix,
        counter_matrix, and empirical match frequencies.
        """
        num_heroes = len(self.hero_names)
        ids = self.hero_to_id
        syn_mat = self._synergy_mat
        cnt_mat = self._counter_mat

        ally_picks = self.resolve_heroes(req.ally_picks)
        enemy_picks = self.resolve_heroes(req.enemy_picks)
        ally_bans = self.resolve_heroes(req.ally_bans)
        enemy_bans = self.resolve_heroes(req.enemy_bans)
        global_bans = self.resolve_heroes(req.global_bans)
        blue_gb = self.resolve_heroes(req.blue_global_bans)
        red_gb = self.resolve_heroes(req.red_global_bans)

        blue_effective_gb = list(dict.fromkeys([*global_bans, *blue_gb]))
        red_effective_gb = list(dict.fromkeys([*global_bans, *red_gb]))

        act_type = 1 if req.mode == "pick" else 0

        if act_type == 0:  # ban mode: unavailable to ban are opponent's used heroes
            acting_gb = red_effective_gb if req.side == "blue" else blue_effective_gb
        else:  # pick mode: unavailable to pick are acting team's used heroes
            acting_gb = blue_effective_gb if req.side == "blue" else red_effective_gb

        ap_row = np.zeros(num_heroes, dtype=np.float32)
        ep_row = np.zeros(num_heroes, dtype=np.float32)
        for h in ally_picks:
            if h in ids:
                ap_row[ids[h]] = 1.0
        for h in enemy_picks:
            if h in ids:
                ep_row[ids[h]] = 1.0

        unavail = np.zeros(num_heroes, dtype=bool)
        for h in [*ally_picks, *enemy_picks, *ally_bans, *enemy_bans, *acting_gb]:
            if h in ids:
                unavail[ids[h]] = True

        ally_pick_lanes = self._resolve_pick_lanes(req.ally_pick_lanes, set(ally_picks))
        enemy_pick_lanes = self._resolve_pick_lanes(req.enemy_pick_lanes, set(enemy_picks))
        ally_needed_lanes = self._needed_lanes_for_picks(ally_picks, ap_row, explicit_lanes=ally_pick_lanes)
        enemy_needed_lanes = self._needed_lanes_for_picks(enemy_picks, ep_row, explicit_lanes=enemy_pick_lanes)
        target_needed_lanes = ally_needed_lanes if req.mode == "pick" else enemy_needed_lanes
        missing_lanes = [label for label in LANE_LABELS if label.split(" ")[0] in ally_needed_lanes]

        stats_subset = self.stats_df.loc[self.hero_names]
        presence = stats_subset["presence_pct"].values.astype(np.float32) / 100.0
        base_win = (stats_subset["smoothed_win_rate_pct"].values.astype(np.float32) - 50.0) / 100.0

        # Matrix Synergy & Counter scores
        syn_scores = ap_row @ syn_mat  # (130,)
        cnt_scores = cnt_mat @ ep_row  # (130,) advantages over enemy picks: sum_e cnt_mat[c, e] * ep_row[e]
        cnt_risks = ep_row @ cnt_mat  # (130,) how much enemies counter this candidate: sum_e ep_row[e] * cnt_mat[e, c]

        if req.mode == "pick":
            # Score candidate by Base Meta + Synergy + Counter - Risk
            scores = presence * 1.5 + syn_scores * 2.5 + cnt_scores * 2.0 - cnt_risks * 1.2
            unfiltered_scores = scores.copy()
            for i in range(num_heroes):
                if target_needed_lanes and self._lane_key[i] not in target_needed_lanes:
                    scores[i] -= 3.0
        else:
            # Threat to our picks + Synergy to enemy's picks + Meta Priority
            threat_to_us = cnt_mat @ ap_row
            enemy_synergy = ep_row @ syn_mat
            scores = presence * 2.0 + threat_to_us * 3.0 + enemy_synergy * 2.0
            unfiltered_scores = scores.copy()
            for i in range(num_heroes):
                if enemy_needed_lanes and self._lane_key[i] not in enemy_needed_lanes:
                    scores[i] -= 3.0

        scores[unavail] = -1e9
        unfiltered_scores[unavail] = -1e9
        valid_mask = ~unavail
        probs = np.zeros(num_heroes, dtype=np.float32)
        unfiltered_probs = np.zeros(num_heroes, dtype=np.float32)
        if valid_mask.any():
            max_s = np.max(scores[valid_mask])
            exp_s = np.exp(np.clip(scores - max_s, -30.0, 0.0))
            exp_s[unavail] = 0.0
            if req.series_winning_heroes:
                for h_win in set(self.resolve_heroes(req.series_winning_heroes)):
                    h_id = ids[h_win]
                    if not unavail[h_id]:
                        exp_s[h_id] *= 1.12
            sum_exp = exp_s.sum()
            if sum_exp > 0:
                probs = exp_s / sum_exp

            max_u = np.max(unfiltered_scores[valid_mask])
            exp_u = np.exp(np.clip(unfiltered_scores - max_u, -30.0, 0.0))
            exp_u[unavail] = 0.0
            if req.series_winning_heroes:
                for h_win in set(self.resolve_heroes(req.series_winning_heroes)):
                    h_id = ids[h_win]
                    if not unavail[h_id]:
                        exp_u[h_id] *= 1.12
            sum_u = exp_u.sum()
            if sum_u > 0:
                unfiltered_probs = exp_u / sum_u

        # Current matchup win rate estimation
        if req.side == "blue":
            b_picks, r_picks = ally_picks, enemy_picks
        else:
            b_picks, r_picks = enemy_picks, ally_picks

        b_syn = sum(float(syn_mat[ids[b1], ids[b2]]) for i, b1 in enumerate(b_picks) for b2 in b_picks[i + 1 :])
        r_syn = sum(float(syn_mat[ids[r1], ids[r2]]) for i, r1 in enumerate(r_picks) for r2 in r_picks[i + 1 :])
        b_cnt = sum(float(cnt_mat[ids[b], ids[r]]) for b in b_picks for r in r_picks)
        base_matchup_win = float(np.clip(0.50 + (b_syn - r_syn + b_cnt) * 0.20, 0.30, 0.70))

        # Expected win prob when taking action (Pick adds hero for ally; Ban removes threat from enemy)
        acting_matchup_win = base_matchup_win if req.side == "blue" else (1.0 - base_matchup_win)
        win_probs = np.zeros(num_heroes, dtype=np.float32)
        if req.mode == "pick":
            for i in range(num_heroes):
                delta = float(base_win[i] + syn_scores[i] + cnt_scores[i] - cnt_risks[i])
                win_probs[i] = float(np.clip(acting_matchup_win + delta * 0.5, 0.30, 0.70))
        else:
            threat_to_us_vec = cnt_mat @ ap_row
            enemy_syn_vec = ep_row @ syn_mat
            for i in range(num_heroes):
                ban_relief = float(base_win[i] * 0.5 + threat_to_us_vec[i] + enemy_syn_vec[i])
                win_probs[i] = float(np.clip(acting_matchup_win + ban_relief * 0.35, 0.30, 0.70))

        if len(b_picks) == 5 and len(r_picks) == 5:
            # Completed draft: evaluate exact 5v5 board win rate
            win_probs = np.full(num_heroes, acting_matchup_win, dtype=np.float32)

        ban_unlocked_heroes, unlocked_triggers = self._compute_ban_unlocked_heroes(
            all_bans=ally_bans + enemy_bans,
            unavail_row=unavail,
            probs=probs,
            win_probs=win_probs,
            ap_row=ap_row,
            ep_row=ep_row,
            needed_lanes=target_needed_lanes,
            top_n=5,
        )
        _, p2b_triggers = self._compute_pick_to_ban_scores(ally_picks, unavail) if req.mode == "ban" else (None, {})

        def is_needed_lane(h_idx: int) -> int:
            return int(not target_needed_lanes or self._lane_key[h_idx] in target_needed_lanes)

        avail_sorted = sorted(
            (int(i) for i in np.flatnonzero(~unavail)),
            key=lambda h_idx: (is_needed_lane(h_idx), float(probs[h_idx]), float(unfiltered_probs[h_idx])),
            reverse=True,
        )
        top_indices = self._ensure_lane_quota(avail_sorted[: req.top_k], avail_sorted, req.top_k)

        recs: list[HeroRecommendation] = []
        for rank_idx, h_idx in enumerate(top_indices, start=1):
            if req.mode == "ban":
                triggers = p2b_triggers.get(int(h_idx), [])
                reason = "protect" if triggers else None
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
                    lookahead_val=None,
                    triggered_by=triggers,
                    trigger_reason=reason,
                )
            )

        # Build simulated next picks/bans using empirical matrix scores
        teams = [
            TeamDraft(
                "blue",
                b_picks,
                r_picks,
                ally_bans if req.side == "blue" else enemy_bans,
                enemy_bans if req.side == "blue" else ally_bans,
            ),
            TeamDraft(
                "red",
                r_picks,
                b_picks,
                enemy_bans if req.side == "blue" else ally_bans,
                ally_bans if req.side == "blue" else enemy_bans,
            ),
        ]
        forecasts: dict[str, list[HeroRecommendation]] = {
            "blue_next_picks": [],
            "red_next_picks": [],
            "blue_next_bans": [],
            "red_next_bans": [],
        }

        # Simulated forecasts for next picks and next bans using empirical matrix scores
        series_win_resolved = (
            list(set(self.resolve_heroes(req.series_winning_heroes))) if req.series_winning_heroes else []
        )
        matrix_pick_lanes_by_side = (
            {"blue": ally_pick_lanes, "red": enemy_pick_lanes}
            if req.side == "blue"
            else {"blue": enemy_pick_lanes, "red": ally_pick_lanes}
        )
        for t in teams:
            opp_side = "red" if t.side == "blue" else "blue"
            t_pick_lanes = matrix_pick_lanes_by_side[t.side]
            opp_pick_lanes = matrix_pick_lanes_by_side[opp_side]
            t_ep = np.zeros(num_heroes, dtype=np.float32)
            for h in t.opp_picks:
                if h in ids:
                    t_ep[ids[h]] = 1.0

            # 1. Next bans forecast
            ban_slots = self._next_ban_slots(t, 2)
            if ban_slots > 0:
                t_ap_ban = np.zeros(num_heroes, dtype=np.float32)
                for h in t.picks:
                    if h in ids:
                        t_ap_ban[ids[h]] = 1.0
                opp_gb = red_effective_gb if t.side == "blue" else blue_effective_gb
                b_unavail = np.zeros(num_heroes, dtype=bool)
                for h in [*t.picks, *t.opp_picks, *t.bans, *t.opp_bans, *opp_gb]:
                    if h in ids:
                        b_unavail[ids[h]] = True
                b_scores = presence * 2.0 + (cnt_mat @ t_ap_ban) * 3.0 + (t_ep @ syn_mat) * 2.0
                b_scores[b_unavail] = -1e9
                b_valid = ~b_unavail
                if b_valid.any():
                    m_b = np.max(b_scores[b_valid])
                    e_b = np.exp(np.clip(b_scores - m_b, -30.0, 0.0))
                    e_b[b_unavail] = 0.0
                    for h_win in series_win_resolved:
                        h_id = ids[h_win]
                        if not b_unavail[h_id]:
                            e_b[h_id] *= 1.12
                    s_b = e_b.sum()
                    b_probs = (e_b / s_b) if s_b > 0 else np.zeros(num_heroes, dtype=np.float32)
                    t_matchup_win = base_matchup_win if t.side == "blue" else (1.0 - base_matchup_win)
                    t_threat = cnt_mat @ t_ap_ban
                    t_esyn = t_ep @ syn_mat
                    t_ban_win = np.clip(t_matchup_win + (base_win * 0.5 + t_threat + t_esyn) * 0.35, 0.30, 0.70).astype(
                        np.float32
                    )
                    forecasts[f"{t.side}_next_bans"] = self._forecast_bans(
                        t,
                        ban_slots,
                        b_probs,
                        t_ban_win,
                        t_ap_ban,
                        t_ep,
                        b_unavail,
                        opp_explicit_lanes=opp_pick_lanes,
                    )

            # 2. Next picks forecast (sequentially updated so rank 1 and rank 2 fill distinct lanes)
            pick_slots = self._next_pick_slots(t, 2)
            sim_picks = list(t.picks)
            own_gb = blue_effective_gb if t.side == "blue" else red_effective_gb
            t_matchup_win = base_matchup_win if t.side == "blue" else (1.0 - base_matchup_win)
            for rank in range(1, pick_slots + 1):
                t_ap = np.zeros(num_heroes, dtype=np.float32)
                for h in sim_picks:
                    if h in ids:
                        t_ap[ids[h]] = 1.0
                t_unavail = np.zeros(num_heroes, dtype=bool)
                for h in [*sim_picks, *t.opp_picks, *t.bans, *t.opp_bans, *own_gb]:
                    if h in ids:
                        t_unavail[ids[h]] = True

                t_syn_vec = t_ap @ syn_mat
                t_cnt_vec = cnt_mat @ t_ep
                t_risk_vec = t_ep @ cnt_mat
                t_scores = presence * 1.5 + t_syn_vec * 2.5 + t_cnt_vec * 2.0 - t_risk_vec * 1.2
                t_scores[t_unavail] = -1e9
                valid = ~t_unavail
                if not valid.any():
                    break
                m_val = np.max(t_scores[valid])
                e_val = np.exp(np.clip(t_scores - m_val, -30.0, 0.0))
                e_val[t_unavail] = 0.0
                for h_win in series_win_resolved:
                    h_id = ids[h_win]
                    if not t_unavail[h_id]:
                        e_val[h_id] *= 1.12
                s_sum = e_val.sum()
                t_probs = (e_val / s_sum) if s_sum > 0 else np.zeros(num_heroes, dtype=np.float32)
                t_pick_win = np.clip(
                    t_matchup_win + (base_win + t_syn_vec + t_cnt_vec - t_risk_vec) * 0.5, 0.30, 0.70
                ).astype(np.float32)
                rec = self._choose_next_pick(
                    t,
                    sim_picks,
                    rank,
                    t_probs,
                    t_pick_win,
                    t_ap,
                    t_ep,
                    t_unavail,
                    explicit_lanes=t_pick_lanes,
                )
                forecasts[f"{t.side}_next_picks"].append(rec)
                sim_picks.append(rec.hero_name)

        return DraftPredictionResponse(
            architecture="EmpiricalMatrixRules",
            mode=req.mode,
            side=req.side,
            phase=req.phase,
            missing_ally_lanes=missing_lanes,
            recommendations=recs,
            ban_unlocked_heroes=ban_unlocked_heroes,
            **self._side_pick_lanes(req, ally_picks, enemy_picks, ally_pick_lanes, enemy_pick_lanes),
            **forecasts,
        )
