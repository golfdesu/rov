"""Quiet verification commands: silent on success, failing output only.

    python scripts/verify.py fast   # ruff lint + format check, cargo fmt check, oxlint, TypeScript typecheck
    python scripts/verify.py test   # cargo clippy + test, release build, pytest, vitest
    python scripts/verify.py test tests/test_ranked_assistant.py src/frontend/src/utils/draftSession.test.ts   # only these files
    python scripts/verify.py test tests/test_server_smoke.py -k google                         # filter by test name
    python scripts/verify.py all    # fast + test + vite build + docs drift (no Playwright; use run_all_audits.py)
    python scripts/verify.py changed               # only the checks the uncommitted changes can break
    python scripts/verify.py changed --since main  # ... plus this branch's commits since main

`changed` is for while you work. It picks checks from the changed paths (CHANGE_GROUPS) and pytest tests from the
markers tests/conftest.py sets (ml, server, frontend, scripts); a path it does not know runs everything. Finish with
`all` or the gate: test selection can miss, so the full suite stays the safety net.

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
# Checks run on at most this many logical CPUs (ROV_MAX_CPUS overrides), so the machine stays usable.
MAX_CPUS = int(os.environ.get("ROV_MAX_CPUS", "8"))
# Seconds a Rust step may take before a [SLOW] warning: a slow build usually means a profile or linker regression.
SLOW_BUDGETS = {"cargo build": 60.0, "cargo clippy": 60.0, "cargo test": 120.0}


def limit_cpus(count: int = MAX_CPUS) -> None:
    """Pin this process to the first `count` logical CPUs on Windows; every child process inherits the pin."""
    if os.name != "nt" or count < 1 or (os.cpu_count() or 0) <= count:
        return
    import ctypes
    from ctypes import wintypes

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.GetCurrentProcess.restype = wintypes.HANDLE
    kernel32.SetProcessAffinityMask.argtypes = [wintypes.HANDLE, ctypes.c_size_t]
    kernel32.SetProcessAffinityMask(kernel32.GetCurrentProcess(), (1 << count) - 1)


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
# The whole suite runs on MAX_CPUS workers (pytest-xdist); a few chosen files run in one process, which starts faster.
PYTEST_ALL = (PYTEST[0], [*PYTEST[1], "-n", str(MAX_CPUS)], PYTEST[2])
VITEST = ("vitest", [_bin("vitest"), "run", f"--maxWorkers={MAX_CPUS}", "--reporter=dot", "--silent=true"], FRONTEND)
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
DOCS_DRIFT = EXTRA[1]
VITE_BUILD = EXTRA[0]

# Changed path prefix -> test group. First match wins; a path that matches nothing runs the full `all` suite.
CHANGE_GROUPS = [
    ("server/", "server"),
    ("src/ml/", "ml"),
    ("src/shared/", "ml"),
    ("configs/", "ml"),
    ("best_params/", "ml"),
    ("src/frontend/", "frontend"),
    ("scripts/verify.py", None),  # changes how everything is checked
    ("scripts/", "scripts"),
    (".agents/skills/", "docs"),
    (".claude/skills/", "docs"),
    (".wikiskill/", "docs"),
    ("docs/", "docs"),
]
GROUP_MARKERS = ("ml", "server", "frontend", "scripts")


def changed_paths(since: str | None) -> list[str]:
    """Uncommitted and untracked paths, plus the commits since `since` when given."""

    def git(*args: str) -> list[str]:
        out = subprocess.run(["git", *args], cwd=ROOT, capture_output=True, text=True, encoding="utf-8", check=True)
        return [line.strip() for line in out.stdout.splitlines() if line.strip()]

    paths = git("diff", "--name-only", "HEAD") + git("ls-files", "--others", "--exclude-standard")
    if since:
        paths += git("diff", "--name-only", f"{since}...HEAD")
    return sorted(set(paths))


def group_of(path: str) -> str | None:
    """The test group a changed path belongs to; None means unknown (run everything)."""
    if path.startswith("tests/test_") and path.endswith(".py"):
        return "test-file"
    if "/" not in path and path.endswith(".md"):
        return "docs"
    return next((group for prefix, group in CHANGE_GROUPS if path.startswith(prefix)), None)


def selected(paths: list[str]) -> tuple[list[str], list[tuple[str, list[str], Path]]]:
    """The groups the paths touch and the checks to run for them."""
    groups = {group_of(path) for path in paths}
    if None in groups:
        return ["everything"], SUITES["all"]
    checks = list(FAST)
    if "server" in groups:
        checks += TEST[:2]  # clippy, cargo test
    if "frontend" in groups:
        checks += [VITEST, VITE_BUILD]
    if groups & {"docs", "scripts"}:
        checks.append(DOCS_DRIFT)
    # Tests no group claims run on every change; they are few and fast.
    expr = " or ".join([*sorted(groups & set(GROUP_MARKERS)), f"not ({' or '.join(GROUP_MARKERS)})"])
    checks += [CARGO_BUILD, (PYTEST_ALL[0], [*PYTEST_ALL[1], "-m", expr], ROOT)]
    test_files = sorted(path for path in paths if group_of(path) == "test-file" and (ROOT / path).exists())
    if test_files:
        checks.append(("pytest (changed test files)", [*PYTEST[1], *test_files], ROOT))
    return sorted(group for group in groups if group != "test-file") or ["tests"], checks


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
    parser.add_argument("suite", choices=[*sorted(SUITES), "changed"])
    parser.add_argument("paths", nargs="*", help="with `test`: run only these test files")
    parser.add_argument("-k", dest="keyword", help="with `test` and paths: run only tests matching this name")
    parser.add_argument("--since", help="with `changed`: also the commits since this ref (e.g. main)")
    parser.add_argument("-v", "--verbose", action="store_true", help="print the full output of a failing check")
    args = parser.parse_args()
    if args.since and args.suite != "changed":
        parser.error("--since only works with `changed`")
    if (args.paths and args.suite != "test") or (args.keyword and not args.paths):
        parser.error("paths only work with `test`, and -k needs at least one path")

    env = {k: v for k, v in os.environ.items() if k != "FORCE_COLOR"}  # FORCE_COLOR=0 turns colour ON in some tools
    env.update(PYTHONIOENCODING="utf-8", NO_COLOR="1")
    limit_cpus()
    started = time.perf_counter()
    label = args.suite
    if args.suite == "changed":
        paths = changed_paths(args.since)
        if not paths:
            print("verify changed: nothing changed (use --since main for this branch's commits)")
            return 0
        groups, checks = selected(paths)
        label = f"changed [{', '.join(groups)}; {len(paths)} files]"
    else:
        try:
            checks = targeted(args.paths, args.keyword) if args.paths else SUITES[args.suite]
        except ValueError as error:
            parser.error(str(error))
    for name, cmd, cwd in checks:
        step_started = time.perf_counter()
        try:
            result = subprocess.run(
                cmd, cwd=cwd, env=env, capture_output=True, text=True, encoding="utf-8", errors="replace"
            )
        except FileNotFoundError:
            print(
                f"verify {label}: FAIL {name} (missing {cmd[0]}; install Rust (rustup) or run npm install in src/frontend)"
            )
            return 1
        if result.returncode != 0:
            lines = (result.stdout + result.stderr).strip().splitlines()
            shown = lines if args.verbose else lines[-TAIL_LINES:]
            print(f"verify {label}: FAIL {name} (exit {result.returncode})")
            if len(shown) < len(lines):
                print(f"... {len(lines) - len(shown)} earlier lines omitted (-v shows all)")
            print("\n".join(shown))
            return 1
        elapsed = time.perf_counter() - step_started
        budget = SLOW_BUDGETS.get(name)
        if budget is not None and elapsed > budget:
            print(
                f"verify {label}: [SLOW] {name} took {elapsed:.0f}s (budget {budget:.0f}s): check build profiles and linking"
            )
    print(f"verify {label}: OK ({len(checks)} checks, {time.perf_counter() - started:.1f}s)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
