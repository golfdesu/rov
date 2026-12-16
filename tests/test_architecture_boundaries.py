"""Layer rules: the served backend is the Rust workspace in server/; Python (src/ml, src/shared) stays offline."""

import ast
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SERVER = ROOT / "server"
ML = ROOT / "src" / "ml"
SHARED = ROOT / "src" / "shared"

# rov-core is the pure library (draft model, combat, analytics): no HTTP server or client crates.
HTTP_CRATES = {"axum", "tokio", "tower", "tower-http", "hyper", "reqwest"}


def _py_files(folder: Path):
    return sorted(p for p in folder.rglob("*.py") if "__pycache__" not in p.parts)


def _dependencies(manifest: Path) -> set[str]:
    """Crate names under [dependencies] of a Cargo.toml."""
    names, section = set(), ""
    for line in manifest.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line.startswith("["):
            section = line
        elif section == "[dependencies]" and (m := re.match(r"([A-Za-z0-9_-]+)\s*=", line)):
            names.add(m.group(1))
    return names


def test_rov_core_has_no_http_dependencies():
    found = _dependencies(SERVER / "rov-core" / "Cargo.toml") & HTTP_CRATES
    assert not found, f"rov-core must stay a pure library; move {sorted(found)} use into rov-server"


def test_shared_python_does_not_import_ml():
    errors = []
    for path in _py_files(SHARED):
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            module = node.module if isinstance(node, ast.ImportFrom) else None
            names = [a.name for a in node.names] if isinstance(node, ast.Import) else [module or ""]
            for name in names:
                if name == "src.ml" or name.startswith("src.ml."):
                    errors.append(
                        f"{path.relative_to(ROOT)}:{node.lineno} imports {name}; src/shared is imported by "
                        "src/ml and scripts, so it must not depend on the training code."
                    )
    assert not errors, "\n".join(errors)


def test_server_and_ml_do_not_reach_into_the_frontend_source():
    errors = []
    sources = [*_py_files(ML), *_py_files(SHARED), *sorted((SERVER).glob("rov-*/src/**/*.rs"))]
    for path in sources:
        text = path.read_text(encoding="utf-8")
        if '"frontend" / "src"' in text or "frontend/src/" in text or '.join("frontend").join("src")' in text:
            errors.append(f"{path.relative_to(ROOT)} reads frontend source files; only public/ and dist are served.")
    assert not errors, "\n".join(errors)


def test_prod_image_ships_the_rust_server_and_no_python():
    dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8")
    assert "COPY server/ ./" in dockerfile, "the image builds the Rust workspace in server/"
    assert "COPY src/ " not in dockerfile, "Dockerfile must not copy the src/ tree."
    assert "src/ml" not in dockerfile, "src/ml (training, HPO, scrapers) must never be copied into the prod image."
    assert "pip install" not in dockerfile and "FROM python" not in dockerfile, "the serving image has no Python"
    assert 'CMD ["rov-server"]' in dockerfile
