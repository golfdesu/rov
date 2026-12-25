//! Admin notifications persistence, deduplication, per-admin read tracking and retention bounds.

use std::sync::Arc;

use rov_db::{ADMIN_NOTIFICATION_RETENTION, AdminNotificationInput, FixedTokens, TestClock, UserDatabase};

fn test_db(tag: &str) -> (UserDatabase, std::path::PathBuf) {
    let dir = std::env::temp_dir().join(format!("rov-db-admin-notif-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let clock = Arc::new(TestClock::new(1_800_000_000.0));
    let db = UserDatabase::with_sources(dir.join("app.db"), 100, clock, Arc::new(FixedTokens::default()));
    (db, dir)
}

#[test]
fn admin_notifications_dedupe_read_isolation_and_retention() {
    let (db, dir) = test_db("core");
    let admin_a = db.register_user("admin_a", "secret123", None).unwrap();
    let admin_b = db.register_user("admin_b", "secret123", None).unwrap();

    let first = db
        .record_admin_notification(&AdminNotificationInput {
            kind: "feedback",
            title: "New feedback",
            body: "@player: love it",
            title_th: "มีฟีดแบ็กใหม่",
            body_th: "@player: ชอบมาก",
            actor_username: Some("player"),
            target_section: "messages",
            dedupe_key: Some("feedback:1"),
        })
        .unwrap();
    assert!(first.is_some());

    // Duplicate dedupe_key is ignored.
    let dup = db
        .record_admin_notification(&AdminNotificationInput {
            kind: "feedback",
            title: "New feedback",
            body: "@player: duplicate",
            title_th: "มีฟีดแบ็กใหม่",
            body_th: "@player: ซ้ำ",
            actor_username: Some("player"),
            target_section: "messages",
            dedupe_key: Some("feedback:1"),
        })
        .unwrap();
    assert!(dup.is_none());

    let second = db
        .record_admin_notification(&AdminNotificationInput {
            kind: "subscription",
            title: "New Pro subscription",
            body: "@player paid 99 THB",
            title_th: "มีคนสมัครแพ็ก Pro",
            body_th: "@player ชำระ 99 บาท",
            actor_username: Some("player"),
            target_section: "revenue",
            dedupe_key: Some("subscription:ord_1"),
        })
        .unwrap()
        .unwrap();

    let (items_a, unread_a) = db.get_admin_notifications(admin_a.id, 50).unwrap();
    assert_eq!(items_a.len(), 2);
    assert_eq!(unread_a, 2);
    assert_eq!(items_a[0]["id"], second);
    assert_eq!(items_a[0]["is_read"], false);

    // Mark only the newest one read for admin A; admin B still sees both unread.
    db.mark_admin_notifications_read(admin_a.id, Some(&[second])).unwrap();
    let (items_a, unread_a) = db.get_admin_notifications(admin_a.id, 50).unwrap();
    assert_eq!(unread_a, 1);
    assert_eq!(items_a[0]["is_read"], true);
    assert_eq!(items_a[1]["is_read"], false);

    let (_, unread_b) = db.get_admin_notifications(admin_b.id, 50).unwrap();
    assert_eq!(unread_b, 2);

    // Mark all read for admin A clears unread_count completely.
    db.mark_admin_notifications_read(admin_a.id, None).unwrap();
    let (_, unread_a) = db.get_admin_notifications(admin_a.id, 50).unwrap();
    assert_eq!(unread_a, 0);

    // Retention cap keeps at most ADMIN_NOTIFICATION_RETENTION newest rows.
    for i in 0..(ADMIN_NOTIFICATION_RETENTION + 15) {
        db.record_admin_notification(&AdminNotificationInput {
            kind: "signup",
            title: "New account",
            body: &format!("@u{i} signed up"),
            title_th: "มีสมาชิกใหม่",
            body_th: &format!("@u{i} สมัครแล้ว"),
            actor_username: None,
            target_section: "members",
            dedupe_key: Some(&format!("signup:{i}")),
        })
        .unwrap();
    }
    let (_, unread_b_after) = db.get_admin_notifications(admin_b.id, 100).unwrap();
    assert_eq!(unread_b_after, ADMIN_NOTIFICATION_RETENTION);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn oauth_status_and_pricing_survey_change_detection() {
    let (db, dir) = test_db("status");

    let (u1, created1) = db.upsert_google_user_with_status("sub-1", "alice@example.com", Some("Alice")).unwrap();
    assert!(created1);
    let (u1_again, created2) = db.upsert_google_user_with_status("sub-1", "alice@example.com", Some("Alice")).unwrap();
    assert!(!created2);
    assert_eq!(u1.id, u1_again.id);

    // Linking Discord to an existing verified email does not report a newly created account.
    let (u1_linked, created_link) = db
        .upsert_oauth_user_with_status(
            "discord",
            "disc-1",
            Some("alice@example.com"),
            Some("alice"),
            Some("Alice"),
            true,
        )
        .unwrap();
    assert!(!created_link);
    assert_eq!(u1_linked.id, u1.id);

    // Pricing survey change detection: first answer -> true, identical repeat -> false, changed -> true.
    assert!(db.record_pricing_survey_changed(Some(u1.id), Some("cid_1"), "willing").unwrap());
    assert!(!db.record_pricing_survey_changed(Some(u1.id), Some("cid_1"), "willing").unwrap());
    assert!(db.record_pricing_survey_changed(Some(u1.id), Some("cid_1"), "not_willing").unwrap());

    let _ = std::fs::remove_dir_all(&dir);
}
