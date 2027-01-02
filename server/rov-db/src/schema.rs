//! Schema creation and migrations. The layout matches what the old Python backend wrote, so production
//! databases from before the Rust server open unchanged.

use std::collections::HashSet;

use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};

use crate::{DbResult, LEGACY_BUSINESS_TIER};

const CREATE_SCRIPT: &str = r#"
                    CREATE TABLE IF NOT EXISTS users (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        username TEXT NOT NULL UNIQUE,
                        display_name TEXT NOT NULL,
                        password_hash TEXT NOT NULL,
                        created_at INTEGER NOT NULL,
                        google_sub TEXT,
                        email TEXT,
                        display_name_is_custom INTEGER NOT NULL DEFAULT 0,
                        display_name_change_count INTEGER NOT NULL DEFAULT 0,
                        display_name_changed_at INTEGER NOT NULL DEFAULT 0,
                        username_changed_at INTEGER NOT NULL DEFAULT 0,
                        theme TEXT NOT NULL DEFAULT 'violet',
                        name_frame_color TEXT
                    );

                    CREATE TABLE IF NOT EXISTS auth_sessions (
                        token_hash TEXT PRIMARY KEY,
                        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                        created_at INTEGER NOT NULL,
                        expires_at INTEGER NOT NULL
                    );

                    CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires
                        ON auth_sessions(expires_at);

                    CREATE INDEX IF NOT EXISTS idx_auth_sessions_user_created
                        ON auth_sessions(user_id, created_at);

                    CREATE TABLE IF NOT EXISTS user_draft_states (
                        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
                        payload_json TEXT NOT NULL,
                        updated_at INTEGER NOT NULL,
                        client_updated_at INTEGER
                    );

                    CREATE TABLE IF NOT EXISTS user_combat_builds (
                        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
                        payload_json TEXT NOT NULL,
                        updated_at INTEGER NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS user_practice_histories (
                        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
                        payload_json TEXT NOT NULL,
                        updated_at INTEGER NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS user_tier_lists (
                        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
                        payload_json TEXT NOT NULL,
                        updated_at INTEGER NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS user_ranked_pools (
                        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
                        position TEXT NOT NULL DEFAULT 'DS_Lane',
                        mode TEXT NOT NULL DEFAULT 'boost',
                        lanes_json TEXT NOT NULL DEFAULT '{}',
                        updated_at INTEGER NOT NULL DEFAULT 0
                    );

                    CREATE TABLE IF NOT EXISTS user_oauth_accounts (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                        provider TEXT NOT NULL,
                        provider_user_id TEXT NOT NULL,
                        email TEXT,
                        created_at INTEGER NOT NULL,
                        UNIQUE(provider, provider_user_id)
                    );

                    CREATE INDEX IF NOT EXISTS idx_user_oauth_user
                        ON user_oauth_accounts(user_id, created_at DESC);

                    CREATE TABLE IF NOT EXISTS pricing_survey_responses (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
                        client_id TEXT,
                        choice TEXT NOT NULL CHECK(choice IN ('willing', 'not_willing')),
                        is_guest INTEGER NOT NULL DEFAULT 0,
                        created_at INTEGER NOT NULL,
                        updated_at INTEGER NOT NULL
                    );

                    CREATE UNIQUE INDEX IF NOT EXISTS idx_pricing_survey_user
                        ON pricing_survey_responses(user_id) WHERE user_id IS NOT NULL;

                    CREATE UNIQUE INDEX IF NOT EXISTS idx_pricing_survey_client
                        ON pricing_survey_responses(client_id) WHERE client_id IS NOT NULL;

                    CREATE TABLE IF NOT EXISTS user_feedback (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
                        client_id TEXT,
                        message TEXT NOT NULL,
                        is_guest INTEGER NOT NULL DEFAULT 0,
                        page_context TEXT,
                        created_at INTEGER NOT NULL
                    );

                    CREATE INDEX IF NOT EXISTS idx_user_feedback_created
                        ON user_feedback(created_at DESC, id DESC);

                    CREATE INDEX IF NOT EXISTS idx_user_feedback_user
                        ON user_feedback(user_id, created_at DESC) WHERE user_id IS NOT NULL;

                    CREATE TABLE IF NOT EXISTS inbox_messages (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        target_user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
                        reply_to_feedback_id INTEGER REFERENCES user_feedback(id) ON DELETE SET NULL,
                        category TEXT NOT NULL DEFAULT 'update'
                            CHECK (category IN ('update', 'direct', 'billing', 'promo')),
                        title TEXT NOT NULL,
                        body TEXT NOT NULL,
                        title_th TEXT,
                        body_th TEXT,
                        dedupe_key TEXT,
                        created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
                        created_at TEXT NOT NULL
                    );

                    CREATE INDEX IF NOT EXISTS idx_inbox_target_created
                        ON inbox_messages(target_user_id, created_at DESC, id DESC);

                    CREATE INDEX IF NOT EXISTS idx_inbox_feedback_reply
                        ON inbox_messages(reply_to_feedback_id, created_at DESC)
                        WHERE reply_to_feedback_id IS NOT NULL;

                    CREATE TABLE IF NOT EXISTS inbox_reads (
                        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                        message_id INTEGER NOT NULL REFERENCES inbox_messages(id) ON DELETE CASCADE,
                        read_at TEXT NOT NULL,
                        PRIMARY KEY (user_id, message_id)
                    );

                    CREATE INDEX IF NOT EXISTS idx_inbox_reads_message ON inbox_reads(message_id);

                    CREATE TABLE IF NOT EXISTS admin_notifications (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        kind TEXT NOT NULL
                            CHECK (kind IN ('feedback', 'subscription', 'signup', 'promo', 'gift', 'survey')),
                        title TEXT NOT NULL,
                        body TEXT NOT NULL,
                        title_th TEXT NOT NULL,
                        body_th TEXT NOT NULL,
                        actor_username TEXT,
                        target_section TEXT NOT NULL DEFAULT 'overview'
                            CHECK (target_section IN ('overview', 'messages', 'revenue', 'members')),
                        dedupe_key TEXT,
                        created_at TEXT NOT NULL
                    );

                    CREATE INDEX IF NOT EXISTS idx_admin_notifications_created
                        ON admin_notifications(created_at DESC, id DESC);

                    CREATE UNIQUE INDEX IF NOT EXISTS idx_admin_notifications_dedupe
                        ON admin_notifications(dedupe_key) WHERE dedupe_key IS NOT NULL;

                    CREATE TABLE IF NOT EXISTS admin_notification_reads (
                        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                        notification_id INTEGER NOT NULL REFERENCES admin_notifications(id) ON DELETE CASCADE,
                        read_at TEXT NOT NULL,
                        PRIMARY KEY (user_id, notification_id)
                    );

                    CREATE INDEX IF NOT EXISTS idx_admin_notification_reads_notif
                        ON admin_notification_reads(notification_id);

                    CREATE TABLE IF NOT EXISTS site_announcements (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        tone TEXT NOT NULL DEFAULT 'update'
                            CHECK (tone IN ('update', 'promo', 'warn', 'critical')),
                        audience TEXT NOT NULL DEFAULT 'all'
                            CHECK (audience IN ('all', 'guest', 'free', 'paid')),
                        title TEXT NOT NULL,
                        body TEXT NOT NULL,
                        cta_label TEXT,
                        cta_url TEXT,
                        is_active INTEGER NOT NULL DEFAULT 1,
                        starts_at INTEGER,
                        ends_at INTEGER,
                        created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
                        created_at TEXT NOT NULL,
                        updated_at TEXT NOT NULL
                    );

                    CREATE INDEX IF NOT EXISTS idx_site_announcements_active
                        ON site_announcements(is_active, id DESC);

                    CREATE TABLE IF NOT EXISTS daily_visits (
                        client_id TEXT NOT NULL,
                        visit_date TEXT NOT NULL,
                        user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
                        first_seen_date TEXT NOT NULL,
                        created_at INTEGER NOT NULL,
                        PRIMARY KEY (client_id, visit_date)
                    );

                    CREATE INDEX IF NOT EXISTS idx_daily_visits_date
                        ON daily_visits(visit_date);

                    CREATE INDEX IF NOT EXISTS idx_daily_visits_first_seen
                        ON daily_visits(first_seen_date);

                    CREATE TABLE IF NOT EXISTS user_usage_daily (
                        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                        usage_date TEXT NOT NULL,
                        predict_count INTEGER NOT NULL DEFAULT 0,
                        draft_save_count INTEGER NOT NULL DEFAULT 0,
                        last_seen_at INTEGER NOT NULL DEFAULT 0,
                        PRIMARY KEY (user_id, usage_date)
                    );

                    CREATE INDEX IF NOT EXISTS idx_user_usage_daily_date
                        ON user_usage_daily(usage_date);

                    CREATE TABLE IF NOT EXISTS predict_quota_daily (
                        actor TEXT NOT NULL,
                        usage_date TEXT NOT NULL,
                        predict_count INTEGER NOT NULL DEFAULT 0,
                        practice_predict_count INTEGER NOT NULL DEFAULT 0,
                        practice_quota_count INTEGER NOT NULL DEFAULT 0,
                        PRIMARY KEY (actor, usage_date)
                    );

                    CREATE TABLE IF NOT EXISTS game_plan_quota (
                        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                        week_start TEXT NOT NULL,
                        draft_key TEXT NOT NULL,
                        created_at INTEGER NOT NULL,
                        PRIMARY KEY (user_id, week_start, draft_key)
                    );

                    CREATE TABLE IF NOT EXISTS site_events_daily (
                        event_date TEXT NOT NULL,
                        metric_key TEXT NOT NULL,
                        count INTEGER NOT NULL DEFAULT 0,
                        PRIMARY KEY (event_date, metric_key)
                    );

                    CREATE INDEX IF NOT EXISTS idx_site_events_daily_key
                        ON site_events_daily(metric_key, event_date);

                    CREATE TABLE IF NOT EXISTS page_visits_daily (
                        client_id TEXT NOT NULL,
                        visit_date TEXT NOT NULL,
                        page TEXT NOT NULL,
                        user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
                        user_key INTEGER NOT NULL DEFAULT 0,
                        PRIMARY KEY (client_id, visit_date, page, user_key)
                    );

                    CREATE INDEX IF NOT EXISTS idx_page_visits_daily_date
                        ON page_visits_daily(visit_date, page);

                    CREATE TABLE IF NOT EXISTS team_memberships (
                        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
                        owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                        tier TEXT NOT NULL CHECK(tier IN ('duo', 'business')),
                        CHECK(user_id <> owner_id)
                    );
                    CREATE INDEX IF NOT EXISTS idx_team_members_owner ON team_memberships(owner_id, tier);
                    CREATE TABLE IF NOT EXISTS team_invites (
                        owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                        tier TEXT NOT NULL CHECK(tier IN ('duo', 'business')),
                        expires_at INTEGER NOT NULL,
                        PRIMARY KEY(owner_id, user_id),
                        CHECK(user_id <> owner_id)
                    );
                    CREATE INDEX IF NOT EXISTS idx_team_invites_user ON team_invites(user_id);
                    CREATE TABLE IF NOT EXISTS team_history (
                        id INTEGER PRIMARY KEY,
                        owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                        tier TEXT NOT NULL CHECK(tier IN ('duo', 'business')),
                        author_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
                        source_id TEXT NOT NULL,
                        game_json TEXT NOT NULL,
                        UNIQUE(owner_id, tier, author_id, source_id)
                    );
                    CREATE INDEX IF NOT EXISTS idx_team_history_owner ON team_history(owner_id, tier, id DESC);
                    CREATE TABLE IF NOT EXISTS hero_pools (
                        id INTEGER PRIMARY KEY,
                        owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                        scope TEXT NOT NULL CHECK(scope IN ('personal', 'team')),
                        tier TEXT NOT NULL DEFAULT '' CHECK(tier IN ('', 'duo', 'business')),
                        team_name TEXT NOT NULL,
                        normalized_name TEXT NOT NULL,
                        lanes_json TEXT NOT NULL,
                        updated_at INTEGER NOT NULL,
                        UNIQUE(owner_id, scope, tier, normalized_name)
                    );
                    CREATE INDEX IF NOT EXISTS idx_hero_pools_owner_sort ON hero_pools(owner_id, scope, tier, updated_at DESC, id DESC);
                    CREATE TABLE IF NOT EXISTS live_rooms (
                        room_code TEXT PRIMARY KEY,
                        host_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
                        host_client_id TEXT,
                        is_paid INTEGER NOT NULL DEFAULT 0,
                        host_token_hash TEXT NOT NULL,
                        blue_token_hash TEXT NOT NULL,
                        red_token_hash TEXT NOT NULL,
                        spectator_token_hash TEXT NOT NULL,
                        config_json TEXT NOT NULL,
                        state_json TEXT NOT NULL,
                        status TEXT NOT NULL,
                        created_at INTEGER NOT NULL,
                        updated_at INTEGER NOT NULL,
                        expires_at INTEGER NOT NULL
                    );
                    CREATE INDEX IF NOT EXISTS idx_live_rooms_expires ON live_rooms(expires_at);
                    CREATE INDEX IF NOT EXISTS idx_live_rooms_host_user ON live_rooms(host_user_id, expires_at);
                    CREATE INDEX IF NOT EXISTS idx_live_rooms_host_client ON live_rooms(host_client_id, expires_at);
                    "#;

const HISTORY_LOG_SCHEMA: [&str; 6] = [
    r#"
            CREATE TABLE IF NOT EXISTS history_events (
                id INTEGER PRIMARY KEY,
                created_at INTEGER NOT NULL,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
                scope TEXT NOT NULL CHECK(scope IN ('personal', 'team')),
                action TEXT NOT NULL,
                cause TEXT NOT NULL,
                game_count INTEGER NOT NULL,
                games_before INTEGER,
                games_after INTEGER,
                games_json TEXT NOT NULL,
                client_build TEXT,
                device TEXT
            )
            "#,
    r#"CREATE INDEX IF NOT EXISTS idx_history_events_user ON history_events(user_id, id DESC)"#,
    r#"CREATE INDEX IF NOT EXISTS idx_history_events_created ON history_events(created_at)"#,
    r#"
            CREATE TABLE IF NOT EXISTS deleted_games (
                id INTEGER PRIMARY KEY,
                deleted_at INTEGER NOT NULL,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                scope TEXT NOT NULL CHECK(scope IN ('personal', 'team')),
                tier TEXT,
                author_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
                source_id TEXT NOT NULL,
                cause TEXT NOT NULL,
                game_json TEXT NOT NULL,
                restored_at INTEGER
            )
            "#,
    r#"CREATE INDEX IF NOT EXISTS idx_deleted_games_user ON deleted_games(user_id, id DESC)"#,
    r#"CREATE INDEX IF NOT EXISTS idx_deleted_games_deleted ON deleted_games(deleted_at)"#,
];

/// (table, column definitions) of the billing tables, rebuilt when an old CHECK constraint lacks a tier or length.
pub(crate) const BILLING_TABLES: [(&str, &str); 2] = [
    (
        "billing_passes",
        r#"
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        tier TEXT NOT NULL CHECK(tier IN ('pro', 'duo', 'business')),
        expires_at INTEGER NOT NULL
    "#,
    ),
    (
        "billing_orders",
        r#"
        id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
        tier TEXT NOT NULL CHECK(tier IN ('pro', 'duo', 'business')),
        days INTEGER NOT NULL CHECK(days IN (7, 30, 90)),
        amount INTEGER NOT NULL CHECK(amount > 0),
        currency TEXT NOT NULL DEFAULT 'thb' CHECK(currency IN ('thb', 'usd')),
        payment_method TEXT NOT NULL DEFAULT 'promptpay' CHECK(payment_method IN ('promptpay', 'card')),
        return_origin TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'paid', 'closed')),
        stripe_session_id TEXT UNIQUE,
        stripe_payment_id TEXT UNIQUE,
        paid_at INTEGER,
        CHECK((currency = 'thb' AND payment_method = 'promptpay') OR (currency = 'usd' AND payment_method = 'card'))
    "#,
    ),
];

fn columns(conn: &Connection, table: &str) -> DbResult<HashSet<String>> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let names = stmt.query_map([], |r| r.get::<_, String>("name"))?.collect::<Result<HashSet<_>, _>>()?;
    Ok(names)
}

const SCHEMA_VERSION: i64 = 1;

fn schema_version_tag(sqlite_schema_version: i64) -> i64 {
    (SCHEMA_VERSION << 20) | (sqlite_schema_version & 0xF_FFFF)
}

/// `ensure_schema` body: WAL, the CREATE script, then the migrations in one RAII IMMEDIATE transaction,
/// guarded by `PRAGMA user_version` (bound to SQLite's `schema_version` header) so already-migrated databases
/// skip migration probing on startup while still detecting out-of-band DDL changes.
pub(crate) fn create_and_migrate(conn: &mut Connection) -> DbResult<()> {
    conn.query_row("PRAGMA journal_mode=WAL", [], |_| Ok(()))?;
    let user_ver: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
    let schema_ver: i64 = conn.pragma_query_value(None, "schema_version", |r| r.get(0))?;
    if user_ver == schema_version_tag(schema_ver) {
        return Ok(());
    }
    conn.execute_batch(CREATE_SCRIPT)?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    migrate(&tx)?;
    let new_schema_ver: i64 = tx.pragma_query_value(None, "schema_version", |r| r.get(0))?;
    tx.pragma_update(None, "user_version", schema_version_tag(new_schema_ver))?;
    tx.commit()?;
    Ok(())
}

fn migrate(conn: &Connection) -> DbResult<()> {
    for statement in HISTORY_LOG_SCHEMA {
        conn.execute(statement, [])?;
    }
    ensure_billing_schema(conn)?;
    migrate_business_tier(conn)?;
    let inbox_cols = columns(conn, "inbox_messages")?;
    for column in ["title_th", "body_th", "dedupe_key"] {
        if !inbox_cols.contains(column) {
            conn.execute(&format!("ALTER TABLE inbox_messages ADD COLUMN {column} TEXT"), [])?;
        }
    }
    conn.execute(
        "\n                    CREATE UNIQUE INDEX IF NOT EXISTS idx_inbox_dedupe\n                    \
         ON inbox_messages(target_user_id, dedupe_key) WHERE dedupe_key IS NOT NULL\n                    ",
        [],
    )?;
    conn.execute("DROP INDEX IF EXISTS idx_hero_pools_owner", [])?;
    let cols = columns(conn, "users")?;
    if !cols.contains("google_sub") {
        conn.execute("ALTER TABLE users ADD COLUMN google_sub TEXT", [])?;
    }
    if !cols.contains("email") {
        conn.execute("ALTER TABLE users ADD COLUMN email TEXT", [])?;
    }
    if !columns(conn, "user_draft_states")?.contains("client_updated_at") {
        conn.execute("ALTER TABLE user_draft_states ADD COLUMN client_updated_at INTEGER", [])?;
    }
    for column in
        ["display_name_is_custom", "display_name_change_count", "display_name_changed_at", "username_changed_at"]
    {
        if !cols.contains(column) {
            conn.execute(&format!("ALTER TABLE users ADD COLUMN {column} INTEGER NOT NULL DEFAULT 0"), [])?;
        }
    }
    if !cols.contains("theme") {
        conn.execute("ALTER TABLE users ADD COLUMN theme TEXT NOT NULL DEFAULT 'violet'", [])?;
    }
    if !cols.contains("name_frame_color") {
        conn.execute("ALTER TABLE users ADD COLUMN name_frame_color TEXT", [])?;
    }
    conn.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub ON users(google_sub) WHERE google_sub IS NOT NULL",
        [],
    )?;
    let idx_sql: Option<Option<String>> = conn
        .query_row(
            "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_auth_sessions_user_created'",
            [],
            |r| r.get(0),
        )
        .map(Some)
        .or_else(|e| if e == rusqlite::Error::QueryReturnedNoRows { Ok(None) } else { Err(e) })?;
    if let Some(Some(sql)) = idx_sql
        && sql.to_uppercase().contains("DESC")
    {
        conn.execute("DROP INDEX idx_auth_sessions_user_created", [])?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_auth_sessions_user_created ON auth_sessions(user_id, created_at)",
            [],
        )?;
    }
    let visit_cols = columns(conn, "daily_visits")?;
    if !visit_cols.contains("predict_count") {
        conn.execute("ALTER TABLE daily_visits ADD COLUMN predict_count INTEGER NOT NULL DEFAULT 0", [])?;
    }
    if !visit_cols.contains("device_type") {
        conn.execute("ALTER TABLE daily_visits ADD COLUMN device_type TEXT", [])?;
    }
    let usage_cols = columns(conn, "user_usage_daily")?;
    for column in ["practice_complete_count", "rank_game_count", "practice_quota_count", "practice_predict_count"] {
        if !usage_cols.contains(column) {
            conn.execute(&format!("ALTER TABLE user_usage_daily ADD COLUMN {column} INTEGER NOT NULL DEFAULT 0"), [])?;
        }
    }
    if !columns(conn, "predict_quota_daily")?.contains("practice_quota_count") {
        // Guest Draft vs AI games, counted per client like guest AI calls.
        conn.execute("ALTER TABLE predict_quota_daily ADD COLUMN practice_quota_count INTEGER NOT NULL DEFAULT 0", [])?;
    }
    if !columns(conn, "page_visits_daily")?.contains("user_key") {
        // One row per account (0 = guest) so two members sharing a browser on one day both count. The rebuild
        // runs inside one savepoint: a failure at any step restores the original table.
        conn.execute_batch("SAVEPOINT migrate_page_visits")?;
        if let Err(e) = rebuild_page_visits_with_user_key(conn) {
            conn.execute_batch("ROLLBACK TO migrate_page_visits; RELEASE migrate_page_visits")?;
            return Err(e);
        }
        conn.execute_batch("RELEASE migrate_page_visits")?;
    }
    for sql in [
        "CREATE INDEX IF NOT EXISTS idx_page_visits_daily_date ON page_visits_daily(visit_date, page)",
        "CREATE INDEX IF NOT EXISTS idx_users_email ON users(email) WHERE email IS NOT NULL",
        "CREATE INDEX IF NOT EXISTS idx_users_created_at ON users(created_at)",
        "CREATE INDEX IF NOT EXISTS idx_daily_visits_user_date ON daily_visits(user_id, visit_date)",
        "CREATE INDEX IF NOT EXISTS idx_pricing_survey_updated ON pricing_survey_responses(updated_at DESC, id DESC)",
        "CREATE INDEX IF NOT EXISTS idx_team_invites_owner_tier_exp ON team_invites(owner_id, tier, expires_at)",
        "\n                    INSERT OR IGNORE INTO user_oauth_accounts (user_id, provider, provider_user_id, email, created_at)\n                    SELECT id, 'google', google_sub, email, created_at\n                    FROM users\n                    WHERE google_sub IS NOT NULL\n                    ",
    ] {
        conn.execute(sql, [])?;
    }
    Ok(())
}

fn rebuild_page_visits_with_user_key(conn: &Connection) -> DbResult<()> {
    conn.execute_batch(
        "ALTER TABLE page_visits_daily RENAME TO page_visits_daily_previous;
        DROP INDEX IF EXISTS idx_page_visits_daily_date;",
    )?;
    conn.execute(
        "\n            CREATE TABLE page_visits_daily (\n                client_id TEXT NOT NULL,\n                \
         visit_date TEXT NOT NULL,\n                page TEXT NOT NULL,\n                \
         user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,\n                \
         user_key INTEGER NOT NULL DEFAULT 0,\n                \
         PRIMARY KEY (client_id, visit_date, page, user_key)\n            )\n            ",
        [],
    )?;
    conn.execute(
        "INSERT INTO page_visits_daily (client_id, visit_date, page, user_id, user_key) \
         SELECT client_id, visit_date, page, user_id, COALESCE(user_id, 0) FROM page_visits_daily_previous",
        [],
    )?;
    conn.execute("DROP TABLE page_visits_daily_previous", [])?;
    Ok(())
}

/// Return the table's current definition, if it already exists.
fn table_sql(conn: &Connection, table: &str) -> DbResult<Option<String>> {
    Ok(conn
        .query_row("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?", [table], |r| r.get(0))
        .optional()?)
}

/// The tier tables have no inbound foreign keys. Preserve their IDs, other columns, and explicit
/// indexes while replacing the CHECK constraint inside the enclosing schema transaction.
fn rebuild_tier_table(conn: &Connection, table: &str, definition: &str) -> DbResult<()> {
    let indexes: Vec<String> = conn
        .prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL")?
        .query_map([table], |r| r.get(0))?
        .collect::<Result<_, _>>()?;
    conn.execute(&format!("CREATE TABLE {table}_new {definition}"), [])?;
    let old_cols = columns(conn, table)?;
    let cols: Vec<String> = conn
        .prepare(&format!("PRAGMA table_info({table}_new)"))?
        .query_map([], |r| r.get::<_, String>("name"))?
        .collect::<Result<Vec<_>, _>>()?
        .into_iter()
        .filter(|col| old_cols.contains(col))
        .collect();
    let values = cols
        .iter()
        .map(|col| if col == "tier" { "CASE WHEN tier = ? THEN 'business' ELSE tier END" } else { col.as_str() })
        .collect::<Vec<_>>()
        .join(", ");
    let cols = cols.join(", ");
    conn.execute(&format!("INSERT INTO {table}_new ({cols}) SELECT {values} FROM {table}"), [LEGACY_BUSINESS_TIER])?;
    conn.execute_batch(&format!("DROP TABLE {table}; ALTER TABLE {table}_new RENAME TO {table};"))?;
    for index in indexes {
        conn.execute(&index.replace(LEGACY_BUSINESS_TIER, "business"), [])?;
    }
    Ok(())
}

/// Migrate shared group data and archived deletions. Only tier-valued JSON properties change;
/// names, notes, hero tier labels, and other user-entered content retain their original value.
fn migrate_business_tier(conn: &Connection) -> DbResult<()> {
    for table in ["team_memberships", "team_invites", "team_history", "hero_pools"] {
        if let Some(sql) = table_sql(conn, table)?
            && sql.contains(LEGACY_BUSINESS_TIER)
        {
            let definition = &sql[sql.find('(').expect("tier table has a definition")..];
            rebuild_tier_table(conn, table, &definition.replace(LEGACY_BUSINESS_TIER, "business"))?;
        }
    }
    conn.execute("UPDATE deleted_games SET tier = 'business' WHERE tier = ?", [LEGACY_BUSINESS_TIER])?;
    for (table, column) in [
        ("user_draft_states", "payload_json"),
        ("user_combat_builds", "payload_json"),
        ("user_practice_histories", "payload_json"),
        ("user_tier_lists", "payload_json"),
        ("user_ranked_pools", "lanes_json"),
        ("team_history", "game_json"),
        ("hero_pools", "lanes_json"),
        ("history_events", "games_json"),
        ("deleted_games", "game_json"),
    ] {
        let paths: Vec<(i64, String)> = conn
            .prepare(&format!(
                "SELECT t.rowid, j.fullkey FROM {table} t, json_tree(
                CASE WHEN instr(t.{column}, ?) > 0 AND json_valid(t.{column}) THEN t.{column} END
             ) j WHERE j.key IN ('tier', 'team_tier', 'pass_tier', 'plan_tier') AND j.value = ?"
            ))?
            .query_map([LEGACY_BUSINESS_TIER; 2], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<Result<_, _>>()?;
        for (id, path) in paths {
            conn.execute(
                &format!("UPDATE {table} SET {column} = json_set({column}, ?, 'business') WHERE rowid = ?"),
                params![path, id],
            )?;
        }
    }
    Ok(())
}

fn ensure_billing_schema(conn: &Connection) -> DbResult<()> {
    for (table, definition) in BILLING_TABLES {
        match table_sql(conn, table)? {
            None => {
                conn.execute(&format!("CREATE TABLE {table} ({definition})"), [])?;
            }
            Some(sql)
                if !sql.contains("'duo'")
                    || sql.contains(LEGACY_BUSINESS_TIER)
                    || (table == "billing_orders"
                        && (!sql.contains("7, 30, 90") || !sql.contains("'usd'") || !sql.contains("'card'"))) =>
            {
                let mut extra = String::new();
                if table == "billing_passes" {
                    let cols = columns(conn, table)?;
                    for column in ["paid_until INTEGER", GRANT_SOURCE_COLUMN] {
                        if cols.contains(column.split_once(' ').map_or(column, |(name, _)| name)) {
                            extra += &format!(", {column}");
                        }
                    }
                }
                rebuild_tier_table(conn, table, &format!("({definition}{extra})"))?;
            }
            Some(_) => {}
        }
    }
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_billing_orders_user_created ON billing_orders(user_id, created_at DESC, id DESC);
        CREATE INDEX IF NOT EXISTS idx_billing_orders_user_status ON billing_orders(user_id, status);
        CREATE INDEX IF NOT EXISTS idx_billing_orders_created ON billing_orders(created_at DESC, id DESC);
        CREATE INDEX IF NOT EXISTS idx_billing_passes_expires_at ON billing_passes(expires_at);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_billing_orders_pending ON billing_orders(user_id) WHERE status = 'pending';",
    )?;
    if !columns(conn, "billing_passes")?.contains("paid_until") {
        add_paid_until(conn)?;
    }
    ensure_pass_gifts_schema(conn)?;
    if !columns(conn, "billing_passes")?.contains("grant_source") {
        add_grant_source(conn)?;
    }
    Ok(())
}

/// How the free part of a pass was last added: `promo`, `gift` or `manual`; NULL when it was only bought.
const GRANT_SOURCE_COLUMN: &str = "grant_source TEXT CHECK (grant_source IN ('promo', 'gift', 'manual'))";

/// Add `billing_passes.grant_source` and fill it from the grant ledger: a campaign whose end is the pass's end,
/// else a gift claimed after the last payment, else a manual grant when the pass outlasts what was paid.
fn add_grant_source(conn: &Connection) -> DbResult<()> {
    conn.execute(&format!("ALTER TABLE billing_passes ADD COLUMN {GRANT_SOURCE_COLUMN}"), [])?;
    conn.execute(
        "UPDATE billing_passes SET grant_source = CASE
            WHEN tier = 'pro' AND EXISTS (
                SELECT 1 FROM pass_gifts g WHERE g.user_id = billing_passes.user_id AND g.kind = 'promo'
                AND g.campaign_key = 'free_pro_' || billing_passes.expires_at
            ) THEN 'promo'
            WHEN EXISTS (
                SELECT 1 FROM pass_gifts g WHERE g.user_id = billing_passes.user_id AND g.kind = 'gift'
                AND g.claimed_at IS NOT NULL AND g.claimed_at >= COALESCE((
                    SELECT MAX(paid_at) FROM billing_orders o WHERE o.user_id = billing_passes.user_id AND o.status = 'paid'
                ), 0)
            ) THEN 'gift'
            WHEN COALESCE(paid_until, 0) < expires_at THEN 'manual'
        END",
        [],
    )?;
    Ok(())
}

fn ensure_pass_gifts_schema(conn: &Connection) -> DbResult<()> {
    // The ledger of every pass given for free: `gift` (claimed by the user within claim_by), `manual` (support
    // grant, claimed at once) and `promo` (a campaign claim; days 0, the pass ends at claim_by).
    const DEFINITION: &str = "(
            id INTEGER PRIMARY KEY,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            kind TEXT NOT NULL DEFAULT 'gift' CHECK (kind IN ('gift', 'manual', 'promo')),
            tier TEXT NOT NULL CHECK (tier IN ('pro','duo','business')),
            days INTEGER NOT NULL CHECK (days BETWEEN 0 AND 365),
            reason TEXT CHECK (length(reason) <= 300),
            campaign_key TEXT,
            created_by_user_id INTEGER,
            created_at INTEGER NOT NULL,
            claim_by INTEGER NOT NULL,
            claimed_at INTEGER
        )";
    // The table before campaigns and manual grants joined it, for rebuilding an old tier constraint first.
    const GIFTS_ONLY: &str = "(
            id INTEGER PRIMARY KEY,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            tier TEXT NOT NULL CHECK (tier IN ('pro','duo','business')),
            days INTEGER NOT NULL CHECK (days BETWEEN 1 AND 90),
            reason TEXT CHECK (length(reason) <= 200),
            created_by_user_id INTEGER,
            created_at INTEGER NOT NULL,
            claim_by INTEGER NOT NULL,
            claimed_at INTEGER
        )";
    if let Some(sql) = table_sql(conn, "pass_gifts")?
        && !sql.contains("'business'")
    {
        rebuild_tier_table(conn, "pass_gifts", if sql.contains("campaign_key") { DEFINITION } else { GIFTS_ONLY })?;
    }
    match table_sql(conn, "pass_gifts")? {
        None => {
            conn.execute(&format!("CREATE TABLE pass_gifts {DEFINITION}"), [])?;
        }
        Some(sql) if !sql.contains("campaign_key") => {
            const OLD: &str = "id, user_id, tier, days, reason, created_by_user_id, created_at, claim_by, claimed_at";
            conn.execute(&format!("CREATE TABLE pass_gifts_new {DEFINITION}"), [])?;
            conn.execute(&format!("INSERT INTO pass_gifts_new ({OLD}) SELECT {OLD} FROM pass_gifts"), [])?;
            conn.execute_batch("DROP TABLE pass_gifts; ALTER TABLE pass_gifts_new RENAME TO pass_gifts;")?;
        }
        Some(_) => {}
    }
    conn.execute("CREATE INDEX IF NOT EXISTS idx_pass_gifts_user ON pass_gifts(user_id, created_at, id)", [])?;
    conn.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_pass_gifts_campaign ON pass_gifts(user_id, campaign_key)
         WHERE campaign_key IS NOT NULL",
        [],
    )?;
    if table_sql(conn, "promo_claims")?.is_some() {
        // Campaign claims moved into the ledger; the campaign's end is the number in its key.
        conn.execute(
            "INSERT OR IGNORE INTO pass_gifts (user_id, kind, tier, days, campaign_key, created_at, claim_by, claimed_at)
             SELECT user_id, 'promo', 'pro', 0, promo_key, claimed_at,
                    CAST(substr(promo_key, length('free_pro_') + 1) AS INTEGER), claimed_at
             FROM promo_claims",
            [],
        )?;
        conn.execute("DROP TABLE promo_claims", [])?;
    }
    Ok(())
}

/// Add `billing_passes.paid_until` and fill it by replaying each user's promo claims and paid orders.
fn add_paid_until(conn: &Connection) -> DbResult<()> {
    conn.execute("ALTER TABLE billing_passes ADD COLUMN paid_until INTEGER", [])?;
    // Campaign claims replay too: from their old table, or from the grant ledger once they moved there.
    let promos = if table_sql(conn, "promo_claims")?.is_some() {
        "UNION ALL SELECT user_id, claimed_at, 'pro', 0, promo_key FROM promo_claims WHERE promo_key LIKE 'free_pro_%'"
    } else if table_sql(conn, "pass_gifts")?.is_some_and(|sql| sql.contains("campaign_key")) {
        "UNION ALL SELECT user_id, claimed_at, 'pro', 0, campaign_key FROM pass_gifts
         WHERE kind = 'promo' AND campaign_key LIKE 'free_pro_%'"
    } else {
        ""
    };
    let mut stmt = conn.prepare(&format!(
        "SELECT user_id, paid_at AS at, tier, days, NULL AS promo_key
        FROM billing_orders WHERE status = 'paid' AND paid_at IS NOT NULL
        {promos}
        ORDER BY at"
    ))?;
    let events: Vec<(i64, i64, String, i64, Option<String>)> = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))?
        .collect::<Result<_, _>>()?;
    let mut passes: indexmap::IndexMap<i64, (Option<String>, i64, i64)> = indexmap::IndexMap::new();
    for (user_id, at, tier, days, promo_key) in events {
        let (cur_tier, end, paid_until) = passes.get(&user_id).cloned().unwrap_or((None, 0, 0));
        let next = match promo_key {
            None => {
                let (t, e, paid) = crate::billing::extended_pass(cur_tier.as_deref(), end, &tier, days, at);
                (Some(t), e, paid_until.max(paid))
            }
            Some(key) => {
                let promo_end = key.strip_prefix("free_pro_").unwrap_or(&key);
                if !promo_end.is_empty() && promo_end.chars().all(|c| c.is_ascii_digit()) {
                    (Some("pro".to_string()), promo_end.parse().unwrap_or(0), paid_until)
                } else {
                    (cur_tier, end, paid_until)
                }
            }
        };
        passes.insert(user_id, next);
    }
    for (user_id, (_, _, paid_until)) in passes {
        if paid_until != 0 {
            conn.execute("UPDATE billing_passes SET paid_until = ? WHERE user_id = ?", params![paid_until, user_id])?;
        }
    }
    Ok(())
}
