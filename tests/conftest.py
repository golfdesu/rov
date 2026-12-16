"""Shared fixtures."""

from __future__ import annotations

import os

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
