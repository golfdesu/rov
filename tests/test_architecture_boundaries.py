"""Layer rules: the served backend is the Rust workspace in server/; Python (src/ml, src/shared) stays offline."""

import ast
import re
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SERVER = ROOT / "server"
ML = ROOT / "src" / "ml"
SHARED = ROOT / "src" / "shared"
FRONTEND = ROOT / "src" / "frontend" / "src"

# rov-core is the pure library (draft model, combat, analytics): no HTTP server or client crates.
HTTP_CRATES = {"axum", "tokio", "tower", "tower-http", "hyper", "reqwest"}

# Match literal module specifiers in import/export-from declarations, side-effect
# imports and dynamic import(). Skip comments and standalone string literals.
_TS_GAP = r"(?:\s|//[^\n]*|/\*[\s\S]*?\*/)*"
_TS_IMPORTS = re.compile(
    rf"//[^\n]*|/\*[\s\S]*?\*/|\b(?:import|export)\b{_TS_GAP}(?:type\b{_TS_GAP})?"
    rf"(?:[\w$]+{_TS_GAP},{_TS_GAP})?(?:\{{[^}}]*\}}|\*(?:{_TS_GAP}as\b{_TS_GAP}[\w$]+)?|[\w$]+)"
    rf"{_TS_GAP}\bfrom\b{_TS_GAP}(?P<static>['\"][^'\"\n]+['\"])|"
    rf"\bimport\b{_TS_GAP}(?:\({_TS_GAP})?(?P<direct>['\"`][^'\"`\n]+['\"`])|"
    r""""(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`"""
)


def _py_files(folder: Path):
    return sorted(p for p in folder.rglob("*.py") if "__pycache__" not in p.parts)


def _dependencies(manifest: Path) -> set[str]:
    """Package names, including renamed, inherited and target-specific dependencies."""
    cargo = tomllib.loads(manifest.read_text(encoding="utf-8"))
    workspace = tomllib.loads((SERVER / "Cargo.toml").read_text(encoding="utf-8"))
    inherited = workspace["workspace"].get("dependencies", {})
    names = set()
    for section in [cargo, *cargo.get("target", {}).values()]:
        for kind in ("dependencies", "dev-dependencies", "build-dependencies"):
            for name, spec in section.get(kind, {}).items():
                if isinstance(spec, dict) and spec.get("workspace"):
                    spec = inherited[name]
                names.add(spec.get("package", name) if isinstance(spec, dict) else name)
    return names


def test_rov_core_has_no_http_dependencies():
    found = _dependencies(SERVER / "rov-core" / "Cargo.toml") & HTTP_CRATES
    assert not found, f"rov-core must stay a pure library; move {sorted(found)} use into rov-server"


def test_workspace_crate_dependency_direction():
    errors = []
    for manifest in sorted(SERVER.glob("*/Cargo.toml")):
        crate = manifest.parent.name
        dependencies = {name for name in _dependencies(manifest) if name.startswith("rov-")}
        location = manifest.relative_to(ROOT)
        if crate == "rov-core" and dependencies:
            errors.append(
                f"{location}: rov-core must depend on no rov-* crate, found {sorted(dependencies)}; "
                "move orchestration into rov-server."
            )
        if crate == "rov-db" and (forbidden := dependencies - {"rov-core"}):
            errors.append(
                f"{location}: rov-db may depend only on rov-core among rov-* crates, found {sorted(forbidden)}; "
                "move HTTP or CLI orchestration into rov-server or rov-cli."
            )
        if "rov-cli" in dependencies:
            errors.append(
                f"{location}: no workspace crate may depend on rov-cli; move reusable CLI logic into "
                "rov-core, rov-db or rov-server according to its responsibility."
            )
    assert not errors, "\n".join(errors)


def test_frontend_import_specifiers_cover_static_and_dynamic_forms():
    source = """
import type {
    Example,
} from "../components/example";
export * as example from '../hooks/example';
import "../components/styles";
const example = import(/* comment */ '../hooks/example');
// import "../hooks/comment";
const text = 'import "../hooks/string"';
"""
    specifiers = [match.group("static") or match.group("direct") for match in _TS_IMPORTS.finditer(source)]
    assert [specifier[1:-1] for specifier in specifiers if specifier] == [
        "../components/example",
        "../hooks/example",
        "../components/styles",
        "../hooks/example",
    ], "The frontend layer check belongs in this file and must recognize static and dynamic module specifiers."


def test_frontend_imports_follow_layer_direction():
    forbidden_layers = {
        "api": {"components", "hooks"},
        "utils": {"components", "hooks"},
        "hooks": {"components"},
        "i18n": {"components", "hooks"},
    }
    errors = []
    for layer, forbidden in forbidden_layers.items():
        for path in sorted((FRONTEND / layer).rglob("*")):
            if path.suffix not in {".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs"}:
                continue
            source = path.read_text(encoding="utf-8")
            for match in _TS_IMPORTS.finditer(source):
                specifier = match.group("static") or match.group("direct")
                if not specifier or not specifier[1:-1].startswith(("./", "../")):
                    continue
                target = (path.parent / specifier[1:-1]).resolve()
                for destination in sorted(forbidden):
                    if target.is_relative_to(FRONTEND / destination):
                        line = source.count("\n", 0, match.start()) + 1
                        errors.append(
                            f"{path.relative_to(ROOT)}:{line}: {layer}/ must not import {destination}/ "
                            f"({specifier}); move shared logic or types into utils/ or types/, "
                            "and compose hooks and UI in components/."
                        )
    assert not errors, "\n".join(errors)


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
