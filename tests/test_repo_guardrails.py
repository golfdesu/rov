"""Owner rules from AGENTS.md that used to live only in prose, enforced as tests."""

import json
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

# History is written once and never rewritten, so it is not held to rules added later.
HISTORY_PREFIXES = ("docs/changelog/", "docs/releases/", "docs/archive/", ".wikiskill/traces/", "archive/")

# Periods written before the English-only rule; frozen so the count can only go down.
LEGACY_THAI_MARKDOWN = {"docs/changelog/2026-10-11.md", "docs/changelog/2026-10-25.md", "docs/changelog/2026-11-08.md"}

THAI = re.compile(r"[฀-๿]")
QUOTED = re.compile(r"`[^`\n]*`|\"[^\"\n]*\"|“[^”\n]*”|'[^'\n]*'")
RETIRED_TIER_LABEL = re.compile(r"\bteam pro\b", re.IGNORECASE)


def _tracked(*patterns: str) -> list[str]:
    out = subprocess.run(
        ["git", "ls-files", "--", *patterns], cwd=ROOT, capture_output=True, text=True, encoding="utf-8", check=True
    )
    return [line for line in out.stdout.splitlines() if line]


def test_business_tier_uses_current_display_name():
    files = [
        f
        for f in _tracked("*.ts", "*.tsx", "*.py", "*.md", "*.json", "*.html")
        if not f.startswith(HISTORY_PREFIXES) and f != "AGENTS.md" and "/public/" not in f
    ]
    hits = []
    for rel in files:
        path = ROOT / rel
        if not path.is_file():
            continue
        for lineno, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
            if RETIRED_TIER_LABEL.search(line):
                hits.append(f"{rel}:{lineno}: {line.strip()[:120]}")
    assert not hits, (
        "Use 'Business' for the paid team tier in UI, docs, and replies "
        "(the enum value is `business`).\n" + "\n".join(hits)
    )


def test_markdown_is_english_except_quoted_ui_labels():
    hits = []
    for rel in _tracked("*.md"):
        if rel in LEGACY_THAI_MARKDOWN:
            continue
        path = ROOT / rel
        if not path.is_file():
            continue
        for lineno, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
            if THAI.search(QUOTED.sub("", line)):
                hits.append(f"{rel}:{lineno}: {line.strip()[:120]}")
    assert not hits, (
        "Markdown docs must be in English. Thai is allowed only for exact UI labels inside quotes or backticks, "
        'e.g. the "สถิติขั้นสูง" switch.\n' + "\n".join(hits)
    )


def test_legacy_thai_markdown_list_only_shrinks():
    for rel in LEGACY_THAI_MARKDOWN:
        text = (ROOT / rel).read_text(encoding="utf-8")
        assert THAI.search(QUOTED.sub("", text)), f"{rel} is clean now; remove it from LEGACY_THAI_MARKDOWN."


def test_vod_analytics_stays_denied_to_agents():
    settings = json.loads((ROOT / ".claude" / "settings.json").read_text(encoding="utf-8"))
    deny = set(settings.get("permissions", {}).get("deny", []))
    assert {"Read(**/data/vod_analytics/**)", "Edit(**/data/vod_analytics/**)"} <= deny, (
        "data/vod_analytics/ is off-limits to agents unless the owner asks in the current session; "
        "keep the deny rules in .claude/settings.json."
    )


def test_local_only_files_are_gitignored():
    for rel in ("data/hero_meta_builds.json", "data/rov_app.db.bak-20261124"):
        result = subprocess.run(["git", "check-ignore", "-q", rel], cwd=ROOT)
        assert result.returncode == 0, f"{rel} holds local owner data and must stay out of git (.gitignore)."


def test_source_file_line_budgets():
    """New files stay under 1,500 lines; the listed legacy files may not grow silently.

    When a change genuinely needs a listed file to grow, raise its number here in the same commit
    and say why in the commit message, or split the file. Never compress or relocate code just to
    stay under a limit. Data files (generated API types, the English message dictionary) are exempt.
    """
    default_limit = 1500
    existing_limits = {}
    exempt = {"src/frontend/src/api/generated.ts", "src/frontend/src/i18n/englishMessages.ts"}
    result = subprocess.run(
        ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "src/", "server/"],
        cwd=ROOT,
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=True,
    )
    failures = []
    for rel in sorted(set(result.stdout.split("\0"))):
        path = ROOT / rel
        if (
            path.suffix not in {".py", ".rs", ".ts", ".tsx", ".css", ".js", ".jsx", ".mjs"}
            or rel.startswith("src/frontend/public/")
            or rel in exempt
            or not path.is_file()
        ):
            continue
        line_count = len(path.read_text(encoding="utf-8").splitlines())
        limit = existing_limits.get(rel, default_limit)
        if line_count > limit:
            failures.append(f"{rel}: {line_count} lines (limit {limit})")
    assert not failures, (
        "Split the file, or raise its limit in this commit with a reason (never compress code to fit):\n"
        + "\n".join(failures)
    )


PY_FILE_REF = re.compile(r"(?:[\w.-]+/)*[\w-]+\.py\b")


def test_rust_comments_name_only_python_files_that_exist():
    # The Python backend is gone; a comment that points at one of its files sends readers nowhere.
    python_files = _tracked("*.py")
    stale = []
    for rel in _tracked("server/*.rs"):
        path = ROOT / rel
        if not path.is_file():
            continue
        for lineno, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
            comment = line.find("//")
            if comment < 0:
                continue
            for ref in PY_FILE_REF.findall(line[comment:]):
                if not any(f == ref or f.endswith("/" + ref) for f in python_files):
                    stale.append(f"{rel}:{lineno}: {ref}")
    assert not stale, "Rust comments name Python files that no longer exist:\n" + "\n".join(stale)
