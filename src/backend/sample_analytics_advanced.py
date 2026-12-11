"""Advanced sample scrim stats: comp archetypes, perspectives and advanced metrics (mirrors scrimAdvancedStats.ts)."""

from __future__ import annotations

import math

from src.backend.sample_analytics_core import (
    CANONICAL_LANES,
    SLOT_DEFS,
    VALID_LANES,
    _clamp,
)


def _classify_comp_archetype(picks: list[str], hero_roles: dict[str, str]) -> str:
    counts = {"Tank": 0, "Fighter": 0, "Assassin": 0, "Mage": 0, "Carry": 0, "Support": 0}
    for name in picks:
        role = hero_roles.get(name)
        if role in counts:
            counts[role] += 1
    if counts["Assassin"] >= 2 or (counts["Assassin"] >= 1 and counts["Fighter"] >= 2 and counts["Tank"] == 0):
        return "dive_pick"
    if counts["Support"] >= 2 or (counts["Support"] >= 1 and counts["Tank"] >= 2):
        return "protect_utility"
    if counts["Carry"] >= 2 or (counts["Mage"] >= 2 and counts["Tank"] == 0):
        return "double_carry_poke"
    if counts["Tank"] + counts["Fighter"] >= 2 and counts["Carry"] >= 1 and counts["Mage"] >= 1:
        return "frontline_teamfight"
    return "balanced"


def _extract_perspectives(games: list[dict], focus_team: str, opponent_filter: str) -> list[dict]:
    focus_lower = focus_team.strip().lower()
    opp_lower = None if opponent_filter == "ALL" else opponent_filter.strip().lower()
    out = []
    for g in games:
        decided = g.get("winner") in ("A", "B")
        blue_won = decided and g.get("winner") == g.get("blueSideTeam")
        if not focus_lower:
            out.append(
                {
                    "game": g,
                    "isBlue": True,
                    "decided": decided,
                    "didWin": blue_won,
                    "ourPicks": g["bluePicks"],
                    "theirPicks": g["redPicks"],
                }
            )
            out.append(
                {
                    "game": g,
                    "isBlue": False,
                    "decided": decided,
                    "didWin": decided and not blue_won,
                    "ourPicks": g["redPicks"],
                    "theirPicks": g["bluePicks"],
                }
            )
            continue
        b_name = (g.get("blueTeamName") or "").strip()
        r_name = (g.get("redTeamName") or "").strip()
        is_blue = b_name.lower() == focus_lower
        is_red = r_name.lower() == focus_lower
        if is_blue == is_red:
            continue
        opp_key = (r_name if is_blue else b_name).lower()
        if opp_lower and opp_key != opp_lower:
            continue
        team_id = g["blueSideTeam"] if is_blue else ("B" if g["blueSideTeam"] == "A" else "A")
        out.append(
            {
                "game": g,
                "isBlue": is_blue,
                "decided": decided,
                "didWin": decided and g.get("winner") == team_id,
                "ourPicks": g["bluePicks"] if is_blue else g["redPicks"],
                "theirPicks": g["redPicks"] if is_blue else g["bluePicks"],
            }
        )
    return out


def _slot_for_pick(is_blue: bool, idx: int) -> str:
    if is_blue:
        if idx == 0:
            return "B1"
        return "B2-3" if idx <= 2 else "B4-5"
    if idx <= 1:
        return "R1-2"
    if idx == 2:
        return "R3"
    return "R4" if idx == 3 else "R5"


def _compute_advanced_stats(
    games: list[dict], hero_roles: dict[str, str], focus_team: str, opponent_filter: str
) -> dict:
    perspectives = _extract_perspectives(games, focus_team, opponent_filter)
    total_persp = len(perspectives)
    total_wins = sum(1 for p in perspectives if p["decided"] and p["didWin"])
    total_decided = sum(1 for p in perspectives if p["decided"])
    team_prior = _clamp(total_wins / total_decided, 0.15, 0.85) if total_decided > 0 else 0.5

    lane_hero_map: dict[str, dict[str, dict]] = {lane: {} for lane in CANONICAL_LANES}
    hero_lane_breakdown: dict[str, dict] = {}
    hero_blind_map: dict[str, dict] = {}
    slot_acc_map: dict[str, dict] = {
        slot: {"games": 0, "wins": 0, "losses": 0, "heroes": {}} for slot, _, _ in SLOT_DEFS
    }
    raw_core_trios: dict[tuple[str, str, str], dict] = {}
    raw_all_trios: dict[tuple[str, str, str], dict] = {}
    comp_count_map: dict[str, dict] = {}
    comp_matchup_map: dict[tuple[str, str], dict] = {}
    opening_pair_map: dict[tuple[str, str], dict] = {}
    p1_hero_counts: dict[str, int] = {}
    total_p1_slots = 0

    for p in perspectives:
        g = p["game"]
        pick_lanes = g.get("pickLanes") or {}
        resolved_by_lane: dict[str, str] = {}
        seen_slots: set[str] = set()

        for idx, hero in enumerate(p["ourPicks"]):
            bc = hero_blind_map.setdefault(
                hero,
                {
                    "hero": hero,
                    "games": 0,
                    "wins": 0,
                    "losses": 0,
                    "p1Games": 0,
                    "p1Wins": 0,
                    "p1Decided": 0,
                    "p2Games": 0,
                    "p2Wins": 0,
                    "p2Decided": 0,
                },
            )
            bc["games"] += 1
            if p["decided"]:
                if p["didWin"]:
                    bc["wins"] += 1
                else:
                    bc["losses"] += 1
            if idx < 3:
                bc["p1Games"] += 1
                if p["decided"]:
                    bc["p1Decided"] += 1
                    if p["didWin"]:
                        bc["p1Wins"] += 1
                p1_hero_counts[hero] = p1_hero_counts.get(hero, 0) + 1
                total_p1_slots += 1
            else:
                bc["p2Games"] += 1
                if p["decided"]:
                    bc["p2Decided"] += 1
                    if p["didWin"]:
                        bc["p2Wins"] += 1

            slot = _slot_for_pick(p["isBlue"], idx)
            s_acc = slot_acc_map[slot]
            if slot not in seen_slots:
                seen_slots.add(slot)
                s_acc["games"] += 1
                if p["decided"]:
                    if p["didWin"]:
                        s_acc["wins"] += 1
                    else:
                        s_acc["losses"] += 1
            sh = s_acc["heroes"].setdefault(hero, {"hero": hero, "count": 0, "wins": 0, "decided": 0})
            sh["count"] += 1
            if p["decided"]:
                sh["decided"] += 1
                if p["didWin"]:
                    sh["wins"] += 1

            lane = pick_lanes.get(hero)
            if lane in VALID_LANES:
                if lane not in resolved_by_lane:
                    resolved_by_lane[lane] = hero
                l_entry = lane_hero_map[lane].setdefault(
                    hero, {"hero": hero, "games": 0, "wins": 0, "losses": 0, "decided": 0}
                )
                l_entry["games"] += 1
                if p["decided"]:
                    l_entry["decided"] += 1
                    if p["didWin"]:
                        l_entry["wins"] += 1
                    else:
                        l_entry["losses"] += 1

                hb = hero_lane_breakdown.setdefault(hero, {"games": 0, "wins": 0, "losses": 0, "lanes": {}})
                hb["games"] += 1
                if p["decided"]:
                    if p["didWin"]:
                        hb["wins"] += 1
                    else:
                        hb["losses"] += 1
                hl = hb["lanes"].setdefault(lane, {"games": 0, "wins": 0, "losses": 0})
                hl["games"] += 1
                if p["decided"]:
                    if p["didWin"]:
                        hl["wins"] += 1
                    else:
                        hl["losses"] += 1

        jgl = resolved_by_lane.get("Jungle")
        mid = resolved_by_lane.get("Mid")
        sup = resolved_by_lane.get("Roam")
        if jgl and mid and sup:
            t_key = tuple(sorted((jgl, mid, sup)))
            entry = raw_core_trios.setdefault(t_key, {"heroes": list(t_key), "games": 0, "wins": 0, "losses": 0})
            entry["games"] += 1
            if p["decided"]:
                if p["didWin"]:
                    entry["wins"] += 1
                else:
                    entry["losses"] += 1

        uniq = list(dict.fromkeys(p["ourPicks"]))
        if len(uniq) >= 3:
            for i in range(len(uniq)):
                for j in range(i + 1, len(uniq)):
                    for k in range(j + 1, len(uniq)):
                        t_key = tuple(sorted((uniq[i], uniq[j], uniq[k])))
                        entry = raw_all_trios.setdefault(
                            t_key, {"heroes": list(t_key), "games": 0, "wins": 0, "losses": 0}
                        )
                        entry["games"] += 1
                        if p["decided"]:
                            if p["didWin"]:
                                entry["wins"] += 1
                            else:
                                entry["losses"] += 1

        if len(p["ourPicks"]) >= 5:
            our_arch = _classify_comp_archetype(p["ourPicks"], hero_roles)
            c_entry = comp_count_map.setdefault(our_arch, {"games": 0, "wins": 0, "losses": 0})
            c_entry["games"] += 1
            if p["decided"]:
                if p["didWin"]:
                    c_entry["wins"] += 1
                else:
                    c_entry["losses"] += 1
            if len(p["theirPicks"]) >= 5:
                enemy_arch = _classify_comp_archetype(p["theirPicks"], hero_roles)
                m_entry = comp_matchup_map.setdefault(
                    (our_arch, enemy_arch),
                    {"ourArchetype": our_arch, "enemyArchetype": enemy_arch, "games": 0, "wins": 0, "losses": 0},
                )
                m_entry["games"] += 1
                if p["decided"]:
                    if p["didWin"]:
                        m_entry["wins"] += 1
                    else:
                        m_entry["losses"] += 1

        if len(p["ourPicks"]) >= 2:
            a, b = (
                (p["ourPicks"][0], p["ourPicks"][1])
                if p["ourPicks"][0] < p["ourPicks"][1]
                else (p["ourPicks"][1], p["ourPicks"][0])
            )
            op = opening_pair_map.setdefault((a, b), {"a": a, "b": b, "games": 0, "wins": 0, "losses": 0})
            op["games"] += 1
            if p["decided"]:
                if p["didWin"]:
                    op["wins"] += 1
                else:
                    op["losses"] += 1

    positional_pools = []
    for lane in CANONICAL_LANES:
        entries = sorted(lane_hero_map[lane].values(), key=lambda x: (-x["games"], -x["wins"], x["hero"]))
        total_picks = sum(h["games"] for h in entries)
        unique_heroes = len(entries)
        h_ent = 0.0
        if total_picks > 0:
            for h in entries:
                prob = h["games"] / total_picks
                if prob > 0.0:
                    h_ent -= prob * math.log(prob)
        eff_pool = math.exp(h_ent) if unique_heroes > 0 else 0.0
        evenness = _clamp((eff_pool / unique_heroes) * 100.0, 0.0, 100.0) if unique_heroes > 0 else 0.0
        top_share = (entries[0]["games"] / total_picks) * 100.0 if (total_picks > 0 and entries) else 0.0
        risk = "insufficient"
        if total_picks >= 4:
            if eff_pool < 3.2 or (total_picks >= 6 and top_share >= 45.0):
                risk = "high"
            elif eff_pool < 5.0 or top_share >= 32.0:
                risk = "medium"
            else:
                risk = "low"
        positional_pools.append(
            {
                "lane": lane,
                "totalPicks": total_picks,
                "uniqueHeroes": unique_heroes,
                "effectivePool": eff_pool,
                "evennessPct": evenness,
                "topHeroSharePct": top_share,
                "squeezeRisk": risk,
                "topHeroes": entries,
            }
        )

    blind_counter = []
    for h in hero_blind_map.values():
        if h["games"] < 2:
            continue
        decided = h["wins"] + h["losses"]
        p1_wr = (h["p1Wins"] / h["p1Decided"]) * 100.0 if h["p1Decided"] > 0 else None
        p2_wr = (h["p2Wins"] / h["p2Decided"]) * 100.0 if h["p2Decided"] > 0 else None
        diff = (p2_wr - p1_wr) if (p1_wr is not None and p2_wr is not None) else None
        classification = "balanced"
        if p2_wr is not None and h["p2Decided"] >= 2 and p2_wr >= 55.0 and (p1_wr is None or p2_wr - p1_wr >= 12.0):
            classification = "counter_specialist"
        elif p1_wr is not None and h["p1Decided"] >= 2 and p1_wr >= 55.0 and (p2_wr is None or p1_wr - p2_wr >= -8.0):
            classification = "blind_safe"
        elif p1_wr is not None and h["p1Decided"] >= 2 and p1_wr < 45.0:
            classification = "blind_risk"
        blind_counter.append(
            {
                **h,
                "decided": decided,
                "p1WrPct": p1_wr,
                "p2WrPct": p2_wr,
                "wrDiffP2MinusP1Pct": diff,
                "classification": classification,
            }
        )
    blind_counter.sort(key=lambda x: (-x["games"], -x["wins"]))

    draft_slots = []
    for slot, side, phase in SLOT_DEFS:
        acc = slot_acc_map[slot]
        decided = acc["wins"] + acc["losses"]
        tops = sorted(acc["heroes"].values(), key=lambda x: (-x["count"], -x["wins"], x["hero"]))
        draft_slots.append(
            {
                "slot": slot,
                "side": side,
                "phase": phase,
                "games": acc["games"],
                "wins": acc["wins"],
                "losses": acc["losses"],
                "decided": decided,
                "wrPct": (acc["wins"] / decided) * 100.0 if decided > 0 else None,
                "topHeroes": tops,
            }
        )

    flex_heroes = []
    flex_hero_set: set[str] = set()
    for hero, hb in hero_lane_breakdown.items():
        lane_list = []
        for lane, c in hb["lanes"].items():
            ld = c["wins"] + c["losses"]
            lane_list.append(
                {
                    "lane": lane,
                    "games": c["games"],
                    "wins": c["wins"],
                    "losses": c["losses"],
                    "decided": ld,
                    "wrPct": (c["wins"] / ld) * 100.0 if ld > 0 else None,
                }
            )
        lane_list.sort(key=lambda x: (-x["games"], -x["wins"]))
        sig_lanes = [
            lane_item
            for lane_item in lane_list
            if lane_item["games"] >= 2 or (hb["games"] >= 3 and lane_item["games"] / hb["games"] >= 0.15)
        ]
        if len(sig_lanes) >= 2:
            flex_hero_set.add(hero)
            d = hb["wins"] + hb["losses"]
            flex_heroes.append(
                {
                    "hero": hero,
                    "games": hb["games"],
                    "wins": hb["wins"],
                    "losses": hb["losses"],
                    "decided": d,
                    "wrPct": (hb["wins"] / d) * 100.0 if d > 0 else None,
                    "laneBreakdown": lane_list,
                }
            )
    flex_heroes.sort(key=lambda x: (-x["games"], -(x["wrPct"] if x["wrPct"] is not None else -1.0)))

    wf_g = wf_w = wf_d = wof_g = wof_w = wof_d = 0
    for p in perspectives:
        has_flex = any(h in flex_hero_set for h in p["ourPicks"])
        if has_flex:
            wf_g += 1
            if p["decided"]:
                wf_d += 1
                if p["didWin"]:
                    wf_w += 1
        else:
            wof_g += 1
            if p["decided"]:
                wof_d += 1
                if p["didWin"]:
                    wof_w += 1

    def summarize_trios(raw: dict[tuple[str, str, str], dict], min_g: int) -> list[dict]:
        res = []
        for t in raw.values():
            td = t["wins"] + t["losses"]
            if t["games"] < min_g or td <= 0:
                continue
            bay_wr = (t["wins"] + 6.0 * team_prior) / (td + 6.0)
            res.append({**t, "decided": td, "bayesianWr": bay_wr, "deltaVsTeamPct": (bay_wr - team_prior) * 100.0})
        res.sort(key=lambda x: (-x["bayesianWr"], -x["games"]))
        return res

    core_trios = summarize_trios(raw_core_trios, 2)[:24]
    min_all_trio = 3 if total_persp >= 45 else 2
    all_trios = summarize_trios(raw_all_trios, min_all_trio)
    if len(all_trios) < 4 and min_all_trio > 2:
        all_trios = summarize_trios(raw_all_trios, 2)
    all_trios = all_trios[:24]

    total_comp_g = sum(v["games"] for v in comp_count_map.values())
    arch_stats = []
    for k, c in comp_count_map.items():
        d = c["wins"] + c["losses"]
        arch_stats.append(
            {
                "key": k,
                **c,
                "decided": d,
                "sharePct": (c["games"] / total_comp_g) * 100.0 if total_comp_g > 0 else 0.0,
                "wrPct": (c["wins"] / d) * 100.0 if d > 0 else None,
            }
        )
    arch_stats.sort(key=lambda x: (-x["games"], -(x["wrPct"] if x["wrPct"] is not None else -1.0)))

    arch_matchups = []
    for m in comp_matchup_map.values():
        d = m["wins"] + m["losses"]
        if d < 2:
            continue
        arch_matchups.append({**m, "decided": d, "wrPct": (m["wins"] / d) * 100.0 if d > 0 else None})
    arch_matchups.sort(key=lambda x: (-x["games"], -(x["wrPct"] or 0.0)))

    p1_ent = 0.0
    if total_p1_slots > 0:
        for cnt in p1_hero_counts.values():
            prob = cnt / total_p1_slots
            if prob > 0.0:
                p1_ent -= prob * math.log(prob)
    uniq_open = len(p1_hero_counts)
    eff_p1 = math.exp(p1_ent) if uniq_open > 0 else 0.0
    open_div = _clamp((eff_p1 / uniq_open) * 100.0, 0.0, 100.0) if uniq_open > 1 else 0.0
    ent_label = (
        "insufficient"
        if total_persp < 4
        else "unpredictable"
        if open_div >= 72.0
        else "moderate"
        if open_div >= 52.0
        else "predictable"
    )
    top_openings = []
    for op in opening_pair_map.values():
        if op["games"] < 2:
            continue
        d = op["wins"] + op["losses"]
        top_openings.append({**op, "decided": d, "wrPct": (op["wins"] / d) * 100.0 if d > 0 else None})
    top_openings.sort(key=lambda x: (-x["games"], -(x["wrPct"] or 0.0)))

    return {
        "totalPerspectives": total_persp,
        "positionalPools": positional_pools,
        "blindCounterHeroes": blind_counter,
        "draftSlots": draft_slots,
        "flexSummary": {
            "flexHeroes": flex_heroes,
            "withFlexGames": wf_g,
            "withFlexWins": wf_w,
            "withFlexDecided": wf_d,
            "withoutFlexGames": wof_g,
            "withoutFlexWins": wof_w,
            "withoutFlexDecided": wof_d,
        },
        "trioSummary": {"coreAxisTrios": core_trios, "allTrios": all_trios},
        "compSummary": {
            "archetypeStats": arch_stats,
            "archetypeMatchups": arch_matchups,
            "openingDiversityPct": open_div,
            "openingEntropyLabel": ent_label,
            "uniqueOpeningCount": uniq_open,
            "topOpenings": top_openings[:16],
        },
    }
