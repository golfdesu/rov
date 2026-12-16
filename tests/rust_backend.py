"""Run the Rust backend for tests: the `rov-server` binary on a free port, and `rov-cli db` for database calls.

    server = RustServer(tmp_path / "app.db", env="development", admin_usernames={"owner"})
    client = server.client()                 # httpx.Client, Host header localhost:8000 like the old TestClient
    db = RustDb(tmp_path / "app.db")         # db.register_user("alice", "pw").id, db.create_session(user.id)

Config overrides use the Python `config` attribute names and become the server's environment variables. The
developer's `.env` never applies (ROV_DOTENV_DISABLED). Build first: `cargo build --release` in `server/`.
"""

from __future__ import annotations

import json
import os
import re
import sqlite3
import subprocess
import time
from pathlib import Path
from typing import Any

import httpx

ROOT = Path(__file__).resolve().parents[1]
EXE = ".exe" if os.name == "nt" else ""
SERVER_BIN = ROOT / "server" / "target" / "release" / f"rov-server{EXE}"
CLI_BIN = ROOT / "server" / "target" / "release" / f"rov-cli{EXE}"
SIGNATURES = json.loads((ROOT / "tests" / "fixtures" / "rust_parity" / "db_signatures.json").read_text("utf-8"))


def _csv(value: Any) -> str:
    return ",".join(sorted(value)) if isinstance(value, (set, frozenset, list, tuple)) else str(value)


def _bool(value: Any) -> str:
    return "true" if value else "false"


# Python config attribute -> (environment variable, formatter).
CONFIG_ENV: dict[str, tuple[str, Any]] = {
    "env": ("ROV_ENV", str),
    "log_dir": ("ROV_LOG_DIR", str),
    "admin_usernames": ("ROV_ADMIN_USERNAMES", _csv),
    "cors_origins": ("ROV_CORS_ORIGINS", _csv),
    "trusted_proxies": ("ROV_TRUSTED_PROXIES", _csv),
    "free_promo_until": ("ROV_FREE_PROMO_UNTIL", str),
    "stripe_secret_key": ("STRIPE_SECRET_KEY", str),
    "stripe_webhook_secret": ("STRIPE_WEBHOOK_SECRET", str),
    "stripe_live_enabled": ("ROV_STRIPE_LIVE_ENABLED", _bool),
    "stripe_api_base": ("ROV_STRIPE_API_BASE", str),
    "google_client_id": ("ROV_GOOGLE_CLIENT_ID", str),
    "google_client_secret": ("ROV_GOOGLE_CLIENT_SECRET", str),
    "google_redirect_uri": ("ROV_GOOGLE_REDIRECT_URI", str),
    "discord_client_id": ("ROV_DISCORD_CLIENT_ID", str),
    "discord_client_secret": ("ROV_DISCORD_CLIENT_SECRET", str),
    "discord_redirect_uri": ("ROV_DISCORD_REDIRECT_URI", str),
    "gemini_api_key": ("ROV_GEMINI_API_KEY", str),
    "gemini_model": ("ROV_GEMINI_MODEL", str),
    "gemini_base_url": ("ROV_GEMINI_BASE_URL", str),
    "coach_brief_global_daily_cap": ("ROV_COACH_BRIEF_GLOBAL_DAILY_CAP", str),
    "cf_api_token": ("ROV_CF_API_TOKEN", str),
    "cf_zone_id": ("ROV_CF_ZONE_ID", str),
    "cf_account_id": ("ROV_CF_ACCOUNT_ID", str),
    "heroes_dir": ("ROV_HEROES_DIR", str),
    "google_token_url": ("ROV_GOOGLE_TOKEN_URL", str),
    "google_certs_url": ("ROV_GOOGLE_CERTS_URL", str),
    "discord_api_base": ("ROV_DISCORD_API_BASE", str),
    "items_dir": ("ROV_ITEMS_DIR", str),
}


_ip_counter = iter(range(1, 1 << 24))


def fresh_ip() -> dict[str, str]:
    """A header giving the request its own client address, so per-IP rate limits never trip in long tests.
    The test client connects from loopback, a trusted proxy by default, so the server takes CF-Connecting-IP."""
    n = next(_ip_counter)
    return {"CF-Connecting-IP": f"10.{n >> 16 & 255}.{n >> 8 & 255}.{n & 255}"}


class RustServer:
    """One `rov-server` process with its own database and settings."""

    def __init__(self, db_path: Path, **config: Any) -> None:
        if not SERVER_BIN.exists():
            raise RuntimeError(f"{SERVER_BIN} is missing: run `cargo build --release` in server/")
        env = {k: v for k, v in os.environ.items() if not k.startswith(("ROV_", "STRIPE_"))}
        env.update(
            ROV_DOTENV_DISABLED="1",
            ROV_BASE_DIR=str(ROOT),
            ROV_DB_PATH=str(db_path),
            ROV_LOG_DIR=str(Path(db_path).parent / "logs"),
            # The guest draft file sits next to the test database, never in the repo's data/.
            ROV_DRAFT_SESSION_PATH=str(Path(db_path).with_name(Path(db_path).stem + "_draft_session.json")),
            ROV_HOST="127.0.0.1",
            # Port 0: the OS picks a free port as the server binds, so parallel test workers never collide.
            ROV_PORT="0",
            ROV_ENV="development",
        )
        for name, value in config.items():
            var, fmt = CONFIG_ENV[name]
            env[var] = fmt(value)
        log_path = Path(db_path).parent / f"rov-server-{Path(db_path).stem}-{os.getpid()}-{time.monotonic_ns()}.log"
        self.log = open(log_path, "wb")
        self.proc = subprocess.Popen([str(SERVER_BIN)], cwd=ROOT, env=env, stdout=self.log, stderr=subprocess.STDOUT)
        deadline = time.monotonic() + 60
        self.port = 0
        while True:
            if self.proc.poll() is not None:
                raise RuntimeError(f"rov-server exited with {self.proc.returncode}; see {self.log.name}")
            if time.monotonic() > deadline:
                self.close()
                raise RuntimeError("rov-server did not start within 60 s")
            if not self.port:
                match = re.search(rb"listening on http://[^\s:]+:(\d+)", log_path.read_bytes())
                if not match:
                    time.sleep(0.02)
                    continue
                self.port = int(match.group(1))
                self.base_url = f"http://127.0.0.1:{self.port}"
            try:
                if httpx.get(self.base_url + "/health", timeout=1).status_code == 200:
                    break
            except httpx.HTTPError:
                pass
            time.sleep(0.05)

    def client(self, host: str = "localhost:8000", **kwargs: Any) -> httpx.Client:
        headers = {"host": host, **kwargs.pop("headers", {})}
        # Tests check answers, not speed: under `pytest -n auto` a busy machine can take longer than httpx's 5 s.
        kwargs.setdefault("timeout", 30)
        return httpx.Client(base_url=self.base_url, headers=headers, follow_redirects=False, **kwargs)

    def close(self) -> None:
        if self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.proc.kill()
        self.log.close()

    def __enter__(self) -> RustServer:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()


class Row(dict):
    """A result row that also reads as attributes (`user.id`), like the Python dataclasses did."""

    def __getattr__(self, name: str) -> Any:
        try:
            return self[name]
        except KeyError as exc:
            raise AttributeError(name) from exc


def _wrap(value: Any) -> Any:
    if isinstance(value, dict):
        return Row({k: _wrap(v) for k, v in value.items()})
    if isinstance(value, list):
        return [_wrap(v) for v in value]
    return value


def _arg(value: Any) -> Any:
    if isinstance(value, Row) and "username" in value and "id" in value:
        return {"$user": value["id"]}
    if isinstance(value, dict):
        return {k: _arg(v) for k, v in value.items()}
    if isinstance(value, (list, tuple, set, frozenset)):
        return [_arg(v) for v in value]
    if isinstance(value, Path):
        return str(value)
    return value


class DbError(Exception):
    """A `UserDatabase` error: `kind` is the Python exception name (ValueError, PermissionError, ...)."""

    def __init__(self, payload: dict) -> None:
        super().__init__(payload.get("msg", ""))
        self.kind = payload.get("error", "")
        self.payload = payload


class RustDb:
    """`UserDatabase` methods through one long-lived `rov-cli db` process; raw SQL through `connect()`."""

    def __init__(self, db_path: Path) -> None:
        self.path = Path(db_path)
        self.proc = subprocess.Popen(
            [str(CLI_BIN), "db", str(self.path)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            bufsize=1,
        )

    def call(self, method: str, **kwargs: Any) -> Any:
        assert self.proc.stdin and self.proc.stdout
        self.proc.stdin.write(json.dumps({"method": method, "args": _arg(kwargs)}) + "\n")
        self.proc.stdin.flush()
        reply = json.loads(self.proc.stdout.readline())
        if "error" in reply:
            raise DbError(reply["error"])
        return _wrap(reply["ok"])

    def __getattr__(self, method: str) -> Any:
        if method.startswith("_") or method not in SIGNATURES:
            raise AttributeError(method)
        names = SIGNATURES[method]

        def bound(*args: Any, **kwargs: Any) -> Any:
            kwargs.update(zip(names, args, strict=False))
            return self.call(method, **kwargs)

        return bound

    def connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.path)
        conn.row_factory = sqlite3.Row
        return conn

    def close(self) -> None:
        if self.proc.poll() is None:
            assert self.proc.stdin
            self.proc.stdin.close()
            self.proc.wait(timeout=10)
