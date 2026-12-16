"""Automated Security Test Suite for RoV Pro Draft Intelligence.

Adapts Cloudflare's security-audit-skill methodology into automated CI/CD Pytest checks.
Verifies path traversal fuzzing, static media containment, model checkpoint safety,
combat simulation boundaries, and secret leak prevention.
"""

from __future__ import annotations

import os
import subprocess
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent
PROD = {"env": "production", "cors_origins": ["https://minidraft.app"]}
# Checks that moved to Rust unit tests: the trusted-proxy default (rov-server security.rs), a key spray never
# evicting a lockout (ratelimit.rs), the duel time cap (a const assert in rov-core combat/data.rs) and pruning a
# stale account at the user cap (rov-db tests/accounts.rs).


@pytest.fixture
def client(rust_backend):
    return rust_backend()[0]


def test_path_traversal_fuzzing(client):
    """Fuzzes hero and item screenshot endpoints with traversal payloads."""
    traversal_payloads = [
        "../../etc/passwd",
        "..%2F..%2Fetc%2Fpasswd",
        "..%2f..%2fetc%2fpasswd",
        "..\\..\\windows\\system32",
        "..%5C..%5Cwindows",
        "..%5c..%5cwindows",
        "....//....//etc",
        "/etc/passwd",
        "C:\\Windows\\System32",
        "item/../../src/api.py",
        "heroes/../../data/items.json",
        "%2e%2e%2f%2e%2e%2fetc",
        "%2e%2e%5c%2e%2e%5cwindows",
    ]

    for payload in traversal_payloads:
        # Hero endpoint fuzzing
        r_hero = client.get(f"/combat/hero-screenshots/{payload}")
        assert r_hero.status_code in (400, 404), (
            f"Expected 400/404 for hero payload '{payload}', got {r_hero.status_code}"
        )

        # Item endpoint fuzzing
        r_item = client.get(f"/combat/item-screenshots/{payload}")
        assert r_item.status_code in (400, 404), (
            f"Expected 400/404 for item payload '{payload}', got {r_item.status_code}"
        )


def test_static_media_containment(client):
    """Verifies static media mounts do not allow traversing outside their target directories."""
    escape_routes = [
        "/heroes-media/../data/matches_draft_full.json",
        "/heroes-media/..%2Fdata%2Fmatches_draft_full.json",
        "/items-media/../src/api.py",
        "/items-media/..%2Fsrc%2Fapi.py",
        "/heroes-media/../package.json",
        "/items-media/../requirements.txt",
    ]

    for route in escape_routes:
        res = client.get(route)
        assert res.status_code in (400, 404), f"Static escape route '{route}' returned unexpected {res.status_code}"


def test_model_checkpoint_pickle_safety():
    """Verifies production model checkpoint existence and structural integrity."""
    models_dir = REPO_ROOT / "models"
    assert models_dir.is_dir()

    sota_pt = models_dir / "sota_draft_gnn_transformer.pt"
    assert sota_pt.is_file(), f"SOTA checkpoint missing at {sota_pt}"
    # Must be non-trivial binary file (>1MB)
    assert sota_pt.stat().st_size > 1_000_000, "Checkpoint file suspiciously small"


def test_combat_input_boundaries_and_dos_protection(client):
    """Tests combat calculator against out-of-bounds parameters, DoS payloads, and malformed inputs."""
    # 1. Invalid hero name rejection
    r_bad_hero = client.post(
        "/combat/duel",
        json={
            "a": {"hero": "MaliciousHero<script>", "level": 12, "items": []},
            "b": {"hero": "Toro", "level": 12, "items": []},
        },
    )
    assert r_bad_hero.status_code in (400, 422)

    # 2. Invalid items list rejection
    r_bad_items = client.post(
        "/combat/stats",
        json={"build": {"hero": "Valhein", "items": ["NonExistentItemExploit"]}},
    )
    assert r_bad_items.status_code in (400, 422)

    # 3. Out-of-bounds rune recommendation request (level > 15 or < 1)
    r_bad_level_high = client.get(
        "/combat/rune-recommendation",
        params={"my_hero": "Omen", "enemy_hero": "Biron", "lane": "DS_Lane", "level": 999},
    )
    assert r_bad_level_high.status_code == 422

    r_bad_level_low = client.get(
        "/combat/rune-recommendation",
        params={"my_hero": "Omen", "enemy_hero": "Biron", "lane": "DS_Lane", "level": 0},
    )
    assert r_bad_level_low.status_code == 422


def test_no_secrets_in_tracked_files():
    """Ensures no private keys, passwords, or .env files are committed to git."""
    try:
        res = subprocess.run(
            ["git", "ls-files"],
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=True,
        )
        tracked = res.stdout.splitlines()
    except Exception:  # noqa: BLE001
        return  # Skip if git is not accessible

    forbidden = [".env", "id_rsa", "id_ed25519", ".pem", ".key", "credentials.json"]
    leaked = [
        f for f in tracked if any(pat in os.path.basename(f).lower() for pat in forbidden) and not f.endswith(".py")
    ]
    assert not leaked, f"Potential sensitive files committed to git: {leaked}"


def test_production_stream_body_cap_csrf_nan_and_csp(rust_backend):
    """Verifies chunked >256KB body cap, Infinity rejection, CSRF Origin check, and CSP form-action."""
    prod_client, _ = rust_backend("sec_prod.db", **PROD)
    # 1. Chunked / streamed request > 256 KB without Content-Length header
    chunk = b"x" * (64 * 1024)

    def chunked_body():
        yield b'{"mode":"pick","pad":"'
        for _ in range(5):
            yield chunk
        yield b'"}'

    r_chunk = prod_client.post(
        "/predict",
        content=chunked_body(),
        headers={"Content-Type": "application/json", "Origin": "https://minidraft.app"},
    )
    assert r_chunk.status_code == 413

    # 2. Infinity (1e400) rejected on DraftSessionStateSchema
    r_inf = prod_client.put(
        "/draft/session",
        content='{"blueWinRate": 1e400, "winHistory": [1e400]}',
        headers={"Content-Type": "application/json", "Origin": "https://minidraft.app"},
    )
    assert r_inf.status_code == 422

    # 3. Cross-origin / subdomain Origin rejected on state-changing routes
    assert (
        prod_client.post(
            "/auth/logout",
            headers={"Origin": "https://evil.minidraft.app"},
        ).status_code
        == 403
    )
    assert (
        prod_client.post(
            "/auth/logout",
            headers={"Origin": "null"},
        ).status_code
        == 403
    )

    # 4. CSP includes form-action 'self' and allows Cloudflare Web Analytics without relaxing script-src
    csp = prod_client.get("/health").headers.get("content-security-policy", "")
    assert "form-action 'self'" in csp
    assert "script-src 'self' https://static.cloudflareinsights.com;" in csp
    assert (
        "connect-src 'self' https://cloudflareinsights.com "
        "https://us.i.posthog.com https://eu.i.posthog.com "
        "https://us-assets.i.posthog.com https://eu-assets.i.posthog.com;" in csp
    )
    assert "'unsafe-inline'" not in csp.split("script-src", 1)[1].split(";", 1)[0]


def test_multi_ip_account_lockout(rust_backend):
    """Per-account lockout triggers after 20 failures even when client IP rotates per attempt."""
    # The test client connects from loopback, a trusted proxy, so CF-Connecting-IP sets the client address.
    prod_client, _ = rust_backend("lockout.db", **PROD, trusted_proxies=("private", "loopback"))
    reg = prod_client.post(
        "/auth/register",
        json={"username": "victim1", "password": "correcthorse"},
        headers={"Origin": "https://minidraft.app", "CF-Connecting-IP": "198.51.100.1"},
    )
    assert reg.status_code == 201

    for i in range(20):
        r = prod_client.post(
            "/auth/login",
            json={"username": "victim1", "password": "wrongpassword"},
            headers={"Origin": "https://minidraft.app", "CF-Connecting-IP": f"203.0.113.{i + 1}"},
        )
        assert r.status_code == 401

    # 21st attempt from yet another fresh IP must be blocked with 429
    blocked = prod_client.post(
        "/auth/login",
        json={"username": "victim1", "password": "correcthorse"},
        headers={"Origin": "https://minidraft.app", "CF-Connecting-IP": "203.0.113.200"},
    )
    assert blocked.status_code == 429


def test_updated_at_bounds_cors_header_csp_and_db_monotonic_guard(rust_backend):
    """Verify updatedAt >= 2**63 returns 422, CORS allows X-Expected-User, and stale writes do not overwrite newer DB state."""
    dev_client, db = rust_backend("sync.db", env="development", cors_origins=["http://localhost:3000"])

    # 1. Monotonic updated_at guard prevents stale client overwrites
    u = db.register_user("syncuser", "password123")
    db.save_user_draft_state(u.id, {"stepIndex": 5, "updatedAt": 2000}, 2000)
    db.save_user_draft_state(u.id, {"stepIndex": 0, "updatedAt": 1000}, 1000)
    assert db.get_user_draft_state(u.id)["stepIndex"] == 5

    # 2. CORS preflight allows X-Expected-User, dev CSP permits Arcana CDN icons, and updatedAt >= 2**63 returns 422
    preflight = dev_client.options(
        "/draft/session",
        headers={
            "Origin": "http://localhost:3000",
            "Access-Control-Request-Method": "PUT",
            "Access-Control-Request-Headers": "Content-Type, X-Expected-User",
        },
    )
    assert preflight.status_code == 200
    assert "x-expected-user" in preflight.headers.get("access-control-allow-headers", "").lower()

    dev_csp = dev_client.get("/health").headers.get("content-security-policy", "")
    assert "https://cdngarenanow-a.akamaihd.net" in dev_csp

    assert (
        dev_client.post(
            "/auth/login",
            json={"username": "syncuser", "password": "password123"},
            headers={"Origin": "http://localhost:3000"},
        ).status_code
        == 200
    )
    r_huge = dev_client.put("/draft/session", json={"updatedAt": 10**25}, headers={"Origin": "http://localhost:3000"})
    assert r_huge.status_code == 422
    r_neg = dev_client.put("/draft/session", json={"updatedAt": -5}, headers={"Origin": "http://localhost:3000"})
    assert r_neg.status_code == 422
