"""Automated architecture, DSA, SQLite query plan, latency, sync, and leakage audit.

The served parts run against the Rust server (release build: `cargo build --release` in server/) and its database
through `rov-cli db`; the training split is checked in Python (src/ml).
"""

from __future__ import annotations

import argparse
import statistics
import sys
import tempfile
import time
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parents[4]
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))


def audit_sqlite_query_plans() -> None:
    from tests.rust_backend import RustDb

    # Every server connection sets these (they are per connection, so they are read from the source).
    conn_rs = (ROOT_DIR / "server" / "rov-db" / "src" / "conn.rs").read_text(encoding="utf-8")
    for pragma in ("PRAGMA synchronous=NORMAL", "PRAGMA temp_store=MEMORY"):
        assert pragma in conn_rs, f"rov-db connections no longer set {pragma}"
    assert "busy_timeout(std::time::Duration::from_secs(5))" in conn_rs or "PRAGMA busy_timeout=5000" in conn_rs, (
        "rov-db connections no longer set a 5s busy_timeout"
    )

    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
        db = RustDb(Path(tmp) / "audit_qp.db")
        user = db.register_user("audit_qp_user", "strong-password-123")
        db.create_session(user.id)
        db.record_daily_visit(client_id="audit_cid_1", user_id=user.id, visit_date_override="2026-11-20")
        db.record_daily_visit(client_id="audit_cid_1", user_id=user.id, visit_date_override="2026-11-21")

        with db.connect() as conn:
            indexes = {
                str(r[0]) for r in conn.execute("SELECT name FROM sqlite_master WHERE type = 'index'").fetchall()
            }
            assert "idx_hero_pools_owner" not in indexes, "Redundant prefix index idx_hero_pools_owner still exists"
            for expected_idx in (
                "idx_billing_orders_user_status",
                "idx_billing_orders_created",
                "idx_billing_passes_expires_at",
                "idx_daily_visits_user_date",
                "idx_users_created_at",
                "idx_pricing_survey_updated",
                "idx_team_invites_owner_tier_exp",
            ):
                assert expected_idx in indexes, f"Missing expected SQLite index: {expected_idx}"

            plan_rows = conn.execute(
                "EXPLAIN QUERY PLAN SELECT token_hash FROM auth_sessions WHERE user_id = ? "
                "ORDER BY created_at DESC, rowid DESC LIMIT 9",
                (user.id,),
            ).fetchall()
            plan_text = " ".join(str(r[-1]) for r in plan_rows).upper()
            assert "IDX_AUTH_SESSIONS_USER_CREATED" in plan_text, f"Missing composite index use: {plan_text}"
            assert "USE TEMP B-TREE" not in plan_text, f"Unexpected temp B-tree sort: {plan_text}"

            orders_plan = " ".join(
                str(r[-1])
                for r in conn.execute(
                    "EXPLAIN QUERY PLAN SELECT id FROM billing_orders ORDER BY created_at DESC, id DESC LIMIT 50"
                ).fetchall()
            ).upper()
            assert "TEMP B-TREE" not in orders_plan, f"Unexpected temp B-tree on billing_orders: {orders_plan}"

        stats = db.get_admin_stats()
        assert stats["retention"]["total_tracked_clients"] == 1
        assert stats["retention"]["returning_clients"] == 1
        db.close()
    print("[PASS] SQLite Pragmas, Indexes & CTE Retention Audit")


def audit_serving_latency(server, skip_bench: bool = False) -> None:
    """/predict latency over HTTP for new and repeated boards (rov-server keeps no answer cache; the GNN embedding
    cache is a model test in tests/test_model_pipeline.py)."""
    from tests.rust_backend import fresh_ip

    board = {
        "mode": "pick",
        "side": "blue",
        "phase": 1,
        "ally_picks": ["Yena", "Toro"],
        "enemy_picks": ["Hayate", "Krixi"],
        "ally_bans": ["Florentino"],
        "enemy_bans": ["Nakroth"],
        "top_k": 5,
    }
    client = server.client()
    try:

        def timed(payload: dict) -> float:
            t0 = time.perf_counter()
            reply = client.post("/predict", json=payload, headers=fresh_ip())
            assert reply.status_code == 200, reply.text
            return (time.perf_counter() - t0) * 1000.0

        timed(board)
        if skip_bench:
            print("[PASS] Serving /predict Audit (--skip-bench)")
            return
        spare = ["Zanis", "Veera", "Butterfly", "Omen", "Lu Bu", "Tulen", "Murad", "Aya", "Mina", "Paine"]
        fresh_ms = [timed({**board, "global_bans": [spare[i], spare[i + 5]]}) for i in range(5)]
        repeat_ms = [timed(board) for _ in range(10)]
    finally:
        client.close()
    print(
        f"[PASS] Serving /predict Audit (new board median={statistics.median(fresh_ms):.1f} ms, "
        f"repeated board median={statistics.median(repeat_ms):.1f} ms, over HTTP)"
    )


def audit_ml_split_and_leakage_guard() -> None:
    from src.ml.train_sota_model import load_sota_data_and_graphs

    _, _, hero_features, *_, train_games, val_games = load_sota_data_and_graphs()
    assert hero_features.shape == (130, 37)
    train_sids = {str(g.get("series_id", "")).strip() for g in train_games if g.get("series_id")}
    val_sids = {str(g.get("series_id", "")).strip() for g in val_games if g.get("series_id")}
    overlap = train_sids & val_sids
    assert not overlap, f"Series leaked across train/val boundary: {sorted(overlap)[:5]}"

    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
        try:
            load_sota_data_and_graphs(dataset_path=Path(tmp) / "nonexistent_training.json")
        except FileNotFoundError:
            pass
        else:
            raise AssertionError("Expected FileNotFoundError when curated training dataset is missing")

    print(f"[PASS] ML Split & Leakage Audit (train={len(train_games)}, val={len(val_games)}, series_overlap=0)")


def audit_fail_closed_and_sync_merge() -> None:
    from tests.rust_backend import RustDb

    cfg_text = (ROOT_DIR / "server" / "rov-server" / "src" / "config.rs").read_text(encoding="utf-8")
    assert "chayanin5392" not in cfg_text, "Hardcoded admin username fallback detected in rov-server config.rs"

    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
        db = RustDb(Path(tmp) / "audit_sync.db")
        user = db.register_user("audit_sync_user", "strong-password-123")
        base_entry = {
            "id": "p-1",
            "signature": "s1|G1|blue|Valhein,Hayate,Toro,Krixi,Zuka|Tel'Annas,Yorn,Thane,Tulen,Butterfly|Murad|Florentino",
            "recordedAt": "2026-11-22T10:00:00Z",
            "gameNumber": 1,
            "gameCount": 1,
            "startingSide": "blue",
            "playerSide": "blue",
            "bluePicks": ["Valhein", "Hayate", "Toro", "Krixi", "Zuka"],
            "redPicks": ["Tel'Annas", "Yorn", "Thane", "Tulen", "Butterfly"],
            "blueBans": ["Murad"],
            "redBans": ["Florentino"],
            "playerEstimate": 50.0,
        }
        # Real clocks: the server does not trust versions more than a few minutes ahead of its own.
        t1 = int(time.time() * 1000)
        t0 = t1 - 3_600_000  # the second device's clock is an hour behind
        first = db.save_user_practice_history(user.id, {"entries": [base_entry], "updatedAt": t1}, t1)
        second_entry = {**base_entry, "id": "p-2", "signature": "s2|G1|red|...", "recordedAt": "2026-11-22T10:05:00Z"}
        merged = db.save_user_practice_history(user.id, {"entries": [second_entry], "updatedAt": t0}, t0)
        assert {e["id"] for e in merged["entries"]} == {"p-1", "p-2"}, "Practice merge dropped concurrent entry"
        assert merged["updatedAt"] > first["updatedAt"], "Practice merge failed to advance updatedAt monotonically"
        db.close()

    print("[PASS] Fail-Closed Admin & Sync Monotonic Revision Audit")


def audit_http_cache_and_frontend_bundle(server) -> None:
    dist_assets = ROOT_DIR / "src" / "frontend" / "dist" / "assets"
    bundle = next(iter(sorted(dist_assets.glob("*.js"))), None)
    client = server.client()
    try:
        expected = {"/avatars/Valhein.jpg": "public, max-age=86400", "/": "no-cache"}
        if bundle is not None:
            expected[f"/assets/{bundle.name}"] = "public, max-age=31536000, immutable"
        for path, cache_control in expected.items():
            reply = client.get(path)
            assert reply.status_code == 200, f"{path} returned {reply.status_code}"
            assert reply.headers.get("cache-control") == cache_control, (path, reply.headers.get("cache-control"))
    finally:
        client.close()

    assets_dir = ROOT_DIR / "src" / "frontend" / "dist-prod" / "assets"
    if assets_dir.is_dir():
        en_chunks = list(assets_dir.glob("englishMessages-*.js"))
        vendor_chunks = list(assets_dir.glob("react-vendor-*.js"))
        lucide_chunks = list(assets_dir.glob("createLucideIcon-*.js"))
        assert en_chunks, "Expected dynamic englishMessages-*.js chunk in src/frontend/dist-prod/assets"
        assert vendor_chunks, "Expected react-vendor-*.js chunk in src/frontend/dist-prod/assets"
        if lucide_chunks:
            assert lucide_chunks[0].stat().st_size < 25_000, (
                f"createLucideIcon chunk bloated ({lucide_chunks[0].stat().st_size} B); check eager i18n imports"
            )
    print("[PASS] HTTP Cache-Control & Frontend Bundle Split Audit")


def main() -> None:
    parser = argparse.ArgumentParser(description="Audit RoV architecture, DSA, SQLite plans, cache & leakage.")
    parser.add_argument("--skip-bench", action="store_true", help="Skip CPU inference latency timing")
    args = parser.parse_args()

    print("=" * 70)
    print("RoV Architecture, Data Structures & Best-Practice Auditor")
    print("=" * 70)
    from tests.rust_backend import RustServer

    audit_sqlite_query_plans()
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp, RustServer(Path(tmp) / "app.db") as server:
        audit_serving_latency(server, skip_bench=args.skip_bench)
        audit_http_cache_and_frontend_bundle(server)
    audit_ml_split_and_leakage_guard()
    audit_fail_closed_and_sync_merge()
    print("=" * 70)
    print("[OK] ALL ARCH-PERF & BEST-PRACTICE AUDITS PASSED!")
    print("=" * 70)


if __name__ == "__main__":
    main()
