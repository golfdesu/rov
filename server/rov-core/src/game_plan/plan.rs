//! Rules-based draft coaching from the hero catalog and the served draft graph
//! (port of `build_game_plan` in `src/backend/game_plan.py`).

use super::facts::{DAMAGE_TYPES, HeroFacts, lookup_lane_matchup};
use super::macro_calls::{build_early_macro, build_mid_late_macro};
use super::text::text;
use super::types::{GamePlanAlert, GamePlanCombo, GamePlanLane, GamePlanRequest, GamePlanResponse, GamePlanTempo};
use crate::predictor::Predictor;
use crate::predictor::tables::LANE_KEYS;
use anyhow::{Context, Result, bail};
use indexmap::IndexMap;
use serde_json::Value;

pub const EDGE_THRESHOLD: f64 = 0.02;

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

fn duo_tempo_delta(duo: Option<&Value>, picks: &[String], key: &str) -> f64 {
    let deltas: Vec<f64> = combinations(&sorted(picks))
        .iter()
        .filter_map(|(a, b)| duo?.get(format!("{a}|{b}"))?.get(key)?.as_f64())
        .map(|wr| wr - 0.5)
        .collect();
    if deltas.is_empty() { 0.0 } else { deltas.iter().fold(0.0, |s, d| s + d) / deltas.len() as f64 }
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

fn tempo(team: &[&HeroFacts]) -> [i64; 3] {
    let b = |x: bool| i64::from(x);
    let mut t = [0i64; 3];
    for h in team {
        t[0] += 2 * b(h.diver) + b(h.mobile) + b(h.control && !h.carry);
        t[1] += 2 * b(h.engage) + b(h.control) + b(h.poke);
        t[2] += 3 * b(h.carry) + b(h.shield) + b(h.heal) + b(h.damage[2] != 0.0);
    }
    t
}

fn combo(a: &str, b: &str, facts: &IndexMap<String, HeroFacts>) -> GamePlanCombo {
    let (x, y) = (&facts[a], &facts[b]);
    let mk =
        |p: &str, q: &str, kind: &str| GamePlanCombo { heroes: (p.into(), q.into()), kind: kind.into(), note: None };
    if x.control && y.control {
        mk(a, b, "chain_control")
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
            let s = remaining.iter().zip(&order).fold(0.0, |s, (h, l)| s + score(h, l));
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
        (0..DAMAGE_TYPES.len()).map(|i| enemies.iter().fold(0.0, |s, n| s + facts[n].damage[i])).collect();
    let total = damage.iter().fold(0.0, |s, d| s + d);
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
    let (ally_struct, enemy_struct) = (tempo(&ally_facts), tempo(&enemy_facts));
    let mut margins = [0.0f64; 3];
    for (i, key) in ["early_wr", "mid_wr", "late_wr"].iter().enumerate() {
        let wr = |names: &[String]| {
            names.iter().fold(0.0, |s, n| {
                s + curves.and_then(|c| c.get(n)).and_then(|c| c.get(*key)).and_then(Value::as_f64).unwrap_or(0.5)
            }) / 5.0
        };
        let (aw, ew) = (wr(allies), wr(enemies));
        let (ad, ed) = (duo_tempo_delta(duo, allies, key), duo_tempo_delta(duo, enemies, key));
        margins[i] = (ally_struct[i] - enemy_struct[i]) as f64 + (aw - ew) * 28.0 + (ad - ed) * 14.0;
    }
    let phases = ["early", "mid", "late"];
    let tempo_rows = phases
        .iter()
        .zip(&margins)
        .map(|(ph, &m)| GamePlanTempo {
            phase: ph.to_string(),
            advantage: if m >= 2.0 {
                "ally"
            } else if m <= -2.0 {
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
    let timing_key = if margins[phase_index] >= 2.0 { phases[phase_index] } else { "even" };
    let mut timing = text("timing", &[timing_key], lang);
    if margins[2] <= -2.0 && margins[phase_index] < 2.0 {
        timing = if lang == 1 {
            "The enemy is better set up to scale. Use waves and tower pressure to create openings before their core items."
        } else {
            "อีกฝั่งน่าจะได้เปรียบเมื่อไอเทมครบ ใช้ครีปและพื้นที่รอบป้อมหาจังหวะก่อนถึงช่วงนั้น"
        }
        .into();
    }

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
            let c = combo(&a, &b, facts);
            if synergy >= EDGE_THRESHOLD || c.kind != "coordinate" {
                combos.push((false, synergy, c));
            }
        }
    }
    let key = |c: &(bool, f64, GamePlanCombo)| (c.0, c.1 >= EDGE_THRESHOLD, c.2.kind != "coordinate");
    combos.sort_by(|x, y| key(y).cmp(&key(x)).then(y.1.partial_cmp(&x.1).unwrap_or(std::cmp::Ordering::Equal)));

    let ally_lanes = lanes_for(allies, &assignments, p)?;
    let enemy_lanes = lanes_for(enemies, &assignments, p)?;
    let mut lanes = Vec::new();
    for lane in LANE_KEYS {
        let (a, b) = (ally_lanes.get(lane).cloned(), enemy_lanes.get(lane).cloned());
        let mut edge = "unassigned";
        if let (Some(a), Some(b)) = (&a, &b) {
            let (_, graph) = p.draft_pair_edges(a, b);
            let m = match lookup_lane_matchup(knowledge, lane, a, b) {
                Some((wr, _)) => 0.65 * wr + 0.35 * graph,
                None => graph,
            };
            edge = if m >= EDGE_THRESHOLD {
                "strong"
            } else if m <= -EDGE_THRESHOLD {
                "weak"
            } else {
                "even"
            };
        }
        lanes.push(GamePlanLane { lane: lane.into(), ally: a, enemy: b, edge: edge.into() });
    }
    let early_macro = build_early_macro(&lanes, facts, knowledge, lang);
    let mid_late_macro = build_mid_late_macro(allies, enemies, &lanes, facts, &margins, knowledge, lang);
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
        early_macro,
        mid_late_macro,
    })
}
