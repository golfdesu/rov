"""Record the SEO pages' facts, HTML and JSON payloads from the Python backend for the Rust parity test.

    python scripts/rust_parity/dump_seo.py

Writes tests/fixtures/rust_parity/seo.json. Inputs are pinned so both sides read the same files: the served hero
catalog, src/frontend/public/hero_cards.json, data/dataset_metadata.json and the shell src/frontend/index.html
(stored in the fixture). Counter pages are stored whole for a few heroes and as SHA-256 for the rest.
"""

from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

import src.backend.api as api
import src.backend.routes.seo as seo_routes
from src.backend.ranked_assistant import _load_mechanical_matchup_index
from src.backend.seo_data import build_seo_data, hero_slug
from src.backend.seo_pages import render_counter, render_not_found, render_sitemap, render_tier_list

OUT = ROOT / "tests" / "fixtures" / "rust_parity" / "seo.json"
CSS = "/seo.css?v=1a2b3c4d"
STARTUP = "/seo-tier-startup.js?v=5e6f7a8b"
FULL_PAGES = 6


def facts_json(h) -> dict:
    def pairs(rows):
        return [{"hero": p.hero, "wins": p.wins, "games": p.games, "ban_lift": p.ban_lift} for p in rows]

    def tips(rows):
        return [{"item": t.item, "reason": t.reason, "heroes": list(t.heroes)} for t in rows]

    return {
        "name": h.name,
        "slug": h.slug,
        "lanes": list(h.lanes),
        "tier": h.tier,
        "lane_tiers": h.lane_tiers,
        "avatar": h.avatar,
        "card": h.card,
        "picks": h.picks,
        "wins": h.wins,
        "bans": h.bans,
        "pick_pct": h.pick_pct,
        "ban_pct": h.ban_pct,
        "counters": pairs(h.counters),
        "strong_against": pairs(h.strong_against),
        "allies": pairs(h.allies),
        "duels": [{"opponent": d.opponent, "margins": list(d.margins)} for d in h.duels],
        "items_against": tips(h.items_against),
        "items_for": tips(h.items_for),
        "indexable": h.indexable,
    }


def main() -> None:
    cards = json.loads((ROOT / "src/frontend/public/hero_cards.json").read_text(encoding="utf-8"))
    updated_at = (api.get_dataset_metadata() or {}).get("updated_at")
    heroes = [{**hero, "card_url": cards.get(hero["name"])} for hero in api.hero_details_cache]
    matches = json.loads((ROOT / "data/matches_training.json").read_text(encoding="utf-8"))
    margins, flips = _load_mechanical_matchup_index()
    pro = seo_routes._load_pro_matchup_intelligence()
    data = build_seo_data(
        heroes,
        matches,
        margins,
        flips,
        updated_at,
        pro_counters=pro[0],
        pro_direct_lane=pro[1],
        pro_synergies=pro[2],
        pro_ban_lifts=pro[3],
    )
    seo_routes._build_data = lambda: data  # the payload builders read the data through this hook

    shell = (ROOT / "src/frontend/index.html").read_text(encoding="utf-8")
    pages = {}
    for i, hero in enumerate(data.heroes.values()):
        html = render_counter(shell, data, hero, CSS)
        if i < FULL_PAGES or hero.name in ("Mortos", "Kil'Groth"):
            pages[hero.name] = {"html": html.decode("utf-8")}
        else:
            pages[hero.name] = {"sha256": hashlib.sha256(html).hexdigest()}

    names = [h["name"] for h in api.hero_details_cache]
    out = {
        "updated_at": updated_at,
        "hero_names": api.predictor.hero_names,
        "games": data.games,
        "years": list(data.years),
        "last_game": data.last_game.isoformat() if data.last_game else None,
        "updated": data.updated.isoformat() if data.updated else None,
        "by_slug": {slug: h.name for slug, h in data.by_slug.items()},
        "facts": [facts_json(h) for h in data.heroes.values()],
        "slugs": {n: hero_slug(n) for n in [*names, "Kil'Groth", "Flowborn (Mage)", "  A--b  "]},
        "shell": shell,
        "css": CSS,
        "startup": STARTUP,
        "tier_page": render_tier_list(shell, data, CSS, STARTUP).decode("utf-8"),
        "not_found": render_not_found(shell, CSS).decode("utf-8"),
        "bare_not_found": render_not_found(seo_routes._BARE_SHELL, CSS).decode("utf-8"),
        "sitemap": render_sitemap(data).decode("utf-8"),
        "counter_pages": pages,
        "hero_counters": {n: json.loads(seo_routes._hero_counters_payload.__wrapped__(n)[0]) for n in data.heroes},
        "tier_stats": json.loads(seo_routes._tier_stats_payload.__wrapped__()[0]),
    }
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8", newline="\n")
    print(f"wrote {len(out['facts'])} heroes to {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
