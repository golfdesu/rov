"""Release dates for genuinely new heroes, used to keep pre-release games from diluting them.

Only owner-confirmed new releases are listed (legacy heroes that were simply unpicked for a while,
e.g. Quillen or D'Arcy, must never be added). Each release date is the hero's first appearance
(pick, ban or global ban) in the full pro archive, never a hand-typed date.
"""

import json
from datetime import datetime
from functools import lru_cache
from pathlib import Path

DATA_DIR = Path(__file__).resolve().parents[2] / "data"

NEW_HERO_RELEASES: tuple[str, ...] = (
    "Billow",
    "Heino",
    "Goverra",
    "Edras",
    "Dyadia",
    "Flowborn (Marksman)",
    "Flowborn (Mage)",
    "Tamyn",
    "Evita",
)

HERO_REWORKS: dict[str, str] = {
    "Astrid": "2026-03-31",
    "Preyta": "2026-09-24",
    "Zanis": "2026-10-23",
}


def load_hero_rework_ordinals() -> dict[str, int]:
    """Effective ISO date ordinal per HERO_REWORKS hero (pre-rework games reflect the old kit)."""
    return {name: datetime.strptime(iso, "%Y-%m-%d").toordinal() for name, iso in HERO_REWORKS.items()}


def game_ordinal(g: dict) -> int:
    """Proleptic ordinal of a game's date (Liquipedia 'October 23, 2026 - 16:00' or ISO), year-start fallback."""
    date_str = str(g.get("date", "")).strip()
    if date_str:
        try:
            return datetime.strptime(date_str[:10], "%Y-%m-%d").toordinal()
        except ValueError:
            pass
        cleaned = date_str.split("-")[0].strip()
        for fmt in ("%B %d, %Y", "%b %d, %Y"):
            try:
                return datetime.strptime(cleaned, fmt).toordinal()
            except ValueError:
                pass
    year = int(g.get("year", 2025)) if str(g.get("year", "2025")).isdigit() else 2025
    return datetime(year, 1, 1).toordinal()


@lru_cache(maxsize=4)
def load_hero_release_ordinals(archive_path: str | None = None) -> dict[str, int]:
    """First-appearance ordinal per NEW_HERO_RELEASES hero in the full archive (missing heroes omitted)."""
    path = Path(archive_path) if archive_path else DATA_DIR / "matches_draft_full.json"
    if not path.exists():
        return {}
    with open(path, encoding="utf-8") as f:
        games = json.load(f)
    wanted = set(NEW_HERO_RELEASES)
    first: dict[str, int] = {}
    for g in games:
        names = [
            *g.get("blue_picks", []),
            *g.get("red_picks", []),
            *g.get("blue_bans", []),
            *g.get("red_bans", []),
            *(g.get("blue_global_bans") or []),
            *(g.get("red_global_bans") or []),
        ]
        hits = wanted.intersection(names)
        if not hits:
            continue
        g_ord = game_ordinal(g)
        for name in hits:
            if g_ord < first.get(name, g_ord + 1):
                first[name] = g_ord
    return first
