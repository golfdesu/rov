"""Caching, SQLite layout and SPA routing of the Rust server.

The cache-control rule per file kind is a Rust unit test (rov-server static_files.rs). The /analytics/sample body
equals the Python one byte for byte in server/rov-core/tests/sample_analytics_parity.rs and the HTTP scenarios.
Python-only checks (lazy combat import, connection counting, per-thread connection reuse) went with the Python
backend.
"""

from pathlib import Path

from tests.rust_backend import fresh_ip

FRONTEND_DIST = Path(__file__).resolve().parents[1] / "src" / "frontend" / "dist"


def test_predict_repeats_give_the_same_answer(shared_backend):
    client, _ = shared_backend
    body = {"mode": "ban", "side": "blue", "phase": 1, "top_k": 5, "global_bans": ["Florentino"]}
    first = client.post("/predict", json=body, headers=fresh_ip()).json()
    assert len(first["recommendations"]) == 5
    second = client.post("/predict", json=body, headers=fresh_ip()).json()
    assert [r["hero_name"] for r in second["recommendations"]] == [r["hero_name"] for r in first["recommendations"]]


def test_heroes_cache_control_and_etag(shared_backend):
    client, _ = shared_backend
    res = client.get("/heroes")
    assert res.status_code == 200
    # Kept by the browser but checked on every use: a new tier shows right after a deploy.
    assert res.headers.get("Cache-Control") == "public, no-cache"
    etag = res.headers["ETag"]
    for sent in (etag, f'"old", {etag}'):
        unchanged = client.get("/heroes", headers={"If-None-Match": sent})
        assert (unchanged.status_code, unchanged.content, unchanged.headers["ETag"]) == (304, b"", etag)
    assert client.get("/heroes", headers={"If-None-Match": '"old"'}).json() == res.json()


def test_sqlite_indexes_and_query_plans(rust_backend):
    _, db = rust_backend("perf_indexes.db")
    db.register_user("index_probe", "secret-pass")  # creates the schema
    with db.connect() as conn:
        indexes = {row["name"] for row in conn.execute("SELECT name FROM sqlite_master WHERE type = 'index'")}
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
            )
        )
        assert "USING INDEX" in eqp_orders or "USING COVERING INDEX" in eqp_orders

        eqp_recent_orders = " | ".join(
            str(r["detail"])
            for r in conn.execute(
                "EXPLAIN QUERY PLAN SELECT id FROM billing_orders ORDER BY created_at DESC, id DESC LIMIT 50"
            )
        )
        assert "TEMP B-TREE" not in eqp_recent_orders


def test_spa_routes_serve_index_html_without_conflicting_with_api(shared_backend):
    if not (FRONTEND_DIST / "index.html").is_file():
        return
    client, _ = shared_backend
    for path in ("/practice", "/analytics", "/plans", "/profile", "/admin"):
        res = client.get(path)
        assert res.status_code == 200, path
        assert "text/html" in res.headers.get("content-type", ""), path
        assert res.headers.get("Cache-Control") == "no-cache", path

    api_res = client.get("/analytics/sample", headers=fresh_ip())
    assert api_res.status_code == 200
    assert "application/json" in api_res.headers.get("content-type", "")


def test_sample_analytics_is_cached_json(shared_backend):
    client, _ = shared_backend
    for dataset in ("rpl-2026-winter", "rpl-2026-summer", "sample-league-2026"):
        params = {"team": "", "opponent": "ALL", "date_preset": "all", "period_mode": "split_half", "dataset": dataset}
        got = client.get("/analytics/sample", params=params, headers=fresh_ip())
        assert got.status_code == 200
        assert got.headers["cache-control"] == "public, max-age=300"
        assert got.headers["content-type"] == "application/json"
        assert got.json()["teamNames"]
