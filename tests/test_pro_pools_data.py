"""Data integrity, archive invariants, and deterministic build checks for 2026 Pro Hero Pools."""

from __future__ import annotations

import csv
import json
from pathlib import Path

from scripts.build_pro_pools_2026 import (
    CANONICAL_LANES,
    LINEUPS_IN,
    MATCHES_ARCHIVE,
    POOLS_OUT,
    ROSTERS_OUT,
    build_pools_from_snapshot,
)

ROOT = Path(__file__).resolve().parents[1]
HEROES_CSV = ROOT / "data" / "heroes_130_summary.csv"


def _load_canonical_heroes() -> set[str]:
    with HEROES_CSV.open(encoding="utf-8-sig", newline="") as f:
        return {row["name"].strip() for row in csv.DictReader(f) if row.get("name", "").strip()}


def test_pro_hero_pools_2026_invariants_and_bru_fixture():
    assert ROSTERS_OUT.is_file(), "Missing offline roster snapshot data/pro_rosters_2026.json"
    assert LINEUPS_IN.is_file(), "Missing verified per-game lineups data/pro_lineups_2026.json"
    assert POOLS_OUT.is_file(), "Missing serving artifact data/pro_hero_pools_2026.json"

    raw_bytes = POOLS_OUT.read_bytes()
    assert len(raw_bytes) < 500 * 1024, f"Artifact too large for 1 GiB VM budget: {len(raw_bytes)} bytes"

    archive_2026_games = sum(
        1 for m in json.loads(MATCHES_ARCHIVE.read_text(encoding="utf-8")) if str(m.get("year")) == "2026"
    )
    doc = json.loads(raw_bytes.decode("utf-8"))
    assert doc["season"] == 2026
    assert doc["total_games"] == archive_2026_games
    assert doc["total_games"] >= 1997
    assert len(doc["tournaments"]) == 8
    assert len(doc["teams"]) == 28
    assert len(doc["team_tournaments"]) == 87
    assert len(doc["lane_pools"]) >= 87 * 5

    # Exact archive mathematical invariants.
    team_game_obs = sum(tt["games"] for tt in doc["team_tournaments"])
    team_wins = sum(tt["wins"] for tt in doc["team_tournaments"])
    lane_picks = sum(h["games"] for lp in doc["lane_pools"] for h in lp["heroes"])
    lane_obs = sum(lp["games"] for lp in doc["lane_pools"])
    verified_picks = sum(lp["games"] for lp in doc["lane_pools"] if lp["attribution"] == "verified")
    expected_picks = archive_2026_games * 10
    assert team_game_obs == archive_2026_games * 2
    assert team_wins == archive_2026_games
    assert lane_obs == expected_picks
    assert lane_picks == expected_picks
    assert verified_picks >= int(expected_picks * 0.99), (
        f"Expected >= 99% verified lane picks, got {verified_picks}/{expected_picks}"
    )

    # Every player display name is normalized to plain ASCII (e.g. Vietnamese diacritics folded).
    players_by_id = {p["id"]: p for p in doc["players"]}
    non_ascii_players = [p["name"] for p in doc["players"] if not p["name"].isascii()]
    assert not non_ascii_players, f"Non-ASCII player display names remain: {non_ascii_players}"
    assert players_by_id["betroc"]["name"] == "BeTroc"
    assert players_by_id["ductiep"]["name"] == "DucTiep"

    # Every lane_pool's hero games sum to that lane_pool's games, and wins sum to wins.
    canonical_heroes = _load_canonical_heroes()
    player_ids = {p["id"] for p in doc["players"]}
    for lp in doc["lane_pools"]:
        assert lp["lane"] in CANONICAL_LANES
        assert lp["attribution"] in {"verified", "inferred", "shared_lane", "unknown"}
        if lp["attribution"] == "verified":
            assert len(lp["player_ids"]) == 1
        assert sum(h["games"] for h in lp["heroes"]) == lp["games"]
        assert sum(h["wins"] for h in lp["heroes"]) == lp["wins"]
        for pid in lp["player_ids"]:
            assert pid in player_ids
        for h in lp["heroes"]:
            assert h["hero"] in canonical_heroes, f"Non-canonical hero in lane_pools: {h['hero']!r}"

    for tt in doc["team_tournaments"]:
        assert tt["ban_slots_recorded"] <= tt["ban_slots_expected"]
        assert sum(b["bans"] for b in tt["opponent_bans"]) == tt["ban_slots_recorded"]
        for b in tt["opponent_bans"]:
            assert b["hero"] in canonical_heroes, f"Non-canonical hero in opponent_bans: {b['hero']!r}"

    # Verified BRU 2026 regression fixture (204 games, 130 wins, 36 Tamyn opponent bans = 17.6%).
    bru_tts = [tt for tt in doc["team_tournaments"] if tt["team"] == "BRU"]
    bru_games = sum(tt["games"] for tt in bru_tts)
    bru_wins = sum(tt["wins"] for tt in bru_tts)
    bru_tamyn = sum(b["bans"] for tt in bru_tts for b in tt["opponent_bans"] if b["hero"] == "Tamyn")
    assert bru_games == 204
    assert bru_wins == 130
    assert bru_tamyn == 36

    # Verified AIC 2026 TEN role-swap regression fixture (Erez Jungle 5g -> Carry 43g alongside PogPog Jungle 43g).
    ten_aic = [lp for lp in doc["lane_pools"] if lp["tournament_id"] == "aic-2026" and lp["team"] == "TEN"]
    erez_aic_adl = [lp for lp in ten_aic if lp["lane"] == "Dragon_Lane" and lp["player_ids"] == ["erez"]]
    erez_aic_jgl = [lp for lp in ten_aic if lp["lane"] == "Jungle" and lp["player_ids"] == ["erez"]]
    pogpog_aic_jgl = [lp for lp in ten_aic if lp["lane"] == "Jungle" and lp["player_ids"] == ["pogpog"]]
    moop_aic_adl = [lp for lp in ten_aic if lp["lane"] == "Dragon_Lane" and lp["player_ids"] == ["moop"]]
    assert sum(lp["games"] for lp in erez_aic_adl) == 43
    assert sum(lp["games"] for lp in erez_aic_jgl) == 5
    assert sum(lp["games"] for lp in pogpog_aic_jgl) == 43
    assert sum(lp["games"] for lp in moop_aic_adl) == 5
    assert all(lp["attribution"] == "verified" for lp in erez_aic_adl + erez_aic_jgl + pogpog_aic_jgl + moop_aic_adl)


def test_pro_hero_pools_2026_deterministic_offline_rebuild():
    rosters = json.loads(ROSTERS_OUT.read_text(encoding="utf-8"))
    lineups = json.loads(LINEUPS_IN.read_text(encoding="utf-8"))
    rebuilt = build_pools_from_snapshot(rosters, lineups_doc=lineups)
    rebuilt_text = json.dumps(rebuilt, ensure_ascii=False, separators=(",", ":")) + "\n"
    on_disk = POOLS_OUT.read_text(encoding="utf-8")
    assert rebuilt_text == on_disk, "Offline rebuild drifted from data/pro_hero_pools_2026.json"
