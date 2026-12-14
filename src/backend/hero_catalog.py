"""Hero catalog served by the API, built once at startup from the summary and draft tables in data/.

Only files that ship to production belong here: exports/ exists on the owner's machine alone, and reading it
made localhost show other lanes and rates than the live site.
"""

import json
import logging
from pathlib import Path

import pandas as pd

FRONTEND_DIR = Path(__file__).resolve().parents[2] / "src" / "frontend"
DATA_DIR = Path(__file__).resolve().parents[2] / "data"

logger = logging.getLogger(__name__)

# Least share of pro games in which a hero is picked or banned; anything lower is tier C. The share is
# eligible_presence_pct of data/hero_draft_stats.csv: recent games weigh more, as in the model's training, and a new
# or reworked hero is judged on the games since then (src/ml/build_draft_stats.py).
TIER_THRESHOLDS = (("S+", 45.0), ("S", 25.0), ("A", 12.0), ("B", 4.0))

hero_summary_path = DATA_DIR / "heroes_130_summary.csv"
hero_draft_stats_path = DATA_DIR / "hero_draft_stats.csv"
hero_images_path = FRONTEND_DIR / "public" / "hero_images.json"


def tier_for(presence_pct: float) -> str:
    return next((tier for tier, least in TIER_THRESHOLDS if presence_pct >= least), "C")


def build_hero_details(hero_names: list[str]) -> list[dict]:
    """Precompute the rich hero catalog: role, lanes, tier and pro rates per hero, in model index order."""
    hero_details_cache: list[dict] = []
    try:
        summary_df = pd.read_csv(hero_summary_path).set_index("name") if hero_summary_path.exists() else None
        draft_stats_df = (
            pd.read_csv(hero_draft_stats_path).set_index("name") if hero_draft_stats_path.exists() else None
        )
        images_dict = json.loads(hero_images_path.read_text(encoding="utf-8")) if hero_images_path.exists() else {}

        canonical_to_legacy = {"Mortos": "Arthur", "Celica": "Brunhilda", "Riktor": "Richter"}
        legacy_to_canonical = {"Arthur": "Mortos", "Brunhilda": "Celica", "Richter": "Riktor"}
        role_fallback = {
            "Fighter": "DS_Lane",
            "Warrior": "DS_Lane",
            "Assassin": "Jungle",
            "Mage": "Mid",
            "Carry": "Dragon_Lane",
            "Marksman": "Dragon_Lane",
            "Support": "Roam",
            "Tank": "Roam",
        }

        def normalize_role(r: str) -> str:
            aliases = {"Warrior": "Fighter", "Marksman": "Carry"}
            return aliases.get(r, r)

        draft_lane_cols = [
            ("DS_Lane", "ds_lane_picks"),
            ("Jungle", "jungle_picks"),
            ("Mid", "mid_picks"),
            ("Dragon_Lane", "dragon_lane_picks"),
            ("Roam", "roam_picks"),
        ]

        for i, name in enumerate(hero_names):
            lookup_name = legacy_to_canonical.get(name, name)
            role = "Fighter"
            tier = "C"
            rank = 999
            main_pro_lane = "DS_Lane"
            lane = "DS_Lane"
            presence = 0.0
            lane_shares: dict[str, float] = {}
            presence_rate = 0.0
            pick_rate = 0.0
            ban_rate = 0.0
            win_rate = 50.0
            total_picks = 0
            total_bans = 0

            if summary_df is not None and lookup_name in summary_df.index:
                row = summary_df.loc[lookup_name]
                if isinstance(row, pd.DataFrame):
                    row = row.iloc[0]
                role = normalize_role(str(row["primary_role"])) if pd.notna(row.get("primary_role")) else "Fighter"
                lane = role_fallback.get(role, "DS_Lane")
                main_pro_lane = lane
                if pd.notna(row.get("pro_win_rate_2026")):
                    win_rate = round(float(row["pro_win_rate_2026"]), 1)
                if pd.notna(row.get("pro_pick_rate_2026")):
                    pick_rate = round(float(row["pro_pick_rate_2026"]), 1)
                if pd.notna(row.get("pro_ban_rate_2026")):
                    ban_rate = round(float(row["pro_ban_rate_2026"]), 1)
                presence_rate = round(pick_rate + ban_rate, 1)

                if draft_stats_df is not None and lookup_name in draft_stats_df.index:
                    d_row = draft_stats_df.loc[lookup_name]
                    if isinstance(d_row, pd.DataFrame):
                        d_row = d_row.iloc[0]
                    if pd.notna(d_row.get("picks")):
                        total_picks = int(d_row["picks"])
                    b1 = int(d_row["bans_phase1"]) if pd.notna(d_row.get("bans_phase1")) else 0
                    b2 = int(d_row["bans_phase2"]) if pd.notna(d_row.get("bans_phase2")) else 0
                    total_bans = b1 + b2
                    presence = float(d_row["eligible_presence_pct"])
                    tier = tier_for(presence)
                    if pd.notna(d_row.get("main_pro_lane")) and str(d_row["main_pro_lane"]) != "Unpicked":
                        main_pro_lane = str(d_row["main_pro_lane"])
                        lane_totals = [
                            float(d_row[col]) if pd.notna(d_row.get(col)) else 0.0 for _, col in draft_lane_cols
                        ]
                        sum_lanes = sum(lane_totals)
                        active_lanes = [main_pro_lane]
                        if sum_lanes > 0:
                            lane_shares = {key: val / sum_lanes for (key, _), val in zip(draft_lane_cols, lane_totals)}
                            active_lanes += [
                                key for key, share in lane_shares.items() if key != main_pro_lane and share >= 0.15
                            ]
                        lane = ", ".join(active_lanes)

            # The main lane has the hero's tier; another lane is judged on its share of the hero's picks and bans.
            main_lane, *other_lanes = lane.split(", ")
            lane_tiers = {main_lane: tier} | {key: tier_for(presence * lane_shares[key]) for key in other_lanes}

            img_url = (
                images_dict.get(name)
                or images_dict.get(legacy_to_canonical.get(name, ""))
                or images_dict.get(canonical_to_legacy.get(name, ""))
            )
            hero_details_cache.append(
                {
                    "id": i,
                    "name": name,
                    "role": role,
                    "lane": lane,
                    "main_pro_lane": main_pro_lane,
                    "tier": tier,
                    "lane_tiers": lane_tiers,
                    "rank": rank,
                    "presence_rate": presence_rate,
                    "win_rate": win_rate,
                    "pick_rate": pick_rate,
                    "ban_rate": ban_rate,
                    "total_picks": total_picks,
                    "total_bans": total_bans,
                    "image_url": img_url,
                }
            )

        # Rank 1..N by presence
        if hero_details_cache:
            sorted_by_presence = sorted(
                hero_details_cache,
                key=lambda h: (-h["presence_rate"], -h["pick_rate"], h["name"]),
            )
            for idx, h_entry in enumerate(sorted_by_presence, start=1):
                h_entry["rank"] = idx
    except Exception:
        logger.exception("Failed to initialize hero_details_cache; falling back to default catalog")
        hero_details_cache = [
            {"id": i, "name": name, "role": "Fighter", "lane": "DS_Lane", "tier": "A"}
            for i, name in enumerate(hero_names)
        ]
    return hero_details_cache
