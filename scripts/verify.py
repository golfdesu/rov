"""Quiet verification commands: silent on success, failing output only.

    python scripts/verify.py fast   # ruff lint + format check, oxlint, TypeScript typecheck
    python scripts/verify.py test   # pytest + vitest
    python scripts/verify.py all    # fast + test + vite build + docs drift (no Playwright; use run_all_audits.py)

Stops at the first failing check and prints its last lines. Add -v to print the full output of a failure.
The full pre-release gate (security, perf, regression, Playwright) stays in
.agents/skills/full-stack-bugfix-optimizer/scripts/run_all_audits.py.
"""

from __future__ import annotations

import argparse
import os
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FRONTEND = ROOT / "src" / "frontend"
TAIL_LINES = 30


def _bin(name: str) -> str:
    """Path to a local frontend tool (node_modules/.bin), with the .cmd shim on Windows."""
    suffix = ".cmd" if os.name == "nt" else ""
    return str(FRONTEND / "node_modules" / ".bin" / f"{name}{suffix}")


PY = sys.executable
FAST = [
    ("ruff check", [PY, "-m", "ruff", "check", ".", "--quiet", "--output-format=concise"], ROOT),
    ("ruff format", [PY, "-m", "ruff", "format", "--check", ".", "--quiet"], ROOT),
    ("oxlint", [_bin("oxlint"), "--quiet"], FRONTEND),
    ("tsc", [_bin("tsc"), "-b"], FRONTEND),
]
TEST = [
    ("pytest", [PY, "-m", "pytest", "-q", "-x", "--tb=short", "-p", "no:cacheprovider", "--no-header"], ROOT),
    ("vitest", [_bin("vitest"), "run", "--reporter=dot", "--silent"], FRONTEND),
]
EXTRA = [
    ("vite build", [_bin("vite"), "build", "--logLevel", "error"], FRONTEND),
    ("docs drift", [PY, ".agents/skills/docs-sync/scripts/audit_docs_drift.py", "--strict"], ROOT),
]
SUITES = {"fast": FAST, "test": TEST, "all": FAST + TEST + EXTRA}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("suite", choices=sorted(SUITES))
    parser.add_argument("-v", "--verbose", action="store_true", help="print the full output of a failing check")
    args = parser.parse_args()

    env = {k: v for k, v in os.environ.items() if k != "FORCE_COLOR"}  # FORCE_COLOR=0 turns colour ON in some tools
    env.update(PYTHONIOENCODING="utf-8", NO_COLOR="1")
    started = time.perf_counter()
    checks = SUITES[args.suite]
    for name, cmd, cwd in checks:
        try:
            result = subprocess.run(
                cmd, cwd=cwd, env=env, capture_output=True, text=True, encoding="utf-8", errors="replace"
            )
        except FileNotFoundError:
            print(f"verify {args.suite}: FAIL {name} (missing {cmd[0]}; run npm install in src/frontend)")
            return 1
        if result.returncode != 0:
            lines = (result.stdout + result.stderr).strip().splitlines()
            shown = lines if args.verbose else lines[-TAIL_LINES:]
            print(f"verify {args.suite}: FAIL {name} (exit {result.returncode})")
            if len(shown) < len(lines):
                print(f"... {len(lines) - len(shown)} earlier lines omitted (-v shows all)")
            print("\n".join(shown))
            return 1
    print(f"verify {args.suite}: OK ({len(checks)} checks, {time.perf_counter() - started:.1f}s)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
