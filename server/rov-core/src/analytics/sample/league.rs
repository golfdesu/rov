//! League-wide scrim analytics when no team is selected (port of `_compute_all_teams_analytics`).

use std::collections::{HashMap, HashSet};

use indexmap::IndexMap;
use serde_json::{Value, json};

use super::SampleGame;
use super::stats::{
    BanCount, PickCounts, RawDuos, RawHero, RawLanes, add_duos, add_lane_pairs, ban_rows, clamp, compute_duos, fc,
    lane_matchups, normal_cdf, num, phase_top, pool_diversity, py_max, summarize_hero_map, two_sided_p, wilson_ci_95,
};

#[derive(Default)]
struct TeamEntry {
    team: String,
    series: HashSet<String>,
    games: i64,
    wins: i64,
    losses: i64,
    blue_wins: i64,
    blue_dec: i64,
    red_wins: i64,
    red_dec: i64,
}

pub fn compute_all_teams_analytics(games: &[&SampleGame]) -> Value {
    let (mut blue_wins, mut red_wins, mut total_pick_slots) = (0i64, 0i64, 0i64);
    let mut series: HashSet<String> = HashSet::new();
    let mut pick_counts: IndexMap<String, i64> = IndexMap::new();
    let mut contest: HashMap<String, i64> = HashMap::new();
    // total, decided, blueWins, redWins
    let mut by_num: IndexMap<i64, [i64; 4]> = IndexMap::new();
    let mut raw_heroes: IndexMap<String, RawHero> = IndexMap::new();
    let mut raw_bans: IndexMap<String, BanCount> = IndexMap::new();
    let mut raw_duos = RawDuos::new();
    let mut raw_lane = RawLanes::new();
    let mut raw_teams: IndexMap<String, TeamEntry> = IndexMap::new();

    for g in games {
        let s_key = g.series_key();
        series.insert(s_key.clone());
        let decided = g.decided();
        let blue_won = g.blue_won();
        if decided {
            if blue_won {
                blue_wins += 1;
            } else {
                red_wins += 1;
            }
        }
        let gn = by_num.entry(g.game_number).or_default();
        gn[0] += 1;
        if decided {
            gn[1] += 1;
            gn[if blue_won { 2 } else { 3 }] += 1;
        }

        for (name, is_blue) in [(g.blue(), true), (g.red(), false)] {
            if name.is_empty() {
                continue;
            }
            let e = raw_teams
                .entry(name.to_lowercase())
                .or_insert_with(|| TeamEntry { team: name.to_string(), ..Default::default() });
            e.games += 1;
            e.series.insert(s_key.clone());
            if decided {
                let won = if is_blue { blue_won } else { !blue_won };
                if won {
                    e.wins += 1;
                } else {
                    e.losses += 1;
                }
                if is_blue {
                    e.blue_dec += 1;
                    e.blue_wins += won as i64;
                } else {
                    e.red_dec += 1;
                    e.red_wins += won as i64;
                }
            }
        }

        for (picks, bans, is_blue) in [(&g.blue_picks, &g.blue_bans, true), (&g.red_picks, &g.red_bans, false)] {
            let side_won = if is_blue { blue_won } else { !blue_won };
            for (idx, hero) in picks.iter().enumerate() {
                total_pick_slots += 1;
                *pick_counts.entry(hero.clone()).or_default() += 1;
                let cur = raw_heroes.entry(hero.clone()).or_default();
                cur.counts.record(idx, is_blue, decided, side_won);
                if let Some(lane) = g.lane_of(hero) {
                    cur.lanes.entry(lane.to_string()).or_default().record(idx, is_blue, decided, side_won);
                }
            }
            add_duos(&mut raw_duos, picks, decided, side_won);
            for (idx, hero) in bans.iter().enumerate() {
                raw_bans.entry(hero.clone()).or_default().add(idx);
            }
        }

        let mut seen: HashSet<&String> = HashSet::new();
        for hero in g.blue_picks.iter().chain(&g.red_picks).chain(&g.blue_bans).chain(&g.red_bans) {
            if seen.insert(hero) {
                *contest.entry(hero.clone()).or_default() += 1;
            }
        }

        if !g.lanes().is_empty() {
            add_lane_pairs(&mut raw_lane, g.lanes(), &g.blue_picks, &g.red_picks, decided, blue_won);
            add_lane_pairs(&mut raw_lane, g.lanes(), &g.red_picks, &g.blue_picks, decided, !blue_won);
        }
    }

    let total = games.len() as i64;
    let decided = blue_wins + red_wins;
    let (prior, k) = (0.5, 8);

    let base = summarize_hero_map(&raw_heroes, prior, k);
    let by_name: IndexMap<String, Value> =
        base.into_iter().map(|h| (h["hero"].as_str().unwrap().to_string(), h)).collect();
    let mut names: Vec<&String> = by_name.keys().collect();
    names.extend(raw_bans.keys().filter(|h| !by_name.contains_key(*h)));
    let hero_list: Vec<Value> = names
        .into_iter()
        .map(|hero| {
            let mut perf = by_name.get(hero).cloned().unwrap_or_else(|| {
                let mut m = PickCounts::default().summarize(prior, k);
                m.insert("hero".into(), json!(hero));
                m.insert("lanes".into(), json!({}));
                m.insert("flexLaneCount".into(), json!(0));
                Value::Object(m)
            });
            let ban = raw_bans.get(hero);
            let c = *contest.get(hero).unwrap_or(&0);
            let m = perf.as_object_mut().unwrap();
            m.insert("bans".into(), json!(ban.map_or(0, |b| b.total)));
            m.insert("banP1".into(), json!(ban.map_or(0, |b| b.p1)));
            m.insert("banP2".into(), json!(ban.map_or(0, |b| b.p2)));
            m.insert("contestCount".into(), json!(c));
            m.insert("contestPct".into(), json!(if total > 0 { (c as f64 / total as f64) * 100.0 } else { 0.0 }));
            perf
        })
        .collect();

    let wr: HashMap<String, f64> =
        hero_list.iter().map(|h| (h["hero"].as_str().unwrap().to_string(), num(h, "bayesianWr"))).collect();
    let games_lookup: HashMap<String, i64> =
        hero_list.iter().map(|h| (h["hero"].as_str().unwrap().to_string(), h["games"].as_i64().unwrap())).collect();
    let (unique, eff_pool, evenness) = pool_diversity(&pick_counts, total_pick_slots);

    let mut team_rows: Vec<(f64, &TeamEntry)> = raw_teams
        .values()
        .map(|t| {
            let d = t.wins + t.losses;
            (if d > 0 { -(t.wins as f64 / d as f64) } else { 1.0 }, t)
        })
        .collect();
    team_rows.sort_by(|a, b| {
        fc(a.0, b.0).then(b.1.wins.cmp(&a.1.wins)).then(b.1.games.cmp(&a.1.games)).then(a.1.team.cmp(&b.1.team))
    });
    let team_rows: Vec<Value> = team_rows
        .into_iter()
        .map(|(_, t)| {
            let d = t.wins + t.losses;
            json!({
                "team": t.team, "games": t.games, "seriesCount": t.series.len(), "wins": t.wins,
                "losses": t.losses, "decided": d, "blueWins": t.blue_wins, "blueDecided": t.blue_dec,
                "redWins": t.red_wins, "redDecided": t.red_dec, "ci": wilson_ci_95(t.wins, d),
            })
        })
        .collect();

    let min_duo = if total >= 20 { 3 } else { 2 };
    let top_duos = compute_duos(&raw_duos, &wr, &games_lookup, total * 2, prior, min_duo);
    let mut strengths: Vec<Value> = lane_matchups(&raw_lane, &wr, &wr, prior, prior, k)
        .into_iter()
        .filter(|m| num(m, "counterLiftPct") > 0.5 && num(m, "wins") > num(m, "losses"))
        .collect();
    strengths.sort_by(|a, b| {
        fc(num(b, "counterLiftPct"), num(a, "counterLiftPct")).then(fc(num(b, "zScore"), num(a, "zScore")))
    });

    let z = if decided > 0 { (blue_wins as f64 - 0.5 * decided as f64) / (0.25 * decided as f64).sqrt() } else { 0.0 };
    let p_value = if decided > 0 { two_sided_p(z) } else { 1.0 };
    let prob_blue = clamp(normal_cdf(z) * 100.0, 0.0, 100.0);

    let by_game_num: serde_json::Map<String, Value> = by_num
        .iter()
        .map(|(n, v)| (n.to_string(), json!({"total": v[0], "decided": v[1], "blueWins": v[2], "redWins": v[3]})))
        .collect();
    let (phase1, phase2) = (phase_top(&hero_list, "phase1Count"), phase_top(&hero_list, "phase2Count"));
    let mut contested: Vec<Value> = hero_list.iter().filter(|h| num(h, "contestCount") > 0.0).cloned().collect();
    contested
        .sort_by(|a, b| fc(num(b, "contestCount"), num(a, "contestCount")).then(fc(num(b, "games"), num(a, "games"))));

    json!({
        "total": total,
        "seriesCount": series.len(),
        "decided": decided,
        "blueWins": blue_wins,
        "redWins": red_wins,
        "blueCi": wilson_ci_95(blue_wins, decided),
        "redCi": wilson_ci_95(red_wins, decided),
        "sideTest": {
            "diffPct": if decided > 0 { ((blue_wins - red_wins) as f64 / decided as f64) * 100.0 } else { 0.0 },
            "zScore": z,
            "pValue": p_value,
            "significant95": decided >= 10 && p_value < 0.05,
            "probGroup1BetterPct": prob_blue,
            "probDominantPct": py_max(prob_blue, 100.0 - prob_blue),
        },
        "uniqueHeroCount": unique,
        "effectiveHeroPool": eff_pool,
        "poolEvennessPct": evenness,
        "byGameNum": by_game_num,
        "teamRows": team_rows,
        "heroList": hero_list,
        "phase1Top": phase1,
        "phase2Top": phase2,
        "topBans": ban_rows(&raw_bans),
        "topContested": contested,
        "topDuos": top_duos,
        "laneStrengths": strengths,
    })
}
