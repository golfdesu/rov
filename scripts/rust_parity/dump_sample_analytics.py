"""Record Scrim Analytics sample answers from the Python backend for the Rust parity test.

    python scripts/rust_parity/dump_sample_analytics.py [--full]

Writes tests/fixtures/rust_parity/sample_analytics_cases.json: every dataset x team (league view and each team)
x date preset x period mode, plus team-vs-opponent and error cases. A full payload is 200-600 KB, so each case keeps
only the SHA-256 of a canonical text form (floats as ``.9e``). ``--full`` also writes the payloads to
server/target/parity/sample_analytics_full.json (git-ignored) so the Rust test can print the differing paths.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import random
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from src.backend.sample_analytics import get_sample_analytics
from src.backend.sample_analytics_core import SAMPLE_DATASETS

OUT = ROOT / "tests" / "fixtures" / "rust_parity" / "sample_analytics_cases.json"
FULL = ROOT / "server" / "target" / "parity" / "sample_analytics_full.json"


def canonical(v: object) -> str:
    """Type-preserving text form; the Rust test writes the same format."""
    if v is None:
        return "null"
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, int):
        return str(v)
    if isinstance(v, float):
        return format(v, ".9e")
    if isinstance(v, str):
        return json.dumps(v, ensure_ascii=False)
    if isinstance(v, list):
        return "[" + ",".join(canonical(x) for x in v) + "]"
    if isinstance(v, dict):
        return "{" + ",".join(json.dumps(k, ensure_ascii=False) + ":" + canonical(x) for k, x in v.items()) + "}"
    raise TypeError(type(v))


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--full", action="store_true")
    args = parser.parse_args()
    rng = random.Random(1215)
    params: list[dict] = []
    for ds in [*SAMPLE_DATASETS, "sample-league-2026"]:
        teams = get_sample_analytics(dataset=ds)["teamNames"]
        for team in ["", *teams]:
            for preset in ("all", "last7", "last30"):
                for mode in ("split_half", "last7_vs_prev"):
                    params.append({"team": team.lower(), "opponent": "all", "preset": preset, "mode": mode, "ds": ds})
        for team in teams:
            for opp in rng.sample([t for t in teams if t != team], 2):
                params.append(
                    {
                        "team": team if rng.random() < 0.3 else team.lower(),
                        "opponent": opp.lower(),
                        "preset": rng.choice(("all", "last7", "last30")),
                        "mode": rng.choice(("split_half", "last7_vs_prev")),
                        "ds": ds,
                    }
                )
        params.append({"team": "", "opponent": teams[0].lower(), "preset": "all", "mode": "split_half", "ds": ds})
    params += [
        {"team": "nope", "opponent": "all", "preset": "all", "mode": "split_half", "ds": "rpl-2026-winter"},
        {"team": "bru", "opponent": "nope", "preset": "all", "mode": "split_half", "ds": "rpl-2026-winter"},
        {"team": " bru ", "opponent": " ", "preset": "all", "mode": "split_half", "ds": "rpl-2026-winter"},
        {"team": "", "opponent": "all", "preset": "all", "mode": "split_half", "ds": "nope"},
    ]

    cases, full = [], []
    for p in params:
        try:
            out = get_sample_analytics(
                team=p["team"], opponent=p["opponent"], date_preset=p["preset"], period_mode=p["mode"], dataset=p["ds"]
            )
        except ValueError as exc:
            cases.append({**p, "error": str(exc)})
            full.append(None)
            continue
        cases.append({**p, "sha256": hashlib.sha256(canonical(out).encode("utf-8")).hexdigest()})
        full.append(out)

    OUT.write_text(json.dumps({"cases": cases}, ensure_ascii=False, indent=1) + "\n", encoding="utf-8", newline="\n")
    print(f"wrote {len(cases)} cases ({sum('error' in c for c in cases)} errors) to {OUT.relative_to(ROOT)}")
    if args.full:
        FULL.parent.mkdir(parents=True, exist_ok=True)
        FULL.write_text(json.dumps(full, ensure_ascii=False), encoding="utf-8", newline="\n")
        print(f"wrote full payloads to {FULL.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
