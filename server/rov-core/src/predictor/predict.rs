//! `predict()` for `/predict`.

use super::forecast::Forecasts;
use super::lanes::LaneSet;
use super::tables::{LANE_LABELS, lane_index};
use super::types::{DraftPredictionResponse, DraftStateRequest, HeroRecommendation};
use super::{Predictor, TeamDraft, unique};
use crate::draft_steps::{find_matching_step, last_action};
use crate::model::np_sum;
use crate::pyfloat::py_round;
use anyhow::Result;
use indexmap::IndexMap;
use std::collections::HashMap;

impl Predictor {
    pub fn predict(&self, req: &DraftStateRequest) -> Result<DraftPredictionResponse> {
        self.predict_inner(req, false, None).map(|(resp, _)| resp)
    }

    /// Evaluate a single replay-review step. When `skip_board_win` is true (canonical chronological prefix),
    /// skips the redundant `board_input` ONNX row and returns the acting row's post-action blue win rate for
    /// `actual_hero` directly, cutting complete 18-step replays from 37 ONNX rows down to 18.
    pub fn predict_replay_step(
        &self,
        req: &DraftStateRequest,
        actual_hero: Option<&str>,
        skip_board_win: bool,
    ) -> Result<(DraftPredictionResponse, Option<f64>)> {
        self.predict_inner(req, skip_board_win, actual_hero)
    }

    fn predict_inner(
        &self,
        req: &DraftStateRequest,
        skip_board_win: bool,
        actual_hero: Option<&str>,
    ) -> Result<(DraftPredictionResponse, Option<f64>)> {
        let ally_picks = self.resolve_heroes(&req.ally_picks)?;
        let enemy_picks = self.resolve_heroes(&req.enemy_picks)?;
        let ally_bans = self.resolve_heroes(&req.ally_bans)?;
        let enemy_bans = self.resolve_heroes(&req.enemy_bans)?;
        let global_bans = self.resolve_heroes(&req.global_bans)?;
        let blue_gb = self.resolve_heroes(&req.blue_global_bans)?;
        let red_gb = self.resolve_heroes(&req.red_global_bans)?;
        let blue_eff = unique(global_bans.iter().chain(&blue_gb).cloned());
        let red_eff = unique(global_bans.iter().chain(&red_gb).cloned());
        let ally_pick_lanes = self.resolve_pick_lanes(&req.ally_pick_lanes, &ally_picks)?;
        let enemy_pick_lanes = self.resolve_pick_lanes(&req.enemy_pick_lanes, &enemy_picks)?;

        let is_pick = req.mode == "pick";
        let is_blue = req.side == "blue";
        let acting_gb = match (is_pick, is_blue) {
            (false, true) | (true, false) => &red_eff,
            _ => &blue_eff,
        };
        let (ally_gb_all, enemy_gb_all) = if is_blue { (&blue_eff, &red_eff) } else { (&red_eff, &blue_eff) };
        let (blue_picks, red_picks, blue_bans, red_bans) = if is_blue {
            (&ally_picks, &enemy_picks, &ally_bans, &enemy_bans)
        } else {
            (&enemy_picks, &ally_picks, &enemy_bans, &ally_bans)
        };
        let mut pick_lanes_by_side: HashMap<&'static str, IndexMap<String, String>> = HashMap::new();
        let (bl, rl) =
            if is_blue { (&ally_pick_lanes, &enemy_pick_lanes) } else { (&enemy_pick_lanes, &ally_pick_lanes) };
        pick_lanes_by_side.insert("blue", bl.clone());
        pick_lanes_by_side.insert("red", rl.clone());
        let teams = [
            TeamDraft {
                side: "blue",
                picks: blue_picks.clone(),
                opp_picks: red_picks.clone(),
                bans: blue_bans.clone(),
                opp_bans: red_bans.clone(),
            },
            TeamDraft {
                side: "red",
                picks: red_picks.clone(),
                opp_picks: blue_picks.clone(),
                bans: red_bans.clone(),
                opp_bans: blue_bans.clone(),
            },
        ];
        let step_idx = find_matching_step(
            u8::from(!is_blue),
            u8::from(is_pick),
            req.phase,
            blue_picks.len(),
            red_picks.len(),
            blue_bans.len(),
            red_bans.len(),
        );
        let win_heroes = if req.series_winning_heroes.is_empty() {
            vec![]
        } else {
            unique(self.resolve_heroes(&req.series_winning_heroes)?)
        };
        let main_input = self.model_input(
            &ally_picks,
            &enemy_picks,
            &ally_bans,
            &enemy_bans,
            acting_gb,
            is_pick,
            !is_blue,
            req.phase,
            &req.league,
            Some(step_idx),
            Some(ally_gb_all),
            Some(enemy_gb_all),
        );
        let gb_by_side: HashMap<&'static str, Vec<String>> =
            [("blue", blue_eff.clone()), ("red", red_eff.clone())].into_iter().collect();
        let full_board = blue_picks.len() == 5 && red_picks.len() == 5;
        // The bar shows the board as it stands: the last action's value, read from the position before it.
        let last = if full_board || skip_board_win {
            None
        } else {
            last_action(blue_picks.len(), red_picks.len(), blue_bans.len(), red_bans.len())
        };
        let mut board_hero: Option<(String, bool)> = None;
        let board_input = last.map(|st| {
            let mut lists = [blue_picks.clone(), red_picks.clone(), blue_bans.clone(), red_bans.clone()];
            let hero = lists[st.list_slot()].pop().unwrap_or_default();
            let [bp, rp, bb, rb] = lists;
            let (by_blue, by_pick) = (st.side == 0, st.action == 1);
            board_hero = Some((hero, by_blue));
            let step = find_matching_step(st.side, st.action, st.phase, bp.len(), rp.len(), bb.len(), rb.len());
            let acting = if by_pick == by_blue { &blue_eff } else { &red_eff };
            let (own_gb, opp_gb) = if by_blue { (&blue_eff, &red_eff) } else { (&red_eff, &blue_eff) };
            let (ap, ep, ab, eb) = if by_blue { (&bp, &rp, &bb, &rb) } else { (&rp, &bp, &rb, &bb) };
            self.model_input(
                ap,
                ep,
                ab,
                eb,
                acting,
                by_pick,
                !by_blue,
                st.phase,
                &req.league,
                Some(step),
                Some(own_gb),
                Some(opp_gb),
            )
        });
        let (main, board_row, mut forecasts, pick_rows) = if req.skip_forecasts {
            let has_board = board_input.is_some();
            let mut inputs = vec![main_input];
            inputs.extend(board_input);
            let rows = self.run_rows(&inputs)?;
            let board = if has_board { Some(rows[1].clone()) } else { None };
            (rows[0].clone(), board, Forecasts::default(), Default::default())
        } else {
            self.evaluate_with_forecasts(
                main_input,
                board_input,
                &teams,
                &gb_by_side,
                &req.league,
                &win_heroes,
                &pick_lanes_by_side,
            )?
        };
        let (ap, ep, unavail) = (&main.ap, &main.ep, &main.unavail);
        let mut probs = main.probs.clone();
        let mut win = main.win.clone();

        let blue_pct = |acting_win: f32, by_blue: bool| {
            let blue = if by_blue { acting_win } else { 1.0f32 - acting_win };
            py_round(f64::from(blue * 100.0f32), 2)
        };
        let actual_blue_after = match actual_hero {
            Some(raw) if !raw.trim().is_empty() => {
                let resolved = self.resolve_heroes(&[raw.to_string()])?;
                resolved.first().map(|hero| blue_pct(main.win[self.id(hero)], is_blue))
            }
            _ => None,
        };
        let mut board_win_rate_pct = match (&board_row, &board_hero) {
            (Some(row), Some((hero, by_blue))) => blue_pct(row.win[self.id(hero)], *by_blue),
            _ => 50.0,
        };

        // A complete 5v5 board: the exact win rate at Red Pick 5, so the 10th hero is never cut off.
        if full_board && !skip_board_win {
            let inp = self.model_input(
                &red_picks[..4],
                blue_picks,
                red_bans,
                blue_bans,
                &red_eff,
                true,
                true,
                2,
                &req.league,
                Some(17),
                Some(&red_eff),
                Some(&blue_eff),
            );
            let rows = self.run_rows(std::slice::from_ref(&inp))?;
            let red_final = f64::from(rows[0].win[self.id(&red_picks[4])]);
            board_win_rate_pct = blue_pct(red_final as f32, false);
            let acting = if is_blue { 1.0 - red_final } else { red_final };
            win = vec![acting as f32; self.n()];
        }

        let has_pool_input = !req.ally_pool.is_empty() || !req.enemy_pool.is_empty() || !req.ally_pool_lanes.is_empty();
        let pool_mode = match (&req.pool_mode, req.pool_only, has_pool_input) {
            (Some(m), _, _) => m.as_str(),
            (None, true, _) => "high",
            (None, false, true) => "low",
            _ => "off",
        };
        let pool_hero_lanes = if is_pick && pool_mode != "off" {
            self.resolve_pool_hero_lanes(&req.ally_pool_lanes)?
        } else {
            IndexMap::new()
        };
        let pool_lanes_by_id: IndexMap<usize, LaneSet> =
            pool_hero_lanes.iter().filter_map(|(h, l)| self.hero_to_id.get(h).map(|&id| (id, l.clone()))).collect();
        let ally_needed = self.needed_lanes(&ally_picks, Some(ap), &ally_pick_lanes, Some(&pool_hero_lanes));
        let enemy_needed = self.needed_lanes(&enemy_picks, Some(ep), &enemy_pick_lanes, None);
        let target_needed = if is_pick { ally_needed.clone() } else { enemy_needed };
        let dragon = lane_index("Dragon_Lane").unwrap_or(3);
        let supported_pick_flex: Option<Vec<bool>> = (is_pick && target_needed.contains("Dragon_Lane"))
            .then(|| self.tables.supported_emerging_flex.iter().map(|f| f[dragon]).collect());

        // Pick policy weighted by predicted win value, so comfort-trap picks lose ground.
        if is_pick && (blue_picks.len() < 5 || red_picks.len() < 5) {
            for (p, &w) in probs.iter_mut().zip(&win) {
                let adv = (w - 0.5f32).clamp(-0.20f32, 0.20f32);
                *p *= (0.60f32 * adv).exp();
            }
        }
        // Heroes that won earlier games of the series.
        for h in &win_heroes {
            let id = self.id(h);
            if !unavail[id] {
                probs[id] *= 1.12f32;
            }
        }
        let total = np_sum(&probs);
        if total > 0.0 {
            for p in &mut probs {
                *p /= total;
            }
        }
        let fits = |h: usize, probs: &[f32]| -> bool {
            self.hero_fits_needed(
                h,
                probs[h],
                &target_needed,
                is_pick,
                if is_pick { Some(&pool_lanes_by_id) } else { None },
                supported_pick_flex.as_deref(),
            )
        };
        probs = self.apply_lane_filter(
            &probs,
            &target_needed,
            if is_pick { Some(&pool_lanes_by_id) } else { None },
            supported_pick_flex.as_deref(),
        );

        // Hero Pool: high = strict filter, low = mixture boost, off = pure meta.
        let raw_pool = if is_pick { &req.ally_pool } else { &req.enemy_pool };
        let mut pool_only_active = false;
        let mut active_pool: Vec<usize> = vec![];
        if pool_mode != "off" && (!raw_pool.is_empty() || (is_pick && !pool_lanes_by_id.is_empty())) {
            let resolved = if raw_pool.is_empty() { vec![] } else { self.resolve_heroes(raw_pool)? };
            let mut ordered: Vec<usize> = unique(resolved).iter().map(|h| self.id(h)).collect();
            if is_pick {
                for &id in pool_lanes_by_id.keys() {
                    if !ordered.contains(&id) {
                        ordered.push(id);
                    }
                }
            }
            active_pool = ordered.into_iter().filter(|&id| !unavail[id]).collect();
        }
        let needed_pool: Vec<usize> = if is_pick && !target_needed.is_empty() {
            active_pool.iter().copied().filter(|&h| fits(h, &probs)).collect()
        } else {
            active_pool.clone()
        };
        if pool_mode != "off" && !active_pool.is_empty() {
            if pool_mode == "high" {
                let strict = if is_pick { &needed_pool } else { &active_pool };
                if !strict.is_empty() {
                    pool_only_active = true;
                    let mut masked = vec![0.0f32; probs.len()];
                    for &h in strict {
                        masked[h] = f64::from(probs[h]).max(1e-9) as f32;
                    }
                    let t = np_sum(&masked);
                    if t > 0.0 {
                        probs = masked.iter().map(|m| m / t).collect();
                    }
                }
            } else {
                let boost = if is_pick && !target_needed.is_empty() { &needed_pool } else { &active_pool };
                if !boost.is_empty() {
                    let mut dist = vec![0.0f32; probs.len()];
                    for &h in boost {
                        dist[h] = f64::from(probs[h]).max(1e-9).powf(0.35) as f32;
                    }
                    let t = np_sum(&dist);
                    if t > 0.0 {
                        probs = probs.iter().zip(&dist).map(|(&p, &d)| 0.75f32 * p + 0.25f32 * (d / t)).collect();
                        let mixed = np_sum(&probs);
                        if mixed > 0.0 {
                            for p in &mut probs {
                                *p /= mixed;
                            }
                        }
                    }
                }
            }
        }

        let missing: Vec<String> = LANE_LABELS
            .iter()
            .filter(|l| ally_needed.contains(l.split(' ').next().unwrap_or("")))
            .map(|l| l.to_string())
            .collect();
        let all_bans: Vec<String> = ally_bans.iter().chain(&enemy_bans).cloned().collect();
        let (ban_unlocked, unlocked_triggers) =
            self.ban_unlocked_heroes(&all_bans, unavail, &probs, &win, ap, ep, &target_needed, 5);
        let p2b_triggers = if is_pick { HashMap::new() } else { self.pick_to_ban_scores(&ally_picks, unavail).1 };

        let mut avail: Vec<usize> = (0..probs.len()).filter(|&i| probs[i] > 0.0).collect();
        // sorted(..., reverse=True) is stable: equal keys keep ascending index order.
        avail.sort_by(|&a, &b| {
            let ka = (u8::from(fits(a, &probs)), f64::from(probs[a]));
            let kb = (u8::from(fits(b, &probs)), f64::from(probs[b]));
            kb.0.cmp(&ka.0).then(kb.1.total_cmp(&ka.1))
        });
        let mut top: Vec<usize> = avail.iter().take(req.top_k).copied().collect();
        if !pool_only_active {
            top = self.ensure_lane_quota(top, &avail, req.top_k);
        }
        let mut recs: Vec<HeroRecommendation> = Vec::new();
        for (i, &h) in top.iter().enumerate() {
            let (trig, reason) = if is_pick {
                self.pick_triggers(h, &ally_picks, &enemy_picks, &unlocked_triggers)
            } else {
                let t = p2b_triggers.get(&h).cloned().unwrap_or_default();
                let r = if t.is_empty() { None } else { Some("protect") };
                (t, r)
            };
            recs.push(self.build_rec(i + 1, h, &probs, &win, ap, ep, trig, reason));
        }

        // While banning, Blue picks next in phase 1 and Red in phase 2.
        let first_side: &'static str = match (is_pick, is_blue, req.phase) {
            (true, true, _) | (false, _, 1) => "blue",
            _ => "red",
        };
        if !req.skip_forecasts {
            let top_pick = if is_pick { recs.first() } else { None };
            self.settle_next_picks(&mut forecasts, &pick_rows, first_side, top_pick);
        }

        let ally_pool_resolved = if is_pick && pool_mode != "off" {
            pool_hero_lanes
        } else {
            self.resolve_pool_hero_lanes(&req.ally_pool_lanes)?
        };
        let enemy_pool_resolved = self.resolve_pool_hero_lanes(&req.enemy_pool_lanes)?;
        let ally_lanes = self.assign_pick_lanes(&ally_picks, &ally_pick_lanes, Some(&ally_pool_resolved));
        let enemy_lanes = self.assign_pick_lanes(&enemy_picks, &enemy_pick_lanes, Some(&enemy_pool_resolved));
        let ally_flex = self.pick_flex_options(&ally_picks, &ally_pick_lanes, &ally_lanes, Some(&ally_pool_resolved));
        let enemy_flex =
            self.pick_flex_options(&enemy_picks, &enemy_pick_lanes, &enemy_lanes, Some(&enemy_pool_resolved));
        let (blue_pick_lanes, red_pick_lanes) =
            if is_blue { (ally_lanes, enemy_lanes) } else { (enemy_lanes, ally_lanes) };
        let (blue_pick_flex_lanes, red_pick_flex_lanes) =
            if is_blue { (ally_flex, enemy_flex) } else { (enemy_flex, ally_flex) };
        let Forecasts { blue_next_picks, red_next_picks, blue_next_bans, red_next_bans } = forecasts;
        Ok((
            DraftPredictionResponse {
                architecture: self.architecture.clone(),
                mode: req.mode.clone(),
                side: req.side.clone(),
                phase: req.phase,
                missing_ally_lanes: missing,
                recommendations: recs,
                board_win_rate_pct,
                blue_pick_lanes,
                red_pick_lanes,
                blue_pick_flex_lanes,
                red_pick_flex_lanes,
                blue_next_picks,
                red_next_picks,
                blue_next_bans,
                red_next_bans,
                ban_unlocked_heroes: ban_unlocked,
            },
            actual_blue_after,
        ))
    }
}
