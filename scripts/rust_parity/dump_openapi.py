"""Record FastAPI's OpenAPI spec for the Rust parity test (server/rov-server/tests/openapi.rs).

python scripts/rust_parity/dump_openapi.py
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "tests" / "fixtures" / "rust_parity" / "openapi.json"


def main() -> None:
    os.environ["PYTHON_DOTENV_DISABLED"] = "1"
    os.environ["ROV_ENV"] = "development"
    sys.path.insert(0, str(ROOT))
    from src.backend.api import app

    OUT.write_text(json.dumps(app.openapi(), indent=1, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    print(f"wrote {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
