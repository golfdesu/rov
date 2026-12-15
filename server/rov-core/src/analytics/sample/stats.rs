//! Statistics helpers and pick/duo/lane aggregation shared by the sample scrim views
//! (port of the helpers in `sample_analytics_core.py`).

use std::cmp::Ordering;
use std::collections::HashMap;

use indexmap::IndexMap;
use serde_json::{Map, Value, json};

unsafe extern "C" {
    /// The C library `erfc`, the same function CPython's `math.erfc` calls.
    safe fn erfc(x: f64) -> f64;
}

/// Python `max(a, b)`: keeps `a` unless `b` is strictly greater.
pub fn py_max(a: f64, b: f64) -> f64 {
    if b > a { b } else { a }
}

/// Python `min(a, b)`: keeps `a` unless `b` is strictly smaller.
pub fn py_min(a: f64, b: f64) -> f64 {
    if b < a { b } else { a }
}

pub fn clamp(v: f64, lo: f64, hi: f64) -> f64 {
    py_max(lo, py_min(hi, v))
}

/// Ascending float order for sort keys (Python compares -0.0 == 0.0).
pub fn fc(a: f64, b: f64) -> Ordering {
    a.partial_cmp(&b).unwrap_or(Ordering::Equal)
}

/// `v[key]` as f64 (ints included); a missing key or null reads as `default`.
pub fn num_or(v: &Value, key: &str, default: f64) -> f64 {
    v[key].as_f64().unwrap_or(default)
}

pub fn num(v: &Value, key: &str) -> f64 {
    num_or(v, key, 0.0)
}

pub fn wilson_ci_95(wins: i64, n: i64) -> Value {
    if n <= 0 {
        return Value::Null;
    }
    let z = 1.96;
    let nf = n as f64;
    let p = clamp(wins as f64 / nf, 0.0, 1.0);
    let denom = 1.0 + (z * z) / nf;
    let center = (p + (z * z) / (2.0 * nf)) / denom;
    let margin = (z * ((p * (1.0 - p)) / nf + (z * z) / (4.0 * nf * nf)).sqrt()) / denom;
    json!([py_max(0.0, (center - margin) * 100.0), py_min(100.0, (center + margin) * 100.0)])
}

pub fn normal_cdf(z: f64) -> f64 {
    0.5 * erfc(-z / 2f64.sqrt())
}

pub fn two_sided_p(z: f64) -> f64 {
    py_min(1.0, py_max(0.0, erfc(z.abs() / 2f64.sqrt())))
}

pub fn two_prop_z_test(w1: i64, n1: i64, w2: i64, n2: i64) -> Value {
    if n1 <= 0 || n2 <= 0 {
        return json!({
            "diffPct": 0.0, "zScore": 0.0, "pValue": 1.0, "significant95": false,
            "probGroup1BetterPct": 50.0, "probDominantPct": 50.0,
        });
    }
    let p1 = w1 as f64 / n1 as f64;
    let p2 = w2 as f64 / n2 as f64;
    let pooled = (w1 + w2) as f64 / (n1 + n2) as f64;
    let se = py_max(1e-12, pooled * (1.0 - pooled) * (1.0 / n1 as f64 + 1.0 / n2 as f64)).sqrt();
    let z = if pooled <= 0.0 || pooled >= 1.0 { 0.0 } else { (p1 - p2) / se };
    let p_value = two_sided_p(z);
    let prob = clamp(normal_cdf(z) * 100.0, 0.0, 100.0);
    json!({
        "diffPct": (p1 - p2) * 100.0,
        "zScore": z,
        "pValue": p_value,
        "significant95": n1 >= 5 && n2 >= 5 && p_value < 0.05,
        "probGroup1BetterPct": prob,
        "probDominantPct": py_max(prob, 100.0 - prob),
    })
}

pub fn series_win_prob(p_blue: f64, p_red: f64, best_of: i64, start_blue: bool) -> f64 {
    let target = if best_of == 5 { 3 } else { 4 };
    let b = clamp(p_blue, 0.05, 0.95);
    let r = clamp(p_red, 0.05, 0.95);
    let mut memo: HashMap<(i64, i64), f64> = HashMap::new();
    fn solve(w: i64, l: i64, t: i64, b: f64, r: f64, sb: bool, memo: &mut HashMap<(i64, i64), f64>) -> f64 {
        if w >= t {
            return 1.0;
        }
        if l >= t {
            return 0.0;
        }
        if let Some(v) = memo.get(&(w, l)) {
            return *v;
        }
        let idx = w + l;
        let is_blue = if sb { idx % 2 == 0 } else { idx % 2 == 1 };
        let p = if is_blue { b } else { r };
        let res = p * solve(w + 1, l, t, b, r, sb, memo) + (1.0 - p) * solve(w, l + 1, t, b, r, sb, memo);
        memo.insert((w, l), res);
        res
    }
    solve(0, 0, target, b, r, start_blue, &mut memo)
}

pub fn bt_synergy(p_a: f64, p_b: f64) -> f64 {
    let (a, b) = (clamp(p_a, 0.05, 0.95), clamp(p_b, 0.05, 0.95));
    let num = a * b;
    let den = num + (1.0 - a) * (1.0 - b);
    if den > 0.0 { num / den } else { 0.5 }
}

pub fn bt_counter(p_a: f64, p_b: f64) -> f64 {
    let (a, b) = (clamp(p_a, 0.05, 0.95), clamp(p_b, 0.05, 0.95));
    let num = a * (1.0 - b);
    let den = num + (1.0 - a) * b;
    if den > 0.0 { num / den } else { 0.5 }
}

/// Shannon entropy `-sum(p ln p)` over counts, accumulated in insertion order.
pub fn entropy<'a>(counts: impl IntoIterator<Item = &'a i64>, total: i64) -> f64 {
    let mut h = 0.0;
    if total > 0 {
        for c in counts {
            let p = *c as f64 / total as f64;
            if p > 0.0 {
                h -= p * p.ln();
            }
        }
    }
    h
}

/// (unique heroes, effective pool, evenness %).
pub fn pool_diversity(counts: &IndexMap<String, i64>, total: i64) -> (usize, f64, f64) {
    let h = entropy(counts.values(), total);
    let unique = counts.len();
    let eff = if unique > 0 { h.exp() } else { 0.0 };
    let even = if unique > 0 { clamp((eff / unique as f64) * 100.0, 0.0, 100.0) } else { 0.0 };
    (unique, eff, even)
}

/// Games / wins / losses counter (`decided` and `did_win` per game).
#[derive(Default, Clone)]
pub struct Wl {
    pub games: i64,
    pub wins: i64,
    pub losses: i64,
}

impl Wl {
    pub fn add(&mut self, decided: bool, won: bool) {
        self.games += 1;
        if decided {
            if won {
                self.wins += 1;
            } else {
                self.losses += 1;
            }
        }
    }

    pub fn decided(&self) -> i64 {
        self.wins + self.losses
    }

    /// `wins / decided * 100`, or None with no decided game.
    pub fn wr_pct(&self) -> Option<f64> {
        let d = self.decided();
        (d > 0).then(|| (self.wins as f64 / d as f64) * 100.0)
    }
}

#[derive(Default, Clone)]
pub struct PickCounts {
    pub wl: Wl,
    pub phase1: i64,
    pub phase2: i64,
    pub b1: i64,
    pub r5: i64,
}

impl PickCounts {
    pub fn record(&mut self, idx: usize, is_blue: bool, decided: bool, won: bool) {
        self.wl.add(decided, won);
        if idx < 3 {
            self.phase1 += 1;
        } else {
            self.phase2 += 1;
        }
        if is_blue && idx == 0 {
            self.b1 += 1;
        }
        if !is_blue && idx == 4 {
            self.r5 += 1;
        }
    }

    pub fn summarize(&self, prior: f64, k: i64) -> Map<String, Value> {
        let c = &self.wl;
        let decided = c.decided();
        let bay = (c.wins as f64 + k as f64 * prior) / (decided + k) as f64;
        let delta = if decided > 0 { (c.wins as f64 / decided as f64 - prior) * 100.0 } else { 0.0 };
        let v = json!({
            "games": c.games, "wins": c.wins, "losses": c.losses,
            "phase1Count": self.phase1, "phase2Count": self.phase2, "b1Count": self.b1, "r5Count": self.r5,
            "decided": decided, "bayesianWr": bay, "deltaVsTeamPct": delta, "bayesianDeltaPct": (bay - prior) * 100.0,
        });
        let Value::Object(m) = v else { unreachable!() };
        m
    }
}

#[derive(Default)]
pub struct RawHero {
    pub counts: PickCounts,
    pub lanes: IndexMap<String, PickCounts>,
}

pub fn summarize_hero_map(raw: &IndexMap<String, RawHero>, prior: f64, k: i64) -> Vec<Value> {
    raw.iter()
        .map(|(hero, h)| {
            let total = h.counts.wl.games;
            let lanes: Map<String, Value> =
                h.lanes.iter().map(|(l, c)| (l.clone(), Value::Object(c.summarize(prior, k)))).collect();
            let flex = h
                .lanes
                .values()
                .filter(|c| c.wl.games >= 2 || (total > 0 && c.wl.games as f64 / total as f64 >= 0.2))
                .count();
            let mut m = h.counts.summarize(prior, k);
            m.insert("hero".into(), json!(hero));
            m.insert("lanes".into(), Value::Object(lanes));
            m.insert("flexLaneCount".into(), json!(flex));
            Value::Object(m)
        })
        .collect()
}

/// Ordered pair of heroes plus their record.
pub type RawDuos = IndexMap<(String, String), Wl>;

/// Records every unordered pick pair of one team.
pub fn add_duos(raw: &mut RawDuos, picks: &[String], decided: bool, won: bool) {
    for i in 0..picks.len() {
        for j in i + 1..picks.len() {
            let (a, b) = if picks[i] < picks[j] { (&picks[i], &picks[j]) } else { (&picks[j], &picks[i]) };
            raw.entry((a.clone(), b.clone())).or_default().add(decided, won);
        }
    }
}

pub fn compute_duos(
    raw: &RawDuos,
    wr: &HashMap<String, f64>,
    games: &HashMap<String, i64>,
    total_comp: i64,
    fallback: f64,
    min_games: i64,
) -> Vec<Value> {
    let mut out = Vec::new();
    for ((a, b), d) in raw {
        let dec = d.decided();
        if d.games < min_games || dec <= 0 {
            continue;
        }
        let e = bt_synergy(*wr.get(a).unwrap_or(&fallback), *wr.get(b).unwrap_or(&fallback));
        let post = (d.wins as f64 + 10.0 * e) / (dec as f64 + 10.0);
        let lift = (post - e) * 100.0;
        let z = (d.wins as f64 - dec as f64 * e) / (dec as f64 * e * (1.0 - e) + 1.0).sqrt();
        let ga = *games.get(a).unwrap_or(&d.games);
        let gb = *games.get(b).unwrap_or(&d.games);
        let co = if total_comp > 0 { (d.games * total_comp) as f64 / (ga * gb).max(1) as f64 } else { 1.0 };
        out.push(json!({
            "a": a, "b": b, "games": d.games, "wins": d.wins, "losses": d.losses, "decided": dec,
            "expectedBtWr": e, "posteriorEbWr": post, "synergyLiftPct": lift, "zScore": z,
            "probSynergyPct": clamp(normal_cdf(z) * 100.0, 0.0, 100.0), "coPickLift": co,
        }));
    }
    out.sort_by(|x, y| {
        fc(num(y, "synergyLiftPct"), num(x, "synergyLiftPct"))
            .then(fc(num(y, "zScore"), num(x, "zScore")))
            .then(fc(num(y, "games"), num(x, "games")))
    });
    out
}

/// (lane, ally hero, enemy hero) plus the ally side's record.
pub type RawLanes = IndexMap<(String, String, String), Wl>;

/// Records ally-vs-enemy hero pairs that share a lane.
pub fn add_lane_pairs(
    raw: &mut RawLanes,
    lanes: &IndexMap<String, String>,
    ours: &[String],
    theirs: &[String],
    decided: bool,
    won: bool,
) {
    let mut enemy_by_lane: IndexMap<&str, Vec<&String>> = IndexMap::new();
    for eh in theirs {
        if let Some(l) = lanes.get(eh).filter(|l| !l.is_empty()) {
            enemy_by_lane.entry(l.as_str()).or_default().push(eh);
        }
    }
    for ah in ours {
        let Some(l) = lanes.get(ah).filter(|l| !l.is_empty()) else { continue };
        for eh in enemy_by_lane.get(l.as_str()).into_iter().flatten() {
            raw.entry((l.clone(), ah.clone(), (*eh).clone())).or_default().add(decided, won);
        }
    }
}

pub fn lane_matchups(
    raw: &RawLanes,
    ally_wr: &HashMap<String, f64>,
    enemy_wr: &HashMap<String, f64>,
    fallback_ally: f64,
    fallback_enemy: f64,
    k: i64,
) -> Vec<Value> {
    let mut out = Vec::new();
    for ((lane, ah, eh), m) in raw {
        let dec = m.decided();
        if dec < 2 {
            continue;
        }
        let e = bt_counter(*ally_wr.get(ah).unwrap_or(&fallback_ally), *enemy_wr.get(eh).unwrap_or(&fallback_enemy));
        let post = (m.wins as f64 + k as f64 * e) / (dec + k) as f64;
        let z = (m.wins as f64 - dec as f64 * e) / (dec as f64 * e * (1.0 - e) + 1.0).sqrt();
        out.push(json!({
            "lane": lane, "allyHero": ah, "enemyHero": eh, "games": m.games, "wins": m.wins, "losses": m.losses,
            "decided": dec, "expectedBtWr": e, "posteriorWr": post, "counterLiftPct": (post - e) * 100.0,
            "zScore": z, "probAdvantagePct": clamp(normal_cdf(z) * 100.0, 0.0, 100.0),
        }));
    }
    out
}

/// Ban counters for one hero: total, phase-1 and phase-2 bans.
#[derive(Default)]
pub struct BanCount {
    pub total: i64,
    pub p1: i64,
    pub p2: i64,
}

impl BanCount {
    pub fn add(&mut self, idx: usize) {
        self.total += 1;
        if idx < 2 {
            self.p1 += 1;
        } else {
            self.p2 += 1;
        }
    }
}

/// Ban rows sorted by total, descending (stable).
pub fn ban_rows(raw: &IndexMap<String, BanCount>) -> Vec<Value> {
    let mut rows: Vec<(&String, &BanCount)> = raw.iter().collect();
    rows.sort_by_key(|r| std::cmp::Reverse(r.1.total));
    rows.into_iter().map(|(h, b)| json!({"hero": h, "total": b.total, "p1": b.p1, "p2": b.p2})).collect()
}

/// Heroes with phase-1 (or phase-2) picks, by that count then Bayesian win rate, descending.
pub fn phase_top(list: &[Value], key: &str) -> Vec<Value> {
    let mut out: Vec<Value> = list.iter().filter(|h| num(h, key) > 0.0).cloned().collect();
    out.sort_by(|a, b| fc(num(b, key), num(a, key)).then(fc(num(b, "bayesianWr"), num(a, "bayesianWr"))));
    out
}
