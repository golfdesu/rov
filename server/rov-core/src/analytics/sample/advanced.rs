//! Advanced scrim metrics: lane pools, blind/counter picks, draft slots, flex heroes, trios, comp archetypes
//! (port of `sample_analytics_advanced.py`).

use std::collections::{HashMap, HashSet};

use indexmap::IndexMap;
use serde_json::{Value, json};

use super::stats::{Wl, clamp, entropy, fc, num, num_or};
use super::{CANONICAL_LANES, SLOT_DEFS, SampleGame};

pub struct Perspective<'a> {
    pub game: &'a SampleGame,
    pub is_blue: bool,
    pub decided: bool,
    pub did_win: bool,
    pub ours: &'a [String],
    pub theirs: &'a [String],
}

pub fn extract_perspectives<'a>(
    games: &[&'a SampleGame],
    focus_team: &str,
    opponent_filter: &str,
) -> Vec<Perspective<'a>> {
    let focus = focus_team.trim().to_lowercase();
    let opp_low = (opponent_filter != "ALL").then(|| opponent_filter.trim().to_lowercase());
    let mut out = Vec::new();
    for g in games {
        let decided = g.decided();
        let blue_won = g.blue_won();
        if focus.is_empty() {
            out.push(Perspective {
                game: g,
                is_blue: true,
                decided,
                did_win: blue_won,
                ours: &g.blue_picks,
                theirs: &g.red_picks,
            });
            out.push(Perspective {
                game: g,
                is_blue: false,
                decided,
                did_win: decided && !blue_won,
                ours: &g.red_picks,
                theirs: &g.blue_picks,
            });
            continue;
        }
        let (b, r) = (g.blue(), g.red());
        let is_blue = b.to_lowercase() == focus;
        let is_red = r.to_lowercase() == focus;
        if is_blue == is_red {
            continue;
        }
        let opp_key = (if is_blue { r } else { b }).to_lowercase();
        if opp_low.as_ref().is_some_and(|o| !o.is_empty() && *o != opp_key) {
            continue;
        }
        let team_id = if is_blue { g.blue_side_team.as_str() } else { g.red_team_id() };
        let (ours, theirs) = if is_blue { (&g.blue_picks, &g.red_picks) } else { (&g.red_picks, &g.blue_picks) };
        out.push(Perspective {
            game: g,
            is_blue,
            decided,
            did_win: decided && g.winner.as_deref() == Some(team_id),
            ours,
            theirs,
        });
    }
    out
}

fn classify_comp(picks: &[String], roles: &HashMap<String, String>) -> &'static str {
    let mut c: HashMap<&str, i64> = HashMap::new();
    for name in picks {
        if let Some(r) = roles.get(name)
            && matches!(r.as_str(), "Tank" | "Fighter" | "Assassin" | "Mage" | "Carry" | "Support")
        {
            *c.entry(r.as_str()).or_default() += 1;
        }
    }
    let n = |k: &str| *c.get(k).unwrap_or(&0);
    let (tank, fighter, assassin, mage, carry, support) =
        (n("Tank"), n("Fighter"), n("Assassin"), n("Mage"), n("Carry"), n("Support"));
    if assassin >= 2 || (assassin >= 1 && fighter >= 2 && tank == 0) {
        "dive_pick"
    } else if support >= 2 || (support >= 1 && tank >= 2) {
        "protect_utility"
    } else if carry >= 2 || (mage >= 2 && tank == 0) {
        "double_carry_poke"
    } else if tank + fighter >= 2 && carry >= 1 && mage >= 1 {
        "frontline_teamfight"
    } else {
        "balanced"
    }
}

fn slot_for_pick(is_blue: bool, idx: usize) -> &'static str {
    match (is_blue, idx) {
        (true, 0) => "B1",
        (true, 1 | 2) => "B2-3",
        (true, _) => "B4-5",
        (false, 0 | 1) => "R1-2",
        (false, 2) => "R3",
        (false, 3) => "R4",
        (false, _) => "R5",
    }
}

#[derive(Default)]
struct Blind {
    wl: Wl,
    p1_games: i64,
    p1_wins: i64,
    p1_dec: i64,
    p2_games: i64,
    p2_wins: i64,
    p2_dec: i64,
}

#[derive(Default)]
struct SlotHero {
    count: i64,
    wins: i64,
    decided: i64,
}

#[derive(Default)]
struct SlotAcc {
    wl: Wl,
    heroes: IndexMap<String, SlotHero>,
}

#[derive(Default)]
struct LaneBreakdown {
    wl: Wl,
    lanes: IndexMap<String, Wl>,
}

fn wl_json(wl: &Wl) -> Value {
    json!({"games": wl.games, "wins": wl.wins, "losses": wl.losses})
}

/// `x["wrPct"]`, or `default` when it is None (Python `wrPct if wrPct is not None else default`).
fn wr_or(v: &Value, default: f64) -> f64 {
    num_or(v, "wrPct", default)
}

pub fn compute_advanced_stats(
    games: &[&SampleGame],
    roles: &HashMap<String, String>,
    focus_team: &str,
    opponent_filter: &str,
) -> Value {
    let persp = extract_perspectives(games, focus_team, opponent_filter);
    let total_persp = persp.len();
    let total_wins = persp.iter().filter(|p| p.decided && p.did_win).count();
    let total_dec = persp.iter().filter(|p| p.decided).count();
    let prior = if total_dec > 0 { clamp(total_wins as f64 / total_dec as f64, 0.15, 0.85) } else { 0.5 };

    let mut lane_heroes: IndexMap<&str, IndexMap<String, Wl>> =
        CANONICAL_LANES.iter().map(|l| (*l, IndexMap::new())).collect();
    let mut lane_breakdown: IndexMap<String, LaneBreakdown> = IndexMap::new();
    let mut blind: IndexMap<String, Blind> = IndexMap::new();
    let mut slots: IndexMap<&str, SlotAcc> = SLOT_DEFS.iter().map(|(s, _, _)| (*s, SlotAcc::default())).collect();
    let mut core_trios: IndexMap<[String; 3], Wl> = IndexMap::new();
    let mut all_trios: IndexMap<[String; 3], Wl> = IndexMap::new();
    let mut comps: IndexMap<&str, Wl> = IndexMap::new();
    let mut comp_matchups: IndexMap<(&str, &str), Wl> = IndexMap::new();
    let mut openings: IndexMap<(String, String), Wl> = IndexMap::new();
    let mut p1_counts: IndexMap<String, i64> = IndexMap::new();
    let mut total_p1 = 0i64;

    let trio = |a: &String, b: &String, c: &String| {
        let mut t = [a.clone(), b.clone(), c.clone()];
        t.sort();
        t
    };

    for p in &persp {
        let g = p.game;
        let (dec, won) = (p.decided, p.did_win);
        let mut resolved: HashMap<&str, &String> = HashMap::new();
        let mut seen_slots: HashSet<&str> = HashSet::new();
        for (idx, hero) in p.ours.iter().enumerate() {
            let bc = blind.entry(hero.clone()).or_default();
            bc.wl.add(dec, won);
            if idx < 3 {
                bc.p1_games += 1;
                if dec {
                    bc.p1_dec += 1;
                    bc.p1_wins += won as i64;
                }
                *p1_counts.entry(hero.clone()).or_default() += 1;
                total_p1 += 1;
            } else {
                bc.p2_games += 1;
                if dec {
                    bc.p2_dec += 1;
                    bc.p2_wins += won as i64;
                }
            }

            let slot = slot_for_pick(p.is_blue, idx);
            let acc = &mut slots[slot];
            if seen_slots.insert(slot) {
                acc.wl.add(dec, won);
            }
            let sh = acc.heroes.entry(hero.clone()).or_default();
            sh.count += 1;
            if dec {
                sh.decided += 1;
                sh.wins += won as i64;
            }

            let Some(lane) = g.lanes().get(hero).and_then(|l| CANONICAL_LANES.iter().find(|c| **c == l.as_str()))
            else {
                continue;
            };
            resolved.entry(lane).or_insert(hero);
            lane_heroes[lane].entry(hero.clone()).or_default().add(dec, won);
            let hb = lane_breakdown.entry(hero.clone()).or_default();
            hb.wl.add(dec, won);
            hb.lanes.entry(lane.to_string()).or_default().add(dec, won);
        }

        if let (Some(j), Some(m), Some(s)) = (resolved.get("Jungle"), resolved.get("Mid"), resolved.get("Roam")) {
            core_trios.entry(trio(j, m, s)).or_default().add(dec, won);
        }
        let mut uniq: Vec<&String> = Vec::new();
        for h in p.ours {
            if !uniq.contains(&h) {
                uniq.push(h);
            }
        }
        if uniq.len() >= 3 {
            for i in 0..uniq.len() {
                for j in i + 1..uniq.len() {
                    for k in j + 1..uniq.len() {
                        all_trios.entry(trio(uniq[i], uniq[j], uniq[k])).or_default().add(dec, won);
                    }
                }
            }
        }
        if p.ours.len() >= 5 {
            let ours = classify_comp(p.ours, roles);
            comps.entry(ours).or_default().add(dec, won);
            if p.theirs.len() >= 5 {
                let theirs = classify_comp(p.theirs, roles);
                comp_matchups.entry((ours, theirs)).or_default().add(dec, won);
            }
        }
        if p.ours.len() >= 2 {
            let (x, y) = (&p.ours[0], &p.ours[1]);
            let (a, b) = if x < y { (x, y) } else { (y, x) };
            openings.entry((a.clone(), b.clone())).or_default().add(dec, won);
        }
    }

    let positional: Vec<Value> = CANONICAL_LANES
        .iter()
        .map(|lane| {
            let mut entries: Vec<(&String, &Wl)> = lane_heroes[lane].iter().collect();
            entries.sort_by(|a, b| b.1.games.cmp(&a.1.games).then(b.1.wins.cmp(&a.1.wins)).then(a.0.cmp(b.0)));
            let total_picks: i64 = entries.iter().map(|e| e.1.games).sum();
            let unique = entries.len();
            let games_list: Vec<i64> = entries.iter().map(|e| e.1.games).collect();
            let h = entropy(&games_list, total_picks);
            let eff = if unique > 0 { h.exp() } else { 0.0 };
            let even = if unique > 0 { clamp((eff / unique as f64) * 100.0, 0.0, 100.0) } else { 0.0 };
            let top_share = if total_picks > 0 && unique > 0 {
                (entries[0].1.games as f64 / total_picks as f64) * 100.0
            } else {
                0.0
            };
            let risk = if total_picks < 4 {
                "insufficient"
            } else if eff < 3.2 || (total_picks >= 6 && top_share >= 45.0) {
                "high"
            } else if eff < 5.0 || top_share >= 32.0 {
                "medium"
            } else {
                "low"
            };
            let top: Vec<Value> = entries
                .iter()
                .map(|(h, w)| {
                    json!({"hero": h, "games": w.games, "wins": w.wins, "losses": w.losses, "decided": w.decided()})
                })
                .collect();
            json!({
                "lane": lane, "totalPicks": total_picks, "uniqueHeroes": unique, "effectivePool": eff,
                "evennessPct": even, "topHeroSharePct": top_share, "squeezeRisk": risk, "topHeroes": top,
            })
        })
        .collect();

    let mut blind_rows: Vec<Value> = Vec::new();
    for (hero, h) in &blind {
        if h.wl.games < 2 {
            continue;
        }
        let rate = |w: i64, d: i64| (d > 0).then(|| (w as f64 / d as f64) * 100.0);
        let (p1, p2) = (rate(h.p1_wins, h.p1_dec), rate(h.p2_wins, h.p2_dec));
        let diff = p1.zip(p2).map(|(a, b)| b - a);
        let class = if p2.is_some_and(|b| h.p2_dec >= 2 && b >= 55.0 && p1.is_none_or(|a| b - a >= 12.0)) {
            "counter_specialist"
        } else if p1.is_some_and(|a| h.p1_dec >= 2 && a >= 55.0 && p2.is_none_or(|b| a - b >= -8.0)) {
            "blind_safe"
        } else if p1.is_some_and(|a| h.p1_dec >= 2 && a < 45.0) {
            "blind_risk"
        } else {
            "balanced"
        };
        blind_rows.push(json!({
            "hero": hero, "games": h.wl.games, "wins": h.wl.wins, "losses": h.wl.losses,
            "p1Games": h.p1_games, "p1Wins": h.p1_wins, "p1Decided": h.p1_dec,
            "p2Games": h.p2_games, "p2Wins": h.p2_wins, "p2Decided": h.p2_dec,
            "decided": h.wl.decided(), "p1WrPct": p1, "p2WrPct": p2, "wrDiffP2MinusP1Pct": diff,
            "classification": class,
        }));
    }
    blind_rows.sort_by(|a, b| fc(num(b, "games"), num(a, "games")).then(fc(num(b, "wins"), num(a, "wins"))));

    let draft_slots: Vec<Value> = SLOT_DEFS
        .iter()
        .map(|(slot, side, phase)| {
            let acc = &slots[slot];
            let mut tops: Vec<(&String, &SlotHero)> = acc.heroes.iter().collect();
            tops.sort_by(|a, b| b.1.count.cmp(&a.1.count).then(b.1.wins.cmp(&a.1.wins)).then(a.0.cmp(b.0)));
            let tops: Vec<Value> = tops
                .into_iter()
                .map(|(h, s)| json!({"hero": h, "count": s.count, "wins": s.wins, "decided": s.decided}))
                .collect();
            json!({
                "slot": slot, "side": side, "phase": phase, "games": acc.wl.games, "wins": acc.wl.wins,
                "losses": acc.wl.losses, "decided": acc.wl.decided(), "wrPct": acc.wl.wr_pct(), "topHeroes": tops,
            })
        })
        .collect();

    let mut flex_heroes: Vec<Value> = Vec::new();
    let mut flex_set: HashSet<&String> = HashSet::new();
    for (hero, hb) in &lane_breakdown {
        let mut lanes: Vec<(&String, &Wl)> = hb.lanes.iter().collect();
        lanes.sort_by(|a, b| b.1.games.cmp(&a.1.games).then(b.1.wins.cmp(&a.1.wins)));
        let sig = lanes
            .iter()
            .filter(|(_, c)| c.games >= 2 || (hb.wl.games >= 3 && c.games as f64 / hb.wl.games as f64 >= 0.15))
            .count();
        if sig >= 2 {
            flex_set.insert(hero);
            let lane_list: Vec<Value> = lanes
                .iter()
                .map(|(l, c)| {
                    json!({"lane": l, "games": c.games, "wins": c.wins, "losses": c.losses,
                           "decided": c.decided(), "wrPct": c.wr_pct()})
                })
                .collect();
            flex_heroes.push(json!({
                "hero": hero, "games": hb.wl.games, "wins": hb.wl.wins, "losses": hb.wl.losses,
                "decided": hb.wl.decided(), "wrPct": hb.wl.wr_pct(), "laneBreakdown": lane_list,
            }));
        }
    }
    flex_heroes.sort_by(|a, b| fc(num(b, "games"), num(a, "games")).then(fc(wr_or(b, -1.0), wr_or(a, -1.0))));

    let (mut with_flex, mut without_flex) = ([0i64; 3], [0i64; 3]);
    for p in &persp {
        let acc = if p.ours.iter().any(|h| flex_set.contains(h)) { &mut with_flex } else { &mut without_flex };
        acc[0] += 1;
        if p.decided {
            acc[2] += 1;
            acc[1] += p.did_win as i64;
        }
    }

    let summarize_trios = |raw: &IndexMap<[String; 3], Wl>, min_g: i64| -> Vec<Value> {
        let mut res: Vec<Value> = Vec::new();
        for (t, w) in raw {
            let td = w.decided();
            if w.games < min_g || td <= 0 {
                continue;
            }
            let bay = (w.wins as f64 + 6.0 * prior) / (td as f64 + 6.0);
            res.push(json!({
                "heroes": t, "games": w.games, "wins": w.wins, "losses": w.losses, "decided": td,
                "bayesianWr": bay, "deltaVsTeamPct": (bay - prior) * 100.0,
            }));
        }
        res.sort_by(|a, b| fc(num(b, "bayesianWr"), num(a, "bayesianWr")).then(fc(num(b, "games"), num(a, "games"))));
        res
    };
    let mut core = summarize_trios(&core_trios, 2);
    core.truncate(24);
    let min_all = if total_persp >= 45 { 3 } else { 2 };
    let mut all = summarize_trios(&all_trios, min_all);
    if all.len() < 4 && min_all > 2 {
        all = summarize_trios(&all_trios, 2);
    }
    all.truncate(24);

    let total_comp: i64 = comps.values().map(|c| c.games).sum();
    let mut arch_stats: Vec<Value> = comps
        .iter()
        .map(|(key, c)| {
            json!({
                "key": key, "games": c.games, "wins": c.wins, "losses": c.losses, "decided": c.decided(),
                "sharePct": if total_comp > 0 { (c.games as f64 / total_comp as f64) * 100.0 } else { 0.0 },
                "wrPct": c.wr_pct(),
            })
        })
        .collect();
    arch_stats.sort_by(|a, b| fc(num(b, "games"), num(a, "games")).then(fc(wr_or(b, -1.0), wr_or(a, -1.0))));

    let mut arch_matchups: Vec<Value> = comp_matchups
        .iter()
        .filter(|(_, m)| m.decided() >= 2)
        .map(|((o, e), m)| {
            json!({
                "ourArchetype": o, "enemyArchetype": e, "games": m.games, "wins": m.wins, "losses": m.losses,
                "decided": m.decided(), "wrPct": m.wr_pct(),
            })
        })
        .collect();
    arch_matchups.sort_by(|a, b| fc(num(b, "games"), num(a, "games")).then(fc(wr_or(b, 0.0), wr_or(a, 0.0))));

    let h = entropy(p1_counts.values(), total_p1);
    let uniq_open = p1_counts.len();
    let eff_p1 = if uniq_open > 0 { h.exp() } else { 0.0 };
    let open_div = if uniq_open > 1 { clamp((eff_p1 / uniq_open as f64) * 100.0, 0.0, 100.0) } else { 0.0 };
    let label = if total_persp < 4 {
        "insufficient"
    } else if open_div >= 72.0 {
        "unpredictable"
    } else if open_div >= 52.0 {
        "moderate"
    } else {
        "predictable"
    };
    let mut top_openings: Vec<Value> = openings
        .iter()
        .filter(|(_, o)| o.games >= 2)
        .map(|((a, b), o)| {
            let mut v = wl_json(o);
            let m = v.as_object_mut().unwrap();
            let mut out = serde_json::Map::new();
            out.insert("a".into(), json!(a));
            out.insert("b".into(), json!(b));
            out.append(m);
            out.insert("decided".into(), json!(o.decided()));
            out.insert("wrPct".into(), json!(o.wr_pct()));
            Value::Object(out)
        })
        .collect();
    top_openings.sort_by(|a, b| fc(num(b, "games"), num(a, "games")).then(fc(wr_or(b, 0.0), wr_or(a, 0.0))));
    top_openings.truncate(16);

    json!({
        "totalPerspectives": total_persp,
        "positionalPools": positional,
        "blindCounterHeroes": blind_rows,
        "draftSlots": draft_slots,
        "flexSummary": {
            "flexHeroes": flex_heroes,
            "withFlexGames": with_flex[0], "withFlexWins": with_flex[1], "withFlexDecided": with_flex[2],
            "withoutFlexGames": without_flex[0], "withoutFlexWins": without_flex[1],
            "withoutFlexDecided": without_flex[2],
        },
        "trioSummary": {"coreAxisTrios": core, "allTrios": all},
        "compSummary": {
            "archetypeStats": arch_stats,
            "archetypeMatchups": arch_matchups,
            "openingDiversityPct": open_div,
            "openingEntropyLabel": label,
            "uniqueOpeningCount": uniq_open,
            "topOpenings": top_openings,
        },
    })
}
