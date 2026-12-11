"""Registration, display names, Google/Discord OAuth users, password login and sessions (UserDatabase mixin)."""

from __future__ import annotations

import re
import secrets
import sqlite3
from dataclasses import replace
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    pass

from src.backend import db
from src.backend.db import (
    _DUMMY_PASSWORD_HASH,
    SESSION_TTL_SECONDS,
    AuthUser,
    DisplayNameCooldownError,
    hash_password,
    hash_session_token,
    normalize_username,
    verify_password,
)


class AccountMixin:
    """Registration, display names, Google/Discord OAuth users, password login and sessions. Mixed into ``UserDatabase``; relies on its ``_connect`` and helpers."""

    def register_user(
        self,
        username: str,
        password: str,
        display_name: str | None = None,
    ) -> AuthUser:
        norm = normalize_username(username)
        disp = (display_name or "").strip() or username.strip()
        if len(disp) > 40:
            raise ValueError("Display name must be at most 40 characters")
        pw_hash = hash_password(password)
        now = int(db.time.time())
        self.ensure_schema()
        with self._lock, self._connect() as conn:
            self._prune_stale_if_full(conn, now)
            try:
                cur = conn.execute(
                    "INSERT INTO users (username, display_name, password_hash, created_at) VALUES (?, ?, ?, ?)",
                    (norm, disp, pw_hash, now),
                )
            except sqlite3.IntegrityError as exc:
                raise ValueError("Username is already taken") from exc
            return AuthUser(id=int(cur.lastrowid), username=norm, display_name=disp, created_at=now)

    def update_display_name(self, user: AuthUser, display_name: str) -> AuthUser | None:
        self.ensure_schema()
        with self._lock, self._connect() as conn:
            # Serialize the quota check and update across concurrent sessions and server processes.
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute(
                """
                SELECT display_name, display_name_is_custom, display_name_change_count, display_name_changed_at
                FROM users WHERE id = ?
                """,
                (user.id,),
            ).fetchone()
            if row is None:
                return None
            current = replace(
                user,
                display_name=str(row["display_name"]),
                display_name_is_custom=bool(row["display_name_is_custom"]),
                display_name_change_count=int(row["display_name_change_count"]),
                display_name_changed_at=int(row["display_name_changed_at"]),
            )
            if display_name == current.display_label:
                return current
            now = int(db.time.time())
            available_at = current.display_name_next_change_at
            if available_at is not None and now < available_at:
                raise DisplayNameCooldownError(available_at, available_at - now)
            updated = replace(
                current,
                display_name=display_name,
                display_name_is_custom=True,
                display_name_change_count=current.display_name_change_count + 1,
                display_name_changed_at=now,
            )
            conn.execute(
                """
                UPDATE users SET display_name = ?, display_name_is_custom = 1,
                    display_name_change_count = ?, display_name_changed_at = ?
                WHERE id = ?
                """,
                (updated.display_name, updated.display_name_change_count, updated.display_name_changed_at, updated.id),
            )
            return updated

    def upsert_oauth_user(
        self,
        provider: str,
        provider_user_id: str,
        email: str | None = None,
        preferred_username: str | None = None,
        display_name: str | None = None,
        email_verified: bool = False,
    ) -> AuthUser:
        prov = provider.strip().lower()
        if prov not in {"google", "discord"}:
            raise ValueError(f"Unsupported OAuth provider: {provider}")
        sub = provider_user_id.strip()
        if not sub:
            raise ValueError("Invalid OAuth provider user id")
        clean_email = email.strip().lower() if email and "@" in email else None
        verified_email = clean_email if (clean_email and email_verified) else None
        disp = (display_name or "").strip()[:40]
        now = int(db.time.time())
        self.ensure_schema()

        with self._lock, self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute(
                """
                SELECT u.id, u.username, u.display_name, u.created_at, u.email, u.display_name_is_custom,
                       u.display_name_change_count, u.display_name_changed_at
                FROM user_oauth_accounts a
                JOIN users u ON u.id = a.user_id
                WHERE a.provider = ? AND a.provider_user_id = ?
                """,
                (prov, sub),
            ).fetchone()
            if row is not None:
                effective_email = verified_email or (str(row["email"]) if row["email"] else None)
                if verified_email and str(row["email"] or "").lower() != verified_email:
                    conn.execute("UPDATE users SET email = ? WHERE id = ?", (verified_email, int(row["id"])))
                    conn.execute(
                        "UPDATE user_oauth_accounts SET email = ? WHERE provider = ? AND provider_user_id = ?",
                        (verified_email, prov, sub),
                    )
                return AuthUser(
                    id=int(row["id"]),
                    username=str(row["username"]),
                    display_name=str(row["display_name"]),
                    created_at=int(row["created_at"]),
                    email=effective_email,
                    auth_provider=prov,
                    display_name_is_custom=bool(row["display_name_is_custom"]),
                    display_name_change_count=int(row["display_name_change_count"]),
                    display_name_changed_at=int(row["display_name_changed_at"]),
                )

            if verified_email:
                email_row = conn.execute(
                    "SELECT id, username, display_name, created_at, email, display_name_is_custom, "
                    "display_name_change_count, display_name_changed_at "
                    "FROM users WHERE email = ?",
                    (verified_email,),
                ).fetchone()
                if email_row is not None:
                    uid = int(email_row["id"])
                    conn.execute(
                        "INSERT INTO user_oauth_accounts (user_id, provider, provider_user_id, email, created_at) "
                        "VALUES (?, ?, ?, ?, ?)",
                        (uid, prov, sub, verified_email, now),
                    )
                    if prov == "google":
                        conn.execute("UPDATE users SET google_sub = COALESCE(google_sub, ?) WHERE id = ?", (sub, uid))
                    return AuthUser(
                        id=uid,
                        username=str(email_row["username"]),
                        display_name=str(email_row["display_name"]),
                        created_at=int(email_row["created_at"]),
                        email=verified_email,
                        auth_provider=prov,
                        display_name_is_custom=bool(email_row["display_name_is_custom"]),
                        display_name_change_count=int(email_row["display_name_change_count"]),
                        display_name_changed_at=int(email_row["display_name_changed_at"]),
                    )

            self._prune_stale_if_full(conn, now)
            seed = (preferred_username or "").strip() or (clean_email.split("@", 1)[0] if clean_email else "")
            local_part = re.sub(r"[^a-z0-9_.-]", "", seed.lower())
            base = local_part[:25] if len(local_part) >= 3 else f"{prov}_{local_part}"[:25]
            if len(base) < 3:
                base = f"{prov}_user"

            final_disp = disp or base
            for _attempt in range(12):
                candidate = base if _attempt == 0 else f"{base[:25]}_{secrets.token_hex(2)}"
                conn.execute("SAVEPOINT oauth_create_user")
                try:
                    cur = conn.execute(
                        "INSERT INTO users (username, display_name, password_hash, created_at, google_sub, email) "
                        "VALUES (?, ?, '!oauth', ?, ?, ?)",
                        (candidate, final_disp, now, sub if prov == "google" else None, verified_email),
                    )
                    uid = int(cur.lastrowid)
                    conn.execute(
                        "INSERT INTO user_oauth_accounts (user_id, provider, provider_user_id, email, created_at) "
                        "VALUES (?, ?, ?, ?, ?)",
                        (uid, prov, sub, verified_email, now),
                    )
                    conn.execute("RELEASE SAVEPOINT oauth_create_user")
                    return AuthUser(
                        id=uid,
                        username=candidate,
                        display_name=final_disp,
                        created_at=now,
                        email=verified_email,
                        auth_provider=prov,
                    )
                except sqlite3.IntegrityError:
                    conn.execute("ROLLBACK TO SAVEPOINT oauth_create_user")
                    conn.execute("RELEASE SAVEPOINT oauth_create_user")
                    continue
            raise RuntimeError(f"Could not allocate unique username for {prov} account")

    def upsert_google_user(
        self,
        google_sub: str,
        email: str,
        display_name: str | None = None,
    ) -> AuthUser:
        return self.upsert_oauth_user(
            "google",
            google_sub,
            email=email,
            display_name=display_name,
            email_verified=True,
        )

    def authenticate_user(self, username: str, password: str) -> AuthUser | None:
        try:
            norm = normalize_username(username)
        except ValueError:
            verify_password(password, _DUMMY_PASSWORD_HASH)
            return None
        self.ensure_schema()
        with self._connect() as conn:
            row = conn.execute(
                "SELECT id, username, display_name, password_hash, created_at, google_sub, email, "
                "display_name_is_custom, display_name_change_count, display_name_changed_at "
                "FROM users WHERE username = ?",
                (norm,),
            ).fetchone()
        if row is None:
            verify_password(password, _DUMMY_PASSWORD_HASH)
            return None
        if not verify_password(password, str(row["password_hash"])):
            return None
        return AuthUser(
            id=int(row["id"]),
            username=str(row["username"]),
            display_name=str(row["display_name"]),
            created_at=int(row["created_at"]),
            email=str(row["email"]) if row["email"] else None,
            auth_provider="google" if row["google_sub"] else "password",
            display_name_is_custom=bool(row["display_name_is_custom"]),
            display_name_change_count=int(row["display_name_change_count"]),
            display_name_changed_at=int(row["display_name_changed_at"]),
        )

    def create_session(self, user_id: int, ttl_seconds: int = SESSION_TTL_SECONDS) -> str:
        token = secrets.token_urlsafe(32)
        token_hash = hash_session_token(token)
        now = int(db.time.time())
        expires_at = now + ttl_seconds
        self.ensure_schema()
        with self._lock, self._connect() as conn:
            conn.execute("DELETE FROM auth_sessions WHERE expires_at <= ?", (now,))
            conn.execute(
                """
                DELETE FROM auth_sessions
                WHERE user_id = ? AND token_hash NOT IN (
                    SELECT token_hash FROM auth_sessions WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 9
                )
                """,
                (user_id, user_id),
            )
            conn.execute(
                "INSERT INTO auth_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
                (token_hash, user_id, now, expires_at),
            )
        return token

    def get_user_by_token(self, token: str | None) -> AuthUser | None:
        if not token:
            return None
        token_hash = hash_session_token(token)
        now = int(db.time.time())
        self.ensure_schema()
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT u.id, u.username, u.display_name, u.created_at, u.google_sub, u.email,
                       u.display_name_is_custom, u.display_name_change_count, u.display_name_changed_at, s.expires_at,
                       (
                           SELECT a.provider FROM user_oauth_accounts a
                           WHERE a.user_id = u.id
                           ORDER BY a.id DESC LIMIT 1
                       ) AS oauth_provider
                FROM auth_sessions s
                JOIN users u ON u.id = s.user_id
                WHERE s.token_hash = ?
                """,
                (token_hash,),
            ).fetchone()
            if row is None:
                return None
            if int(row["expires_at"]) <= now:
                conn.execute("DELETE FROM auth_sessions WHERE token_hash = ?", (token_hash,))
                return None
            provider = (
                str(row["oauth_provider"]) if row["oauth_provider"] else ("google" if row["google_sub"] else "password")
            )
            return AuthUser(
                id=int(row["id"]),
                username=str(row["username"]),
                display_name=str(row["display_name"]),
                created_at=int(row["created_at"]),
                email=str(row["email"]) if row["email"] else None,
                auth_provider=provider,
                display_name_is_custom=bool(row["display_name_is_custom"]),
                display_name_change_count=int(row["display_name_change_count"]),
                display_name_changed_at=int(row["display_name_changed_at"]),
            )

    def delete_session(self, token: str | None) -> None:
        if not token:
            return
        token_hash = hash_session_token(token)
        self.ensure_schema()
        with self._lock, self._connect() as conn:
            conn.execute("DELETE FROM auth_sessions WHERE token_hash = ?", (token_hash,))
