//! Rules-based draft coaching from the hero catalog and the served draft graph
//!.

use super::facts::{DAMAGE_TYPES, HeroFacts, lookup_lane_matchup};
use super::macro_calls::{build_early_macro, build_mid_late_macro};
use super::text::text;
use super::types::{
    GamePlanAlert, GamePlanCombo, GamePlanItemTip, GamePlanLane, GamePlanRequest, GamePlanResponse, GamePlanTempo,
};
use crate::matchup_reasons::explain_game_plan_lane;
use crate::predictor::Predictor;
use crate::predictor::tables::LANE_KEYS;
use crate::pyfloat::py_sum;
use crate::ranked::tips::MatchupIndex;
use anyhow::{Context, Result, bail};
use indexmap::IndexMap;
use serde_json::Value;
use std::collections::HashSet;

pub const EDGE_THRESHOLD: f64 = 0.035;
const LANE_MATCHUP_PRIOR: f64 = 12.0;
const MIN_ITEM_TIP_SWING: f64 = 25.0;

fn combinations(v: &[String]) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for i in 0..v.len() {
        for j in i + 1..v.len() {
            out.push((v[i].clone(), v[j].clone()));
        }
    }
    out
}

fn sorted(v: &[String]) -> Vec<String> {
    let mut v = v.to_vec();
    v.sort();
    v
}

fn centered_phase_delta(entry: &Value, key: &str) -> Option<f64> {
    let e = entry.get("early_wr")?.as_f64()?;
    let m = entry.get("mid_wr")?.as_f64()?;
    let l = entry.get("late_wr")?.as_f64()?;
    let cur = entry.get(key)?.as_f64()?;
    Some(cur - (e + m + l) / 3.0)
}

fn duo_tempo_delta(duo: Option<&Value>, picks: &[String], key: &str) -> f64 {
    let deltas: Vec<f64> = combinations(&sorted(picks))
        .iter()
        .filter_map(|(a, b)| centered_phase_delta(duo?.get(format!("{a}|{b}"))?, key))
        .collect();
    if deltas.is_empty() { 0.0 } else { py_sum(deltas.iter().copied()) / deltas.len() as f64 }
}

fn count(team: &[&HeroFacts], f: impl Fn(&HeroFacts) -> bool) -> i64 {
    team.iter().filter(|h| f(h)).count() as i64
}

pub fn archetype(team: &[&HeroFacts]) -> &'static str {
    let qualifies = count(team, |h| h.team_healer) > 0 || count(team, |h| h.heal) >= 2;
    let sustain = if qualifies {
        3 * count(team, |h| h.team_healer) + count(team, |h| h.heal && !h.team_healer) + count(team, |h| h.shield)
    } else {
        0
    };
    let scores = [
        ("wombo_combo", count(team, |h| h.engage) + count(team, |h| h.control && !h.suppress)),
        ("dive_mobility", 2 * count(team, |h| h.diver)),
        ("poke_siege", 2 * count(team, |h| h.poke)),
        ("hyper_sustain", sustain),
    ];
    let mut best = scores[0];
    for s in &scores[1..] {
        if s.1 > best.1 {
            best = *s;
        }
    }
    if best.1 >= 4 { best.0 } else { "balanced" }
}

fn power_spike_of<'a>(knowledge: &'a Value, hero: &str) -> &'a str {
    knowledge
        .get("hero_macro_profiles")
        .and_then(|p| p.get(hero))
        .and_then(|p| p.get("power_spike"))
        .and_then(Value::as_str)
        .unwrap_or("")
}

fn spike_tempo(team: &[String], knowledge: &Value) -> [f64; 3] {
    let mut t = [0.0f64; 3];
    for h in team {
        let s = match power_spike_of(knowledge, h) {
            "lv2" => [1.4, 0.3, -0.7],
            "lv4" => [0.7, 0.8, 0.0],
            "1_item" => [-0.2, 1.0, 0.5],
            "2_items" => [-1.1, 0.0, 1.6],
            _ => [0.0, 0.5, 0.0],
        };
        for i in 0..3 {
            t[i] += s[i];
        }
    }
    t
}

fn combat_stage_margins(allies: &[String], enemies: &[String], matchups: Option<&MatchupIndex>) -> [f64; 3] {
    let Some(idx) = matchups else { return [0.0; 3] };
    let mut sum = [0.0f64; 3];
    let mut n = 0.0f64;
    for a in allies {
        for e in enemies {
            if let Some(&(lv4, lv10, lv15, _)) = idx.margins.get(&(a.clone(), e.clone())) {
                sum[0] += lv4;
                sum[1] += lv10;
                sum[2] += lv15;
                n += 1.0;
            }
        }
    }
    if n == 0.0 {
        return [0.0; 3];
    }
    [(sum[0] / n / 15.0).clamp(-2.5, 2.5), (sum[1] / n / 15.0).clamp(-2.5, 2.5), (sum[2] / n / 15.0).clamp(-2.5, 2.5)]
}

fn initiator_rank(f: &HeroFacts, lane: Option<&str>) -> (u8, u8) {
    let lane_prio = match lane {
        Some("Roam") => 4,
        Some("DS_Lane") => 3,
        Some("Jungle") => 2,
        Some("Mid") => 1,
        _ => 0,
    };
    (u8::from(f.engage), lane_prio)
}

fn combo(
    a: &str,
    b: &str,
    facts: &IndexMap<String, HeroFacts>,
    lanes_by_hero: &IndexMap<String, String>,
) -> GamePlanCombo {
    let (x, y) = (&facts[a], &facts[b]);
    let mk =
        |p: &str, q: &str, kind: &str| GamePlanCombo { heroes: (p.into(), q.into()), kind: kind.into(), note: None };
    if x.control && y.control {
        let ra = initiator_rank(x, lanes_by_hero.get(a).map(String::as_str));
        let rb = initiator_rank(y, lanes_by_hero.get(b).map(String::as_str));
        if rb > ra { mk(b, a, "chain_control") } else { mk(a, b, "chain_control") }
    } else if x.carry && (y.heal || y.shield || y.control) {
        mk(b, a, "protect_carry")
    } else if y.carry && (x.heal || x.shield || x.control) {
        mk(a, b, "protect_carry")
    } else if x.engage || y.engage {
        if x.engage { mk(a, b, "follow_up") } else { mk(b, a, "follow_up") }
    } else {
        mk(a, b, "coordinate")
    }
}

fn collect_item_tips(allies: &[String], enemies: &[String], matchups: Option<&MatchupIndex>) -> Vec<GamePlanItemTip> {
    let Some(idx) = matchups else { return vec![] };
    let mut cands: Vec<(f64, GamePlanItemTip)> = Vec::new();
    for a in allies {
        for e in enemies {
            if let Some((swing, item, reason)) = idx.flips.get(&(a.clone(), e.clone()))
                && *swing >= MIN_ITEM_TIP_SWING
            {
                cands.push((
                    *swing,
                    GamePlanItemTip {
                        hero: a.clone(),
                        opponent: e.clone(),
                        item: item.clone(),
                        reason: reason.clone(),
                    },
                ));
            }
        }
    }
    cands.sort_by(|x, y| {
        y.0.total_cmp(&x.0).then_with(|| x.1.hero.cmp(&y.1.hero)).then_with(|| x.1.opponent.cmp(&y.1.opponent))
    });
    let mut seen: HashSet<(String, String)> = HashSet::new();
    let mut out = Vec::new();
    for (_, tip) in cands {
        if seen.insert((tip.hero.clone(), tip.item.clone())) {
            out.push(tip);
            if out.len() >= 3 {
                break;
            }
        }
    }
    out
}

fn pick_spike_names(team: &[String], knowledge: &Value, spikes: &[&str]) -> Vec<String> {
    let mut out: Vec<String> =
        team.iter().filter(|h| spikes.contains(&power_spike_of(knowledge, h))).cloned().collect();
    out.sort();
    out.truncate(2);
    out
}

/// All `permutations(items, k)` in itertools order.
fn permutations<T: Clone>(items: &[T], k: usize) -> Vec<Vec<T>> {
    fn go<T: Clone>(items: &[T], k: usize, used: &mut Vec<bool>, cur: &mut Vec<T>, out: &mut Vec<Vec<T>>) {
        if cur.len() == k {
            out.push(cur.clone());
            return;
        }
        for i in 0..items.len() {
            if !used[i] {
                used[i] = true;
                cur.push(items[i].clone());
                go(items, k, used, cur, out);
                cur.pop();
                used[i] = false;
            }
        }
    }
    let mut out = Vec::new();
    if k <= items.len() {
        go(items, k, &mut vec![false; items.len()], &mut Vec::new(), &mut out);
    }
    out
}

fn lanes_for(
    picks: &[String],
    assignments: &IndexMap<String, String>,
    p: &Predictor,
) -> Result<IndexMap<String, String>> {
    let mut lanes: IndexMap<String, String> = IndexMap::new();
    let mut explicit: IndexMap<String, Vec<String>> = IndexMap::new();
    let mut primary: IndexMap<String, Vec<String>> = IndexMap::new();
    let ordered = sorted(picks);
    for hero in &ordered {
        match assignments.get(hero) {
            Some(l) => explicit.entry(l.clone()).or_default().push(hero.clone()),
            None => primary.entry(p.draft_primary_lane(hero).to_string()).or_default().push(hero.clone()),
        }
    }
    for lane in LANE_KEYS {
        let c = explicit.get(lane).or_else(|| primary.get(lane));
        if let Some(c) = c
            && c.len() == 1
        {
            lanes.insert(lane.to_string(), c[0].clone());
        }
    }
    let assigned: Vec<&String> = lanes.values().collect();
    let remaining: Vec<String> =
        ordered.iter().filter(|h| !assignments.contains_key(*h) && !assigned.contains(h)).cloned().collect();
    if !remaining.is_empty() {
        let open: Vec<&str> =
            LANE_KEYS.iter().copied().filter(|l| !lanes.contains_key(*l) && !explicit.contains_key(*l)).collect();
        let score = |h: &str, l: &str| {
            (f64::from(p.lane_prob(p.id(h), crate::predictor::tables::lane_index(l).unwrap_or(0)))).max(1e-6).ln()
        };
        let mut best: Option<(f64, Vec<&str>)> = None;
        for order in permutations(&open, remaining.len()) {
            let s = py_sum(remaining.iter().zip(&order).map(|(h, l)| score(h, l)));
            if best.as_ref().is_none_or(|b| s > b.0) {
                best = Some((s, order));
            }
        }
        let (_, best) = best.context("max() arg is an empty sequence")?;
        for (l, h) in best.iter().zip(&remaining) {
            lanes.insert(l.to_string(), h.clone());
        }
    }
    Ok(lanes)
}

fn threats(enemies: &[String], facts: &IndexMap<String, HeroFacts>) -> Vec<GamePlanAlert> {
    let mut alerts = Vec::new();
    let pick =
        |f: &dyn Fn(&HeroFacts) -> bool| -> Vec<String> { enemies.iter().filter(|n| f(&facts[*n])).cloned().collect() };
    for (kind, names) in [
        ("anti_heal", pick(&|h| h.heal)),
        ("suppress", pick(&|h| h.suppress)),
        ("cleanse", pick(&|h| h.control && !h.suppress)),
    ] {
        if !names.is_empty() {
            alerts.push(GamePlanAlert { kind: kind.into(), heroes: names });
        }
    }
    let damage: Vec<f64> =
        (0..DAMAGE_TYPES.len()).map(|i| py_sum(enemies.iter().map(|n| facts[n].damage[i]))).collect();
    let total = py_sum(damage.iter().copied());
    for (i, kind) in ["physical_defense", "magic_defense"].iter().enumerate() {
        if total != 0.0 && damage[i] / total > 0.7 {
            alerts.push(GamePlanAlert { kind: kind.to_string(), heroes: vec![] });
        }
    }
    alerts
}

/// `build_game_plan`. Errors map to the route's 422 ("Invalid hero or lane in the finalized draft").
pub fn build_game_plan(
    req: &GamePlanRequest,
    p: &Predictor,
    facts: &IndexMap<String, HeroFacts>,
    knowledge: &Value,
    matchups: Option<&MatchupIndex>,
) -> Result<GamePlanResponse> {
    let blue = p.resolve_heroes(&req.blue_picks)?;
    let red = p.resolve_heroes(&req.red_picks)?;
    let all: Vec<String> = blue.iter().chain(&red).cloned().collect();
    let mut uniq = all.clone();
    uniq.sort();
    uniq.dedup();
    if uniq.len() != 10 {
        bail!("A game plan requires ten distinct picked heroes");
    }
    let bans: Vec<String> = req.blue_bans.iter().chain(&req.red_bans).cloned().collect();
    p.resolve_heroes(&bans)?;
    let mut assignments: IndexMap<String, String> = IndexMap::new();
    for (name, lane) in &req.pick_lanes {
        let resolved = p.resolve_heroes(std::slice::from_ref(name))?.into_iter().next().context("empty hero name")?;
        if !all.contains(&resolved) || assignments.get(&resolved).is_some_and(|l| l != lane) {
            bail!("Lane assignments must match picked heroes");
        }
        assignments.insert(resolved, lane.clone());
    }
    let (allies, enemies) = if req.perspective == "blue" { (&blue, &red) } else { (&red, &blue) };
    let team = |names: &[String]| -> Result<Vec<&HeroFacts>> {
        names.iter().map(|n| facts.get(n).with_context(|| format!("no facts for {n}"))).collect()
    };
    let (ally_facts, enemy_facts) = (team(allies)?, team(enemies)?);
    let (ally_style, enemy_style) = (archetype(&ally_facts), archetype(&enemy_facts));
    let curves = knowledge.get("hero_tempo_curves");
    let duo = knowledge.get("duo_tempo_curves");
    let (ally_spike, enemy_spike) = (spike_tempo(allies, knowledge), spike_tempo(enemies, knowledge));
    let combat_stage = combat_stage_margins(allies, enemies, matchups);
    let mut margins = [0.0f64; 3];
    for (i, key) in ["early_wr", "mid_wr", "late_wr"].iter().enumerate() {
        let centered_wr = |names: &[String]| {
            py_sum(
                names
                    .iter()
                    .map(|n| curves.and_then(|c| c.get(n)).and_then(|e| centered_phase_delta(e, key)).unwrap_or(0.0)),
            ) / 5.0
        };
        let (aw, ew) = (centered_wr(allies), centered_wr(enemies));
        let (ad, ed) = (duo_tempo_delta(duo, allies, key), duo_tempo_delta(duo, enemies, key));
        margins[i] = (ally_spike[i] - enemy_spike[i]) + combat_stage[i] + (aw - ew) * 10.0 + (ad - ed) * 5.0;
    }
    let phases = ["early", "mid", "late"];
    let tempo_rows = phases
        .iter()
        .zip(&margins)
        .map(|(ph, &m)| GamePlanTempo {
            phase: ph.to_string(),
            advantage: if m >= 1.5 {
                "ally"
            } else if m <= -1.5 {
                "enemy"
            } else {
                "even"
            }
            .into(),
        })
        .collect();
    let mut phase_index = 0;
    for i in 1..3 {
        if margins[i] > margins[phase_index] {
            phase_index = i;
        }
    }
    let lang = usize::from(req.lang == "en");
    let timing_key = if margins[phase_index] >= 1.5 { phases[phase_index] } else { "even" };
    let mut timing = text("timing", &[timing_key], lang);
    if timing_key == "early" {
        let keys = pick_spike_names(allies, knowledge, &["lv2", "lv4"]);
        if !keys.is_empty() {
            let names = keys.join(", ");
            timing = if lang == 1 {
                format!(
                    "Early tempo favors {names}. Push side waves, control river, and convert into early towers or objectives."
                )
            } else {
                format!("ต้นเกมได้เปรียบจาก {names} ดันครีปแล้วคุมแม่น้ำเพื่อเร่งเอาป้อมหรือออปเจกต์ก่อนอีกฝั่งตั้งตัว")
            };
        }
    } else if timing_key == "late" {
        let keys = pick_spike_names(allies, knowledge, &["2_items"]);
        if !keys.is_empty() {
            let names = keys.join(", ");
            timing = if lang == 1 {
                format!(
                    "Late scaling favors {names}. Defend towers, farm safely to core items, and avoid forced early fights."
                )
            } else {
                format!("เลทเกมได้เปรียบจาก {names} รักษาป้อมแล้วฟาร์มรอไอเทมหลัก เลี่ยงไฟต์เสี่ยงช่วงต้นเกม")
            };
        }
    } else if margins[2] <= -1.5 && margins[phase_index] < 1.5 {
        let enemy_late = pick_spike_names(enemies, knowledge, &["2_items"]);
        timing = if !enemy_late.is_empty() {
            let names = enemy_late.join(", ");
            if lang == 1 {
                format!(
                    "Enemy scales harder with {names}. Press waves and towers to close the game before their core items."
                )
            } else {
                format!("อีกฝั่งเก่งเลทเกมจาก {names} ใช้ครีปและแรงกดดันป้อมเร่งปิดเกมก่อนไอเทมครบ")
            }
        } else if lang == 1 {
            "The enemy is better set up to scale. Use waves and tower pressure to create openings before their core items.".into()
        } else {
            "อีกฝั่งน่าจะได้เปรียบเมื่อไอเทมครบ ใช้ครีปและพื้นที่รอบป้อมหาจังหวะก่อนถึงช่วงนั้น".into()
        };
    }

    let ally_lanes = lanes_for(allies, &assignments, p)?;
    let enemy_lanes = lanes_for(enemies, &assignments, p)?;
    let ally_lanes_by_hero: IndexMap<String, String> = ally_lanes.iter().map(|(l, h)| (h.clone(), l.clone())).collect();

    let mut playbooks: IndexMap<(String, String), &Value> = IndexMap::new();
    for entry in knowledge.get("comp_playbooks").and_then(Value::as_array).into_iter().flatten() {
        let pair: Vec<String> =
            entry["pair"].as_array().into_iter().flatten().filter_map(Value::as_str).map(String::from).collect();
        let mut key = pair.clone();
        key.sort();
        key.dedup();
        let k = (key.first().cloned().unwrap_or_default(), key.last().cloned().unwrap_or_default());
        playbooks.insert(k, entry);
    }
    let mut combos: Vec<(bool, f64, GamePlanCombo)> = Vec::new();
    for (a, b) in combinations(&sorted(allies)) {
        let (synergy, _) = p.draft_pair_edges(&a, &b);
        if let Some(pb) = playbooks.get(&(a.clone(), b.clone())) {
            let note = pb[if lang == 1 { "en" } else { "th" }].as_str().map(String::from);
            let kind = pb["kind"].as_str().unwrap_or_default().to_string();
            combos.push((true, synergy, GamePlanCombo { heroes: (a, b), kind, note }));
        } else {
            let c = combo(&a, &b, facts, &ally_lanes_by_hero);
            if synergy >= EDGE_THRESHOLD || c.kind != "coordinate" {
                combos.push((false, synergy, c));
            }
        }
    }
    let key = |c: &(bool, f64, GamePlanCombo)| (c.0, c.1 >= EDGE_THRESHOLD, c.2.kind != "coordinate");
    combos.sort_by(|x, y| key(y).cmp(&key(x)).then(y.1.partial_cmp(&x.1).unwrap_or(std::cmp::Ordering::Equal)));

    let mut lanes = Vec::new();
    for lane in LANE_KEYS {
        let (a, b) = (ally_lanes.get(lane).cloned(), enemy_lanes.get(lane).cloned());
        let mut edge = "unassigned";
        let mut reasons = Vec::new();
        if let (Some(a), Some(b)) = (&a, &b) {
            let (_, graph) = p.draft_pair_edges(a, b);
            let shrunk = lookup_lane_matchup(knowledge, lane, a, b)
                .map(|(wr, games)| wr * (games as f64 / (games as f64 + LANE_MATCHUP_PRIOR)));
            let mech = if matches!(lane, "DS_Lane" | "Mid" | "Dragon_Lane") {
                matchups
                    .and_then(|idx| idx.margins.get(&(a.clone(), b.clone())))
                    .map(|&(lv4, lv10, _, _)| ((lv4 + lv10) / 2.0 / 100.0).clamp(-0.15, 0.15))
            } else {
                None
            };
            let m = match (shrunk, mech) {
                (Some(s), Some(mc)) => 0.50 * s + 0.25 * graph + 0.25 * mc,
                (Some(s), None) => 0.60 * s + 0.40 * graph,
                (None, Some(mc)) => 0.55 * graph + 0.45 * mc,
                (None, None) => graph,
            };
            edge = if m >= EDGE_THRESHOLD {
                "strong"
            } else if m <= -EDGE_THRESHOLD {
                "weak"
            } else {
                "even"
            };
            reasons = explain_game_plan_lane(lane, a, b, edge, shrunk, matchups);
        }
        lanes.push(GamePlanLane { lane: lane.into(), ally: a, enemy: b, edge: edge.into(), reasons });
    }
    let early_macro = build_early_macro(&lanes, facts, knowledge, lang);
    let mid_late_macro = build_mid_late_macro(allies, enemies, &lanes, facts, &margins, knowledge, lang);
    let item_tips = collect_item_tips(allies, enemies, matchups);
    Ok(GamePlanResponse {
        perspective: req.perspective.clone(),
        tempo: tempo_rows,
        timing_advice: timing,
        ally_archetype: ally_style.into(),
        enemy_archetype: enemy_style.into(),
        teamfight_plan: format!("{} {}", text("teamfight", &[ally_style], lang), text("against", &[enemy_style], lang)),
        combos: combos.into_iter().take(2).map(|c| c.2).collect(),
        lanes,
        alerts: threats(enemies, facts),
        item_tips,
        early_macro,
        mid_late_macro,
    })
}
