"""Public SEO pages on the Rust server: /tier, /counter/{slug}, /sitemap.xml and the counters API.

The page-building rules on hand-made match lists (thresholds, ranking, rework cut-offs, escaping, the app shell)
are Rust tests in server/rov-core/tests/seo_rules.rs; seo_parity.rs checks every hero's facts and HTML against
the Python reference.
"""

import csv
import json
import re
from xml.etree import ElementTree

import pytest

from src.ml.hero_releases import HERO_REWORKS as ML_HERO_REWORKS
from tests.rust_backend import ROOT, fresh_ip

THAI_NAMES = ("mortos", "celica", "riktor", "kaine", "stuart", "helen")
DATA_DIR = ROOT / "data"
MIN_GAMES = 10
LANE_TH = {"DS_Lane": "ออฟเลน", "Jungle": "ป่า", "Mid": "เลนกลาง", "Dragon_Lane": "เลนแครี่", "Roam": "โรมมิ่ง"}


class _Client:
    """The shared client, with a new client address per request so per-IP limits never trip."""

    def __init__(self, inner):
        self.inner = inner

    def get(self, url, **kwargs):
        return self.inner.get(url, headers={**fresh_ip(), **kwargs.pop("headers", {})}, **kwargs)

    def head(self, url, **kwargs):
        return self.inner.head(url, headers=fresh_ip(), **kwargs)


@pytest.fixture(scope="module")
def client(shared_backend):
    return _Client(shared_backend[0])


@pytest.fixture(scope="module")
def hero_names(client):
    return client.get("/heroes").json()["heroes"]


@pytest.fixture(scope="module")
def counters(client, hero_names):
    """/heroes/{name}/counters for every hero."""
    return {name: client.get(f"/heroes/{name}/counters").json() for name in hero_names}


def hero_slug(name: str) -> str:
    return re.sub("[^a-z0-9]+", "-", name.lower().replace("'", "")).strip("-")


def _json_ld(html: str) -> dict:
    blocks = re.findall(r'<script type="application/ld\+json">(.*?)</script>', html, re.S)
    assert len(blocks) == 1
    return json.loads(blocks[0])


def test_tier_list_links_every_hero_and_has_seo_tags(client, hero_names):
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
    assert set(linked) == {hero_slug(name) for name in hero_names}
    assert html.count('rel="canonical"') == html.count("<title>") == html.count('name="description"') == 1
    assert '<link rel="canonical" href="https://minidraft.app/tier">' in html
    assert 'href="/rank"' in html and 'href="/"' in html
    assert {node["@type"] for node in _json_ld(html)["@graph"]} == {"CollectionPage", "BreadcrumbList"}


def test_every_counter_page_renders_with_unique_tags(client, hero_names):
    titles = set()
    images = set()
    for name in hero_names:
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
    assert len(images) >= 260  # an avatar and a card per hero
    assert [url for url in images if client.get(url).status_code != 200] == []


@pytest.mark.parametrize("slug", ["florentino", *THAI_NAMES])
def test_counter_page_for_canonical_names(client, slug):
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
def test_aliases_redirect_to_the_canonical_page(client, raw, target):
    response = client.get(f"/counter/{raw}")
    assert response.status_code == 301
    assert response.headers["location"] == f"/counter/{target}"


def test_unknown_hero_is_a_404_page_that_echoes_nothing(client):
    for slug in ("not-a-hero", "florentino/extra", "<script>alert(1)</script>", "%22%3E%3Cimg", "//evil.example"):
        response = client.get(f"/counter/{slug}")
        assert response.status_code == 404, slug
        assert response.headers["content-type"].startswith("text/html")
        assert "noindex" in response.text
        assert "alert(1)" not in response.text and "evil" not in response.text
    for path in ("/counter", "/counter/", "/tier/"):
        response = client.get(path)
        assert (response.status_code, response.headers["location"]) == (301, "/tier")
    meta_redirect = client.get("/meta/")
    assert (meta_redirect.status_code, meta_redirect.headers["location"]) == (301, "/meta")
    pro_pools_redirect = client.get("/pro-pools/")
    assert (pro_pools_redirect.status_code, pro_pools_redirect.headers["location"]) == (301, "/pro-pools")


def test_meta_explorer_page_and_api(client):
    page = client.get("/meta")
    assert page.status_code == 200
    assert page.headers["content-type"].startswith("text/html")
    assert 'id="prerender"' in page.text
    assert 'rel="canonical" href="https://minidraft.app/meta"' in page.text

    res = client.get("/meta/explorer?league=RPL")
    assert res.status_code == 200
    data = res.json()
    assert data["league"] == "RPL"
    assert data["heroes"] and data["duos"] and data["counters"]
    assert client.get("/meta/explorer?league=BAD").status_code == 422


def test_pro_pools_page_and_api(client):
    page = client.get("/pro-pools")
    assert page.status_code == 200
    assert page.headers["content-type"].startswith("text/html")
    assert 'id="prerender"' in page.text
    assert 'rel="canonical" href="https://minidraft.app/pro-pools"' in page.text

    res = client.get("/meta/pro-pools")
    assert res.status_code == 200
    etag = res.headers["etag"]
    assert client.get("/meta/pro-pools", headers={"If-None-Match": etag}).status_code == 304
    data = res.json()
    assert data["season"] == 2026
    assert data["total_games"] == 1997
    assert len(data["teams"]) == 28
    assert len(data["lane_pools"]) >= 435


def test_sitemap_lists_exactly_the_indexable_pages(client, hero_names):
    response = client.get("/sitemap.xml")
    assert response.status_code == 200
    assert "xml" in response.headers["content-type"]
    ns = {"s": "http://www.sitemaps.org/schemas/sitemap/0.9"}
    urls = ElementTree.fromstring(response.content).findall("s:url", ns)
    lastmod = {url.findtext("s:loc", namespaces=ns): url.findtext("s:lastmod", namespaces=ns) for url in urls}
    base = "https://minidraft.app"
    indexable = {
        f"{base}/counter/{hero_slug(name)}"
        for name in hero_names
        if "noindex" not in client.get(f"/counter/{hero_slug(name)}").text
    }
    assert 50 <= len(indexable) <= 130
    assert (
        set(lastmod) == {f"{base}/", f"{base}/privacy", f"{base}/tier", f"{base}/meta", f"{base}/pro-pools"} | indexable
    )
    metadata = json.loads((DATA_DIR / "dataset_metadata.json").read_text(encoding="utf-8"))
    pro_pools_doc = json.loads((DATA_DIR / "pro_hero_pools_2026.json").read_text(encoding="utf-8"))
    assert lastmod[f"{base}/tier"] == metadata["updated_at"][:10]
    assert lastmod[f"{base}/meta"] == metadata["updated_at"][:10]
    assert lastmod[f"{base}/pro-pools"] == pro_pools_doc["source_updated_at"]
    assert lastmod[f"{base}/privacy"] is None


def test_robots_and_service_worker_leave_the_pages_alone(client):
    robots = client.get("/robots.txt").text
    assert "Allow: /tier" in robots and "Allow: /counter/" in robots
    assert "PRERENDERED_PATH" in client.get("/sw.js").text
    css = re.search(r'href="(/seo\.css\?v=[0-9a-f]{8})"', client.get("/tier").text).group(1)
    assert client.get(css).headers["cache-control"] == "public, max-age=86400"


def test_listed_counters_match_the_game_records(client, counters):
    """Recount one pairing straight from the match file."""
    matches = json.loads((DATA_DIR / "matches_training.json").read_text(encoding="utf-8"))
    listed = counters["Florentino"]["counters"]
    assert listed
    html = client.get("/counter/florentino").text
    for pairing in listed:
        games = wins = 0
        for match in matches:
            for own, other, won in (
                (match["blue_picks"], match["red_picks"], match["blue_win"] == 1),
                (match["red_picks"], match["blue_picks"], match["blue_win"] == 0),
            ):
                if pairing["hero"] in own and "Florentino" in other:
                    games += 1
                    wins += won
        assert (pairing["wins"], pairing["games"]) == (wins, games)
        lift = pairing["ban_lift"]
        if lift is not None and (games < MIN_GAMES or wins * 2 <= games):  # a protective-ban counter
            assert lift >= 1.0
            assert "โปรแบนหนี" in html
        else:
            assert games >= MIN_GAMES and wins * 2 > games
            assert f"ชนะ {wins} จาก {games} เกม" in html


def test_duels_use_the_lane_shown_on_the_page(counters):
    for name, hero in counters.items():
        assert hero["duels"], name
        assert all(counters[duel["opponent"]]["lanes"][0] == hero["lanes"][0] for duel in hero["duels"]), name


def test_hero_reworks_matches_ml_source():
    """Serving and training agree on when a reworked hero's games start counting."""
    source = (ROOT / "server" / "rov-core" / "src" / "dates.rs").read_text(encoding="utf-8")
    served = re.findall(
        r'\("(\w+)", \((\d{4}), (\d+), (\d+)\)\)', source.partition("pub const HERO_REWORKS")[2].partition("];")[0]
    )
    assert {name: f"{y}-{int(m):02d}-{int(d):02d}" for name, y, m, d in served} == ML_HERO_REWORKS


def test_hero_counters_match_the_public_page(client, hero_names, counters):
    """The Tier List inside the app shows the same facts as /counter/{slug}."""
    for name in hero_names:
        response = client.get(f"/heroes/{name}/counters")
        assert response.status_code == 200, name
        assert response.headers["cache-control"] == "public, no-cache"
        body = response.json()
        assert body["hero"] == name
        assert list(body["lane_tiers"]) == body["lanes"] and body["lane_tiers"][body["lanes"][0]] == body["tier"]
        html = client.get(f"/counter/{hero_slug(name)}").text
        for row in body["counters"]:
            if row["ban_lift"] is None:
                assert f"ชนะ {row['wins']} จาก {row['games']} เกม" in html, (name, row["hero"])
        assert " · ".join(f"{LANE_TH[lane]} Tier {tier}" for lane, tier in body["lane_tiers"].items()) in html
        shown = re.findall(r"<td[^>]*>(ได้เปรียบ|เสียเปรียบ|สูสี)</td>", html)
        words = {"ahead": "ได้เปรียบ", "behind": "เสียเปรียบ", "even": "สูสี"}
        assert shown == [words[verdict] for duel in body["duels"] for verdict in duel["verdicts"]]
    assert client.get("/heroes/not-a-hero/counters").status_code == 404


def test_tier_stats_endpoint_serves_cached_draft_stats_with_etag(client):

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

    with (DATA_DIR / "hero_draft_stats.csv").open(encoding="utf-8-sig", newline="") as f:
        csv_rows = {row["name"]: row for row in csv.DictReader(f)}

    for name in ("Airi", "Astrid", "Zanis"):
        expected_pb = round(float(csv_rows[name]["eligible_presence_pct"]), 1)
        assert body["heroes"][name]["presence_pct"] == expected_pb


def test_omen_includes_protective_ban_counters(client, counters):
    """Low-sample counters still surface via protective-ban censorship (Mina vs Omen, Florentino vs Skud)."""
    response = client.get("/heroes/Omen/counters")
    assert response.status_code == 200
    by_hero = {row["hero"]: row for row in response.json()["counters"]}
    assert "Mina" in by_hero and by_hero["Mina"]["ban_lift"] >= 2.0
    html = client.get("/counter/omen").text
    assert "โปรแบนหนี" in html
    assert "กลับ Tier List" in html

    skud_res = client.get("/heroes/Skud/counters")
    assert skud_res.status_code == 200
    skud_by_hero = {row["hero"]: row for row in skud_res.json()["counters"]}
    assert "Florentino" in skud_by_hero and skud_by_hero["Florentino"]["ban_lift"] >= 1.5
