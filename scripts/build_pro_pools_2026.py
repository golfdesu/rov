"""Build deterministic 2026 Pro Player & Team Hero Pool artifacts.

Usage:
    # Fetch latest 2026 Liquipedia {{TeamParticipants}} rosters + rebuild pools
    uv run python scripts/build_pro_pools_2026.py --fetch-rosters

    # Offline deterministic rebuild from data/pro_rosters_2026.json + data/matches_draft_full.json
    uv run python scripts/build_pro_pools_2026.py
"""

from __future__ import annotations

import argparse
import csv
import json
import re
import sys
import unicodedata
from collections import Counter, defaultdict
from datetime import datetime
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from src.ml.scrape_matches import (
    HEADERS,
    build_hero_normalizer,
    extract_balanced_templates,
    normalize_team_for_year,
)

DATA_DIR = ROOT / "data"
MATCHES_ARCHIVE = DATA_DIR / "matches_draft_full.json"
HEROES_SUMMARY = DATA_DIR / "heroes_130_summary.csv"
ROSTERS_OUT = DATA_DIR / "pro_rosters_2026.json"
LINEUPS_IN = DATA_DIR / "pro_lineups_2026.json"
POOLS_OUT = DATA_DIR / "pro_hero_pools_2026.json"

CANONICAL_LANES = ("DS_Lane", "Jungle", "Mid", "Dragon_Lane", "Roam")

# Ordered chronologically within 2026 so `latest_team` / `latest_league` reflect the newest tournament.
TOURNAMENTS = (
    {
        "id": "rpl-2026-summer",
        "league": "RPL",
        "name": "RPL 2026 Summer",
        "pages": ["RoV Pro League/2026/Summer"],
    },
    {
        "id": "aog-2026-spring",
        "league": "AOG",
        "name": "AOG 2026 Spring",
        "pages": ["Arena of Glory/2026/Spring"],
    },
    {
        "id": "gcs-2026-spring",
        "league": "GCS",
        "name": "GCS 2026 Spring",
        "pages": ["Garena Challenger Series/2026/Spring"],
    },
    {
        "id": "apl-2026",
        "league": "INTL",
        "name": "APL 2026",
        "pages": [
            "Arena of Valor Premier League/2026",
            "Arena of Valor Premier League/2026/Wildcard",
        ],
    },
    {
        "id": "rpl-2026-winter",
        "league": "RPL",
        "name": "RPL 2026 Winter",
        "pages": ["RoV Pro League/2026/Winter"],
    },
    {
        "id": "aog-2026-winter",
        "league": "AOG",
        "name": "AOG 2026 Winter",
        "pages": ["Arena of Glory/2026/Winter"],
    },
    {
        "id": "gcs-2026-summer",
        "league": "GCS",
        "name": "GCS 2026 Summer",
        "pages": ["Garena Challenger Series/2026/Summer"],
    },
    {
        "id": "aic-2026",
        "league": "INTL",
        "name": "AIC 2026",
        "pages": [
            "Arena of Valor International Championship/2026",
            "Arena of Valor International Championship/2026/Wildcard",
        ],
    },
)

TOURNAMENT_ORDER = {t["id"]: idx for idx, t in enumerate(TOURNAMENTS)}

ROLE_TO_LANE = {
    "dsl": "DS_Lane",
    "ds": "DS_Lane",
    "top": "DS_Lane",
    "slayer": "DS_Lane",
    "dark slayer": "DS_Lane",
    "jgl": "Jungle",
    "jg": "Jungle",
    "jungle": "Jungle",
    "jungler": "Jungle",
    "mid": "Mid",
    "middle": "Mid",
    "adl": "Dragon_Lane",
    "adc": "Dragon_Lane",
    "bot": "Dragon_Lane",
    "dragon": "Dragon_Lane",
    "abyssal": "Dragon_Lane",
    "marksman": "Dragon_Lane",
    "sup": "Roam",
    "supp": "Roam",
    "support": "Roam",
    "roam": "Roam",
    "roamer": "Roam",
}

STAFF_ROLES = {"coach", "head coach", "assistant coach", "analyst", "manager", "leader", "staff", "sub coach"}

TEAM_DISPLAY_NAMES = {
    "1S": "One Star Esports",
    "ANK": "ANK Gaming",
    "BAC": "Bacon Time",
    "BMG": "BanMei Gaming",
    "BOOM": "BOOM Esports",
    "BOX": "BOX Gaming",
    "BRU": "Buriram United Esports",
    "CARNIFEX": "Carnifex",
    "DCG": "Deep Cross Gaming",
    "EA": "eArena",
    "FPL": "FPT Polytechnic",
    "FPT": "FPT x Flash",
    "FS": "FULL SENSE",
    "FW": "Flash Wolves",
    "GAM": "GAM Esports",
    "GJC": "Godji Check",
    "HD": "Hydra Esports",
    "HKA": "Hong Kong Attitude",
    "KOG": "King of Gamers Club",
    "LIT": "LIT Team",
    "ONE": "ONE Team",
    "RRQ": "RRQ VN",
    "SGP": "Saigon Phantom",
    "SLX": "SOLYX",
    "SPN": "Super Nova",
    "TEN": "Tenacity",
    "TIMELESS": "Timeless",
    "TS": "Team Secret",
}

TEAM_HOME_LEAGUE = {
    "BAC": "RPL",
    "BRU": "RPL",
    "EA": "RPL",
    "FS": "RPL",
    "GJC": "RPL",
    "HD": "RPL",
    "KOG": "RPL",
    "SLX": "RPL",
    "TEN": "RPL",
    "1S": "AOG",
    "BOOM": "AOG",
    "BOX": "AOG",
    "FPL": "AOG",
    "FPT": "AOG",
    "GAM": "AOG",
    "RRQ": "AOG",
    "SGP": "AOG",
    "SPN": "AOG",
    "TS": "AOG",
    "ANK": "GCS",
    "BMG": "GCS",
    "DCG": "GCS",
    "FW": "GCS",
    "HKA": "GCS",
    "LIT": "GCS",
    "ONE": "GCS",
    "CARNIFEX": "INTL",
    "TIMELESS": "INTL",
}

# Verified cross-tournament player link aliases when Liquipedia omits |link= on one page.
PLAYER_ID_OVERRIDES: dict[str, tuple[str, str]] = {
    # Karl (link=ToànMase, vn Roam) played AOG 2026 Spring & APL 2026 on 1S, then RRQ in AOG 2026 Winter without |link=.
    "RRQ:karl": ("toanmase", "Karl"),
}


def split_template_args(template_block: str) -> list[str]:
    """Split a balanced {{Template|arg1|k=v|...}} block at top-level '|' delimiters only."""
    inner = template_block.strip()
    if inner.startswith("{{") and inner.endswith("}}"):
        inner = inner[2:-2]
    parts: list[str] = []
    buf: list[str] = []
    brace_depth = 0
    bracket_depth = 0
    i = 0
    n = len(inner)
    while i < n:
        two = inner[i : i + 2]
        if two == "{{":
            brace_depth += 1
            buf.append(two)
            i += 2
            continue
        if two == "}}" and brace_depth > 0:
            brace_depth -= 1
            buf.append(two)
            i += 2
            continue
        if two == "[[":
            bracket_depth += 1
            buf.append(two)
            i += 2
            continue
        if two == "]]" and bracket_depth > 0:
            bracket_depth -= 1
            buf.append(two)
            i += 2
            continue
        ch = inner[i]
        if ch == "|" and brace_depth == 0 and bracket_depth == 0:
            parts.append("".join(buf))
            buf = []
        else:
            buf.append(ch)
        i += 1
    parts.append("".join(buf))
    return parts


def parse_template_params(template_block: str) -> tuple[str, list[str], dict[str, str]]:
    """Return (template_name, positional_args, named_params) respecting nested templates/links."""
    parts = split_template_args(template_block)
    name = parts[0].strip() if parts else ""
    positional: list[str] = []
    named: dict[str, str] = {}
    for raw in parts[1:]:
        # Find top-level '=' only (outside nested templates/links).
        eq_idx = -1
        brace_depth = 0
        bracket_depth = 0
        for idx, ch in enumerate(raw):
            if raw[idx : idx + 2] == "{{":
                brace_depth += 1
            elif raw[idx : idx + 2] == "}}" and brace_depth > 0:
                brace_depth -= 1
            elif raw[idx : idx + 2] == "[[":
                bracket_depth += 1
            elif raw[idx : idx + 2] == "]]" and bracket_depth > 0:
                bracket_depth -= 1
            elif ch == "=" and brace_depth == 0 and bracket_depth == 0:
                eq_idx = idx
                break
        if eq_idx != -1:
            key = raw[:eq_idx].strip().lower()
            val = raw[eq_idx + 1 :].strip()
            named[key] = val
        else:
            positional.append(raw.strip())
    return name, positional, named


def strip_wikitext_comments(text: str) -> str:
    return re.sub(r"<!--.*?-->", "", text, flags=re.DOTALL)


def clean_text(raw: str) -> str:
    s = strip_wikitext_comments(raw or "")
    s = unicodedata.normalize("NFC", s).strip()
    return re.sub(r"\s+", " ", s)


def parse_bool_flag(raw: str | None) -> bool | None:
    if raw is None:
        return None
    s = clean_text(raw).lower()
    if s in {"false", "no", "0", "n"}:
        return False
    if s in {"true", "yes", "1", "y"}:
        return True
    return None


def ascii_display_name(raw: str) -> str:
    """Normalize Latin/Vietnamese diacritics (including đ/Đ) into plain ASCII while keeping casing."""
    s = clean_text(raw).replace("đ", "d").replace("Đ", "D")
    s = unicodedata.normalize("NFKD", s)
    return "".join(ch for ch in s if not unicodedata.combining(ch))


def slugify_player_key(raw: str) -> str:
    """Create a deterministic canonical ID from Liquipedia link or display name."""
    # Keep disambiguators inside key if present; strip accents via ascii_display_name.
    ascii_s = ascii_display_name(raw)
    slug = re.sub(r"[^a-z0-9]+", "-", ascii_s.lower()).strip("-")
    return slug or re.sub(r"\s+", "-", clean_text(raw).lower())


def parse_roles(raw_role: str) -> tuple[list[str], bool]:
    """Return (canonical_lanes, is_staff_only) from a Liquipedia role string."""
    tokens = [clean_text(tok).lower() for tok in re.split(r"[,/|&]+", raw_role or "") if clean_text(tok)]
    lanes: list[str] = []
    staff_hits = 0
    for tok in tokens:
        if tok in {"captain", "igl", "c"}:
            continue
        if tok in STAFF_ROLES or "coach" in tok or "analyst" in tok or "manager" in tok:
            staff_hits += 1
            continue
        mapped = ROLE_TO_LANE.get(tok)
        if mapped and mapped not in lanes:
            lanes.append(mapped)
    return lanes, (staff_hits > 0 and not lanes)


def tournament_id_for_match(match: dict) -> str:
    league = match.get("league", "")
    stage = match.get("stage", "")
    if league == "RoV Pro League":
        return "rpl-2026-winter" if "Winter" in stage else "rpl-2026-summer"
    if league == "Arena of Glory":
        return "aog-2026-winter" if "Winter" in stage else "aog-2026-spring"
    if league == "Garena Challenger Series":
        return "gcs-2026-summer" if "Summer" in stage else "gcs-2026-spring"
    if league == "Arena of Valor Premier League":
        return "apl-2026"
    if league == "Arena of Valor International Championship":
        return "aic-2026"
    raise ValueError(f"Unknown 2026 league/stage: {league!r} / {stage!r}")


def parse_match_date_iso(raw_date: str) -> str:
    s = clean_text(raw_date)
    m = re.match(r"^([A-Za-z]+\s+\d{1,2},\s+\d{4})", s)
    if not m:
        return ""
    try:
        return datetime.strptime(m.group(1), "%B %d, %Y").strftime("%Y-%m-%d")
    except ValueError:
        return ""


def fetch_liquipedia_rosters() -> dict:
    """Fetch all 10 official 2026 tournament pages with revids and parse {{TeamParticipants}}."""
    all_pages = [page for t in TOURNAMENTS for page in t["pages"]]
    url = "https://liquipedia.net/arenaofvalor/api.php"
    params = {
        "action": "query",
        "prop": "revisions",
        "rvprop": "content|ids|timestamp",
        "redirects": 1,
        "titles": "|".join(all_pages),
        "format": "json",
    }
    resp = requests.get(url, params=params, headers=HEADERS, timeout=30)
    resp.raise_for_status()
    pages_by_title: dict[str, dict] = {}
    for page_obj in resp.json().get("query", {}).get("pages", {}).values():
        title = page_obj.get("title")
        revs = page_obj.get("revisions") or []
        if title and revs:
            pages_by_title[title] = {
                "title": title,
                "revid": revs[0].get("revid"),
                "timestamp": revs[0].get("timestamp"),
                "content": revs[0].get("*", ""),
            }

    missing_pages = [p for p in all_pages if p not in pages_by_title]
    if missing_pages:
        raise RuntimeError(f"Failed to fetch Liquipedia pages: {missing_pages}")

    page_revisions: dict[str, dict] = {}
    rosters_by_tournament: dict[str, dict[str, dict]] = {}

    for tour in TOURNAMENTS:
        tid = tour["id"]
        tour_teams: dict[str, dict] = {}
        for page_idx, page_title in enumerate(tour["pages"]):
            page_info = pages_by_title[page_title]
            is_wildcard_page = page_idx > 0
            page_revisions[page_title] = {
                "tournament_id": tid,
                "revid": page_info["revid"],
                "timestamp": page_info["timestamp"],
                "wildcard": is_wildcard_page,
            }
            wt = strip_wikitext_comments(page_info["content"])
            for tp in extract_balanced_templates(wt, "TeamParticipants"):
                for opp in extract_balanced_templates(tp, "Opponent"):
                    _, opp_pos, opp_named = parse_template_params(opp)
                    raw_team = clean_text(opp_pos[0]) if opp_pos else clean_text(opp_named.get("team", ""))
                    if not raw_team:
                        continue
                    team_code = normalize_team_for_year(raw_team, 2026)
                    # Main tournament page takes precedence over Wildcard if a team qualified to both.
                    if team_code in tour_teams and is_wildcard_page:
                        continue

                    persons_blocks = extract_balanced_templates(opp_named.get("players", ""), "Person")
                    entries: list[dict] = []
                    for person_wt in persons_blocks:
                        _, p_pos, p_named = parse_template_params(person_wt)
                        raw_name = clean_text(p_pos[0]) if p_pos else clean_text(p_named.get("name", ""))
                        if not raw_name:
                            continue
                        p_type = clean_text(p_named.get("type", "")).lower()
                        raw_role = clean_text(p_named.get("role", ""))
                        lanes, is_staff_role = parse_roles(raw_role)
                        if p_type == "staff" or is_staff_role:
                            continue
                        raw_link = clean_text(p_named.get("link", ""))
                        flag = clean_text(p_named.get("flag", "")).lower()
                        status = clean_text(p_named.get("status", "")).lower()
                        played = parse_bool_flag(p_named.get("played"))
                        results = parse_bool_flag(p_named.get("results"))
                        entries.append(
                            {
                                "raw_name": raw_name,
                                "raw_link": raw_link,
                                "flag": flag,
                                "raw_role": raw_role,
                                "lanes": lanes,
                                "status": status,
                                "played": played,
                                "results": results,
                                "active": played is not False,
                            }
                        )

                    tour_teams[team_code] = {
                        "raw_team_name": raw_team,
                        "source_page": page_title,
                        "source_revid": page_info["revid"],
                        "from_wildcard": is_wildcard_page,
                        "players": entries,
                    }
        rosters_by_tournament[tid] = dict(sorted(tour_teams.items()))

    return {
        "season": 2026,
        "source": "Liquipedia Arena of Valor {{TeamParticipants}}",
        "page_revisions": dict(sorted(page_revisions.items())),
        "overrides": {},
        "tournaments": rosters_by_tournament,
    }


def load_canonical_heroes() -> set[str]:
    with HEROES_SUMMARY.open(encoding="utf-8-sig", newline="") as f:
        return {row["name"].strip() for row in csv.DictReader(f) if row.get("name", "").strip()}


def resolve_player_identity(entry: dict, team_code: str, home_league: str) -> tuple[str, str, str]:
    """Return (canonical_player_id, display_name, resolution_basis)."""
    raw_name = clean_text(entry["raw_name"])
    display_name = ascii_display_name(raw_name)
    raw_link = clean_text(entry.get("raw_link", ""))
    if raw_link:
        base_key = slugify_player_key(raw_link)
        basis = "link"
    else:
        base_key = slugify_player_key(raw_name)
        basis = "name"
    override_key = f"{team_code}:{base_key}"
    if override_key in PLAYER_ID_OVERRIDES:
        pid, display = PLAYER_ID_OVERRIDES[override_key]
        return pid, ascii_display_name(display), "override"
    if base_key in PLAYER_ID_OVERRIDES:
        pid, display = PLAYER_ID_OVERRIDES[base_key]
        return pid, ascii_display_name(display), "override"
    return base_key, display_name, basis


def build_pools_from_snapshot(rosters_doc: dict, lineups_doc: dict | None = None) -> dict:
    """Deterministically build data/pro_hero_pools_2026.json from roster snapshot, verified lineups, and match archive."""
    canonical_heroes = load_canonical_heroes()
    normalize_hero = build_hero_normalizer()

    raw_matches = json.loads(MATCHES_ARCHIVE.read_text(encoding="utf-8"))
    matches_2026 = [m for m in raw_matches if str(m.get("year")) == "2026"]

    # Track global invariants strictly.
    if len(matches_2026) == 0:
        raise RuntimeError("No 2026 matches found in data/matches_draft_full.json")

    max_iso_date = max((parse_match_date_iso(m.get("date", "")) for m in matches_2026), default="")
    rosters_by_tour: dict[str, dict[str, dict]] = rosters_doc["tournaments"]
    overrides: dict = rosters_doc.get("overrides", {})
    lineups_by_game: dict[str, dict] = (lineups_doc or {}).get("games", {})

    # Resolve canonical player catalog + per-(tournament, team, lane) fallback player lists.
    player_records: dict[str, dict] = {}
    player_name_variants: dict[str, Counter] = defaultdict(Counter)
    player_lane_counts: dict[str, Counter] = defaultdict(Counter)
    player_team_history: dict[str, list[tuple[int, str, str]]] = defaultdict(list)
    # Detect handle collisions: same player_id across different flags or incompatible regions without explicit link.
    player_flags: dict[str, set[str]] = defaultdict(set)
    lane_rosters: dict[tuple[str, str, str], tuple[str, list[str]]] = {}

    for tour in TOURNAMENTS:
        tid = tour["id"]
        t_teams = rosters_by_tour.get(tid, {})
        for team_code, team_info in sorted(t_teams.items()):
            home_league = TEAM_HOME_LEAGUE.get(team_code, tour["league"])
            by_lane: dict[str, list[tuple[bool, str]]] = {lane: [] for lane in CANONICAL_LANES}
            for entry in team_info["players"]:
                pid, display_name, _basis = resolve_player_identity(entry, team_code, home_league)
                flag = clean_text(entry.get("flag", "")).lower()
                if flag:
                    player_flags[pid].add(flag)
                player_name_variants[pid][display_name] += 1
                if pid not in player_records:
                    player_records[pid] = {
                        "id": pid,
                        "name": display_name,
                        "flag": flag,
                    }
                elif not player_records[pid]["flag"] and flag:
                    player_records[pid]["flag"] = flag

                if not entry.get("active", True) or not entry.get("lanes"):
                    continue
                is_sub_or_former = entry.get("status") in {"sub", "former"}
                for lane in entry["lanes"]:
                    if lane not in by_lane:
                        continue
                    # Keep starters ordered before subs/former; deduplicate per lane.
                    if all(existing_pid != pid for _, existing_pid in by_lane[lane]):
                        by_lane[lane].append((is_sub_or_former, pid))

            for lane in CANONICAL_LANES:
                override_lane_key = f"{tid}:{team_code}:{lane}"
                if override_lane_key in overrides:
                    ov = overrides[override_lane_key]
                    pids = list(ov["player_ids"])
                    attr = ov.get("attribution", "inferred" if len(pids) == 1 else "shared_lane")
                    lane_rosters[(tid, team_code, lane)] = (attr, pids)
                    continue
                entries_sorted = sorted(by_lane[lane], key=lambda item: (item[0], item[1]))
                pids = [pid for _, pid in entries_sorted]
                if len(pids) == 1:
                    attr = "inferred"
                elif len(pids) > 1:
                    attr = "shared_lane"
                else:
                    attr = "unknown"
                lane_rosters[(tid, team_code, lane)] = (attr, pids)

    # Guard against accidental cross-region player ID collisions (same slug, different countries).
    flag_collisions = {pid: sorted(flags) for pid, flags in player_flags.items() if len(flags) > 1}
    if flag_collisions:
        raise RuntimeError(f"Unresolved player handle collisions across flags: {flag_collisions}")

    # Aggregate 2026 matches into authoritative team_tournaments + lane_pools.
    tour_game_counts: Counter = Counter()
    team_tour_stats: dict[tuple[str, str], dict] = {}
    lane_pool_stats: dict[tuple[str, str, str, str, tuple[str, ...]], dict] = {}
    team_set: set[str] = set()

    total_team_obs = 0
    total_lane_picks = 0
    total_team_wins = 0

    for m in matches_2026:
        tid = tournament_id_for_match(m)
        t_order = TOURNAMENT_ORDER[tid]
        tour_meta = next(t for t in TOURNAMENTS if t["id"] == tid)
        tour_league = tour_meta["league"]
        tour_game_counts[tid] += 1

        blue_team = normalize_team_for_year(m["blue_team"], 2026)
        red_team = normalize_team_for_year(m["red_team"], 2026)
        blue_win = int(m["blue_win"])
        if blue_win not in (0, 1):
            raise RuntimeError(f"Invalid blue_win={blue_win!r} in series {m.get('series_id')}")

        blue_picks = m.get("blue_picks") or []
        red_picks = m.get("red_picks") or []
        if len(blue_picks) != 5 or len(red_picks) != 5:
            raise RuntimeError(f"Expected 5v5 picks in {m.get('series_id')} g{m.get('game_number')}")

        blue_bans = m.get("blue_bans") or []
        red_bans = m.get("red_bans") or []

        gkey = f"{m['series_id']}#g{m['game_number']}"
        lineup_game = lineups_by_game.get(gkey) or {}

        # Against blue_team -> count red_bans; against red_team -> count blue_bans.
        sides = (
            ("blue", blue_team, blue_win == 1, blue_picks, red_bans),
            ("red", red_team, blue_win == 0, red_picks, blue_bans),
        )
        for side_name, team_code, won, picks, opp_bans in sides:
            team_set.add(team_code)
            if team_code not in rosters_by_tour.get(tid, {}):
                raise RuntimeError(f"Missing 2026 roster for ({tid}, {team_code})")

            home_league = TEAM_HOME_LEAGUE.get(team_code, tour_league)
            side_verified = bool(lineup_game.get(f"{side_name}_verified"))
            verified_players = lineup_game.get(f"{side_name}_players") if side_verified else None
            if side_verified and (
                not verified_players or len(verified_players) != 5 or any(not p for p in verified_players)
            ):
                raise RuntimeError(f"Malformed verified lineup for {gkey}:{side_name}: {verified_players!r}")

            total_team_obs += 1
            if won:
                total_team_wins += 1

            tt_key = (tid, team_code)
            tt = team_tour_stats.setdefault(
                tt_key,
                {
                    "tournament_id": tid,
                    "league": tour_league,
                    "team": team_code,
                    "games": 0,
                    "wins": 0,
                    "ban_slots_recorded": 0,
                    "ban_slots_expected": 0,
                    "opponent_bans": Counter(),
                },
            )
            tt["games"] += 1
            if won:
                tt["wins"] += 1
            tt["ban_slots_expected"] += 4
            for raw_ban in opp_bans:
                clean_ban = clean_text(raw_ban)
                if not clean_ban:
                    continue
                hero_ban = normalize_hero(clean_ban)
                if hero_ban not in canonical_heroes:
                    raise RuntimeError(f"Unknown hero in opponent ban: {raw_ban!r} -> {hero_ban!r}")
                tt["ban_slots_recorded"] += 1
                tt["opponent_bans"][hero_ban] += 1

            for slot_idx, raw_pick in enumerate(picks):
                hero = normalize_hero(clean_text(raw_pick))
                if hero not in canonical_heroes:
                    raise RuntimeError(f"Unknown hero in pick: {raw_pick!r} -> {hero!r}")
                lane = CANONICAL_LANES[slot_idx]
                total_lane_picks += 1

                if side_verified and verified_players is not None:
                    pid = verified_players[slot_idx]
                    if pid not in player_records:
                        raise RuntimeError(
                            f"Verified player_id {pid!r} not found in roster catalog ({gkey}:{side_name})"
                        )
                    attr = "verified"
                    pids = [pid]
                else:
                    attr, pids = lane_rosters.get((tid, team_code, lane), ("unknown", []))

                for pid in pids:
                    player_lane_counts[pid][lane] += 1
                    player_team_history[pid].append((t_order, team_code, home_league))

                lp_key = (tid, team_code, lane, attr, tuple(pids))
                lp = lane_pool_stats.get(lp_key)
                if lp is None:
                    lp = {
                        "tournament_id": tid,
                        "league": tour_league,
                        "team": team_code,
                        "lane": lane,
                        "games": 0,
                        "wins": 0,
                        "attribution": attr,
                        "player_ids": list(pids),
                        "heroes": defaultdict(lambda: [0, 0]),
                    }
                    lane_pool_stats[lp_key] = lp
                lp["games"] += 1
                if won:
                    lp["wins"] += 1
                lp["heroes"][hero][0] += 1
                if won:
                    lp["heroes"][hero][1] += 1

    # Enforce strict mathematical invariants.
    expected_games = len(matches_2026)
    assert total_team_obs == expected_games * 2, f"Expected {expected_games * 2} team obs, got {total_team_obs}"
    assert total_lane_picks == total_team_obs * 5, f"Expected {total_team_obs * 5} lane picks, got {total_lane_picks}"
    assert total_team_wins == expected_games, f"Expected {expected_games} team wins, got {total_team_wins}"

    # Retain only players referenced by at least one 2026 lane_pool.
    referenced_pids = {pid for lp in lane_pool_stats.values() for pid in lp["player_ids"]}

    players_out: list[dict] = []
    for pid in sorted(referenced_pids):
        rec = player_records[pid]
        # Pick the most common display spelling (tie-break lexicographically for determinism).
        display_name = sorted(player_name_variants[pid].items(), key=lambda kv: (-kv[1], kv[0]))[0][0]
        primary_lane = sorted(
            player_lane_counts[pid].items(),
            key=lambda kv: (-kv[1], CANONICAL_LANES.index(kv[0])),
        )[0][0]
        history_sorted = sorted(set(player_team_history[pid]), key=lambda item: (item[0], item[1]))
        latest_team = history_sorted[-1][1]
        latest_league = TEAM_HOME_LEAGUE.get(latest_team, history_sorted[-1][2])
        unique_teams: list[str] = []
        for _, tcode, _ in history_sorted:
            if tcode not in unique_teams:
                unique_teams.append(tcode)
        players_out.append(
            {
                "id": pid,
                "name": display_name,
                "flag": rec["flag"],
                "primary_lane": primary_lane,
                "latest_team": latest_team,
                "latest_league": latest_league,
                "teams": unique_teams,
            }
        )

    tournaments_out = [
        {
            "id": t["id"],
            "league": t["league"],
            "name": t["name"],
            "games": tour_game_counts[t["id"]],
        }
        for t in TOURNAMENTS
        if tour_game_counts[t["id"]] > 0
    ]

    teams_out = [
        {
            "code": code,
            "name": TEAM_DISPLAY_NAMES.get(code, code),
            "league": TEAM_HOME_LEAGUE.get(code, "INTL"),
        }
        for code in sorted(team_set)
    ]

    team_tournaments_out = []
    for (tid, team_code), tt in sorted(
        team_tour_stats.items(),
        key=lambda item: (TOURNAMENT_ORDER[item[0][0]], item[0][1]),
    ):
        opp_bans_list = [
            {"hero": hero, "bans": count}
            for hero, count in sorted(tt["opponent_bans"].items(), key=lambda kv: (-kv[1], kv[0]))
        ]
        team_tournaments_out.append(
            {
                "tournament_id": tid,
                "league": tt["league"],
                "team": team_code,
                "games": tt["games"],
                "wins": tt["wins"],
                "ban_slots_recorded": tt["ban_slots_recorded"],
                "ban_slots_expected": tt["ban_slots_expected"],
                "opponent_bans": opp_bans_list,
            }
        )

    lane_pools_out = []
    for (_tid, _team_code, _lane, _attr, _pids), lp in sorted(
        lane_pool_stats.items(),
        key=lambda item: (
            TOURNAMENT_ORDER[item[0][0]],
            item[0][1],
            CANONICAL_LANES.index(item[0][2]),
            -item[1]["games"],
            item[0][4],
        ),
    ):
        heroes_list = [
            {"hero": hero, "games": gw[0], "wins": gw[1]}
            for hero, gw in sorted(lp["heroes"].items(), key=lambda kv: (-kv[1][0], -kv[1][1], kv[0]))
        ]
        lane_pools_out.append(
            {
                "tournament_id": lp["tournament_id"],
                "league": lp["league"],
                "team": lp["team"],
                "lane": lp["lane"],
                "games": lp["games"],
                "wins": lp["wins"],
                "attribution": lp["attribution"],
                "player_ids": lp["player_ids"],
                "heroes": heroes_list,
            }
        )

    return {
        "season": 2026,
        "source_updated_at": max_iso_date,
        "total_games": expected_games,
        "tournaments": tournaments_out,
        "teams": teams_out,
        "team_tournaments": team_tournaments_out,
        "players": players_out,
        "lane_pools": lane_pools_out,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Build 2026 Pro Player & Team Hero Pool artifacts.")
    parser.add_argument(
        "--fetch-rosters",
        action="store_true",
        help="Fetch 2026 {{TeamParticipants}} rosters from Liquipedia and overwrite data/pro_rosters_2026.json.",
    )
    args = parser.parse_args()

    if args.fetch_rosters or not ROSTERS_OUT.exists():
        rosters_doc = fetch_liquipedia_rosters()
        ROSTERS_OUT.write_text(
            json.dumps(rosters_doc, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        print(f"Wrote {ROSTERS_OUT.relative_to(ROOT)} ({len(rosters_doc['page_revisions'])} pages)")
    else:
        rosters_doc = json.loads(ROSTERS_OUT.read_text(encoding="utf-8"))

    lineups_doc = json.loads(LINEUPS_IN.read_text(encoding="utf-8")) if LINEUPS_IN.exists() else None
    pools_doc = build_pools_from_snapshot(rosters_doc, lineups_doc=lineups_doc)
    compact = json.dumps(pools_doc, ensure_ascii=False, separators=(",", ":")) + "\n"
    POOLS_OUT.write_text(compact, encoding="utf-8")

    attr_counts = Counter(lp["attribution"] for lp in pools_doc["lane_pools"])
    size_kib = len(compact.encode("utf-8")) / 1024.0
    print(
        f"Wrote {POOLS_OUT.relative_to(ROOT)}: {size_kib:.1f} KiB | "
        f"{pools_doc['total_games']} games | {len(pools_doc['teams'])} teams | "
        f"{len(pools_doc['players'])} players | {len(pools_doc['lane_pools'])} lane pools | "
        f"attribution={dict(attr_counts)}"
    )


if __name__ == "__main__":
    main()
