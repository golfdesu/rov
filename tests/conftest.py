"""Shared fixtures."""

from __future__ import annotations

import ast
import inspect
import os
import types
from functools import cache
from pathlib import Path

import pytest

# Under pytest-xdist every worker is its own process: one math thread each, so 16 workers running the ML
# smoke tests do not start 16 threads apiece and starve the test servers.
if os.environ.get("PYTEST_XDIST_WORKER"):
    for _var in ("OMP_NUM_THREADS", "MKL_NUM_THREADS", "OPENBLAS_NUM_THREADS"):
        os.environ.setdefault(_var, "1")

from tests.rust_backend import RustDb, RustServer


@pytest.fixture
def rust_backend(tmp_path):
    """Start the Rust server with these config overrides: `client, db = rust_backend(env="development")`;
    `rust_backend.client()` gives another client of the same server."""
    started: list[tuple[RustServer, RustDb, object]] = []

    def start(db_name: str = "app.db", host: str = "localhost:8000", **config):
        path = tmp_path / db_name
        server = RustServer(path, **config)
        db = RustDb(path)
        client = server.client(host=host)
        started.append((server, db, client))
        return client, db

    def new_client(host: str = "localhost:8000", **kwargs):
        """Another client (its own cookies) for the server started last; kwargs go to httpx.Client."""
        client = started[-1][0].client(host=host, **kwargs)
        extra.append(client)
        return client

    extra: list = []
    start.client = new_client
    yield start
    for client in extra:
        client.close()
    for server, db, client in started:
        client.close()
        db.close()
        server.close()


@pytest.fixture(scope="module")
def shared_backend(tmp_path_factory):
    """One development server for a whole test module (read-only tests): `client, db = shared_backend`."""
    path = tmp_path_factory.mktemp("shared") / "app.db"
    server = RustServer(path)
    db = RustDb(path)
    client = server.client()
    yield client, db
    client.close()
    db.close()
    server.close()


# Test groups for `scripts/verify.py changed`, read from what each test uses, so a new test is grouped without a
# list to keep up to date. A test with no group runs on every change.
SERVER_FIXTURES = {"rust_backend", "shared_backend"}
SERVER_MODULES = ("tests.rust_backend", "tests.rust_combat")
ML_MODULES = ("src.ml", "src.shared")


@cache
def _imports(path: Path) -> frozenset[str]:
    names = set()
    for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
        if isinstance(node, ast.ImportFrom) and node.module:
            names.add(node.module)
            names.update(f"{node.module}.{alias.name}" for alias in node.names)
        elif isinstance(node, ast.Import):
            names.update(alias.name for alias in node.names)
    return frozenset(names)


@cache
def _reads_frontend(path: Path) -> bool:
    text = path.read_text(encoding="utf-8")
    return '"frontend"' in text or "src/frontend" in text


def _reads_server_source(item: pytest.Function) -> bool:
    """Compares something with the Rust code itself (e.g. `ROOT / "server" / ...`)."""
    try:
        source = inspect.getsource(item.function)
    except (OSError, TypeError):
        return False
    return '"server"' in source or "server/" in source


def _origin(value: object) -> str:
    if isinstance(value, types.ModuleType):
        return value.__name__
    return getattr(value, "__module__", None) or ""


def _uses_server(item: pytest.Function, imports: frozenset[str]) -> bool:
    if SERVER_FIXTURES & set(item.fixturenames) or _reads_server_source(item):
        return True
    if not any(name.startswith(SERVER_MODULES) for name in imports):
        return False
    if not any(name.startswith(ML_MODULES) for name in imports):
        return True  # a server test file
    # A training test file that also has a few server tests: only the tests that name a server helper.
    module_globals = vars(item.module)
    code = getattr(item.function, "__code__", None)
    referenced = code.co_names if code else ()
    return any(_origin(module_globals.get(name)).startswith(SERVER_MODULES) for name in referenced)


def pytest_collection_modifyitems(items: list[pytest.Item]) -> None:
    for item in items:
        if not isinstance(item, pytest.Function):
            continue
        path = Path(item.fspath)
        imports = _imports(path)
        if any(name.startswith(ML_MODULES) for name in imports):
            item.add_marker("ml")
        if _uses_server(item, imports):
            item.add_marker("server")
        if _reads_frontend(path):
            item.add_marker("frontend")
        if any(name == "scripts" or name.startswith("scripts.") for name in imports):
            item.add_marker("scripts")
