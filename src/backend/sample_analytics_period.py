"""Period-over-period diff for sample scrim analytics (mirrors the period diff in scrimAdvancedStats.ts)."""

from __future__ import annotations

from typing import Literal

from src.backend.sample_analytics_advanced import (
    _extract_perspectives,
)


def _summarize_period(games: list[dict], focus_team: str, opponent_filter: str, label: str) -> tuple[dict, dict, int]:
    perspectives = _extract_perspectives(games, focus_team, opponent_filter)
    focus_lower = focus_team.strip().lower()
    opp_lower = None if opponent_filter == "ALL" else opponent_filter.strip().lower()
    wins = decided = b_wins = b_decided = r_wins = r_decided = game_count = 0
    hero_counts: dict[str, dict[str, int]] = {}

    for g in games:
        b_name = (g.get("blueTeamName") or "").strip().lower()
        r_name = (g.get("redTeamName") or "").strip().lower()
        if focus_lower:
            is_b = b_name == focus_lower
            is_r = r_name == focus_lower
            if is_b == is_r:
                continue
            if opp_lower and (r_name if is_b else b_name) != opp_lower:
                continue
        game_count += 1
        for bh in dict.fromkeys([*g["blueBans"], *g["redBans"]]):
            cur = hero_counts.setdefault(bh, {"picks": 0, "bans": 0, "wins": 0, "decided": 0})
            cur["bans"] += 1

    for p in perspectives:
        if p["decided"]:
            decided += 1
            if p["didWin"]:
                wins += 1
            if p["isBlue"]:
                b_decided += 1
                if p["didWin"]:
                    b_wins += 1
            else:
                r_decided += 1
                if p["didWin"]:
                    r_wins += 1
        for hero in p["ourPicks"]:
            cur = hero_counts.setdefault(hero, {"picks": 0, "bans": 0, "wins": 0, "decided": 0})
            cur["picks"] += 1
            if p["decided"]:
                cur["decided"] += 1
                if p["didWin"]:
                    cur["wins"] += 1

    metrics = {
        "label": label,
        "games": game_count,
        "decided": decided,
        "wins": wins,
        "wrPct": (wins / decided) * 100.0 if decided > 0 else None,
        "blueWins": b_wins,
        "blueDecided": b_decided,
        "blueWrPct": (b_wins / b_decided) * 100.0 if b_decided > 0 else None,
        "redWins": r_wins,
        "redDecided": r_decided,
        "redWrPct": (r_wins / r_decided) * 100.0 if r_decided > 0 else None,
    }
    return metrics, hero_counts, max(1, game_count)


def _compute_period_diff(
    games: list[dict],
    focus_team: str,
    opponent_filter: str,
    period_mode: Literal["split_half", "last7_vs_prev"],
) -> dict:
    # Chronological oldest -> newest
    ordered = sorted(games, key=lambda g: (-int(g["daysAgo"]), int(g["gameNumber"]), g["id"]))
    label_a, label_b = "ช่วงแรก", "ช่วงหลัง"
    if period_mode == "last7_vs_prev":
        max_days_back = max((int(g["daysAgo"]) for g in ordered), default=0)
        if max_days_back > 7:
            period_a = [g for g in ordered if int(g["daysAgo"]) > 7]
            period_b = [g for g in ordered if int(g["daysAgo"]) <= 7]
            if period_a and period_b:
                label_a, label_b = "ก่อน 7 วันล่าสุด", "7 วันล่าสุด"
            else:
                mid = len(ordered) // 2
                period_a, period_b = ordered[:mid], ordered[mid:]
        else:
            mid = len(ordered) // 2
            period_a, period_b = ordered[:mid], ordered[mid:]
    else:
        mid = len(ordered) // 2
        period_a, period_b = ordered[:mid], ordered[mid:]

    m_a, hc_a, den_a = _summarize_period(period_a, focus_team, opponent_filter, label_a)
    m_b, hc_b, den_b = _summarize_period(period_b, focus_team, opponent_filter, label_b)
    team_view = bool(focus_team.strip())

    deltas = []
    for hero in sorted(set(hc_a) | set(hc_b)):  # name order = stable tie-break for the sorts below (matches TS)
        a = hc_a.get(hero, {"picks": 0, "bans": 0, "wins": 0, "decided": 0})
        b = hc_b.get(hero, {"picks": 0, "bans": 0, "wins": 0, "decided": 0})
        if a["picks"] + a["bans"] + b["picks"] + b["bans"] < 2:
            continue
        pr_a = (a["picks"] / den_a) * 100.0
        pr_b = (b["picks"] / den_b) * 100.0
        cr_a = min(100.0, ((a["picks"] + a["bans"]) / den_a) * 100.0)
        cr_b = min(100.0, ((b["picks"] + b["bans"]) / den_b) * 100.0)
        delta_pct = (pr_b - pr_a) if team_view else (cr_b - cr_a)
        wr_a = (a["wins"] / a["decided"]) * 100.0 if a["decided"] > 0 else None
        wr_b = (b["wins"] / b["decided"]) * 100.0 if b["decided"] > 0 else None
        deltas.append(
            {
                "hero": hero,
                "gamesA": a["picks"],
                "gamesB": b["picks"],
                "bansA": a["bans"],
                "bansB": b["bans"],
                "pickRateAPct": pr_a,
                "pickRateBPct": pr_b,
                "contestRateAPct": cr_a,
                "contestRateBPct": cr_b,
                "deltaPct": delta_pct,
                "wrAPct": wr_a,
                "wrBPct": wr_b,
                "wrDeltaPct": (wr_b - wr_a) if (wr_a is not None and wr_b is not None) else None,
            }
        )

    rising = sorted([d for d in deltas if d["deltaPct"] >= 4.0], key=lambda d: (-d["deltaPct"], -d["gamesB"]))
    falling = sorted([d for d in deltas if d["deltaPct"] <= -4.0], key=lambda d: (d["deltaPct"], -d["gamesA"]))

    return {
        "periodA": m_a,
        "periodB": m_b,
        "wrShiftPct": (m_b["wrPct"] - m_a["wrPct"])
        if (m_a["wrPct"] is not None and m_b["wrPct"] is not None)
        else None,
        "risingHeroes": rising,
        "fallingHeroes": falling,
    }
