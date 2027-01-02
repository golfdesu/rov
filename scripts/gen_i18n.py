"""Add, change or look up English UI copy without opening the 235 KB englishMessages.ts.

    python scripts/gen_i18n.py add "บันทึกแล้ว" "Saved"
    python scripts/gen_i18n.py add --update "บันทึกแล้ว" "All saved"
    python scripts/gen_i18n.py find "บันทึก"          # matches Thai or English text
    python scripts/gen_i18n.py remove "บันทึกแล้ว"     # only when no frontend source still quotes it

Keys are the exact Thai strings passed to t(). Placeholders such as {0} must match on both sides.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

MESSAGES = Path(__file__).resolve().parents[1] / "src" / "frontend" / "src" / "i18n" / "englishMessages.ts"
SOURCES = MESSAGES.parents[1]
STRING = r'"(?:[^"\\]|\\.)*"'
ENTRY = re.compile(rf"(?m)^  ({STRING}):\s*({STRING}),$")
ENTRY_LINE = re.compile(rf"(?m)^  ({STRING}):\s*({STRING}),\n?")


def _quote(text: str) -> str:
    return json.dumps(text, ensure_ascii=False)


def entries(text: str) -> dict[str, str]:
    return {json.loads(k): json.loads(v) for k, v in ENTRY.findall(text)}


def add(text: str, thai: str, english: str, *, update: bool = False) -> str:
    """Return the file text with the message added or replaced. `text` uses LF line endings."""
    if not thai.strip() or not english.strip():
        raise ValueError("both texts must be non-empty")
    if re.search(r"[\u0e00-\u0e7f]", english):
        raise ValueError("the English text contains Thai characters")
    if sorted(re.findall(r"\{\d+\}", thai)) != sorted(re.findall(r"\{\d+\}", english)):
        raise ValueError("placeholders such as {0} must match in both texts")
    line = f"  {_quote(thai)}: {_quote(english)},"
    current = entries(text)
    if thai in current:
        if current[thai] == english:
            return text
        if not update:
            raise ValueError(f"key already exists as {current[thai]!r}; pass --update to change it")
        return ENTRY.sub(lambda m: line if json.loads(m[1]) == thai else m[0], text)
    if f"  {_quote(thai)}:" in text:
        raise ValueError("key already exists in a form this script cannot edit; change it by hand")
    head, closing, tail = text.rpartition("\n};")
    if not closing:
        raise ValueError("englishMessages.ts does not end with '};'")
    return f"{head}\n{line}{closing}{tail}"


def remove(text: str, thai: str) -> str:
    """Return the file text without the message. `text` uses LF line endings."""
    if thai not in entries(text):
        raise ValueError("no such key")
    return ENTRY_LINE.sub(lambda m: "" if json.loads(m[1]) == thai else m[0], text)


def quoted_in_sources(thai: str, root: Path = SOURCES) -> list[Path]:
    """Frontend files other than englishMessages.ts that still contain the key as a string literal."""
    needle = _quote(thai)
    return [
        path
        for path in sorted(root.rglob("*.ts*"))
        if path.name != MESSAGES.name and needle in path.read_text(encoding="utf-8")
    ]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    adder = commands.add_parser("add", help="add a message")
    adder.add_argument("thai")
    adder.add_argument("english")
    adder.add_argument("--update", action="store_true", help="replace an existing English text")
    finder = commands.add_parser("find", help="print matching messages")
    finder.add_argument("text")
    remover = commands.add_parser("remove", help="delete a message no frontend source uses")
    remover.add_argument("thai")
    args = parser.parse_args(argv)
    sys.stdout.reconfigure(encoding="utf-8")

    raw = MESSAGES.read_bytes().decode("utf-8")
    newline = "\r\n" if "\r\n" in raw else "\n"
    text = raw.replace("\r\n", "\n")
    if args.command == "find":
        needle = args.text.lower()
        hits = [(k, v) for k, v in entries(text).items() if needle in k.lower() or needle in v.lower()]
        for thai, english in hits[:30]:
            print(f"{_quote(thai)}: {_quote(english)}")
        if len(hits) > 30:
            print(f"... {len(hits) - 30} more; use a longer text")
        return 0 if hits else 1
    if args.command == "remove":
        users = quoted_in_sources(args.thai)
        if users:
            print("gen_i18n: still used in " + ", ".join(str(p.relative_to(SOURCES)) for p in users))
            return 1
        try:
            changed = remove(text, args.thai)
        except ValueError as error:
            print(f"gen_i18n: {error}")
            return 1
        MESSAGES.write_bytes(changed.replace("\n", newline).encode("utf-8"))
        print("removed")
        return 0
    try:
        changed = add(text, args.thai, args.english, update=args.update)
    except ValueError as error:
        print(f"gen_i18n: {error}")
        return 1
    if changed != text:
        MESSAGES.write_bytes(changed.replace("\n", newline).encode("utf-8"))
    print("unchanged" if changed == text else "saved")
    return 0


if __name__ == "__main__":
    sys.exit(main())
