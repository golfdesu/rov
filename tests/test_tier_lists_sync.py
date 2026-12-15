"""Cross-device Tier Lists sync endpoint tests (subscriber-gated)."""

import pytest
from fastapi.testclient import TestClient

from src.backend import api
from src.backend.db import SESSION_COOKIE_NAME

ORIGIN = {"Origin": "http://localhost:3000"}


def _sample_payload(updated_at: int = 1000, title: str = "Jungle Meta", base_updated_at: int | None = None) -> dict:
    body = {
        "lists": [
            {
                "id": "tl-1",
                "title": title,
                "subtitle": "RPL",
                "rows": [
                    {"id": "tier-s-plus", "label": "S+", "color": "gold", "heroes": ["Nakroth"]},
                    {"id": "tier-s", "label": "S", "color": "amber", "heroes": ["Edras"]},
                ],
                "updatedAt": updated_at,
            }
        ],
        "activeId": "tl-1",
        "updatedAt": updated_at,
    }
    if base_updated_at is not None:
        body["baseUpdatedAt"] = base_updated_at
    return body


@pytest.fixture
def tier_sync_env(tmp_path, monkeypatch):
    monkeypatch.setattr(api.config, "env", "development")
    monkeypatch.setattr(api.config, "stripe_secret_key", "sk_test_tier_sync")
    monkeypatch.setattr(api.config, "stripe_webhook_secret", "whsec_tier_sync")
    monkeypatch.setattr(api.config.paths, "app_db_path", tmp_path / "tier_sync.db")
    db = api.get_user_db()
    with TestClient(api.app, base_url="http://localhost:8000") as client:
        yield client, db


def test_tier_lists_sync_requires_auth_and_active_subscription(tier_sync_env):
    client, db = tier_sync_env

    # Guest is rejected with 401
    assert client.get("/tier-lists").status_code == 401
    assert client.put("/tier-lists", headers=ORIGIN, json=_sample_payload()).status_code == 401

    # Free signed-in account is rejected with 403
    free_user = db.register_user("free_tier_user", "secret-pw")
    client.cookies.set(SESSION_COOKIE_NAME, db.create_session(free_user.id))
    r_get = client.get("/tier-lists")
    assert r_get.status_code == 403
    assert r_get.json()["detail"]["code"] == "tier_list_sync_requires_pass"

    r_put = client.put("/tier-lists", headers=ORIGIN, json=_sample_payload())
    assert r_put.status_code == 403
    assert r_put.json()["detail"]["code"] == "tier_list_sync_requires_pass"


@pytest.mark.parametrize("tier", ["pro", "duo", "team_pro"])
def test_tier_lists_sync_roundtrip_and_conflict_for_subscribers(tier_sync_env, tier):
    client, db = tier_sync_env
    user = db.register_user(f"sub_{tier}", "secret-pw")
    db.grant_pass(user.id, tier, 30)
    client.cookies.set(SESSION_COOKIE_NAME, db.create_session(user.id))

    initial = client.get("/tier-lists")
    assert initial.status_code == 200
    assert initial.json()["lists"] == []

    saved = client.put("/tier-lists", headers=ORIGIN, json=_sample_payload(updated_at=2000, title="Pro Meta"))
    assert saved.status_code == 200
    assert saved.json()["lists"][0]["title"] == "Pro Meta"
    assert saved.json()["updatedAt"] == 2000

    loaded = client.get("/tier-lists")
    assert loaded.status_code == 200
    assert loaded.json()["lists"][0]["rows"][0]["heroes"] == ["Nakroth"]

    # Stale baseUpdatedAt raises 409 with current server snapshot
    conflict = client.put(
        "/tier-lists",
        headers=ORIGIN,
        json=_sample_payload(updated_at=3000, title="Stale Overwrite", base_updated_at=1000),
    )
    assert conflict.status_code == 409
    detail = conflict.json()["detail"]
    assert detail["code"] == "stale_tier_lists"
    assert detail["current"]["lists"][0]["title"] == "Pro Meta"


def test_tier_lists_sync_rejects_excessive_lists(tier_sync_env):
    client, db = tier_sync_env
    user = db.register_user("bound_checker", "secret-pw")
    db.grant_pass(user.id, "pro", 30)
    client.cookies.set(SESSION_COOKIE_NAME, db.create_session(user.id))

    too_many = _sample_payload()
    base_list = too_many["lists"][0]
    too_many["lists"] = [{**base_list, "id": f"tl-{i}"} for i in range(31)]
    res = client.put("/tier-lists", headers=ORIGIN, json=too_many)
    assert res.status_code == 422
