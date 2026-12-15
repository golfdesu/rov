//! SEO pages against the Python backend (fixture written by `scripts/rust_parity/dump_seo.py`): per-hero facts,
//! slugs, rendered HTML (tier list, counter pages, 404, sitemap) and the /heroes/{hero}/counters and /tier/stats
//! payloads.

use rov_core::catalog::build_hero_details;
use rov_core::seo::pages::{render_counter, render_not_found, render_sitemap, render_tier_list};
use rov_core::seo::{HeroFacts, Pairing, hero_slug, load_seo_data, payloads};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

mod common;
use common::{diff, repo};

const BARE_SHELL: &str = "<!doctype html>\n<html lang=\"th\">\n  <head>\n    <meta charset=\"UTF-8\" />\n  </head>\n  <body>\n    <div id=\"root\"></div>\n  </body>\n</html>\n";

fn pairs(rows: &[Pairing]) -> Value {
    json!(
        rows.iter()
            .map(|p| json!({"hero": p.hero, "wins": p.wins, "games": p.games, "ban_lift": p.ban_lift}))
            .collect::<Vec<_>>()
    )
}

fn facts_json(h: &HeroFacts) -> Value {
    let tips = |rows: &[rov_core::seo::ItemTip]| {
        json!(rows.iter().map(|t| json!({"item": t.item, "reason": t.reason, "heroes": t.heroes})).collect::<Vec<_>>())
    };
    json!({
        "name": h.name, "slug": h.slug, "lanes": h.lanes, "tier": h.tier, "lane_tiers": h.lane_tiers,
        "avatar": h.avatar, "card": h.card, "picks": h.picks, "wins": h.wins, "bans": h.bans,
        "pick_pct": h.pick_pct, "ban_pct": h.ban_pct, "counters": pairs(&h.counters),
        "strong_against": pairs(&h.strong_against), "allies": pairs(&h.allies),
        "duels": h.duels.iter().map(|d| json!({"opponent": d.opponent, "margins": d.margins})).collect::<Vec<_>>(),
        "items_against": tips(&h.items_against), "items_for": tips(&h.items_for), "indexable": h.indexable,
    })
}

fn text_eq(name: &str, want: &str, got: &[u8], failures: &mut Vec<String>) {
    let got = String::from_utf8_lossy(got);
    if want != got {
        let at = want.bytes().zip(got.bytes()).position(|(a, b)| a != b).unwrap_or(want.len().min(got.len()));
        let lo = at.saturating_sub(80);
        let cut = |s: &str| s.get(lo..(at + 80).min(s.len())).unwrap_or("<non-boundary>").to_string();
        failures.push(format!("{name}: differs at byte {at}\n  want: {}\n  got:  {}", cut(want), cut(&got)));
    }
}

#[test]
fn seo_matches_python() {
    let raw = std::fs::read_to_string(repo().join("tests/fixtures/rust_parity/seo.json")).unwrap();
    let fx: Value = serde_json::from_str(&raw).unwrap();
    let names: Vec<String> = serde_json::from_value(fx["hero_names"].clone()).unwrap();
    let details = build_hero_details(&repo(), &names);
    let cards: serde_json::Map<String, Value> =
        serde_json::from_str(&std::fs::read_to_string(repo().join("src/frontend/public/hero_cards.json")).unwrap())
            .unwrap();
    let data = load_seo_data(&repo(), &details, &cards, fx["updated_at"].as_str()).unwrap();

    let mut failures = Vec::new();
    let mut steps = 0;
    let summary = json!({
        "games": data.games, "years": [data.years.0, data.years.1],
        "last_game": data.last_game.map(|d| d.to_string()), "updated": data.updated.map(|d| d.to_string()),
    });
    let want_summary =
        json!({"games": fx["games"], "years": fx["years"], "last_game": fx["last_game"], "updated": fx["updated"]});
    diff(&want_summary, &summary, "summary", &mut failures, &mut steps);
    let by_slug: serde_json::Map<String, Value> = fx["by_slug"].as_object().unwrap().clone();
    for (slug, name) in &by_slug {
        if data.by_slug(slug).map(|h| h.name.as_str()) != name.as_str() {
            failures.push(format!("by_slug[{slug}]"));
        }
    }
    if by_slug.len() != data.by_slug.len() {
        failures.push(format!("by_slug size {} != {}", by_slug.len(), data.by_slug.len()));
    }
    let facts: Vec<Value> = data.heroes.values().map(facts_json).collect();
    diff(&fx["facts"], &json!(facts), "facts", &mut failures, &mut steps);
    for (name, slug) in fx["slugs"].as_object().unwrap() {
        if hero_slug(name) != slug.as_str().unwrap() {
            failures.push(format!("hero_slug({name}) = {}", hero_slug(name)));
        }
    }

    let (shell, css, startup) =
        (fx["shell"].as_str().unwrap(), fx["css"].as_str().unwrap(), fx["startup"].as_str().unwrap());
    text_eq(
        "tier_page",
        fx["tier_page"].as_str().unwrap(),
        &render_tier_list(shell, &data, css, startup),
        &mut failures,
    );
    text_eq("not_found", fx["not_found"].as_str().unwrap(), &render_not_found(shell, css), &mut failures);
    text_eq(
        "bare_not_found",
        fx["bare_not_found"].as_str().unwrap(),
        &render_not_found(BARE_SHELL, css),
        &mut failures,
    );
    text_eq("sitemap", fx["sitemap"].as_str().unwrap(), &render_sitemap(&data), &mut failures);
    for (name, want) in fx["counter_pages"].as_object().unwrap() {
        let html = render_counter(shell, &data, &data.heroes[name], css);
        if let Some(full) = want["html"].as_str() {
            text_eq(&format!("counter[{name}]"), full, &html, &mut failures);
        } else {
            let sha: String = Sha256::digest(&html).iter().map(|b| format!("{b:02x}")).collect();
            if sha != want["sha256"].as_str().unwrap() {
                failures.push(format!("counter[{name}]: hash differs"));
            }
        }
    }

    for (name, want) in fx["hero_counters"].as_object().unwrap() {
        diff(
            want,
            &payloads::hero_counters(&data, name).unwrap(),
            &format!("counters[{name}]"),
            &mut failures,
            &mut steps,
        );
    }
    if payloads::hero_counters(&data, "Nobody").is_some() {
        failures.push("unknown hero has counters".into());
    }
    diff(
        &fx["tier_stats"],
        &payloads::tier_stats(&data, &repo().join("data")).unwrap(),
        "tier_stats",
        &mut failures,
        &mut steps,
    );

    eprintln!("heroes={} mismatches={} float steps={steps}", facts.len(), failures.len());
    for f in failures.iter().take(30) {
        eprintln!("{f}");
    }
    assert!(failures.is_empty() && steps == 0);
}
