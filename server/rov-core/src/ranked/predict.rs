//! `RankedScorer.predict`: order-independent Ranked picks.

use super::scorer::{COUNTER_SCALE, PRO_COORD_HEROES, RankedScorer};
use super::tips::{build_matchup_tips, lane_marginals, sort_enemy_picks};
use super::types::{RankedPredictRequest, RankedPredictResponse, RankedRecommendation};
use super::{b2f, clip};
use crate::game_plan::facts::lookup_lane_matchup;
use crate::predictor::Predictor;
use crate::predictor::tables::LANE_KEYS;
use crate::pyfloat::{np_sum_f64, py_round};
use anyhow::{Result, anyhow, bail};
use indexmap::IndexMap;

const COMFORT_BOOST: f64 = 0.15;

fn pct(x: f64) -> f64 {
    py_round(x * 100.0, 2) + 0.0
}
fn lane_of(key: &str) -> Result<usize> {
    LANE_KEYS.iter().position(|l| *l == key).ok_or_else(|| anyhow!("Unknown lane: '{key}'"))
}

/// First index of the maximum (`np.argmax`).
fn argmax(v: impl Iterator<Item = f64>) -> usize {
    let mut best = (0, f64::NEG_INFINITY);
    for (i, x) in v.enumerate() {
        if x > best.1 || i == 0 {
            best = (i, x);
        }
    }
    best.0
}

struct Matchups {
    total: Vec<f64>,
    evidence: Vec<f64>,
    games: Vec<f64>,
    k: usize,
}

impl RankedScorer {
    fn lanes(&self, p: &Predictor, h: usize, l: usize) -> f32 {
        p.lane_prob(h, l)
    }

    fn hero_ids(&self, p: &Predictor, heroes: &[String]) -> Result<Vec<usize>> {
        let mut ids: Vec<usize> = p.resolve_heroes(heroes)?.iter().map(|h| p.id(h)).collect();
        ids.sort_unstable();
        if ids.windows(2).any(|w| w[0] == w[1]) {
            bail!("Each Ranked hero list must contain distinct heroes");
        }
        Ok(ids)
    }

    fn resolve_locked_lanes(
        &self,
        p: &Predictor,
        heroes: &[usize],
        lane_map: &IndexMap<String, String>,
    ) -> Result<IndexMap<usize, usize>> {
        if lane_map.is_empty() || heroes.is_empty() {
            return Ok(IndexMap::new());
        }
        let keys: Vec<String> = lane_map.keys().cloned().collect();
        let mut resolved: IndexMap<usize, usize> = IndexMap::new();
        for (canonical, lane) in p.resolve_heroes(&keys)?.iter().zip(lane_map.values()) {
            resolved.insert(p.id(canonical), lane_of(lane)?);
        }
        Ok(heroes.iter().enumerate().filter_map(|(row, h)| resolved.get(h).map(|&l| (row, l))).collect())
    }

    fn marginals(&self, p: &Predictor, heroes: &[usize], locked: &IndexMap<usize, usize>) -> Vec<[f64; 5]> {
        let probs: Vec<[f32; 5]> = heroes.iter().map(|&h| std::array::from_fn(|l| self.lanes(p, h, l))).collect();
        lane_marginals(&probs, locked)
    }

    fn early_safety(&self, p: &Predictor, lane: usize, open: &[f64; 5], unavailable: &[bool]) -> Vec<f64> {
        let n = self.n;
        let mut plausible: Vec<f64> = (0..n)
            .map(|h| {
                let dot = (0..5).fold(0.0, |a, l| a + f64::from(self.lanes(p, h, l)) * open[l]);
                let mut x = dot * (0.035 + self.presence[h]);
                x *= f64::from(1.0f32 + 0.15f32 * self.lanes(p, h, lane));
                if matches!(LANE_KEYS[lane], "Mid" | "Dragon_Lane") {
                    x *= 1.0 + 0.15 * b2f(self.diver[h]);
                }
                if unavailable[h] { 0.0 } else { x }
            })
            .collect();
        let total = np_sum_f64(&plausible);
        if total <= 1e-8 {
            return vec![0.5; n];
        }
        let max = plausible.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        let scale: Vec<f64> = plausible.iter().map(|&x| (x / max).sqrt()).collect();
        for x in &mut plausible {
            *x /= total;
        }
        let weights = plausible;
        (0..n)
            .map(|b| {
                let (mut mean, mut bad) = (0.0f64, 0.0f64);
                let mut col: Vec<f64> = Vec::with_capacity(n);
                for a in 0..n {
                    let e = self.exposure[a * n + b];
                    mean += weights[a] * f64::from(e);
                    bad += weights[a] * b2f(e >= 0.5f32);
                    col.push(f64::from(e) * scale[a]);
                }
                col.sort_by(|x, y| y.total_cmp(x));
                let tail = col[..5].iter().fold(0.0, |s, x| s + x) / 5.0;
                let downside = 0.55 * tail + 0.30 * mean + 0.15 * bad;
                let raw = clip(0.90 - 0.50 * downside + 0.05 * b2f(self.peel[b]), 0.15, 0.96);
                let c = self.safety_confidence[b];
                c * raw + (1.0 - c) * 0.52
            })
            .collect()
    }

    fn enemy_matchups(&self, p: &Predictor, enemies: &[usize], marg: &[[f64; 5]], lane: usize) -> Matchups {
        let (n, k) = (self.n, enemies.len());
        let mut total = vec![0.0f64; n * k];
        let mut evidence = vec![0.0f64; n * k];
        let mut games = vec![0.0f64; n * k];
        for h in 0..n {
            for (c, &e) in enemies.iter().enumerate() {
                let pg = self.pair_games[h * n + e];
                let conf = pg / (pg + 25.0);
                let raw = p.counter[h * n + e] - 1.15f32 * p.counter[e * n + h].max(0.0);
                total[h * k + c] = f64::from(raw) * conf * (1.0 + marg[c][lane]);
            }
        }
        for (c, &e) in enemies.iter().enumerate() {
            let prob = marg[c][lane];
            if prob < 0.35 {
                continue;
            }
            for h in 0..n {
                if let Some((edge, g)) =
                    lookup_lane_matchup(&self.knowledge, LANE_KEYS[lane], &self.names[h], &self.names[e])
                    && g >= 5
                {
                    let g = g as f64;
                    evidence[h * k + c] = edge * (g / (g + 15.0)) * prob * 0.45;
                    games[h * k + c] = g;
                }
                if matches!(lane, 0 | 2 | 3)
                    && let Some(&(lv4, lv10, _, _)) =
                        self.matchups.margins.get(&(self.names[h].clone(), self.names[e].clone()))
                {
                    let pg = self.pair_games[h * n + e];
                    let low_pro = 1.0 - (pg / (pg + 25.0));
                    let mech = (((lv4 + lv10) / 2.0) / 100.0).clamp(-0.5, 0.5) * 0.03 * prob * low_pro * low_pro;
                    total[h * k + c] += mech;
                }
            }
        }
        for (t, s) in total.iter_mut().zip(&evidence) {
            *t += s;
        }
        Matchups { total, evidence, games, k }
    }

    /// `_top_related`: up to 3 masked ids with `score > threshold`, highest first (stable).
    fn top_related(
        scores: impl Fn(usize) -> f64,
        mask: impl Fn(usize) -> bool,
        n: usize,
        threshold: f64,
    ) -> Vec<usize> {
        let mut valid: Vec<usize> = (0..n).filter(|&i| mask(i) && scores(i) > threshold).collect();
        valid.sort_by(|&a, &b| scores(b).partial_cmp(&scores(a)).unwrap_or(std::cmp::Ordering::Equal));
        valid.truncate(3);
        valid
    }

    /// Model pick scores for the board, averaged over both sides; Rouie and Zip are lowered for solo queue.
    pub fn live_model_score(
        &self,
        p: &Predictor,
        ally: &[String],
        enemy: &[String],
        banned: &[String],
    ) -> Result<Vec<f32>> {
        let sorted = |v: &[String]| {
            let mut v = v.to_vec();
            v.sort();
            v
        };
        let (a, e, b) = (sorted(ally), sorted(enemy), sorted(banned));
        let phase = if a.len() + e.len() < 6 { 1 } else { 2 };
        let batch: Vec<_> = [false, true]
            .iter()
            .map(|&red| p.model_input(&a, &e, &b, &[], &[], true, red, phase, "GLOBAL", None, None, None))
            .collect();
        let rows = p.run_rows(&batch)?;
        let probs: Vec<f32> = rows[0].probs.iter().zip(&rows[1].probs).map(|(x, y)| (x + y) / 2.0).collect();
        let log_p: Vec<f32> = probs.iter().map(|&x| (x * 100.0f32).ln_1p()).collect();
        let max = f64::from(log_p.iter().copied().fold(f32::NEG_INFINITY, f32::max)).max(1e-6) as f32;
        let mut live: Vec<f32> = log_p.iter().map(|&x| (x / max).clamp(0.0, 1.0)).collect();
        for (i, name) in self.names.iter().enumerate() {
            if PRO_COORD_HEROES.contains(&name.as_str()) {
                live[i] = (live[i] - 0.18f32).max(0.0);
            }
        }
        Ok(live)
    }

    pub fn predict(&self, p: &Predictor, req: &RankedPredictRequest) -> Result<RankedPredictResponse> {
        let n = self.n;
        let enemy = self.hero_ids(p, &req.enemy_picks)?;
        let ally = self.hero_ids(p, &req.ally_picks)?;
        let excluded = self.hero_ids(p, &req.excluded_heroes)?;
        let pool = self.hero_ids(p, &req.pool_heroes)?;
        if enemy.iter().any(|e| ally.contains(e)) {
            bail!("A hero cannot be picked by both teams");
        }
        let lane = lane_of(&req.position)?;
        let in_pool: Vec<bool> = (0..n).map(|h| pool.contains(&h)).collect();
        let mut unavailable = vec![false; n];
        for &h in enemy.iter().chain(&ally).chain(&excluded) {
            unavailable[h] = true;
        }
        let lane_fit: Vec<f32> = (0..n).map(|h| self.lanes(p, h, lane)).collect();
        let only = req.pool_mode == "only";
        let candidates: Vec<usize> = (0..n)
            .filter(|&h| {
                (self.primary[h] == lane as i64
                    || p.tables.established_flex[h][lane]
                    || p.tables.situational_flex[h][lane]
                    || p.tables.supported_emerging_flex[h][lane]
                    || (in_pool[h] && only))
                    && !unavailable[h]
            })
            .collect();

        let locked_rows = self.resolve_locked_lanes(p, &enemy, &req.enemy_pick_lanes)?;
        let mut ally_names = p.resolve_heroes(&req.ally_picks)?;
        ally_names.sort();
        let enemy_names = p.resolve_heroes(&req.enemy_picks)?;
        let mut excluded_names = p.resolve_heroes(&req.excluded_heroes)?;
        excluded_names.sort();
        let lane_keys: Vec<String> = req.enemy_pick_lanes.keys().cloned().collect();
        let enemy_lanes: IndexMap<String, String> =
            p.resolve_heroes(&lane_keys)?.into_iter().zip(req.enemy_pick_lanes.values().cloned()).collect();
        let marg = self.marginals(p, &enemy, &locked_rows);
        let open: [f64; 5] = std::array::from_fn(|l| clip(1.0 - marg.iter().fold(0.0, |s, r| s + r[l]), 0.0, 1.0));
        let kw = enemy.len() as f64 / 5.0;
        let safety = if enemy.len() < 5 { self.early_safety(p, lane, &open, &unavailable) } else { vec![0.5; n] };
        let m = self.enemy_matchups(p, &enemy, &marg, lane);
        let k = m.k;
        let known: Vec<f64> = (0..n)
            .map(|h| if k == 0 { 0.0 } else { m.total[h * k..(h + 1) * k].iter().fold(0.0, |s, x| s + x) / k as f64 })
            .collect();
        let syn_row = |h: usize| -> Vec<f32> { ally.iter().map(|&a| p.synergy[h * n + a]).collect() };
        let syn_mean = |h: usize| -> f32 { syn_row(h).iter().fold(0.0f32, |s, x| s + x) / ally.len() as f32 };

        let (mut physical, mut magic) = (0.0f64, 0.0f64);
        for &a in &ally {
            physical += self.damage[a][0];
            magic += self.damage[a][1];
        }
        let two = ally.len() >= 2;
        let needs_magic = two && physical >= 1.3 && magic < 0.30;
        let needs_physical = two && magic >= 1.3 && physical < 0.30;
        let needs_frontline = two && !ally.iter().any(|&a| self.frontline[a]);
        let magic_fit: Vec<f64> = (0..n).map(|h| if needs_magic { 0.12 * self.damage[h][1] } else { 0.0 }).collect();
        let physical_fit: Vec<f64> =
            (0..n).map(|h| if needs_physical { 0.10 * self.damage[h][0] } else { 0.0 }).collect();
        let frontline_fit: Vec<f64> = (0..n)
            .map(|h| if needs_frontline && matches!(lane, 0 | 1 | 4) { 0.11 * b2f(self.frontline[h]) } else { 0.0 })
            .collect();
        let dive_remedy = enemy.iter().any(|&e| self.suppress[e])
            || (enemy.iter().any(|&e| self.diver[e])
                && enemy.iter().filter(|&&e| self.diver[e] || self.control[e]).count() >= 2);
        let anti_threat: Vec<f64> = (0..n)
            .map(|h| {
                if dive_remedy && matches!(lane, 2 | 3) {
                    0.08 * b2f(self.escape[h]) + 0.025 * b2f(self.control[h])
                } else {
                    0.0
                }
            })
            .collect();
        let phys_threat = lane == 3 && !enemy.is_empty() && enemy.iter().any(|&e| self.phys_burst_threat[e]);
        let tank_count = ally.iter().filter(|&&a| self.tank[a]).count();
        let comfort_on = req.pool_mode != "off";
        let combo_coef = 0.12 * (ally.len() as f64 / 4.0);

        let live = self.live_model_score(p, &ally_names, &enemy_names, &excluded_names)?;
        let score: Vec<f64> = (0..n)
            .map(|h| {
                let verified = if k == 0 {
                    0.0
                } else {
                    (0..k)
                        .map(|c| {
                            let i = h * k + c;
                            if m.total[i] > 0.045 && m.evidence[i] > 0.0 && m.games[i] >= 15.0 {
                                m.total[i]
                            } else {
                                0.0
                            }
                        })
                        .fold(f64::NEG_INFINITY, f64::max)
                };
                let combo = if ally.is_empty() {
                    0.0
                } else {
                    let s = (syn_mean(h) / COUNTER_SCALE as f32).clamp(-1.0, 1.0);
                    f64::from(combo_coef as f32 * s)
                };
                let lane_norm = (lane_fit[h] / 0.50f32).clamp(0.0, 1.0);
                let base = (0.54 - 0.14 * kw) * self.meta[h]
                    + 0.28 * (1.0 - kw) * safety[h]
                    + 0.64 * kw * (0.5 + 0.5 * (known[h] / COUNTER_SCALE).tanh())
                    + f64::from(0.11f32 * lane_norm)
                    + 0.05 * b2f(self.primary[h] == lane as i64)
                    + combo
                    + magic_fit[h]
                    + physical_fit[h]
                    + frontline_fit[h]
                    + anti_threat[h]
                    + if phys_threat { 0.03 * b2f(self.phys_immune[h]) } else { 0.0 }
                    + 0.025 * (verified / COUNTER_SCALE).tanh()
                    - if tank_count >= 2 { 0.045 * b2f(self.tank[h]) } else { 0.0 };
                let comfort = if comfort_on { COMFORT_BOOST * b2f(in_pool[h]) } else { 0.0 };
                let low = clip(1.0 - self.picks[h] / 120.0, 0.0, 1.0);
                let w = if self.is_recent_window[h] { 0.15 + 0.25 * low } else { 0.12 + 0.10 * low };
                let scale = if self.primary[h] == lane as i64 { 1.0f32 } else { 0.55f32 + 0.35f32 * lane_norm };
                let component = 0.75f32 * (live[h] * scale) + 0.25f32 * lane_norm;
                (1.0 - w) * base + w * f64::from(component) + comfort
            })
            .collect();
        let mut order = candidates;
        order.sort_by(|&a, &b| score[b].partial_cmp(&score[a]).unwrap_or(std::cmp::Ordering::Equal));
        if only && !pool.is_empty() {
            let (pref, rest): (Vec<usize>, Vec<usize>) = order.iter().partition(|&&h| in_pool[h]);
            order = pref.into_iter().chain(rest).collect();
        }

        let explicit_locked: Vec<usize> = locked_rows.values().copied().collect();
        let mut eff_open = open;
        for &l in &explicit_locked {
            eff_open[l] = 0.0;
        }
        let lane_dot = |h: usize, o: &[f64; 5]| (0..5).fold(0.0, |a, l| a + f64::from(self.lanes(p, h, l)) * o[l]);
        let opp_meta: Vec<bool> =
            (0..n).map(|h| !unavailable[h] && self.meta_matchup_mask[h] && lane_dot(h, &eff_open) >= 0.15).collect();
        let ally_locked = self.resolve_locked_lanes(p, &ally, &req.ally_pick_lanes)?;
        let ally_marg = self.marginals(p, &ally, &ally_locked);
        let mut ally_open: [f64; 5] =
            std::array::from_fn(|l| clip(1.0 - ally_marg.iter().fold(0.0, |s, r| s + r[l]), 0.0, 1.0));
        ally_open[lane] = 0.0;
        for &l in ally_locked.values() {
            ally_open[l] = 0.0;
        }
        let ally_meta: Vec<bool> =
            (0..n).map(|h| !unavailable[h] && self.meta_matchup_mask[h] && lane_dot(h, &ally_open) >= 0.15).collect();
        let enemy_board: Vec<bool> = (0..n).map(|h| enemy.contains(&h)).collect();
        let ally_board: Vec<bool> = (0..n).map(|h| ally.contains(&h)).collect();
        let sorted_enemy = sort_enemy_picks(&enemy_names, &enemy_lanes);

        let mut recommendations = Vec::new();
        for (rank0, &idx) in order.iter().take(req.top_k).enumerate() {
            let adv_row = |j: usize| self.adv[idx * n + j];
            let adv_col = |j: usize| self.adv[j * n + idx];
            let syn = |j: usize| f64::from(p.synergy[idx * n + j]);
            let thr32 = f64::from(0.02f32);
            let mut strong = Self::top_related(adv_row, |j| enemy_board[j] && j != idx, n, 0.02);
            let strong_on = !strong.is_empty();
            if strong.is_empty() && enemy.len() < 5 {
                strong = Self::top_related(adv_row, |j| opp_meta[j] && j != idx, n, 0.02);
            }
            let mut watch = Self::top_related(adv_col, |j| enemy_board[j] && j != idx, n, 0.02);
            let watch_on = !watch.is_empty();
            if watch.is_empty() && enemy.len() < 5 {
                watch = Self::top_related(adv_col, |j| opp_meta[j] && j != idx, n, 0.02);
            }
            let mut synergy_ids = Self::top_related(syn, |j| ally_board[j] && j != idx, n, thr32);
            let syn_on = !synergy_ids.is_empty();
            if synergy_ids.is_empty() && ally.len() < 4 {
                synergy_ids = Self::top_related(syn, |j| ally_meta[j] && j != idx, n, thr32);
            }
            let default = if enemy.len() < 5 && safety[idx] >= 0.68 && known[idx] >= -0.035 {
                "safe_first"
            } else {
                "fits_position"
            };
            let mut reasons: Vec<(f64, &str, Vec<String>)> = vec![
                (0.022, default, vec![]),
                (if in_pool[idx] && comfort_on { 0.032 } else { 0.0 }, "comfort_pool", vec![]),
                (magic_fit[idx], "comp_magic", vec![]),
                (physical_fit[idx], "comp_physical", vec![]),
                (frontline_fit[idx], "comp_frontline", vec![]),
                (anti_threat[idx], "anti_threat", vec![]),
            ];
            if k > 0 {
                let row = &m.total[idx * k..(idx + 1) * k];
                let best = argmax(row.iter().copied());
                let edge = row[best];
                let same_lane = marg[best][lane] >= 0.5;
                if same_lane && m.evidence[idx * k + best] > 0.0 && m.games[idx * k + best] >= 15.0 && edge > 0.045 {
                    let w = 0.18 * (edge / COUNTER_SCALE).tanh();
                    reasons.push((w, "survives_lane", vec![self.names[enemy[best]].clone()]));
                }
                let strongest = |pool: Vec<usize>| -> Option<usize> {
                    let mut best: Option<usize> = None;
                    for e in pool {
                        if best.is_none_or(|b| self.presence[e] > self.presence[b]) {
                            best = Some(e);
                        }
                    }
                    best
                };
                if self.phys_immune[idx]
                    && let Some(t) = strongest(enemy.iter().copied().filter(|&e| self.phys_burst_threat[e]).collect())
                {
                    reasons.push((0.11, "anti_phys_burst", vec![self.names[t].clone()]));
                }
                if lane == 4
                    && self.cc_shield_or_cleanse[idx]
                    && let Some(t) = strongest(enemy.iter().copied().filter(|&e| self.hook_or_heavy_cc[e]).collect())
                {
                    reasons.push((0.095, "anti_cc", vec![self.names[t].clone()]));
                }
            }
            if !ally.is_empty() {
                let row = syn_row(idx);
                let best = argmax(row.iter().map(|&x| f64::from(x)));
                let best_syn = f64::from(row[best]);
                if best_syn > 0.025 {
                    let w = 0.14 * clip(best_syn / COUNTER_SCALE, 0.0, 1.0);
                    reasons.push((w, "combo_ally", vec![self.names[ally[best]].clone()]));
                }
            }
            let mut pick = 0;
            for (i, r) in reasons.iter().enumerate() {
                if r.0 > reasons[pick].0 {
                    pick = i;
                }
            }
            let (_, code, related) = reasons.swap_remove(pick);
            let (power_curve, counter_items, enemy_matchups, team_power_curve) =
                build_matchup_tips(&self.names[idx], &req.position, &sorted_enemy, &enemy_lanes, &self.matchups);
            let names = |ids: &[usize]| ids.iter().map(|&i| self.names[i].clone()).collect::<Vec<_>>();
            let lane_strong: Vec<usize> =
                strong.iter().copied().filter(|&i| f64::from(self.lanes(p, i, lane)) >= 0.30).collect();
            recommendations.push(RankedRecommendation {
                rank: rank0 + 1,
                hero_name: self.names[idx].clone(),
                score: pct(clip(score[idx], 0.0, 1.0)),
                early_safety_pct: pct(safety[idx]),
                matchup_delta_pct: pct(known[idx]),
                synergy_delta_pct: if ally.is_empty() { 0.0 } else { pct(f64::from(syn_mean(idx))) },
                in_pool: in_pool[idx],
                is_flex_pick: self.primary[idx] != lane as i64,
                reason_code: code.to_string(),
                reason_heroes: related,
                strong_against: names(&strong),
                lane_strong_against: names(&lane_strong),
                watch_out: names(&watch),
                synergizes_with: names(&synergy_ids),
                strong_against_on_board: strong_on,
                watch_out_on_board: watch_on,
                synergizes_with_on_board: syn_on,
                has_pro_matchup_tips: power_curve.is_some() || !counter_items.is_empty(),
                power_curve,
                counter_items,
                enemy_matchups,
                team_power_curve,
            });
        }
        Ok(RankedPredictResponse {
            position: req.position.clone(),
            enemy_count: enemy.len(),
            ally_count: ally.len(),
            open_enemy_lanes: (0..5)
                .filter(|&l| open[l] >= 0.15 && !explicit_locked.contains(&l))
                .map(|l| LANE_KEYS[l].to_string())
                .collect(),
            needs_magic_damage: needs_magic,
            needs_physical_damage: needs_physical,
            needs_frontline,
            recommendations,
        })
    }
}
