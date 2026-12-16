"""Shared fixtures."""

from __future__ import annotations

import pytest

from tests.rust_backend import RustDb, RustServer


@pytest.fixture
def rust_backend(tmp_path):
    """Start the Rust server with these config overrides: `client, db = rust_backend(env="development")`."""
    started: list[tuple[RustServer, RustDb, object]] = []

    def start(db_name: str = "app.db", host: str = "localhost:8000", **config):
        path = tmp_path / db_name
        server = RustServer(path, **config)
        db = RustDb(path)
        client = server.client(host=host)
        started.append((server, db, client))
        return client, db

    yield start
    for server, db, client in started:
        client.close()
        db.close()
        server.close()
