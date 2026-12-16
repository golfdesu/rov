"""Hero tier from pro presence, as the server shows it (server/rov-core/src/catalog.rs `tier_for`)."""

from __future__ import annotations

# (tier, lowest presence %), best first; below the last one a hero is C.
TIER_THRESHOLDS = (("S+", 45.0), ("S", 25.0), ("A", 12.0), ("B", 4.0))


def tier_for(presence_pct: float) -> str:
    return next((tier for tier, least in TIER_THRESHOLDS if presence_pct >= least), "C")
