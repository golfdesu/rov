//! Next pick/ban forecasts for both teams and ban-unlocked heroes (port of `src/backend/predictor_forecast.py`).

use super::lanes::{LaneSet, next_ban_slots, next_pick_slots};
use super::types::HeroRecommendation;
use super::{Predictor, Row, TeamDraft};
use crate::encoding::ModelInput;
use crate::model::np_sum;
use crate::pyfloat::{argsort_desc, max_f32};
use anyhow::Result;
use indexmap::IndexMap;
use std::collections::{HashMap, HashSet};

#[derive(Default, Debug, Clone)]
pub struct Forecasts {
    pub blue_next_picks: Vec<HeroRecommendation>,
    pub red_next_picks: Vec<HeroRecommendation>,
    pub blue_next_bans: Vec<HeroRecommendation>,
    pub red_next_bans: Vec<HeroRecommendation>,
}

impl Forecasts {
    pub fn picks_mut(&mut self, side: &str) -> &mut Vec<HeroRecommendation> {
        if side == "blue" { &mut self.blue_next_picks } else { &mut self.red_next_picks }
    }
    fn bans_mut(&mut self, side: &str) -> &mut Vec<HeroRecommendation> {
        if side == "blue" { &mut self.blue_next_bans } else { &mut self.red_next_bans }
    }
}

/// The model output behind each forecast pick, so `settle_next_picks` can choose again.
pub struct PickRow {
    pub team: TeamDraft,
    pub row: Row,
    pub lanes: IndexMap<String, String>,
}

pub type PickRows = HashMap<(&'static str, usize), PickRow>;

pub fn opp(side: &str) -> &'static str {
    if side == "blue" { "red" } else { "blue" }
}

impl Predictor {
    /// Top `slots` ban targets, blending the policy with pick -> phase-2 ban statistics.
    pub(crate) fn forecast_bans(
        &self,
        team: &TeamDraft,
        slots: usize,
        r: &Row,
        opp_explicit: &IndexMap<String, String>,
    ) -> Vec<HeroRecommendation> {
        let (p2b, p2b_triggers) = self.pick_to_ban_scores(&team.picks, &r.unavail);
        let blended: Vec<f32> = if max_f32(&p2b) > 0.0 {
            let total = np_sum(&p2b);
            let w: f64 = if team.opp_picks.is_empty() { 0.75 } else { 0.15 };
            let (a, b) = ((1.0 - w) as f32, w as f32);
            r.probs.iter().zip(&p2b).map(|(&p, &s)| a * p + b * (s / total)).collect()
        } else {
            r.probs.clone()
        };
        let needed = self.needed_lanes(&team.opp_picks, Some(&r.ep), opp_explicit, None);
        let filtered = self.apply_lane_filter(&blended, &needed, None, None);
        let mut out: Vec<HeroRecommendation> = Vec::new();
        let mut chosen = HashSet::new();
        let push = |c: usize, scores: &[f32], out: &mut Vec<HeroRecommendation>, chosen: &mut HashSet<usize>| {
            let trig = p2b_triggers.get(&c).cloned().unwrap_or_else(|| team.picks.iter().take(1).cloned().collect());
            let reason = if trig.is_empty() { None } else { Some("protect") };
            out.push(self.build_rec(out.len() + 1, c, scores, &r.win, &r.ap, &r.ep, trig, reason));
            chosen.insert(c);
        };
        for c in argsort_desc(&filtered) {
            if filtered[c] <= 0.0 || out.len() >= slots {
                break;
            }
            if !needed.is_empty() && !needed.contains(&self.tables.lane_key[c]) {
                continue;
            }
            push(c, &filtered, &mut out, &mut chosen);
        }
        if out.len() < slots {
            for c in argsort_desc(&blended) {
                if out.len() >= slots || blended[c] <= 0.0 {
                    break;
                }
                if chosen.contains(&c) || r.unavail[c] {
                    continue;
                }
                push(c, &blended, &mut out, &mut chosen);
            }
        }
        out
    }

    /// Main position plus every team's pick/ban forecasts, in as few batched passes as possible.
    /// `board_input`, when given, rides in the first model pass; its row comes back second.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn evaluate_with_forecasts(
        &self,
        main_input: ModelInput,
        board_input: Option<ModelInput>,
        teams: &[TeamDraft; 2],
        gb_by_side: &HashMap<&'static str, Vec<String>>,
        league: &str,
        series_winning: &[String],
        pick_lanes_by_side: &HashMap<&'static str, IndexMap<String, String>>,
    ) -> Result<(Row, Option<Row>, Forecasts, PickRows)> {
        let max_slots = 2;
        let mut forecasts = Forecasts::default();
        let mut pick_rows = PickRows::new();
        let mut sim: HashMap<&str, Vec<String>> = teams.iter().map(|t| (t.side, t.picks.clone())).collect();
        let slots: HashMap<&str, usize> = teams.iter().map(|t| (t.side, next_pick_slots(t, max_slots))).collect();
        let empty = Vec::new();
        let gb = |s: &str| gb_by_side.get(s).unwrap_or(&empty);
        let win_ids: Vec<usize> = series_winning.iter().filter_map(|h| self.hero_to_id.get(h).copied()).collect();
        let no_lanes = IndexMap::new();

        let has_board = board_input.is_some();
        let mut inputs = vec![main_input];
        inputs.extend(board_input);
        let mut board: Option<Row> = None;
        let mut jobs: Vec<(&str, &TeamDraft)> = Vec::new();
        for t in teams {
            if next_ban_slots(t, max_slots) > 0 {
                inputs.push(self.next_ban_input(t, gb(opp(t.side)), league, gb(t.side)));
                jobs.push(("ban", t));
            }
        }
        let mut main: Option<Row> = None;
        for rank in 1..=max_slots {
            for t in teams {
                if slots[t.side] >= rank {
                    inputs.push(self.next_pick_input(t, &sim[t.side], gb(t.side), league, gb(opp(t.side))));
                    jobs.push(("pick", t));
                }
            }
            if inputs.is_empty() {
                break;
            }
            let rows = self.run_rows(&inputs)?;
            let mut offset = 0;
            if main.is_none() {
                main = Some(rows[0].clone());
                offset = 1;
                if has_board {
                    board = Some(rows[1].clone());
                    offset = 2;
                }
            }
            for (k, (kind, t)) in jobs.iter().enumerate() {
                let mut r = rows[k + offset].clone();
                if !win_ids.is_empty() {
                    for &h in &win_ids {
                        if !r.unavail[h] {
                            r.probs[h] *= 1.12f32;
                        }
                    }
                    let s = np_sum(&r.probs);
                    if s > 0.0 {
                        for p in &mut r.probs {
                            *p /= s;
                        }
                    }
                }
                let side_lanes = pick_lanes_by_side.get(t.side).unwrap_or(&no_lanes);
                let opp_lanes = pick_lanes_by_side.get(opp(t.side)).unwrap_or(&no_lanes);
                if *kind == "ban" {
                    let f = self.forecast_bans(t, next_ban_slots(t, max_slots), &r, opp_lanes);
                    *forecasts.bans_mut(t.side) = f;
                } else {
                    let rec = self.choose_next_pick(
                        t,
                        &sim[t.side],
                        rank,
                        &r.probs,
                        &r.win,
                        &r.ap,
                        &r.ep,
                        &r.unavail,
                        side_lanes,
                    );
                    if let Some(v) = sim.get_mut(t.side) {
                        v.push(rec.hero_name.clone());
                    }
                    forecasts.picks_mut(t.side).push(rec);
                    pick_rows.insert((t.side, rank), PickRow { team: (*t).clone(), row: r, lanes: side_lanes.clone() });
                }
            }
            inputs.clear();
            jobs.clear();
        }
        let main = main.ok_or_else(|| anyhow::anyhow!("no model pass ran"))?;
        Ok((main, board, forecasts, pick_rows))
    }

    /// Make forecast picks agree with the recommendations and with each other.
    pub(crate) fn settle_next_picks(
        &self,
        forecasts: &mut Forecasts,
        pick_rows: &PickRows,
        first_side: &'static str,
        top_pick: Option<&HeroRecommendation>,
    ) {
        let mut taken: Vec<String> = Vec::new();
        for side in [first_side, opp(first_side)] {
            let raw = forecasts.picks_mut(side).clone();
            let mut settled: Vec<HeroRecommendation> = Vec::new();
            let mut changed = false;
            let mut rank1_changed = false;
            for (i, f) in raw.iter().enumerate() {
                let rank = i + 1;
                let mut forecast = f.clone();
                if rank == 1 && side == first_side && top_pick.is_some() {
                    let tp = top_pick.cloned().unwrap_or_else(|| f.clone());
                    changed = forecast.hero_name != tp.hero_name;
                    rank1_changed = changed;
                    forecast = tp;
                } else if changed || taken.contains(&forecast.hero_name) {
                    changed = true;
                    let base = if rank1_changed { 1 } else { rank };
                    let Some(pr) = pick_rows.get(&(side, base)) else { continue };
                    let chosen: Vec<String> = settled.iter().map(|r| r.hero_name.clone()).collect();
                    let mut ap = pr.row.ap.clone();
                    if rank1_changed {
                        for h in &chosen {
                            ap[self.id(h)] = 1.0;
                        }
                    }
                    let mut blocked = pr.row.unavail.clone();
                    for h in taken.iter().chain(&chosen) {
                        blocked[self.id(h)] = true;
                    }
                    let probs: Vec<f32> =
                        pr.row.probs.iter().zip(&blocked).map(|(&p, &b)| if b { 0.0 } else { p }).collect();
                    let sim: Vec<String> = pr.team.picks.iter().chain(&chosen).cloned().collect();
                    forecast = self.choose_next_pick(
                        &pr.team,
                        &sim,
                        rank,
                        &probs,
                        &pr.row.win,
                        &ap,
                        &pr.row.ep,
                        &blocked,
                        &pr.lanes,
                    );
                    if rank == 1 {
                        rank1_changed = forecast.hero_name != raw[0].hero_name;
                    }
                }
                settled.push(forecast);
            }
            taken.extend(settled.iter().map(|r| r.hero_name.clone()));
            *forecasts.picks_mut(side) = settled;
        }
    }

    /// Heroes unlocked or made stronger by the bans on the board.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn ban_unlocked_heroes(
        &self,
        all_bans: &[String],
        unavail: &[bool],
        probs: &[f32],
        win: &[f32],
        ap: &[f32],
        ep: &[f32],
        needed: &LaneSet,
        top_n: usize,
    ) -> (Vec<HeroRecommendation>, HashMap<usize, Vec<String>>) {
        let (scores, triggers) = self.ban_unlocked_scores(all_bans, unavail);
        if max_f32(&scores) <= 0.0 {
            return (vec![], HashMap::new());
        }
        let filtered = self.apply_lane_filter(&scores, needed, None, None);
        if max_f32(&filtered) <= 0.0 {
            return (vec![], triggers);
        }
        let total = np_sum(&filtered);
        let blended: Vec<f32> =
            probs.iter().zip(&filtered).map(|(&p, &f)| 0.30f32 * p + 0.70f32 * (f / total)).collect();
        let mut out = Vec::new();
        for c in argsort_desc(&filtered) {
            if filtered[c] <= 0.0 || out.len() >= top_n {
                break;
            }
            if !needed.is_empty() && !needed.contains(&self.tables.lane_key[c]) {
                continue;
            }
            let trig = triggers.get(&c).cloned().unwrap_or_default();
            out.push(self.build_rec(out.len() + 1, c, &blended, win, ap, ep, trig, Some("ban_unlock")));
        }
        (out, triggers)
    }
}
