"""Zero-dependency pro-match date parsing, chronological sort keys, and league normalization.

Shared across `src/ml/` and `scripts/` without importing anything from `src/ml/`.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Mapping
from datetime import date, datetime
from typing import Any

_TIME_RE = re.compile(r"(\d{1,2}):(\d{2})")
_LEADING_DATE_RE = re.compile(r"^([A-Za-z]+\s+\d{1,2},\s+\d{4})")


def parse_match_date(date_str: str | None) -> date | None:
    """Parse Liquipedia ('October 23, 2026 - 16:00', 'Oct 23, 2026') or ISO ('YYYY-MM-DD') dates."""
    if not date_str:
        return None
    raw = unicodedata.normalize("NFC", str(date_str)).strip()
    if not raw:
        return None
    if len(raw) >= 10 and raw[4:5] == "-" and raw[7:8] == "-":
        try:
            return datetime.strptime(raw[:10], "%Y-%m-%d").date()
        except ValueError:
            pass
    cleaned = raw.split(" - ")[0].split("–")[0].split("-")[0].strip()
    for fmt in ("%B %d, %Y", "%b %d, %Y", "%Y-%m-%d"):
        try:
            return datetime.strptime(cleaned, fmt).date()
        except ValueError:
            continue
    m = _LEADING_DATE_RE.match(re.sub(r"\s+", " ", raw))
    if m:
        for fmt in ("%B %d, %Y", "%b %d, %Y"):
            try:
                return datetime.strptime(m.group(1), fmt).date()
            except ValueError:
                continue
    return None


def parse_match_date_iso(raw_date: str | None) -> str:
    """Return 'YYYY-MM-DD' for a Liquipedia/ISO match date string, or '' if unparseable."""
    parsed = parse_match_date(raw_date)
    return parsed.isoformat() if parsed is not None else ""


def _extract_hhmm(raw: str) -> tuple[int, int]:
    m = _TIME_RE.search(raw)
    if not m:
        return 0, 0
    hh, mm = int(m.group(1)), int(m.group(2))
    return (hh, mm) if (0 <= hh <= 23 and 0 <= mm <= 59) else (0, 0)


def _fallback_year(g: Mapping[str, Any]) -> int:
    raw = str(g.get("year", "2025"))
    return int(raw) if raw.isdigit() else 2025


def game_ordinal(g: Mapping[str, Any]) -> int:
    """Proleptic ordinal of a game's date (Liquipedia or ISO), falling back to Jan 1 of `year`."""
    parsed = parse_match_date(g.get("date"))
    if parsed is not None:
        return parsed.toordinal()
    return date(_fallback_year(g), 1, 1).toordinal()


def parse_game_sort_key(g: Mapping[str, Any]) -> tuple[int, int, int, int, int, str, int]:
    """Chronological sort key (year, month, day, hour, minute, series_id, game_number)."""
    sid = str(g.get("series_id", ""))
    gnum = int(g.get("game_number", 0))
    date_str = str(g.get("date", "") or g.get("timestamp", "")).strip()
    time_str = str(g.get("time", "") or g.get("timestamp", "")).strip()
    hh, mm = _extract_hhmm(time_str) if time_str else (0, 0)
    if date_str and hh == 0 and mm == 0:
        if "T" in date_str:
            hh, mm = _extract_hhmm(date_str.split("T", 1)[1])
        elif " - " in date_str:
            hh, mm = _extract_hhmm(date_str.split(" - ", 1)[1])
    parsed = parse_match_date(date_str)
    if parsed is not None:
        return (parsed.year, parsed.month, parsed.day, hh, mm, sid, gnum)
    return (_fallback_year(g), 1, 1, hh, mm, sid, gnum)


def normalize_league_token(league_str: str | None) -> str:
    """Normalize a Liquipedia tournament/league name to RPL/AOG/GCS/APL/AIC."""
    s = str(league_str or "").strip().upper()
    if "PRO LEAGUE" in s or "RPL" in s:
        return "RPL"
    if "GLORY" in s or "AOG" in s:
        return "AOG"
    if "CHALLENGER" in s or "GCS" in s:
        return "GCS"
    if "PREMIER LEAGUE" in s or "APL" in s:
        return "APL"
    if "INTERNATIONAL" in s or "AIC" in s:
        return "AIC"
    return s
