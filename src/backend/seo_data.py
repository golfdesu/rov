"""Facts behind the public SEO pages (/meta, /counter/{slug}): pro results, 1v1 simulation and slugs.

Pure functions over the shipped data files; HTML lives in seo_pages.py and routes in routes/seo.py.
Every count comes from data/matches_training.json, so a hero's rates and matchups share one time span.
"""

import re
from collections import Counter
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import date, datetime
from itertools import combinations

LANES = ("DS_Lane", "Jungle", "Mid", "Dragon_Lane", "Roam")
TIERS = ("S+", "S", "A", "B", "C")

MIN_GAMES = 10  # a pairing with fewer games is never listed, and a lower total hides the win rate
MIN_OPPONENTS = 5  # opponents with MIN_GAMES that a hero needs before Google may index its page
PRIOR_GAMES = 20  # pulls small samples toward 50% when ranking; the page shows the raw counts
TOP_PAIRS = 5
DUEL_ROWS = 6
MAX_ITEM_HEROES = 4

# Mirror of src/ml/hero_releases.HERO_REWORKS (kept in sync by tests/test_seo_pages.py).
HERO_REWORKS: dict[str, date] = {
    "Astrid": date(2026, 3, 31),
    "Preyta": date(2026, 9, 24),
    "Zanis": date(2026, 10, 23),
}


@dataclass(frozen=True)
class Pairing:
    """Shared games of a page's hero and ``hero``; whose wins are counted is named on each HeroFacts list."""

    hero: str
    wins: int
    games: int

    @property
    def win_pct(self) -> float:
        return 100.0 * self.wins / self.games


@dataclass(frozen=True)
class Duel:
    opponent: str
    margins: tuple[float, float, float]  # this hero's edge at Lv.4 / Lv.10 / Lv.15


@dataclass(frozen=True)
class ItemTip:
    item: str
    reason: str
    heroes: tuple[str, ...]


@dataclass
class HeroFacts:
    name: str
    slug: str
    lanes: tuple[str, ...]
    tier: str  # in the main lane
    lane_tiers: dict[str, str] = field(default_factory=dict)
    avatar: str = "/logo.png"  # square portrait
    card: str = "/logo.png"  # tall art, used as the share image
    picks: int = 0
    wins: int = 0
    bans: int = 0
    pick_pct: float = 0.0
    ban_pct: float = 0.0
    counters: list[Pairing] = field(default_factory=list)  # wins of the listed hero against this one
    strong_against: list[Pairing] = field(default_factory=list)  # wins of this hero
    allies: list[Pairing] = field(default_factory=list)  # wins of the pair
    duels: list[Duel] = field(default_factory=list)
    items_against: list[ItemTip] = field(default_factory=list)  # what others buy to beat this hero
    items_for: list[ItemTip] = field(default_factory=list)  # what this hero buys to beat others
    indexable: bool = False

    @property
    def win_pct(self) -> float | None:
        return 100.0 * self.wins / self.picks if self.picks >= MIN_GAMES else None


@dataclass(frozen=True)
class SeoData:
    heroes: dict[str, HeroFacts]  # canonical name -> facts
    by_slug: dict[str, HeroFacts]
    games: int
    years: tuple[str, str]
    last_game: date | None
    updated: date | None


def hero_slug(name: str) -> str:
    """Lowercase ASCII URL slug: "Kil'Groth" -> kilgroth, "Flowborn (Mage)" -> flowborn-mage."""
    return re.sub(r"[^a-z0-9]+", "-", name.lower().replace("'", "")).strip("-")


def _match_date(raw: str) -> date | None:
    text = raw.strip()
    if len(text) >= 10:
        try:
            return date.fromisoformat(text[:10])
        except ValueError:
            pass
    try:
        return datetime.strptime(text.split(" - ")[0].strip(), "%B %d, %Y").date()
    except ValueError:
        return None


def _rank(pairs: Iterable[Pairing]) -> list[Pairing]:
    """Best pairings first. A pairing at or below 50% is never called an advantage."""
    good = [p for p in pairs if p.games >= MIN_GAMES and 2 * p.wins > p.games]
    good.sort(key=lambda p: (-(p.wins + PRIOR_GAMES / 2) / (p.games + PRIOR_GAMES), -p.games, p.hero))
    return good[:TOP_PAIRS]


def _item_tips(flips: list[tuple[float, str, str, str]]) -> list[ItemTip]:
    """Group (swing, hero, item, reason) rows by item, largest swing first."""
    grouped: dict[tuple[str, str], list[str]] = {}
    for _, hero, item, reason in sorted(flips, key=lambda row: (-row[0], row[1])):
        grouped.setdefault((item, reason), []).append(hero)
    return [ItemTip(item, reason, tuple(heroes[:MAX_ITEM_HEROES])) for (item, reason), heroes in grouped.items()]


def build_seo_data(
    heroes: list[dict],
    matches: list[dict],
    margins: dict[tuple[str, str], tuple[float, float, float, bool]],
    flips: dict[tuple[str, str], tuple[float, str, str]],
    updated_at: str | None = None,
    reworks: dict[str, date] | None = None,
) -> SeoData:
    facts: dict[str, HeroFacts] = {}
    for hero in heroes:
        lanes = [lane for raw in str(hero.get("lane") or "").split(",") if (lane := raw.strip()) in LANES]
        main = hero.get("main_pro_lane")
        if main in LANES:
            lanes = [main, *(lane for lane in lanes if lane != main)]
        tier = str(hero.get("tier") or "C")
        tier = tier if tier in TIERS else "C"
        lane_tiers = hero.get("lane_tiers") or {}
        facts[hero["name"]] = HeroFacts(
            name=hero["name"],
            slug=hero_slug(hero["name"]),
            lanes=tuple(lanes) or ("DS_Lane",),
            tier=tier,
            lane_tiers={lane: lane_tiers.get(lane, tier) for lane in lanes or ["DS_Lane"]},
            avatar=hero.get("image_url") or "/logo.png",
            card=hero.get("card_url") or hero.get("image_url") or "/logo.png",
        )

    active_reworks = HERO_REWORKS if reworks is None else reworks
    rework_eligible: dict[str, int] = dict.fromkeys(active_reworks, 0)
    picks, wins, bans = Counter(), Counter(), Counter()
    picked_games = Counter()
    versus, versus_wins = Counter(), Counter()  # (hero, opponent), from the hero's side
    allied, allied_wins = Counter(), Counter()  # (hero, ally), both orders
    dates: list[date] = []
    for match in matches:
        played = _match_date(str(match.get("date") or ""))
        if played is not None:
            dates.append(played)
        pre_rework = {hero for hero, cutoff in active_reworks.items() if played is not None and played < cutoff}
        for hero in rework_eligible:
            if hero not in pre_rework:
                rework_eligible[hero] += 1
        blue = [name for name in match.get("blue_picks", []) if name in facts and name not in pre_rework]
        red = [name for name in match.get("red_picks", []) if name in facts and name not in pre_rework]
        blue_win = int(match["blue_win"])
        picked_games.update({*blue, *red})
        bans.update(({*match.get("blue_bans", []), *match.get("red_bans", [])} & facts.keys()) - pre_rework)
        for team, enemies, won in ((blue, red, blue_win), (red, blue, 1 - blue_win)):
            for name in team:
                picks[name] += 1
                wins[name] += won
                for enemy in enemies:
                    if enemy != name:
                        versus[name, enemy] += 1
                        versus_wins[name, enemy] += won
            for a, b in combinations(team, 2):
                for pair in ((a, b), (b, a)):
                    allied[pair] += 1
                    allied_wins[pair] += won

    flips_for: dict[str, list] = {}
    flips_against: dict[str, list] = {}
    for (hero, opponent), (swing, item, reason) in flips.items():
        flips_for.setdefault(hero, []).append((swing, opponent, item, reason))
        flips_against.setdefault(opponent, []).append((swing, hero, item, reason))

    total = len(matches)
    for name, hero in facts.items():
        hero.picks, hero.wins, hero.bans = picks[name], wins[name], bans[name]
        hero_total = rework_eligible[name] if name in rework_eligible else total
        if hero_total:
            hero.pick_pct = 100.0 * picked_games[name] / hero_total
            hero.ban_pct = 100.0 * bans[name] / hero_total
        others = [other for other in facts if other != name]
        hero.counters = _rank(Pairing(o, versus_wins[o, name], versus[o, name]) for o in others)
        hero.strong_against = _rank(Pairing(o, versus_wins[name, o], versus[name, o]) for o in others)
        hero.allies = _rank(Pairing(o, allied_wins[name, o], allied[name, o]) for o in others)
        # A 1v1 only says something in the same lane. Use the lane the page shows, not the CSV's own flag.
        lane_rivals = [o for o in others if (name, o) in margins and facts[o].lanes[0] == hero.lanes[0]]
        lane_rivals.sort(key=lambda o: (-versus[name, o], TIERS.index(facts[o].tier), o))
        hero.duels = [Duel(o, margins[name, o][:3]) for o in lane_rivals[:DUEL_ROWS]]
        hero.items_for = _item_tips([row for row in flips_for.get(name, []) if row[1] in facts])
        hero.items_against = _item_tips([row for row in flips_against.get(name, []) if row[1] in facts])
        enough = sum(versus[name, o] >= MIN_GAMES for o in others) >= MIN_OPPONENTS
        hero.indexable = enough and bool(hero.counters or hero.strong_against)

    years = sorted({str(match["year"]) for match in matches if match.get("year")}) or [""]
    try:
        updated = datetime.fromisoformat(updated_at).date() if updated_at else None
    except ValueError:
        updated = None
    return SeoData(
        heroes=facts,
        by_slug={hero.slug: hero for hero in facts.values()},
        games=total,
        years=(years[0], years[-1]),
        last_game=max(dates, default=None),
        updated=updated,
    )
