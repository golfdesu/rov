"""Record UserDatabase scenarios from the Python backend for the Rust parity test (rov-db).

    python scripts/rust_parity/dump_db_scenarios.py

Each scenario runs a list of steps on a fresh database file with a fake clock and fixed random tokens (the k-th
token call returns bytes k, k+1, ... mod 256, as rov_db::FixedTokens does), records every return value or error,
and ends with a dump of sqlite_master and every table. Writes tests/fixtures/rust_parity/db_scenarios.json.

Step forms: {"clock": seconds}, or {"call": method, "args": {...}, "save": name}. An argument
{"$user": id} is the AuthUser last returned for that id; {"$var": name} is a saved return value.
"""

from __future__ import annotations

import base64
import dataclasses
import json
import secrets
import sqlite3
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from src.backend import db as dbmod
from src.backend.db import AuthUser, UserDatabase

OUT = ROOT / "tests" / "fixtures" / "rust_parity" / "db_scenarios.json"
T0 = 1_765_000_000.25


class FakeTime:
    def __init__(self, t: float) -> None:
        self.t = t

    def time(self) -> float:
        return self.t

    def time_ns(self) -> int:
        return int(self.t * 1_000_000_000)

    def monotonic(self) -> float:
        return self.t


class FixedTokens:
    def __init__(self) -> None:
        self.k = 0

    def token_bytes(self, n: int = 32) -> bytes:
        self.k += 1
        return bytes((self.k + i) % 256 for i in range(n))

    def token_hex(self, n: int = 32) -> str:
        return self.token_bytes(n).hex()

    def token_urlsafe(self, n: int = 32) -> str:
        return base64.urlsafe_b64encode(self.token_bytes(n)).rstrip(b"=").decode("ascii")


def user_json(u: AuthUser) -> dict:
    return {
        **dataclasses.asdict(u),
        "display_label": u.display_label,
        "changes_remaining": u.display_name_changes_remaining,
        "next_change_at": u.display_name_next_change_at,
    }


def to_json(v):
    if isinstance(v, AuthUser):
        return user_json(v)
    if dataclasses.is_dataclass(v):
        return {k: to_json(x) for k, x in dataclasses.asdict(v).items()}
    if isinstance(v, dict):
        return {str(k): to_json(x) for k, x in v.items()}
    if isinstance(v, list | tuple):
        return [to_json(x) for x in v]
    return v


def error_json(exc: Exception) -> dict:
    out = {"error": type(exc).__name__, "msg": str(exc)}
    for attr in ("available_at", "retry_after", "current"):
        if hasattr(exc, attr):
            out[attr] = to_json(getattr(exc, attr))
    return out


def dump_db(path: Path) -> dict:
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    master = [dict(r) for r in conn.execute("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name")]
    tables = {}
    for r in master:
        if r["type"] == "table" and not r["name"].startswith("sqlite_"):
            rows = conn.execute(f"SELECT * FROM {r['name']} ORDER BY rowid").fetchall()
            tables[r["name"]] = [
                {k: ({"$bytes": row[k].hex()} if isinstance(row[k], bytes) else row[k]) for k in row.keys()}  # noqa: SIM118 (Row iterates values)
                for row in rows
            ]
    conn.close()
    return {"master": master, "tables": tables}


def run(scenario: dict) -> dict:
    clock = FakeTime(T0)
    tokens = FixedTokens()
    dbmod.time = clock
    secrets.token_bytes, secrets.token_hex, secrets.token_urlsafe = (
        tokens.token_bytes,
        tokens.token_hex,
        tokens.token_urlsafe,
    )
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "app.db"
        db = UserDatabase(path, max_users=scenario.get("max_users", dbmod.MAX_USERS_DEFAULT))
        users: dict[int, AuthUser] = {}
        saved: dict[str, object] = {}
        results = []

        def resolve(v):
            if isinstance(v, dict) and "$user" in v:
                return users[v["$user"]]
            if isinstance(v, dict) and "$var" in v:
                return saved[v["$var"]]
            return v

        for step in scenario["steps"]:
            if "clock" in step:
                clock.t = step["clock"]
                continue
            args = {k: resolve(v) for k, v in step.get("args", {}).items()}
            try:
                out = getattr(db, step["call"])(**args)
            except (ValueError, RuntimeError, LookupError) as exc:
                results.append(error_json(exc))
                continue
            if isinstance(out, AuthUser):
                users[out.id] = out
            if "save" in step:
                saved[step["save"]] = out
            results.append(to_json(out))
        db.close()
        return {**scenario, "results": results, "dump": dump_db(path)}


def call(method: str, save: str | None = None, **args) -> dict:
    step = {"call": method, "args": args}
    if save:
        step["save"] = save
    return step


SCENARIOS = [
    {
        "name": "accounts",
        "steps": [
            call("register_user", username="Alice_1", password="secret1", display_name=" Alice "),
            call("register_user", username="bob.b", password="secret22"),
            call("register_user", username="alice_1", password="secret1"),
            call("register_user", username="no", password="secret1"),
            call("register_user", username="carol", password="short"),
            call("register_user", username="carol", password="secret1", display_name="x" * 41),
            call("authenticate_user", username="ALICE_1", password="secret1"),
            call("authenticate_user", username="alice_1", password="wrong-pass"),
            call("authenticate_user", username="nobody", password="secret1"),
            call("authenticate_user", username="!", password="secret1"),
            *[call("create_session", user_id=1, save=f"tok{i}") for i in range(12)],
            call("create_session", user_id=2, ttl_seconds=60, save="short"),
            call("get_user_by_token", token={"$var": "tok11"}),
            call("get_user_by_token", token={"$var": "tok0"}),
            call("get_user_by_token", token=""),
            {"clock": T0 + 61},
            call("get_user_by_token", token={"$var": "short"}),
            call("delete_session", token={"$var": "tok11"}),
            call("get_user_by_token", token={"$var": "tok11"}),
            call("update_display_name", user={"$user": 1}, display_name="Alice"),
            call("update_display_name", user={"$user": 1}, display_name="A2"),
            call("update_display_name", user={"$user": 1}, display_name="A3"),
            call("update_display_name", user={"$user": 1}, display_name="A4"),
            call("update_display_name", user={"$user": 1}, display_name="A5"),
            {"clock": T0 + 15 * 86400},
            call("update_display_name", user={"$user": 1}, display_name="A5"),
            call(
                "upsert_oauth_user",
                provider=" Google ",
                provider_user_id="g-1",
                email="Dana@Example.com",
                display_name="Dana Doe",
                email_verified=True,
            ),
            call(
                "upsert_oauth_user",
                provider="google",
                provider_user_id="g-1",
                email="dana2@example.com",
                email_verified=True,
            ),
            call(
                "upsert_oauth_user",
                provider="discord",
                provider_user_id="d-1",
                email="dana2@example.com",
                email_verified=True,
            ),
            call(
                "upsert_oauth_user",
                provider="discord",
                provider_user_id="d-2",
                email="eve@example.com",
                preferred_username="Bob.B",
                email_verified=False,
            ),
            call("upsert_oauth_user", provider="discord", provider_user_id="d-3", preferred_username="é"),
            call("upsert_oauth_user", provider="github", provider_user_id="x"),
            call("upsert_oauth_user", provider="google", provider_user_id="  "),
            call("upsert_google_user", google_sub="g-2", email="fay@example.com", display_name="Fay"),
            call("authenticate_user", username="dana", password="!oauth"),
        ],
    },
    {
        "name": "user_cap",
        "max_users": 3,
        "steps": [
            call("register_user", username="u_one", password="secret1"),
            call("register_user", username="u_two", password="secret1"),
            call("create_session", user_id=2),
            call("register_user", username="u_three", password="secret1"),
            call("register_user", username="u_four", password="secret1"),
            {"clock": T0 + 31 * 86400},
            call("register_user", username="u_four", password="secret1"),
            call("upsert_oauth_user", provider="google", provider_user_id="g-9", email="z@z.io", email_verified=True),
        ],
    },
]


def main() -> None:
    out = {"t0": T0, "scenarios": [run(s) for s in SCENARIOS]}
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8", newline="\n")
    print(f"wrote {len(out['scenarios'])} scenarios to {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
