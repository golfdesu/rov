"""Pages of the app that search engines read too: /tier, /counter/{slug} and /sitemap.xml.

Both return the app with the page's content already in the HTML. GET /heroes/{hero}/counters gives the app the
same facts as JSON.

Included by src.backend.api after auth. Pages are the same for every visitor and the files behind them only
change with a deploy, so each page is rendered once per version of index.html. Import src.backend.api first, not this module.
"""

import csv
import hashlib
import json
import threading
from functools import lru_cache

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import RedirectResponse

from src.backend.api import get_dataset_metadata, hero_details_cache, predictor, revalidated_json
from src.backend.config import config
from src.backend.ranked_assistant import _load_mechanical_matchup_index
from src.backend.routes.auth import _read_public_text_asset
from src.backend.schemas import (
    HeroCountersResponse,
    HeroDuelSchema,
    HeroItemTipSchema,
    HeroPairingSchema,
    TierHeroStatSchema,
    TierStatsResponse,
)
from src.backend.seo_data import MIN_GAMES, ItemTip, Pairing, SeoData, build_seo_data, hero_slug
from src.backend.seo_pages import (
    counter_path,
    duel_verdict,
    render_counter,
    render_not_found,
    render_sitemap,
    render_tier_list,
)

router = APIRouter()

_CACHE = {"Cache-Control": "public, max-age=3600"}
_PAGE_CACHE = {"Cache-Control": "no-cache"}  # like every page of the app: the HTML names the hashed bundles
# Used when the frontend is not built (tests, API-only runs).
_BARE_SHELL = '<!doctype html>\n<html lang="th">\n  <head>\n    <meta charset="UTF-8" />\n  </head>\n  <body>\n    <div id="root"></div>\n  </body>\n</html>\n'
_HTML = "text/html; charset=utf-8"
_data_lock = threading.Lock()


def _load_pro_matchup_intelligence() -> tuple[
    dict[tuple[str, str], float],
    dict[tuple[str, str], float],
    dict[tuple[str, str], float],
    dict[tuple[str, str], float],
]:
    pro_counters: dict[tuple[str, str], float] = {}
    pro_direct_lane: dict[tuple[str, str], float] = {}
    pro_synergies: dict[tuple[str, str], float] = {}
    pro_ban_lifts: dict[tuple[str, str], float] = {}

    def _read_rows(path):
        if not path.is_file():
            return []
        with path.open(encoding="utf-8-sig", newline="") as handle:
            return list(csv.DictReader(handle))

    for path, target_col, lift_col, dest in (
        (config.paths.pro_counter_matchups_path, "Target_Enemy_Hero", "Counter_Delta2_Lift", pro_counters),
        (config.paths.pro_direct_lane_counters_path, "Lane_Opponent", "InLane_Delta2_Lift", pro_direct_lane),
    ):
        for row in _read_rows(path):
            key = (row["Counter_Hero"].strip(), row[target_col].strip())
            val = float(row[lift_col])
            dest[key] = max(dest.get(key, val), val)
            if float(row.get("Censored_Ban_Equiv") or 0.0) > 0.0:
                ban_lift = float(row.get("Protective_Ban_Lift") or 0.0)
                if ban_lift >= 1.0:
                    pro_ban_lifts[key] = max(pro_ban_lifts.get(key, ban_lift), ban_lift)

    for row in _read_rows(config.paths.pro_synergy_combos_path):
        a = row["Hero_A"].strip()
        b = row["Hero_B"].strip()
        val = float(row["Synergy_Delta2_Lift"])
        for pair in ((a, b), (b, a)):
            pro_synergies[pair] = max(pro_synergies.get(pair, val), val)

    return pro_counters, pro_direct_lane, pro_synergies, pro_ban_lifts


@lru_cache(maxsize=1)
def _build_data() -> SeoData:
    path = config.paths.matches_training_path
    matches = json.loads(path.read_text(encoding="utf-8")) if path.is_file() else []
    margins, flips = _load_mechanical_matchup_index()
    pro_counters, pro_direct_lane, pro_synergies, pro_ban_lifts = _load_pro_matchup_intelligence()
    cards = json.loads(_read_public_text_asset("hero_cards.json") or "{}")
    heroes = [{**hero, "card_url": cards.get(hero["name"])} for hero in hero_details_cache]
    updated_at = (get_dataset_metadata() or {}).get("updated_at")
    return build_seo_data(
        heroes,
        matches,
        margins,
        flips,
        updated_at,
        pro_counters=pro_counters,
        pro_direct_lane=pro_direct_lane,
        pro_synergies=pro_synergies,
        pro_ban_lifts=pro_ban_lifts,
    )


def _data() -> SeoData:
    with _data_lock:  # the first requests after a start must not each parse the match file
        return _build_data()


@lru_cache(maxsize=2)
def _asset_href(name: str) -> str:
    content = _read_public_text_asset(name) or ""
    return f"/{name}?v={hashlib.sha256(content.encode()).hexdigest()[:8]}"


def _shell() -> str:
    return _read_public_text_asset("index.html") or _BARE_SHELL


@lru_cache(maxsize=2)
def _tier_page(shell: str) -> bytes:
    return render_tier_list(shell, _data(), _asset_href("seo.css"), _asset_href("seo-tier-startup.js"))


@lru_cache(maxsize=256)
def _counter_page(shell: str, slug: str) -> bytes:
    data = _data()
    return render_counter(shell, data, data.by_slug[slug], _asset_href("seo.css"))


@router.api_route("/tier", methods=["GET", "HEAD"], include_in_schema=False)
def tier_page():
    return Response(_tier_page(_shell()), media_type=_HTML, headers=_PAGE_CACHE)


@router.api_route("/tier/", methods=["GET", "HEAD"], include_in_schema=False)
@router.api_route("/meta", methods=["GET", "HEAD"], include_in_schema=False)
@router.api_route("/counter", methods=["GET", "HEAD"], include_in_schema=False)
@router.api_route("/counter/", methods=["GET", "HEAD"], include_in_schema=False)
def tier_redirect():
    return RedirectResponse("/tier", status_code=301, headers=_CACHE)


@router.api_route("/counter/{slug:path}", methods=["GET", "HEAD"], include_in_schema=False)
def counter_page(slug: str):
    data = _data()
    if slug in data.by_slug:
        return Response(_counter_page(_shell(), slug), media_type=_HTML, headers=_PAGE_CACHE)
    # Old names, capitals, spaces and a trailing slash move to the one canonical URL.
    try:
        names = predictor.resolve_heroes([slug]) if "/" not in slug.rstrip("/") else []
    except ValueError:
        names = []
    hero = data.by_slug.get(hero_slug(names[0])) if names else None
    if hero is None:
        return Response(
            render_not_found(_shell(), _asset_href("seo.css")), status_code=404, media_type=_HTML, headers=_PAGE_CACHE
        )
    return RedirectResponse(counter_path(hero), status_code=301, headers=_CACHE)


@lru_cache(maxsize=256)
def _hero_counters_payload(hero: str) -> tuple[bytes, str] | None:
    data = _data()
    facts = data.heroes.get(hero)
    if facts is None:
        return None

    def pairings(rows: list[Pairing]) -> list[HeroPairingSchema]:
        return [HeroPairingSchema(hero=row.hero, wins=row.wins, games=row.games, ban_lift=row.ban_lift) for row in rows]

    def items(rows: list[ItemTip]) -> list[HeroItemTipSchema]:
        return [HeroItemTipSchema(item=row.item, reason=row.reason, heroes=list(row.heroes)) for row in rows]

    body = HeroCountersResponse(
        hero=facts.name,
        tier=facts.tier,
        lanes=list(facts.lanes),
        lane_tiers=facts.lane_tiers,
        win_pct=facts.win_pct,
        pick_pct=facts.pick_pct,
        ban_pct=facts.ban_pct,
        picks=facts.picks,
        games=data.games,
        first_year=data.years[0],
        last_year=data.years[1],
        last_game=data.last_game.isoformat() if data.last_game else None,
        counters=pairings(facts.counters),
        strong_against=pairings(facts.strong_against),
        allies=pairings(facts.allies),
        duels=[
            HeroDuelSchema(opponent=duel.opponent, verdicts=[duel_verdict(margin) for margin in duel.margins])
            for duel in facts.duels
        ],
        items_against=items(facts.items_against),
        items_for=items(facts.items_for),
    )
    payload = body.model_dump_json().encode()
    etag = f'W/"{hashlib.sha256(payload).hexdigest()[:20]}"'
    return payload, etag


@router.get("/heroes/{hero}/counters", response_model=HeroCountersResponse)
def hero_counters(hero: str, request: Request) -> Response:
    cached = _hero_counters_payload(hero)
    if cached is None:
        raise HTTPException(status_code=404, detail="unknown_hero")
    payload, etag = cached
    return revalidated_json(request, payload, etag=etag)


@lru_cache(maxsize=1)
def _tier_stats_payload() -> tuple[bytes, str]:
    data = _data()
    stats: dict[str, TierHeroStatSchema] = {}
    csv_path = config.paths.data_dir / "hero_draft_stats.csv"
    if csv_path.is_file():
        with csv_path.open(encoding="utf-8-sig", newline="") as f:
            for row in csv.DictReader(f):
                name = str(row.get("name") or "").strip()
                if not name:
                    continue
                picks = int(float(row.get("picks") or 0))
                win_raw = row.get("win_rate_pct")
                win_pct = round(float(win_raw), 1) if picks >= MIN_GAMES and win_raw not in (None, "") else None
                pick_pct = round(float(row.get("pick_rate_pct") or 0.0), 1)
                ban_pct = round(float(row.get("ban_rate_pct") or 0.0), 1)
                presence_pct = round(
                    float(row.get("eligible_presence_pct") or row.get("presence_pct") or 0.0),
                    1,
                )
                stats[name] = TierHeroStatSchema(
                    win_pct=win_pct,
                    pick_pct=pick_pct,
                    ban_pct=ban_pct,
                    presence_pct=presence_pct,
                    picks=picks,
                )
    body = TierStatsResponse(
        games=data.games,
        first_year=data.years[0],
        last_year=data.years[1],
        last_game=data.last_game.isoformat() if data.last_game else None,
        heroes=stats,
    )
    payload = body.model_dump_json().encode()
    etag = f'W/"{hashlib.sha256(payload).hexdigest()[:20]}"'
    return payload, etag


@router.get("/tier/stats", response_model=TierStatsResponse)
def tier_stats(request: Request) -> Response:
    payload, etag = _tier_stats_payload()
    return revalidated_json(request, payload, etag=etag)


@router.api_route("/sitemap.xml", methods=["GET", "HEAD"], include_in_schema=False)
def sitemap_xml():
    return Response(render_sitemap(_data()), media_type="application/xml; charset=utf-8", headers=_CACHE)
