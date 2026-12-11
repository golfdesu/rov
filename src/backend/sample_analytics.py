"""Server-side Scrim Analytics aggregator for the RPL 2026 sample datasets.

All raw match arrays remain strictly server-side in configs/sample_scrim_rpl_2026_*.json;
only aggregated statistics and metrics are returned to clients.
"""

from __future__ import annotations

from functools import lru_cache
from typing import Literal

from src.backend.sample_analytics_advanced import (
    _compute_advanced_stats,
)
from src.backend.sample_analytics_core import (
    DEFAULT_SAMPLE_DATASET,
    SAMPLE_DATASET_ALIASES,
    SAMPLE_DATASETS,
    _compute_all_teams_analytics,
    _compute_scrim_analytics,
    _load_hero_roles,
    _load_sample_games,
)
from src.backend.sample_analytics_period import (
    _compute_period_diff,
)


@lru_cache(maxsize=512)
def get_sample_analytics(
    team: str = "",
    opponent: str = "ALL",
    date_preset: Literal["all", "last7", "last30"] = "all",
    period_mode: Literal["split_half", "last7_vs_prev"] = "split_half",
    dataset: str = DEFAULT_SAMPLE_DATASET,
) -> dict:
    """Return aggregated analytics for the server-side sample dataset with zero raw game leakage."""
    canonical_dataset = SAMPLE_DATASET_ALIASES.get(dataset, dataset)
    dataset_meta = SAMPLE_DATASETS.get(canonical_dataset)
    if dataset_meta is None:
        raise ValueError(f"Unknown sample dataset: {dataset}")
    all_games = list(_load_sample_games(canonical_dataset))
    hero_roles = _load_hero_roles()

    # Date preset filter (strictly coarse ranges only to prevent single-game extraction)
    if date_preset == "last7":
        scoped = [g for g in all_games if int(g["daysAgo"]) <= 7]
    elif date_preset == "last30":
        scoped = [g for g in all_games if int(g["daysAgo"]) <= 30]
    else:
        scoped = all_games

    # Known team names across the full sample dataset (stable selector dropdown)
    team_counts: dict[str, int] = {}
    for g in all_games:
        for t_name in (g.get("blueTeamName"), g.get("redTeamName")):
            if t_name:
                team_counts[t_name] = team_counts.get(t_name, 0) + 1
    known_teams = sorted(team_counts.keys(), key=lambda k: (-team_counts[k], k))
    known_lookup = {t.lower(): t for t in known_teams}

    req_team = team.strip()
    if req_team:
        canonical_team = known_lookup.get(req_team.lower())
        if canonical_team is None:
            raise ValueError(f"Unknown sample team: {team}")
    else:
        canonical_team = ""

    req_opp = opponent.strip() or "ALL"
    if req_opp.upper() == "ALL":
        canonical_opp = "ALL"
    else:
        canonical_opp_val = known_lookup.get(req_opp.lower())
        if canonical_opp_val is None:
            raise ValueError(f"Unknown sample opponent: {opponent}")
        canonical_opp = canonical_opp_val

    opponents: list[str] = []
    if canonical_team:
        t_low = canonical_team.lower()
        opp_set: set[str] = set()
        for g in all_games:
            b = (g.get("blueTeamName") or "").strip()
            r = (g.get("redTeamName") or "").strip()
            if b.lower() == t_low and r and r.lower() != t_low:
                opp_set.add(r)
            elif r.lower() == t_low and b and b.lower() != t_low:
                opp_set.add(b)
        opponents = sorted(opp_set)

    stats = _compute_scrim_analytics(scoped, canonical_team, canonical_opp) if canonical_team else None
    all_stats = _compute_all_teams_analytics(scoped) if not canonical_team else None
    advanced = _compute_advanced_stats(scoped, hero_roles, canonical_team, canonical_opp)
    period_diff = _compute_period_diff(scoped, canonical_team, canonical_opp, period_mode)

    scoped_count = stats["total"] if stats is not None else len(scoped)

    available_tournaments = [
        {"id": meta["id"], "name": meta["name"], "totalGames": len(_load_sample_games(meta["id"]))}
        for meta in SAMPLE_DATASETS.values()
    ]

    return {
        "totalGames": len(all_games),
        "scopedGameCount": scoped_count,
        "tournament": {"id": dataset_meta["id"], "name": dataset_meta["name"]},
        "availableTournaments": available_tournaments,
        "teamNames": known_teams,
        "opponents": opponents,
        "focusTeam": canonical_team,
        "opponent": canonical_opp,
        "datePreset": date_preset,
        "periodMode": period_mode,
        "stats": stats,
        "allStats": all_stats,
        "advanced": advanced,
        "periodDiff": period_diff,
    }
