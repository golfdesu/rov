"""One-command full-stack bug-fix, regression, UX, security, and performance verification runner.

Prints one summary line when everything passes and only the failing checks otherwise; -v shows every check.
Checks that do not depend on each other run side by side.
"""

from __future__ import annotations

import argparse
import io
import os
import shutil
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
FRONTEND_DIR = ROOT / "src" / "frontend"
SERVER_DIR = ROOT / "server"
DIST_ASSETS_DIR = FRONTEND_DIR / "dist" / "assets"
GENERATED_API_TS = FRONTEND_DIR / "src" / "api" / "generated.ts"
# Advisory only: tests/test_repo_guardrails.py enforces the hard 1,500-line cap.
SOFT_LINE_LIMIT = 800
SIZE_EXEMPT = {"src/frontend/src/api/generated.ts", "src/frontend/src/i18n/englishMessages.ts"}
SOURCE_SUFFIXES = {".py", ".ts", ".tsx", ".css", ".js", ".jsx", ".mjs"}
# Every check together runs on at most this many logical CPUs (ROV_MAX_CPUS overrides), so the machine stays usable.
MAX_CPUS = int(os.environ.get("ROV_MAX_CPUS", "8"))


def _limit_cpus(count: int = MAX_CPUS) -> None:
    """Pin this process to the first `count` logical CPUs on Windows; every child process inherits the pin."""
    if os.name != "nt" or count < 1 or (os.cpu_count() or 0) <= count:
        return
    import ctypes
    from ctypes import wintypes

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.GetCurrentProcess.restype = wintypes.HANDLE
    kernel32.SetProcessAffinityMask.argtypes = [wintypes.HANDLE, ctypes.c_size_t]
    kernel32.SetProcessAffinityMask(kernel32.GetCurrentProcess(), (1 << count) - 1)


def _force_utf8_stdio() -> None:
    if isinstance(sys.stdout, io.TextIOWrapper):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    if isinstance(sys.stderr, io.TextIOWrapper):
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")


def _resolve_npm() -> str:
    for candidate in ("npm.cmd", "npm"):
        resolved = shutil.which(candidate)
        if resolved:
            return resolved
    return "npm"


def _resolve_cargo() -> str:
    return shutil.which("cargo") or str(Path.home() / ".cargo" / "bin" / "cargo")


def _run_step(name: str, cmd: list[str], cwd: Path = ROOT) -> tuple[bool, float, str]:
    start = time.perf_counter()
    env = os.environ.copy()
    env.setdefault("PYTHONIOENCODING", "utf-8")
    proc = subprocess.run(
        cmd,
        cwd=str(cwd),
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    elapsed = time.perf_counter() - start
    combined = ((proc.stdout or "") + "\n" + (proc.stderr or "")).strip()
    return proc.returncode == 0, elapsed, combined


def _check_entry_bundle_budget(max_entry_kb: float) -> tuple[bool, float, str]:
    start = time.perf_counter()
    if not DIST_ASSETS_DIR.is_dir():
        return False, time.perf_counter() - start, f"Missing dist assets directory: {DIST_ASSETS_DIR}"

    candidates = sorted(DIST_ASSETS_DIR.glob("index-*.js"))
    if not candidates:
        return False, time.perf_counter() - start, f"No entry bundle index-*.js found in {DIST_ASSETS_DIR}"

    entry = max(candidates, key=lambda p: p.stat().st_size)
    size_kb = entry.stat().st_size / 1024.0
    elapsed = time.perf_counter() - start
    if size_kb > max_entry_kb:
        return (
            False,
            elapsed,
            f"Entry bundle {entry.name} is {size_kb:.2f} KiB > budget {max_entry_kb:.1f} KiB",
        )
    return True, elapsed, f"Entry bundle {entry.name}: {size_kb:.2f} KiB <= {max_entry_kb:.1f} KiB"


def _check_generated_api_types(npm: str) -> tuple[bool, float, str]:
    """Regenerate the OpenAPI types and compare them with the working tree, then restore the file."""
    start = time.perf_counter()
    before = GENERATED_API_TS.read_bytes() if GENERATED_API_TS.exists() else None
    ok, _elapsed, out = _run_step("gen:api", [npm, "run", "gen:api"], FRONTEND_DIR)
    after = GENERATED_API_TS.read_bytes() if GENERATED_API_TS.exists() else None
    if before is not None:
        GENERATED_API_TS.write_bytes(before)
    elapsed = time.perf_counter() - start
    if not ok:
        return False, elapsed, out
    if before is None or after is None or before.replace(b"\r\n", b"\n") != after.replace(b"\r\n", b"\n"):
        return False, elapsed, "src/frontend/src/api/generated.ts is stale: run `npm run gen:api` and commit it."
    return True, elapsed, "generated.ts matches the backend OpenAPI schema."


def _file_size_advisory() -> tuple[bool, float, str]:
    """List source files over the soft limit; never fails. Split them when you next edit them."""
    start = time.perf_counter()
    tracked = subprocess.run(
        ["git", "ls-files", "src"], cwd=ROOT, capture_output=True, text=True, encoding="utf-8", check=True
    ).stdout.splitlines()
    big = []
    for rel in tracked:
        path = ROOT / rel
        if (
            path.suffix not in SOURCE_SUFFIXES
            or rel.startswith("src/frontend/public/")
            or rel in SIZE_EXEMPT
            or not path.is_file()
        ):
            continue
        lines = len(path.read_text(encoding="utf-8", errors="replace").splitlines())
        if lines > SOFT_LINE_LIMIT:
            big.append((lines, rel))
    big.sort(reverse=True)
    detail = "\n".join(f"      {n:>5}  {rel}" for n, rel in big)
    msg = f"{len(big)} source files over {SOFT_LINE_LIMIT} lines (advisory; split when you next edit them)"
    return True, time.perf_counter() - start, msg + ("\n" + detail if detail else "")


def main() -> int:
    _force_utf8_stdio()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("-v", "--verbose", action="store_true", help="print every check and the file size advisory")
    parser.add_argument(
        "--fast",
        action="store_true",
        help="Run fast lint/vitest/build/bundle/i18n/preflight/docs-drift checks only (skip pytest, OpenAPI drift, regression, Playwright)",
    )
    parser.add_argument(
        "--max-entry-kb",
        type=float,
        default=260.0,
        help="Maximum allowed size in KiB for src/frontend/dist/assets/index-*.js (default: 260.0)",
    )
    args = parser.parse_args()
    _limit_cpus()
    started = time.perf_counter()

    npm = _resolve_npm()
    cargo = _resolve_cargo()
    # npm run gen:api starts `cargo` by name, so cargo's folder must be on PATH even when only the fallback found it.
    cargo_dir = str(Path(cargo).parent)
    if Path(cargo).is_absolute() and cargo_dir not in os.environ.get("PATH", "").split(os.pathsep):
        os.environ["PATH"] = cargo_dir + os.pathsep + os.environ.get("PATH", "")
    py = sys.executable

    checks: list[tuple[str, list[str], Path]] = [
        ("ruff check", ["ruff", "check", "."], ROOT),
        ("ruff format --check", ["ruff", "format", "--check", "."], ROOT),
        ("oxlint (frontend)", [npm, "run", "lint"], FRONTEND_DIR),
        ("vitest + parity snapshot (frontend)", [npm, "test"], FRONTEND_DIR),
        ("vite build (frontend)", [npm, "run", "build"], FRONTEND_DIR),
        ("cargo fmt --check", [cargo, "fmt", "--check"], SERVER_DIR),
    ]
    if not args.fast:
        # Cargo serialises these on its build lock. The release build must finish before pytest and the browser
        # audits, which drive the release binaries.
        checks += [
            ("cargo build --release", [cargo, "build", "-q", "--release"], SERVER_DIR),
            ("cargo clippy", [cargo, "clippy", "-q", "--all-targets", "--", "-D", "warnings"], SERVER_DIR),
        ]

    tail_checks: list[tuple[str, list[str], Path]] = [
        ("copy & i18n audit", [py, ".agents/skills/frontend-e2e-inspector/scripts/audit_copy_i18n.py"], ROOT),
        ("wikiskill preflight", [py, ".wikiskill/skills/scripts/preflight_check.py"], ROOT),
        ("docs drift audit", [py, ".agents/skills/docs-sync/scripts/audit_docs_drift.py", "--no-subchecks"], ROOT),
    ]
    if not args.fast:
        tail_checks.extend(
            [
                ("pytest suite", [py, "-m", "pytest", "-q", "--tb=short", "-n", str(MAX_CPUS)], ROOT),
                ("security audit", [py, ".agents/skills/security-audit/scripts/audit_security.py"], ROOT),
                ("arch & perf audit", [py, ".agents/skills/arch-perf-auditor/scripts/audit_arch_perf.py"], ROOT),
                ("regression guard", [py, ".agents/skills/regression-guard/scripts/audit_regression_guard.py"], ROOT),
                ("data guardian", [py, ".agents/skills/rov-data-guardian/scripts/audit_rov_data.py"], ROOT),
                (
                    "frontend E2E assets",
                    [py, ".agents/skills/frontend-e2e-inspector/scripts/inspect_frontend_e2e.py"],
                    ROOT,
                ),
                ("UX/UI Playwright audit", [py, ".agents/skills/frontend-e2e-inspector/scripts/audit_ux_ui.py"], ROOT),
            ]
        )

    def say(line: str) -> None:
        if args.verbose:
            print(line, flush=True)

    results: list[tuple[str, bool, float, str]] = []

    def run_together(steps: list[tuple[str, list[str], Path]]) -> None:
        with ThreadPoolExecutor(max_workers=len(steps)) as pool:
            for (name, _cmd, _cwd), (ok, elapsed, out) in zip(
                steps, pool.map(lambda step: _run_step(*step), steps), strict=True
            ):
                results.append((name, ok, elapsed, out))
                say(f"[{'PASS' if ok else 'FAIL'}] {name} ({elapsed:.1f}s)")

    run_together(checks)
    for name, ok, _elapsed, _out in list(results):
        if name == "vite build (frontend)" and ok:
            b_ok, b_elapsed, b_msg = _check_entry_bundle_budget(args.max_entry_kb)
            results.append(("entry bundle budget", b_ok, b_elapsed, b_msg))
            say(f"[{'PASS' if b_ok else 'FAIL'}] entry bundle budget — {b_msg}")

    if not args.fast:
        # After vite build, which empties dist/ while it runs: the API tests serve the built UI from it.
        name = "cargo test (Rust snapshots, rules and API)"
        ok, elapsed, out = _run_step(name, [cargo, "test", "-q", "--release"], SERVER_DIR)
        results.append((name, ok, elapsed, out))
        say(f"[{'PASS' if ok else 'FAIL'}] {name} ({elapsed:.1f}s)")
        # Runs alone: it rewrites generated.ts for a moment, which the build and the tests read.
        ok, elapsed, out = _check_generated_api_types(npm)
        results.append(("OpenAPI types drift", ok, elapsed, out))
        say(f"[{'PASS' if ok else 'FAIL'}] OpenAPI types drift ({elapsed:.1f}s)")

    ok, elapsed, msg = _file_size_advisory()
    results.append(("file size advisory", ok, elapsed, msg))
    say(f"[INFO] file size advisory — {msg}")

    # After the build, because the API tests and the browser audits read dist/.
    run_together(tail_checks)

    failed = [item for item in results if not item[1]]
    if failed:
        print(f"[FAIL] {len(failed)}/{len(results)} checks failed:")
        for name, _ok, _elapsed, out in failed:
            print(f"\n--- {name} ---")
            lines = out.splitlines()
            # The error is often near the top and a page dump at the bottom: show both ends.
            shown = lines if len(lines) <= 40 else [*lines[:15], f"... {len(lines) - 30} lines ...", *lines[-15:]]
            print("\n".join(shown))
        return 1

    total_time = time.perf_counter() - started
    bundle = next((out for name, _ok, _elapsed, out in results if name == "entry bundle budget"), "")
    print(f"[PASS] All {len(results)} checks passed in {total_time:.1f}s. {bundle}".rstrip())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
