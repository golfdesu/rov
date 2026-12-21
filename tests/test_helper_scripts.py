"""Helper CLIs that save repeated reading and typing: outline, gen_*, sync_skills and targeted verify runs."""

from __future__ import annotations

from datetime import date
from pathlib import Path

import pytest

from scripts import gen_changelog, gen_i18n, outline, sync_skills, verify

ROOT = Path(__file__).resolve().parents[1]


def _spans(found: list[outline.Symbol]) -> dict[str, tuple[int, int]]:
    return {s.name: (s.start, s.end) for s in found}


def test_outline_python_includes_decorators_and_methods() -> None:
    text = "LIMIT = 3\n\n@cache\ndef load():\n    return 1\n\nclass Box:\n    def open(self):\n        pass\n"
    assert _spans(outline.python_symbols(text)) == {"LIMIT": (1, 1), "load": (3, 5), "Box": (7, 9), "open": (8, 9)}


def test_outline_typescript_finds_the_real_end_of_each_declaration() -> None:
    text = """export type Reason = "a"
  | "b";
const CLASS =
  "wide";

export function View({
  name,
}: Props) {
  const plain = 1;
  const save = useCallback(() => {
    run();
  }, [run]);

  useEffect(() => {
    save();
  }, [save]);
  return null;
}

type Parked = Pick<
  State,
  "a"
> & {
  b: string;
};
"""
    spans = _spans(outline.typescript_symbols(text))
    assert spans == {"Reason": (1, 2), "CLASS": (3, 4), "View": (6, 18), "save": (10, 12), "useEffect": (14, 16)} | {
        "Parked": (20, 25)
    }


def test_outline_markdown_ignores_headings_in_code_fences() -> None:
    text = "# Title\n## One\n```bash\n# comment\n```\n## Two\nend\n"
    assert _spans(outline.markdown_symbols(text)) == {"Title": (1, 7), "One": (2, 5), "Two": (6, 7)}


def test_outline_show_prints_only_the_symbol(capsys) -> None:
    path = str(ROOT / "src" / "shared" / "draft_mcts.py")
    assert outline.main([path, "-s", "sequence_events"]) == 0
    shown = capsys.readouterr().out
    assert "def sequence_events(" in shown
    assert "def encode_batch(" not in shown
    assert outline.main([path, "-s", "no_such_symbol"]) == 1


BODY = "Done:\n- Changed `a.py`.\nFiles:\n- `a.py`\nChecks:\n- Tests pass.\n"


@pytest.fixture
def changelog(tmp_path: Path) -> Path:
    (tmp_path / "docs" / "changelog").mkdir(parents=True)
    (tmp_path / "docs" / "changelog" / "2026-12-06.md").write_text(
        "# Changelog | 2026-12-06 to 2026-12-19\n\n[Changelog index](../../CHANGELOG.md)\n\n## Dates\n\n"
        '- [2026-12-11](#day-2026-12-11)\n\n<a name="day-2026-12-11"></a>\n\n'
        "## 📅 2026-12-11 (UTC+7) — Old\n**Agent:** A\n\n### ✅ Completed Work\n- Old work.\n",
        encoding="utf-8",
        newline="\n",
    )
    (tmp_path / "CHANGELOG.md").write_text(
        "# Changelog\n\n**Latest period:** [2026-12-06 to 2026-12-19](docs/changelog/2026-12-06.md)\n\n"
        "## Previous periods\n\n| Period |\n| --- |\n| [old](docs/changelog/2026-11-22.md) |\n",
        encoding="utf-8",
        newline="\n",
    )
    return tmp_path


def test_changelog_add_puts_new_entries_first_in_the_right_date_group(changelog: Path) -> None:
    day = date(2026, 12, 12)
    path = gen_changelog.add_entry(changelog, day, "First", "A", BODY)
    gen_changelog.add_entry(changelog, day, "Second", "A", BODY, time="09:30")
    text = path.read_text(encoding="utf-8")
    assert text.count('<a name="day-2026-12-12"></a>') == 1
    assert text.index("- [2026-12-12]") < text.index("- [2026-12-11]")
    assert text.index("Second") < text.index("First") < text.index('name="day-2026-12-11"') < text.index("— Old")
    latest = gen_changelog.latest_entries(changelog, 3)
    assert [e.splitlines()[0] for e in latest] == [
        "## 📅 2026-12-12 09:30 (UTC+7) — Second",
        "## 📅 2026-12-12 (UTC+7) — First",
        "## 📅 2026-12-11 (UTC+7) — Old",
    ]
    assert "<a name" not in "".join(latest)


def test_changelog_add_starts_a_new_period_and_updates_the_index(changelog: Path) -> None:
    path = gen_changelog.add_entry(changelog, date(2026, 12, 21), "New period", "A", BODY)
    assert path.name == "2026-12-20.md"
    index = (changelog / "CHANGELOG.md").read_text(encoding="utf-8")
    assert "**Latest period:** [2026-12-20 to 2027-01-02](docs/changelog/2026-12-20.md)" in index
    assert index.index("| [2026-12-06 to 2026-12-19]") < index.index("| [old]")
    assert "New period" in gen_changelog.latest_entries(changelog, 2)[0]


def test_changelog_add_rejects_incomplete_or_backdated_entries(changelog: Path) -> None:
    with pytest.raises(ValueError, match="Checks"):
        gen_changelog.add_entry(changelog, date(2026, 12, 12), "T", "A", "Done:\n- x\n")
    with pytest.raises(ValueError, match="by hand"):
        gen_changelog.add_entry(changelog, date(2026, 12, 10), "T", "A", BODY)


def test_changelog_latest_reads_the_real_log() -> None:
    entries = gen_changelog.latest_entries(ROOT, 3)
    assert len(entries) == 3
    assert all(e.startswith("## 📅 ") for e in entries)


def test_i18n_add_appends_updates_and_rejects_bad_copy() -> None:
    text = 'export const englishMessages = {\n  "บันทึก {0}": "Save {0}",\n};\n'
    added = gen_i18n.add(text, 'กด "ตกลง"', 'Press "OK"')
    assert gen_i18n.entries(added) == {"บันทึก {0}": "Save {0}", 'กด "ตกลง"': 'Press "OK"'}
    assert added.endswith("\n};\n")
    assert gen_i18n.add(text, "บันทึก {0}", "Save {0}") == text
    with pytest.raises(ValueError, match="--update"):
        gen_i18n.add(text, "บันทึก {0}", "Store {0}")
    assert gen_i18n.entries(gen_i18n.add(text, "บันทึก {0}", "Store {0}", update=True)) == {"บันทึก {0}": "Store {0}"}
    with pytest.raises(ValueError, match="placeholders"):
        gen_i18n.add(text, "ลบ {0}", "Delete")
    with pytest.raises(ValueError, match="Thai"):
        gen_i18n.add(text, "ลบ", "ลบ")
    assert gen_i18n.remove(added, 'กด "ตกลง"') == text
    with pytest.raises(ValueError, match="no such key"):
        gen_i18n.remove(text, "ลบ")


def test_gen_i18n_remove_refuses_keys_still_quoted_in_sources(tmp_path: Path) -> None:
    (tmp_path / "View.tsx").write_text('t("บันทึก {0}", n)', encoding="utf-8")
    assert gen_i18n.quoted_in_sources("บันทึก {0}", tmp_path) == [tmp_path / "View.tsx"]
    assert gen_i18n.quoted_in_sources("ลบ", tmp_path) == []


def test_sync_skills_copies_changes_and_removes_orphans(tmp_path: Path) -> None:
    source, mirror = tmp_path / "source", tmp_path / "mirror"
    (source / "a").mkdir(parents=True)
    (mirror / "old").mkdir(parents=True)
    (source / "a" / "SKILL.md").write_text("new", encoding="utf-8")
    (mirror / "old" / "SKILL.md").write_text("gone", encoding="utf-8")
    assert sync_skills.sync(source, mirror) == ["copied a/SKILL.md", "deleted old/SKILL.md"]
    assert sync_skills.sync(source, mirror) == []
    with pytest.raises(ValueError, match="no skills"):
        sync_skills.sync(tmp_path / "missing", mirror)
    assert (mirror / "a" / "SKILL.md").read_text(encoding="utf-8") == "new"


def test_verify_routes_test_files_to_the_right_runner() -> None:
    python, frontend = "tests/test_ranked_assistant.py::test_x", "src/frontend/src/utils/draftSession.test.ts"
    checks = verify.targeted([python, frontend], "checkout")
    # Python tests drive the release binaries, so the Rust build runs first.
    assert [name for name, _cmd, _cwd in checks] == ["cargo build", "pytest", "vitest"]
    assert checks[1][1][-3:] == [python, "-k", "checkout"]
    assert checks[2][1][-3:] == ["src/utils/draftSession.test.ts", "-t", "checkout"]
    assert [name for name, _cmd, _cwd in verify.targeted([frontend], None)] == ["vitest"]
    with pytest.raises(ValueError, match="no such file"):
        verify.targeted(["tests/nope.py"], None)


def test_verify_changed_runs_only_what_the_paths_can_break() -> None:
    def plan(*paths: str) -> tuple[list[str], list[str], str]:
        groups, checks = verify.selected(list(paths))
        names = [name for name, _cmd, _cwd in checks]
        pytest_cmd = next((cmd for name, cmd, _cwd in checks if name == "pytest"), [])
        return groups, names, pytest_cmd[-1]

    groups, names, expr = plan("server/rov-core/src/predictor/predict.rs")
    assert groups == ["server"] and {"cargo clippy", "cargo test", "cargo build"} <= set(names)
    assert "vitest" not in names and expr == "server or not (ml or server or frontend or scripts)"
    groups, names, expr = plan("src/frontend/src/App.tsx", "docs/FEATURE.md")
    assert groups == ["docs", "frontend"] and {"vitest", "vite build", "docs drift"} <= set(names)
    assert "cargo test" not in names and expr.startswith("frontend or not")
    _groups, names, _expr = plan("tests/test_ranked_assistant.py")
    assert names[-1] == "pytest (changed test files)"
    # Anything the map does not know (data, models, configs of the tools themselves) runs everything.
    for unknown in (
        "data/items.json",
        "pyproject.toml",
        "uv.lock",
        "tests/conftest.py",
        "scripts/verify.py",
        "Dockerfile",
    ):
        assert verify.selected([unknown]) == (["everything"], verify.SUITES["all"])
