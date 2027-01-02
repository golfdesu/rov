import itertools
import json
import re
import time
from pathlib import Path

import pandas as pd
import requests

BASE_DIR = Path(__file__).resolve().parents[2]
DATA_DIR = BASE_DIR / "data"
DATA_DIR.mkdir(parents=True, exist_ok=True)

HEADERS = {
    "User-Agent": "ROVResearchProject/1.0 (https://github.com/rov-draft-ai; contact@example.com)",
    "Accept-Encoding": "gzip",
}

TOURNAMENT_PAGES = [
    # RoV Pro League (Thailand) 2024-2026
    "RoV Pro League/2026/Winter/Group Stage",
    "RoV Pro League/2026/Winter/Playoffs",
    "RoV Pro League/2026/Summer/Group Stage",
    "RoV Pro League/2026/Summer/Playoffs",
    "RoV Pro League/2025/Winter/Group Stage",
    "RoV Pro League/2025/Winter/Playoffs",
    "RoV Pro League/2025/Summer/Group Stage",
    "RoV Pro League/2025/Summer/Playoffs",
    "RoV Pro League/2024/Winter/Group Stage",
    "RoV Pro League/2024/Winter/Playoffs",
    "RoV Pro League/2024/Summer/Group Stage",
    "RoV Pro League/2024/Summer/Playoffs",
    # Arena of Valor Premier League (International) 2024-2026
    "Arena of Valor Premier League/2026/Wildcard",
    "Arena of Valor Premier League/2026/Swiss Stage",
    "Arena of Valor Premier League/2026/Playoffs",
    "Arena of Valor Premier League/2025/Wildcard",
    "Arena of Valor Premier League/2025/Swiss Stage",
    "Arena of Valor Premier League/2025/Playoffs",
    "Arena of Valor Premier League/2024/Swiss Stage",
    "Arena of Valor Premier League/2024/Playoffs",
    # Arena of Valor International Championship (International) 2024-2026
    "Arena of Valor International Championship/2026/Wildcard",
    "Arena of Valor International Championship/2026/Swiss Stage",
    "Arena of Valor International Championship/2026/Playoffs",
    "Arena of Valor International Championship/2025/Group Stage",
    "Arena of Valor International Championship/2025/Knockout Stage",
    "Arena of Valor International Championship/2024/Swiss Stage",
    "Arena of Valor International Championship/2024/Knockout Stage",
    # Arena of Glory (Vietnam) 2025-2026
    "Arena of Glory/2026/Winter/Group Stage/First Leg",
    "Arena of Glory/2026/Winter/Group Stage/Second Leg",
    "Arena of Glory/2026/Winter/Playoffs",
    "Arena of Glory/2026/Spring/Group Stage 1",
    "Arena of Glory/2026/Spring/Group Stage 2",
    "Arena of Glory/2026/Spring/Playoffs",
    "Arena of Glory/2025/Winter/Group Stage 1",
    "Arena of Glory/2025/Winter/Group Stage 2",
    "Arena of Glory/2025/Winter/Playoffs",
    "Arena of Glory/2025/Spring/Group Stage 1",
    "Arena of Glory/2025/Spring/Group Stage 2",
    "Arena of Glory/2025/Spring/Playoffs",
    # Garena Challenger Series (Taiwan) 2025-2026
    "Garena Challenger Series/2026/Summer/Regular Season",
    "Garena Challenger Series/2026/Summer/Playoffs",
    "Garena Challenger Series/2026/Spring/Regular Season",
    "Garena Challenger Series/2026/Spring/Playoffs",
    "Garena Challenger Series/2025/Summer/Group Stage",
    "Garena Challenger Series/2025/Summer/Playoffs",
    "Garena Challenger Series/2025/Spring/Group Stage",
    "Garena Challenger Series/2025/Spring/Playoffs",
]


def build_hero_normalizer():
    """Build lookup dictionary mapping raw Liquipedia hero strings to canonical 130 RoV hero names."""
    df = pd.read_csv(DATA_DIR / "heroes_130_summary.csv")
    lookup = {}
    for name in df["name"]:
        key = re.sub(r"[^a-z0-9]", "", name.lower())
        lookup[key] = name
        lookup[name.lower()] = name

    # Special aliases used in Liquipedia templates
    aliases = {
        "riktor": "Riktor",
        "richter": "Riktor",
        "diaochan": "Diao Chan",
        "diao chan": "Diao Chan",
        "kilgroth": "Kil'Groth",
        "azzenka": "Azzen'Ka",
        "darcy": "D'Arcy",
        "elandorr": "Eland'orr",
        "telannas": "Tel'Annas",
        "ybneth": "Y'bneth",
        "lubu": "Lu Bu",
        "theflash": "The Flash",
        "flash": "The Flash",
        "wonderwoman": "Wonder Woman",
        "boltbaron": "Bolt Baron",
        "teemee": "TeeMee",
        "peura": "Helen",
        "payna": "Helen",
        "batman": "Kaine",
        "joker": "Stuart",
        "thejoker": "Stuart",
        "celica": "Celica",
        "brunhilda": "Celica",
        "mortos": "Mortos",
        "arthur": "Mortos",
        "flowborn": "Flowborn (Marksman)",
        "flowborn(marksman)": "Flowborn (Marksman)",
        "flowborn(archer)": "Flowborn (Marksman)",
        "flowborn/marksman": "Flowborn (Marksman)",
        "flowborn/archer": "Flowborn (Marksman)",
        "flowborn mm": "Flowborn (Marksman)",
        "flowborn(mage)": "Flowborn (Mage)",
        "flowborn/mage": "Flowborn (Mage)",
        "flowborn mage": "Flowborn (Mage)",
        "illumia": "Ilumia",
        "sikong zhen": "Bolt Baron",
        "sikong": "Bolt Baron",
        "jinna": "Jinnar",
        "wiro sableng": "Wiro",
        "ming shiyin": "Ming",
        "doria": "Dolia",
    }
    for k, v in aliases.items():
        lookup[k] = v
        lookup[re.sub(r"[^a-z0-9]", "", k)] = v

    def normalize(raw_name: str) -> str:
        if not raw_name:
            return ""
        s = raw_name.strip().lower()
        if s in lookup:
            return lookup[s]
        alnum = re.sub(r"[^a-z0-9]", "", s)
        return lookup.get(alnum, raw_name.strip().title())

    return normalize


TEAM_ALIASES = {
    # RPL (Thailand)
    "GODJI CHECK": "GJC",
    "GODJI": "GJC",
    "GJC": "GJC",
    "TENACITY": "TEN",
    "TEN": "TEN",
    "SOLYX": "SLX",
    "SLX": "SLX",
    "HYDRA": "HD",
    "HYDRA ESPORTS": "HD",
    "HD": "HD",
    "FULL SENSE": "FS",
    "FS": "FS",
    "BACON": "BAC",
    "BACON TIME": "BAC",
    "BAC": "BAC",
    "TALON": "TLN",
    "TLN": "TLN",
    "EARENA": "EA",
    "EA": "EA",
    "BURIRAM UNITED ESPORTS": "BRU",
    "BURIRAM": "BRU",
    "BRU": "BRU",
    "KING OF GAMERS CLUB": "KOG",
    "KING OF GAMERS": "KOG",
    "KOG": "KOG",
    "PSG ESPORTS": "PSG",
    "PSG": "PSG",
    # AOG (Vietnam)
    "SP": "SGP",
    "SAIGON PHANTOM": "SGP",
    "SGP": "SGP",
    "TEAM FLASH": "FL",
    "FLASH": "FL",
    "FL": "FL",
    "FPT X FLASH": "FPT",
    "FPT FLASH": "FPT",
    "FPT": "FPT",
    "ONE STAR ESPORTS": "1S",
    "ONE STAR": "1S",
    "1S": "1S",
    "FPL HCMC": "FPL",
    "FPT POLYTECHNIC": "FPL",
    "FPL": "FPL",
    "GAM ESPORTS": "GAM",
    "GAM": "GAM",
    "SECRET": "TS",
    "TEAM SECRET": "TS",
    "TS": "TS",
    "BOOM ESPORTS VN": "BOOM",
    "BOOM ESPORTS V": "BOOM",
    "BOOM ESPORTS": "BOOM",
    "BOOM VN": "BOOM",
    "BOOM": "BOOM",
    "REX REGUM QEON VN": "RRQ",
    "RRQ VN": "RRQ",
    "RRQ": "RRQ",
    "BOX GAMING": "BOX",
    "BOX": "BOX",
    "TDT ESPORTS": "TDT",
    "TDT": "TDT",
    "SUPER NOVA": "SPN",
    "SUPERNOVA": "SPN",
    "SPN": "SPN",
    "BLACK SENSE": "BSS",
    "BSS": "BSS",
    "TT GAMING VN": "TTVN",
    "TTVN": "TTVN",
    # GCS (Taiwan)
    "WANIN FLASH WOLVES": "FW",
    "FLASH WOLVES": "FW",
    "FW": "FW",
    "ONE TEAM": "ONE",
    "ONE TEAM ESPORTS": "ONE",
    "ONE": "ONE",
    "LIT TEAM": "LIT",
    "LIT": "LIT",
    "DEEP CROSS GAMING": "DCG",
    "DCG": "DCG",
    "BANMEI GAMING": "BMG",
    "BMG": "BMG",
    "ANK GAMING": "ANK",
    "ANK": "ANK",
    "HONG KONG ATTITUDE": "HKA",
    "HKA": "HKA",
    # APL / AIC (International / Wildcard)
    "GG LIVE": "GGL",
    "GGL": "GGL",
}

# Verified durations from official broadcast VODs when Liquipedia omits |length=
MANUAL_LENGTH_OVERRIDES = {
    ("Arena of Glory", "2026/Spring/Group Stage 1", "April 10, 2026 - 19:30", frozenset({"GAM", "BOX"}), 4): "21:25",
}

# Verified hero-pick corrections from official broadcast draft screenshots when Liquipedia has a typo.
# Key: (league, f"{year}/{stage}", date_day, frozenset({team1, team2}), game_num, team_code) -> {lane_idx: hero}
MANUAL_PICK_OVERRIDES = {
    (
        "Arena of Valor International Championship",
        "2026/Playoffs",
        "December 27, 2026",
        frozenset({"FPL", "TEN"}),
        2,
        "FPL",
    ): {0: "Riktor"},  # Liquipedia listed Marja (violates GBP with FPL's G6 Marja); broadcast B5 is Riktor
}


def _apply_pick_overrides(
    picks: list[str],
    league: str,
    year: str,
    stage: str,
    match_date: str,
    teams: frozenset[str],
    game_num: int,
    team_code: str,
) -> list[str]:
    date_day = normalize_match_date((match_date or "").split(" - ")[0])
    key = (league, f"{year}/{stage}" if year else stage, date_day, teams, game_num, team_code)
    overrides = MANUAL_PICK_OVERRIDES.get(key)
    if not overrides:
        return picks
    out = list(picks)
    for idx, hero in overrides.items():
        if 0 <= idx < len(out):
            out[idx] = hero
    return out


def apply_manual_pick_overrides_to_archive(all_games: list[dict]) -> int:
    """Apply MANUAL_PICK_OVERRIDES to existing game records and recompute series global bans."""
    by_series: dict[str, list[dict]] = {}
    for g in all_games:
        by_series.setdefault(g.get("series_id", ""), []).append(g)

    patched_games = 0
    for games in by_series.values():
        games_sorted = sorted(games, key=lambda x: x.get("game_number", 0))
        series_changed = False
        for g in games_sorted:
            teams = frozenset({g.get("blue_team", ""), g.get("red_team", "")})
            new_b = _apply_pick_overrides(
                g["blue_picks"],
                g.get("league", ""),
                str(g.get("year", "")),
                g.get("stage", ""),
                g.get("date", ""),
                teams,
                int(g.get("game_number", 0)),
                g.get("blue_team", ""),
            )
            new_r = _apply_pick_overrides(
                g["red_picks"],
                g.get("league", ""),
                str(g.get("year", "")),
                g.get("stage", ""),
                g.get("date", ""),
                teams,
                int(g.get("game_number", 0)),
                g.get("red_team", ""),
            )
            if new_b != g["blue_picks"] or new_r != g["red_picks"]:
                g["blue_picks"] = new_b
                g["red_picks"] = new_r
                series_changed = True
                patched_games += 1
        if series_changed:
            used_by_team: dict[str, list[str]] = {}
            for g in games_sorted:
                is_ub = bool(g.get("is_ultimate_battle")) or (
                    int(g.get("bestof", 0)) == 7 and int(g.get("game_number", 0)) == 7
                )
                bt, rt = g["blue_team"], g["red_team"]
                g["blue_global_bans"] = [] if is_ub else list(used_by_team.get(bt, []))
                g["red_global_bans"] = [] if is_ub else list(used_by_team.get(rt, []))
                used_by_team.setdefault(bt, []).extend(g["blue_picks"])
                used_by_team.setdefault(rt, []).extend(g["red_picks"])
    return patched_games


_ABBR_MONTHS = {
    "Jan": "January",
    "Feb": "February",
    "Mar": "March",
    "Apr": "April",
    "Jun": "June",
    "Jul": "July",
    "Aug": "August",
    "Sep": "September",
    "Sept": "September",
    "Oct": "October",
    "Nov": "November",
    "Dec": "December",
}


def normalize_match_date(raw_date: str) -> str:
    """Expand abbreviated English month names (e.g. 'Dec 3, 2026') to full month names."""
    s = (raw_date or "").strip()
    if not s:
        return ""
    return re.sub(
        r"^(" + "|".join(_ABBR_MONTHS.keys()) + r")\.?(?=\s+\d)",
        lambda m: _ABBR_MONTHS[m.group(1)],
        s,
    )


def normalize_team(raw_team: str) -> str:
    """Normalize raw team string to standard official esports abbreviation."""
    if not raw_team:
        return ""
    s = raw_team.strip().upper()
    return TEAM_ALIASES.get(s, s)


def normalize_team_for_year(raw_team: str, year: str | int) -> str:
    """Normalize team name with year-aware Liquipedia aliases (FL -> FPT for 2025+)."""
    code = normalize_team(raw_team)
    year_str = str(year).strip()
    if year_str.isdigit() and int(year_str) >= 2025 and code == "FL":
        return "FPT"
    return code


def extract_balanced_templates(text: str, template_prefix: str):
    """Find all top-level {{TemplatePrefix ... }} blocks using brace balancing."""
    blocks = []
    pattern = re.compile(r"\{\{\s*" + re.escape(template_prefix) + r"\b", re.IGNORECASE)
    for m in pattern.finditer(text):
        start = m.start()
        depth = 0
        i = start
        n = len(text)
        while i < n - 1:
            if text[i : i + 2] == "{{":
                depth += 1
                i += 2
            elif text[i : i + 2] == "}}":
                depth -= 1
                i += 2
                if depth == 0:
                    blocks.append(text[start:i])
                    break
            else:
                i += 1
    return blocks


def fetch_liquipedia_wikitext_batches(pages):
    """Fetch wikitext for tournament pages in batches of 25 with polite rate-limiting."""
    results = {}
    batches = list(itertools.batched(pages, 25))
    for batch_idx, batch in enumerate(batches, start=1):
        print(f"Fetching Liquipedia batch {batch_idx} ({len(batch)} pages)...")
        url = "https://liquipedia.net/arenaofvalor/api.php"
        params = {
            "action": "query",
            "prop": "revisions",
            "rvprop": "content",
            "redirects": 1,
            "titles": "|".join(batch),
            "format": "json",
        }
        r = requests.get(url, params=params, headers=HEADERS, timeout=30)
        r.raise_for_status()
        data = r.json()
        for p in data.get("query", {}).get("pages", {}).values():
            title = p.get("title")
            wt = p.get("revisions", [{}])[0].get("*", "") if "revisions" in p else ""
            if title and wt:
                results[title] = wt
        if batch_idx < len(batches):
            time.sleep(1.5)
    return results


def parse_match_block(match_wt: str, tournament_page: str, series_idx: int, normalize_hero):
    """Parse a single {{Match ...}} block into ordered games with Global Ban tracking."""
    # Extract tournament metadata
    parts = tournament_page.split("/")
    league = parts[0]
    year = parts[1] if len(parts) > 1 else ""
    stage = "/".join(parts[2:]) if len(parts) > 2 else ""

    bestof_m = re.search(r"\|\s*bestof\s*=\s*(\d+)", match_wt)
    bestof = int(bestof_m.group(1)) if bestof_m else 5

    date_m = re.search(r"\|\s*date\s*=\s*([^\n|]+)", match_wt)
    match_date = normalize_match_date(re.sub(r"\{\{[^}]+\}\}", "", date_m.group(1))) if date_m else ""

    opp1_m = re.search(r"\|\s*opponent1\s*=\s*\{\{(?:TeamOpponent|LiteralOpponent)\|([^|\n}]+)", match_wt)
    opp2_m = re.search(r"\|\s*opponent2\s*=\s*\{\{(?:TeamOpponent|LiteralOpponent)\|([^|\n}]+)", match_wt)
    team1 = normalize_team_for_year(opp1_m.group(1), year) if opp1_m else "TEAM1"
    team2 = normalize_team_for_year(opp2_m.group(1), year) if opp2_m else "TEAM2"

    # Find all |mapX={{Map ... }} blocks in order
    map_entries = []
    for map_num in range(1, 10):
        map_m = re.search(rf"\|\s*map{map_num}\s*=\s*(\{{\{{\s*Map\b)", match_wt, re.IGNORECASE)
        if not map_m:
            continue
        start = map_m.start(1)
        sub_blocks = extract_balanced_templates(match_wt[start:], "Map")
        if sub_blocks:
            map_entries.append((map_num, sub_blocks[0]))

    # Liquipedia occasionally omits |bestof=7 on Bo7 match blocks (falling back to 5).
    # Infer Bo7 when more than 5 games exist or either team reached 4 wins.
    if bestof < 7:
        t1_wins = sum(1 for _, mw in map_entries if re.search(r"\|\s*winner\s*=\s*1\b", mw))
        t2_wins = sum(1 for _, mw in map_entries if re.search(r"\|\s*winner\s*=\s*2\b", mw))
        if len(map_entries) > 5 or max(t1_wins, t2_wins) >= 4:
            bestof = 7

    series_games = []
    # Track heroes already played by Team 1 and Team 2 in this series (Global Ban Pick)
    team1_used_heroes = []
    team2_used_heroes = []

    for game_num, map_wt in map_entries:
        t1side_m = re.search(r"\|\s*team1side\s*=\s*(blue|red)", map_wt, re.IGNORECASE)
        t2side_m = re.search(r"\|\s*team2side\s*=\s*(blue|red)", map_wt, re.IGNORECASE)
        winner_m = re.search(r"\|\s*winner\s*=\s*([12])", map_wt)
        len_m = re.search(r"\|\s*length\s*=\s*([0-9:;]+)", map_wt)

        t1_side = t1side_m.group(1).lower() if t1side_m else ""
        t2_side = t2side_m.group(1).lower() if t2side_m else ""
        if not t1_side and t2_side:
            t1_side = "red" if t2_side == "blue" else "blue"
        elif not t2_side and t1_side:
            t2_side = "red" if t1_side == "blue" else "blue"

        winner = int(winner_m.group(1)) if winner_m else 0
        game_length = len_m.group(1).replace(";", ":") if len_m else ""
        if not game_length:
            override_key = (
                league,
                f"{year}/{stage}" if year else stage,
                match_date,
                frozenset({team1, team2}),
                game_num,
            )
            game_length = MANUAL_LENGTH_OVERRIDES.get(override_key, "")

        t1_picks = []
        t2_picks = []
        for h_idx in range(1, 6):
            m1 = re.search(rf"\|\s*t1h{h_idx}\s*=\s*([^\n|}}]+)", map_wt)
            m2 = re.search(rf"\|\s*t2h{h_idx}\s*=\s*([^\n|}}]+)", map_wt)
            h1 = normalize_hero(m1.group(1)) if m1 and m1.group(1).strip() else ""
            h2 = normalize_hero(m2.group(1)) if m2 and m2.group(1).strip() else ""
            if h1:
                t1_picks.append(h1)
            if h2:
                t2_picks.append(h2)

        t1_bans = []
        t2_bans = []
        for b_idx in range(1, 5):
            mb1 = re.search(rf"\|\s*t1b{b_idx}\s*=\s*([^\n|}}]+)", map_wt)
            mb2 = re.search(rf"\|\s*t2b{b_idx}\s*=\s*([^\n|}}]+)", map_wt)
            b1 = normalize_hero(mb1.group(1)) if mb1 and mb1.group(1).strip() else ""
            b2 = normalize_hero(mb2.group(1)) if mb2 and mb2.group(1).strip() else ""
            t1_bans.append(b1)
            t2_bans.append(b2)

        # Require complete 5v5 picks to include in draft dataset
        if len(t1_picks) < 5 or len(t2_picks) < 5:
            continue

        teams_pair = frozenset({team1, team2})
        t1_picks = _apply_pick_overrides(t1_picks, league, year, stage, match_date, teams_pair, game_num, team1)
        t2_picks = _apply_pick_overrides(t2_picks, league, year, stage, match_date, teams_pair, game_num, team2)

        # In Game 7 of BO7 (Ultimate Battle), Global Ban Pick resets
        is_ultimate_battle = bestof == 7 and game_num == 7
        t1_global_bans = [] if is_ultimate_battle else list(team1_used_heroes)
        t2_global_bans = [] if is_ultimate_battle else list(team2_used_heroes)

        # Normalize to Blue Side vs Red Side perspective
        if t1_side == "red":
            blue_team, red_team = team2, team1
            blue_picks, red_picks = t2_picks, t1_picks
            blue_bans, red_bans = t2_bans, t1_bans
            blue_global_bans, red_global_bans = t2_global_bans, t1_global_bans
            blue_win = 1 if winner == 2 else (0 if winner == 1 else -1)
        else:
            blue_team, red_team = team1, team2
            blue_picks, red_picks = t1_picks, t2_picks
            blue_bans, red_bans = t1_bans, t2_bans
            blue_global_bans, red_global_bans = t1_global_bans, t2_global_bans
            blue_win = 1 if winner == 1 else (0 if winner == 2 else -1)

        series_id = f"{league}_{year}_{stage}_S{series_idx}".replace(" ", "_")
        game_record = {
            "series_id": series_id,
            "league": league,
            "year": year,
            "stage": stage,
            "date": match_date,
            "bestof": bestof,
            "game_number": game_num,
            "is_ultimate_battle": is_ultimate_battle,
            "length": game_length,
            "blue_team": blue_team,
            "red_team": red_team,
            "blue_win": blue_win,
            "blue_bans": blue_bans,
            "red_bans": red_bans,
            "blue_picks": blue_picks,
            "red_picks": red_picks,
            "blue_global_bans": blue_global_bans,
            "red_global_bans": red_global_bans,
        }
        series_games.append(game_record)

        # Add picks from this game to each team's Global Ban pool for subsequent games in the series
        team1_used_heroes.extend(t1_picks)
        team2_used_heroes.extend(t2_picks)

    return series_games


def format_flat_row(g: dict) -> dict:
    """Format a single game record into a flattened CSV row."""
    b_bans = g["blue_bans"] + [""] * (4 - len(g["blue_bans"]))
    r_bans = g["red_bans"] + [""] * (4 - len(g["red_bans"]))
    b_picks = g["blue_picks"] + [""] * (5 - len(g["blue_picks"]))
    r_picks = g["red_picks"] + [""] * (5 - len(g["red_picks"]))

    return {
        "series_id": g["series_id"],
        "league": g["league"],
        "year": g["year"],
        "stage": g["stage"],
        "date": g["date"],
        "bestof": g["bestof"],
        "game_number": g["game_number"],
        "is_ultimate_battle": g["is_ultimate_battle"],
        "length": g["length"],
        "blue_team": g["blue_team"],
        "red_team": g["red_team"],
        "blue_win": g["blue_win"],
        # Phase 1 Bans
        "blue_ban_1": b_bans[0],
        "red_ban_1": r_bans[0],
        "blue_ban_2": b_bans[1],
        "red_ban_2": r_bans[1],
        # Phase 2 Bans
        "red_ban_3": r_bans[2],
        "blue_ban_3": b_bans[2],
        "red_ban_4": r_bans[3],
        "blue_ban_4": b_bans[3],
        # Blue Picks (1-5)
        "blue_pick_1": b_picks[0],
        "blue_pick_2": b_picks[1],
        "blue_pick_3": b_picks[2],
        "blue_pick_4": b_picks[3],
        "blue_pick_5": b_picks[4],
        # Red Picks (1-5)
        "red_pick_1": r_picks[0],
        "red_pick_2": r_picks[1],
        "red_pick_3": r_picks[2],
        "red_pick_4": r_picks[3],
        "red_pick_5": r_picks[4],
        # Global Bans (previously used heroes in same series)
        "blue_global_bans_count": len(g["blue_global_bans"]),
        "red_global_bans_count": len(g["red_global_bans"]),
        "blue_global_bans": "|".join(g["blue_global_bans"]),
        "red_global_bans": "|".join(g["red_global_bans"]),
    }


def _make_game_key(m: dict) -> tuple:
    """Build a deduplication key tolerant of minor match-time edits on Liquipedia."""
    date_day = normalize_match_date((m.get("date") or "").split(" - ")[0])
    return (
        m.get("league"),
        m.get("stage"),
        date_day,
        frozenset([m.get("blue_team"), m.get("red_team")]),
        m.get("game_number"),
    )


def main():
    normalize_hero = build_hero_normalizer()
    json_path = DATA_DIR / "matches_draft_full.json"
    csv_path = DATA_DIR / "matches_draft_flat.csv"

    existing_games = []
    existing_keys = set()
    max_series_idx = 0
    if json_path.exists():
        with open(json_path, "r", encoding="utf-8") as f:
            existing_games = json.load(f)
        existing_keys = {_make_game_key(m) for m in existing_games}
        for m in existing_games:
            sid = m.get("series_id", "")
            if "_S" in sid:
                try:
                    s_num = int(sid.split("_S")[-1])
                    if s_num > max_series_idx:
                        max_series_idx = s_num
                except ValueError:
                    pass
        print(f"Loaded {len(existing_games)} existing games. Highest series index: {max_series_idx}")

    raw_pages = fetch_liquipedia_wikitext_batches(TOURNAMENT_PAGES)

    all_games = list(existing_games)
    key_to_series_id = {_make_game_key(g): g.get("series_id") for g in all_games}
    new_games_count = 0
    series_counter = max_series_idx

    for page_title, wt in raw_pages.items():
        match_blocks = extract_balanced_templates(wt, "Match")
        page_new_count = 0
        for m_block in match_blocks:
            # Probe games
            probe_games = parse_match_block(m_block, page_title, series_counter + 1, normalize_hero)
            if not probe_games:
                continue

            # Check if any games in this match block are new; reuse series_id if earlier games already exist
            new_in_block = [g for g in probe_games if _make_game_key(g) not in existing_keys]
            if not new_in_block:
                continue

            existing_sid = next(
                (key_to_series_id[_make_game_key(g)] for g in probe_games if _make_game_key(g) in key_to_series_id),
                None,
            )
            if existing_sid:
                actual_games = [dict(g, series_id=existing_sid) for g in probe_games]
            else:
                series_counter += 1
                actual_games = parse_match_block(m_block, page_title, series_counter, normalize_hero)
            for g in actual_games:
                gk = _make_game_key(g)
                if gk not in existing_keys:
                    all_games.append(g)
                    existing_keys.add(gk)
                    key_to_series_id[gk] = g.get("series_id")
                    new_games_count += 1
                    page_new_count += 1

        if page_new_count > 0:
            print(f"  {page_title}: added {page_new_count} new draft games")

    patched = apply_manual_pick_overrides_to_archive(all_games)
    if patched:
        print(f"Applied MANUAL_PICK_OVERRIDES to {patched} game(s) and recomputed series global bans.")

    flat_rows = [format_flat_row(g) for g in all_games]

    with open(json_path, "w", encoding="utf-8") as f:
        json.dump(all_games, f, ensure_ascii=False, indent=2)

    df = pd.DataFrame(flat_rows)
    df.to_csv(csv_path, index=False, encoding="utf-8-sig")

    print(f"\nTotal complete professional draft games collected: {len(all_games)} (+{new_games_count} new)")
    print(f"Saved JSON to: {json_path}")
    print(f"Saved CSV to:  {csv_path}")

    try:
        from scripts.sync_metadata import sync_metadata

        sync_metadata(quiet=False)
    except Exception as e:  # noqa: BLE001
        print(f"[WARN] Failed to auto-sync dataset metadata: {e}")


if __name__ == "__main__":
    main()
