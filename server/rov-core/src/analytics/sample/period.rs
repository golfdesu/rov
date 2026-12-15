//! Period-over-period diff for the sample scrim analytics (port of `sample_analytics_period.py`).

use std::collections::{BTreeMap, HashSet};

use serde_json::{Value, json};

use super::SampleGame;
use super::advanced::extract_perspectives;
use super::stats::{fc, num, py_min};

#[derive(Default, Clone, Copy)]
struct HeroCount {
    picks: i64,
    bans: i64,
    wins: i64,
    decided: i64,
}

fn rate(w: i64, d: i64) -> Option<f64> {
    (d > 0).then(|| (w as f64 / d as f64) * 100.0)
}

fn summarize_period(
    games: &[&SampleGame],
    focus_team: &str,
    opponent_filter: &str,
    label: &str,
) -> (Value, BTreeMap<String, HeroCount>, i64) {
    let persp = extract_perspectives(games, focus_team, opponent_filter);
    let focus = focus_team.trim().to_lowercase();
    let opp_low = (opponent_filter != "ALL").then(|| opponent_filter.trim().to_lowercase());
    let (mut wins, mut decided, mut bw, mut bd, mut rw, mut rd, mut count) = (0, 0, 0, 0, 0, 0, 0i64);
    let mut heroes: BTreeMap<String, HeroCount> = BTreeMap::new();
    for g in games {
        let (b, r) = (g.blue().to_lowercase(), g.red().to_lowercase());
        if !focus.is_empty() {
            let (is_b, is_r) = (b == focus, r == focus);
            if is_b == is_r {
                continue;
            }
            if opp_low.as_ref().is_some_and(|o| !o.is_empty() && *(if is_b { &r } else { &b }) != *o) {
                continue;
            }
        }
        count += 1;
        let mut seen: HashSet<&String> = HashSet::new();
        for h in g.blue_bans.iter().chain(&g.red_bans) {
            if seen.insert(h) {
                heroes.entry(h.clone()).or_default().bans += 1;
            }
        }
    }
    for p in &persp {
        if p.decided {
            decided += 1;
            wins += p.did_win as i64;
            if p.is_blue {
                bd += 1;
                bw += p.did_win as i64;
            } else {
                rd += 1;
                rw += p.did_win as i64;
            }
        }
        for h in p.ours {
            let c = heroes.entry(h.clone()).or_default();
            c.picks += 1;
            if p.decided {
                c.decided += 1;
                c.wins += p.did_win as i64;
            }
        }
    }
    let metrics = json!({
        "label": label, "games": count, "decided": decided, "wins": wins, "wrPct": rate(wins, decided),
        "blueWins": bw, "blueDecided": bd, "blueWrPct": rate(bw, bd),
        "redWins": rw, "redDecided": rd, "redWrPct": rate(rw, rd),
    });
    (metrics, heroes, count.max(1))
}

pub fn compute_period_diff(games: &[&SampleGame], focus_team: &str, opponent_filter: &str, mode: &str) -> Value {
    let mut ordered: Vec<&SampleGame> = games.to_vec();
    ordered.sort_by(|a, b| b.days_ago.cmp(&a.days_ago).then(a.game_number.cmp(&b.game_number)).then(a.id.cmp(&b.id)));
    let (mut label_a, mut label_b) = ("ช่วงแรก", "ช่วงหลัง");
    let mid = ordered.len() / 2;
    let (period_a, period_b) = if mode == "last7_vs_prev" && ordered.iter().map(|g| g.days_ago).max().unwrap_or(0) > 7 {
        let a: Vec<&SampleGame> = ordered.iter().filter(|g| g.days_ago > 7).copied().collect();
        let b: Vec<&SampleGame> = ordered.iter().filter(|g| g.days_ago <= 7).copied().collect();
        if !a.is_empty() && !b.is_empty() {
            (label_a, label_b) = ("ก่อน 7 วันล่าสุด", "7 วันล่าสุด");
            (a, b)
        } else {
            (ordered[..mid].to_vec(), ordered[mid..].to_vec())
        }
    } else {
        (ordered[..mid].to_vec(), ordered[mid..].to_vec())
    };

    let (m_a, hc_a, den_a) = summarize_period(&period_a, focus_team, opponent_filter, label_a);
    let (m_b, hc_b, den_b) = summarize_period(&period_b, focus_team, opponent_filter, label_b);
    let team_view = !focus_team.trim().is_empty();

    let mut names: Vec<&String> = hc_a.keys().chain(hc_b.keys()).collect();
    names.sort();
    names.dedup();
    let mut deltas: Vec<Value> = Vec::new();
    for hero in names {
        let a = hc_a.get(hero).copied().unwrap_or_default();
        let b = hc_b.get(hero).copied().unwrap_or_default();
        if a.picks + a.bans + b.picks + b.bans < 2 {
            continue;
        }
        let pr_a = (a.picks as f64 / den_a as f64) * 100.0;
        let pr_b = (b.picks as f64 / den_b as f64) * 100.0;
        let cr_a = py_min(100.0, ((a.picks + a.bans) as f64 / den_a as f64) * 100.0);
        let cr_b = py_min(100.0, ((b.picks + b.bans) as f64 / den_b as f64) * 100.0);
        let (wr_a, wr_b) = (rate(a.wins, a.decided), rate(b.wins, b.decided));
        deltas.push(json!({
            "hero": hero, "gamesA": a.picks, "gamesB": b.picks, "bansA": a.bans, "bansB": b.bans,
            "pickRateAPct": pr_a, "pickRateBPct": pr_b, "contestRateAPct": cr_a, "contestRateBPct": cr_b,
            "deltaPct": if team_view { pr_b - pr_a } else { cr_b - cr_a },
            "wrAPct": wr_a, "wrBPct": wr_b, "wrDeltaPct": wr_a.zip(wr_b).map(|(x, y)| y - x),
        }));
    }
    let mut rising: Vec<Value> = deltas.iter().filter(|d| num(d, "deltaPct") >= 4.0).cloned().collect();
    rising.sort_by(|a, b| fc(num(b, "deltaPct"), num(a, "deltaPct")).then(fc(num(b, "gamesB"), num(a, "gamesB"))));
    let mut falling: Vec<Value> = deltas.iter().filter(|d| num(d, "deltaPct") <= -4.0).cloned().collect();
    falling.sort_by(|a, b| fc(num(a, "deltaPct"), num(b, "deltaPct")).then(fc(num(b, "gamesA"), num(a, "gamesA"))));

    let shift = match (m_a["wrPct"].as_f64(), m_b["wrPct"].as_f64()) {
        (Some(a), Some(b)) => json!(b - a),
        _ => Value::Null,
    };
    json!({"periodA": m_a, "periodB": m_b, "wrShiftPct": shift, "risingHeroes": rising, "fallingHeroes": falling})
}
