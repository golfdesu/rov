import subprocess
import sys

from fastapi.testclient import TestClient

from src.backend.api import _FrontendStaticFiles, app, predictor
from src.backend.schemas import DraftStateRequest


def test_predict_lru_cache_hit_and_isolation():
    req = DraftStateRequest(
        mode="ban",
        side="blue",
        phase=1,
        top_k=5,
        global_bans=["Florentino"],
    )
    first = predictor.predict(req)
    assert len(first.recommendations) == 5

    # Mutate caller copy and verify cached entry remains pristine & hits cache
    original_top_hero = first.recommendations[0].hero_name
    first.recommendations[0].hero_name = "CORRUPTED"

    second = predictor.predict(req)
    assert second.recommendations[0].hero_name == original_top_hero
    assert second is not first


def test_heroes_cache_control_and_static_cache_headers():
    client = TestClient(app)
    res = client.get("/heroes")
    assert res.status_code == 200
    # Kept by the browser but checked on every use: a new tier shows right after a deploy.
    assert res.headers.get("Cache-Control") == "public, no-cache"
    etag = res.headers["ETag"]
    for sent in (etag, f'"old", {etag}'):
        unchanged = client.get("/heroes", headers={"If-None-Match": sent})
        assert (unchanged.status_code, unchanged.content, unchanged.headers["ETag"]) == (304, b"", etag)
    assert client.get("/heroes", headers={"If-None-Match": '"old"'}).json() == res.json()

    assert (
        _FrontendStaticFiles._cache_control_for("/assets/index-1234.js", "application/javascript")
        == "public, max-age=31536000, immutable"
    )
    assert _FrontendStaticFiles._cache_control_for("/avatars/Valhein.jpg", "image/jpeg") == "public, max-age=86400"
    assert _FrontendStaticFiles._cache_control_for("/hero_images.json", "application/json") == "public, max-age=86400"
    assert _FrontendStaticFiles._cache_control_for("/", "text/html; charset=utf-8") == "no-cache"


def test_combat_engine_lazy_loaded_on_api_import():
    code = (
        "import src.backend.combat_calculator as cc; "
        "import src.backend.api as api; "
        "assert cc._engine is None, 'CombatEngine eagerly constructed during import'"
    )
    proc = subprocess.run(
        [sys.executable, "-c", code],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr or proc.stdout


def test_auth_me_and_billing_consolidated_connections(tmp_path, monkeypatch):
    import src.backend.api as api_mod
    from src.backend.config import config
    from src.backend.db import UserDatabase

    db_file = tmp_path / "perf_consolidated.db"
    monkeypatch.setattr(config.paths, "app_db_path", db_file)
    monkeypatch.setattr(config, "stripe_secret_key", "sk_test_dummy_123")
    monkeypatch.setattr(api_mod._billing_rate_limiter, "max_attempts", 50)

    client = TestClient(app)
    reg = client.post("/auth/register", json={"username": "perf_user_1", "password": "secret-pass-perf"})
    assert reg.status_code == 201

    connect_calls = 0
    orig_connect = UserDatabase._connect

    def counted_connect(self):
        nonlocal connect_calls
        connect_calls += 1
        return orig_connect(self)

    monkeypatch.setattr(UserDatabase, "_connect", counted_connect)

    me_res = client.get("/auth/me")
    assert me_res.status_code == 200
    assert me_res.json()["authenticated"] is True
    assert connect_calls <= 2

    connect_calls = 0
    bill_res = client.get("/billing")
    assert bill_res.status_code == 200
    assert connect_calls <= 2


def test_sqlite_pragmas_indexes_and_query_plans(tmp_path):
    from src.backend.db import UserDatabase

    db_file = tmp_path / "perf_indexes.db"
    db = UserDatabase(db_file)
    db.ensure_schema()

    with db._connect() as conn:
        sync_val = conn.execute("PRAGMA synchronous").fetchone()[0]
        temp_store_val = conn.execute("PRAGMA temp_store").fetchone()[0]
        assert int(sync_val) == 1  # NORMAL
        assert int(temp_store_val) == 2  # MEMORY

        indexes = {
            row["name"] for row in conn.execute("SELECT name FROM sqlite_master WHERE type = 'index'").fetchall()
        }
        assert "idx_hero_pools_owner" not in indexes
        for expected in (
            "idx_billing_orders_user_status",
            "idx_billing_orders_created",
            "idx_billing_passes_expires_at",
            "idx_daily_visits_user_date",
            "idx_users_created_at",
            "idx_pricing_survey_updated",
            "idx_team_invites_owner_tier_exp",
        ):
            assert expected in indexes

        eqp_orders = " | ".join(
            str(r["detail"])
            for r in conn.execute(
                "EXPLAIN QUERY PLAN SELECT 1 FROM billing_orders WHERE user_id = 1 AND status = 'paid' LIMIT 1"
            ).fetchall()
        )
        assert "USING INDEX" in eqp_orders or "USING COVERING INDEX" in eqp_orders

        eqp_recent_orders = " | ".join(
            str(r["detail"])
            for r in conn.execute(
                "EXPLAIN QUERY PLAN SELECT id FROM billing_orders ORDER BY created_at DESC, id DESC LIMIT 50"
            ).fetchall()
        )
        assert "TEMP B-TREE" not in eqp_recent_orders


def test_spa_routes_serve_index_html_without_conflicting_with_api():
    from src.backend.api import FRONTEND_DIST

    if not (FRONTEND_DIST.is_dir() and (FRONTEND_DIST / "index.html").is_file()):
        return

    client = TestClient(app)
    for path in ("/practice", "/analytics", "/plans", "/profile", "/admin"):
        res = client.get(path)
        assert res.status_code == 200, path
        assert "text/html" in res.headers.get("content-type", ""), path
        assert res.headers.get("Cache-Control") == "no-cache", path

    api_res = client.get("/analytics/sample")
    assert api_res.status_code == 200
    assert "application/json" in api_res.headers.get("content-type", "")


def test_sqlite_connection_reused_per_thread_and_nested_calls_isolated(tmp_path):
    import threading

    import pytest

    from src.backend.db import UserDatabase

    db = UserDatabase(tmp_path / "reuse.db")
    db.ensure_schema()
    with db._connect() as first:
        pass
    with db._connect() as second:
        assert second is first  # one connection per thread, reused across calls

    seen = []
    worker = threading.Thread(target=lambda: seen.append(db._connect().__enter__()))
    worker.start()
    worker.join()
    assert seen[0] is not first  # other threads get their own connection

    # A nested call gets a short-lived connection, so its commit cannot end the outer transaction.
    with db._connect() as outer:
        outer.execute("CREATE TABLE IF NOT EXISTS probe (x INTEGER)")
        outer.execute("INSERT INTO probe VALUES (1)")
        with db._connect() as inner:
            assert inner is not outer
        assert outer.in_transaction

    # An error rolls back the whole transaction and leaves the reused connection clean.
    with pytest.raises(RuntimeError), db._connect() as conn:
        conn.execute("INSERT INTO probe VALUES (2)")
        raise RuntimeError("boom")
    with db._connect() as conn:
        assert not conn.in_transaction
        assert [row[0] for row in conn.execute("SELECT x FROM probe ORDER BY x")] == [1]

    # Re-initializing the schema (for example after the file was recreated) opens a fresh connection.
    db._initialized_path = None
    db.ensure_schema()
    with db._connect() as fresh:
        assert fresh is not first

    # close() drops this thread's connection so tools can delete the file; the next call reconnects.
    db.close()
    with db._connect() as reopened:
        assert reopened is not fresh
    db.close()


def test_sample_analytics_cached_body_matches_fastapi_encoding(monkeypatch):
    """The pre-encoded /analytics/sample body must equal what FastAPI sends when a route returns the dict."""
    from fastapi import FastAPI

    from src.backend import api as api_mod
    from src.backend.sample_analytics import get_sample_analytics

    monkeypatch.setattr(api_mod._sample_analytics_limiter, "max_attempts", 10_000)
    reference_app = FastAPI()

    @reference_app.get("/ref")
    def ref(team: str, opponent: str, date_preset: str, period_mode: str, dataset: str):
        return get_sample_analytics(
            team=team, opponent=opponent, date_preset=date_preset, period_mode=period_mode, dataset=dataset
        )

    client, reference = TestClient(app), TestClient(reference_app)
    for dataset in ("rpl-2026-winter", "rpl-2026-summer", "sample-league-2026"):
        teams = get_sample_analytics(
            team="", opponent="ALL", date_preset="all", period_mode="split_half", dataset=dataset
        )["teamNames"]
        for team in ("", teams[0]):
            for date_preset in ("all", "last7", "last30"):
                for period_mode in ("split_half", "last7_vs_prev"):
                    params = {
                        "team": team,
                        "opponent": "ALL",
                        "date_preset": date_preset,
                        "period_mode": period_mode,
                        "dataset": dataset,
                    }
                    got = client.get("/analytics/sample", params=params)
                    assert got.status_code == 200
                    assert got.headers["cache-control"] == "public, max-age=300"
                    assert got.headers["content-type"] == "application/json"
                    assert got.content == reference.get("/ref", params=params).content, params
