"""List the symbols of a source file with line ranges, or print one symbol, so nobody has to read the whole file.

    python scripts/outline.py src/backend/billing.py                        # names and line ranges
    python scripts/outline.py src/backend/billing.py -s checkout_session    # source of that symbol
    python scripts/outline.py src/frontend/src/hooks/useDraft.ts -s undo

Python files use the real syntax tree. TypeScript uses indentation (top level plus one level inside hooks and
components), and Markdown lists headings.
"""

from __future__ import annotations

import argparse
import ast
import re
import sys
from pathlib import Path
from typing import NamedTuple


class Symbol(NamedTuple):
    name: str
    kind: str
    start: int
    end: int
    depth: int


TS_DECLARATION = re.compile(
    r"^(?P<indent>(?: {2})?)(?:export )?(?:default )?(?:declare )?(?:abstract )?(?:async )?"
    r"(?P<kind>function|class|interface|type|enum|const|let)\*? (?P<name>\w+|[\[{][^=]*[\]}])"
)
TS_EFFECT = re.compile(r"^(?P<indent>(?: {2})?)(?P<name>use\w*Effect)\(")
# One level down, only functions and hook results are worth listing; plain locals are noise.
TS_NESTED_VALUE = re.compile(r"= (?:async )?(?:\(|function\b|\w+ =>|use(?:Callback|Memo|Reducer)\b|lazy\()")


def python_symbols(text: str) -> list[Symbol]:
    found: list[Symbol] = []

    def visit(body: list[ast.stmt], depth: int) -> None:
        for node in body:
            if isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef):
                start = min([node.lineno, *(d.lineno for d in node.decorator_list)])
                kind = "class" if isinstance(node, ast.ClassDef) else "def"
                found.append(Symbol(node.name, kind, start, node.end_lineno or node.lineno, depth))
                if isinstance(node, ast.ClassDef):
                    visit(node.body, depth + 1)
            elif depth == 0 and isinstance(node, ast.Assign | ast.AnnAssign):
                targets = node.targets if isinstance(node, ast.Assign) else [node.target]
                found.extend(
                    Symbol(t.id, "var", node.lineno, node.end_lineno or node.lineno, 0)
                    for t in targets
                    if isinstance(t, ast.Name)
                )

    visit(ast.parse(text).body, 0)
    return found


def _ts_end(lines: list[str], start: int, indent: str) -> int:
    """Last line of a declaration: its closing line, or the last line before the next statement at this level."""
    if lines[start].rstrip().endswith(";"):
        return start
    last = start
    for i in range(start + 1, len(lines)):
        line = lines[i]
        if not line.strip():
            continue
        if len(line) - len(line.lstrip()) <= len(indent):
            if not line.startswith(tuple(f"{indent}{c}" for c in "})]>[<")):
                return last
            # Other lines here, such as `}: Props) {`, `> & {` or `[deps]);`, continue the declaration.
            if line.rstrip().endswith(";") or line.rstrip() == f"{indent}}}":
                return i
        last = i
    return last


def typescript_symbols(text: str) -> list[Symbol]:
    lines = text.splitlines()
    found: list[Symbol] = []
    for i, line in enumerate(lines):
        effect = TS_EFFECT.match(line)
        match = effect or TS_DECLARATION.match(line)
        if not match:
            continue
        indent = match["indent"]
        kind = "effect" if effect else match["kind"]
        if indent and kind in {"const", "let", "type", "interface"} and not TS_NESTED_VALUE.search(line):
            continue
        found.append(Symbol(match["name"], kind, i + 1, _ts_end(lines, i, indent) + 1, len(indent) // 2))
    return found


def markdown_symbols(text: str) -> list[Symbol]:
    lines = text.splitlines()
    heads: list[tuple[int, int, str]] = []
    fenced = False
    for i, line in enumerate(lines):
        if line.startswith("```"):
            fenced = not fenced
        elif not fenced and (m := re.match(r"^(#{1,6}) (.+)", line)):
            heads.append((i + 1, len(m[1]), m[2].strip()))
    found = []
    for pos, (start, level, title) in enumerate(heads):
        end = next((s - 1 for s, lv, _ in heads[pos + 1 :] if lv <= level), len(lines))
        found.append(Symbol(title, "#" * level, start, end, level - 1))
    return found


PARSERS = {
    ".py": python_symbols,
    ".ts": typescript_symbols,
    ".tsx": typescript_symbols,
    ".js": typescript_symbols,
    ".mjs": typescript_symbols,
    ".md": markdown_symbols,
}


def symbols(path: Path) -> list[Symbol]:
    parser = PARSERS.get(path.suffix)
    if parser is None:
        raise SystemExit(f"outline: unsupported file type {path.suffix or path.name} (use {', '.join(PARSERS)})")
    return parser(path.read_text(encoding="utf-8"))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("files", nargs="+", type=Path)
    parser.add_argument("-s", "--show", metavar="NAME", help="print the source of this symbol (or heading substring)")
    args = parser.parse_args(argv)
    sys.stdout.reconfigure(encoding="utf-8")

    missing = [str(p) for p in args.files if not p.is_file()]
    if missing:
        print(f"outline: not a file: {', '.join(missing)}")
        return 1
    shown = 0
    for path in args.files:
        found = symbols(path)
        if args.show:
            lines = path.read_text(encoding="utf-8").splitlines()
            exact = [s for s in found if s.name == args.show]
            for s in exact or [s for s in found if path.suffix == ".md" and args.show.lower() in s.name.lower()]:
                shown += 1
                print(f"{path.as_posix()}:{s.start}-{s.end}")
                print("\n".join(f"{n}\t{lines[n - 1]}" for n in range(s.start, s.end + 1)))
            continue
        print(f"{path.as_posix()} ({len(path.read_text(encoding='utf-8').splitlines())} lines)")
        for s in found:
            span = str(s.start) if s.start == s.end else f"{s.start}-{s.end}"
            print(f"{'  ' * (s.depth + 1)}{span} {s.kind} {s.name}")
    if args.show and not shown:
        print(f"outline: no symbol named {args.show!r}; run without -s to list names")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
