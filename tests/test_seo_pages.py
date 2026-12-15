"""Public SEO pages: /meta, /counter/{slug}, /sitemap.xml."""

import json
import re
from xml.etree import ElementTree

import pytest
from fastapi.testclient import TestClient

from src.backend.api import app, predictor
from src.backend.config import config
from src.backend.routes import seo
from src.backend.seo_data import HERO_REWORKS, MIN_GAMES, build_seo_data, hero_slug
from src.backend.seo_pages import LANE_TH, render_counter, render_tier_list
from src.ml.hero_releases import HERO_REWORKS as ML_HERO_REWORKS

client = TestClient(app, follow_redirects=False)
THAI_NAMES = ("mortos", "celica", "riktor", "kaine", "stuart", "helen")


def _json_ld(html: str) -> dict:
    blocks = re.findall(r'<script type="application/ld\+json">(.*?)</script>', html, re.S)
    assert len(blocks) == 1
    return json.loads(blocks[0])


def _match(blue, red, blue_win, bans=()):
    return {
        "blue_picks": blue,
        "red_picks": red,
        "blue_win": blue_win,
        "blue_bans": list(bans),
        "red_bans": [],
        "year": "2026",
        "date": "December 11, 2026 - 19:00",
    }


def _data(
    matches,
    names=("Aa", "Bb", "Cc"),
    margins=None,
    flips=None,
    *,
    pro_counters=None,
    pro_direct_lane=None,
    pro_synergies=None,
    pro_ban_lifts=None,
):
    heroes = [{"name": n, "lane": "Mid", "main_pro_lane": "Mid", "tier": "A"} for n in names]
    return build_seo_data(
        heroes,
        matches,
        margins or {},
        flips or {},
        "2026-12-12T09:20:42+00:00",
        pro_counters=pro_counters,
        pro_direct_lane=pro_direct_lane,
        pro_synergies=pro_synergies,
        pro_ban_lifts=pro_ban_lifts,
    )


SHELL = """<!doctype html><html><head>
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
</body></html>"""


def test_the_page_is_the_app_with_its_own_tags():
    data = _data([])
    html = render_counter(SHELL, data, data.heroes["Aa"], "/seo.css").decode()
    assert "Home" not in html and html.count("og:url") == html.count('rel="canonical"') == 1
    assert 'src="/assets/index-abc.js"' in html and 'name="viewport"' in html
    assert html.index('<div id="prerender">') < html.index('<div id="root"></div>')


def test_tier_list_links_every_hero_and_has_seo_tags():
    response = client.get("/tier")
    assert response.status_code == 200
    assert response.headers["content-type"] == "text/html; charset=utf-8"
    assert response.headers["cache-control"] == "no-cache"
    assert "script-src 'self'" in response.headers["content-security-policy"]
    html = response.text
    assert re.search(r'<script src="/seo-tier-startup\.js\?v=[0-9a-f]{8}"></script>', html.partition("</head>")[0])
    assert '<progress aria-labelledby="tier-preview-title"></progress>' in html
    assert '<div class="tier-pro-preview">' in html
    linked = re.findall(r'<li><a href="/counter/([a-z0-9-]+)">', html)
    assert len(linked) == 130
    assert set(linked) == {hero_slug(name) for name in predictor.hero_names}
    assert html.count('rel="canonical"') == html.count("<title>") == html.count('name="description"') == 1
    assert '<link rel="canonical" href="https://minidraft.app/tier">' in html
    assert 'href="/rank"' in html and 'href="/"' in html
    assert {node["@type"] for node in _json_ld(html)["@graph"]} == {"CollectionPage", "BreadcrumbList"}


def test_every_counter_page_renders_with_unique_tags():
    titles = set()
    images = set()
    for name in predictor.hero_names:
        slug = hero_slug(name)
        response = client.get(f"/counter/{slug}")
        assert response.status_code == 200, slug
        html = response.text
        assert html.count("<h1>") == 1
        assert f'<link rel="canonical" href="https://minidraft.app/counter/{slug}">' in html
        assert 'property="og:title"' in html and 'name="description"' in html
        assert html.count('<div id="root"></div>') == 1 and html.count('rel="canonical"') == 1
        assert (
            re.findall(
                r"<script(?! type=\"application/ld\+json\">)(?! type=\"module\" crossorigin src=\"/assets/)", html
            )
            == []
        )
        assert "None" not in html and "nan" not in re.findall(r"<dd>(.*?)</dd>", html)
        _json_ld(html)
        images.update(re.findall(r'<img src="([^"]+)"', html))
        images.update(re.findall(r'og:image" content="https://minidraft.app([^"]+)"', html))
        titles.add(re.search(r"<title>(.*?)</title>", html).group(1))
    assert len(titles) == 130
    assert len(images) > 260  # an avatar and a card per hero
    assert [url for url in images if client.get(url).status_code != 200] == []


@pytest.mark.parametrize("slug", ["florentino", *THAI_NAMES])
def test_counter_page_for_canonical_names(slug):
    response = client.get(f"/counter/{slug}")
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-cache"
    assert client.head(f"/counter/{slug}").status_code == 200


@pytest.mark.parametrize(
    ("raw", "target"),
    [
        ("arthur", "mortos"),
        ("brunhilda", "celica"),
        ("richter", "riktor"),
        ("batman", "kaine"),
        ("joker", "stuart"),
        ("payna", "helen"),
        ("Florentino", "florentino"),
        ("florentino/", "florentino"),
        ("kil-groth", "kilgroth"),
        ("flowborn", "flowborn-marksman"),
    ],
)
def test_aliases_redirect_to_the_canonical_page(raw, target):
    response = client.get(f"/counter/{raw}")
    assert response.status_code == 301
    assert response.headers["location"] == f"/counter/{target}"


def test_unknown_hero_is_a_404_page_that_echoes_nothing():
    for slug in ("not-a-hero", "florentino/extra", "<script>alert(1)</script>", "%22%3E%3Cimg", "//evil.example"):
        response = client.get(f"/counter/{slug}")
        assert response.status_code == 404, slug
        assert response.headers["content-type"].startswith("text/html")
        assert "noindex" in response.text
        assert "alert(1)" not in response.text and "evil" not in response.text
    for path in ("/counter", "/counter/", "/meta", "/tier/"):
        response = client.get(path)
        assert (response.status_code, response.headers["location"]) == (301, "/tier")


def test_sitemap_lists_exactly_the_indexable_pages():
    response = client.get("/sitemap.xml")
    assert response.status_code == 200
    assert "xml" in response.headers["content-type"]
    ns = {"s": "http://www.sitemaps.org/schemas/sitemap/0.9"}
    urls = ElementTree.fromstring(response.content).findall("s:url", ns)
    lastmod = {url.findtext("s:loc", namespaces=ns): url.findtext("s:lastmod", namespaces=ns) for url in urls}
    base = "https://minidraft.app"
    indexable = {
        f"{base}/counter/{hero_slug(name)}"
        for name in predictor.hero_names
        if "noindex" not in client.get(f"/counter/{hero_slug(name)}").text
    }
    assert 50 <= len(indexable) <= 130
    assert set(lastmod) == {f"{base}/", f"{base}/privacy", f"{base}/tier"} | indexable
    metadata = json.loads((config.paths.data_dir / "dataset_metadata.json").read_text(encoding="utf-8"))
    assert lastmod[f"{base}/tier"] == metadata["updated_at"][:10]
    assert lastmod[f"{base}/privacy"] is None


def test_robots_and_service_worker_leave_the_pages_alone():
    robots = client.get("/robots.txt").text
    assert "Allow: /tier" in robots and "Allow: /counter/" in robots
    assert "PRERENDERED_PATH" in client.get("/sw.js").text
    css = re.search(r'href="(/seo\.css\?v=[0-9a-f]{8})"', client.get("/tier").text).group(1)
    assert client.get(css).headers["cache-control"] == "public, max-age=86400"


def test_listed_counters_match_the_game_records():
    """Recount one pairing straight from the match file."""
    matches = json.loads(config.paths.matches_training_path.read_text(encoding="utf-8"))
    hero = seo._data().heroes["Florentino"]
    assert hero.counters
    for pairing in hero.counters:
        games = wins = 0
        for match in matches:
            for own, other, won in (
                (match["blue_picks"], match["red_picks"], match["blue_win"] == 1),
                (match["red_picks"], match["blue_picks"], match["blue_win"] == 0),
            ):
                if pairing.hero in own and "Florentino" in other:
                    games += 1
                    wins += won
        assert (pairing.wins, pairing.games) == (wins, games)
        html = client.get("/counter/florentino").text
        if pairing.is_ban_counter:
            assert pairing.ban_lift is not None and pairing.ban_lift >= 1.0
            assert "โปรแบนหนี" in html
        else:
            assert games >= MIN_GAMES and wins * 2 > games
            assert f"ชนะ {wins} จาก {games} เกม" in html


def test_pairings_need_enough_games_and_a_winning_record():
    matches = [_match(["Aa"], ["Bb"], 1, bans=["Cc"])] * 12 + [_match(["Aa"], ["Cc"], 1)] * 9
    data = _data(matches)
    aa, bb, cc = (data.heroes[n] for n in ("Aa", "Bb", "Cc"))
    assert [(p.hero, p.wins, p.games) for p in aa.strong_against] == [("Bb", 12, 12)]  # 9 games vs Cc: too few
    assert aa.counters == [] and cc.counters == []
    assert [(p.hero, p.wins, p.games) for p in bb.counters] == [("Aa", 12, 12)]
    assert (cc.bans, cc.win_pct, bb.win_pct) == (12, None, 0.0)
    assert not aa.indexable  # one known opponent is not a guide
    even = _data([_match(["Aa"], ["Bb"], i % 2) for i in range(20)]).heroes["Aa"]
    assert even.counters == [] and even.strong_against == []


def test_duels_use_the_lane_shown_on_the_page():
    data = seo._data()
    for hero in data.heroes.values():
        assert all(data.heroes[duel.opponent].lanes[0] == hero.lanes[0] for duel in hero.duels), hero.name
        assert hero.duels, hero.name


def test_dynamic_text_is_escaped():
    evil = "</script><b>x&"
    data = _data(
        [_match([evil], ["Bb"], 1)] * 12,
        names=(evil, "Bb"),
        margins={("Bb", evil): (20.0, 0.0, -20.0, True)},
        flips={("Bb", evil): (50.0, "<i>item</i>", "<u>why</u>")},
    )
    for html in (render_tier_list(SHELL, data, "/seo.css"), render_counter(SHELL, data, data.heroes["Bb"], "/seo.css")):
        text = html.decode()
        assert "<b>x&" not in text and "<i>item" not in text and "<u>why" not in text
        _json_ld(text)
    duel = render_counter(SHELL, data, data.heroes["Bb"], "/seo.css").decode()
    assert [duel.index(word) for word in (">ได้เปรียบ<", ">สูสี<", ">เสียเปรียบ<")] == sorted(
        duel.index(word) for word in (">ได้เปรียบ<", ">สูสี<", ">เสียเปรียบ<")
    )


def test_missing_data_files_still_render():
    data = _data([])
    assert data.last_game is None and not any(hero.indexable for hero in data.heroes.values())
    assert "noindex" in render_counter(SHELL, data, data.heroes["Aa"], "/seo.css").decode()
    assert render_tier_list(SHELL, data, "/seo.css")


def test_reworked_heroes_exclude_pre_rework_games():
    old_match = {**_match(["Preyta", "Cc"], ["Bb"], 1, bans=[]), "date": "September 20, 2026 - 14:00"}
    old_ban = {**_match(["Cc"], ["Bb"], 1, bans=["Preyta"]), "date": "2026-09-21"}
    new_win = {**_match(["Preyta", "Cc"], ["Bb"], 1), "date": "September 24, 2026 - 14:00"}
    new_ban = {**_match(["Cc"], ["Bb"], 0, bans=["Preyta"]), "date": "2026-09-25"}
    # 12 pre-rework games where Preyta wins (+1 ban) and 11 post-rework games (10 Preyta picks, 1 Preyta ban).
    matches = [old_match] * 12 + [old_ban] + [new_win] * 10 + [new_ban]
    data = _data(matches, names=("Preyta", "Bb", "Cc"))
    preyta, bb = data.heroes["Preyta"], data.heroes["Bb"]

    assert (preyta.picks, preyta.wins, preyta.bans) == (10, 10, 1)
    assert preyta.pick_pct == pytest.approx(100.0 * 10 / 11)
    assert preyta.ban_pct == pytest.approx(100.0 * 1 / 11)
    assert [(p.hero, p.wins, p.games) for p in preyta.strong_against] == [("Bb", 10, 10)]
    assert [(p.hero, p.wins, p.games) for p in preyta.allies] == [("Cc", 10, 10)]
    assert [(p.hero, p.wins, p.games) for p in bb.counters] == [("Cc", 23, 24), ("Preyta", 10, 10)]
    # Bb vs Cc keeps all 24 games (pre-rework only removes the reworked hero from that game).
    assert bb.allies == []
    assert data.heroes["Cc"].strong_against[0].games == 24


def test_hero_reworks_matches_ml_source():
    assert {name: cutoff.isoformat() for name, cutoff in HERO_REWORKS.items()} == ML_HERO_REWORKS


def test_hero_counters_match_the_public_page():
    """The Tier List inside the app shows the same facts as /counter/{slug}."""
    data = seo._data()
    for name in predictor.hero_names:
        response = client.get(f"/heroes/{name}/counters")
        assert response.status_code == 200, name
        assert response.headers["cache-control"] == "public, no-cache"
        body, facts = response.json(), data.heroes[name]
        assert (body["hero"], body["tier"], body["lanes"]) == (name, facts.tier, list(facts.lanes))
        assert list(body["lane_tiers"]) == body["lanes"] and body["lane_tiers"][body["lanes"][0]] == body["tier"]
        assert body["win_pct"] == facts.win_pct and body["picks"] == facts.picks
        for key in ("counters", "strong_against", "allies"):
            assert [(row["hero"], row["wins"], row["games"]) for row in body[key]] == [
                (row.hero, row.wins, row.games) for row in getattr(facts, key)
            ]
        for key in ("items_against", "items_for"):
            assert [(tip["item"], tip["reason"], tuple(tip["heroes"])) for tip in body[key]] == [
                (tip.item, tip.reason, tip.heroes) for tip in getattr(facts, key)
            ]
        html = client.get(f"/counter/{facts.slug}").text
        assert " · ".join(f"{LANE_TH[lane]} Tier {tier}" for lane, tier in body["lane_tiers"].items()) in html
        shown = re.findall(r"<td[^>]*>(ได้เปรียบ|เสียเปรียบ|สูสี)</td>", html)
        words = {"ahead": "ได้เปรียบ", "behind": "เสียเปรียบ", "even": "สูสี"}
        assert shown == [words[verdict] for duel in body["duels"] for verdict in duel["verdicts"]]
    assert client.get("/heroes/not-a-hero/counters").status_code == 404


def test_tier_stats_endpoint_serves_cached_draft_stats_with_etag():
    import csv

    response = client.get("/tier/stats")
    assert response.status_code == 200
    assert response.headers["cache-control"] == "public, no-cache"
    etag = response.headers.get("etag")
    assert etag

    not_modified = client.get("/tier/stats", headers={"If-None-Match": etag})
    assert not_modified.status_code == 304

    body = response.json()
    assert body["games"] > 0
    assert len(body["heroes"]) == 130

    with (config.paths.data_dir / "hero_draft_stats.csv").open(encoding="utf-8-sig", newline="") as f:
        csv_rows = {row["name"]: row for row in csv.DictReader(f)}

    for name in ("Airi", "Astrid", "Zanis"):
        expected_pb = round(float(csv_rows[name]["eligible_presence_pct"]), 1)
        assert body["heroes"][name]["presence_pct"] == expected_pb


def test_counter_ranking_uses_baseline_winrate_lift():
    """A globally dominant hero that underperforms its baseline vs Target should rank below a true counter."""
    matches = (
        [_match(["Op"], ["Fodder"], 1)] * 40
        + [_match(["Spec"], ["Fodder"], 0)] * 40
        + [_match(["Target"], ["Fodder"], 1)] * 24
        + [_match(["Op"], ["Target"], 1)] * 9
        + [_match(["Op"], ["Target"], 0)] * 3
        + [_match(["Spec"], ["Target"], 1)] * 8
        + [_match(["Spec"], ["Target"], 0)] * 4
    )
    data = _data(matches, names=("Target", "Op", "Spec", "Fodder"))
    assert [p.hero for p in data.heroes["Target"].counters] == ["Spec", "Op"]


def test_counter_ranking_uses_mechanical_duel_margins():
    """Equal pro records break in favor of the hero with positive 1v1 combat margins."""
    matches = (
        [_match(["DuelWin"], ["Target"], 1)] * 8
        + [_match(["DuelWin"], ["Target"], 0)] * 4
        + [_match(["DuelLose"], ["Target"], 1)] * 8
        + [_match(["DuelLose"], ["Target"], 0)] * 4
    )
    margins = {
        ("DuelWin", "Target"): (35.0, 40.0, 45.0, True),
        ("DuelLose", "Target"): (-35.0, -40.0, -45.0, True),
    }
    data = _data(matches, names=("Target", "DuelWin", "DuelLose"), margins=margins)
    assert [p.hero for p in data.heroes["Target"].counters] == ["DuelWin", "DuelLose"]


def test_counter_ranking_boosts_with_pro_intelligence_csvs_and_enforces_min_games():
    """Pro CSV lifts promote qualifying pairs; protective-ban counters bypass MIN_GAMES while unbanned <10 pairs stay excluded."""
    matches = (
        [_match(["Other", "AllyTop"], ["Target"], 1)] * 8
        + [_match(["Other"], ["Target"], 0)] * 4
        + [_match(["CsvCounter", "AllyCsv"], ["Target"], 1)] * 7
        + [_match(["CsvCounter"], ["Target"], 0)] * 5
        + [_match(["LowGames"], ["Target"], 1)] * 6
        + [_match(["LowGames"], ["Target"], 0)] * 1
        + [_match(["BanOut"], ["Target"], 1)] * 2
        + [_match(["BanOut"], ["Target"], 0)] * 2
        + [_match(["Target", "AllyTop"], ["Fodder"], 1)] * 8
        + [_match(["Target", "AllyTop"], ["Fodder"], 0)] * 4
        + [_match(["Target", "AllyCsv"], ["Fodder"], 1)] * 7
        + [_match(["Target", "AllyCsv"], ["Fodder"], 0)] * 5
    )
    data = _data(
        matches,
        names=("Target", "Other", "CsvCounter", "LowGames", "BanOut", "AllyTop", "AllyCsv", "Fodder"),
        pro_counters={("CsvCounter", "Target"): 0.22, ("LowGames", "Target"): 0.30, ("BanOut", "Target"): 0.16},
        pro_ban_lifts={("BanOut", "Target"): 2.1},
        pro_synergies={("Target", "AllyCsv"): 0.18, ("AllyCsv", "Target"): 0.18},
    )
    counters = [(p.hero, p.wins, p.games, p.ban_lift) for p in data.heroes["Target"].counters]
    assert "LowGames" not in [hero for hero, _, _, _ in counters]
    assert counters[0] == ("CsvCounter", 7, 12, None)
    assert ("BanOut", 2, 4, 2.1) in counters
    assert [p.hero for p in data.heroes["Target"].allies[:2]] == ["AllyCsv", "AllyTop"]


def test_omen_includes_protective_ban_counters():
    """Omen lists Mina and Florentino as counters via protective-ban censorship even with <10 games."""
    response = client.get("/heroes/Omen/counters")
    assert response.status_code == 200
    by_hero = {row["hero"]: row for row in response.json()["counters"]}
    assert "Mina" in by_hero and by_hero["Mina"]["ban_lift"] >= 2.0
    assert "Florentino" in by_hero and by_hero["Florentino"]["ban_lift"] >= 1.5
    html = client.get("/counter/omen").text
    assert "โปรแบนหนี" in html
    assert "กลับ Tier List" in html
