"""Record skill mechanics and hero facts from the Python backend for the Rust parity tests.

python scripts/rust_parity/dump_facts.py
"""

from __future__ import annotations

import dataclasses
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from src.backend.config import config
from src.backend.game_plan_facts import _hero_facts
from src.backend.skill_mechanics import extract_all_hero_skill_mechanics

OUT = ROOT / "tests" / "fixtures" / "rust_parity" / "facts.json"


def main() -> None:
    skills = json.loads(config.paths.hero_skills_json_path.read_text(encoding="utf-8"))["heroes"]
    mechanics = extract_all_hero_skill_mechanics(skills)
    facts = _hero_facts(config.paths.heroes_json_path, config.paths.hero_skills_json_path)
    doc = {
        "mechanics": [{"hero": h, "slot": s, "effect": e} for (h, s), e in mechanics.items()],
        "facts": {name: dataclasses.asdict(f) for name, f in facts.items()},
    }
    OUT.write_text(json.dumps(doc, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"wrote {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
