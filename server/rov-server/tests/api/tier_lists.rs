//! Cross-device Tier Lists sync, subscriber-gated (moved from the old tests/test_tier_lists_sync.py).

use serde_json::{Value, json};

use crate::common::TestApp;

const ORIGIN: (&str, &str) = ("Origin", "http://localhost:3000");

fn sample(updated_at: i64, title: &str, base_updated_at: Option<i64>) -> Value {
    let mut body = json!({
        "lists": [{
            "id": "tl-1",
            "title": title,
            "subtitle": "RPL",
            "rows": [
                {"id": "tier-s-plus", "label": "S+", "color": "gold", "heroes": ["Nakroth"]},
                {"id": "tier-s", "label": "S", "color": "amber", "heroes": ["Edras"]},
            ],
            "updatedAt": updated_at,
        }],
        "activeId": "tl-1",
        "updatedAt": updated_at,
    });
    if let Some(base) = base_updated_at {
        body["baseUpdatedAt"] = json!(base);
    }
    body
}

fn tier_sync_app() -> TestApp {
    TestApp::with(|c| {
        c.stripe_secret_key = "sk_test_tier_sync".into();
        c.stripe_webhook_secret = "whsec_tier_sync".into();
    })
}

#[test]
fn test_tier_lists_sync_requires_auth_and_active_subscription() {
    let app = tier_sync_app();
    let mut guest = app.client();
    // Guest is rejected with 401
    assert_eq!(guest.get("/tier-lists").status, 401);
    assert_eq!(guest.send_json("PUT", "/tier-lists", &sample(1000, "Jungle Meta", None), &[ORIGIN]).status, 401);

    // Free signed-in account is rejected with 403
    let free = app.db().register_user("free_tier_user", "secret-pw", None).unwrap();
    let mut client = app.signed_in(free.id);
    let r_get = client.get("/tier-lists");
    assert_eq!(r_get.status, 403);
    assert_eq!(r_get.json()["detail"]["code"], "tier_list_sync_requires_pass");
    let r_put = client.send_json("PUT", "/tier-lists", &sample(1000, "Jungle Meta", None), &[ORIGIN]);
    assert_eq!(r_put.status, 403);
    assert_eq!(r_put.json()["detail"]["code"], "tier_list_sync_requires_pass");
}

#[test]
fn test_tier_lists_sync_roundtrip_and_conflict_for_subscribers() {
    for tier in ["pro", "duo", "team_pro"] {
        let app = tier_sync_app();
        let user = app.db().register_user(&format!("sub_{tier}"), "secret-pw", None).unwrap();
        app.db().grant_pass(user.id, tier, 30).unwrap();
        let mut client = app.signed_in(user.id);

        let initial = client.get("/tier-lists");
        assert_eq!(initial.status, 200, "{tier}");
        assert_eq!(initial.json()["lists"], json!([]));

        let saved = client.send_json("PUT", "/tier-lists", &sample(2000, "Pro Meta", None), &[ORIGIN]);
        assert_eq!(saved.status, 200, "{tier}: {}", saved.text());
        assert_eq!(saved.json()["lists"][0]["title"], "Pro Meta");
        assert_eq!(saved.json()["updatedAt"], json!(2000));

        let loaded = client.get("/tier-lists");
        assert_eq!(loaded.status, 200);
        assert_eq!(loaded.json()["lists"][0]["rows"][0]["heroes"], json!(["Nakroth"]));

        // Stale baseUpdatedAt raises 409 with current server snapshot
        let conflict = client.send_json("PUT", "/tier-lists", &sample(3000, "Stale Overwrite", Some(1000)), &[ORIGIN]);
        assert_eq!(conflict.status, 409, "{tier}");
        let detail = &conflict.json()["detail"];
        assert_eq!(detail["code"], "stale_tier_lists");
        assert_eq!(detail["current"]["lists"][0]["title"], "Pro Meta");
    }
}

#[test]
fn test_tier_lists_sync_rejects_excessive_lists() {
    let app = tier_sync_app();
    let user = app.db().register_user("bound_checker", "secret-pw", None).unwrap();
    app.db().grant_pass(user.id, "pro", 30).unwrap();
    let mut client = app.signed_in(user.id);
    let mut too_many = sample(1000, "Jungle Meta", None);
    let base = too_many["lists"][0].clone();
    too_many["lists"] = (0..31)
        .map(|i| {
            let mut l = base.clone();
            l["id"] = json!(format!("tl-{i}"));
            l
        })
        .collect();
    assert_eq!(client.send_json("PUT", "/tier-lists", &too_many, &[ORIGIN]).status, 422);
}
