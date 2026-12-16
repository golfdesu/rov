"""Quiet verification commands: silent on success, failing output only.

    python scripts/verify.py fast   # ruff lint + format check, cargo fmt check, oxlint, TypeScript typecheck
    python scripts/verify.py test   # cargo clippy + test, release build, pytest, vitest
    python scripts/verify.py test tests/test_billing.py src/frontend/src/utils/draftSession.test.ts   # only these files
    python scripts/verify.py test tests/test_billing.py -k checkout                            # filter by test name
    python scripts/verify.py all    # fast + test + vite build + docs drift (no Playwright; use run_all_audits.py)

Stops at the first failing check and prints its last lines. Add -v to print the full output of a failure.
The full pre-release gate (security, perf, regression, Playwright) stays in
.agents/skills/full-stack-bugfix-optimizer/scripts/run_all_audits.py.
"""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FRONTEND = ROOT / "src" / "frontend"
SERVER = ROOT / "server"
TAIL_LINES = 30


def _bin(name: str) -> str:
    """Path to a local frontend tool (node_modules/.bin), with the .cmd shim on Windows."""
    suffix = ".cmd" if os.name == "nt" else ""
    return str(FRONTEND / "node_modules" / ".bin" / f"{name}{suffix}")


PY = sys.executable
CARGO = shutil.which("cargo") or str(Path.home() / ".cargo" / "bin" / "cargo")
# The Python tests drive the release binaries (tests/rust_backend.py), so they are rebuilt first.
CARGO_BUILD = ("cargo build", [CARGO, "build", "-q", "--release"], SERVER)
FAST = [
    ("ruff check", [PY, "-m", "ruff", "check", ".", "--quiet", "--output-format=concise"], ROOT),
    ("ruff format", [PY, "-m", "ruff", "format", "--check", ".", "--quiet"], ROOT),
    ("cargo fmt", [CARGO, "fmt", "--check"], SERVER),
    ("oxlint", [_bin("oxlint"), "--quiet"], FRONTEND),
    ("tsc", [_bin("tsc"), "-b"], FRONTEND),
]
PYTEST = (
    "pytest",
    [PY, "-m", "pytest", "-q", "-x", "--tb=short", "-p", "no:cacheprovider", "--no-header", "--disable-warnings"],
    ROOT,
)
# The whole suite runs on every core (pytest-xdist); a few chosen files run in one process, which starts faster.
PYTEST_ALL = (PYTEST[0], [*PYTEST[1], "-n", "auto"], PYTEST[2])
VITEST = ("vitest", [_bin("vitest"), "run", "--reporter=dot", "--silent=true"], FRONTEND)
TEST = [
    ("cargo clippy", [CARGO, "clippy", "-q", "--all-targets", "--", "-D", "warnings"], SERVER),
    ("cargo test", [CARGO, "test", "-q", "--release"], SERVER),
    CARGO_BUILD,
    PYTEST_ALL,
    VITEST,
]
EXTRA = [
    ("vite build", [_bin("vite"), "build", "--logLevel", "error"], FRONTEND),
    ("docs drift", [PY, ".agents/skills/docs-sync/scripts/audit_docs_drift.py", "--strict"], ROOT),
]
SUITES = {"fast": FAST, "test": TEST, "all": FAST + TEST + EXTRA}


def targeted(paths: list[str], keyword: str | None) -> list[tuple[str, list[str], Path]]:
    """The test commands for the given files: Python goes to pytest (after the release build), anything under
    src/frontend to vitest."""
    frontend, python = [], []
    for raw in paths:
        name, *node = raw.replace("\\", "/").split("::", 1)
        path = (ROOT / name).resolve()
        if not path.exists():
            raise ValueError(f"no such file: {raw}")
        if path.is_relative_to(FRONTEND):
            frontend.append(path.relative_to(FRONTEND).as_posix())
        else:
            python.append("::".join([path.relative_to(ROOT).as_posix(), *node]))
    checks = [CARGO_BUILD] if python else []
    for (name, cmd, cwd), selected, flag in ((PYTEST, python, "-k"), (VITEST, frontend, "-t")):
        if selected:
            checks.append((name, [*cmd, *selected, *([flag, keyword] if keyword else [])], cwd))
    return checks


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("suite", choices=sorted(SUITES))
    parser.add_argument("paths", nargs="*", help="with `test`: run only these test files")
    parser.add_argument("-k", dest="keyword", help="with `test` and paths: run only tests matching this name")
    parser.add_argument("-v", "--verbose", action="store_true", help="print the full output of a failing check")
    args = parser.parse_args()
    if (args.paths and args.suite != "test") or (args.keyword and not args.paths):
        parser.error("paths only work with `test`, and -k needs at least one path")

    env = {k: v for k, v in os.environ.items() if k != "FORCE_COLOR"}  # FORCE_COLOR=0 turns colour ON in some tools
    env.update(PYTHONIOENCODING="utf-8", NO_COLOR="1")
    started = time.perf_counter()
    try:
        checks = targeted(args.paths, args.keyword) if args.paths else SUITES[args.suite]
    except ValueError as error:
        parser.error(str(error))
    for name, cmd, cwd in checks:
        try:
            result = subprocess.run(
                cmd, cwd=cwd, env=env, capture_output=True, text=True, encoding="utf-8", errors="replace"
            )
        except FileNotFoundError:
            print(
                f"verify {args.suite}: FAIL {name} (missing {cmd[0]}; install Rust (rustup) or run npm install in src/frontend)"
            )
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
