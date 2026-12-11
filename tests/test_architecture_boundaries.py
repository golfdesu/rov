"""Layer rules for src/: served backend code must stay deployable without the offline ML stack."""

import ast
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / "src" / "backend"
ML = ROOT / "src" / "ml"

# Offline-only third-party packages that are not in requirements-prod.txt.
OFFLINE_PACKAGES = {"torch", "optuna", "bs4", "requests", "sklearn"}

# The only backend -> ml import allowed: the local PyTorch inference path, which prod (ONNX) never runs.
ALLOWED_LAZY_ML_IMPORTS = {("predictor.py", "src.ml.train_sota_model")}


def _imports(tree: ast.Module):
    """Yield (module_name, node, is_module_level) for every import in a file."""
    module_level = {id(node) for node in tree.body}
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom) and node.module:
            yield node.module, node, id(node) in module_level
        elif isinstance(node, ast.Import):
            for alias in node.names:
                yield alias.name, node, id(node) in module_level


def _py_files(folder: Path):
    return sorted(p for p in folder.rglob("*.py") if "__pycache__" not in p.parts)


def test_backend_does_not_import_ml():
    errors = []
    for path in _py_files(BACKEND):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for module, node, module_level in _imports(tree):
            if not (module == "src.ml" or module.startswith("src.ml.")):
                continue
            allowed = (path.name, module) in ALLOWED_LAZY_ML_IMPORTS and not module_level
            if not allowed:
                errors.append(
                    f"{path.relative_to(ROOT)}:{node.lineno} imports {module}. src/backend is shipped to prod "
                    "without src/ml (see Dockerfile). Move the shared code into src/backend and import it from "
                    "src/ml instead."
                )
    assert not errors, "\n".join(errors)


def test_backend_imports_offline_packages_only_lazily():
    errors = []
    for path in _py_files(BACKEND):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for module, node, module_level in _imports(tree):
            if module.split(".")[0] in OFFLINE_PACKAGES and module_level:
                errors.append(
                    f"{path.relative_to(ROOT)}:{node.lineno} imports {module} at module level. It is not in "
                    "requirements-prod.txt, so the prod container would fail on startup. Import it inside the "
                    "function that needs it (local PyTorch path only)."
                )
    assert not errors, "\n".join(errors)


def test_backend_and_ml_do_not_reach_into_the_frontend_source():
    errors = []
    for folder in (BACKEND, ML):
        for path in _py_files(folder):
            text = path.read_text(encoding="utf-8")
            if '"frontend" / "src"' in text or "frontend/src/" in text:
                errors.append(
                    f"{path.relative_to(ROOT)} reads frontend source files; only public/ and dist are served."
                )
    assert not errors, "\n".join(errors)


def test_prod_image_ships_backend_only():
    dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8")
    assert "COPY src/ " not in dockerfile, "Dockerfile must copy src/backend only, not the whole src/ tree."
    assert "src/ml" not in dockerfile, "src/ml (training, HPO, scrapers) must never be copied into the prod image."
    assert "COPY src/backend/ ./src/backend/" in dockerfile
