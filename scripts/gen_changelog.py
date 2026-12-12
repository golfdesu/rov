"""Read the newest changelog entries, or add one in the right period file and Bangkok date group.

    python scripts/gen_changelog.py latest            # the three newest entries (AGENTS.md rule 9)
    python scripts/gen_changelog.py add --title "Short Title" --agent "Claude Code / model-id" <<'END'
    Done:
    - What changed and why.
    Checks:
    - What was verified.
    Notes:
    - Open issues (optional).
    END

`Files:` is optional: without it the entry lists the files git reports as changed. The script starts a new
14-day period file and updates the CHANGELOG.md index when the date needs one.
"""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BANGKOK = timezone(timedelta(hours=7))
ANCHOR = date(2026, 12, 6)
PERIOD_DAYS = 14
ENTRY_START = re.compile(r"(?m)^(?=## 📅 )")
HEADINGS = {
    "done": "### ✅ Completed Work",
    "files": "### 📁 Modified Files",
    "checks": "### 🧪 Verification",
    "notes": "### ⚠️ Open Issues / Important Notes",
}


def _read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def _write(path: Path, text: str) -> None:
    path.write_text(text, encoding="utf-8", newline="\n")


def period_start(day: date) -> date:
    return ANCHOR + timedelta(days=(day - ANCHOR).days // PERIOD_DAYS * PERIOD_DAYS)


def latest_entries(root: Path, count: int) -> list[str]:
    entries: list[str] = []
    for path in sorted((root / "docs" / "changelog").glob("????-??-??.md"), reverse=True):
        # Drop the next date group's anchor, which sits between two entries.
        found = [re.sub(r'\n<a name="[^"]+"></a>\s*$', "\n", e) for e in ENTRY_START.split(_read(path))[1:]]
        entries += [e.strip() for e in found]
        if len(entries) >= count:
            break
    return entries[:count]


def parse_body(body: str) -> dict[str, str]:
    sections: dict[str, list[str]] = {}
    current = None
    for line in body.strip().splitlines():
        label = line.strip().rstrip(":").lower()
        if line.rstrip().endswith(":") and label in HEADINGS and not line.startswith((" ", "-")):
            current = sections.setdefault(label, [])
        elif current is None:
            raise ValueError("the body must start with a 'Done:' line")
        else:
            current.append(line.rstrip())
    parsed = {name: "\n".join(lines).strip() for name, lines in sections.items()}
    for required in ("done", "checks"):
        if not parsed.get(required):
            raise ValueError(f"the body needs a non-empty '{required.capitalize()}:' section")
    return parsed


def changed_files(root: Path) -> str:
    out = subprocess.run(
        ["git", "-c", "core.quotepath=false", "status", "--porcelain", "--untracked-files=all"],
        cwd=root,
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=True,
    ).stdout
    paths = [line[3:].split(" -> ")[-1].strip('"') for line in out.splitlines()]
    kept = sorted(p for p in paths if not p.startswith((".claude/skills/", "docs/changelog/")))
    return "\n".join(f"- `{p}`" for p in kept) or "- None"


def _start_period(root: Path, start: date) -> Path:
    """Create the period file and make it the index's latest period."""
    end = start + timedelta(days=PERIOD_DAYS - 1)
    path = root / "docs" / "changelog" / f"{start}.md"
    _write(path, f"# Changelog | {start} to {end}\n\n[Changelog index](../../CHANGELOG.md)\n\n## Dates\n\n")
    index = root / "CHANGELOG.md"
    text = _read(index)
    link = re.search(r"\*\*Latest period:\*\* (\[.+?\]\(.+?\))", text)
    table = "| Period |\n| --- |\n"
    if link is None or table not in text:
        raise ValueError("CHANGELOG.md has no 'Latest period' link or period table")
    text = text.replace(table, f"{table}| {link[1]} |\n", 1)
    text = text.replace(link[0], f"**Latest period:** [{start} to {end}](docs/changelog/{start}.md)", 1)
    _write(index, text)
    return path


def add_entry(root: Path, day: date, title: str, agent: str, body: str, time: str = "") -> Path:
    sections = parse_body(body)
    if not sections.get("files"):
        sections["files"] = changed_files(root)
    blocks = "\n\n".join(f"{HEADINGS[name]}\n{sections[name]}" for name in HEADINGS if sections.get(name))
    stamp = f"{day} {time}".strip()
    entry = f"## 📅 {stamp} (UTC+7) — {title}\n**Agent:** {agent}\n\n{blocks}\n"

    start = period_start(day)
    path = root / "docs" / "changelog" / f"{start}.md"
    if not path.exists():
        path = _start_period(root, start)
    text = _read(path)
    anchor = f'<a name="day-{day}"></a>\n'
    if anchor in text:
        text = text.replace(anchor, f"{anchor}\n{entry}", 1)
    else:
        newer = [m for m in re.finditer(r"(?m)^- \[(\d{4}-\d\d-\d\d)\]\(#day-.+\)\n", text) if m[1] > str(day)]
        if newer:
            raise ValueError(f"{path.name} already has entries after {day}; add this older entry by hand")
        head, dates = text.split("## Dates\n\n", 1)
        listed = re.match(r"(?:- \[.+\n)*", dates)
        links = listed[0] if listed else ""
        rest = dates[len(links) :].lstrip("\n")
        text = f"{head}## Dates\n\n- [{day}](#day-{day})\n{links}\n{anchor}\n{entry}" + (f"\n{rest}" if rest else "")
    _write(path, text)
    return path


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    latest = commands.add_parser("latest", help="print the newest entries")
    latest.add_argument("-n", type=int, default=3)
    add = commands.add_parser("add", help="add an entry; the body comes from stdin")
    add.add_argument("--title", required=True)
    add.add_argument("--agent", required=True, help="for example 'Claude Code / model-id'")
    add.add_argument("--date", type=date.fromisoformat, default=datetime.now(BANGKOK).date())
    add.add_argument("--time", default="", help="optional HH:MM, Bangkok time")
    args = parser.parse_args(argv)
    sys.stdout.reconfigure(encoding="utf-8")
    if args.command == "latest":
        print("\n\n".join(latest_entries(ROOT, args.n)))
        return 0
    try:
        body = sys.stdin.buffer.read().decode("utf-8")
        path = add_entry(ROOT, args.date, args.title, args.agent, body, args.time)
    except ValueError as error:
        print(f"gen_changelog: {error}")
        return 1
    print(f"added to {path.relative_to(ROOT).as_posix()}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
