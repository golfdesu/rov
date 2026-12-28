//! Look up and correct passes and PromptPay orders for support cases.
//!
//! rov-cli subscription inspect <username>
//! rov-cli subscription orders [--username NAME] [--status pending|paid|closed] [--limit 20]
//! rov-cli subscription grant <username> --tier pro|duo|business --days N --reason TEXT [--dry-run]
//! rov-cli subscription gift <username> --tier pro|duo|business --days N --reason TEXT [--dry-run]
//! rov-cli subscription revoke <username> --reason TEXT [--dry-run]
//! rov-cli subscription reconcile-order <order id> --payment-intent pi_... [--dry-run]
//!
//! Every command takes `--db PATH` (default ROV_DB_PATH) and `--json`. Run it where ROV_DB_PATH points to the
//! database, for example inside the app container. Before changing production, take an online SQLite backup of
//! /app/db/rov_app.db and try the command with --dry-run. Every change is added to admin_actions.jsonl next to
//! the database. `grant` adds the pass at once; `gift` sends one the user claims within 30 days. Both are kept
//! in the grant ledger with their reason, which `inspect` lists.

use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};

use chrono::{DateTime, SecondsFormat, Utc};
use rov_db::{DbError, Obj, UserDatabase};
use rov_server::config::Config;
use rov_server::routes::billing::{BillErr, apply_checkout_result};
use rov_server::stripe::{Stripe, StripeError};
use serde_json::{Map, Value, json};

const MAX_GRANT_DAYS: i64 = 365;
const MAX_GIFT_DAYS: i64 = 90;
const MAX_LIST_LIMIT: i64 = 200;
const ACTION_LOG_NAME: &str = "admin_actions.jsonl";

const USAGE: &str = "usage: rov-cli subscription inspect <username>
       rov-cli subscription orders [--username NAME] [--status pending|paid|closed] [--limit 20]
       rov-cli subscription grant <username> --tier pro|duo|business --days N --reason TEXT [--dry-run]
       rov-cli subscription gift <username> --tier pro|duo|business --days N --reason TEXT [--dry-run]
       rov-cli subscription gift-all --campaign KEY --days N (--claim-days D | --claim-until ISO|UNIX) --reason TEXT [--title-en TEXT] [--title-th TEXT] [--dry-run]
       rov-cli subscription revoke <username> --reason TEXT [--dry-run]
       rov-cli subscription reconcile-order <order id> --payment-intent pi_... [--dry-run]
       (every command: [--db PATH] [--json])";

/// Customer-facing tier names.
fn tier_name(tier: &str) -> &str {
    match tier {
        "pro" => "Pro",
        "duo" => "Duo",
        "business" => "Business",
        other => other,
    }
}

fn error_text(key: &str) -> String {
    match key {
        "group_member" => "This account uses a seat in someone else's team. It must leave that team first.",
        "duo_transition" => "This account owns an active Duo pass. Wait until it ends before granting another tier.",
        "higher_tier_active" => "A higher pass is already active. Grant that tier instead.",
        "recipient_group_member" => "This account uses a seat in someone else's team. It must leave that team first.",
        "recipient_duo_transition" => {
            "This account owns an active Duo pass. Wait until it ends before gifting another tier."
        }
        "recipient_has_higher_tier" => "A higher pass is already active. Gift that tier instead.",
        "recipient_paid_pass_active" => {
            "This account paid for another tier, whose paid days a gift would convert. Gift the tier it paid for."
        }
        "gift_recipient_not_found" => "No account with this name.",
        "no_active_pass" => "This account has no active pass of its own.",
        "checkout_order_mismatch" => "The Stripe payment does not match this order (amount or checkout session).",
        "checkout_session_mismatch" => "The Stripe payment does not match this order (mode, currency or account).",
        "checkout_payment_mismatch" => "Stripe reports another payment for this order.",
        other => other,
    }
    .to_string()
}

/// Why a command failed: `Lookup`/`Value` are the support person's mistakes (exit 1, "Nothing changed").
enum Fail {
    Lookup(String),
    Value(String),
    Stripe(StripeError),
    Io(String),
}

impl From<DbError> for Fail {
    fn from(e: DbError) -> Self {
        match e {
            DbError::Lookup(m) => Fail::Lookup(m),
            DbError::Value(m) => Fail::Value(m),
            other => Fail::Io(other.to_string()),
        }
    }
}

impl From<BillErr> for Fail {
    fn from(e: BillErr) -> Self {
        match e {
            BillErr::Stripe(e) => Fail::Stripe(e),
            BillErr::Value(m) => Fail::Value(m),
            BillErr::Db(e) => e.into(),
            BillErr::Internal => Fail::Value("The Stripe reply could not be read.".into()),
        }
    }
}

struct Args {
    command: String,
    target: Option<String>,
    opts: HashMap<&'static str, String>,
    json: bool,
    dry_run: bool,
    db: Option<PathBuf>,
}

fn bounded(text: &str, low: i64, high: i64) -> Result<i64, String> {
    match text.trim().parse::<i64>() {
        Ok(v) if (low..=high).contains(&v) => Ok(v),
        _ => Err(format!("must be a whole number from {low} to {high}")),
    }
}

fn parse(argv: &[String]) -> Result<Args, String> {
    let command = argv.first().cloned().ok_or("a command is required")?;
    let (takes_target, allowed, changes): (bool, &[&'static str], bool) = match command.as_str() {
        "inspect" => (true, &[], false),
        "orders" => (false, &["username", "status", "limit"], false),
        "grant" | "gift" => (true, &["tier", "days", "reason"], true),
        "gift-all" => {
            (false, &["campaign", "days", "claim-days", "claim-until", "reason", "title-en", "title-th"], true)
        }
        "revoke" => (true, &["reason"], true),
        "reconcile-order" => (true, &["payment-intent"], true),
        other => return Err(format!("unknown command {other:?}")),
    };
    let mut args = Args { command, target: None, opts: HashMap::new(), json: false, dry_run: false, db: None };
    let mut i = 1;
    while i < argv.len() {
        let raw = &argv[i];
        i += 1;
        if let Some(flag) = raw.strip_prefix("--") {
            let (name, inline) = match flag.split_once('=') {
                Some((n, v)) => (n, Some(v.to_string())),
                None => (flag, None),
            };
            match name {
                "json" => args.json = true,
                "dry-run" if changes => args.dry_run = true,
                _ => {
                    let value = match inline {
                        Some(v) => v,
                        None if i < argv.len() => {
                            i += 1;
                            argv[i - 1].clone()
                        }
                        None => return Err(format!("--{name} needs a value")),
                    };
                    if name == "db" {
                        args.db = Some(PathBuf::from(value));
                    } else if let Some(key) = allowed.iter().find(|k| **k == name) {
                        args.opts.insert(key, value);
                    } else {
                        return Err(format!("unknown option --{name}"));
                    }
                }
            }
        } else if takes_target && args.target.is_none() {
            args.target = Some(raw.clone());
        } else {
            return Err(format!("unexpected argument {raw:?}"));
        }
    }
    if takes_target && args.target.is_none() {
        return Err("the account or order is required".into());
    }
    // The checks argparse makes before anything runs.
    let need = |k: &str| -> Result<&String, String> { args.opts.get(k).ok_or(format!("--{k} is required")) };
    match args.command.as_str() {
        "orders" => {
            if let Some(s) = args.opts.get("status")
                && !["pending", "paid", "closed"].contains(&s.as_str())
            {
                return Err("--status must be pending, paid or closed".into());
            }
            if let Some(l) = args.opts.get("limit") {
                bounded(l, 1, MAX_LIST_LIMIT).map_err(|e| format!("--limit {e}"))?;
            }
        }
        "grant" | "gift" => {
            if !["pro", "duo", "business"].contains(&rov_db::normalize_tier(need("tier")?)) {
                return Err("--tier must be pro, duo or business".into());
            }
            bounded(need("days")?, 1, max_days(&args.command)).map_err(|e| format!("--days {e}"))?;
        }
        "gift-all" => {
            let key = need("campaign")?.trim();
            let valid_key = (3..=80).contains(&key.len())
                && key.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b':'))
                && !key.starts_with("free_pro_");
            if !valid_key {
                return Err(
                    "--campaign must be 3 to 80 ASCII [A-Za-z0-9_:-] characters and not start with free_pro_".into()
                );
            }
            bounded(need("days")?, 1, MAX_GIFT_DAYS).map_err(|e| format!("--days {e}"))?;
            let has_days = args.opts.contains_key("claim-days");
            let has_until = args.opts.contains_key("claim-until");
            if has_days == has_until {
                return Err("specify exactly one of --claim-days or --claim-until".into());
            }
            if let Some(cd) = args.opts.get("claim-days") {
                bounded(cd, 1, MAX_GIFT_DAYS).map_err(|e| format!("--claim-days {e}"))?;
            }
            if let Some(cu) = args.opts.get("claim-until") {
                parse_claim_until(cu)?;
            }
        }
        "reconcile-order" => {
            let pi = need("payment-intent")?;
            let alnum = pi.replace('_', "").chars().all(char::is_alphanumeric) && pi.len() > 3;
            if !pi.starts_with("pi_") || !alnum || pi.chars().count() > 100 {
                return Err("--payment-intent must look like pi_...".into());
            }
        }
        _ => {}
    }
    if ["grant", "gift", "gift-all", "revoke"].contains(&args.command.as_str()) {
        let reason = need("reason")?.split_whitespace().collect::<Vec<_>>().join(" ");
        if !(3..=300).contains(&reason.chars().count()) {
            return Err("--reason must be 3 to 300 characters".into());
        }
        args.opts.insert("reason", reason);
    }
    Ok(args)
}

fn parse_claim_until(raw: &str) -> Result<i64, String> {
    let trimmed = raw.trim();
    if trimmed.chars().all(|c| c.is_ascii_digit()) && !trimmed.is_empty() {
        return trimmed
            .parse::<i64>()
            .map_err(|_| "--claim-until must be a valid Unix timestamp or ISO-8601 date".into());
    }
    DateTime::parse_from_rfc3339(trimmed).map(|dt| dt.timestamp()).map_err(|_| {
        "--claim-until must be a Unix timestamp or RFC3339 timestamp (e.g. 2027-01-02T23:59:59+07:00)".into()
    })
}

fn max_days(command: &str) -> i64 {
    if command == "gift" { MAX_GIFT_DAYS } else { MAX_GRANT_DAYS }
}

fn when(stamp: Option<i64>) -> String {
    match stamp.filter(|s| *s != 0) {
        Some(s) => DateTime::from_timestamp(s, 0)
            .unwrap_or_default()
            .with_timezone(&rov_db::thailand_tz())
            .format("%Y-%m-%d %H:%M")
            .to_string(),
        None => "-".into(),
    }
}

fn int(v: &Value) -> Option<i64> {
    v.as_i64()
}

fn account(db: &UserDatabase, username: &str) -> Result<Obj, Fail> {
    db.find_billing_account(username)?.ok_or_else(|| Fail::Lookup(format!("No account named '{username}'.")))
}

fn own_pass(db: &UserDatabase, account: &Obj) -> Value {
    let expires = account.get("expires_at").and_then(int);
    let active = expires.is_some_and(|e| e != 0 && (e as f64) > db.now_f64());
    json!({
        "tier": account.get("tier").cloned().unwrap_or(Value::Null),
        "expires_at": account.get("expires_at").cloned().unwrap_or(Value::Null),
        "paid_until": account.get("paid_until").cloned().unwrap_or(Value::Null),
        "active": active,
    })
}

fn pass_text(state: &Value) -> String {
    let Some(tier) = state["tier"].as_str() else { return "none".into() };
    let paid = match int(&state["paid_until"]).filter(|p| *p != 0) {
        Some(p) => format!(", paid until {}", when(Some(p))),
        None => String::new(),
    };
    let ended = if state["active"] == true { "" } else { " (ended)" };
    format!("{} until {}{ended}{paid}", tier_name(tier), when(int(&state["expires_at"])))
}

/// Format minor units according to order currency (`thb` or `usd`).
fn money(minor: i64, currency: &str) -> String {
    let v = minor as f64 / 100.0;
    if currency.eq_ignore_ascii_case("usd") {
        format!("{v:.2} USD")
    } else if v.fract() == 0.0 {
        format!("{v:.0} THB")
    } else {
        format!("{v} THB")
    }
}

fn order_text(o: &Obj) -> String {
    let s = |k: &str| o.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let i = |k: &str| o.get(k).and_then(int);
    let currency = {
        let c = s("currency");
        if c.is_empty() { "thb".to_string() } else { c }
    };
    format!(
        "{}  {}  @{}  {} {}d  {}  {}  paid {}  {}",
        s("id"),
        when(i("created_at")),
        s("username"),
        tier_name(&s("tier")),
        i("days").unwrap_or(0),
        money(i("amount").unwrap_or(0), &currency),
        s("status"),
        when(i("paid_at")),
        o.get("stripe_payment_id").and_then(Value::as_str).filter(|p| !p.is_empty()).unwrap_or("-"),
    )
}

/// One grant ledger row: a gift, a support grant or a campaign claim.
fn grant_text(g: &Obj) -> String {
    let i = |k: &str| g.get(k).and_then(int);
    let kind = g.get("kind").and_then(Value::as_str).unwrap_or("");
    let length = match i("days").unwrap_or(0) {
        0 => format!("until {}", when(i("claim_by"))),
        d => format!("{d}d"),
    };
    let state = match i("claimed_at") {
        Some(at) => format!("claimed {}", when(Some(at))),
        None => format!("waiting, claim by {}", when(i("claim_by"))),
    };
    let reason = g.get("reason").and_then(Value::as_str).unwrap_or("-");
    format!(
        "{}  {kind}  {} {length}  {state}  {reason}",
        when(i("created_at")),
        tier_name(g.get("tier").and_then(Value::as_str).unwrap_or(""))
    )
}

fn inspect(db: &UserDatabase, args: &Args) -> Result<(Value, Vec<String>), Fail> {
    let acct = account(db, args.target.as_deref().unwrap_or_default())?;
    let user_id = acct.get("id").and_then(int).unwrap_or(0);
    let status = db.user_pass_status(user_id)?;
    let overview = db.team_overview(user_id)?;
    let team = overview.get("team").filter(|t| t.is_object());
    let orders = db.list_billing_orders(Some(user_id), None, None, 10)?;
    let grants = db.list_pass_grants(user_id, 10)?;
    let username = acct.get("username").and_then(Value::as_str).unwrap_or("").to_string();
    let own = own_pass(db, &acct);
    let team_json = team.map(|t| {
        json!({
            "owner": t["owner_username"],
            "members": t["members"].as_array().map_or(0, Vec::len),
            "capacity": t["capacity"],
            "invites": t["sent"].as_array().map_or(0, Vec::len),
        })
    });
    let result = json!({
        "username": username,
        "access": status.as_ref().map(|s| json!({"tier": s.tier, "source": s.source, "expires_at": s.expires_at})),
        "own_pass": own,
        "team": team_json,
        "orders": orders,
        "grants": grants,
    });
    let access = match &status {
        Some(s) => format!("{} ({}) until {}", tier_name(&s.tier), s.source, when(Some(s.expires_at))),
        None => "Free".into(),
    };
    let mut lines = vec![
        format!("Account:   @{username}"),
        format!("Access:    {access}"),
        format!("Own pass:  {}", pass_text(&own)),
    ];
    if let Some(t) = team_json {
        lines.push(format!(
            "Team:      @{}, {}/{} members, {} open invites",
            t["owner"].as_str().unwrap_or(""),
            t["members"],
            t["capacity"],
            t["invites"]
        ));
    }
    lines.push(format!("Orders:    {}", orders.len()));
    lines.extend(orders.iter().map(|o| format!("  {}", order_text(o))));
    lines.push(format!("Grants:    {}", grants.len()));
    lines.extend(grants.iter().map(|g| format!("  {}", grant_text(g))));
    Ok((result, lines))
}

fn orders(db: &UserDatabase, args: &Args) -> Result<(Value, Vec<String>), Fail> {
    let user_id = match args.opts.get("username") {
        Some(name) => account(db, name)?.get("id").and_then(int),
        None => None,
    };
    let limit = args.opts.get("limit").map_or(Ok(20), |l| bounded(l, 1, MAX_LIST_LIMIT)).unwrap_or(20);
    let rows = db.list_billing_orders(user_id, args.opts.get("status").map(String::as_str), None, limit)?;
    let mut lines: Vec<String> = rows.iter().map(order_text).collect();
    if lines.is_empty() {
        lines.push("No orders.".into());
    }
    Ok((json!({"orders": rows}), lines))
}

fn change_pass(db: &UserDatabase, args: &Args) -> Result<Map<String, Value>, Fail> {
    let acct = account(db, args.target.as_deref().unwrap_or_default())?;
    let user_id = acct.get("id").and_then(int).unwrap_or(0);
    let username = acct.get("username").and_then(Value::as_str).unwrap_or("").to_string();
    let mut details = Map::new();
    details.insert("username".into(), json!(username));
    details.insert("reason".into(), json!(args.opts["reason"]));
    details.insert("before".into(), own_pass(db, &acct));
    if args.command == "grant" || args.command == "gift" {
        let tier = rov_db::normalize_tier(&args.opts["tier"]);
        let days = bounded(&args.opts["days"], 1, max_days(&args.command)).unwrap_or(1);
        let reason = Some(args.opts["reason"].as_str());
        if args.command == "grant" {
            db.grant_support_pass(user_id, tier, days, reason)?;
        } else {
            let gift = db.create_pass_gift(None, Some(user_id), None, tier, days, reason)?;
            details.insert("gift_id".into(), gift["id"].clone());
            details.insert("claim_by".into(), gift["claim_by"].clone());
        }
        details.insert("tier".into(), json!(tier));
        details.insert("days".into(), json!(days));
    } else {
        db.revoke_pass(user_id)?;
    }
    details.insert("changed".into(), json!(true));
    details.insert("after".into(), own_pass(db, &account(db, &username)?));
    Ok(details)
}

fn reconcile(db: &UserDatabase, args: &Args, cfg: &Config) -> Result<Map<String, Value>, Fail> {
    let order_id = args.target.clone().unwrap_or_default();
    let payment = args.opts["payment-intent"].clone();
    let rows = db.list_billing_orders(None, None, Some(&order_id), 1)?;
    let order = rows.into_iter().next().ok_or_else(|| Fail::Lookup("No order with this id.".into()))?;
    let username = order.get("username").and_then(Value::as_str).unwrap_or("").to_string();
    let before = own_pass(db, &account(db, &username)?);
    let mut details = Map::new();
    details.insert("username".into(), json!(username));
    details.insert("order_id".into(), order["id"].clone());
    details.insert("payment_intent".into(), json!(payment));
    details.insert("before".into(), before.clone());
    match order.get("status").and_then(Value::as_str) {
        Some("paid") => {
            if order.get("stripe_payment_id").and_then(Value::as_str) != Some(payment.as_str()) {
                return Err(Fail::Value("This order was already paid with another payment.".into()));
            }
            details.insert("changed".into(), json!(false));
            details.insert("after".into(), before);
            return Ok(details);
        }
        Some("closed") => {
            return Err(Fail::Value(
                "This order is closed and stays closed. If the customer did pay, use `grant`.".into(),
            ));
        }
        _ => {}
    }
    if cfg.stripe_secret_key.is_empty() {
        return Err(Fail::Value("Stripe is not configured here.".into()));
    }
    // The typed payment id is only a search key; Stripe decides which order it paid for, and whether it was paid.
    let client = Stripe { base: &cfg.stripe_api_base, key: &cfg.stripe_secret_key };
    let mut params = Map::new();
    params.insert("payment_intent".into(), json!(payment));
    params.insert("limit".into(), json!(1));
    let found = client.list_sessions(&params).map_err(Fail::Stripe)?;
    let session = found["data"].as_array().and_then(|d| d.first()).cloned();
    let Some(session) = session.filter(|s| s["client_reference_id"] == order["id"]) else {
        return Err(Fail::Value("Stripe has no checkout for this order with that payment.".into()));
    };
    if session["status"] != "complete" || session["payment_status"] != "paid" {
        return Err(Fail::Value("Stripe does not report this payment as paid.".into()));
    }
    if session["payment_intent"].as_str() != Some(payment.as_str()) {
        return Err(Fail::Value("checkout_payment_mismatch".into()));
    }
    apply_checkout_result(db, &session, "", cfg.stripe_livemode())?;
    let settled = db.list_billing_orders(None, None, Some(&order_id), 1)?;
    if settled.first().and_then(|o| o.get("stripe_payment_id")).and_then(Value::as_str) != Some(payment.as_str()) {
        return Err(Fail::Value("The order changed at the same time. Check it with `orders`.".into()));
    }
    details.insert("changed".into(), json!(true));
    details.insert("after".into(), own_pass(db, &account(db, &username)?));
    Ok(details)
}

/// A throwaway copy, so that a dry run goes through exactly the same code as the real change.
fn rehearsal(path: &Path) -> Result<(PathBuf, PathBuf), Fail> {
    let dir = std::env::temp_dir().join(format!(
        "minidraft-dry-run-{}-{}",
        std::process::id(),
        Utc::now().timestamp_micros()
    ));
    std::fs::create_dir_all(&dir).map_err(|e| Fail::Io(e.to_string()))?;
    let copy = dir.join("copy.db");
    let conn = rusqlite::Connection::open(path).map_err(|e| Fail::Io(e.to_string()))?;
    conn.execute("VACUUM INTO ?", [copy.to_string_lossy()]).map_err(|e| Fail::Io(e.to_string()))?;
    Ok((dir, copy))
}

fn gift_all(db: &UserDatabase, args: &Args) -> Result<Map<String, Value>, Fail> {
    let key = args.opts["campaign"].trim();
    let days = bounded(&args.opts["days"], 1, MAX_GIFT_DAYS).map_err(Fail::Value)?;
    let claim_until = if let Some(cu) = args.opts.get("claim-until") {
        parse_claim_until(cu).map_err(Fail::Value)?
    } else {
        let claim_days = bounded(&args.opts["claim-days"], 1, MAX_GIFT_DAYS).map_err(Fail::Value)?;
        db.now()
            .checked_add(claim_days * 86_400)
            .ok_or_else(|| Fail::Value("Invalid campaign claim deadline".into()))?
    };
    let reason = args.opts["reason"].as_str();
    let title_en = args.opts.get("title-en").map(String::as_str);
    let title_th = args.opts.get("title-th").map(String::as_str);
    let mut details = db.create_campaign_pass_gifts(key, days, claim_until, reason, title_en, title_th)?;
    details.insert("reason".into(), json!(reason));
    Ok(details)
}

fn apply(path: &Path, args: &Args, cfg: &Config) -> Result<(Value, Vec<String>), Fail> {
    let run = |db: &UserDatabase| match args.command.as_str() {
        "reconcile-order" => reconcile(db, args, cfg),
        "gift-all" => gift_all(db, args),
        _ => change_pass(db, args),
    };
    let details = if args.dry_run {
        let (dir, copy) = rehearsal(path)?;
        let result = run(&UserDatabase::new(&copy));
        let _ = std::fs::remove_dir_all(dir);
        result?
    } else {
        // Opened first: a change that could not be recorded must not happen.
        let mut log = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path.with_file_name(ACTION_LOG_NAME))
            .map_err(|e| Fail::Io(e.to_string()))?;
        let details = run(&UserDatabase::new(path))?;
        if details["changed"] == true {
            let at = Utc::now().with_timezone(&rov_db::thailand_tz()).to_rfc3339_opts(SecondsFormat::Secs, false);
            let mut entry = Map::new();
            entry.insert("at".into(), json!(at));
            entry.insert("action".into(), json!(args.command));
            entry.extend(details.clone());
            writeln!(log, "{}", Value::Object(entry)).map_err(|e| Fail::Io(e.to_string()))?;
        }
        details
    };
    let changed = details["changed"] == true;
    let outcome = match (args.command.as_str(), changed, args.dry_run) {
        ("gift-all", false, _) if details["already_executed"] == true => "Campaign already executed; nothing changed.",
        ("gift-all", false, _) => "No eligible accounts; nothing changed.",
        (_, false, _) => "Already settled; nothing changed.",
        (_, true, true) => "Dry run: nothing was changed.",
        (_, true, false) => "Done.",
    };
    let mut lines = if args.command == "gift-all" {
        vec![
            format!("Campaign: {}", details["campaign_key"].as_str().unwrap_or("")),
            format!("Duration: {}d (claim by {})", details["days"], when(int(&details["claim_by"]))),
            format!(
                "Gifted:   {} total (Pro {}, Duo {}, Business {} | new Pro {}, extensions {})",
                details["total_gifted"],
                details["pro_gifted"],
                details["duo_gifted"],
                details["business_gifted"],
                details["new_pro_count"],
                details["extended_count"],
            ),
            format!(
                "Skipped:  {} team members, {} blocked (existing gifts: {})",
                details["skipped_team_member"], details["skipped_blocked"], details["existing_gifts"],
            ),
            format!("Inbox:    {} messages inserted", details["inbox_inserted"]),
        ]
    } else {
        let mut l = vec![
            format!("Account:  @{}", details["username"].as_str().unwrap_or("")),
            format!("Before:   {}", pass_text(&details["before"])),
            format!("After:    {}", pass_text(&details["after"])),
        ];
        if args.command == "gift" {
            l.push(format!(
                "Gift:     {} {}d, waiting for the user to claim it by {}",
                tier_name(details["tier"].as_str().unwrap_or("")),
                details["days"],
                when(int(&details["claim_by"]))
            ));
        }
        l
    };
    lines.push(outcome.to_string());
    let mut result = Map::new();
    result.insert("action".into(), json!(args.command));
    result.insert("dry_run".into(), json!(args.dry_run));
    result.extend(details);
    Ok((Value::Object(result), lines))
}

/// Python's `json.dumps(..., ensure_ascii=False, indent=2)`.
fn pretty(v: &Value) -> String {
    let mut buf = Vec::new();
    let fmt = serde_json::ser::PrettyFormatter::with_indent(b"  ");
    let mut ser = serde_json::Serializer::with_formatter(&mut buf, fmt);
    serde::Serialize::serialize(v, &mut ser).expect("JSON");
    String::from_utf8(buf).expect("UTF-8")
}

pub fn main(argv: &[String]) -> i32 {
    let args = match parse(argv) {
        Ok(a) => a,
        Err(e) => {
            eprintln!("{USAGE}\nrov-cli subscription: error: {e}");
            return 2;
        }
    };
    let base = std::env::var("ROV_BASE_DIR").map(PathBuf::from).unwrap_or_else(|_| std::env::current_dir().unwrap());
    if std::env::var_os("ROV_DOTENV_DISABLED").is_none() {
        rov_server::config::load_dotenv(&base);
    }
    let cfg = Config::from_env(&base);
    let path = args.db.clone().unwrap_or_else(|| cfg.app_db_path.clone());
    if !path.is_file() {
        eprintln!("Database not found; check --db or ROV_DB_PATH.");
        return 1;
    }
    // Multi-threaded: the Stripe client blocks on its requests, and only worker threads drive the IO.
    let runtime = tokio::runtime::Builder::new_multi_thread().worker_threads(1).enable_all().build().expect("runtime");
    let _enter = runtime.enter();
    let outcome = match args.command.as_str() {
        "inspect" => inspect(&UserDatabase::new(&path), &args),
        "orders" => orders(&UserDatabase::new(&path), &args),
        _ => apply(&path, &args, &cfg),
    };
    match outcome {
        Ok((result, lines)) => {
            println!("{}", if args.json { pretty(&result) } else { lines.join("\n") });
            0
        }
        Err(Fail::Stripe(e)) => {
            // The message can quote request details, so only the kind is shown.
            eprintln!("Nothing changed: Stripe request failed ({}).", e.class_name());
            1
        }
        Err(Fail::Lookup(m) | Fail::Value(m)) => {
            eprintln!("Nothing changed: {}", error_text(&m));
            1
        }
        Err(Fail::Io(m)) => {
            eprintln!("Failed: {m}");
            1
        }
    }
}
