"""The /combat/duel route with independent builds and a wall scenario, on the Rust server.

The mechanics (build presets and stage budgets, wall traversal, Yan Ultimate recast ranks, Skud S2 speed,
refunds and misses) are Rust tests in server/rov-core/tests/combat_rules.rs.
"""

from tests.rust_backend import fresh_ip


def test_combat_duel_route_accepts_independent_builds_and_wall_scenario(shared_backend):
    client, _ = shared_backend
    resp = client.post(
        "/combat/duel",
        json={
            "a": {
                "hero": "Yan",
                "level": 15,
                "items": ["Gilded Greaves", "Spear of Longinus", "Omni Arms"],
                "arcana": {"Onslaught": 10},
            },
            "b": {
                "hero": "Baldum",
                "level": 15,
                "items": ["Sonic Boots", "Shield of the Lost", "Mail of Pain"],
                "arcana": {"Golden Body": 10},
            },
            "scenario": {
                "terrain_type": "wall_test",
                "label": "abstract_api_wall_duel",
                "pos_a": [2.0, 0.0],
                "pos_b": [7.5, 0.0],
                "walls": [{"x_min": 3.0, "y_min": -4.0, "x_max": 6.2, "y_max": 4.0, "label": "thick_wall"}],
            },
        },
        headers=fresh_ip(),
    )
    assert resp.status_code == 200, resp.text
    sim = resp.json()["simulation"]
    assert sim["terrain"]["label"] == "abstract_api_wall_duel"
    assert isinstance(sim["terrain"]["wall_events"], list)
