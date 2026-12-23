//! Lane resolution, flex-lane assignment, lane filter and quotas.

use super::tables::{EMERGING_FLEX_MIN_PROB, EMERGING_FLEX_WEIGHT, LANE_KEYS, lane_index};
use super::types::HeroRecommendation;
use super::{Predictor, TeamDraft};
use crate::model::np_sum;
use crate::pyfloat::{argmax, argsort_desc, max_f32};
use indexmap::{IndexMap, IndexSet};
use std::collections::BTreeSet;

/// A set of lane keys (iteration order never affects results).
pub type LaneSet = BTreeSet<String>;

pub fn all_lanes() -> LaneSet {
    LANE_KEYS.iter().map(|s| s.to_string()).collect()
}

pub(crate) fn next_pick_slots(team: &TeamDraft, max_slots: usize) -> usize {
    if team.picks.len() >= 5 || (team.picks.is_empty() && team.bans.is_empty()) {
        0
    } else {
        max_slots.min(5 - team.picks.len())
    }
}

pub(crate) fn next_ban_slots(team: &TeamDraft, max_slots: usize) -> usize {
    if team.picks.is_empty() || team.bans.len() >= 4 { 0 } else { max_slots.min(4 - team.bans.len()) }
}

impl Predictor {
    pub(crate) fn next_pick_input(
        &self,
        team: &TeamDraft,
        sim_picks: &[String],
        global_bans: &[String],
        league: &str,
        opp_global_bans: &[String],
    ) -> crate::encoding::ModelInput {
        self.model_input(
            sim_picks,
            &team.opp_picks,
            &team.bans,
            &team.opp_bans,
            global_bans,
            true,
            team.side == "red",
            if sim_picks.len() < 3 { 1 } else { 2 },
            league,
            None,
            Some(global_bans),
            Some(opp_global_bans),
        )
    }

    pub(crate) fn next_ban_input(
        &self,
        team: &TeamDraft,
        global_bans: &[String],
        league: &str,
        own_global_bans: &[String],
    ) -> crate::encoding::ModelInput {
        self.model_input(
            &team.picks,
            &team.opp_picks,
            &team.bans,
            &team.opp_bans,
            global_bans,
            false,
            team.side == "red",
            if team.bans.len() < 2 { 1 } else { 2 },
            league,
            None,
            Some(own_global_bans),
            Some(global_bans),
        )
    }

    /// Manual pick lanes with resolved hero names, at most one hero per lane.
    pub fn resolve_pick_lanes(
        &self,
        raw: &IndexMap<String, String>,
        valid_picks: &[String],
    ) -> anyhow::Result<IndexMap<String, String>> {
        let mut resolved = IndexMap::new();
        let mut used = IndexSet::new();
        for (raw_hero, lane) in raw {
            if lane_index(lane).is_none() || used.contains(lane) {
                continue;
            }
            let m = self.resolve_heroes(std::slice::from_ref(raw_hero))?;
            if let Some(h) = m.first()
                && valid_picks.contains(h)
                && !resolved.contains_key(h)
            {
                resolved.insert(h.clone(), lane.clone());
                used.insert(lane.clone());
            }
        }
        Ok(resolved)
    }

    /// Hero name -> lanes it holds in the team's Hero Pool.
    pub(crate) fn resolve_pool_hero_lanes(
        &self,
        raw: &IndexMap<String, Vec<String>>,
    ) -> anyhow::Result<IndexMap<String, LaneSet>> {
        let mut out: IndexMap<String, LaneSet> = IndexMap::new();
        for (lane, heroes) in raw {
            if lane_index(lane).is_none() || heroes.is_empty() {
                continue;
            }
            for h in self.resolve_heroes(heroes)? {
                out.entry(h).or_default().insert(lane.clone());
            }
        }
        Ok(out)
    }

    /// Distinct lanes for picked heroes: most lanes covered, then most Hero Pool lanes, then log-probability.
    pub(crate) fn solve_flex_lanes(
        &self,
        picks: &[String],
        explicit: &IndexMap<String, String>,
        pool: Option<&IndexMap<String, LaneSet>>,
    ) -> IndexMap<String, String> {
        self.solve_flex_lanes_with(picks, explicit, pool, None, false)
    }

    fn solve_flex_lanes_with(
        &self,
        picks: &[String],
        explicit: &IndexMap<String, String>,
        pool: Option<&IndexMap<String, LaneSet>>,
        forbidden_lane: Option<&str>,
        established_only: bool,
    ) -> IndexMap<String, String> {
        let fixed: IndexMap<String, String> = picks
            .iter()
            .filter_map(|h| explicit.get(h).filter(|l| lane_index(l).is_some()).map(|l| (h.clone(), l.clone())))
            .collect();
        let covered: IndexSet<&String> = fixed.values().collect();
        let auto: Vec<&String> = picks.iter().filter(|h| !explicit.contains_key(*h)).collect();
        if auto.is_empty() || covered.len() >= LANE_KEYS.len() {
            return fixed;
        }
        let mut options: Vec<Vec<(usize, f64, bool)>> = Vec::new();
        for h in &auto {
            let id = self.id(h);
            let primary = &self.tables.lane_key[id];
            let pool_lanes = pool.and_then(|p| p.get(*h));
            let mut cands = Vec::new();
            for (li, lk) in LANE_KEYS.iter().enumerate() {
                if covered.iter().any(|c| c.as_str() == *lk) || forbidden_lane == Some(*lk) {
                    continue;
                }
                let prob = f64::from(self.lane_prob(id, li));
                let in_pool = pool_lanes.is_some_and(|p| p.contains(*lk));
                let has_pool = pool_lanes.is_some_and(|p| !p.is_empty());
                let flex_ok = if established_only {
                    !has_pool && self.tables.established_flex[id][li]
                } else {
                    self.tables.established_flex[id][li]
                        || self.tables.situational_flex[id][li]
                        || self.tables.supported_emerging_flex[id][li]
                };
                let primary_ok = *lk == primary && !(established_only && has_pool);
                if in_pool || primary_ok || flex_ok {
                    let eff = prob.max(if in_pool { 0.35 } else { 1e-4 });
                    let score = eff.ln() + if in_pool { 0.5 } else { 0.0 } + if *lk == primary { 1e-3 } else { 0.0 };
                    cands.push((li, score, in_pool));
                }
            }
            cands.sort_by(|a, b| b.1.total_cmp(&a.1));
            options.push(cands);
        }
        let blocked_count = usize::from(forbidden_lane.is_some_and(|f| !covered.iter().any(|c| c.as_str() == f)));
        let free_lanes = LANE_KEYS.len().saturating_sub(covered.len() + blocked_count);
        let mut best = Best { key: (-1, -1, f64::NEG_INFINITY), lanes: vec![] };
        let mut used: Vec<(usize, usize)> = Vec::new(); // (lane, hero idx) in insertion order
        dfs(&options, 0, 0, 0, 0.0, &mut used, &mut best, free_lanes);
        let mut out = fixed;
        for (lane, hero_idx) in best.lanes {
            out.insert(auto[hero_idx].clone(), LANE_KEYS[lane].to_string());
        }
        out
    }

    /// Up to 2 feasible lanes for each unlocked flex pick on an incomplete board (assigned lane first).
    pub fn pick_flex_options(
        &self,
        picks: &[String],
        explicit: &IndexMap<String, String>,
        assigned: &IndexMap<String, String>,
        pool: Option<&IndexMap<String, LaneSet>>,
    ) -> IndexMap<String, Vec<String>> {
        let mut out = IndexMap::new();
        if picks.is_empty() || picks.len() >= LANE_KEYS.len() {
            return out;
        }
        let base_count = self.solve_flex_lanes_with(picks, explicit, pool, None, true).len();
        for hero in picks {
            if explicit.contains_key(hero) {
                continue;
            }
            let id = self.id(hero);
            let primary = &self.tables.lane_key[id];
            let pool_lanes = pool.and_then(|p| p.get(hero));
            let mut cands: Vec<(String, f64)> = Vec::new();
            for (li, lk) in LANE_KEYS.iter().enumerate() {
                if explicit.values().any(|l| l == lk) {
                    continue;
                }
                let in_pool = pool_lanes.is_some_and(|p| p.contains(*lk));
                if !(in_pool || *lk == primary || self.tables.established_flex[id][li]) {
                    continue;
                }
                let mut trial_explicit = explicit.clone();
                trial_explicit.insert(hero.clone(), (*lk).to_string());
                let covered = self.solve_flex_lanes_with(picks, &trial_explicit, pool, None, true).len();
                if covered >= base_count {
                    cands.push(((*lk).to_string(), f64::from(self.lane_prob(id, li))));
                }
            }
            if cands.len() >= 2 {
                let current = assigned.get(hero).map(String::as_str);
                cands.sort_by(|a, b| {
                    let a_cur = u8::from(Some(a.0.as_str()) == current);
                    let b_cur = u8::from(Some(b.0.as_str()) == current);
                    b_cur.cmp(&a_cur).then(b.1.total_cmp(&a.1))
                });
                let lanes: Vec<String> = cands.into_iter().take(2).map(|(l, _)| l).collect();
                out.insert(hero.clone(), lanes);
            }
        }
        out
    }

    /// Lane per pick of one team in a saved game, as the board shows it; keys are the names as saved.
    /// Empty slots and heroes that no longer exist are left out (`/draft/lanes`).
    pub fn saved_game_lanes(
        &self,
        picks: &[String],
        pick_lanes: &IndexMap<String, String>,
    ) -> IndexMap<String, String> {
        let mut names: IndexMap<String, String> = IndexMap::new();
        for raw in picks {
            if let Ok(resolved) = self.resolve_heroes(std::slice::from_ref(raw))
                && let Some(hero) = resolved.into_iter().next()
            {
                names.entry(hero).or_insert_with(|| raw.clone());
            }
        }
        let explicit: IndexMap<String, String> =
            names.iter().filter_map(|(hero, raw)| pick_lanes.get(raw).map(|l| (hero.clone(), l.clone()))).collect();
        let heroes: Vec<String> = names.keys().cloned().collect();
        let lanes = self.assign_pick_lanes(&heroes, &explicit, None);
        names
            .iter()
            .map(|(hero, raw)| {
                let lane = lanes.get(hero).filter(|l| !l.is_empty()).cloned();
                (raw.clone(), lane.unwrap_or_else(|| self.draft_primary_lane(hero).to_string()))
            })
            .collect()
    }

    /// Lane shown for each pick, following the pick order (must match `matchingHeroLane` in the UI).
    pub fn assign_pick_lanes(
        &self,
        picks: &[String],
        explicit: &IndexMap<String, String>,
        pool: Option<&IndexMap<String, LaneSet>>,
    ) -> IndexMap<String, String> {
        let mut lanes: IndexMap<String, String> =
            picks.iter().filter_map(|h| explicit.get(h).map(|l| (h.clone(), l.clone()))).collect();
        let mut placed: Vec<String> = lanes.keys().cloned().collect();
        let lane_set = |m: &IndexMap<String, String>| -> LaneSet { m.values().cloned().collect() };
        for hero in picks {
            if explicit.contains_key(hero) {
                continue;
            }
            let solved = self.solve_flex_lanes(&placed, explicit, pool);
            if lanes.len() != solved.len() || lane_set(&lanes) != lane_set(&solved) {
                lanes = solved;
            }
            placed.push(hero.clone());
            let options: Vec<String> = match pool.and_then(|p| p.get(hero)).filter(|p| !p.is_empty()) {
                Some(pl) => LANE_KEYS.iter().filter(|l| pl.contains(**l)).map(|l| l.to_string()).collect(),
                None => self.tables.flex_lanes[self.id(hero)].clone(),
            };
            let taken = lane_set(&lanes);
            if let Some(lane) = options.into_iter().find(|l| !taken.contains(l)) {
                lanes.insert(hero.clone(), lane);
            } else {
                let moved = self.solve_flex_lanes(&placed, explicit, pool);
                if moved.len() > lanes.len() {
                    lanes = moved;
                }
            }
        }
        picks.iter().filter_map(|h| lanes.get(h).map(|l| (h.clone(), l.clone()))).collect()
    }

    /// Lane keys a team can still fill, keeping unlocked Established Flex lanes feasible.
    pub(crate) fn needed_lanes(
        &self,
        picks: &[String],
        _pick_vec_row: Option<&[f32]>,
        explicit: &IndexMap<String, String>,
        pool: Option<&IndexMap<String, LaneSet>>,
    ) -> LaneSet {
        if picks.is_empty() {
            return all_lanes();
        }
        if picks.len() >= LANE_KEYS.len() {
            return LaneSet::new();
        }
        let base_count = self.solve_flex_lanes_with(picks, explicit, pool, None, true).len();
        let mut feasible = LaneSet::new();
        for lk in LANE_KEYS {
            if explicit.values().any(|l| l == lk) {
                continue;
            }
            let alt = self.solve_flex_lanes_with(picks, explicit, pool, Some(lk), true).len();
            if alt >= base_count {
                feasible.insert((*lk).to_string());
            }
        }
        if feasible.is_empty() {
            let covered: LaneSet = self.solve_flex_lanes(picks, explicit, pool).values().cloned().collect();
            return all_lanes().difference(&covered).cloned().collect();
        }
        feasible
    }

    /// Whether hero `h` fits `needed` under the unified 3-tier flex rules (shared by predict & forecasts).
    pub(crate) fn hero_fits_needed(
        &self,
        h: usize,
        prob: f32,
        needed: &LaneSet,
        is_pick: bool,
        pool_lanes_by_id: Option<&IndexMap<usize, LaneSet>>,
        supported_pick_flex: Option<&[bool]>,
    ) -> bool {
        if needed.is_empty() || needed.len() >= LANE_KEYS.len() {
            return true;
        }
        if is_pick && let Some(pl) = pool_lanes_by_id.and_then(|p| p.get(&h)) {
            return pl.iter().any(|l| needed.contains(l));
        }
        if needed.contains(&self.tables.lane_key[h]) {
            return true;
        }
        let mut needed_mask = 0u8;
        for l in needed {
            if let Some(i) = lane_index(l) {
                needed_mask |= 1 << i;
            }
        }
        if (0..LANE_KEYS.len()).any(|l| {
            (needed_mask & (1 << l)) != 0 && (self.tables.established_flex[h][l] || self.tables.situational_flex[h][l])
        }) {
            return true;
        }
        let score = f64::from(prob);
        supported_pick_flex.is_some_and(|s| s[h]) && score >= EMERGING_FLEX_MIN_PROB
    }

    /// Down-weight heroes outside `needed` while giving full weight to Established Flex; keeps total mass.
    pub(crate) fn apply_lane_filter(
        &self,
        probs: &[f32],
        needed: &LaneSet,
        pool_lanes_by_id: Option<&IndexMap<usize, LaneSet>>,
        supported_pick_flex: Option<&[bool]>,
    ) -> Vec<f32> {
        if needed.is_empty() || needed.len() >= LANE_KEYS.len() {
            return probs.to_vec();
        }
        let penalty = 0.05f32;
        let mut needed_mask = 0u8;
        for l in needed {
            if let Some(i) = lane_index(l) {
                needed_mask |= 1 << i;
            }
        }
        let mut weights: Vec<f32> = (0..self.n())
            .map(|h| {
                if needed.contains(&self.tables.lane_key[h])
                    || (0..LANE_KEYS.len()).any(|l| (needed_mask & (1 << l)) != 0 && self.tables.established_flex[h][l])
                {
                    return 1.0;
                }
                let situational = (0..LANE_KEYS.len())
                    .any(|l| (needed_mask & (1 << l)) != 0 && self.tables.situational_flex[h][l])
                    || (needed_mask != 0 && supported_pick_flex.is_some_and(|s| s[h]));
                if situational { EMERGING_FLEX_WEIGHT as f32 } else { penalty }
            })
            .collect();
        if let Some(pool) = pool_lanes_by_id {
            for (&h, lanes) in pool {
                weights[h] = if lanes.iter().any(|l| needed.contains(l)) { 1.0 } else { penalty };
            }
        }
        let mut filtered: Vec<f32> = probs.iter().zip(&weights).map(|(p, w)| p * w).collect();
        let total = np_sum(&filtered);
        if total > 0.0 {
            let psum = np_sum(probs);
            for f in &mut filtered {
                *f = *f / total * psum;
            }
        }
        filtered
    }

    /// At least `min_per_lane` candidates per lane when `top_k >= 25`, without evicting scarce lanes.
    pub(crate) fn ensure_lane_quota(&self, top: Vec<usize>, avail_sorted: &[usize], top_k: usize) -> Vec<usize> {
        let min_per_lane = 5;
        if top_k < min_per_lane * LANE_KEYS.len() {
            return top;
        }
        let mut selected: IndexSet<usize> = top.iter().copied().collect();
        let mut counts: IndexMap<String, usize> = LANE_KEYS.iter().map(|l| (l.to_string(), 0)).collect();
        for &i in &top {
            *counts.entry(self.tables.lane_key[i].clone()).or_insert(0) += 1;
        }
        let mut extras = Vec::new();
        for lk in LANE_KEYS {
            let mut need = min_per_lane as i64 - counts.get(lk).copied().unwrap_or(0) as i64;
            if need > 0 {
                for &c in avail_sorted {
                    if !selected.contains(&c) && self.tables.lane_key[c] == lk {
                        extras.push(c);
                        selected.insert(c);
                        *counts.entry(lk.to_string()).or_insert(0) += 1;
                        need -= 1;
                        if need <= 0 {
                            break;
                        }
                    }
                }
            }
        }
        if extras.is_empty() {
            return top;
        }
        let mut top = top;
        let mut to_evict = (top.len() + extras.len()).saturating_sub(top_k);
        if to_evict > 0 {
            let mut evicted = IndexSet::new();
            for pos in (0..top.len()).rev() {
                if to_evict == 0 {
                    break;
                }
                let lk = self.tables.lane_key[top[pos]].clone();
                if counts.get(&lk).copied().unwrap_or(0) > min_per_lane {
                    evicted.insert(pos);
                    *counts.entry(lk).or_insert(0) -= 1;
                    to_evict -= 1;
                }
            }
            top = top.into_iter().enumerate().filter(|(p, _)| !evicted.contains(p)).map(|(_, i)| i).collect();
        }
        let mut combined: Vec<usize> = top.iter().chain(&extras).copied().collect();
        if combined.len() > top_k {
            let overflow = combined.len() - top_k;
            if overflow < top.len() {
                top.truncate(top.len() - overflow);
            } else {
                top.clear();
            }
            combined = top.iter().chain(&extras).copied().collect();
        }
        combined.truncate(top_k);
        combined
    }

    /// The likeliest hero that fills a still-open lane.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn choose_next_pick(
        &self,
        team: &TeamDraft,
        sim_picks: &[String],
        rank: usize,
        probs: &[f32],
        win: &[f32],
        ap: &[f32],
        ep: &[f32],
        unavail: &[bool],
        explicit: &IndexMap<String, String>,
    ) -> HeroRecommendation {
        let (ban_scores, ban_triggers) = self.ban_unlocked_scores(&team.bans, unavail);
        let max_ban = max_f32(&ban_scores);
        let top_ban = if max_ban > 0.0 { Some(argmax(&ban_scores)) } else { None };
        let targeted = f64::from(max_ban) >= 30.0
            && sim_picks.is_empty()
            && team.opp_picks.is_empty()
            && top_ban.and_then(|i| ban_triggers.get(&i)).is_some_and(|t| t.len() >= 2);
        let blended: Vec<f32> = if targeted {
            let sharpened: Vec<f32> = ban_scores.iter().map(|&s| (s / max_ban).powf(2.5)).collect();
            let total = np_sum(&sharpened);
            probs.iter().zip(&sharpened).map(|(&p, &s)| 0.25f32 * p + 0.75f32 * (s / total)).collect()
        } else {
            probs.to_vec()
        };
        let needed = self.needed_lanes(sim_picks, Some(ap), explicit, None);
        let blended = self.apply_lane_filter(&blended, &needed, None, None);
        let order = argsort_desc(&blended);
        let first_avail = unavail.iter().position(|u| !u).unwrap_or(0);
        let mut chosen = if !unavail[order[0]] { order[0] } else { first_avail };
        for &c in &order {
            if unavail[c] || blended[c] <= 0.0 {
                break;
            }
            if self.hero_fits_needed(c, blended[c], &needed, true, None, None) {
                chosen = c;
                break;
            }
        }
        let (trig, reason) = self.pick_triggers(chosen, sim_picks, &team.opp_picks, &ban_triggers);
        self.build_rec(rank, chosen, &blended, win, ap, ep, trig, reason)
    }
}

struct Best {
    key: (i64, i64, f64),
    lanes: Vec<(usize, usize)>,
}

fn key_gt(a: (i64, i64, f64), b: (i64, i64, f64)) -> bool {
    (a.0, a.1) > (b.0, b.1) || ((a.0, a.1) == (b.0, b.1) && a.2 > b.2)
}

#[allow(clippy::too_many_arguments)]
fn dfs(
    options: &[Vec<(usize, f64, bool)>],
    idx: usize,
    count: i64,
    pool_count: i64,
    score: f64,
    used: &mut Vec<(usize, usize)>,
    best: &mut Best,
    free_lanes: usize,
) {
    if idx == options.len() {
        let key = (count, pool_count, score);
        if key_gt(key, best.key) {
            best.key = key;
            best.lanes = used.clone();
        }
        return;
    }
    if count + ((options.len() - idx) as i64) < best.key.0 {
        return;
    }
    let mut took_any = false;
    for &(lane, s, in_pool) in &options[idx] {
        if used.iter().any(|(l, _)| *l == lane) {
            continue;
        }
        took_any = true;
        used.push((lane, idx));
        dfs(options, idx + 1, count + 1, pool_count + i64::from(in_pool), score + s, used, best, free_lanes);
        used.pop();
    }
    if !took_any || options.len() > free_lanes {
        dfs(options, idx + 1, count, pool_count, score, used, best, free_lanes);
    }
}
