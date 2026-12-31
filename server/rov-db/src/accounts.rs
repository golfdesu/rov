//! Registration, display names, Google/Discord OAuth users, password login and sessions
//!.

use std::sync::LazyLock;

use regex::Regex;
use rusqlite::{Connection, OptionalExtension, Row, params};

use crate::clock::{SystemTokens, TokenSource};
use crate::conn::Begin;
use crate::{
    AuthUser, DEFAULT_THEME, DbError, DbResult, SESSION_TTL_SECONDS, UserDatabase, VALID_THEMES,
    hash_password_with_salt, hash_session_token, is_integrity, normalize_hex_color, normalize_username, py_strip,
    value_err, verify_password,
};

/// Verified against when the user is unknown, so a failed login takes as long as a wrong password.
static DUMMY_PASSWORD_HASH: LazyLock<String> =
    LazyLock::new(|| hash_password_with_salt("dummy-timing-shield-password", &SystemTokens.token_bytes(16)).unwrap());
static NOT_USERNAME_CHAR: LazyLock<Regex> = LazyLock::new(|| Regex::new("[^a-z0-9_.-]").unwrap());

fn opt_text(r: &Row, col: &str) -> rusqlite::Result<Option<String>> {
    Ok(r.get::<_, Option<String>>(col)?.filter(|s| !s.is_empty()))
}

/// The display-name columns shared by every user query.
fn user_from_row(r: &Row, email: Option<String>, provider: &str) -> rusqlite::Result<AuthUser> {
    let theme = r
        .get::<_, Option<String>>("theme")?
        .filter(|t| VALID_THEMES.contains(&t.as_str()))
        .unwrap_or_else(|| DEFAULT_THEME.to_string());
    Ok(AuthUser {
        id: r.get("id")?,
        username: r.get("username")?,
        display_name: r.get("display_name")?,
        created_at: r.get("created_at")?,
        email,
        auth_provider: provider.to_string(),
        display_name_is_custom: r.get::<_, i64>("display_name_is_custom")? != 0,
        display_name_change_count: r.get("display_name_change_count")?,
        display_name_changed_at: r.get("display_name_changed_at")?,
        username_changed_at: r.get("username_changed_at")?,
        theme,
        name_frame_color: opt_text(r, "name_frame_color")?,
    })
}

impl UserDatabase {
    /// scrypt hash with a salt from the token source.
    pub fn hash_password(&self, password: &str) -> DbResult<String> {
        let chars = password.chars().count();
        if !(6..=128).contains(&chars) {
            return value_err("Password must be between 6 and 128 characters");
        }
        hash_password_with_salt(password, &self.tokens.token_bytes(16))
    }

    /// Delete up to 100 stale unused accounts when the user cap is reached, then refuse if it still is.
    pub(crate) fn prune_stale_if_full(&self, conn: &Connection, now: i64) -> DbResult<()> {
        let count = |c: &Connection| c.query_row("SELECT COUNT(*) AS cnt FROM users", [], |r| r.get::<_, i64>(0));
        let mut n = count(conn)?;
        if n >= self.max_users {
            // Stale: >30 days old, no active session, no saved data, never billed or granted a pass or promo.
            // Deleting a user cascades to all of these tables.
            let stale_cutoff = now - SESSION_TTL_SECONDS;
            conn.execute(
                concat!(
                    "
                DELETE FROM users
                WHERE id IN (
                    SELECT u.id FROM users u
                    WHERE u.created_at < ?
                      AND NOT EXISTS (
                          SELECT 1 FROM auth_sessions s WHERE s.user_id = u.id AND s.expires_at > ?
                      )
                      AND NOT EXISTS (SELECT 1 FROM user_draft_states d WHERE d.user_id = u.id)
                      AND NOT EXISTS (SELECT 1 FROM user_combat_builds c WHERE c.user_id = u.id)
                      AND NOT EXISTS (SELECT 1 FROM user_practice_histories p WHERE p.user_id = u.id)
                      AND NOT EXISTS (SELECT 1 FROM user_tier_lists tl WHERE tl.user_id = u.id)
                      AND NOT EXISTS (SELECT 1 FROM billing_orders o WHERE o.user_id = u.id)
                      AND NOT EXISTS (SELECT 1 FROM billing_passes bp WHERE bp.user_id = u.id)
                      AND NOT EXISTS (
                          SELECT 1 FROM pass_gifts pc
                          WHERE pc.user_id = u.id AND (pc.claimed_at IS NOT NULL OR pc.claim_by > ?)
                      )
                      AND NOT EXISTS (SELECT 1 FROM user_ranked_pools rp WHERE rp.user_id = u.id)
                      AND NOT EXISTS (SELECT 1 FROM hero_pools hp WHERE hp.owner_id = u.id)
                      AND NOT EXISTS (SELECT 1 FROM ",
                    team_seat_pass_join!(),
                    "
                          WHERE tm.user_id = u.id AND bp.expires_at > ?)
                    ORDER BY u.created_at ASC
                    LIMIT 100
                )
                "
                ),
                params![stale_cutoff, now, now, now],
            )?;
            n = count(conn)?;
        }
        if n >= self.max_users {
            return Err(DbError::Runtime("User registration limit reached on this server".into()));
        }
        Ok(())
    }

    pub fn register_user(&self, username: &str, password: &str, display_name: Option<&str>) -> DbResult<AuthUser> {
        let norm = normalize_username(username)?;
        let disp = match py_strip(display_name.unwrap_or("")) {
            "" => py_strip(username).to_string(),
            d => d.to_string(),
        };
        if disp.chars().count() > 40 {
            return value_err("Display name must be at most 40 characters");
        }
        let pw_hash = self.hash_password(password)?;
        let now = self.now();
        self.ensure_schema()?;
        let _guard = self.write_lock();
        self.deferred_tx(|conn| {
            self.prune_stale_if_full(conn, now)?;
            match conn.execute(
                "INSERT INTO users (username, display_name, password_hash, created_at) VALUES (?, ?, ?, ?)",
                params![norm, disp, pw_hash, now],
            ) {
                Ok(_) => {
                    let uid = conn.last_insert_rowid();
                    self.maybe_grant_signup_gift(conn, uid, now)?;
                    Ok(AuthUser::new(uid, &norm, &disp, now))
                }
                Err(e) if is_integrity(&e) => value_err("Username is already taken"),
                Err(e) => Err(e.into()),
            }
        })
    }

    /// Change the custom display name; three free changes, then one per cooldown period.
    pub fn update_display_name(&self, user: &AuthUser, display_name: &str) -> DbResult<Option<AuthUser>> {
        self.ensure_schema()?;
        let _guard = self.write_lock();
        // Serialize the quota check and update across concurrent sessions and server processes.
        self.tx(Begin::Immediate, |conn| {
            let row = conn
                .query_row(
                    "SELECT display_name, display_name_is_custom, display_name_change_count, display_name_changed_at
                    FROM users WHERE id = ?",
                    [user.id],
                    |r| {
                        Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)? != 0, r.get::<_, i64>(2)?, r.get::<_, i64>(3)?))
                    },
                )
                .optional()?;
            let Some((name, custom, count, changed_at)) = row else { return Ok(None) };
            let current = AuthUser {
                display_name: name,
                display_name_is_custom: custom,
                display_name_change_count: count,
                display_name_changed_at: changed_at,
                ..user.clone()
            };
            if display_name == current.display_label() {
                return Ok(Some(current));
            }
            let now = self.now();
            if let Some(available_at) = current.display_name_next_change_at()
                && now < available_at
            {
                return Err(DbError::DisplayNameCooldown { available_at, retry_after: available_at - now });
            }
            let updated = AuthUser {
                display_name: display_name.to_string(),
                display_name_is_custom: true,
                display_name_change_count: current.display_name_change_count + 1,
                display_name_changed_at: now,
                ..current
            };
            conn.execute(
                "UPDATE users SET display_name = ?, display_name_is_custom = 1,
                    display_name_change_count = ?, display_name_changed_at = ?
                WHERE id = ?",
                params![
                    updated.display_name,
                    updated.display_name_change_count,
                    updated.display_name_changed_at,
                    updated.id
                ],
            )?;
            Ok(Some(updated))
        })
    }

    /// Change the account username; subject to a 30-day cooldown after each change.
    pub fn update_username(&self, user: &AuthUser, username: &str) -> DbResult<Option<AuthUser>> {
        let norm = normalize_username(username)?;
        self.ensure_schema()?;
        let _guard = self.write_lock();
        self.tx(Begin::Immediate, |conn| {
            let row = conn
                .query_row("SELECT username, username_changed_at FROM users WHERE id = ?", [user.id], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
                })
                .optional()?;
            let Some((stored_username, changed_at)) = row else { return Ok(None) };
            let current = AuthUser { username: stored_username, username_changed_at: changed_at, ..user.clone() };
            if norm == current.username {
                return Ok(Some(current));
            }
            let now = self.now();
            if let Some(available_at) = current.username_next_change_at()
                && now < available_at
            {
                return Err(DbError::UsernameCooldown { available_at, retry_after: available_at - now });
            }
            match conn.execute(
                "UPDATE users SET username = ?, username_changed_at = ? WHERE id = ?",
                params![norm, now, current.id],
            ) {
                Ok(_) => Ok(Some(AuthUser { username: norm, username_changed_at: now, ..current })),
                Err(e) if is_integrity(&e) => value_err("Username is already taken"),
                Err(e) => Err(e.into()),
            }
        })
    }

    /// Update subscriber appearance preferences (`theme` and/or `name_frame_color`).
    /// `None` leaves the column unchanged; `Some(None)` resets `name_frame_color` to default.
    pub fn update_appearance(
        &self,
        user: &AuthUser,
        theme: Option<&str>,
        name_frame_color: Option<Option<&str>>,
    ) -> DbResult<Option<AuthUser>> {
        let next_theme_in = match theme {
            Some(t) if VALID_THEMES.contains(&t) => Some(t.to_string()),
            Some(_) => return value_err("Invalid theme"),
            None => None,
        };
        let next_frame_in = match name_frame_color {
            Some(Some(raw)) => match normalize_hex_color(raw) {
                Some(norm) => Some(Some(norm)),
                None => return value_err("Invalid color"),
            },
            Some(None) => Some(None),
            None => None,
        };
        self.ensure_schema()?;
        let _guard = self.write_lock();
        let found = self.tx(Begin::Immediate, |conn| {
            let row = conn
                .query_row("SELECT theme, name_frame_color FROM users WHERE id = ?", [user.id], |r| {
                    Ok((r.get::<_, Option<String>>(0)?, opt_text(r, "name_frame_color")?))
                })
                .optional()?;
            let Some((existing_theme, existing_frame)) = row else { return Ok(false) };
            let resolved_theme = next_theme_in
                .clone()
                .or_else(|| existing_theme.filter(|t| VALID_THEMES.contains(&t.as_str())))
                .unwrap_or_else(|| DEFAULT_THEME.to_string());
            let resolved_frame = match &next_frame_in {
                Some(v) => v.clone(),
                None => existing_frame,
            };
            let affected = conn.execute(
                "UPDATE users SET theme = ?, name_frame_color = ? WHERE id = ?",
                params![resolved_theme, resolved_frame, user.id],
            )?;
            Ok(affected > 0)
        })?;
        drop(_guard);
        if !found {
            return Ok(None);
        }
        self.get_user_by_id(user.id)
    }

    pub fn upsert_oauth_user(
        &self,
        provider: &str,
        provider_user_id: &str,
        email: Option<&str>,
        preferred_username: Option<&str>,
        display_name: Option<&str>,
        email_verified: bool,
    ) -> DbResult<AuthUser> {
        self.upsert_oauth_user_with_status(
            provider,
            provider_user_id,
            email,
            preferred_username,
            display_name,
            email_verified,
        )
        .map(|(user, _)| user)
    }

    /// Sign in or create an OAuth account, returning `(user, is_new_account)`.
    pub fn upsert_oauth_user_with_status(
        &self,
        provider: &str,
        provider_user_id: &str,
        email: Option<&str>,
        preferred_username: Option<&str>,
        display_name: Option<&str>,
        email_verified: bool,
    ) -> DbResult<(AuthUser, bool)> {
        let prov = py_strip(provider).to_lowercase();
        if prov != "google" && prov != "discord" {
            return value_err(format!("Unsupported OAuth provider: {provider}"));
        }
        let sub = py_strip(provider_user_id).to_string();
        if sub.is_empty() {
            return value_err("Invalid OAuth provider user id");
        }
        let clean_email = email.filter(|e| e.contains('@')).map(|e| py_strip(e).to_lowercase());
        let verified_email = clean_email.clone().filter(|e| !e.is_empty() && email_verified);
        let disp: String = py_strip(display_name.unwrap_or("")).chars().take(40).collect();
        let now = self.now();
        self.ensure_schema()?;
        let _guard = self.write_lock();
        self.tx(Begin::Immediate, |conn| {
            let row = conn
                .query_row(
                    "SELECT u.id, u.username, u.display_name, u.created_at, u.email, u.display_name_is_custom,
                           u.display_name_change_count, u.display_name_changed_at, u.username_changed_at,
                           u.theme, u.name_frame_color
                    FROM user_oauth_accounts a
                    JOIN users u ON u.id = a.user_id
                    WHERE a.provider = ? AND a.provider_user_id = ?",
                    params![prov, sub],
                    |r| {
                        let stored = opt_text(r, "email")?;
                        Ok((user_from_row(r, stored.clone(), &prov)?, stored))
                    },
                )
                .optional()?;
            if let Some((mut user, stored)) = row {
                if let Some(v) = &verified_email
                    && stored.as_deref().unwrap_or("").to_lowercase() != *v
                {
                    let email_taken: i64 = conn.query_row(
                        "SELECT COUNT(*) FROM users WHERE LOWER(email) = ? AND id != ?",
                        params![v, user.id],
                        |r| r.get(0),
                    )?;
                    if email_taken == 0 {
                        conn.execute("UPDATE users SET email = ? WHERE id = ?", params![v, user.id])?;
                        conn.execute(
                            "UPDATE user_oauth_accounts SET email = ? WHERE provider = ? AND provider_user_id = ?",
                            params![v, prov, sub],
                        )?;
                        user.email = Some(v.clone());
                    }
                }
                return Ok((user, false));
            }

            if let Some(v) = &verified_email {
                let mut stmt = conn.prepare(
                    "SELECT id, username, display_name, created_at, email, display_name_is_custom, \
                     display_name_change_count, display_name_changed_at, username_changed_at, theme, name_frame_color \
                     FROM users WHERE LOWER(email) = ? LIMIT 2",
                )?;
                let matches: Vec<AuthUser> = stmt
                    .query_map([v], |r| user_from_row(r, Some(v.clone()), &prov))?
                    .collect::<rusqlite::Result<_>>()?;
                if matches.len() > 1 {
                    return value_err("oauth_email_conflict");
                }
                if let Some(user) = matches.into_iter().next() {
                    let already_linked_same_provider: i64 = conn.query_row(
                        "SELECT COUNT(*) FROM user_oauth_accounts WHERE user_id = ? AND provider = ?",
                        params![user.id, prov],
                        |r| r.get(0),
                    )?;
                    if already_linked_same_provider > 0 {
                        return value_err("oauth_email_conflict");
                    }
                    conn.execute(
                        "INSERT INTO user_oauth_accounts (user_id, provider, provider_user_id, email, created_at) \
                         VALUES (?, ?, ?, ?, ?)",
                        params![user.id, prov, sub, v, now],
                    )?;
                    if prov == "google" {
                        conn.execute(
                            "UPDATE users SET google_sub = COALESCE(google_sub, ?) WHERE id = ?",
                            params![sub, user.id],
                        )?;
                    }
                    return Ok((user, false));
                }
            }

            self.prune_stale_if_full(conn, now)?;
            let preferred = py_strip(preferred_username.unwrap_or(""));
            let seed = if preferred.is_empty() {
                clean_email.as_deref().map(|e| e.split('@').next().unwrap_or("")).unwrap_or("").to_string()
            } else {
                preferred.to_string()
            };
            let local_part = NOT_USERNAME_CHAR.replace_all(&seed.to_lowercase(), "").to_string();
            let mut base = if local_part.len() >= 3 {
                local_part.chars().take(25).collect::<String>()
            } else {
                format!("{prov}_{local_part}").chars().take(25).collect()
            };
            if base.chars().count() < 3 {
                base = format!("{prov}_user");
            }
            let final_disp = if disp.is_empty() { base.clone() } else { disp.clone() };
            for attempt in 0..12 {
                let candidate = if attempt == 0 {
                    base.clone()
                } else {
                    format!("{}_{}", base.chars().take(25).collect::<String>(), self.tokens.token_hex(2))
                };
                conn.execute_batch("SAVEPOINT oauth_create_user")?;
                let created = (|| -> rusqlite::Result<i64> {
                    conn.execute(
                        "INSERT INTO users (username, display_name, password_hash, created_at, google_sub, email) \
                         VALUES (?, ?, '!oauth', ?, ?, ?)",
                        params![candidate, final_disp, now, (prov == "google").then_some(&sub), verified_email],
                    )?;
                    let uid = conn.last_insert_rowid();
                    conn.execute(
                        "INSERT INTO user_oauth_accounts (user_id, provider, provider_user_id, email, created_at) \
                         VALUES (?, ?, ?, ?, ?)",
                        params![uid, prov, sub, verified_email, now],
                    )?;
                    self.maybe_grant_signup_gift(conn, uid, now)?;
                    Ok(uid)
                })();
                match created {
                    Ok(uid) => {
                        conn.execute_batch("RELEASE SAVEPOINT oauth_create_user")?;
                        let mut user = AuthUser::new(uid, &candidate, &final_disp, now);
                        user.email = verified_email.clone();
                        user.auth_provider = prov.clone();
                        return Ok((user, true));
                    }
                    Err(e) if is_integrity(&e) => {
                        conn.execute_batch(
                            "ROLLBACK TO SAVEPOINT oauth_create_user; RELEASE SAVEPOINT oauth_create_user",
                        )?;
                    }
                    Err(e) => return Err(e.into()),
                }
            }
            Err(DbError::Runtime(format!("Could not allocate unique username for {prov} account")))
        })
    }

    pub fn upsert_google_user(&self, google_sub: &str, email: &str, display_name: Option<&str>) -> DbResult<AuthUser> {
        self.upsert_oauth_user("google", google_sub, Some(email), None, display_name, true)
    }

    pub fn upsert_google_user_with_status(
        &self,
        google_sub: &str,
        email: &str,
        display_name: Option<&str>,
    ) -> DbResult<(AuthUser, bool)> {
        self.upsert_oauth_user_with_status("google", google_sub, Some(email), None, display_name, true)
    }

    pub fn authenticate_user(&self, username: &str, password: &str) -> DbResult<Option<AuthUser>> {
        let Ok(norm) = normalize_username(username) else {
            verify_password(password, &DUMMY_PASSWORD_HASH);
            return Ok(None);
        };
        self.ensure_schema()?;
        let row = self.deferred_tx(|conn| {
            Ok(conn
                .query_row(
                    "SELECT id, username, display_name, password_hash, created_at, google_sub, email, \
                     display_name_is_custom, display_name_change_count, display_name_changed_at, username_changed_at, \
                     theme, name_frame_color \
                     FROM users WHERE username = ?",
                    [&norm],
                    |r| {
                        let provider = if opt_text(r, "google_sub")?.is_some() { "google" } else { "password" };
                        Ok((user_from_row(r, opt_text(r, "email")?, provider)?, r.get::<_, String>("password_hash")?))
                    },
                )
                .optional()?)
        })?;
        let Some((user, stored)) = row else {
            verify_password(password, &DUMMY_PASSWORD_HASH);
            return Ok(None);
        };
        Ok(verify_password(password, &stored).then_some(user))
    }

    /// New session token; keeps the user's 10 newest sessions and drops expired ones.
    pub fn create_session(&self, user_id: i64, ttl_seconds: Option<i64>) -> DbResult<String> {
        let token = self.tokens.token_urlsafe(32);
        let token_hash = hash_session_token(&token);
        let now = self.now();
        let expires_at = now + ttl_seconds.unwrap_or(SESSION_TTL_SECONDS);
        self.ensure_schema()?;
        let _guard = self.write_lock();
        self.deferred_tx(|conn| {
            conn.execute("DELETE FROM auth_sessions WHERE expires_at <= ?", [now])?;
            conn.execute(
                "
                DELETE FROM auth_sessions
                WHERE user_id = ? AND token_hash NOT IN (
                    SELECT token_hash FROM auth_sessions WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 9
                )
                ",
                params![user_id, user_id],
            )?;
            conn.execute(
                "INSERT INTO auth_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
                params![token_hash, user_id, now, expires_at],
            )?;
            Ok(())
        })?;
        Ok(token)
    }

    /// The account with this id, as `get_user_by_token` builds it (for `rov-cli db` and tests).
    pub fn get_user_by_id(&self, user_id: i64) -> DbResult<Option<AuthUser>> {
        self.ensure_schema()?;
        self.deferred_tx(|conn| {
            Ok(conn
                .query_row(
                    "
                    SELECT u.id, u.username, u.display_name, u.created_at, u.google_sub, u.email,
                           u.display_name_is_custom, u.display_name_change_count, u.display_name_changed_at,
                           u.username_changed_at, u.theme, u.name_frame_color,
                           (
                               SELECT a.provider FROM user_oauth_accounts a
                               WHERE a.user_id = u.id
                               ORDER BY a.id DESC LIMIT 1
                           ) AS oauth_provider
                    FROM users u WHERE u.id = ?
                    ",
                    [user_id],
                    |r| {
                        let provider = match opt_text(r, "oauth_provider")? {
                            Some(p) => p,
                            None if opt_text(r, "google_sub")?.is_some() => "google".into(),
                            None => "password".into(),
                        };
                        user_from_row(r, opt_text(r, "email")?, &provider)
                    },
                )
                .optional()?)
        })
    }

    pub fn get_user_by_token(&self, token: Option<&str>) -> DbResult<Option<AuthUser>> {
        let Some(token) = token.filter(|t| !t.is_empty()) else { return Ok(None) };
        let token_hash = hash_session_token(token);
        let now = self.now();
        self.ensure_schema()?;
        self.deferred_tx(|conn| {
            let row = conn
                .query_row(
                    "
                    SELECT u.id, u.username, u.display_name, u.created_at, u.google_sub, u.email,
                           u.display_name_is_custom, u.display_name_change_count, u.display_name_changed_at,
                           u.username_changed_at, u.theme, u.name_frame_color, s.expires_at,
                           (
                               SELECT a.provider FROM user_oauth_accounts a
                               WHERE a.user_id = u.id
                               ORDER BY a.id DESC LIMIT 1
                           ) AS oauth_provider
                    FROM auth_sessions s
                    JOIN users u ON u.id = s.user_id
                    WHERE s.token_hash = ?
                    ",
                    [&token_hash],
                    |r| {
                        let provider = match opt_text(r, "oauth_provider")? {
                            Some(p) => p,
                            None if opt_text(r, "google_sub")?.is_some() => "google".into(),
                            None => "password".into(),
                        };
                        Ok((user_from_row(r, opt_text(r, "email")?, &provider)?, r.get::<_, i64>("expires_at")?))
                    },
                )
                .optional()?;
            let Some((user, expires_at)) = row else { return Ok(None) };
            if expires_at <= now {
                conn.execute("DELETE FROM auth_sessions WHERE token_hash = ?", [&token_hash])?;
                return Ok(None);
            }
            Ok(Some(user))
        })
    }

    pub fn delete_session(&self, token: Option<&str>) -> DbResult<()> {
        let Some(token) = token.filter(|t| !t.is_empty()) else { return Ok(()) };
        let token_hash = hash_session_token(token);
        self.ensure_schema()?;
        let _guard = self.write_lock();
        self.deferred_tx(|conn| {
            conn.execute("DELETE FROM auth_sessions WHERE token_hash = ?", [&token_hash])?;
            Ok(())
        })
    }
}
