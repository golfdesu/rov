//! Pass and account rules that need a settable clock or a small user cap.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Arc;

use rov_db::{FixedTokens, TestClock, UserDatabase};
use serde_json::{Value, json};

const DAY: i64 = 86_400;

fn temp_db(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("rov-db-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir.join("app.db")
}

fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64
}

fn open(path: &PathBuf, max_users: i64, clock: &Arc<TestClock>) -> UserDatabase {
    UserDatabase::with_sources(path, max_users, clock.clone(), Arc::new(FixedTokens::default()))
}

fn pay(db: &UserDatabase, user_id: i64, tier: &str, days: i64) {
    let order =
        db.reserve_billing_order(user_id, tier, days, 5900, "thb", "promptpay", "http://localhost:3000").unwrap();
    let id = order["id"].as_str().unwrap().to_string();
    db.settle_billing_order(&id, &format!("cs_{id}"), 5900, "thb", "promptpay", Some(&format!("pi_{id}"))).unwrap();
}

fn user(db: &UserDatabase, name: &str) -> i64 {
    db.register_user(name, "secret1234", None).unwrap().id
}

#[test]
fn pass_gifts_are_private_expiring_and_claimable_once() {
    let path = temp_db("pass-gifts");
    let now = now();
    let clock = Arc::new(TestClock::new(now as f64));
    let db = open(&path, rov_db::MAX_USERS_DEFAULT, &clock);
    let recipient = user(&db, "gift_recipient");
    let other = user(&db, "gift_other");
    for (id, name, tier, days, reason) in [
        (None, None, "pro", 7, None),
        (Some(recipient), Some("gift_recipient"), "pro", 7, None),
        (Some(99999), None, "pro", 7, None),
        (None, Some("missing_user"), "pro", 7, None),
        (Some(recipient), None, "unknown", 7, None),
        (Some(recipient), None, "pro", 0, None),
        (Some(recipient), None, "pro", 91, None),
    ] {
        assert!(db.create_pass_gift(None, id, name, tier, days, reason).is_err());
    }
    assert!(db.create_pass_gift(None, Some(recipient), None, "pro", 7, Some(&"ก".repeat(301))).is_err());
    let first = db.create_pass_gift(Some(other), None, Some("@GIFT_RECIPIENT"), "pro", 7, Some("private")).unwrap();
    let second = db.create_pass_gift(None, Some(recipient), None, "pro", 3, None).unwrap();
    let first_id = first["id"].as_i64().unwrap();
    let second_id = second["id"].as_i64().unwrap();
    assert_eq!(first["claim_by"], now + 30 * DAY);
    assert!(db.user_pass_status(recipient).unwrap().is_none());
    assert_eq!(
        db.pending_pass_gift(recipient, now).unwrap().unwrap(),
        json!({
            "id": first_id, "tier": "pro", "days": 7, "claim_by": now + 30 * DAY,
            "blocked_reason": null, "blocked_until": null,
        })
        .as_object()
        .unwrap()
        .clone()
    );
    assert!(db.pending_pass_gift(other, now).unwrap().is_none());
    assert_eq!(db.claim_pass_gift(other, first_id).unwrap_err().to_string(), "gift_not_found");
    let claimed = db.claim_pass_gift(recipient, first_id).unwrap();
    assert_eq!(claimed["expires_at"], now + 7 * DAY);
    assert_eq!(claimed["source"], "gift");
    assert_eq!(db.claim_pass_gift(recipient, first_id).unwrap_err().to_string(), "gift_already_claimed");
    assert_eq!(db.pending_pass_gift(recipient, now).unwrap().unwrap()["id"], second_id);
    clock.set((now + 30 * DAY) as f64);
    assert!(db.pending_pass_gift(recipient, db.now()).unwrap().is_none());
    assert_eq!(db.claim_pass_gift(recipient, second_id).unwrap_err().to_string(), "gift_expired");
}

#[test]
fn pass_gift_creation_sends_a_private_unread_bilingual_inbox_message() {
    let path = temp_db("pass-gift-inbox");
    let clock = Arc::new(TestClock::new(bangkok(2026, 12, 22, 12) as f64));
    let db = open(&path, rov_db::MAX_USERS_DEFAULT, &clock);
    let recipient = user(&db, "gift_recipient");
    let other = user(&db, "gift_other");
    let seed = db.create_inbox_message(Some(other), "billing", "Seed", "Seed", Some(other), None, None).unwrap();
    let gift = db.create_pass_gift(Some(other), Some(recipient), None, "pro", 7, Some("private compensation")).unwrap();
    let gift_id = gift["id"].as_i64().unwrap();
    let (messages, unread) = db.get_inbox_messages(Some(recipient), 10).unwrap();
    assert_eq!((messages.len(), unread), (1, 1));
    let message = &messages[0];
    assert_ne!(message["id"], gift["id"]);
    assert_eq!(message["category"], "billing");
    assert_eq!(message["is_read"], false);
    assert_eq!(message["is_broadcast"], false);
    assert_eq!(message["title"], "You have a gift from the MiniDraft team");
    assert_eq!(
        message["body"],
        "You received a 7-day Pro gift. Check your claim status in Profile or Plans before 2027-01-21 12:00 (UTC+7)."
    );
    assert_eq!(message["title_th"], "คุณได้รับของขวัญจากทีมงาน");
    assert_eq!(
        message["body_th"],
        "คุณได้รับแพ็ก Pro ฟรี 7 วัน ตรวจสอบสิทธิ์และกดรับได้ที่หน้าโปรไฟล์หรือแพ็กเกจ ก่อน 2027-01-21 12:00 (UTC+7)"
    );
    assert!(!json!(message).to_string().contains("private compensation"));
    let (other_messages, _) = db.get_inbox_messages(Some(other), 10).unwrap();
    assert_eq!(other_messages.len(), 1);
    assert_eq!(other_messages[0]["id"], seed["id"]);
    assert!(db.get_inbox_messages(None, 10).unwrap().0.is_empty());

    let conn = rusqlite::Connection::open(&path).unwrap();
    let stored_id: i64 =
        conn.query_row("SELECT id FROM pass_gifts WHERE user_id = ?", [recipient], |r| r.get(0)).unwrap();
    assert_eq!(stored_id, gift_id);
    let (target, dedupe): (i64, String) = conn
        .query_row(
            "SELECT target_user_id, dedupe_key FROM inbox_messages WHERE id = ?",
            [message["id"].as_i64().unwrap()],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(target, recipient);
    assert_eq!(dedupe, format!("pass_gift:{gift_id}"));

    db.grant_pass(recipient, "duo", 30).unwrap();
    assert_eq!(
        db.create_pass_gift(None, Some(recipient), None, "pro", 7, None).unwrap_err().to_string(),
        "recipient_duo_transition"
    );
    let count: i64 = conn.query_row("SELECT COUNT(*) FROM inbox_messages", [], |r| r.get(0)).unwrap();
    assert_eq!(count, 2);
}

#[test]
fn pass_gifts_extend_pro_without_extending_paid_time_and_respect_group_passes() {
    let path = temp_db("gift-stacking");
    let now = now();
    let clock = Arc::new(TestClock::new(now as f64));
    let db = open(&path, rov_db::MAX_USERS_DEFAULT, &clock);
    let pro = user(&db, "gift_pro");
    let owner = user(&db, "gift_owner");
    let member = user(&db, "gift_member");
    let gift = |uid| db.create_pass_gift(None, Some(uid), None, "pro", 7, None).unwrap()["id"].as_i64().unwrap();
    let owner_gift = gift(owner);
    let member_gift = gift(member);
    pay(&db, pro, "pro", 7);
    db.grant_pass(owner, "duo", 30).unwrap();
    db.invite_team_member(owner, "gift_member").unwrap();
    db.respond_to_team_invite(member, owner, true).unwrap();
    let pro_gift = gift(pro);
    assert_eq!(db.claim_pass_gift(pro, pro_gift).unwrap()["expires_at"], now + 14 * DAY);
    assert_eq!(db.user_pass_status(pro).unwrap().unwrap().source, "paid");
    clock.set((now + 7 * DAY) as f64);
    assert_eq!(db.user_pass_status(pro).unwrap().unwrap().source, "gift");
    for (uid, id, code, create_code) in [
        (owner, owner_gift, "duo_transition", "recipient_duo_transition"),
        (member, member_gift, "group_member", "recipient_group_member"),
    ] {
        assert_eq!(db.create_pass_gift(None, Some(uid), None, "pro", 7, None).unwrap_err().to_string(), create_code);
        assert_eq!(db.claim_pass_gift(uid, id).unwrap_err().to_string(), code);
        let pending = db.pending_pass_gift(uid, db.now()).unwrap().unwrap();
        assert_eq!(pending["id"], id);
        assert_eq!(pending["blocked_reason"], code);
        assert_eq!(pending["blocked_until"], now + 30 * DAY);
        assert_eq!(db.user_pass_status(uid).unwrap().unwrap().tier, "duo");
    }
    // Leaving the group makes the waiting gift claimable again within claim_by.
    clock.set((now + 20 * DAY) as f64);
    db.manage_team_member(owner, member, false).unwrap();
    let pending = db.pending_pass_gift(member, db.now()).unwrap().unwrap();
    assert_eq!(pending["id"], member_gift);
    assert_eq!(pending["blocked_reason"], Value::Null);
    assert_eq!(pending["blocked_until"], Value::Null);
}

#[test]
fn group_pass_gifts_activate_extend_and_upgrade_using_grant_rules() {
    let path = temp_db("group-pass-gifts");
    let now = now();
    let clock = Arc::new(TestClock::new(now as f64));
    let db = open(&path, rov_db::MAX_USERS_DEFAULT, &clock);
    let gift = |uid, tier| db.create_pass_gift(None, Some(uid), None, tier, 7, None).unwrap()["id"].as_i64().unwrap();
    for (tier, name) in [("duo", "gift_duo"), ("business", "gift_business")] {
        let uid = user(&db, name);
        for total in [7, 14] {
            let claimed = db.claim_pass_gift(uid, gift(uid, tier)).unwrap();
            assert_eq!(claimed["tier"], tier);
            assert_eq!(claimed["source"], "gift");
            assert_eq!(claimed["expires_at"], now + total * DAY);
        }
        if tier == "business" {
            assert_eq!(
                db.create_pass_gift(None, Some(uid), None, "duo", 7, None).unwrap_err().to_string(),
                "recipient_has_higher_tier"
            );
            let member = user(&db, "business_gift_member");
            db.invite_team_member(uid, "business_gift_member").unwrap();
            db.respond_to_team_invite(member, uid, true).unwrap();
            assert_eq!(
                db.create_pass_gift(None, Some(member), None, "business", 7, None).unwrap_err().to_string(),
                "recipient_group_member"
            );
        }
    }
    for (from, to, remaining, bonus, name) in
        [("pro", "duo", 7, 3, "pro_to_duo"), ("pro", "business", 7, 2, "pro_to_business")]
    {
        // A free pass converts like a purchase would.
        let uid = user(&db, name);
        db.grant_pass(uid, from, remaining).unwrap();
        let claimed = db.claim_pass_gift(uid, gift(uid, to)).unwrap();
        assert_eq!(claimed["tier"], to);
        assert_eq!(claimed["source"], "gift");
        assert_eq!(claimed["expires_at"], now + (7 + bonus) * DAY);
    }
    // Duo owners cannot switch to Business through a gift either.
    let duo_owner = user(&db, "duo_to_business");
    db.grant_pass(duo_owner, "duo", 30).unwrap();
    assert_eq!(
        db.create_pass_gift(None, Some(duo_owner), None, "business", 7, None).unwrap_err().to_string(),
        "recipient_duo_transition"
    );
}

#[test]
fn duo_owner_cannot_switch_tier_through_free_grant_or_gift() {
    let path = temp_db("duo-no-switch");
    let now = now();
    let clock = Arc::new(TestClock::new(now as f64));
    let db = open(&path, rov_db::MAX_USERS_DEFAULT, &clock);
    let owner = user(&db, "duo_switch_owner");
    let member = user(&db, "duo_switch_member");
    // Gift sent before the Duo pass became active waits with duo_transition.
    let waiting = db.create_pass_gift(None, Some(owner), None, "business", 7, None).unwrap()["id"].as_i64().unwrap();
    db.grant_pass(owner, "duo", 30).unwrap();
    db.invite_team_member(owner, "duo_switch_member").unwrap();
    db.respond_to_team_invite(member, owner, true).unwrap();

    assert_eq!(db.grant_pass(owner, "business", 7).unwrap_err().to_string(), "duo_transition");
    assert_eq!(db.grant_pass(owner, "pro", 7).unwrap_err().to_string(), "duo_transition");
    let member_pass = db.user_pass_status(member).unwrap().unwrap();
    assert_eq!((member_pass.tier.as_str(), member_pass.source.as_str()), ("duo", "team_member"));
    assert_eq!(
        db.create_pass_gift(None, Some(owner), None, "business", 7, None).unwrap_err().to_string(),
        "recipient_duo_transition"
    );
    let pending = db.pending_pass_gift(owner, now).unwrap().unwrap();
    assert_eq!(pending["id"], waiting);
    assert_eq!(pending["blocked_reason"], "duo_transition");
    assert_eq!(pending["blocked_until"], now + 30 * DAY);
    assert_eq!(db.claim_pass_gift(owner, waiting).unwrap_err().to_string(), "duo_transition");
}

#[test]
fn gifts_of_another_tier_wait_until_the_paid_days_end() {
    let path = temp_db("gift-paid-tier");
    let now = now();
    let clock = Arc::new(TestClock::new(now as f64));
    let db = open(&path, rov_db::MAX_USERS_DEFAULT, &clock);
    let uid = user(&db, "gift_paid_pro");
    let id = db.create_pass_gift(None, Some(uid), None, "duo", 7, None).unwrap()["id"].as_i64().unwrap();
    pay(&db, uid, "pro", 30); // bought after the gift was sent
    assert_eq!(db.claim_pass_gift(uid, id).unwrap_err().to_string(), "paid_pass_active");
    let pending = db.pending_pass_gift(uid, now).unwrap().unwrap();
    assert_eq!(pending["blocked_reason"], "paid_pass_active");
    assert_eq!(pending["blocked_until"], now + 30 * DAY);
    assert_eq!(
        db.create_pass_gift(None, Some(uid), None, "duo", 7, None).unwrap_err().to_string(),
        "recipient_paid_pass_active"
    );
    // A gift of the tier that was paid for only adds days and keeps them paid.
    let same = db.create_pass_gift(None, Some(uid), None, "pro", 5, None).unwrap()["id"].as_i64().unwrap();
    assert_eq!(db.claim_pass_gift(uid, same).unwrap()["expires_at"], now + 35 * DAY);
    let status = db.user_pass_status(uid).unwrap().unwrap();
    assert_eq!((status.tier.as_str(), status.source.as_str()), ("pro", "paid"));
}

#[test]
fn every_free_grant_is_in_the_ledger_with_its_source() {
    let path = temp_db("grant-ledger");
    let now = now();
    let clock = Arc::new(TestClock::new(now as f64));
    let db = open(&path, rov_db::MAX_USERS_DEFAULT, &clock);
    let (promo, by_hand, gifted) = (user(&db, "ledger_promo"), user(&db, "ledger_hand"), user(&db, "ledger_gift"));
    db.claim_free_pro_promo(promo, Some(now + 10 * DAY)).unwrap();
    assert_eq!(db.claim_free_pro_promo(promo, Some(now + 10 * DAY)).unwrap_err().to_string(), "promo_already_claimed");
    db.grant_support_pass(by_hand, "duo", 30, Some("refund for a closed order")).unwrap();
    let id = db.create_pass_gift(None, Some(gifted), None, "business", 7, Some("tournament")).unwrap()["id"]
        .as_i64()
        .unwrap();
    db.claim_pass_gift(gifted, id).unwrap();
    for (uid, kind, tier, days, source) in [
        (promo, "promo", "pro", 0, "promo_free"),
        (by_hand, "manual", "duo", 30, "manual"),
        (gifted, "gift", "business", 7, "gift"),
    ] {
        let rows = db.list_pass_grants(uid, 10).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!((rows[0]["kind"].as_str(), rows[0]["tier"].as_str()), (Some(kind), Some(tier)));
        assert_eq!(rows[0]["days"], days);
        assert_eq!(rows[0]["claimed_at"], now);
        assert_eq!(db.user_pass_status(uid).unwrap().unwrap().source, source);
    }
    assert_eq!(db.list_pass_grants(by_hand, 1).unwrap()[0]["reason"], "refund for a closed order");
    // A claimed campaign or support grant is not a gift waiting to be claimed.
    assert!(db.pending_pass_gift(promo, now).unwrap().is_none());
    assert!(db.pending_pass_gift(by_hand, now).unwrap().is_none());
}

#[test]
fn campaign_claims_move_into_the_grant_ledger() {
    let path = temp_db("promo-ledger-migration");
    let now = now();
    let clock = Arc::new(TestClock::new(now as f64));
    let db = open(&path, rov_db::MAX_USERS_DEFAULT, &clock);
    let (promo, ended, paid) = (user(&db, "old_promo"), user(&db, "old_promo_ended"), user(&db, "old_promo_paid"));
    pay(&db, paid, "duo", 30);
    db.close();
    {
        let conn = rusqlite::Connection::open(&path).unwrap();
        conn.execute_batch(
            "CREATE TABLE promo_claims (
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                promo_key TEXT NOT NULL, claimed_at INTEGER NOT NULL, PRIMARY KEY (user_id, promo_key)
             );
             ALTER TABLE billing_passes DROP COLUMN grant_source;",
        )
        .unwrap();
        let end = now + 5 * DAY;
        for uid in [promo, ended, paid] {
            conn.execute(
                "INSERT INTO promo_claims VALUES (?, ?, ?)",
                rusqlite::params![uid, format!("free_pro_{end}"), now - DAY],
            )
            .unwrap();
        }
        conn.execute("INSERT INTO billing_passes (user_id, tier, expires_at) VALUES (?, 'pro', ?)", (promo, end))
            .unwrap();
    }
    let upgraded = open(&path, rov_db::MAX_USERS_DEFAULT, &clock);
    upgraded.ensure_schema().unwrap();
    let conn = rusqlite::Connection::open(&path).unwrap();
    let gone: i64 =
        conn.query_row("SELECT COUNT(*) FROM sqlite_master WHERE name = 'promo_claims'", [], |r| r.get(0)).unwrap();
    assert_eq!(gone, 0);
    let moved: i64 = conn
        .query_row("SELECT COUNT(*) FROM pass_gifts WHERE kind = 'promo' AND claim_by = ?", [now + 5 * DAY], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(moved, 3);
    assert_eq!(upgraded.user_pass_status(promo).unwrap().unwrap().source, "promo_free");
    assert_eq!(upgraded.user_pass_status(paid).unwrap().unwrap().source, "paid");
    assert!(upgraded.user_pass_status(ended).unwrap().is_none());
    assert_eq!(
        upgraded.claim_free_pro_promo(promo, Some(now + 5 * DAY)).unwrap_err().to_string(),
        "promo_already_claimed"
    );
}

#[test]
fn migrates_pro_only_pass_gifts_and_preserves_existing_rows() {
    let path = temp_db("gift-tier-migration");
    let now = now();
    let clock = Arc::new(TestClock::new(now as f64));
    let db = open(&path, rov_db::MAX_USERS_DEFAULT, &clock);
    let uid = user(&db, "migration_recipient");
    db.close();
    {
        let conn = rusqlite::Connection::open(&path).unwrap();
        conn.execute_batch(
            "DROP TABLE pass_gifts;
             CREATE TABLE pass_gifts (
                id INTEGER PRIMARY KEY,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                tier TEXT NOT NULL CHECK (tier = 'pro'),
                days INTEGER NOT NULL CHECK (days BETWEEN 1 AND 90),
                reason TEXT CHECK (length(reason) <= 200),
                created_by_user_id INTEGER,
                created_at INTEGER NOT NULL,
                claim_by INTEGER NOT NULL,
                claimed_at INTEGER
             );
             CREATE INDEX idx_pass_gifts_user ON pass_gifts(user_id, created_at, id);",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO pass_gifts VALUES (1, ?, 'pro', 7, 'original gift', 3, ?, ?, NULL)",
            rusqlite::params![uid, now, now + 30 * DAY],
        )
        .unwrap();
    }
    let upgraded = open(&path, rov_db::MAX_USERS_DEFAULT, &clock);
    upgraded.ensure_schema().unwrap();
    assert_eq!(upgraded.pending_pass_gift(uid, now).unwrap().unwrap()["id"], 1);
    let business = upgraded.create_pass_gift(Some(3), Some(uid), None, "business", 7, None).unwrap();
    assert_eq!(business["id"], 2);
    upgraded.close();
    let reopened = open(&path, rov_db::MAX_USERS_DEFAULT, &clock);
    reopened.ensure_schema().unwrap();
    let conn = rusqlite::Connection::open(&path).unwrap();
    let row: (i64, i64, String, i64, String, i64, i64, i64, Option<i64>) = conn
        .query_row(
            "SELECT id, user_id, tier, days, reason, created_by_user_id, created_at, claim_by, claimed_at
             FROM pass_gifts WHERE id = 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?, r.get(8)?)),
        )
        .unwrap();
    assert_eq!(row, (1, uid, "pro".into(), 7, "original gift".into(), 3, now, now + 30 * DAY, None));
    assert_eq!(reopened.claim_pass_gift(uid, 1).unwrap()["tier"], "pro");
    assert_eq!(reopened.pending_pass_gift(uid, now).unwrap().unwrap()["id"], 2);
    assert_eq!(reopened.claim_pass_gift(uid, 2).unwrap()["tier"], "business");
}

#[test]
fn migrates_legacy_business_tier_and_settles_pending_payment() {
    let path = temp_db("business-tier-migration");
    let now = now();
    let clock = Arc::new(TestClock::new(now as f64));
    let db = open(&path, rov_db::MAX_USERS_DEFAULT, &clock);
    let owner = user(&db, "migration_owner");
    let member = user(&db, "migration_member");
    let invited = user(&db, "migration_invited");
    let recipient = user(&db, "migration_gift");
    let buyer = user(&db, "migration_buyer");
    db.close();

    // Recreate the immediately preceding schema, including the three-tier gift constraint.
    let tables = [
        "billing_passes",
        "billing_orders",
        "pass_gifts",
        "team_memberships",
        "team_invites",
        "team_history",
        "hero_pools",
    ];
    {
        let conn = rusqlite::Connection::open(&path).unwrap();
        conn.execute_batch("PRAGMA writable_schema = ON; PRAGMA user_version = 0;").unwrap();
        for table in tables {
            conn.execute("UPDATE sqlite_master SET sql = replace(sql, 'business', 'team_pro') WHERE name = ?", [table])
                .unwrap();
        }
    }
    let conn = rusqlite::Connection::open(&path).unwrap();
    conn.execute(
        "INSERT INTO billing_passes (user_id, tier, expires_at, paid_until) VALUES (?, 'team_pro', ?, ?)",
        rusqlite::params![owner, now + 90 * DAY, now + 30 * DAY],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO billing_orders (id, user_id, tier, days, amount, return_origin, created_at, status, stripe_session_id, stripe_payment_id, paid_at) \
         VALUES ('paid-order', ?, 'team_pro', 30, 23900, 'http://localhost:3000', ?, 'paid', 'cs_paid', 'pi_paid', ?)",
        rusqlite::params![owner, now - DAY, now - DAY],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO billing_orders (id, user_id, tier, days, amount, return_origin, created_at, status, stripe_session_id, stripe_payment_id, paid_at) \
         VALUES ('pending-order', ?, 'team_pro', 90, 56900, 'http://localhost:3000', ?, 'pending', 'cs_pending', NULL, NULL)",
        rusqlite::params![buyer, now],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO pass_gifts (id, user_id, tier, days, reason, created_by_user_id, created_at, claim_by, claimed_at) \
         VALUES (2, ?, 'team_pro', 7, 'unclaimed', ?, ?, ?, NULL)",
        rusqlite::params![recipient, owner, now, now + 30 * DAY],
    )
    .unwrap();
    conn.execute("INSERT INTO team_memberships VALUES (?, ?, 'team_pro')", (member, owner)).unwrap();
    conn.execute("INSERT INTO team_invites VALUES (?, ?, 'team_pro', ?)", (owner, invited, now + 90 * DAY)).unwrap();
    let game = json!({"team_tier":"team_pro", "nested":[{"tier":"team_pro", "name":"team_pro"}]});
    conn.execute(
        "INSERT INTO team_history VALUES (13, ?, 'team_pro', ?, 'source', ?)",
        (owner, member, game.to_string()),
    )
    .unwrap();
    conn.execute(
        "INSERT INTO hero_pools VALUES (7, ?, 'team', 'team_pro', 'My team', 'my team', '{}', ?)",
        (owner, now),
    )
    .unwrap();
    conn.execute(
        "INSERT INTO deleted_games VALUES (19, ?, ?, 'team', 'team_pro', ?, 'source', 'delete_game', ?, NULL)",
        (now, owner, member, game.to_string()),
    )
    .unwrap();
    // Compare every column on every migrated row, including IDs, paid time, amounts and constraints.
    let snapshot = |conn: &rusqlite::Connection, table: &str| {
        let mut stmt = conn.prepare(&format!("SELECT * FROM {table} ORDER BY rowid")).unwrap();
        let count = stmt.column_count();
        stmt.query_map([], |row| {
            (0..count).map(|i| row.get::<_, rusqlite::types::Value>(i)).collect::<Result<Vec<_>, _>>()
        })
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap()
    };
    let all_tables = tables.into_iter().chain(["deleted_games"]).collect::<Vec<_>>();
    let mut expected: Vec<_> = all_tables.iter().map(|table| snapshot(&conn, table)).collect();
    for rows in &mut expected {
        for row in rows {
            for value in row {
                if let rusqlite::types::Value::Text(text) = value {
                    if text == "team_pro" {
                        *text = "business".to_string();
                    } else if text == &game.to_string() {
                        *text = json!({"team_tier":"business", "nested":[{"tier":"business", "name":"team_pro"}]})
                            .to_string();
                    }
                }
            }
        }
    }
    drop(conn);

    for _ in 0..2 {
        let upgraded = open(&path, rov_db::MAX_USERS_DEFAULT, &clock);
        upgraded.ensure_schema().unwrap();
        let conn = rusqlite::Connection::open(&path).unwrap();
        for (table, rows) in all_tables.iter().zip(&expected) {
            assert_eq!(&snapshot(&conn, table), rows, "{table}");
            let sql: String =
                conn.query_row("SELECT sql FROM sqlite_master WHERE name = ?", [table], |r| r.get(0)).unwrap();
            assert!(!sql.contains("team_pro"));
        }
        assert_eq!(conn.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0)).unwrap(), "ok");
        assert!(!conn.prepare("PRAGMA foreign_key_check").unwrap().exists([]).unwrap());
        upgraded.close();
    }
    let upgraded = open(&path, rov_db::MAX_USERS_DEFAULT, &clock);
    upgraded
        .settle_billing_order("pending-order", "cs_pending", 56900, "thb", "promptpay", Some("pi_pending"))
        .unwrap();
    upgraded
        .settle_billing_order("pending-order", "cs_pending", 56900, "thb", "promptpay", Some("pi_pending"))
        .unwrap();
    let status = upgraded.user_pass_status(buyer).unwrap().unwrap();
    assert_eq!(status.tier, "business");
    assert_eq!(status.expires_at, now + 90 * DAY);
    assert_eq!(upgraded.claim_pass_gift(recipient, 2).unwrap()["tier"], "business");
}

#[test]
fn buying_pro_after_a_duo_expires_releases_the_stale_seat() {
    let path = temp_db("stale-duo-seat");
    let now = now();
    let clock = Arc::new(TestClock::new(now as f64));
    let db = open(&path, rov_db::MAX_USERS_DEFAULT, &clock);
    let alice = user(&db, "alice_owner");
    let bob = user(&db, "bob_member");
    let next = user(&db, "new_member");
    pay(&db, alice, "duo", 30);
    db.invite_team_member(alice, "bob_member").unwrap();
    db.respond_to_team_invite(bob, alice, true).unwrap();
    assert!(
        db.reserve_billing_order(bob, "pro", 30, 5900, "thb", "promptpay", "http://localhost:3000")
            .unwrap_err()
            .to_string()
            .contains("group_member")
    );
    clock.set((now + 31 * DAY) as f64);
    pay(&db, bob, "pro", 90);
    let own = db.user_pass_status(bob).unwrap().unwrap();
    pay(&db, alice, "duo", 30);
    let renewed = db.user_pass_status(bob).unwrap().unwrap();
    assert_eq!((renewed.tier, renewed.source, renewed.expires_at), ("pro".into(), "paid".into(), own.expires_at));
    let (active, _) = db.billing_summary(bob).unwrap();
    assert_eq!(active.unwrap()["tier"], "pro");
    db.reserve_billing_order(bob, "duo", 30, 5900, "thb", "promptpay", "http://localhost:3000").unwrap();
    db.invite_team_member(alice, "new_member").unwrap();
    db.respond_to_team_invite(next, alice, true).unwrap();
}

#[test]
fn quick_draft_saves_from_a_fast_clock_recognize_their_own_versions() {
    let path = temp_db("fast-quick-draft");
    let clock = Arc::new(TestClock::new(now() as f64));
    let db = open(&path, rov_db::MAX_USERS_DEFAULT, &clock);
    let uid = user(&db, "fast_clock_quick");
    let fast = db.now_ms() + 86_400_000;
    let base = 1000;
    let save = |hero: &str, version, base, sent: &[i64]| {
        let value = json!({"blueBans": [hero], "updatedAt": version});
        db.save_user_draft_state(
            uid,
            value.as_object().unwrap(),
            version,
            &rov_db::DraftSaveOptions { base_updated_at: Some(base), own_versions: sent, ..Default::default() },
        )
    };
    save("Keera", base, 0, &[]).unwrap();
    let first = save("Aoi", fast, base, &[fast]).unwrap();
    let stored = first["updatedAt"].as_i64().unwrap();
    assert!(stored < fast);
    let second = save("Yena", fast + 1, base, &[fast, fast + 1]).unwrap();
    assert_eq!(second["blueBans"], json!(["Yena"]));
    let version = second["updatedAt"].as_i64().unwrap();
    assert!(version > stored && version < fast);
    assert!(matches!(save("Aoi", fast, base, &[fast]), Err(rov_db::DbError::DraftStateConflict(_))));
    save("Toro", version + 1, version, &[]).unwrap();
    assert!(matches!(
        save("Tulen", fast + 2, base, &[fast, fast + 1, fast + 2]),
        Err(rov_db::DbError::DraftStateConflict(_))
    ));
    assert_eq!(db.get_user_draft_state(uid).unwrap().unwrap()["blueBans"], json!(["Toro"]));
}

#[test]
fn downgraded_history_allows_renaming_an_existing_game() {
    let path = temp_db("downgraded-history-rename");
    let now = now();
    let clock = Arc::new(TestClock::new(now as f64));
    let db = open(&path, rov_db::MAX_USERS_DEFAULT, &clock);
    let uid = user(&db, "rename_history");
    pay(&db, uid, "pro", 30);
    let mut games: Vec<Value> = (0..8).map(|n| json!({
        "id": n.to_string(), "seriesName": "", "blueTeamName": format!("Team {n}"), "redTeamName": "RED", "gameNumber": 1
    })).collect();
    let save = |games: &[Value], version| {
        let value = json!({"seriesGames": games, "updatedAt": version});
        db.save_user_draft_state(
            uid,
            value.as_object().unwrap(),
            version,
            &rov_db::DraftSaveOptions { limit_draft_history: true, ..Default::default() },
        )
    };
    save(&games, 1).unwrap();
    clock.set((now + 31 * DAY) as f64);
    games[0]["blueTeamName"] = json!("Renamed team");
    let renamed = save(&games, 2).unwrap();
    assert_eq!(renamed["seriesGames"][0]["blueTeamName"], "Renamed team");
    games[0]["id"] = json!("new-game");
    games[0]["blueTeamName"] = json!("New team");
    assert!(save(&games, 3).unwrap_err().to_string().contains("history_full"));
}

#[test]
fn paid_until_is_filled_for_passes_from_before_the_column() {
    let path = temp_db("paid-until");
    let now = now();
    let clock = Arc::new(TestClock::new((now - 40 * DAY) as f64));
    let db = open(&path, rov_db::MAX_USERS_DEFAULT, &clock);
    let names = ["promo_then_paid", "upgraded", "only_promo", "by_hand", "lapsed"];
    let uid: BTreeMap<&str, i64> = names.iter().map(|n| (*n, user(&db, n))).collect();
    let promo_end = now - 5 * DAY;
    for name in ["promo_then_paid", "only_promo"] {
        db.claim_free_pro_promo(uid[name], Some(promo_end)).unwrap();
    }
    pay(&db, uid["lapsed"], "pro", 30);
    clock.set((now - 33 * DAY) as f64);
    pay(&db, uid["promo_then_paid"], "duo", 30); // alone this ended 3 days ago; the promo carries it on
    clock.set((now - 20 * DAY) as f64);
    pay(&db, uid["upgraded"], "pro", 30);
    pay(&db, uid["upgraded"], "duo", 30);
    clock.set(now as f64);

    let conn = rusqlite::Connection::open(&path).unwrap();
    conn.execute("UPDATE billing_passes SET expires_at = ? WHERE user_id = ?", (now + DAY, uid["lapsed"])).unwrap();
    conn.execute(
        "INSERT INTO billing_passes (user_id, tier, expires_at) VALUES (?, 'pro', ?)",
        (uid["by_hand"], now + DAY),
    )
    .unwrap();
    let paid_until = |conn: &rusqlite::Connection| -> BTreeMap<i64, Option<i64>> {
        let mut stmt = conn.prepare("SELECT user_id, paid_until FROM billing_passes").unwrap();
        stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().map(Result::unwrap).collect()
    };
    let before = paid_until(&conn);
    conn.execute("ALTER TABLE billing_passes DROP COLUMN paid_until", []).unwrap();
    drop(conn);

    let upgraded = open(&path, rov_db::MAX_USERS_DEFAULT, &clock);
    upgraded.ensure_schema().unwrap();
    assert_eq!(paid_until(&rusqlite::Connection::open(&path).unwrap()), before);
    let sources: BTreeMap<&str, Option<String>> =
        names.iter().map(|n| (*n, upgraded.user_pass_status(uid[n]).unwrap().map(|s| s.source))).collect();
    let expected: BTreeMap<&str, Option<String>> = [
        ("promo_then_paid", Some("paid")),
        ("upgraded", Some("paid")),
        ("only_promo", None),
        ("by_hand", Some("manual")),
        ("lapsed", Some("manual")),
    ]
    .into_iter()
    .map(|(k, v)| (k, v.map(String::from)))
    .collect();
    assert_eq!(sources, expected);
}

#[test]
fn win_back_list_skips_team_seats_and_payments_made_before_the_promo() {
    let path = temp_db("win-back");
    let now = now();
    let clock = Arc::new(TestClock::new((now - 60 * DAY) as f64));
    let db = open(&path, rov_db::MAX_USERS_DEFAULT, &clock);
    let names = ["seat_owner", "has_seat", "paid_before", "paid_after"];
    let uid: BTreeMap<&str, i64> = names.iter().map(|n| (*n, user(&db, n))).collect();
    pay(&db, uid["paid_before"], "pro", 7);
    clock.set((now - 20 * DAY) as f64);
    for name in &names[1..] {
        db.claim_free_pro_promo(uid[name], Some(now - 10 * DAY)).unwrap();
    }
    clock.set((now - 5 * DAY) as f64);
    pay(&db, uid["paid_after"], "pro", 7);
    pay(&db, uid["seat_owner"], "duo", 30);
    db.invite_team_member(uid["seat_owner"], "has_seat").unwrap();
    db.respond_to_team_invite(uid["has_seat"], uid["seat_owner"], true).unwrap();
    clock.set(now as f64);
    for name in names {
        db.record_daily_visit(&format!("browser_{name}"), Some(uid[name]), None, None).unwrap();
    }
    let report = db.get_admin_growth_report(&[], rov_db::ADMIN_GROWTH_WINDOW_DAYS).unwrap();
    let promo = &report["promo_expired"];
    let flags: BTreeMap<String, (bool, bool)> = promo["users"]
        .as_array()
        .unwrap()
        .iter()
        .map(|u| {
            let flag = |k: &str| u[k].as_bool().unwrap();
            (u["username"].as_str().unwrap().to_string(), (flag("paid"), flag("has_active_pass")))
        })
        .collect();
    let expected: BTreeMap<String, (bool, bool)> =
        [("has_seat", (false, true)), ("paid_before", (false, false)), ("paid_after", (true, true))]
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect();
    assert_eq!(flags, expected);
    assert_eq!((promo["converted_paid"].as_i64(), promo["win_back_targets"].as_i64()), (Some(1), Some(1)));
}

/// The win-back list counts only promo messages the owner sent by hand, not automatic reminders or other
/// categories, and reports the date of the latest one.
#[test]
fn growth_report_counts_hand_sent_promo_messages() {
    let path = temp_db("growth-promo-messages");
    let now = now();
    let clock = Arc::new(TestClock::new((now - 20 * DAY) as f64));
    let db = open(&path, 10, &clock);
    let owner = user(&db, "owner");
    let names = ["messaged", "reminded_only", "never"];
    let uid: BTreeMap<&str, i64> = names.iter().map(|n| (*n, user(&db, n))).collect();
    for name in names {
        db.claim_free_pro_promo(uid[name], Some(now - 10 * DAY)).unwrap();
    }
    clock.set((now - 3 * DAY) as f64);
    let send = |from: Option<i64>, category: &str, to: i64| {
        db.create_inbox_message(from, category, "t", "b", Some(to), None, None).unwrap();
    };
    send(Some(owner), "promo", uid["messaged"]);
    clock.set((now - DAY) as f64);
    send(Some(owner), "promo", uid["messaged"]);
    send(Some(owner), "update", uid["reminded_only"]);
    send(None, "promo", uid["reminded_only"]);
    clock.set(now as f64);
    for name in names {
        db.record_daily_visit(&format!("browser_{name}"), Some(uid[name]), None, None).unwrap();
    }
    let report = db.get_admin_growth_report(&["owner"], rov_db::ADMIN_GROWTH_WINDOW_DAYS).unwrap();
    let promo = &report["promo_expired"];
    let got: BTreeMap<String, (i64, Option<String>)> = promo["users"]
        .as_array()
        .unwrap()
        .iter()
        .map(|u| {
            let last = u["last_promo_message_th"].as_str().map(String::from);
            (u["username"].as_str().unwrap().to_string(), (u["promo_messages"].as_i64().unwrap(), last))
        })
        .collect();
    let day_before =
        report["trend"].as_array().unwrap().iter().rev().nth(1).unwrap()["date"].as_str().unwrap().to_string();
    assert_eq!(got["messaged"], (2, Some(day_before)));
    assert_eq!(got["reminded_only"], (0, None));
    assert_eq!(got["never"], (0, None));
    assert_eq!((promo["win_back_targets"].as_i64(), promo["win_back_not_messaged"].as_i64()), (Some(3), Some(2)));
}

/// A full site prunes abandoned accounts, but never one holding a pass, a promo claim or a saved pool.
#[test]
fn full_server_prune_keeps_accounts_with_passes_promos_or_pools() {
    let path = temp_db("prune-kept");
    let now = now();
    let clock = Arc::new(TestClock::new(now as f64));
    let db = open(&path, 6, &clock);
    let stale = user(&db, "stale_user");
    let kept: Vec<i64> = ["pass_user", "promo_user", "ranked_user", "pool_user"].iter().map(|n| user(&db, n)).collect();
    let conn = rusqlite::Connection::open(&path).unwrap();
    conn.execute("INSERT INTO billing_passes (user_id, tier, expires_at) VALUES (?, 'pro', ?)", (kept[0], now + DAY))
        .unwrap();
    conn.execute(
        "INSERT INTO pass_gifts (user_id, kind, tier, days, campaign_key, created_at, claim_by, claimed_at) \
         VALUES (?, 'promo', 'pro', 0, 'free_pro_1', ?, 1, ?)",
        (kept[1], now, now),
    )
    .unwrap();
    conn.execute(
        r#"INSERT INTO user_ranked_pools (user_id, lanes_json, updated_at) VALUES (?, '{"Jungle": ["Keera"]}', 1)"#,
        [kept[2]],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO hero_pools (owner_id, scope, tier, team_name, normalized_name, lanes_json, updated_at) \
         VALUES (?, 'personal', '', 'Team', 'team', '{}', 1)",
        [kept[3]],
    )
    .unwrap();
    for id in std::iter::once(stale).chain(kept.iter().copied()) {
        conn.execute("UPDATE users SET created_at = ? WHERE id = ?", (now - 60 * DAY, id)).unwrap();
        conn.execute("DELETE FROM auth_sessions WHERE user_id = ?", [id]).unwrap();
    }
    user(&db, "fills_the_cap");
    user(&db, "signup_after_cap"); // triggers the prune
    let mut stmt = conn.prepare("SELECT id FROM users").unwrap();
    let remaining: Vec<i64> = stmt.query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
    assert!(!remaining.contains(&stale));
    assert!(kept.iter().all(|id| remaining.contains(id)));
}

/// Bangkok time (UTC+7) as epoch seconds.
fn bangkok(y: i32, m: u32, d: u32, h: u32) -> i64 {
    chrono::NaiveDate::from_ymd_opt(y, m, d).unwrap().and_hms_opt(h, 0, 0).unwrap().and_utc().timestamp() - 7 * 3600
}

#[test]
fn quota_week_starts_monday_2026_12_21_and_resets_on_mondays() {
    assert!(!rov_db::quotas_active(bangkok(2026, 12, 20, 23)));
    assert!(rov_db::quotas_active(bangkok(2026, 12, 21, 0)));
    assert_eq!(rov_db::quota_week(bangkok(2026, 12, 21, 10)), ("2026-12-21".to_string(), bangkok(2026, 12, 28, 0)));
    assert_eq!(rov_db::quota_week(bangkok(2026, 12, 29, 12)), ("2026-12-28".to_string(), bangkok(2027, 1, 4, 0)));
}

/// A Free account opens the full Game Plan for FREE_WEEKLY_GAME_PLAN_LIMIT different drafts a week;
/// reopening one is free, the next distinct draft is refused, and Monday starts a new week (older weeks are pruned).
#[test]
fn game_plan_quota_counts_distinct_drafts_and_resets_on_monday() {
    let path = temp_db("game-plan-quota");
    let clock = Arc::new(TestClock::new(bangkok(2026, 12, 23, 12) as f64));
    let db = open(&path, rov_db::MAX_USERS_DEFAULT, &clock);
    let uid = user(&db, "plan_reader");
    let limit = rov_db::FREE_WEEKLY_GAME_PLAN_LIMIT;
    let reset = bangkok(2026, 12, 28, 0);
    for n in 1..=limit {
        assert_eq!(db.consume_game_plan_quota(uid, &format!("draft{n}")).unwrap(), (n, limit, reset, true));
    }
    assert_eq!(db.consume_game_plan_quota(uid, "draft3").unwrap(), (limit, limit, reset, true));
    let next_draft = format!("draft{}", limit + 1);
    assert_eq!(db.consume_game_plan_quota(uid, &next_draft).unwrap(), (limit, limit, reset, false));

    clock.set(bangkok(2026, 12, 28, 1) as f64);
    assert_eq!(db.consume_game_plan_quota(uid, &next_draft).unwrap(), (1, limit, bangkok(2027, 1, 4, 0), true));
    let conn = rusqlite::Connection::open(&path).unwrap();
    let rows: i64 = conn.query_row("SELECT COUNT(*) FROM game_plan_quota", [], |r| r.get(0)).unwrap();
    assert_eq!(rows, 1);
}

/// Before the quota starts (Monday 2026-12-21) nothing is limited and those games never count; then a free
/// account gets FREE_WEEKLY_PRACTICE_LIMIT a week and a paid one has no limit.
#[test]
fn practice_quota_counts_from_its_start_date_and_lifts_with_a_pass() {
    let path = temp_db("practice-quota");
    let clock = Arc::new(TestClock::new(bangkok(2026, 12, 20, 12) as f64));
    let db = open(&path, rov_db::MAX_USERS_DEFAULT, &clock);
    let uid = user(&db, "weekly_player");
    assert_eq!(db.consume_practice_weekly_quota(uid).unwrap().1, None);
    let conn = rusqlite::Connection::open(&path).unwrap();
    conn.execute(
        "UPDATE user_usage_daily SET practice_quota_count = 40 WHERE user_id = ? AND usage_date = '2026-12-20'",
        [uid],
    )
    .unwrap();
    assert_eq!(db.consume_practice_weekly_quota(uid).unwrap().1, None);

    clock.set(bangkok(2026, 12, 21, 12) as f64);
    let limit = rov_db::FREE_WEEKLY_PRACTICE_LIMIT;
    for used in 1..=limit {
        let (n, cap, reset) = db.consume_practice_weekly_quota(uid).unwrap();
        assert_eq!((n, cap, reset), (used, Some(limit), bangkok(2026, 12, 28, 0)));
    }
    let blocked = db.consume_practice_weekly_quota(uid).unwrap_err();
    assert!(blocked.to_string().contains("practice_quota_exhausted"), "{blocked}");
    pay(&db, uid, "pro", 7);
    assert_eq!(db.consume_practice_weekly_quota(uid).unwrap().1, None);
}

#[test]
fn predict_weekly_usage_ignores_old_counters_and_resets_on_monday() {
    let path = temp_db("predict-quota");
    let clock = Arc::new(TestClock::new(bangkok(2026, 12, 22, 12) as f64));
    let db = open(&path, rov_db::MAX_USERS_DEFAULT, &clock);
    let uid = user(&db, "predict_reader");
    let conn = rusqlite::Connection::open(&path).unwrap();
    let limit = rov_db::FREE_WEEKLY_PREDICT_LIMIT;
    for (date, used, practice_used) in [("2026-12-12", 500, 0), ("2026-12-20", 500, 0), ("2026-12-22", limit - 11, 10)]
    {
        conn.execute(
            "INSERT INTO user_usage_daily (user_id, usage_date, predict_count, practice_predict_count, last_seen_at) VALUES (?, ?, ?, ?, 0)",
            rusqlite::params![uid, date, used, practice_used],
        )
        .unwrap();
    }
    for practice in [false, true] {
        let quota = db.predict_quota(Some(uid), None, practice).unwrap();
        assert_eq!(quota.used, limit - 1);
        assert_eq!(quota.limit, limit);
        assert_eq!(quota.reset_at, bangkok(2026, 12, 28, 0));
    }
    clock.set(bangkok(2026, 12, 28, 0) as f64);
    assert_eq!(db.predict_quota(Some(uid), None, false).unwrap().used, 0);
}

#[test]
fn concurrent_predict_quota_transactions_cannot_charge_past_limit() {
    let path = temp_db("predict-quota-atomic");
    let clock = Arc::new(TestClock::new(bangkok(2026, 12, 22, 12) as f64));
    let db = open(&path, rov_db::MAX_USERS_DEFAULT, &clock);
    let uid = user(&db, "quota_atomic");
    let other = open(&path, rov_db::MAX_USERS_DEFAULT, &clock);
    other.ensure_schema().unwrap();
    let limit = rov_db::FREE_WEEKLY_PREDICT_LIMIT;
    rusqlite::Connection::open(&path)
        .unwrap()
        .execute(
            "INSERT INTO user_usage_daily (user_id, usage_date, predict_count) VALUES (?, '2026-12-22', ?)",
            rusqlite::params![uid, limit - 1],
        )
        .unwrap();
    let barrier = std::sync::Barrier::new(2);
    let charge = |db: &UserDatabase| {
        barrier.wait();
        db.record_predict_telemetry_checked(Some(uid), None, 1, false, true, true).unwrap().unwrap().1
    };
    let mut charged = std::thread::scope(|scope| {
        let first = scope.spawn(|| charge(&db));
        let second = charge(&other);
        [first.join().unwrap(), second]
    });
    charged.sort();
    assert_eq!(charged, [false, true]);
    assert_eq!(db.predict_quota(Some(uid), None, false).unwrap().used, limit);
}

#[test]
fn pending_pass_gift_prioritizes_claimable_and_reports_blocked_reason() {
    let path = temp_db("gift-eligibility-filter");
    let clock = Arc::new(TestClock::new(bangkok(2026, 12, 22, 12) as f64));
    let db = open(&path, rov_db::MAX_USERS_DEFAULT, &clock);
    let owner = user(&db, "gift_owner");
    let uid = user(&db, "gift_recipient");

    let pro_gift = db.create_pass_gift(Some(owner), Some(uid), None, "pro", 7, None).unwrap();
    assert_eq!(db.pending_pass_gift(uid, db.now()).unwrap().unwrap()["id"], pro_gift["id"]);

    // Upgrading to Duo makes the older Pro gift unclaimable; it must not block a newer Duo gift.
    db.grant_pass(uid, "duo", 30).unwrap();
    let blocked = db.pending_pass_gift(uid, db.now()).unwrap().unwrap();
    assert_eq!(blocked["id"], pro_gift["id"]);
    assert_eq!(blocked["blocked_reason"], "duo_transition");
    assert_eq!(blocked["blocked_until"], pro_gift["claim_by"]);
    clock.set((db.now() + DAY) as f64);
    let duo_gift = db.create_pass_gift(Some(owner), Some(uid), None, "duo", 14, None).unwrap();
    let pending = db.pending_pass_gift(uid, db.now()).unwrap().unwrap();
    assert_eq!(pending["id"], duo_gift["id"]);
    assert_eq!(pending["blocked_reason"], Value::Null);
    assert_eq!(pending["blocked_until"], Value::Null);
    db.claim_pass_gift(uid, duo_gift["id"].as_i64().unwrap()).unwrap();
    let claim_by = pro_gift["claim_by"].as_i64().unwrap();
    assert_eq!(db.pending_pass_gift(uid, claim_by - 1).unwrap().unwrap()["id"], pro_gift["id"]);
    assert!(db.pending_pass_gift(uid, claim_by).unwrap().is_none());

    // Joining a group as a non-owner leaves the pending gift visible with team expiry.
    db.grant_pass(owner, "duo", 30).unwrap();
    let other = user(&db, "gift_member");
    let member_gift = db.create_pass_gift(Some(owner), Some(other), None, "pro", 7, None).unwrap();
    assert_eq!(db.pending_pass_gift(other, db.now()).unwrap().unwrap()["id"], member_gift["id"]);
    db.invite_team_member(owner, "gift_member").unwrap();
    db.respond_to_team_invite(other, owner, true).unwrap();
    let pending = db.pending_pass_gift(other, db.now()).unwrap().unwrap();
    assert_eq!(pending["id"], member_gift["id"]);
    assert_eq!(pending["blocked_reason"], "group_member");
    assert_eq!(pending["blocked_until"], db.now() + 30 * DAY);
}

#[test]
fn active_team_prefers_own_duo_over_other_business_membership() {
    let path = temp_db("active-team-order");
    let now = now();
    let clock = Arc::new(TestClock::new(now as f64));
    let db = open(&path, rov_db::MAX_USERS_DEFAULT, &clock);
    let duo_owner = user(&db, "own_duo_user");
    let biz_owner = user(&db, "other_biz_owner");
    db.grant_pass(duo_owner, "duo", 30).unwrap();
    db.grant_pass(biz_owner, "business", 30).unwrap();
    // Insert a stray membership row directly (the API forbids joining while owning a pass).
    let conn = rusqlite::Connection::open(&path).unwrap();
    conn.execute(
        "INSERT INTO team_memberships (owner_id, tier, user_id) VALUES (?, 'business', ?)",
        rusqlite::params![biz_owner, duo_owner],
    )
    .unwrap();
    let team = db.team_overview(duo_owner).unwrap()["team"].clone();
    assert_eq!(team["tier"], "duo");
    assert_eq!(team["is_owner"], 1);
    assert_eq!(team["owner_id"], duo_owner);
    let status = db.user_pass_status(duo_owner).unwrap().unwrap();
    assert_eq!(status.tier, "duo");
    assert_eq!(status.source, "manual");
}

#[test]
fn frontend_max_series_games_matches_unbilled_history_limit() {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../src/frontend/src/utils/draftSession.ts");
    let src = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    let re = regex::Regex::new(r"(?m)^export const MAX_SERIES_GAMES = (\d+);").unwrap();
    let value: i64 = re.captures(&src).unwrap_or_else(|| panic!("MAX_SERIES_GAMES not found in {}", path.display()))[1]
        .parse()
        .unwrap();
    assert_eq!(value, rov_db::UNBILLED_HISTORY_LIMIT);
}

#[test]
fn campaign_pass_gifts_extend_subscribers_block_smurfs_and_allow_pruning_expired() {
    let path = temp_db("campaign-gifts");
    let start = bangkok(2026, 12, 28, 21);
    let clock = Arc::new(TestClock::new(start as f64));
    let db = open(&path, 6, &clock);

    let free_u = user(&db, "camp_free");
    let pro_u = user(&db, "camp_pro");
    let biz_owner = user(&db, "camp_biz_owner");
    let biz_member = user(&db, "camp_biz_member");
    pay(&db, pro_u, "pro", 30);
    pay(&db, biz_owner, "business", 30);
    db.invite_team_member(biz_owner, "camp_biz_member").unwrap();
    db.respond_to_team_invite(biz_member, biz_owner, true).unwrap();

    // Give free_u an older 30-day gift first so we can verify shorter 5-day campaign gift surfaces first.
    let older = db.create_pass_gift(None, Some(free_u), None, "pro", 3, Some("older 30d gift")).unwrap();
    let claim_until = start + 5 * DAY;
    let summary = db
        .create_campaign_pass_gifts(
            "celebration_aic2026_tenacity",
            7,
            claim_until,
            "Celebrate Tenacity AIC 2026 Champion",
            Some("Tenacity AIC 2026 Champions"),
            Some("ฉลอง Tenacity แชมป์ AIC 2026"),
        )
        .unwrap();
    assert_eq!(summary["already_executed"], false);
    assert_eq!(summary["changed"], true);
    assert_eq!(summary["total_gifted"], 3);
    assert_eq!(summary["pro_gifted"], 2);
    assert_eq!(summary["business_gifted"], 1);
    assert_eq!(summary["new_pro_count"], 1);
    assert_eq!(summary["extended_count"], 2);
    assert_eq!(summary["skipped_team_member"], 1);
    assert_eq!(summary["inbox_inserted"], 3);

    // Shorter 5-day campaign gift surfaces ahead of the older 30-day gift.
    let pending_free = db.pending_pass_gift(free_u, start).unwrap().unwrap();
    assert_ne!(pending_free["id"], older["id"]);
    assert_eq!(pending_free["claim_by"], claim_until);
    assert_eq!(pending_free["days"], 7);

    // Team member is skipped; owner gets Business +7d extension preserving paid_until.
    assert!(db.pending_pass_gift(biz_member, start).unwrap().is_none());
    let pending_biz = db.pending_pass_gift(biz_owner, start).unwrap().unwrap();
    assert_eq!(pending_biz["tier"], "business");
    let biz_claimed = db.claim_pass_gift(biz_owner, pending_biz["id"].as_i64().unwrap()).unwrap();
    assert_eq!(biz_claimed["tier"], "business");
    assert_eq!(biz_claimed["expires_at"], start + 37 * DAY);
    assert_eq!(biz_claimed["source"], "paid");
    assert_eq!(biz_claimed["campaign_key"], "celebration_aic2026_tenacity");
    assert_eq!(db.user_pass_status(biz_member).unwrap().unwrap().expires_at, start + 37 * DAY);

    // Paid Pro user extends +7d and keeps paid source.
    let pending_pro = db.pending_pass_gift(pro_u, start).unwrap().unwrap();
    assert_eq!(pending_pro["tier"], "pro");
    let pro_claimed = db.claim_pass_gift(pro_u, pending_pro["id"].as_i64().unwrap()).unwrap();
    assert_eq!(pro_claimed["expires_at"], start + 37 * DAY);
    assert_eq!(pro_claimed["source"], "paid");

    // Anti-smurf: a newly registered user + rerun with same campaign_key gets nothing.
    let smurf = user(&db, "camp_smurf");
    let rerun = db
        .create_campaign_pass_gifts(
            "celebration_aic2026_tenacity",
            7,
            claim_until,
            "Celebrate Tenacity AIC 2026 Champion",
            None,
            None,
        )
        .unwrap();
    assert_eq!(rerun["already_executed"], true);
    assert_eq!(rerun["changed"], false);
    assert_eq!(rerun["total_gifted"], 0);
    assert!(db.pending_pass_gift(smurf, start).unwrap().is_none());

    // Expired unclaimed campaign gift does not permanently block stale-account pruning.
    let stale_u = user(&db, "camp_stale");
    db.create_campaign_pass_gifts("celebration_prune_check", 7, start + 5 * DAY, "Prune test campaign", None, None)
        .unwrap();
    let conn = rusqlite::Connection::open(&path).unwrap();
    conn.execute("DELETE FROM auth_sessions WHERE user_id = ?", [stale_u]).unwrap();
    conn.execute("UPDATE users SET created_at = ? WHERE id = ?", (start - 60 * DAY, stale_u)).unwrap();
    clock.set((start + 35 * DAY) as f64);
    user(&db, "camp_after_cap");
    let exists: i64 = conn.query_row("SELECT COUNT(*) FROM users WHERE id = ?", [stale_u], |r| r.get(0)).unwrap();
    assert_eq!(exists, 0, "abandoned account with only expired unclaimed campaign gifts must be prunable");
}

#[test]
fn signup_gift_campaign_grants_new_password_and_oauth_accounts_until_deadline() {
    let path = temp_db("signup-gift-campaign");
    let start = bangkok(2026, 12, 29, 9);
    let deadline = bangkok(2027, 1, 2, 23);
    let clock = Arc::new(TestClock::new(start as f64));
    let mut db = open(&path, rov_db::MAX_USERS_DEFAULT, &clock);
    db.set_signup_gift_campaign(Some(rov_db::SignupGiftCampaign {
        campaign_key: "celebration_aic2026_tenacity".into(),
        days: 7,
        claim_until: deadline,
        reason: "Celebrate Tenacity AIC 2026 Champion".into(),
        title_en: "Tenacity AIC 2026 Champions! Free 7-day gift".into(),
        title_th: "ฉลอง Tenacity แชมป์ AIC 2026! รับของขวัญฟรี 7 วัน".into(),
    }));

    // 1. New password signup receives a 7-day Pro gift + bilingual inbox message.
    let pw_uid = user(&db, "new_pw_player");
    let pw_gift = db.pending_pass_gift(pw_uid, start).unwrap().unwrap();
    assert_eq!(
        (pw_gift["tier"].as_str(), pw_gift["days"].as_i64(), pw_gift["claim_by"].as_i64()),
        (Some("pro"), Some(7), Some(deadline))
    );
    assert_eq!(db.get_inbox_messages(Some(pw_uid), 5).unwrap().1, 1);

    // 2. New OAuth signup receives the same gift; signing in again with the same OAuth account does not error or duplicate.
    let oauth_user = db.upsert_google_user("g_sub_1", "newplayer@example.com", Some("New OAuth")).unwrap();
    let oauth_gift = db.pending_pass_gift(oauth_user.id, start).unwrap().unwrap();
    assert_eq!((oauth_gift["tier"].as_str(), oauth_gift["days"].as_i64()), (Some("pro"), Some(7)));
    let again = db.upsert_google_user("g_sub_1", "newplayer@example.com", Some("New OAuth")).unwrap();
    assert_eq!(again.id, oauth_user.id);
    assert_eq!(db.get_inbox_messages(Some(oauth_user.id), 5).unwrap().0.len(), 1);

    // 3. After the deadline passes, new signups receive no gift automatically.
    clock.set((deadline + 1) as f64);
    let late_uid = user(&db, "after_deadline_player");
    assert!(db.pending_pass_gift(late_uid, deadline + 1).unwrap().is_none());
    assert!(db.get_inbox_messages(Some(late_uid), 5).unwrap().0.is_empty());
}

#[test]
fn paid_tier_upgrade_clamps_paid_until_to_new_expiry() {
    let path = temp_db("paid-until-upgrade-clamp");
    let start = now();
    let clock = Arc::new(TestClock::new(start as f64));
    let db = open(&path, rov_db::MAX_USERS_DEFAULT, &clock);
    let uid = user(&db, "upgrade_clamp_user");

    // Buy Pro 90d, then immediately upgrade to Duo 7d (prorates 90/2 = 45d -> expires_at = start + 52d, < 90d).
    pay(&db, uid, "pro", 90);
    pay(&db, uid, "duo", 7);

    let conn = rusqlite::Connection::open(&path).unwrap();
    let (tier, expires_at, paid_until): (String, i64, Option<i64>) = conn
        .query_row("SELECT tier, expires_at, paid_until FROM billing_passes WHERE user_id = ?", [uid], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })
        .unwrap();
    assert_eq!(tier, "duo");
    assert_eq!(expires_at, start + 52 * DAY);
    assert_eq!(paid_until, Some(expires_at), "paid_until must never outlive the upgraded pass expiry");

    // After Duo expires (still before the old 90d Pro horizon), a free Duo gift must be reported as gift, not paid.
    clock.set((start + 55 * DAY) as f64);
    let gift = db.create_pass_gift(None, Some(uid), None, "duo", 7, Some("test gift")).unwrap();
    db.claim_pass_gift(uid, gift["id"].as_i64().unwrap()).unwrap();
    let status = db.user_pass_status(uid).unwrap().unwrap();
    assert_eq!(status.tier, "duo");
    assert_eq!(status.source, "gift");
}

#[test]
fn oauth_email_collision_does_not_hijack_or_overwrite_other_users() {
    let path = temp_db("oauth-email-collision");
    let start = now();
    let clock = Arc::new(TestClock::new(start as f64));
    let db = open(&path, rov_db::MAX_USERS_DEFAULT, &clock);

    let (alice, is_new_a) = db.upsert_google_user_with_status("g_alice", "alice@example.com", Some("Alice")).unwrap();
    let (bob, is_new_b) = db.upsert_google_user_with_status("g_bob", "bob@example.com", Some("Bob")).unwrap();
    assert!(is_new_a && is_new_b);

    // 1. Returning login whose provider email changes to another user's email keeps its stored email.
    let (bob_again, is_new_again) =
        db.upsert_google_user_with_status("g_bob", "alice@example.com", Some("Bob")).unwrap();
    assert!(!is_new_again);
    assert_eq!(bob_again.id, bob.id);
    assert_eq!(bob_again.email.as_deref(), Some("bob@example.com"));

    // 2. New Google subject claiming Alice's verified email is rejected (already linked to Google).
    let err = db.upsert_google_user_with_status("g_attacker", "alice@example.com", Some("Attacker")).unwrap_err();
    assert!(err.to_string().contains("oauth_email_conflict"), "expected oauth_email_conflict, got {err}");
    let conn = rusqlite::Connection::open(&path).unwrap();
    let user_count: i64 = conn.query_row("SELECT COUNT(*) FROM users", [], |r| r.get(0)).unwrap();
    assert_eq!(user_count, 2, "rejected collision must not create a duplicate user");

    // 3. Cross-provider verified email linking (Discord -> Alice's Google account) still succeeds.
    let (linked, is_new_link) = db
        .upsert_oauth_user_with_status("discord", "d_alice", Some("alice@example.com"), None, Some("Alice"), true)
        .unwrap();
    assert!(!is_new_link);
    assert_eq!(linked.id, alice.id);
}

#[test]
fn practice_history_clear_strips_entries_with_unparseable_recorded_at() {
    let path = temp_db("practice-history-clear-malformed");
    let start = now();
    let clock = Arc::new(TestClock::new(start as f64));
    let db = open(&path, rov_db::MAX_USERS_DEFAULT, &clock);
    let uid = user(&db, "practice_cleaner");

    let t0 = start * 1000;
    let initial = json!({
        "entries": [
            {"id": "bad_ts", "recordedAt": "not-a-date"},
            {"id": "old_ts", "recordedAt": "2020-01-01T00:00:00.000Z"}
        ],
        "clearedAt": 0
    });
    db.save_user_practice_history(uid, initial.as_object().unwrap(), t0).unwrap();

    let cleared = json!({
        "entries": [
            {"id": "bad_ts_incoming", "recordedAt": "garbage"},
            {"id": "fresh_ts", "recordedAt": "2099-01-01T00:00:00.000Z"}
        ],
        "clearedAt": t0 + 1000
    });
    let merged = db.save_user_practice_history(uid, cleared.as_object().unwrap(), t0 + 1000).unwrap();
    let ids: Vec<&str> = merged["entries"].as_array().unwrap().iter().filter_map(|e| e["id"].as_str()).collect();
    assert_eq!(ids, vec!["fresh_ts"]);
}
