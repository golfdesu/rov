"""Record the hero catalog from the Python backend for the Rust parity test.

    python scripts/rust_parity/dump_catalog.py

Writes tests/fixtures/rust_parity/catalog.json: the served hero names, build_hero_details() for them, and tier_for()
at and around every threshold.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from src.backend.hero_catalog import TIER_THRESHOLDS, build_hero_details, tier_for
from src.backend.predictor import RoVDraftPredictor

OUT = ROOT / "tests" / "fixtures" / "rust_parity" / "catalog.json"


def main() -> None:
    names = list(RoVDraftPredictor().hero_names)
    probes = [0.0, -1.0, 100.0] + [t + d for _, t in TIER_THRESHOLDS for d in (-0.01, 0.0, 0.01)]
    out = {
        "hero_names": names,
        "details": build_hero_details(names),
        "tiers": [[p, tier_for(p)] for p in probes],
    }
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8", newline="\n")
    print(f"wrote {len(names)} heroes to {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
