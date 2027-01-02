"""High-performance automated draft screenshot processor using Global Hungarian Bipartite Matching.

Reads draft broadcast screenshots, matches hero portraits using linear_sum_assignment
against the template bank in data/broadcast_templates/, solves a global 2D bipartite
assignment across the screenshot batch against candidate games in data/matches_draft_full.json,
extracts chronological pick order, files the screenshots, and records ground truth in
data/true_pick_order.json.
"""

import argparse
import bisect
import json
import re
import shutil
import sys
from datetime import datetime
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.optimize import linear_sum_assignment

_REPO_ROOT = Path(__file__).resolve().parent.parent
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

DATA_DIR = _REPO_ROOT / "data"
TEMPLATES_DIR = DATA_DIR / "broadcast_templates"
TRUE_ORDER_PATH = DATA_DIR / "true_pick_order.json"
MATCHES_PATH = DATA_DIR / "matches_draft_full.json"

# League overlay coordinate presets
LEAGUE_LAYOUTS = {
    "aog": {
        "blue_xs": [0.022, 0.115, 0.208, 0.300, 0.393],
        "red_xs": [0.887, 0.795, 0.702, 0.610, 0.518],  # Mirrored: right-to-left
        "y_top": 0.26,
        "y_bottom": 0.78,
        "card_w": 0.090,
    },
    "rpl": {
        "blue_xs": [0.003, 0.076, 0.149, 0.222, 0.295],
        "red_xs": [0.922, 0.849, 0.776, 0.703, 0.630],  # Mirrored: right-to-left
        "y_top": 0.27,
        "y_bottom": 0.79,
        "card_w": 0.072,
    },
    "gcs": {
        "blue_xs": [0.003, 0.089, 0.175, 0.261, 0.347],
        "red_xs": [0.914, 0.828, 0.742, 0.656, 0.570],  # Mirrored: right-to-left
        "y_top": 0.26,
        "y_bottom": 0.78,
        "card_w": 0.084,
    },
    "apl": {
        "blue_xs": [0.015, 0.111, 0.207, 0.303, 0.399],
        "red_xs": [0.889, 0.793, 0.697, 0.601, 0.505],  # Mirrored: right-to-left
        "y_top": 0.37,
        "y_bottom": 0.88,
        "card_w": 0.092,
    },
    "aic": {
        "blue_xs": [0.002, 0.075, 0.148, 0.221, 0.294],
        "red_xs": [0.919, 0.846, 0.773, 0.700, 0.627],  # Mirrored: right-to-left
        "y_top": 0.25,
        "y_bottom": 0.90,
        "card_w": 0.071,
    },
    # Cropped AIC Swiss/Playoffs bottom-bar captures (~1355x275, aspect ratio > 3.5)
    "aic_bar": {
        "blue_xs": [0.025, 0.110, 0.194, 0.279, 0.363],
        "red_xs": [0.923, 0.838, 0.753, 0.669, 0.584],  # Mirrored: right-to-left
        "y_top": 0.33,
        "y_bottom": 0.96,
        "card_w": 0.065,
    },
}

LEAGUE_SERIES_PREFIXES = {
    "aog": "Arena_of_Glory_2026",
    "rpl": "RoV_Pro_League_2026",
    "gcs": "Garena_Challenger_Series_2026",
    "apl": "Arena_of_Valor_Premier_League_2026",
    "aic": "Arena_of_Valor_International_Championship_2026",
}

TARGET_SIZE = (64, 80)
SKIP_CONFLICT_MARGIN = 20.0

TEAM_CODES = {
    # AOG
    "RRQ VN": "rrq",
    "BOOM ESPORTS VN": "boom",
    "BOOM ESPORTS": "boom",
    "BOOM VN": "boom",
    "BOOM": "boom",
    "FL": "fpt",
    "FPT": "fpt",
    "FPT FLASH": "fpt",
    "FPT X FLASH": "fpt",
    "FPL": "fpl",
    "GAM": "gam",
    "BOX": "box",
    "1S": "1s",
    "SECRET": "secret",
    "TEAM SECRET": "secret",
    "SP": "sgp",
    "SGP": "sgp",
    "SAIGON PHANTOM": "sgp",
    # RPL
    "KOG": "kog",
    "BRU": "bru",
    "GJC": "gjc",
    "HD": "hd",
    "TEN": "ten",
    "TENACITY": "ten",
    "FS": "fs",
    "BAC": "bac",
    "EA": "ea",
    "SLX": "slx",
    "SOLYX": "slx",
    # GCS & APL
    "CARNIFEX": "cfx",
    "TIMELESS": "tl",
    "ONE": "one",
    "HKA": "hka",
    "ANK": "ank",
    "BMG": "bmg",
    "DCG": "dcg",
    "FW": "fw",
    "LIT": "lit",
}


def load_templates():
    templates = {}
    for p in TEMPLATES_DIR.glob("*.png"):
        with Image.open(p) as im:
            templates[p.stem] = np.array(im.convert("RGB"), dtype=np.float32)
    return templates


def extract_crops(im, layout):
    W, H = im.size
    y_top = layout["y_top"]
    y_bot = layout["y_bottom"]
    cw = layout["card_w"]

    b_crops = []
    for x in layout["blue_xs"]:
        box = (int(W * x), int(H * y_top), int(W * (x + cw)), int(H * y_bot))
        c = im.crop(box).convert("RGB").resize(TARGET_SIZE, Image.Resampling.LANCZOS)
        b_crops.append(np.array(c, dtype=np.float32))

    r_crops = []
    for x in layout["red_xs"]:
        box = (int(W * x), int(H * y_top), int(W * (x + cw)), int(H * y_bot))
        c = im.crop(box).convert("RGB").resize(TARGET_SIZE, Image.Resampling.LANCZOS)
        r_crops.append(np.array(c, dtype=np.float32))

    return b_crops, r_crops


def _parse_series_index(series_id: str) -> int:
    match = re.search(r"_S(\d+)$", series_id or "")
    if match:
        return int(match.group(1))
    digits = re.findall(r"\d+", series_id or "")
    return int(digits[-1]) if digits else 0


def precompute_side_distances(
    crops: list[np.ndarray], template_names: list[str], template_stack: np.ndarray
) -> dict[str, np.ndarray]:
    """Compute a (5,) mean-L1 distance vector per template once per image side."""
    if not template_names:
        return {}
    crop_stack = np.stack(crops, axis=0)  # (5, H, W, 3)
    # Broadcast (5, 1, H, W, 3) - (1, T, H, W, 3) -> (5, T)
    diffs = np.mean(np.abs(crop_stack[:, None, ...] - template_stack[None, ...]), axis=(2, 3, 4))
    return {name: diffs[:, idx] for idx, name in enumerate(template_names)}


def score_image_against_game(
    b_crops,
    r_crops,
    g,
    templates,
    *,
    b_dists: dict[str, np.ndarray] | None = None,
    r_dists: dict[str, np.ndarray] | None = None,
):
    bp, rp = g["blue_picks"], g["red_picks"]

    C_b = np.full((5, 5), 255.0, dtype=np.float32)
    for j, hero in enumerate(bp):
        if b_dists is not None:
            vec = b_dists.get(hero)
            if vec is not None:
                C_b[:, j] = vec
        else:
            tmpl = templates.get(hero)
            if tmpl is not None:
                for i in range(5):
                    C_b[i, j] = float(np.mean(np.abs(b_crops[i] - tmpl)))
    r_b, c_b = linear_sum_assignment(C_b)
    cost_b = float(C_b[r_b, c_b].sum())
    assign_b = [bp[c] for c in c_b]
    max_slot_b = float(C_b[r_b, c_b].max())

    C_r = np.full((5, 5), 255.0, dtype=np.float32)
    for j, hero in enumerate(rp):
        if r_dists is not None:
            vec = r_dists.get(hero)
            if vec is not None:
                C_r[:, j] = vec
        else:
            tmpl = templates.get(hero)
            if tmpl is not None:
                for i in range(5):
                    C_r[i, j] = float(np.mean(np.abs(r_crops[i] - tmpl)))
    r_r, c_r = linear_sum_assignment(C_r)
    cost_r = float(C_r[r_r, c_r].sum())
    assign_r = [rp[c] for c in c_r]
    max_slot_r = float(C_r[r_r, c_r].max())

    return cost_b + cost_r, assign_b, assign_r, max(max_slot_b, max_slot_r)


def match_image_against_candidates(b_crops, r_crops, candidate_games, templates):
    scored = []
    for g in candidate_games:
        cost, assign_b, assign_r, _ = score_image_against_game(b_crops, r_crops, g, templates)
        scored.append((cost, g, assign_b, assign_r))
    scored.sort(key=lambda x: x[0])
    return scored


def _parse_match_datetime(dt_str: str) -> datetime:
    try:
        return datetime.strptime(f"2026 {dt_str}", "%Y %B %d, 2026 - %H:%M")
    except ValueError:
        return datetime(2026, 1, 1)


INTERNATIONAL_STAGE_CONFIGS = {
    "apl": [
        ("Wildcard", "wildcard", "wc"),
        ("Swiss_Stage", "swiss_stage", "ss"),
        ("Playoffs", "playoffs", "po"),
    ],
    "aic": [
        ("Wildcard", "wildcard", "wc"),
        ("Swiss_Stage", "swiss_stage", "ss"),
        ("Knockout_Stage", "knockout_stage", "ko"),
        ("Playoffs", "playoffs", "po"),
    ],
}


def build_international_series_schedule(all_matches, league: str):
    """Compute (stage_folder, stage_code, day_num, match_in_day) for APL/AIC 2026 series."""
    prefix = LEAGUE_SERIES_PREFIXES[league]
    stage_configs = INTERNATIONAL_STAGE_CONFIGS[league]
    schedule = {}
    for stage_token, folder_name, stage_code in stage_configs:
        series_dates = {}
        for m in all_matches:
            sid = m.get("series_id", "")
            if f"{prefix}_{stage_token}" in sid:
                series_dates[sid] = m.get("date", "")
        sorted_sids = sorted(
            series_dates.items(),
            key=lambda x: (_parse_match_datetime(x[1]), _parse_series_index(x[0])),
        )
        unique_days = sorted({_parse_match_datetime(dt).date() for _, dt in sorted_sids})
        day_index = {d: i + 1 for i, d in enumerate(unique_days)}
        day_match_counters = {}
        for sid, dt in sorted_sids:
            d_obj = _parse_match_datetime(dt).date()
            d_num = day_index[d_obj]
            day_match_counters[d_num] = day_match_counters.get(d_num, 0) + 1
            m_in_day = day_match_counters[d_num]
            schedule[sid] = (folder_name, stage_code, d_num, m_in_day)
    return schedule


def format_international_filename(league, series_id, game_num, blue_team, red_team, schedule):
    folder_name, stage_code, day_num, match_num = schedule.get(
        series_id, ("swiss_stage", "ss", 1, _parse_series_index(series_id))
    )
    t1_code = TEAM_CODES.get(blue_team, blue_team.lower().replace(" ", ""))
    t2_code = TEAM_CODES.get(red_team, red_team.lower().replace(" ", ""))
    fname = f"2026_{stage_code}_d{day_num}_m{match_num}_g{game_num}_{league}_{t1_code}_vs_{t2_code}.png"
    return f"2026_{league}/{folder_name}/{fname}"


_AOG_WINTER_SCHEDULE: tuple[tuple[int, int, int], ...] = (
    (2, 1, 1),
    (4, 1, 2),
    (6, 1, 3),
    (10, 2, 4),
    (14, 2, 5),
    (17, 2, 6),
    (19, 3, 7),
    (22, 3, 8),
    (25, 3, 9),
    (28, 3, 10),
    (31, 4, 11),
    (34, 4, 12),
    (36, 4, 13),
    (908, 5, 14),
    (911, 5, 15),
    (914, 5, 16),
    (917, 5, 17),
    (920, 6, 18),
    (923, 6, 19),
    (926, 6, 20),
    (929, 6, 21),
    (932, 7, 22),
    (935, 7, 23),
    (938, 8, 24),
)
_AOG_WINTER_CUTOFFS = [entry[0] for entry in _AOG_WINTER_SCHEDULE]


def format_aog_filename(series_id, game_num, blue_team, red_team):
    s_idx = _parse_series_index(series_id)
    t1_code = TEAM_CODES.get(blue_team, blue_team.lower().replace(" ", ""))
    t2_code = TEAM_CODES.get(red_team, red_team.lower().replace(" ", ""))

    if "Playoffs" in series_id:
        fname = f"2026_po_m{s_idx}_g{game_num}_win_aog_{t1_code}_vs_{t2_code}.png"
        return f"2026_aog_winter/playoffs/{fname}"

    pos = bisect.bisect_left(_AOG_WINTER_CUTOFFS, s_idx)
    if pos < len(_AOG_WINTER_SCHEDULE):
        _, week, day = _AOG_WINTER_SCHEDULE[pos]
    else:
        week, day = 8, 25

    fname = f"2026_w{week}_d{day}_m{s_idx}_g{game_num}_win_aog_{t1_code}_vs_{t2_code}.png"
    return f"2026_aog_winter/week{week}/{fname}"


def format_dest_path(league, series_id, game_num, blue_team, red_team, intl_schedule):
    if league in ("apl", "aic"):
        return format_international_filename(league, series_id, game_num, blue_team, red_team, intl_schedule)
    if league == "aog":
        return format_aog_filename(series_id, game_num, blue_team, red_team)
    t1_code = TEAM_CODES.get(blue_team, blue_team.lower().replace(" ", ""))
    t2_code = TEAM_CODES.get(red_team, red_team.lower().replace(" ", ""))
    s_idx = _parse_series_index(series_id)
    season = "win" if "Winter" in series_id else ("sum" if "Summer" in series_id else "spr")
    season_full = "winter" if "Winter" in series_id else ("summer" if "Summer" in series_id else "spring")
    if "Playoffs" in series_id:
        fname = f"2026_po_m{s_idx}_g{game_num}_{season}_{league}_{t1_code}_vs_{t2_code}.png"
        return f"2026_{league}_{season_full}/playoffs/{fname}"
    fname = f"2026_m{s_idx}_g{game_num}_{season}_{league}_{t1_code}_vs_{t2_code}.png"
    return f"2026_{league}_{season_full}/{fname}"


def filter_candidates_for_target(all_matches, existing_keys, league, input_dir: Path | None = None):
    prefix = LEAGUE_SERIES_PREFIXES[league]
    stage_filter = None
    if input_dir is not None:
        dir_str = input_dir.as_posix().lower()
        if "wildcard" in dir_str:
            stage_filter = "Wildcard"
        elif "swiss_stage" in dir_str:
            stage_filter = "Swiss_Stage"
        elif "playoffs" in dir_str:
            stage_filter = "Playoffs"
        elif "knockout" in dir_str:
            stage_filter = "Knockout_Stage"

    candidates = []
    for m in all_matches:
        sid = m.get("series_id", "")
        if prefix not in sid:
            continue
        if stage_filter and stage_filter not in sid:
            continue
        if (sid, m["game_number"]) not in existing_keys:
            candidates.append(m)
    return candidates


def select_layout_for_image(im: Image.Image, league: str) -> dict:
    """Pick cropped bottom-bar coordinates automatically for wide AIC bar screenshots."""
    if league == "aic" and im.size[1] > 0 and (im.size[0] / im.size[1]) > 3.5:
        return LEAGUE_LAYOUTS["aic_bar"]
    return LEAGUE_LAYOUTS[league]


def overlay_aic_bar_templates(templates: dict[str, np.ndarray], true_order_data: dict) -> dict[str, np.ndarray]:
    """Harvest median templates from existing cropped AIC bottom-bar screenshots."""
    bar_layout = LEAGUE_LAYOUTS["aic_bar"]
    aic_crops: dict[str, list[np.ndarray]] = {}
    for g in true_order_data.get("games", []):
        shot = g.get("screenshot") or ""
        if "2026_aic/" not in shot or "wildcard" in shot:
            continue
        shot_path = DATA_DIR / "draft_screenshots" / shot
        if not shot_path.exists():
            continue
        with Image.open(shot_path) as im:
            if im.size[1] == 0 or (im.size[0] / im.size[1]) <= 3.5:
                continue
            bc, rc = extract_crops(im, bar_layout)
        for hero, crop in zip(g.get("blue_picks", []), bc):
            aic_crops.setdefault(hero, []).append(crop)
        for hero, crop in zip(g.get("red_picks", []), rc):
            aic_crops.setdefault(hero, []).append(crop)

    if not aic_crops:
        return templates
    merged = dict(templates)
    for hero, crops in aic_crops.items():
        merged[hero] = np.median(np.stack(crops, axis=0), axis=0)
    return merged


def process_screenshots(input_files, dry_run=False, league="aog", input_dir: Path | None = None):
    templates = load_templates()

    with open(MATCHES_PATH, "r", encoding="utf-8") as f:
        all_matches = json.load(f)

    with open(TRUE_ORDER_PATH, "r", encoding="utf-8") as f:
        true_order_data = json.load(f)

    if league == "aic":
        has_bar = False
        for f in input_files:
            with Image.open(f) as im:
                if im.size[1] > 0 and im.size[0] / im.size[1] > 3.5:
                    has_bar = True
                    break
        if has_bar:
            templates = overlay_aic_bar_templates(templates, true_order_data)

    existing_keys = {(g["series_id"], g["game_number"]) for g in true_order_data["games"]}
    candidate_games = filter_candidates_for_target(all_matches, existing_keys, league, input_dir)
    intl_schedule = build_international_series_schedule(all_matches, league) if league in ("apl", "aic") else {}
    series_canonical_teams = {}
    for m in all_matches:
        sid_m = m.get("series_id")
        gnum_m = m.get("game_number")
        if sid_m and (gnum_m == 1 or sid_m not in series_canonical_teams):
            series_canonical_teams[sid_m] = (m.get("blue_team"), m.get("red_team"))

    print(
        f"Loaded {len(templates)} templates, {len(candidate_games)} unrecorded candidate games for league '{league}'."
    )
    if not candidate_games:
        print("No unrecorded candidate games remain for this league/stage.")
        return

    n_imgs = len(input_files)
    n_cands = len(candidate_games)
    cost_matrix = np.zeros((n_imgs, n_cands), dtype=np.float32)
    max_slot_matrix = np.zeros((n_imgs, n_cands), dtype=np.float32)
    assignments_b = [[None] * n_cands for _ in range(n_imgs)]
    assignments_r = [[None] * n_cands for _ in range(n_imgs)]

    template_names = sorted(templates.keys())
    template_stack = (
        np.stack([templates[name] for name in template_names], axis=0) if template_names else np.empty((0,))
    )

    for i, fpath in enumerate(input_files):
        with Image.open(fpath) as im:
            layout = select_layout_for_image(im, league)
            b_crops, r_crops = extract_crops(im, layout)
        b_dists = precompute_side_distances(b_crops, template_names, template_stack)
        r_dists = precompute_side_distances(r_crops, template_names, template_stack)
        for j, g in enumerate(candidate_games):
            cost, ab, ar, max_slot_err = score_image_against_game(
                b_crops, r_crops, g, templates, b_dists=b_dists, r_dists=r_dists
            )
            cost_matrix[i, j] = cost
            max_slot_matrix[i, j] = max_slot_err
            assignments_b[i][j] = ab
            assignments_r[i][j] = ar

    # Global 2D Hungarian Bipartite Assignment across all screenshots in the batch
    row_ind, col_ind = linear_sum_assignment(cost_matrix)

    new_entries = []
    for i, j in zip(row_ind, col_ind):
        fpath = input_files[i]
        best_cost = float(cost_matrix[i, j])
        max_slot_err = float(max_slot_matrix[i, j])
        best_game = candidate_games[j]
        best_b = assignments_b[i][j]
        best_r = assignments_r[i][j]
        sid = best_game["series_id"]
        gnum = best_game["game_number"]

        sorted_row_costs = np.sort(cost_matrix[i])
        second_cost = float(sorted_row_costs[1]) if len(sorted_row_costs) > 1 else best_cost
        gap = second_cost - best_cost

        canon_blue, canon_red = series_canonical_teams.get(sid, (best_game["blue_team"], best_game["red_team"]))
        rel_dest = format_dest_path(league, sid, gnum, canon_blue, canon_red, intl_schedule)
        dest_abs = DATA_DIR / "draft_screenshots" / rel_dest

        row_min = float(cost_matrix[i].min())
        if best_cost - row_min > SKIP_CONFLICT_MARGIN:
            print(
                f"[SKIP] {fpath.name}: its best game is already claimed by another screenshot "
                f"(assigned cost {best_cost:.1f} vs own best {row_min:.1f}) — likely a duplicate capture."
            )
            continue

        print(f"Match: {fpath.name} -> {sid} G{gnum} ({best_game['blue_team']} vs {best_game['red_team']})")
        print(f"  Cost: {best_cost:.1f} (gap: {gap:.1f}, max_slot: {max_slot_err:.1f}) | Dest: {rel_dest}")
        if max_slot_err > 62.0:
            print(
                f"  [WARN] High single-slot L1 error ({max_slot_err:.1f} > 62.0) — verify image visually for broadcast overlay glitch!"
            )
        print(f"  Blue picks: {best_b}")
        print(f"  Red picks:  {best_r}")

        entry = {
            "series_id": sid,
            "game_number": gnum,
            "date": best_game.get("date", ""),
            "blue_team": best_game["blue_team"],
            "red_team": best_game["red_team"],
            "blue_picks": best_b,
            "red_picks": best_r,
            "source": "screenshot",
            "screenshot": rel_dest,
        }
        new_entries.append((fpath, dest_abs, entry))

    if not dry_run and new_entries:
        # Use two-phase rename via temporary paths to avoid overwriting when renaming in-place
        temp_moves = []
        for idx, (src_path, dest_path, entry) in enumerate(new_entries):
            dest_path.parent.mkdir(parents=True, exist_ok=True)
            if src_path.resolve() != dest_path.resolve():
                tmp_path = dest_path.parent / f".__tmp_ingest_{idx}_{dest_path.name}"
                shutil.move(str(src_path), str(tmp_path))
                temp_moves.append((tmp_path, dest_path))
            true_order_data["games"].append(entry)

        for tmp_path, dest_path in temp_moves:
            shutil.move(str(tmp_path), str(dest_path))

        # Sort games by series and game_number
        true_order_data["games"].sort(key=lambda x: (x["series_id"], x["game_number"]))

        with open(TRUE_ORDER_PATH, "w", encoding="utf-8") as f:
            json.dump(true_order_data, f, ensure_ascii=False, indent=2)

        print(f"\nSuccessfully filed and recorded {len(new_entries)} games in data/true_pick_order.json.")
        try:
            from scripts.sync_metadata import sync_metadata

            sync_metadata(quiet=False)
        except Exception as e:  # noqa: BLE001
            print(f"[WARN] Failed to auto-sync dataset metadata: {e}")
    elif dry_run:
        print(f"\n[Dry Run] Matched {len(new_entries)} games via global Hungarian assignment.")


def infer_league_from_dir(target_dir: Path, fallback: str = "aog") -> str:
    s = target_dir.as_posix().lower()
    for lg in ("aic", "apl", "aog", "rpl", "gcs"):
        if lg in s:
            return lg
    return fallback


def main():
    parser = argparse.ArgumentParser(description="Process draft broadcast screenshots")
    parser.add_argument("path", nargs="?", default=None, help="Optional folder path containing screenshots")
    parser.add_argument("--dir", dest="dir_opt", default=None, help="Directory containing screenshots to process")
    parser.add_argument("--dry-run", action="store_true", help="Run without moving files or updating JSON")
    parser.add_argument("--league", default=None, choices=["aog", "rpl", "gcs", "apl", "aic"], help="League preset")
    parser.add_argument(
        "--refresh",
        action="store_true",
        help="After ingesting, run scripts/refresh_draft_artifacts.py (training, stats, pro pools, Excel, metadata, audits)",
    )
    args = parser.parse_args()

    target_dir = Path(args.dir_opt or args.path) if (args.dir_opt or args.path) else (DATA_DIR / "draft_screenshots")
    if not target_dir.is_absolute():
        target_dir = (Path.cwd() / target_dir).resolve()

    league = args.league or infer_league_from_dir(target_dir, fallback="aog")

    files = sorted([f for f in target_dir.glob("*.png") if f.is_file()])
    if not files:
        print(f"No screenshots found in {target_dir}.")
        return

    print(f"Found {len(files)} screenshots in {target_dir} (league={league}).")
    process_screenshots(files, dry_run=args.dry_run, league=league, input_dir=target_dir)
    if args.refresh and not args.dry_run:
        from scripts.refresh_draft_artifacts import run_refresh

        run_refresh()


if __name__ == "__main__":
    main()
