#!/usr/bin/env python3
"""Unified post-ingestion artifact refresh pipeline for `/draft-screenshot-reader`.

Single-command orchestrator that refreshes every downstream dataset, Excel workbook,
SEO CSV, 2026 Pro Hero Pool, metadata/wiki/skill sync, and integrity audit after
scraping new pro matches or ingesting new broadcast draft screenshots.

Usage:
    uv run python scripts/refresh_draft_artifacts.py
    uv run python scripts/refresh_draft_artifacts.py --dry-run
    uv run python scripts/refresh_draft_artifacts.py --scrape
    uv run python scripts/refresh_draft_artifacts.py --with-matchups --update-snapshots
"""

from __future__ import annotations

import argparse
import importlib.util
import os
import shutil
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

DATA_DIR = REPO_ROOT / "data"

PRO_EXPORT_COPY_MAP = [
    ("counter_matchups_2026.csv", "pro_counter_matchups.csv"),
    ("direct_lane_counters_2026.csv", "pro_direct_lane_counters.csv"),
    ("synergy_combos_2026.csv", "pro_synergy_combos.csv"),
]


@dataclass(frozen=True)
class Step:
    id: str
    label: str
    cmd: list[str] | None = None
    cwd: Path | None = None
    env_extra: dict[str, str] | None = None


def copy_pro_seo_csvs() -> None:
    """Copy verified raw_csv exports into data/pro_*.csv after checking headers match."""
    raw_dir = REPO_ROOT / "exports" / "RoV_Pro_Draft_Intelligence_2026" / "raw_csv"
    for src_name, dst_name in PRO_EXPORT_COPY_MAP:
        src = raw_dir / src_name
        dst = DATA_DIR / dst_name
        if not src.is_file():
            raise FileNotFoundError(f"Expected export CSV not found: {src}")
        src_header = src.read_text(encoding="utf-8-sig").splitlines()[0]
        if dst.is_file():
            dst_header = dst.read_text(encoding="utf-8-sig").splitlines()[0]
            if src_header != dst_header:
                raise ValueError(
                    f"CSV header mismatch between {src_name} and {dst_name}:\n  src: {src_header}\n  dst: {dst_header}"
                )
        shutil.copy2(src, dst)
        print(f"[SYNC] Copied {src.relative_to(REPO_ROOT)} -> {dst.relative_to(REPO_ROOT)}")


def build_plan(
    *,
    scrape: bool = False,
    skip_excel: bool = False,
    skip_pro_pools: bool = False,
    with_matchups: bool = False,
    update_snapshots: bool = False,
    python_exe: str | None = None,
) -> list[Step]:
    """Build the ordered list of post-ingestion refresh steps."""
    py = python_exe or sys.executable
    steps: list[Step] = []

    if scrape:
        steps.append(Step("scrape", "Scrape latest Liquipedia pro matches", [py, "src/ml/scrape_matches.py"]))

    steps.append(
        Step(
            "training_dataset",
            "Build training dataset (2025-08-01..present)",
            [py, "src/ml/build_training_dataset.py", "--min-year", "2025", "--min-date", "2025-08-01"],
        )
    )
    steps.append(
        Step(
            "draft_stats",
            "Build recency-weighted draft stats & BT matrices",
            [py, "src/ml/build_draft_stats.py"],
        )
    )
    steps.append(
        Step(
            "macro_knowledge",
            "Build macro knowledge config",
            [py, "scripts/build_macro_knowledge.py"],
        )
    )

    if with_matchups:
        steps.append(
            Step(
                "mechanical_matchups",
                "Discover mechanical matchups (via rov-cli)",
                [py, "scripts/discover_mechanical_matchups.py"],
            )
        )

    if not skip_pro_pools:
        steps.append(
            Step(
                "pro_lineups",
                "Extract incremental 2026 pro lineups",
                [py, "scripts/extract_pro_lineups_2026.py", "--incremental"],
            )
        )
        steps.append(
            Step(
                "pro_pools",
                "Build 2026 Pro Player & Team Hero Pools",
                [py, "scripts/build_pro_pools_2026.py"],
            )
        )

    if not skip_excel:
        steps.append(
            Step(
                "export_commercial",
                "Export Master Excel/CSV/ZIP & sync meta_tier_2026",
                [py, "scripts/export_commercial_package.py"],
            )
        )
        steps.append(Step("copy_seo_csvs", "Copy SEO CSV tables into data/pro_*.csv", cmd=None))
        steps.append(
            Step(
                "export_sample",
                "Export Sample Excel workbook",
                [py, "scripts/export_sample_package.py"],
            )
        )

    steps.append(Step("sync_metadata", "Synchronize metadata, docs & wiki", [py, "scripts/sync_metadata.py"]))
    steps.append(Step("verify_metadata", "Verify metadata & docs sync", [py, "scripts/sync_metadata.py", "--check"]))
    steps.append(Step("sync_skills", "Mirror .agents/skills/ -> .claude/skills/", [py, "scripts/sync_skills.py"]))
    steps.append(
        Step(
            "audit_data",
            "Run RoV Data Guardian audit",
            [py, ".agents/skills/rov-data-guardian/scripts/audit_rov_data.py"],
        )
    )
    steps.append(
        Step(
            "pytest_data",
            "Run data integrity & pro-pools pytest",
            [py, "-m", "pytest", "-q", "--tb=short", "tests/test_data_integrity.py", "tests/test_pro_pools_data.py"],
        )
    )

    if update_snapshots:
        steps.append(
            Step(
                "update_snapshots",
                "Refresh Rust parity & predictor golden snapshots",
                ["cargo", "test", "--release", "--", "--quiet"],
                cwd=REPO_ROOT / "server",
                env_extra={"UPDATE_SNAPSHOTS": "1"},
            )
        )
        steps.append(
            Step(
                "regression_guard",
                "Run Regression Guard audit",
                [py, ".agents/skills/regression-guard/scripts/audit_regression_guard.py"],
            )
        )

    return steps


def _preflight_checks(*, skip_excel: bool, with_matchups: bool) -> None:
    if with_matchups:
        rov_cli = (
            REPO_ROOT / "server" / "target" / "release" / ("rov-cli.exe" if sys.platform == "win32" else "rov-cli")
        )
        if not rov_cli.is_file():
            print(
                f"[FAIL] Missing required binary: {rov_cli}\n"
                "Build it first with: cargo build --release -p rov-cli (in server/)",
                file=sys.stderr,
            )
            sys.exit(1)
        meta_builds = DATA_DIR / "hero_meta_builds.json"
        if not meta_builds.is_file():
            print(
                f"[FAIL] Missing required build presets: {meta_builds}\n"
                "Running discover_mechanical_matchups.py without it would overwrite real matchup builds.",
                file=sys.stderr,
            )
            sys.exit(1)

    if not skip_excel and importlib.util.find_spec("openpyxl") is None:
        print(
            f"[FAIL] Missing 'openpyxl' in current Python interpreter ({sys.executable}).\n"
            "Skipping Excel export would leave data/heroes_130_summary.csv (meta_tier_2026) "
            "and data/pro_*.csv stale.\n"
            "Run with: uv run --group tools python scripts/refresh_draft_artifacts.py",
            file=sys.stderr,
        )
        sys.exit(1)


def run_refresh(
    *,
    dry_run: bool = False,
    scrape: bool = False,
    skip_excel: bool = False,
    skip_pro_pools: bool = False,
    with_matchups: bool = False,
    update_snapshots: bool = False,
) -> None:
    steps = build_plan(
        scrape=scrape,
        skip_excel=skip_excel,
        skip_pro_pools=skip_pro_pools,
        with_matchups=with_matchups,
        update_snapshots=update_snapshots,
    )

    if dry_run:
        print(f"[Dry Run] Post-ingestion refresh plan ({len(steps)} steps):")
        for idx, step in enumerate(steps, 1):
            cmd_str = " ".join(step.cmd) if step.cmd else "<internal: copy_pro_seo_csvs>"
            print(f"  {idx:2d}/{len(steps)} [{step.id}] {step.label}")
            print(f"       {cmd_str}")
        return

    _preflight_checks(skip_excel=skip_excel, with_matchups=with_matchups)

    total = len(steps)
    for idx, step in enumerate(steps, 1):
        print(f"\n==> {idx}/{total} {step.label}")
        if step.cmd is None:
            copy_pro_seo_csvs()
            continue
        env = dict(os.environ)
        if step.env_extra:
            env.update(step.env_extra)
        try:
            subprocess.run(step.cmd, cwd=step.cwd or REPO_ROOT, env=env, check=True)
        except subprocess.CalledProcessError as exc:
            print(f"\n[FAIL] Step {idx}/{total} ({step.id}) exited with status {exc.returncode}.", file=sys.stderr)
            sys.exit(exc.returncode)

    if not update_snapshots:
        print("\nFollow-up (run if match stats shifted golden snapshots):")
        print("  1. Rebuild/refresh snapshots: uv run python scripts/refresh_draft_artifacts.py --update-snapshots")
        print("  2. Full repo check:           uv run python scripts/verify.py all")

    status = subprocess.run(["git", "status", "-s", "data/", "exports/"], cwd=REPO_ROOT, capture_output=True, text=True)
    if status.stdout.strip():
        print("\nModified data/exports:")
        print(status.stdout.rstrip())


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Refresh all derived datasets, Excel workbooks, Pro Pools, metadata, and audits after draft ingestion."
    )
    parser.add_argument("--dry-run", action="store_true", help="Print the planned pipeline steps without executing.")
    parser.add_argument("--scrape", action="store_true", help="Run src/ml/scrape_matches.py before rebuilding.")
    parser.add_argument(
        "--skip-excel", action="store_true", help="Skip commercial/sample Excel exports and SEO CSV copy."
    )
    parser.add_argument("--skip-pro-pools", action="store_true", help="Skip 2026 pro lineups & hero pools rebuild.")
    parser.add_argument(
        "--with-matchups",
        action="store_true",
        help="Also run scripts/discover_mechanical_matchups.py (needed only when hero stats/items/skills changed).",
    )
    parser.add_argument(
        "--update-snapshots",
        action="store_true",
        help="Also refresh Rust parity + predictor golden snapshots and run Regression Guard.",
    )
    args = parser.parse_args()
    run_refresh(
        dry_run=args.dry_run,
        scrape=args.scrape,
        skip_excel=args.skip_excel,
        skip_pro_pools=args.skip_pro_pools,
        with_matchups=args.with_matchups,
        update_snapshots=args.update_snapshots,
    )


if __name__ == "__main__":
    main()
