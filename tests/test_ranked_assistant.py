"""Ranked Assistant on the Rust server: request checks, the endpoint and the synced comfort-pick pool.

The scoring rules (safe first picks, lane marginals, pools, insight floors, matchups, rework cut-offs, the live
model blend) are Rust tests in server/rov-core/tests/ranked_rules.rs; ranked_parity.rs checks whole replies
against the Python scorer.
"""

import csv

import pytest

from src.ml.hero_releases import HERO_REWORKS, NEW_HERO_RELEASES
from tests.rust_backend import ROOT, fresh_ip

RANKED_POOL_LANE_LIMIT = 10


@pytest.mark.parametrize(
    "patch",
    [
        {"enemy_picks": ["Riktor", "Richter"]},
        {"ally_picks": ["Arthur"], "enemy_picks": ["Mortos"]},
        {"enemy_picks": ["Paine"] * 6},
        {"ally_picks": ["Thane"] * 5},
        {"enemy_pick_lanes": {"Paine": "Mid"}},
        {"enemy_picks": ["Paine", "Grakk"], "enemy_pick_lanes": {"Paine": "Mid", "Grakk": "Mid"}},
        {"top_k": 2},
    ],
)
def test_ranked_counts_and_alias_conflicts_are_rejected(shared_backend, patch):
    client, _ = shared_backend
    response = client.post("/predict/ranked", json={"position": "Mid", **patch}, headers=fresh_ip())
    assert response.status_code == 422


def test_ranked_endpoint_accepts_guest_and_rejects_unknown_hero(shared_backend):
    client, _ = shared_backend
    response = client.post("/predict/ranked", json={"position": "Mid"}, headers=fresh_ip())
    assert response.status_code == 200
    assert response.json()["position"] == "Mid"
    invalid = client.post(
        "/predict/ranked", json={"position": "Mid", "enemy_picks": ["Unknown Ranked hero"]}, headers=fresh_ip()
    )
    assert invalid.status_code == 422


def test_new_and_reworked_heroes_have_their_own_presence_window():
    """Only heroes released or reworked inside the data window are rated on fewer games."""
    with (ROOT / "data" / "hero_draft_stats.csv").open(encoding="utf-8-sig", newline="") as f:
        stats = {row["name"]: row for row in csv.DictReader(f)}
    evita = stats["Evita"]
    assert float(evita["eligible_presence_pct"]) > 2 * float(evita["presence_pct"])
    special = {*NEW_HERO_RELEASES, *HERO_REWORKS}
    legacy = [row for name, row in stats.items() if name not in special]
    assert all(float(row["eligible_presence_pct"]) == float(row["presence_pct"]) for row in legacy)


def test_ranked_pool_sync_isolated_from_tournament_hero_pools(rust_backend):
    client, db = rust_backend("ranked_sync.db")
    client.headers.update(fresh_ip())

    assert client.get("/draft/ranked-pool").status_code == 401
    reg = client.post("/auth/register", json={"username": "rank_sync_user", "password": "strong-password-123"})
    assert reg.status_code == 201

    initial = client.get("/draft/ranked-pool")
    assert initial.status_code == 200
    assert initial.headers.get("Cache-Control") == "no-store"
    assert initial.json()["updated_at"] == 0

    mismatch = client.get("/draft/ranked-pool", headers={"X-Expected-User": "other_user"})
    assert mismatch.status_code == 409

    payload = {
        "position": "Mid",
        "mode": "only",
        "lanes": {"Mid": ["Liliana", "Krixi"], "DS_Lane": ["Florentino"]},
    }
    mismatch_put = client.put("/draft/ranked-pool", json=payload, headers={"X-Expected-User": "other_user"})
    assert mismatch_put.status_code == 409

    saved = client.put("/draft/ranked-pool", json=payload)
    assert saved.status_code == 200
    data = saved.json()
    assert data["position"] == "Mid"
    assert data["mode"] == "only"
    assert data["lanes"]["Mid"] == ["Liliana", "Krixi"]
    assert data["lanes"]["DS_Lane"] == ["Florentino"]
    assert data["updated_at"] > 0

    reloaded = client.get("/draft/ranked-pool")
    assert reloaded.status_code == 200
    assert reloaded.json()["lanes"]["Mid"] == ["Liliana", "Krixi"]

    # Comfort picks hold up to RANKED_POOL_LANE_LIMIT (10) heroes per lane.
    hero_names = sorted(client.get("/heroes").json()["heroes"])
    ten = hero_names[:RANKED_POOL_LANE_LIMIT]
    version = data["updated_at"]
    full = client.put("/draft/ranked-pool", json={**payload, "lanes": {"Mid": ten}, "base_updated_at": version})
    assert full.status_code == 200
    assert full.json()["lanes"]["Mid"] == ten
    assert client.get("/draft/ranked-pool").json()["lanes"]["Mid"] == ten
    version = full.json()["updated_at"]
    too_many = hero_names[: RANKED_POOL_LANE_LIMIT + 1]
    assert client.put("/draft/ranked-pool", json={**payload, "lanes": {"Mid": too_many}}).status_code == 422
    assert client.put("/draft/ranked-pool", json={**payload, "base_updated_at": version}).status_code == 200

    # The tournament hero_pools table stays untouched.
    user = db.authenticate_user("rank_sync_user", "strong-password-123")
    assert user is not None
    tourn_pools = db.list_hero_pools(user.id)
    assert tourn_pools["personal"] == [] and tourn_pools["team"] == []
