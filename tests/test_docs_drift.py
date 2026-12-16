"""Docs drift guard: living docs, skills and the wiki must match the repo (see the docs-sync skill)."""

import importlib.util
import sys
from dataclasses import replace
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location(
    "audit_docs_drift", ROOT / ".agents" / "skills" / "docs-sync" / "scripts" / "audit_docs_drift.py"
)
drift = importlib.util.module_from_spec(_spec)
sys.modules[_spec.name] = drift  # dataclasses resolve their module through sys.modules
_spec.loader.exec_module(drift)

CTX = drift.build_context(ROOT)


def _messages(text: str, rel: str = "AGENTS.md") -> list[str]:
    return [f.message for f in drift.check_text(rel, text, CTX)]


def test_living_docs_have_no_drift():
    errors = [str(f) for f in drift.collect_findings(ROOT, subchecks=False) if f.level == "error"]
    assert not errors, "Docs drift (run the docs-sync skill):\n" + "\n".join(errors)


def test_flags_pre_restructure_and_removed_backend_paths():
    assert any("src/ml/train_sota_model" in m for m in _messages("python src/train_sota_model.py"))
    for removed in (
        "See `src/backend/api.py`.",
        "from src.backend.db import x",
        "uvicorn app",
        "requirements-prod.txt",
    ):
        assert any("server/" in m for m in _messages(removed)), removed
    assert _messages("removed src/backend <!-- docs-sync: ignore -->") == []
    assert _messages("npm --prefix frontend run build")
    assert _messages("Open frontend/src/App.tsx")


def test_allows_current_paths_and_frontend_api_folder():
    ok = "`server/rov-server/src/lib.rs`, `src/ml/hero_releases.py`, `src/frontend/src/api/client.ts`, `src/api/generated.ts`"
    assert _messages(ok) == []
    assert _messages("Edit `src/api/generated.ts`.", rel="src/frontend/AGENTS.md") == []


def test_flags_cd_that_leaves_the_shell_in_src():
    assert _messages("cd src/frontend && npm run build && cd ..")
    assert _messages("```bash\ncd src/frontend\nnpm run build\ncd ..\ncargo run -p rov-server\n```")
    assert _messages("cd src/frontend && npm run build && cd ../..") == []


def test_flags_counts_that_disagree_with_metadata():
    wrong_archive = f"{CTX.total_matches - 35:,} pro games"
    wrong_training = f"{CTX.training_matches - 35:,} training games"
    assert _messages(wrong_archive) and _messages(wrong_training)
    assert _messages(f"{CTX.total_matches:,} pro games and {CTX.training_matches:,} training games") == []
    assert _messages(f"Clean tree and `{CTX.sparse_count - 1}` sparse-checkout paths verified")
    assert _messages(f"old {CTX.sparse_count - 1}-path sparse list <!-- docs-sync: ignore -->") == []


def test_flags_unknown_npm_scripts():
    assert _messages("cd src/frontend && npm run typecheck")
    assert _messages("npm run gen:api && npm test") == []


def test_flags_broken_links(tmp_path):
    (tmp_path / "docs").mkdir()
    (tmp_path / "docs" / "real.md").write_text("x", encoding="utf-8")
    text = "[ok](real.md) [web](https://example.com) [gone](missing.md)"
    findings = drift.check_links("docs/page.md", text, tmp_path)
    assert [f.message for f in findings] == ["broken link: missing.md"]


def test_flags_missing_backticked_paths_in_path_first_docs(tmp_path):
    (tmp_path / "src").mkdir()
    (tmp_path / "src" / "real.py").write_text("x", encoding="utf-8")
    text = "`src/real.py` `src/gone.py` `npm test` `predictor.py`"
    findings = drift.check_code_paths("docs/FEATURE_MAP.md", text, tmp_path)
    assert [f.message for f in findings] == ["missing path: src/gone.py"]
    assert drift.check_code_paths("docs/OTHER.md", text, tmp_path) == []


def test_counts_come_from_metadata_not_constants():
    shifted = replace(CTX, total_matches=CTX.total_matches + 1)
    assert drift.check_text("x.md", f"{CTX.total_matches:,} pro games", shifted)
