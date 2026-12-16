//! Rules of the public SEO pages on small hand-made match lists (moved from tests/test_seo_pages.py): which
//! pairings are listed, how they rank, rework cut-offs, escaping, and the page built on the app's shell.

use std::collections::HashMap;

use rov_core::ranked::tips::MatchupIndex;
use rov_core::seo::pages::{render_counter, render_tier_list};
use rov_core::seo::{ProIntel, SeoData, build_seo_data};
use serde_json::{Value, json};

const SHELL: &str = r#"<!doctype html><html><head>
  <title>Home</title>
  <meta
    name="description"
    content="Home"
  />
  <meta name="viewport" content="width=device-width" />
  <meta property="og:url" content="https://minidraft.app/" />
  <link rel="canonical" href="https://minidraft.app/" />
  <script type="module" crossorigin src="/assets/index-abc.js"></script>
</head><body>
  <div id="root"></div>
</body></html>"#;

fn game(blue: &[&str], red: &[&str], blue_win: i64, bans: &[&str], date: &str) -> Value {
    json!({
        "blue_picks": blue, "red_picks": red, "blue_win": blue_win, "blue_bans": bans, "red_bans": [],
        "year": "2026", "date": date,
    })
}

fn m(blue: &[&str], red: &[&str], blue_win: i64) -> Value {
    game(blue, red, blue_win, &[], "December 11, 2026 - 19:00")
}

fn times(row: Value, n: usize) -> Vec<Value> {
    vec![row; n]
}

fn key(a: &str, b: &str) -> (String, String) {
    (a.to_string(), b.to_string())
}

fn data_with(matches: &[Value], names: &[&str], index: &MatchupIndex, pro: &ProIntel) -> SeoData {
    let heroes: Vec<Value> =
        names.iter().map(|n| json!({"name": n, "lane": "Mid", "main_pro_lane": "Mid", "tier": "A"})).collect();
    build_seo_data(&heroes, matches, index, Some("2026-12-12T09:20:42+00:00"), None, pro)
}

fn data(matches: &[Value], names: &[&str]) -> SeoData {
    data_with(matches, names, &MatchupIndex::default(), &ProIntel::default())
}

fn rows(p: &[rov_core::seo::Pairing]) -> Vec<(String, i64, i64)> {
    p.iter().map(|p| (p.hero.clone(), p.wins, p.games)).collect()
}

fn json_ld(html: &str) -> Value {
    let open = r#"<script type="application/ld+json">"#;
    assert_eq!(html.matches(open).count(), 1);
    let body = html.split(open).nth(1).unwrap().split("</script>").next().unwrap();
    serde_json::from_str(body).unwrap()
}

fn page(data: &SeoData, hero: &str) -> String {
    String::from_utf8(render_counter(SHELL, data, &data.heroes[hero], "/seo.css")).unwrap()
}

#[test]
fn the_page_is_the_app_with_its_own_tags() {
    let d = data(&[], &["Aa", "Bb", "Cc"]);
    let html = page(&d, "Aa");
    assert!(!html.contains("Home"));
    assert_eq!(html.matches("og:url").count(), 1);
    assert_eq!(html.matches(r#"rel="canonical""#).count(), 1);
    assert!(html.contains(r#"src="/assets/index-abc.js""#) && html.contains(r#"name="viewport""#));
    assert!(html.find(r#"<div id="prerender">"#).unwrap() < html.find(r#"<div id="root"></div>"#).unwrap());
}

#[test]
fn pairings_need_enough_games_and_a_winning_record() {
    let mut matches = times(game(&["Aa"], &["Bb"], 1, &["Cc"], "December 11, 2026 - 19:00"), 12);
    matches.extend(times(m(&["Aa"], &["Cc"], 1), 9));
    let d = data(&matches, &["Aa", "Bb", "Cc"]);
    let (aa, bb, cc) = (&d.heroes["Aa"], &d.heroes["Bb"], &d.heroes["Cc"]);
    assert_eq!(rows(&aa.strong_against), vec![("Bb".into(), 12, 12)]); // 9 games vs Cc: too few
    assert!(aa.counters.is_empty() && cc.counters.is_empty());
    assert_eq!(rows(&bb.counters), vec![("Aa".into(), 12, 12)]);
    assert_eq!((cc.bans, cc.win_pct(), bb.win_pct()), (12, None, Some(0.0)));
    assert!(!aa.indexable); // one known opponent is not a guide
    let even: Vec<Value> = (0..20).map(|i| m(&["Aa"], &["Bb"], i % 2)).collect();
    let even = data(&even, &["Aa", "Bb", "Cc"]);
    assert!(even.heroes["Aa"].counters.is_empty() && even.heroes["Aa"].strong_against.is_empty());
}

#[test]
fn dynamic_text_is_escaped() {
    let evil = "</script><b>x&";
    let index = MatchupIndex {
        margins: HashMap::from([(key("Bb", evil), (20.0, 0.0, -20.0, true))]),
        flips: HashMap::from([(key("Bb", evil), (50.0, "<i>item</i>".to_string(), "<u>why</u>".to_string()))]),
    };
    let d = data_with(&times(m(&[evil], &["Bb"], 1), 12), &[evil, "Bb"], &index, &ProIntel::default());
    let tier = String::from_utf8(render_tier_list(SHELL, &d, "/seo.css", "/seo-tier-startup.js")).unwrap();
    for html in [tier, page(&d, "Bb")] {
        assert!(!html.contains("<b>x&") && !html.contains("<i>item") && !html.contains("<u>why"));
        json_ld(&html);
    }
    let duel = page(&d, "Bb");
    let at: Vec<usize> = [">ได้เปรียบ<", ">สูสี<", ">เสียเปรียบ<"].iter().map(|w| duel.find(w).unwrap()).collect();
    assert!(at.windows(2).all(|w| w[0] < w[1]));
}

#[test]
fn missing_data_files_still_render() {
    let d = data(&[], &["Aa", "Bb", "Cc"]);
    assert!(d.last_game.is_none() && !d.heroes.values().any(|h| h.indexable));
    assert!(page(&d, "Aa").contains("noindex"));
    assert!(!render_tier_list(SHELL, &d, "/seo.css", "/seo-tier-startup.js").is_empty());
}

#[test]
fn reworked_heroes_exclude_pre_rework_games() {
    let old_match = game(&["Preyta", "Cc"], &["Bb"], 1, &[], "September 20, 2026 - 14:00");
    let old_ban = game(&["Cc"], &["Bb"], 1, &["Preyta"], "2026-09-21");
    let new_win = game(&["Preyta", "Cc"], &["Bb"], 1, &[], "September 24, 2026 - 14:00");
    let new_ban = game(&["Cc"], &["Bb"], 0, &["Preyta"], "2026-09-25");
    // 12 pre-rework games where Preyta wins (+1 ban) and 11 post-rework games (10 Preyta picks, 1 Preyta ban).
    let mut matches = times(old_match, 12);
    matches.push(old_ban);
    matches.extend(times(new_win, 10));
    matches.push(new_ban);
    let d = data(&matches, &["Preyta", "Bb", "Cc"]);
    let (preyta, bb) = (&d.heroes["Preyta"], &d.heroes["Bb"]);
    assert_eq!((preyta.picks, preyta.wins, preyta.bans), (10, 10, 1));
    assert!((preyta.pick_pct - 100.0 * 10.0 / 11.0).abs() < 1e-9);
    assert!((preyta.ban_pct - 100.0 / 11.0).abs() < 1e-9);
    assert_eq!(rows(&preyta.strong_against), vec![("Bb".into(), 10, 10)]);
    assert_eq!(rows(&preyta.allies), vec![("Cc".into(), 10, 10)]);
    assert_eq!(rows(&bb.counters), vec![("Cc".into(), 23, 24), ("Preyta".into(), 10, 10)]);
    // Bb vs Cc keeps all 24 games (pre-rework only removes the reworked hero from that game).
    assert!(bb.allies.is_empty());
    assert_eq!(d.heroes["Cc"].strong_against[0].games, 24);
}

/// A globally dominant hero that underperforms its baseline vs Target ranks below a true counter.
#[test]
fn counter_ranking_uses_baseline_winrate_lift() {
    let mut matches = times(m(&["Op"], &["Fodder"], 1), 40);
    matches.extend(times(m(&["Spec"], &["Fodder"], 0), 40));
    matches.extend(times(m(&["Target"], &["Fodder"], 1), 24));
    matches.extend(times(m(&["Op"], &["Target"], 1), 9));
    matches.extend(times(m(&["Op"], &["Target"], 0), 3));
    matches.extend(times(m(&["Spec"], &["Target"], 1), 8));
    matches.extend(times(m(&["Spec"], &["Target"], 0), 4));
    let d = data(&matches, &["Target", "Op", "Spec", "Fodder"]);
    let order: Vec<&str> = d.heroes["Target"].counters.iter().map(|p| p.hero.as_str()).collect();
    assert_eq!(order, ["Spec", "Op"]);
}

/// Equal pro records break in favor of the hero with positive 1v1 combat margins.
#[test]
fn counter_ranking_uses_mechanical_duel_margins() {
    let mut matches = times(m(&["DuelWin"], &["Target"], 1), 8);
    matches.extend(times(m(&["DuelWin"], &["Target"], 0), 4));
    matches.extend(times(m(&["DuelLose"], &["Target"], 1), 8));
    matches.extend(times(m(&["DuelLose"], &["Target"], 0), 4));
    let index = MatchupIndex {
        margins: HashMap::from([
            (key("DuelWin", "Target"), (35.0, 40.0, 45.0, true)),
            (key("DuelLose", "Target"), (-35.0, -40.0, -45.0, true)),
        ]),
        flips: HashMap::new(),
    };
    let d = data_with(&matches, &["Target", "DuelWin", "DuelLose"], &index, &ProIntel::default());
    let order: Vec<&str> = d.heroes["Target"].counters.iter().map(|p| p.hero.as_str()).collect();
    assert_eq!(order, ["DuelWin", "DuelLose"]);
}

/// Pro CSV lifts promote qualifying pairs; protective-ban counters bypass MIN_GAMES while unbanned pairs with
/// fewer than 10 games stay out.
#[test]
fn counter_ranking_boosts_with_pro_intelligence_csvs_and_enforces_min_games() {
    let mut matches = times(m(&["Other", "AllyTop"], &["Target"], 1), 8);
    matches.extend(times(m(&["Other"], &["Target"], 0), 4));
    matches.extend(times(m(&["CsvCounter", "AllyCsv"], &["Target"], 1), 7));
    matches.extend(times(m(&["CsvCounter"], &["Target"], 0), 5));
    matches.extend(times(m(&["LowGames"], &["Target"], 1), 6));
    matches.extend(times(m(&["LowGames"], &["Target"], 0), 1));
    matches.extend(times(m(&["BanOut"], &["Target"], 1), 2));
    matches.extend(times(m(&["BanOut"], &["Target"], 0), 2));
    matches.extend(times(m(&["Target", "AllyTop"], &["Fodder"], 1), 8));
    matches.extend(times(m(&["Target", "AllyTop"], &["Fodder"], 0), 4));
    matches.extend(times(m(&["Target", "AllyCsv"], &["Fodder"], 1), 7));
    matches.extend(times(m(&["Target", "AllyCsv"], &["Fodder"], 0), 5));
    let pro = ProIntel {
        counters: HashMap::from([
            (key("CsvCounter", "Target"), 0.22),
            (key("LowGames", "Target"), 0.30),
            (key("BanOut", "Target"), 0.16),
        ]),
        direct_lane: HashMap::new(),
        synergies: HashMap::from([(key("Target", "AllyCsv"), 0.18), (key("AllyCsv", "Target"), 0.18)]),
        ban_lifts: HashMap::from([(key("BanOut", "Target"), 2.1)]),
    };
    let names = ["Target", "Other", "CsvCounter", "LowGames", "BanOut", "AllyTop", "AllyCsv", "Fodder"];
    let d = data_with(&matches, &names, &MatchupIndex::default(), &pro);
    let counters: Vec<(String, i64, i64, Option<f64>)> =
        d.heroes["Target"].counters.iter().map(|p| (p.hero.clone(), p.wins, p.games, p.ban_lift)).collect();
    assert!(!counters.iter().any(|c| c.0 == "LowGames"));
    assert_eq!(counters[0], ("CsvCounter".into(), 7, 12, None));
    assert!(counters.contains(&("BanOut".into(), 2, 4, Some(2.1))));
    let allies: Vec<&str> = d.heroes["Target"].allies[..2].iter().map(|p| p.hero.as_str()).collect();
    assert_eq!(allies, ["AllyCsv", "AllyTop"]);
}
