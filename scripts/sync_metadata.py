#!/usr/bin/env python3
"""Automated Dataset Metadata & Documentation Synchronizer.

Acts as the Single Source of Truth (SSOT) engine for all dataset metrics:
1. Calculates exact real-time metrics directly from data/*.json and data/*.csv files.
2. Updates data/dataset_metadata.json (and src/frontend/public/dataset_metadata.json).
3. Replaces `<!-- meta:<key> -->...<!-- /meta:<key> -->` spans across markdown docs/skills/wiki
   and strictly checked counts in code-block/docstring targets (`docs/ARCHITECTURE.md`, `query_meta_intel.py`).
4. Mirrors `.agents/skills/` to `.claude/skills/` via `scripts/sync_skills.py`.

Usage:
    python scripts/sync_metadata.py          # Performs complete sync
    python scripts/sync_metadata.py --check  # Verifies files without writing (exit 1 if stale)
"""

from __future__ import annotations

import argparse
import collections
import csv
import datetime
import json
import re
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from scripts.sync_skills import _files as _collect_skill_files
from scripts.sync_skills import sync as _sync_skills_dir

DATA_DIR = REPO_ROOT / "data"
FRONTEND_PUBLIC_DIR = REPO_ROOT / "src" / "frontend" / "public"
AGENTS_SKILLS_DIR = REPO_ROOT / ".agents" / "skills"
CLAUDE_SKILLS_DIR = REPO_ROOT / ".claude" / "skills"

_META_MARKER_RE = re.compile(r"(<!--\s*meta:([a-z0-9_]+)\s*-->).*?(<!--\s*/meta:\2\s*-->)", re.DOTALL)


def collect_dataset_metrics() -> dict:
    """Read all data files on disk and calculate canonical metrics."""
    heroes_data = json.loads((DATA_DIR / "heroes_130_full.json").read_text(encoding="utf-8"))
    heroes_list = heroes_data if isinstance(heroes_data, list) else heroes_data.get("heroes", [])
    total_heroes = len(heroes_list)

    skills_data = json.loads((DATA_DIR / "hero_skills_full.json").read_text(encoding="utf-8"))
    skills_heroes = skills_data.get("heroes")
    total_skills = (
        sum(len(v) for v in skills_heroes.values())
        if isinstance(skills_heroes, dict)
        else skills_data.get("total_skills", 0)
    )

    matches_data = json.loads((DATA_DIR / "matches_draft_full.json").read_text(encoding="utf-8"))
    matches_list = matches_data if isinstance(matches_data, list) else matches_data.get("matches", [])
    total_matches = len(matches_list)
    year_counts = collections.Counter(str(m.get("year", "")) for m in matches_list)

    train_data = json.loads((DATA_DIR / "matches_training.json").read_text(encoding="utf-8"))
    train_list = train_data if isinstance(train_data, list) else train_data.get("matches", [])
    training_matches = len(train_list)
    training_true_order = sum(bool(m.get("is_true_order")) for m in train_list)
    true_order_pct = round(training_true_order / training_matches * 100, 1) if training_matches > 0 else 0.0

    tpo_data = json.loads((DATA_DIR / "true_pick_order.json").read_text(encoding="utf-8"))
    tpo_games = len(tpo_data.get("games", [])) if isinstance(tpo_data, dict) else len(tpo_data)

    patch_data = json.loads((DATA_DIR / "hero_patch_history.json").read_text(encoding="utf-8"))
    changes_list = patch_data.get("changes", [])
    patch_changes = len(changes_list) if isinstance(changes_list, list) else patch_data.get("count", 0)
    patch_heroes = (
        len({c.get("hero") for c in changes_list if isinstance(c, dict) and c.get("hero")})
        if isinstance(changes_list, list)
        else patch_data.get("heroes", 0)
    )

    with open(DATA_DIR / "synergy_matrix.csv", encoding="utf-8") as f:
        synergy_pairs = max(0, len(list(csv.reader(f))) - 1)
    with open(DATA_DIR / "counter_matrix.csv", encoding="utf-8") as f:
        counter_pairs = max(0, len(list(csv.reader(f))) - 1)

    arcana_data = json.loads((DATA_DIR / "arcana.json").read_text(encoding="utf-8"))
    arcana_count = len(arcana_data.get("arcana", [])) if isinstance(arcana_data, dict) else len(arcana_data)

    ench_data = json.loads((DATA_DIR / "enchantments.json").read_text(encoding="utf-8"))
    ench_count = len(ench_data.get("enchantments", [])) if isinstance(ench_data, dict) else len(ench_data)

    flowborn_mage_count = sum(
        1 for g in matches_list if "Flowborn (Mage)" in (g.get("blue_picks", []) + g.get("red_picks", []))
    )

    return {
        "updated_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "total_heroes": total_heroes,
        "total_skills": total_skills,
        "total_matches": total_matches,
        "matches_by_year": {
            "2024": year_counts.get("2024", 0),
            "2025": year_counts.get("2025", 0),
            "2026": year_counts.get("2026", 0),
        },
        "training_matches": training_matches,
        "training_true_order": training_true_order,
        "true_order_pct": true_order_pct,
        "tpo_games": tpo_games,
        "patch_changes": patch_changes,
        "patch_heroes": patch_heroes,
        "synergy_pairs": synergy_pairs,
        "counter_pairs": counter_pairs,
        "arcana_tier3": arcana_count,
        "enchantments": ench_count,
        "flowborn_mage_matches": flowborn_mage_count,
    }


def format_meta_tokens(m: dict) -> dict[str, str]:
    """Canonical rendered values keyed by `<!-- meta:<key> -->` token name."""
    return {
        "total_heroes": str(m["total_heroes"]),
        "total_skills": str(m["total_skills"]),
        "total_matches": f"{m['total_matches']:,}",
        "matches_2024": f"{m['matches_by_year']['2024']:,}",
        "matches_2025": f"{m['matches_by_year']['2025']:,}",
        "matches_2026": f"{m['matches_by_year']['2026']:,}",
        "training_matches": f"{m['training_matches']:,}",
        "training_true_order": f"{m['training_true_order']:,}",
        "true_order_pct": f"{m['true_order_pct']:.1f}%",
        "tpo_games": f"{m['tpo_games']:,}",
        "patch_changes": str(m["patch_changes"]),
        "patch_heroes": str(m["patch_heroes"]),
        "synergy_pairs": f"{m['synergy_pairs']:,}",
        "counter_pairs": f"{m['counter_pairs']:,}",
        "arcana_tier3": str(m["arcana_tier3"]),
        "enchantments": str(m["enchantments"]),
        "flowborn_mage_matches": str(m["flowborn_mage_matches"]),
    }


def replace_meta_markers(content: str, tokens: dict[str, str], source_label: str) -> str:
    """Replace all `<!-- meta:key -->...<!-- /meta:key -->` spans; fail loudly if none exist or key is unknown."""
    count = 0

    def _sub(match: re.Match[str]) -> str:
        nonlocal count
        key = match.group(2)
        if key not in tokens:
            raise ValueError(f"Unknown metadata marker {key!r} in {source_label}")
        count += 1
        return f"{match.group(1)}{tokens[key]}{match.group(3)}"

    updated = _META_MARKER_RE.sub(_sub, content)
    if count == 0:
        raise ValueError(f"No <!-- meta:... --> markers found in {source_label}")
    return updated


def _apply_strict_rules(content: str, rules: list[tuple[str, str]], source_label: str) -> str:
    for pattern, replacement in rules:
        content, n = re.subn(pattern, replacement, content)
        if n == 0:
            raise ValueError(f"Metadata sync rule failed to match in {source_label}: {pattern}")
    return content


def update_architecture_tree(content: str, m: dict) -> str:
    """Synchronize ASCII directory-tree comments in docs/ARCHITECTURE.md (where HTML comments would render literally)."""
    t = format_meta_tokens(m)
    rules = [
        (
            r"rov-data-guardian/       # Data integrity: \d+ heroes, [0-9,]+ matches",
            f"rov-data-guardian/       # Data integrity: {t['total_heroes']} heroes, {t['total_matches']} matches",
        ),
        (
            r"matches_training\.json        # Curated training set: [0-9,]+ games \(2025–2026 only, 2024 excluded, [0-9.]+% true order\)",
            f"matches_training.json        # Curated training set: {t['training_matches']} games (2025–2026 only, 2024 excluded, {t['true_order_pct']} true order)",
        ),
        (
            r"matches_draft_full\.json      # Full historical archive: [0-9,]+ pro tournament draft games",
            f"matches_draft_full.json      # Full historical archive: {t['total_matches']} pro tournament draft games",
        ),
        (
            r"true_pick_order\.json         # [0-9,]+ screenshot-verified chronological pick orders",
            f"true_pick_order.json         # {t['tpo_games']} screenshot-verified chronological pick orders",
        ),
        (
            r"synergy_matrix\.csv           # Pairwise ally synergy matrix \([0-9,]+ pairs\)",
            f"synergy_matrix.csv           # Pairwise ally synergy matrix ({t['synergy_pairs']} pairs)",
        ),
        (
            r"counter_matrix\.csv           # Pairwise enemy counter matrix \([0-9,]+ pairs\)",
            f"counter_matrix.csv           # Pairwise enemy counter matrix ({t['counter_pairs']} pairs)",
        ),
        (
            r"hero_patch_history\.json      # \d+ historical balance adjustments across \d+ heroes",
            f"hero_patch_history.json      # {t['patch_changes']} historical balance adjustments across {t['patch_heroes']} heroes",
        ),
        (
            r"hero_skills_full\.json        # \d+ structured hero skills",
            f"hero_skills_full.json        # {t['total_skills']} structured hero skills",
        ),
        (
            r"arcana\.json                  # \d+ Tier-III Arcana runes",
            f"arcana.json                  # {t['arcana_tier3']} Tier-III Arcana runes",
        ),
        (
            r"test_data_integrity\.py       # Verifies \d+ heroes, skills, [0-9,]+ match mappings",
            f"test_data_integrity.py       # Verifies {t['total_heroes']} heroes, skills, {t['total_matches']} match mappings",
        ),
    ]
    return _apply_strict_rules(content, rules, "docs/ARCHITECTURE.md")


def update_query_meta_intel_py(content: str, m: dict) -> str:
    """Synchronize query_meta_intel.py docstring match count."""
    tot_m = f"{m['total_matches']:,}"
    return _apply_strict_rules(
        content,
        [(r"across [0-9,]+ professional games", f"across {tot_m} professional games")],
        "query_meta_intel.py",
    )


def _skills_in_sync() -> bool:
    if not AGENTS_SKILLS_DIR.exists():
        return True
    if not CLAUDE_SKILLS_DIR.exists():
        return False
    src_files = _collect_skill_files(AGENTS_SKILLS_DIR)
    dst_files = _collect_skill_files(CLAUDE_SKILLS_DIR)
    if set(src_files) != set(dst_files):
        return False
    return all(src_files[rel].read_bytes() == dst_files[rel].read_bytes() for rel in src_files)


def mirror_skills_to_claude() -> None:
    """Mirror .agents/skills/ 1-to-1 to .claude/skills/ via scripts/sync_skills.py."""
    if AGENTS_SKILLS_DIR.exists():
        _sync_skills_dir(AGENTS_SKILLS_DIR, CLAUDE_SKILLS_DIR)


def _json_metrics_match(path: Path, new_obj: dict) -> bool:
    if not path.exists():
        return False
    try:
        old_obj = json.loads(path.read_text(encoding="utf-8"))
        old_cmp = dict(old_obj)
        new_cmp = dict(new_obj)
        old_cmp.pop("updated_at", None)
        new_cmp.pop("updated_at", None)
        return old_cmp == new_cmp
    except Exception:  # noqa: BLE001
        return False


def sync_metadata(check: bool = False, quiet: bool = False) -> dict:
    """Core synchronization entry point."""
    metrics = collect_dataset_metrics()
    tokens = format_meta_tokens(metrics)

    metadata_json_path = DATA_DIR / "dataset_metadata.json"
    frontend_meta_path = FRONTEND_PUBLIC_DIR / "dataset_metadata.json"

    marker_targets = [
        REPO_ROOT / "AGENTS.md",
        REPO_ROOT / "README.md",
        REPO_ROOT / "docs" / "COMPETITORS.md",
        AGENTS_SKILLS_DIR / "rov-data-guardian" / "SKILL.md",
        AGENTS_SKILLS_DIR / "draft-screenshot-reader" / "SKILL.md",
        AGENTS_SKILLS_DIR / "moba-meta-intel" / "SKILL.md",
        AGENTS_SKILLS_DIR / "rov-draft-serving" / "SKILL.md",
        REPO_ROOT / ".wikiskill" / "wiki" / "system_architecture_and_data.md",
        REPO_ROOT / ".wikiskill" / "wiki" / "draft_invariants_and_pitfalls.md",
    ]
    code_targets = [
        (REPO_ROOT / "docs" / "ARCHITECTURE.md", update_architecture_tree),
        (AGENTS_SKILLS_DIR / "moba-meta-intel" / "scripts" / "query_meta_intel.py", update_query_meta_intel_py),
    ]

    file_targets = [
        *(
            (path, lambda content, _m, p=path: replace_meta_markers(content, tokens, str(p.relative_to(REPO_ROOT))))
            for path in marker_targets
        ),
        *code_targets,
    ]

    has_diff = False
    new_json_str = json.dumps(metrics, indent=2, ensure_ascii=False) + "\n"
    new_obj = json.loads(new_json_str)

    backend_meta_ok = _json_metrics_match(metadata_json_path, new_obj)
    frontend_meta_ok = (not FRONTEND_PUBLIC_DIR.exists()) or (
        frontend_meta_path.exists()
        and _json_metrics_match(frontend_meta_path, new_obj)
        and metadata_json_path.exists()
        and frontend_meta_path.read_text(encoding="utf-8") == metadata_json_path.read_text(encoding="utf-8")
    )
    if not backend_meta_ok:
        has_diff = True
        if not quiet:
            print(f"[DIFF] {metadata_json_path.relative_to(REPO_ROOT)} is out of sync")
    if not frontend_meta_ok:
        has_diff = True
        if not quiet:
            print(f"[DIFF] {frontend_meta_path.relative_to(REPO_ROOT)} is out of sync")

    rendered: list[tuple[Path, str, str]] = []
    for target_path, update_func in file_targets:
        if not target_path.exists():
            continue
        old_content = target_path.read_text(encoding="utf-8")
        new_content = update_func(old_content, metrics)
        rendered.append((target_path, old_content, new_content))
        if old_content != new_content:
            has_diff = True
            if not quiet:
                print(f"[DIFF] {target_path.relative_to(REPO_ROOT)} is out of sync")

    if not _skills_in_sync():
        has_diff = True
        if not quiet:
            print("[DIFF] .claude/skills/ is out of sync with .agents/skills/")

    if check:
        if has_diff:
            if not quiet:
                print("[FAIL] Metadata or documentation files are stale. Run 'python scripts/sync_metadata.py'")
            sys.exit(1)
        if not quiet:
            print("[OK] All dataset metadata and documentation files are 100% synchronized.")
        return metrics

    if not backend_meta_ok:
        metadata_json_path.write_text(new_json_str, encoding="utf-8")
        if FRONTEND_PUBLIC_DIR.exists():
            frontend_meta_path.write_text(new_json_str, encoding="utf-8")
    elif not frontend_meta_ok and FRONTEND_PUBLIC_DIR.exists():
        frontend_meta_path.write_text(metadata_json_path.read_text(encoding="utf-8"), encoding="utf-8")

    for target_path, old_content, new_content in rendered:
        if old_content != new_content:
            target_path.write_text(new_content, encoding="utf-8")
            if not quiet:
                print(f"[SYNC] Updated {target_path.relative_to(REPO_ROOT)}")

    mirror_skills_to_claude()
    if not quiet:
        print(
            f"[OK] Dataset metadata synchronized: {metrics['total_matches']:,} matches, "
            f"{metrics['total_heroes']} heroes, {metrics['training_matches']:,} training ({metrics['true_order_pct']}%)"
        )

    return metrics


def rebuild_derived() -> None:
    """Delegate `--rebuild-derived` to scripts/refresh_draft_artifacts.py (including mechanical matchups)."""
    from scripts.refresh_draft_artifacts import run_refresh

    run_refresh(with_matchups=True)


def main() -> None:
    parser = argparse.ArgumentParser(description="Synchronize dataset metadata and documentation")
    parser.add_argument(
        "--check",
        action="store_true",
        help="Check whether documentation and metadata are up to date without modifying files",
    )
    parser.add_argument(
        "--rebuild-derived",
        action="store_true",
        help="Rebuild training dataset, stats, macro/matchup tables, Excel exports, data/pro_*.csv, metadata, and audit",
    )
    parser.add_argument("--quiet", action="store_true", help="Suppress console output")
    args = parser.parse_args()

    if args.rebuild_derived:
        rebuild_derived()
        return

    sync_metadata(check=args.check, quiet=args.quiet)


if __name__ == "__main__":
    main()
