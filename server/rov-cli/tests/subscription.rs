//! Support CLI for passes and orders: stacking, dry runs, the action log, and settlement only on Stripe's word
//!. Runs the real `rov-cli subscription` binary against a local
//! Stripe stand-in.

#[path = "../../rov-server/tests/api/stripe.rs"]
mod stripe;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::sync::atomic::{AtomicU32, Ordering};

use rov_db::{SystemClock, SystemTokens, UserDatabase};
use serde_json::{Value, json};
use stripe::StripeStandIn;

const DAY: i64 = 86_400;
const SECRET: &str = "sk_test_never_print_me";
const ACTION_LOG_NAME: &str = "admin_actions.jsonl";

fn repo() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}

fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64
}

static NEXT: AtomicU32 = AtomicU32::new(0);

struct Support {
    dir: PathBuf,
    db: UserDatabase,
    db_path: PathBuf,
    users: HashMap<&'static str, i64>,
    stripe: StripeStandIn,
}

impl Drop for Support {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

impl Support {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!(
            "rov_cli_subscription_{}_{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let db_path = dir.join("support.db");
        let db = UserDatabase::with_sources(
            &db_path,
            rov_db::MAX_USERS_DEFAULT,
            Arc::new(SystemClock),
            Arc::new(SystemTokens),
        );
        let mut support = Self { dir, db, db_path, users: HashMap::new(), stripe: StripeStandIn::new(SECRET) };
        for name in ["customer", "owner", "friend"] {
            let user = support.call("register_user", json!({"username": name, "password": "test-password"}));
            support.users.insert(name, user["id"].as_i64().unwrap());
        }
        support
    }

    fn call(&self, method: &str, args: Value) -> Value {
        let args = args.as_object().cloned().unwrap_or_default();
        rov_db::dispatch::call(&self.db, method, &args, &HashMap::new(), &HashMap::new())
            .map(|(v, _)| v)
            .unwrap_or_else(|e| panic!("{method}: {}", rov_db::dispatch::dispatch_error_json(&e)))
    }

    fn user(&self, name: &str) -> i64 {
        self.users[name]
    }

    /// `rov-cli subscription <args>` with the test environment: (exit code, stdout, stderr).
    fn cli(&self, args: &[&str]) -> (i32, String, String) {
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_rov-cli"));
        for (key, _) in std::env::vars() {
            if key.starts_with("ROV_") || key.starts_with("STRIPE_") {
                cmd.env_remove(key);
            }
        }
        let out = cmd
            .arg("subscription")
            .args(args)
            .env("ROV_DOTENV_DISABLED", "1")
            .env("ROV_BASE_DIR", repo())
            .env("ROV_ENV", "development")
            .env("STRIPE_SECRET_KEY", SECRET)
            .env("STRIPE_WEBHOOK_SECRET", "whsec_fixture")
            .env("ROV_DB_PATH", self.dir.join("other.db"))
            .env("ROV_STRIPE_API_BASE", &self.stripe.url)
            .output()
            .unwrap();
        let text = |b: &[u8]| String::from_utf8_lossy(b).into_owned();
        (out.status.code().unwrap_or(-1), text(&out.stdout), text(&out.stderr))
    }

    /// Runs a command with `--db <support.db> --json`; on exit 0 returns the JSON, otherwise stderr as a string.
    fn run_code(&self, args: &[&str], code: i32) -> Value {
        let db = self.db_path.to_string_lossy().into_owned();
        let mut all: Vec<&str> = args.to_vec();
        all.extend(["--db", &db, "--json"]);
        let (rc, out, err) = self.cli(&all);
        assert_eq!(rc, code, "{err}");
        assert!(!format!("{out}{err}").contains(SECRET));
        if code == 0 { serde_json::from_str(&out).unwrap() } else { json!(err) }
    }

    fn run(&self, args: &[&str]) -> Value {
        self.run_code(args, 0)
    }

    fn fail(&self, args: &[&str]) -> String {
        self.run_code(args, 1).as_str().unwrap().to_string()
    }

    fn log(&self) -> Vec<Value> {
        let path = self.dir.join(ACTION_LOG_NAME);
        std::fs::read_to_string(path)
            .map(|t| t.lines().map(|l| serde_json::from_str(l).unwrap()).collect())
            .unwrap_or_default()
    }

    fn pass_status(&self, name: &str) -> Value {
        self.call("user_pass_status", json!({"user_id": self.user(name)}))
    }

    fn order(&self, name: &str) -> String {
        let order = self.call(
            "reserve_billing_order",
            json!({"user_id": self.user(name), "tier": "pro", "days": 30, "amount": 5900,
                   "origin": "http://localhost:3000"}),
        );
        order["id"].as_str().unwrap().to_string()
    }

    fn settle(&self, order_id: &str, session: &str, payment: &str) {
        self.call(
            "settle_billing_order",
            json!({"order_id": order_id, "session_id": session, "amount": 5900, "payment_id": payment}),
        );
    }

    fn order_status(&self, name: &str, order_id: &str) -> Value {
        self.call("get_billing_order", json!({"user_id": self.user(name), "order_id": order_id}))["status"].clone()
    }
}

fn session(order_id: &str, changes: Value) -> Value {
    let mut s = json!({
        "id": "cs_test_one", "object": "checkout.session", "mode": "payment", "livemode": false,
        "client_reference_id": order_id, "metadata": {"minidraft_order_id": order_id},
        "payment_method_types": ["promptpay"], "payment_intent": "pi_real", "currency": "thb",
        "amount_total": 5900, "status": "complete", "payment_status": "paid",
    });
    for (k, v) in changes.as_object().unwrap() {
        s[k] = v.clone();
    }
    s
}

#[test]
fn test_grant_extends_without_counting_as_paid_and_is_logged() {
    let s = Support::new();
    let before = now();
    let first = s.run(&["grant", "@Customer", "--tier", "pro", "--days", "7", "--reason", "  late   payment "]);
    assert!(first["before"]["tier"].is_null() && first["after"]["active"] == json!(true));
    let expires = first["after"]["expires_at"].as_i64().unwrap();
    assert!(before + 7 * DAY - 2 <= expires && expires <= now() + 7 * DAY);
    let second = s.run(&["grant", "customer", "--tier", "pro", "--days", "3", "--reason", "again"]);
    assert_eq!(second["after"]["expires_at"].as_i64().unwrap(), expires + 3 * DAY);
    assert!(second["after"]["paid_until"].is_null());
    assert_eq!(s.run(&["inspect", "customer"])["access"]["source"], "manual");
    let log: Vec<(Value, Value, Value)> =
        s.log().into_iter().map(|r| (r["action"].clone(), r["reason"].clone(), r["days"].clone())).collect();
    assert_eq!(log, [(json!("grant"), json!("late payment"), json!(7)), (json!("grant"), json!("again"), json!(3))]);
}

#[test]
fn test_gift_waits_for_the_user_and_both_grants_are_in_the_ledger() {
    let s = Support::new();
    let dry = s.run(&["gift", "customer", "--tier", "duo", "--days", "7", "--reason", "trial", "--dry-run"]);
    assert!(dry["dry_run"] == json!(true) && dry["gift_id"].is_i64());
    assert!(s.db.pending_pass_gift(s.user("customer"), now()).unwrap().is_none());
    let sent = s.run(&["gift", "@Customer", "--tier", "duo", "--days", "7", "--reason", "  tournament   winner "]);
    assert!(sent["after"]["tier"].is_null(), "a gift adds nothing until it is claimed");
    assert!(sent["claim_by"].as_i64().unwrap() > now() + 29 * DAY);
    s.run(&["grant", "customer", "--tier", "pro", "--days", "3", "--reason", "support"]);
    let grants = s.run(&["inspect", "customer"])["grants"].clone();
    let rows: Vec<(Value, Value, Value)> = grants
        .as_array()
        .unwrap()
        .iter()
        .map(|g| (g["kind"].clone(), g["reason"].clone(), g["claimed_at"].is_null().into()))
        .collect();
    assert_eq!(
        rows,
        [(json!("manual"), json!("support"), json!(false)), (json!("gift"), json!("tournament winner"), json!(true)),]
    );
    assert!(
        s.run_code(&["gift", "customer", "--tier", "pro", "--days", "91", "--reason", "too long"], 2)
            .as_str()
            .unwrap()
            .contains("--days must be a whole number from 1 to 90")
    );
    let actions: Vec<Value> = s.log().into_iter().map(|r| r["action"].clone()).collect();
    assert_eq!(actions, [json!("gift"), json!("grant")]);
}

#[test]
fn test_dry_run_shows_the_result_and_changes_nothing() {
    let s = Support::new();
    let shown = s.run(&["grant", "customer", "--tier", "business", "--days", "30", "--reason", "trial", "--dry-run"]);
    assert!(shown["dry_run"] == json!(true) && shown["after"]["tier"] == "business");
    assert!(s.pass_status("customer").is_null());
    assert!(s.log().is_empty());
}

#[test]
fn test_grant_refuses_team_members_and_lower_tiers() {
    let s = Support::new();
    let (owner, friend) = (s.user("owner"), s.user("friend"));
    s.call("grant_pass", json!({"user_id": owner, "tier": "business", "days": 30}));
    s.call("invite_team_member", json!({"owner_id": owner, "username": "friend"}));
    s.call("respond_to_team_invite", json!({"user_id": friend, "owner_id": owner, "accept": true}));
    assert!(
        s.fail(&["grant", "friend", "--tier", "pro", "--days", "7", "--reason", "x y"]).contains("leave that team")
    );
    let lower = s.pass_status("owner");
    assert!(s.fail(&["grant", "owner", "--tier", "duo", "--days", "90", "--reason", "oops"]).contains("higher pass"));
    assert_eq!(s.pass_status("owner"), lower);
    let team = s.run(&["inspect", "friend"])["team"].clone();
    assert_eq!(team, json!({"owner": "owner", "members": 2, "capacity": 5, "invites": 0}));
    assert!(s.log().is_empty());
}

#[test]
fn test_revoke_ends_the_pass_and_a_later_grant_is_not_reported_as_paid() {
    let s = Support::new();
    let order = s.order("customer");
    s.settle(&order, "cs_test_one", "pi_real");
    assert_eq!(s.pass_status("customer")[1], "paid");
    s.run(&["revoke", "customer", "--reason", "refunded"]);
    assert!(s.pass_status("customer").is_null());
    assert!(s.fail(&["revoke", "customer", "--reason", "refunded"]).contains("no active pass"));
    assert_eq!(s.run(&["orders", "--username", "customer"])["orders"][0]["status"], "paid");
    s.run(&["grant", "customer", "--tier", "pro", "--days", "1", "--reason", "goodwill"]);
    assert_eq!(s.pass_status("customer")[1], "manual");
}

#[test]
fn test_free_days_keep_a_bought_tier_paid_but_a_free_upgrade_is_not() {
    let s = Support::new();
    let order = s.order("customer");
    s.settle(&order, "cs_test_one", "pi_real");
    let same_tier = s.run(&["grant", "customer", "--tier", "pro", "--days", "5", "--reason", "goodwill"]);
    assert_eq!(same_tier["after"]["paid_until"], same_tier["before"]["paid_until"]);
    assert_eq!(s.pass_status("customer")[1], "paid");

    s.run(&["grant", "customer", "--tier", "team_pro", "--days", "30", "--reason", "trial"]);
    let status = s.pass_status("customer");
    assert_eq!((&status[0], &status[1]), (&json!("business"), &json!("manual")));
    let billing = s.call("get_admin_stats", json!({}))["billing"].clone();
    assert_eq!((&billing["active_paid_users"], &billing["active_manual_users"]), (&json!(0), &json!(1)));
    assert_eq!(billing["total_paid_orders"], json!(1));

    // Buying again counts as paid again.
    s.run(&["revoke", "customer", "--reason", "trial over"]);
    let order = s.order("customer");
    s.settle(&order, "cs_test_two", "pi_second");
    let status = s.pass_status("customer");
    assert_eq!((&status[0], &status[1]), (&json!("pro"), &json!("paid")));
}

#[test]
fn test_reconcile_settles_once_and_only_with_the_payment_stripe_reports() {
    let s = Support::new();
    let order_id = s.order("customer");
    s.call("attach_billing_session", json!({"order_id": order_id, "session_id": "cs_test_one"}));
    let command = ["reconcile-order", order_id.as_str(), "--payment-intent", "pi_real"];

    for wrong in [
        session(&order_id, json!({"payment_intent": "pi_other"})),
        session("another-order", json!({})),
        session(&order_id, json!({"payment_status": "unpaid", "status": "open"})),
        session(&order_id, json!({"amount_total": 100})),
        session(&order_id, json!({"id": "cs_test_two"})),
        session(&order_id, json!({"livemode": true})),
    ] {
        s.stripe.set_sessions(&[wrong]);
        s.fail(&command);
        assert_eq!(s.order_status("customer", &order_id), "pending");
    }
    assert!(s.log().is_empty());

    s.stripe.set_sessions(&[session(&order_id, json!({}))]);
    let mut dry = command.to_vec();
    dry.push("--dry-run");
    assert_eq!(s.run(&dry)["after"]["active"], json!(true));
    assert_eq!(s.order_status("customer", &order_id), "pending");
    let settled = s.run(&command);
    assert!(settled["changed"] == json!(true) && settled["after"]["paid_until"] == settled["after"]["expires_at"]);
    let again = s.run(&command);
    assert!(again["changed"] == json!(false) && again["after"] == settled["after"]);
    assert!(s.fail(&["reconcile-order", &order_id, "--payment-intent", "pi_other"]).contains("another payment"));
    assert_eq!(s.log().len(), 1);
}

#[test]
fn test_gift_all_dry_run_live_and_idempotent_rerun() {
    let s = Support::new();
    let (customer, owner, friend) = (s.user("customer"), s.user("owner"), s.user("friend"));
    s.call("grant_pass", json!({"user_id": owner, "tier": "business", "days": 30}));
    s.call("invite_team_member", json!({"owner_id": owner, "username": "friend"}));
    s.call("respond_to_team_invite", json!({"user_id": friend, "owner_id": owner, "accept": true}));

    let dry = s.run(&[
        "gift-all",
        "--campaign",
        "celebration_aic2026_test",
        "--days",
        "7",
        "--claim-days",
        "5",
        "--reason",
        "Celebrate championship",
        "--dry-run",
    ]);
    assert_eq!(dry["dry_run"], json!(true));
    assert_eq!(dry["changed"], json!(true));
    assert_eq!(dry["total_gifted"], json!(2)); // customer (Pro) + owner (Business); friend skipped as team member
    assert_eq!(dry["business_gifted"], json!(1));
    assert_eq!(dry["pro_gifted"], json!(1));
    assert_eq!(dry["skipped_team_member"], json!(1));
    assert!(s.db.pending_pass_gift(customer, now()).unwrap().is_none(), "dry-run must not mutate DB");
    assert!(s.log().is_empty());

    let live = s.run(&[
        "gift-all",
        "--campaign",
        "celebration_aic2026_test",
        "--days",
        "7",
        "--claim-days",
        "5",
        "--reason",
        "Celebrate championship",
    ]);
    assert_eq!(live["changed"], json!(true));
    assert_eq!(live["total_gifted"], json!(2));
    assert_eq!(s.db.pending_pass_gift(customer, now()).unwrap().unwrap()["tier"], "pro");
    assert_eq!(s.db.pending_pass_gift(owner, now()).unwrap().unwrap()["tier"], "business");
    assert!(s.db.pending_pass_gift(friend, now()).unwrap().is_none());
    assert_eq!(s.log().len(), 1);
    assert_eq!(s.log()[0]["action"], json!("gift-all"));

    let late_smurf =
        s.call("register_user", json!({"username": "late_smurf", "password": "test-password"}))["id"].as_i64().unwrap();
    let rerun = s.run(&[
        "gift-all",
        "--campaign",
        "celebration_aic2026_test",
        "--days",
        "7",
        "--claim-days",
        "5",
        "--reason",
        "Celebrate championship",
    ]);
    assert_eq!(rerun["already_executed"], json!(true));
    assert_eq!(rerun["changed"], json!(false));
    assert_eq!(rerun["total_gifted"], json!(0));
    assert!(s.db.pending_pass_gift(late_smurf, now()).unwrap().is_none());
    assert_eq!(s.log().len(), 1);
}

#[test]
fn test_reconcile_never_reopens_a_closed_order() {
    let s = Support::new();
    let order_id = s.order("customer");
    s.call("close_uncreated_billing_order", json!({"order_id": order_id}));
    s.stripe.set_sessions(&[session(&order_id, json!({}))]);
    assert!(s.fail(&["reconcile-order", &order_id, "--payment-intent", "pi_real"]).contains("grant"));
    assert_eq!(s.run(&["orders", "--status", "closed"])["orders"][0]["id"], json!(order_id));
    assert_eq!(s.run(&["orders", "--status", "paid"])["orders"], json!([]));
}

#[test]
fn test_stripe_errors_do_not_print_their_message() {
    let s = Support::new();
    let order_id = s.order("customer");
    s.stripe.state().fail_auth = true;
    let error = s.fail(&["reconcile-order", &order_id, "--payment-intent", "pi_real"]);
    assert!(error.contains("AuthenticationError"), "{error}");
}

#[test]
fn test_bad_day_counts_are_rejected() {
    let s = Support::new();
    let huge = "9".repeat(5000);
    let big = (1u128 << 63).to_string();
    for days in ["0", "-1", "366", big.as_str(), huge.as_str(), "1.5", "x"] {
        let flag = format!("--days={days}");
        let (code, _, err) = s.cli(&["grant", "customer", "--tier", "pro", &flag, "--reason", "test"]);
        assert!(code == 2 && err.contains("--days"), "{days}: {code} {err}");
    }
}

#[test]
fn test_unknown_account_and_missing_database() {
    let s = Support::new();
    assert!(s.fail(&["inspect", "nobody"]).contains("No account"));
    let missing = s.dir.join("missing.db");
    assert_eq!(s.cli(&["inspect", "customer", "--db", &missing.to_string_lossy()]).0, 1);
    assert!(!Path::new(&missing).exists());
    // Plain text output names Business, never the stored tier id.
    s.call("grant_pass", json!({"user_id": s.user("owner"), "tier": "business", "days": 30}));
    let (code, text, _) = s.cli(&["inspect", "owner", "--db", &s.db_path.to_string_lossy()]);
    assert_eq!(code, 0);
    assert!(text.contains("Business") && !text.contains("business"));
}
