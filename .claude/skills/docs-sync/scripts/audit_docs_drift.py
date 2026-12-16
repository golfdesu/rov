"""Find stale agent docs, skills and wiki pages: dead paths and links, old pre-restructure paths, mentions of the
removed Python backend (src/backend, now the Rust workspace in server/),
dataset counts that disagree with data/dataset_metadata.json, skills missing from the registries,
and npm scripts that do not exist.

Exit code 1 when an error is found (warnings too with --strict). Lines containing the marker
`docs-sync: ignore` (for example inside an HTML comment) are skipped by the text checks.
"""

from __future__ import annotations

import argparse
import ast
import io
import json
import os
import re
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parents[4]
SKILLS_DIR = ROOT / ".agents" / "skills"
ARCH_MAP = "docs/ARCHITECTURE_MAP.md"
IGNORE_MARKER = "docs-sync: ignore"

# History and mirrors are not living docs: they record what was true at the time.
EXCLUDED_PREFIXES = (
    ".claude/",
    "docs/changelog/",
    "docs/releases/",
    "docs/archive/",
    ".wikiskill/traces/",
    "archive/",
    "data/",
)
EXCLUDED_FILES = {"CHANGELOG.md"}
# Paths a skill registry must name.
SKILL_REGISTRIES = ("AGENTS.md", "README.md", ARCH_MAP)
# Folders whose tracked files should appear in the architecture map.
# `:(glob)` makes `*` stop at `/`, so scripts/archive/ (summarized as one entry) is not expanded.
MAPPED_GLOBS = tuple(
    f":(glob){p}"
    for p in ("server/**/*.rs", "src/ml/*.py", "src/shared/*.py", "tests/*.py", "scripts/*.py", "models/*")
)


@dataclass(frozen=True)
class Finding:
    level: str  # "error" | "warn"
    path: str
    line: int
    message: str

    def __str__(self) -> str:
        where = f"{self.path}:{self.line}" if self.line else self.path
        return f"[{self.level.upper()}] {where} - {self.message}"


@dataclass(frozen=True)
class Context:
    root: Path
    ml_modules: frozenset[str]
    npm_scripts: frozenset[str]
    total_matches: int
    training_matches: int
    sparse_count: int


def _git_files(root: Path, *patterns: str) -> list[str]:
    out = subprocess.run(
        ["git", "ls-files", *patterns], cwd=root, capture_output=True, text=True, encoding="utf-8", check=True
    ).stdout
    return [line for line in out.splitlines() if line and (root / line).exists()]


def living_markdown(root: Path) -> list[str]:
    return [
        p
        for p in _git_files(root, "*.md")
        if p not in EXCLUDED_FILES and not p.startswith(EXCLUDED_PREFIXES) and "node_modules/" not in p
    ]


def _sparse_count(root: Path) -> int:
    tree = ast.parse((root / "scripts" / "deploy_prod.py").read_text(encoding="utf-8"))
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(getattr(t, "id", "") == "SPARSE_PATHS" for t in node.targets):
            return len(ast.literal_eval(node.value))
    raise RuntimeError("SPARSE_PATHS not found in scripts/deploy_prod.py")


def build_context(root: Path = ROOT) -> Context:
    meta = json.loads((root / "data" / "dataset_metadata.json").read_text(encoding="utf-8"))
    pkg = json.loads((root / "src" / "frontend" / "package.json").read_text(encoding="utf-8"))
    ml = {Path(p).stem for p in _git_files(root, "src/ml/*.py")}
    return Context(
        root=root,
        ml_modules=frozenset(ml - {"__init__"}),
        npm_scripts=frozenset(pkg.get("scripts", {})),
        total_matches=int(meta["total_matches"]),
        training_matches=int(meta["training_matches"]),
        sparse_count=_sparse_count(root),
    )


# ---------------------------------------------------------------------------
# Text checks (pure: they take the file's text, so tests can feed planted mistakes)
# ---------------------------------------------------------------------------

_ARCHIVE_COUNT = re.compile(
    r"\b(4,\d{3})(?:-match|\s+(?:complete\s+|professional\s+|pro\s+)?(?:tournament\s+)?(?:draft\s+)?"
    r"(?:games|matches|match mappings|match records)\b)",
    re.IGNORECASE,
)
_TRAINING_COUNT = re.compile(
    r"\b([1-9],\d{3})\s+(?:training games|games strictly from|Games \(2025)|Curated training set: ([1-9],\d{3}) games",
    re.IGNORECASE,
)
_SPARSE_COUNT = re.compile(r"`?\b(\d{2})`?(?:-path|\s+(?:sparse-checkout\s+)?paths?\b)", re.IGNORECASE)
_NPM_RUN = re.compile(r"npm\s+(?:--prefix\s+\S+\s+)?run\s+([\w:.-]+)")
_PREFIX_FRONTEND = re.compile(r"--prefix\s+frontend\b")
_OLD_FRONTEND = re.compile(r"(?<![\w/.-])frontend/(src|dist|public|scripts|package\.json)\b")
# The Python backend (FastAPI) was replaced by the Rust workspace in server/.
_REMOVED_BACKEND = re.compile(r"(?<![\w/.-])src[/.]backend\b|\buvicorn\b|\brequirements-prod\.txt\b")
_MD_LINK = re.compile(r"\]\(([^)\s]+)\)")


def _old_module_pattern(ctx: Context) -> re.Pattern[str]:
    names = "|".join(sorted(map(re.escape, ctx.ml_modules)))
    # `src/train_sota_model.py` or the module form `src.train_sota_model`.
    return re.compile(rf"(?<![\w/.-])(?:src/({names})\.py\b|src\.({names})\b)")


def check_text(rel: str, text: str, ctx: Context) -> list[Finding]:
    findings: list[Finding] = []
    old_module = _old_module_pattern(ctx)
    in_fence = False
    cd_frontend_line = 0
    for no, line in enumerate(text.splitlines(), 1):
        if line.lstrip().startswith("```"):
            in_fence = not in_fence
            cd_frontend_line = 0
        if IGNORE_MARKER in line:
            continue

        m = old_module.search(line)
        if m:
            name = next(g for g in m.groups() if g)
            findings.append(Finding("error", rel, no, f"pre-restructure path `{m.group(0)}`: use src/ml/{name}"))
        m = _REMOVED_BACKEND.search(line)
        if m:
            findings.append(
                Finding(
                    "error",
                    rel,
                    no,
                    f"`{m.group(0)}` belongs to the removed Python backend: the server is the Rust workspace in "
                    "server/ (rov-server, rov-core, rov-db, rov-cli; see docs/ARCHITECTURE_MAP.md)",
                )
            )
        if _PREFIX_FRONTEND.search(line):
            findings.append(
                Finding("error", rel, no, "`--prefix frontend` no longer exists: use `--prefix src/frontend`")
            )
        m = _OLD_FRONTEND.search(line)
        if m and not rel.startswith("src/frontend/"):
            findings.append(Finding("error", rel, no, f"old path `{m.group(0)}`: prefix it with src/"))

        # `cd src/frontend ... cd ..` leaves the shell in src/, not the repository root the next command expects.
        if re.search(r"\bcd src/frontend\b", line):
            cd_frontend_line = no
            if re.search(r"&&\s*cd \.\.(?!/)\s*(?:&&|#|$)", line):
                findings.append(
                    Finding("error", rel, no, "`cd ..` after `cd src/frontend` lands in src/: use `cd ../..`")
                )
                cd_frontend_line = 0
        elif in_fence and cd_frontend_line and re.fullmatch(r"\s*cd \.\.\s*", line):
            findings.append(Finding("error", rel, no, "`cd ..` after `cd src/frontend` lands in src/: use `cd ../..`"))
            cd_frontend_line = 0

        for m in _ARCHIVE_COUNT.finditer(line):
            value = int(m.group(1).replace(",", ""))
            if value != ctx.total_matches:
                findings.append(
                    Finding("error", rel, no, f"archive count {m.group(1)} != dataset_metadata {ctx.total_matches:,}")
                )
        for m in _TRAINING_COUNT.finditer(line):
            raw = m.group(1) or m.group(2)
            if int(raw.replace(",", "")) != ctx.training_matches:
                findings.append(
                    Finding("error", rel, no, f"training count {raw} != dataset_metadata {ctx.training_matches:,}")
                )
        if "sparse" in line.lower():
            for m in _SPARSE_COUNT.finditer(line):
                if int(m.group(1)) != ctx.sparse_count:
                    findings.append(
                        Finding(
                            "error",
                            rel,
                            no,
                            f"sparse-checkout count {m.group(1)} != {ctx.sparse_count} in scripts/deploy_prod.py "
                            f"(add `{IGNORE_MARKER}` if the line is deliberately historical)",
                        )
                    )
        for m in _NPM_RUN.finditer(line):
            if m.group(1) not in ctx.npm_scripts:
                findings.append(Finding("error", rel, no, f"`npm run {m.group(1)}` is not a script in package.json"))
    return findings


def check_links(rel: str, text: str, root: Path) -> list[Finding]:
    findings: list[Finding] = []
    root_prefix = "file:///" + root.as_posix().lstrip("/") + "/"
    base = (root / rel).parent
    for no, line in enumerate(text.splitlines(), 1):
        if IGNORE_MARKER in line:
            continue
        for m in _MD_LINK.finditer(line):
            target = m.group(1)
            if target.startswith(("http://", "https://", "mailto:", "#")):
                continue
            target = unquote(target.split("#", 1)[0])
            if not target:
                continue
            if target.lower().startswith("file:///"):
                if not target.lower().startswith(root_prefix.lower()):
                    findings.append(Finding("error", rel, no, f"file link outside the repo: {target}"))
                    continue
                path = root / target[len(root_prefix) :]
            else:
                path = base / target
            if not path.exists():
                findings.append(Finding("error", rel, no, f"broken link: {m.group(1)}"))
    return findings


# Docs that list code locations as bare backticked repo-root paths instead of links.
PATH_FIRST_DOCS = ("docs/FEATURE_MAP.md",)
_CODE_PATH = re.compile(r"`((?:src|server|tests|scripts|docs|data|configs|models|deploy|\.agents)/[^`\s*]+)`")


def check_code_paths(rel: str, text: str, root: Path) -> list[Finding]:
    """In path-first docs, every backticked repo-root path must exist (they replace markdown links there)."""
    if rel not in PATH_FIRST_DOCS:
        return []
    findings: list[Finding] = []
    for no, line in enumerate(text.splitlines(), 1):
        if IGNORE_MARKER in line:
            continue
        for m in _CODE_PATH.finditer(line):
            if not (root / m.group(1).rstrip("/")).exists():
                findings.append(Finding("error", rel, no, f"missing path: {m.group(1)}"))
    return findings


# ---------------------------------------------------------------------------
# Repository checks
# ---------------------------------------------------------------------------


def _map_tree_lines(text: str) -> list[tuple[int, str, str]]:
    """Yield (line_no, path, comment) for each entry in the map's ```text tree."""
    out: list[tuple[int, str, str]] = []
    stack: list[str] = []
    in_tree = False
    for no, line in enumerate(text.splitlines(), 1):
        if line.startswith("```text"):
            in_tree, stack = True, []
            continue
        if in_tree and line.startswith("```"):
            in_tree = False
            continue
        if not in_tree:
            continue
        m = re.match(r"^((?:│   |    )*)(?:├── |└── )(\S+)(.*)$", line)
        if not m:
            continue
        depth = len(m.group(1)) // 4
        stack = [*stack[:depth], m.group(2).rstrip("/")]
        out.append((no, "/".join(stack), m.group(3)))
    return out


def check_architecture_map(ctx: Context) -> list[Finding]:
    findings: list[Finding] = []
    text = (ctx.root / ARCH_MAP).read_text(encoding="utf-8")
    for no, path, comment in _map_tree_lines(text):
        name = path.rsplit("/", 1)[-1]
        if any(ch in name for ch in "*,<") or name in {"...", "ROV"}:
            continue
        rel = path.split("/", 1)[1] if path.startswith("ROV/") else path
        lowered = comment.lower()
        if "not committed" in lowered or "gitignored" in lowered:
            continue
        if not (ctx.root / rel).exists():
            findings.append(Finding("error", ARCH_MAP, no, f"listed path does not exist: {rel}"))

    for pattern in MAPPED_GLOBS:
        for rel in _git_files(ctx.root, pattern):
            name = Path(rel).name
            if name == "__init__.py" or name in text:
                continue
            findings.append(Finding("warn", ARCH_MAP, 0, f"tracked file not in the map: {rel}"))
    return findings


def check_skill_registry(ctx: Context) -> list[Finding]:
    findings: list[Finding] = []
    skills = sorted(p.parent.name for p in SKILLS_DIR.glob("*/SKILL.md"))
    for registry in SKILL_REGISTRIES:
        text = (ctx.root / registry).read_text(encoding="utf-8")
        for skill in skills:
            if skill not in text:
                findings.append(Finding("error", registry, 0, f"skill `{skill}` is not listed"))
    agents = (ctx.root / "AGENTS.md").read_text(encoding="utf-8")
    for no, line in enumerate(agents.splitlines(), 1):
        m = re.search(r"\b(\d+) skills\b", line) if ".agents/skills" in line else None
        if m and int(m.group(1)) != len(skills):
            findings.append(Finding("error", "AGENTS.md", no, f"says {m.group(1)} skills, found {len(skills)}"))
    for skill in skills:
        body = (SKILLS_DIR / skill / "SKILL.md").read_text(encoding="utf-8")
        if not re.search(r"\*\*Related Skills\*\*|^#+\s*(?:\d+\.\s*)?Related Skills\b", body, re.MULTILINE):
            findings.append(
                Finding("error", f".agents/skills/{skill}/SKILL.md", 0, "missing the closing **Related Skills** line")
            )
    mirror = ctx.root / ".claude" / "skills"
    for skill in skills:
        a, b = SKILLS_DIR / skill / "SKILL.md", mirror / skill / "SKILL.md"
        if not b.exists() or a.read_bytes().replace(b"\r\n", b"\n") != b.read_bytes().replace(b"\r\n", b"\n"):
            findings.append(
                Finding(
                    "error",
                    f".claude/skills/{skill}/SKILL.md",
                    0,
                    "mirror is stale: run python scripts/sync_skills.py",
                )
            )
    return findings


def run_subchecks(root: Path) -> list[Finding]:
    findings: list[Finding] = []
    env = {**os.environ, "PYTHONIOENCODING": "utf-8"}
    for label, cmd in (
        ("sync_metadata --check", [sys.executable, "scripts/sync_metadata.py", "--check"]),
        ("wikiskill preflight", [sys.executable, ".wikiskill/skills/scripts/preflight_check.py"]),
    ):
        proc = subprocess.run(
            cmd, cwd=root, env=env, capture_output=True, text=True, encoding="utf-8", errors="replace"
        )
        if proc.returncode != 0:
            tail = " | ".join((proc.stdout + proc.stderr).strip().splitlines()[-3:])
            findings.append(Finding("error", cmd[1], 0, f"{label} failed: {tail}"))
    return findings


def collect_findings(root: Path = ROOT, subchecks: bool = True) -> list[Finding]:
    ctx = build_context(root)
    findings: list[Finding] = []
    for rel in living_markdown(root):
        text = (root / rel).read_text(encoding="utf-8")
        findings += check_text(rel, text, ctx)
        findings += check_links(rel, text, root)
        findings += check_code_paths(rel, text, root)
    findings += check_architecture_map(ctx)
    findings += check_skill_registry(ctx)
    if subchecks:
        findings += run_subchecks(root)
    return findings


def main() -> int:
    if isinstance(sys.stdout, io.TextIOWrapper):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--strict", action="store_true", help="Fail on warnings too")
    parser.add_argument("--no-subchecks", action="store_true", help="Skip sync_metadata and wikiskill preflight")
    args = parser.parse_args()

    findings = collect_findings(subchecks=not args.no_subchecks)
    errors = [f for f in findings if f.level == "error"]
    warns = [f for f in findings if f.level == "warn"]
    for f in errors + warns:
        print(f)
    failing = errors + (warns if args.strict else [])
    if failing:
        print(f"[FAIL] {len(errors)} error(s), {len(warns)} warning(s).")
        return 1
    print(f"[PASS] Docs in sync ({len(warns)} warning(s)).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
