"""Mirror .agents/skills/ (the source of truth) into .claude/skills/. Prints only what changed.

python scripts/sync_skills.py
"""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def _files(base: Path) -> dict[str, Path]:
    return {p.relative_to(base).as_posix(): p for p in base.rglob("*") if p.is_file() and "__pycache__" not in p.parts}


def sync(source: Path, mirror: Path) -> list[str]:
    """Copy new and changed files, and delete mirror files whose source is gone."""
    wanted = _files(source)
    if not wanted:
        raise ValueError(f"no skills found in {source}")
    changes = []
    for name, path in sorted(wanted.items()):
        target = mirror / name
        data = path.read_bytes()
        if not target.is_file() or target.read_bytes() != data:
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
            changes.append(f"copied {name}")
    for name, path in sorted(_files(mirror).items()):
        if name not in wanted:
            path.unlink()
            changes.append(f"deleted {name}")
    return changes


def main() -> int:
    changes = sync(ROOT / ".agents" / "skills", ROOT / ".claude" / "skills")
    print("\n".join(changes) or "already in sync")
    return 0


if __name__ == "__main__":
    sys.exit(main())
