"""Record the positional parameter names of every public UserDatabase method, so the Rust test harness
(tests/rust_backend.py) can turn positional arguments into the keyword arguments `rov-cli db` takes.

    python scripts/rust_parity/dump_db_signatures.py
"""

from __future__ import annotations

import inspect
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "tests" / "fixtures" / "rust_parity" / "db_signatures.json"


def main() -> None:
    sys.path.insert(0, str(ROOT))
    from src.backend.db import UserDatabase

    out = {}
    for name, fn in inspect.getmembers(UserDatabase, inspect.isfunction):
        if name.startswith("_"):
            continue
        params = list(inspect.signature(fn).parameters.values())[1:]
        out[name] = [p.name for p in params if p.kind in (p.POSITIONAL_ONLY, p.POSITIONAL_OR_KEYWORD)]
    OUT.write_text(json.dumps(out, indent=1, sort_keys=True) + "\n", encoding="utf-8", newline="\n")
    print(f"wrote {len(out)} methods to {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
