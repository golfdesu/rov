//! One team's scrim analytics (port of `_compute_scrim_analytics`).

use std::collections::{HashMap, HashSet};

use indexmap::IndexMap;
use serde_json::{Value, json};

use super::SampleGame;
use super::stats::{
    BanCount, RawDuos, RawHero, RawLanes, Wl, add_duos, add_lane_pairs, ban_rows, clamp, compute_duos, fc,
    lane_matchups, normal_cdf, num, phase_top, pool_diversity, series_win_prob, summarize_hero_map, two_prop_z_test,
    wilson_ci_95,
};

struct H2h {
    opponent: String,
    series: HashSet<String>,
    wl: Wl,
    enemy_counts: IndexMap<String, i64>,
}

struct Moment {
    days_ago: i64,
    orig_idx: usize,
    did_win: bool,
    label: String,
}

pub fn compute_scrim_analytics(games: &[&SampleGame], focus_team: &str, opponent_filter: &str) -> Value {
    let focus = focus_team.trim().to_lowercase();
    let opp_low = (opponent_filter != "ALL").then(|| opponent_filter.trim().to_lowercase());
    let (mut total, mut wins, mut losses, mut blue_wins, mut blue_dec, mut red_wins, mut red_dec) =
        (0, 0, 0, 0, 0, 0, 0);
    let mut total_pick_slots = 0i64;
    let mut series: HashSet<String> = HashSet::new();
    let mut ally_pick_counts: IndexMap<String, i64> = IndexMap::new();
    let mut by_num: HashMap<i64, (i64, i64, i64)> = HashMap::new();
    let mut raw_ally: IndexMap<String, RawHero> = IndexMap::new();
    let mut raw_enemy: IndexMap<String, Wl> = IndexMap::new();
    let mut bans_against: IndexMap<String, BanCount> = IndexMap::new();
    let mut bans_by_us: IndexMap<String, BanCount> = IndexMap::new();
    let mut raw_duos = RawDuos::new();
    let mut raw_lane = RawLanes::new();
    let mut p1_pick_totals: HashMap<String, i64> = HashMap::new();
    let mut enemy_p2_ban_totals: HashMap<String, i64> = HashMap::new();
    let mut reactive: IndexMap<(String, String), i64> = IndexMap::new();
    let mut h2h: IndexMap<String, H2h> = IndexMap::new();
    let mut timeline: Vec<Moment> = Vec::new();

    for (orig_idx, g) in games.iter().enumerate() {
        let (b_name, r_name) = (g.blue(), g.red());
        let is_blue = !focus.is_empty() && b_name.to_lowercase() == focus;
        let is_red = !focus.is_empty() && r_name.to_lowercase() == focus;
        if is_blue == is_red {
            continue;
        }
        let opp_raw = if is_blue { r_name } else { b_name };
        let opp_name = if opp_raw.is_empty() { "Opponent" } else { opp_raw };
        let opp_key = opp_name.to_lowercase();
        let s_key = g.series_key();
        let team_id = if is_blue { g.blue_side_team.as_str() } else { g.red_team_id() };
        let decided = g.decided();
        let did_win = decided && g.winner.as_deref() == Some(team_id);

        let entry = h2h.entry(opp_key.clone()).or_insert_with(|| H2h {
            opponent: opp_name.to_string(),
            series: HashSet::new(),
            wl: Wl::default(),
            enemy_counts: IndexMap::new(),
        });
        entry.wl.add(decided, did_win);
        entry.series.insert(s_key.clone());
        for eh in if is_blue { &g.red_picks } else { &g.blue_picks } {
            *entry.enemy_counts.entry(eh.clone()).or_default() += 1;
        }
        if opp_low.as_ref().is_some_and(|o| !o.is_empty() && *o != opp_key) {
            continue;
        }

        total += 1;
        series.insert(s_key);
        if decided {
            if did_win {
                wins += 1;
            } else {
                losses += 1;
            }
            if is_blue {
                blue_dec += 1;
                blue_wins += did_win as i64;
            } else {
                red_dec += 1;
                red_wins += did_win as i64;
            }
            timeline.push(Moment {
                days_ago: g.days_ago,
                orig_idx,
                did_win,
                label: format!("G{} vs {opp_name}", g.game_number),
            });
        }
        let gn = by_num.entry(g.game_number).or_default();
        gn.0 += 1;
        if decided {
            gn.2 += 1;
            gn.1 += did_win as i64;
        }

        let (ours, theirs) = if is_blue { (&g.blue_picks, &g.red_picks) } else { (&g.red_picks, &g.blue_picks) };
        let (our_bans, their_bans) = if is_blue { (&g.blue_bans, &g.red_bans) } else { (&g.red_bans, &g.blue_bans) };

        let mut p1_picked: Vec<&String> = Vec::new();
        for (idx, hero) in ours.iter().enumerate() {
            total_pick_slots += 1;
            *ally_pick_counts.entry(hero.clone()).or_default() += 1;
            let cur = raw_ally.entry(hero.clone()).or_default();
            cur.counts.record(idx, is_blue, decided, did_win);
            if idx < 3 {
                p1_picked.push(hero);
            }
            if let Some(lane) = g.lane_of(hero) {
                cur.lanes.entry(lane.to_string()).or_default().record(idx, is_blue, decided, did_win);
            }
        }
        for h in &p1_picked {
            *p1_pick_totals.entry((*h).clone()).or_default() += 1;
        }
        add_duos(&mut raw_duos, ours, decided, did_win);
        for hero in theirs {
            raw_enemy.entry(hero.clone()).or_default().add(decided, did_win);
        }
        if !g.lanes().is_empty() {
            add_lane_pairs(&mut raw_lane, g.lanes(), ours, theirs, decided, did_win);
        }

        let mut enemy_p2_bans: Vec<&String> = Vec::new();
        for (idx, hero) in their_bans.iter().enumerate() {
            bans_against.entry(hero.clone()).or_default().add(idx);
            if idx >= 2 {
                enemy_p2_bans.push(hero);
            }
        }
        for banned in enemy_p2_bans {
            *enemy_p2_ban_totals.entry(banned.clone()).or_default() += 1;
            for picked in &p1_picked {
                if *picked != banned {
                    *reactive.entry(((*picked).clone(), banned.clone())).or_default() += 1;
                }
            }
        }
        for (idx, hero) in our_bans.iter().enumerate() {
            bans_by_us.entry(hero.clone()).or_default().add(idx);
        }
    }

    let decided = wins + losses;
    let prior = if decided > 0 { clamp(wins as f64 / decided as f64, 0.15, 0.85) } else { 0.5 };
    let k = 8;

    let ally_list = summarize_hero_map(&raw_ally, prior, k);
    let ally_wr: HashMap<String, f64> =
        ally_list.iter().map(|h| (h["hero"].as_str().unwrap().to_string(), num(h, "bayesianWr"))).collect();
    let ally_games: HashMap<String, i64> =
        ally_list.iter().map(|h| (h["hero"].as_str().unwrap().to_string(), h["games"].as_i64().unwrap())).collect();
    let (unique, eff_pool, evenness) = pool_diversity(&ally_pick_counts, total_pick_slots);

    let mut by_game_num = serde_json::Map::new();
    let (mut g13w, mut g13d, mut g47w, mut g47d) = (0, 0, 0, 0);
    let (mut sw, mut swx, mut swy, mut swxx, mut swxy) = (0.0, 0.0, 0.0, 0.0, 0.0);
    for n in 1..8i64 {
        let Some(&(t, w, d)) = by_num.get(&n) else { continue };
        by_game_num.insert(n.to_string(), json!({"total": t, "wins": w, "decided": d, "ci": wilson_ci_95(w, d)}));
        if n <= 3 {
            g13w += w;
            g13d += d;
        } else {
            g47w += w;
            g47d += d;
        }
        if d > 0 {
            let wf = d as f64;
            let y = (w as f64 / d as f64) * 100.0;
            let x = n as f64;
            sw += wf;
            swx += wf * x;
            swy += wf * y;
            swxx += wf * x * x;
            swxy += wf * x * y;
        }
    }
    let slope_denom = sw * swxx - swx * swx;
    let fatigue = (by_game_num.len() >= 3 && sw >= 6.0 && slope_denom.abs() > 1e-9)
        .then(|| (sw * swxy - swx * swy) / slope_denom);

    timeline.sort_by(|a, b| b.days_ago.cmp(&a.days_ago).then(b.orig_idx.cmp(&a.orig_idx)));
    let alpha = 0.15;
    let mut ewma = prior;
    let mut full = Vec::new();
    for (i, m) in timeline.iter().enumerate() {
        ewma = alpha * (if m.did_win { 1.0 } else { 0.0 }) + (1.0 - alpha) * ewma;
        full.push(json!({"idx": i + 1, "label": m.label, "ewmaPct": ewma * 100.0, "win": m.did_win}));
    }
    let ewma_series: Vec<Value> = full[full.len().saturating_sub(30)..].to_vec();
    let ewma_current = ewma_series.last().map(|e| num(e, "ewmaPct"));
    let ewma_delta = ewma_current.filter(|_| decided > 0).map(|c| c - (wins as f64 / decided as f64) * 100.0);

    let min_games = if total >= 20 { 3 } else { 2 };
    let top_duos = compute_duos(&raw_duos, &ally_wr, &ally_games, total, prior, min_games);

    let mut enemy_wr: HashMap<String, f64> = HashMap::new();
    for (h, e) in &raw_enemy {
        enemy_wr.insert(h.clone(), (e.losses as f64 + k as f64 * (1.0 - prior)) / (e.decided() + k) as f64);
    }
    let mut enemy_matchups = Vec::new();
    for (h, e) in &raw_enemy {
        let dec = e.decided();
        if dec < min_games {
            continue;
        }
        let post = (e.wins as f64 + k as f64 * prior) / (dec + k) as f64;
        let z = (e.wins as f64 - dec as f64 * prior) / (dec as f64 * prior * (1.0 - prior) + 1.0).sqrt();
        enemy_matchups.push(json!({
            "hero": h, "games": e.games, "ourWins": e.wins, "ourLosses": e.losses, "decided": dec,
            "posteriorOurWr": post, "threatDeltaPct": (post - prior) * 100.0, "zScore": z,
            "probThreatPct": clamp(normal_cdf(-z) * 100.0, 0.0, 100.0),
        }));
    }
    let mut toughest: Vec<Value> = enemy_matchups.iter().filter(|e| num(e, "threatDeltaPct") < 0.0).cloned().collect();
    toughest.sort_by(|a, b| {
        fc(num(a, "threatDeltaPct"), num(b, "threatDeltaPct"))
            .then(fc(num(a, "zScore"), num(b, "zScore")))
            .then(fc(num(b, "games"), num(a, "games")))
    });
    let mut favorable: Vec<Value> = enemy_matchups.iter().filter(|e| num(e, "threatDeltaPct") > 0.0).cloned().collect();
    favorable.sort_by(|a, b| {
        fc(num(b, "threatDeltaPct"), num(a, "threatDeltaPct"))
            .then(fc(num(b, "zScore"), num(a, "zScore")))
            .then(fc(num(b, "games"), num(a, "games")))
    });

    let lanes = lane_matchups(&raw_lane, &ally_wr, &enemy_wr, prior, 1.0 - prior, k);
    let mut strengths: Vec<Value> = lanes.iter().filter(|m| num(m, "counterLiftPct") > 0.5).cloned().collect();
    strengths.sort_by(|a, b| {
        fc(num(b, "counterLiftPct"), num(a, "counterLiftPct")).then(fc(num(b, "zScore"), num(a, "zScore")))
    });
    let mut weaknesses: Vec<Value> = lanes.iter().filter(|m| num(m, "counterLiftPct") < -0.5).cloned().collect();
    weaknesses.sort_by(|a, b| {
        fc(num(a, "counterLiftPct"), num(b, "counterLiftPct")).then(fc(num(a, "zScore"), num(b, "zScore")))
    });

    let mut protective: Vec<(&String, &String, i64, f64)> = Vec::new();
    for ((picked, banned), &count) in &reactive {
        if count < 2 {
            continue;
        }
        let p1a = *p1_pick_totals.get(picked).unwrap_or(&count);
        let p2b = *enemy_p2_ban_totals.get(banned).unwrap_or(&count);
        let lift = if total > 0 { (count * total) as f64 / (p1a * p2b).max(1) as f64 } else { 1.0 };
        if lift >= 1.05 {
            protective.push((picked, banned, count, lift));
        }
    }
    protective.sort_by(|a, b| b.2.cmp(&a.2).then(fc(b.3, a.3)));
    let protective: Vec<Value> = protective
        .into_iter()
        .map(|(p, b, c, l)| json!({"pickedHero": p, "bannedHero": b, "coCount": c, "banLift": l}))
        .collect();

    let all_wins: i64 = h2h.values().map(|v| v.wl.wins).sum();
    let all_dec: i64 = h2h.values().map(|v| v.wl.decided()).sum();
    let mut opp_rows: Vec<Value> = h2h
        .values()
        .map(|v| {
            let od = v.wl.decided();
            let mut top: Vec<(&String, &i64)> = v.enemy_counts.iter().collect();
            top.sort_by(|a, b| b.1.cmp(a.1));
            top.truncate(2);
            json!({
                "opponent": v.opponent, "games": v.wl.games, "seriesCount": v.series.len(),
                "wins": v.wl.wins, "losses": v.wl.losses, "ci": wilson_ci_95(v.wl.wins, od),
                "vsTeamTest": two_prop_z_test(v.wl.wins, od, all_wins - v.wl.wins, all_dec - od),
                "topEnemies": top.into_iter().map(|(h, c)| json!([h, c])).collect::<Vec<_>>(),
            })
        })
        .collect();
    opp_rows.sort_by(|a, b| fc(num(b, "games"), num(a, "games")));

    let side_k = 6.0;
    let bay_blue = (blue_wins as f64 + side_k * prior) / (blue_dec as f64 + side_k);
    let bay_red = (red_wins as f64 + side_k * prior) / (red_dec as f64 + side_k);
    let series_prob = if decided >= 3 {
        let b5b = series_win_prob(bay_blue, bay_red, 5, true) * 100.0;
        let b5r = series_win_prob(bay_blue, bay_red, 5, false) * 100.0;
        let b7b = series_win_prob(bay_blue, bay_red, 7, true) * 100.0;
        let b7r = series_win_prob(bay_blue, bay_red, 7, false) * 100.0;
        json!({"bo5Pct": (b5b + b5r) / 2.0, "bo7Pct": (b7b + b7r) / 2.0, "bo5StartBluePct": b5b, "bo5StartRedPct": b5r})
    } else {
        Value::Null
    };

    let (phase1, phase2) = (phase_top(&ally_list, "phase1Count"), phase_top(&ally_list, "phase2Count"));
    json!({
        "total": total,
        "seriesCount": series.len(),
        "wins": wins,
        "losses": losses,
        "decided": decided,
        "teamPrior": prior,
        "overallCi": wilson_ci_95(wins, decided),
        "blueWins": blue_wins,
        "blueDecided": blue_dec,
        "blueCi": wilson_ci_95(blue_wins, blue_dec),
        "redWins": red_wins,
        "redDecided": red_dec,
        "redCi": wilson_ci_95(red_wins, red_dec),
        "sideTest": two_prop_z_test(blue_wins, blue_dec, red_wins, red_dec),
        "uniqueHeroCount": unique,
        "effectiveHeroPool": eff_pool,
        "poolEvennessPct": evenness,
        "byGameNum": by_game_num,
        "earlyVsLateTest": two_prop_z_test(g13w, g13d, g47w, g47d),
        "fatigueSlopePctPerGame": fatigue,
        "ewmaSeries": ewma_series,
        "ewmaCurrentPct": ewma_current,
        "ewmaDeltaPct": ewma_delta,
        "seriesWinProb": series_prob,
        "draftEdge": null,
        "allyList": ally_list,
        "phase1Top": phase1,
        "phase2Top": phase2,
        "bansAgainstUs": ban_rows(&bans_against),
        "bansByUs": ban_rows(&bans_by_us),
        "protectiveBans": protective,
        "topDuos": top_duos,
        "toughestEnemies": toughest,
        "favorableEnemies": favorable,
        "laneStrengths": strengths,
        "laneWeaknesses": weaknesses,
        "opponentRows": opp_rows,
    })
}
