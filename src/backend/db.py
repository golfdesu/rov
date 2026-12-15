"""SQLite-backed multi-user authentication and isolated per-user persistence."""

from __future__ import annotations

import hashlib
import hmac
import json
import re
import secrets
import sqlite3
import threading
import time
from collections import OrderedDict, deque
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import TYPE_CHECKING, Any, Literal

if TYPE_CHECKING:
    pass

USERNAME_RE = re.compile(r"^[a-zA-Z0-9_.-]{3,32}$")
SESSION_COOKIE_NAME = "rov_session"
SESSION_TTL_SECONDS = 30 * 24 * 60 * 60  # 30 days (> 15-day open window)
MAX_USERS_DEFAULT = 2000
# Client-reported per-user game counters (Draft vs AI completions, Ranked games) are capped per day so a
# scripted client cannot inflate its own admin figures; real play stays far below these.
USER_DAILY_PRACTICE_COMPLETE_CAP = 100
USER_DAILY_RANK_GAME_CAP = 100
PAGE_VISIT_RETENTION_DAYS = 90
ADMIN_GROWTH_WINDOW_DAYS = 30
ADMIN_GROWTH_PROMO_LIST_LIMIT = 300
DISPLAY_NAME_FREE_CHANGES = 3
DISPLAY_NAME_COOLDOWN_SECONDS = 14 * 24 * 60 * 60
GROUP_CAPACITY = {"duo": 2, "team_pro": 5}
TEAM_HISTORY_LIMIT = 500
FREE_HISTORY_LIMIT = 7
PAID_HISTORY_LIMIT = 500
FREE_PRACTICE_HISTORY_LIMIT = 100
PAID_PRACTICE_HISTORY_LIMIT = 1000
FREE_WEEKLY_PRACTICE_LIMIT = 35
PRACTICE_WEEKLY_QUOTA_START_DATE = "2026-12-15"
FREE_HERO_POOL_LIMIT = 2
PAID_HERO_POOL_LIMIT = 50
TEAM_HERO_POOL_LIMIT = 50
HERO_POOL_LANES = ("DS_Lane", "Jungle", "Mid", "Dragon_Lane", "Roam")
INBOX_LIMIT = 30
INBOX_CATEGORIES = ("update", "direct", "billing", "promo")
PASS_TIER_NAME = {"pro": "Pro", "duo": "Duo", "team_pro": "Business"}
PASS_REMINDER_SECONDS = 72 * 60 * 60
THAILAND_TZ = timezone(timedelta(hours=7))
COACH_BRIEF_COOLDOWN_SECONDS = 20
COACH_BRIEF_LEASE_SECONDS = 30
COACH_BRIEF_CACHE_TTL_SECONDS = 30 * 86400
COACH_BRIEF_CACHE_PRUNE_INTERVAL_SECONDS = 3600
_VISIBLE_INBOX = """
    WITH broadcasts AS (
        SELECT * FROM inbox_messages WHERE target_user_id IS NULL
        ORDER BY created_at DESC, id DESC LIMIT :limit
    ), personal AS (
        SELECT m.* FROM inbox_messages m
        WHERE m.target_user_id = :user_id
        AND (
            m.dedupe_key IS NULL OR m.category <> 'direct' OR m.dedupe_key NOT GLOB 'team_invite:*'
            OR EXISTS (
                SELECT 1 FROM billing_passes b
                WHERE b.user_id = CAST(substr(m.dedupe_key, length('team_invite:') + 1) AS INTEGER)
                  AND b.expires_at > :now
                AND (
                    EXISTS (
                        SELECT 1 FROM team_invites i
                        WHERE i.owner_id = b.user_id AND i.user_id = :user_id
                          AND i.tier = b.tier AND i.expires_at > :now
                    )
                    OR EXISTS (
                        SELECT 1 FROM team_memberships t
                        WHERE t.user_id = :user_id AND t.owner_id = b.user_id AND t.tier = b.tier
                    )
                )
                AND m.id = (
                    SELECT latest.id FROM inbox_messages latest
                    WHERE latest.target_user_id = :user_id AND latest.category = 'direct'
                      AND latest.dedupe_key GLOB 'team_invite:' || b.user_id || ':' || :user_id || ':*'
                    ORDER BY latest.created_at DESC, latest.id DESC LIMIT 1
                )
            )
        )
        ORDER BY created_at DESC, id DESC LIMIT :limit
    ), visible AS (
        SELECT * FROM broadcasts UNION ALL SELECT * FROM personal
        ORDER BY created_at DESC, id DESC LIMIT :limit
    )
"""
BILLING_TABLES = {
    "billing_passes": """
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        tier TEXT NOT NULL CHECK(tier IN ('pro', 'duo', 'team_pro')),
        expires_at INTEGER NOT NULL
    """,
    "billing_orders": """
        id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
        tier TEXT NOT NULL CHECK(tier IN ('pro', 'duo', 'team_pro')),
        days INTEGER NOT NULL CHECK(days IN (7, 30, 90)),
        amount INTEGER NOT NULL CHECK(amount > 0),
        return_origin TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'paid', 'closed')),
        stripe_session_id TEXT UNIQUE,
        stripe_payment_id TEXT UNIQUE,
        paid_at INTEGER
    """,
}


def _epoch_ms(value: Any) -> int:
    """Read a stored epoch in milliseconds; values below 10**12 are legacy seconds and are scaled up."""
    stamp = int(value or 0)
    return stamp * 1000 if 0 < stamp < 10**12 else stamp


def billing_purchase_block(active_tier: str | None, requested_tier: str) -> str | None:
    if active_tier == requested_tier:
        return "pass_active"
    if active_tier == "pro":
        return None
    if active_tier == "team_pro":
        return "team_active"
    if active_tier is not None and (active_tier == "duo" or requested_tier == "duo"):
        return "duo_transition"
    return None


def normalize_username(username: str) -> str:
    """Validate and normalize a username to lowercase ASCII."""
    cleaned = username.strip()
    if not USERNAME_RE.fullmatch(cleaned):
        raise ValueError("Username must be 3-32 characters using only letters, numbers, '_', '-', or '.'")
    return cleaned.lower()


class DraftStateConflict(Exception):
    """A draft session write was based on an older version than the stored one."""

    def __init__(self, current: dict) -> None:
        super().__init__("stale_draft_session")
        self.current = current


class RankedPoolConflict(Exception):
    """A Ranked comfort-pool write was based on an older version than the stored one."""

    def __init__(self, current: dict | None) -> None:
        super().__init__("stale_ranked_pool")
        self.current = current


@dataclass(frozen=True)
class CoachBriefAdmission:
    status: Literal["reserved", "cached", "in_progress", "cooldown", "user_limit", "global_limit"]
    remaining: int
    reset_at: int
    retry_after: int | None = None
    brief_json: str | None = None
    reserved_at: int | None = None


def coach_brief_quota_window(now: int) -> tuple[str, int]:
    """Return the Bangkok calendar date and the next midnight as a Unix timestamp."""
    local = datetime.fromtimestamp(now, THAILAND_TZ)
    midnight = local.replace(hour=0, minute=0, second=0, microsecond=0) + timedelta(days=1)
    return local.date().isoformat(), int(midnight.timestamp())


def hash_password(password: str) -> str:
    """Hash a password using scrypt with a random 16-byte salt."""
    if len(password) < 6 or len(password) > 128:
        raise ValueError("Password must be between 6 and 128 characters")
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=2**14, r=8, p=1, dklen=32)
    return f"scrypt$16384$8$1${salt.hex()}${digest.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    """Verify a plaintext password against a stored scrypt digest in constant time."""
    try:
        algo, n_s, r_s, p_s, salt_hex, digest_hex = stored_hash.split("$", 5)
        if algo != "scrypt":
            return False
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(digest_hex)
        actual = hashlib.scrypt(
            password.encode("utf-8"),
            salt=salt,
            n=int(n_s),
            r=int(r_s),
            p=int(p_s),
            dklen=len(expected),
        )
        return hmac.compare_digest(actual, expected)
    except Exception:  # noqa: BLE001
        return False


def hash_session_token(token: str) -> str:
    """Hash an opaque session token with SHA-256 before storing or querying."""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


@dataclass(frozen=True)
class AuthUser:
    id: int
    username: str
    display_name: str
    created_at: int
    email: str | None = None
    auth_provider: str = "password"
    display_name_is_custom: bool = False
    display_name_change_count: int = 0
    display_name_changed_at: int = 0

    @property
    def display_label(self) -> str:
        name = self.display_name.strip()
        if self.display_name_is_custom and name:
            return name
        if self.auth_provider == "google" and name:
            first_name = name.split(maxsplit=1)[0]
            if "@" not in first_name:
                return first_name
        return f"@{self.username}"

    @property
    def display_name_changes_remaining(self) -> int:
        return max(0, DISPLAY_NAME_FREE_CHANGES - self.display_name_change_count)

    @property
    def display_name_next_change_at(self) -> int | None:
        if self.display_name_changes_remaining:
            return None
        return self.display_name_changed_at + DISPLAY_NAME_COOLDOWN_SECONDS


class DisplayNameCooldownError(ValueError):
    def __init__(self, available_at: int, retry_after: int):
        super().__init__("Display name is on cooldown")
        self.available_at = available_at
        self.retry_after = retry_after


class RateLimiter:
    """Thread-safe sliding-window rate limiter with lockout-preserving LRU eviction."""

    def __init__(self, max_attempts: int = 20, window_seconds: int = 60, max_keys: int = 8192):
        self.max_attempts = max_attempts
        self.window_seconds = window_seconds
        self.max_keys = max_keys
        self._lock = threading.Lock()
        self._hits: OrderedDict[str, deque[float]] = OrderedDict()

    def _evict_if_full(self, cutoff: float) -> None:
        if len(self._hits) < self.max_keys:
            return
        # Purge expired timestamps/keys first so active lockouts are not displaced by spray traffic.
        expired = []
        unlocked = []
        for k, dq in self._hits.items():
            while dq and dq[0] < cutoff:
                dq.popleft()
            if not dq:
                expired.append(k)
            elif len(dq) < self.max_attempts:
                unlocked.append(k)
        for k in expired:
            del self._hits[k]
        while len(self._hits) >= self.max_keys and unlocked:
            del self._hits[unlocked.pop(0)]
        while len(self._hits) >= self.max_keys:
            self._hits.popitem(last=False)

    def check_allowed(self, key: str) -> bool:
        """Return whether ``key`` is currently below max_attempts without recording a hit."""
        now = time.monotonic()
        cutoff = now - self.window_seconds
        with self._lock:
            q = self._hits.get(key)
            if q is None:
                return True
            while q and q[0] < cutoff:
                q.popleft()
            if not q:
                del self._hits[key]
                return True
            return len(q) < self.max_attempts

    def check_and_record(self, key: str) -> bool:
        now = time.monotonic()
        cutoff = now - self.window_seconds
        with self._lock:
            q = self._hits.get(key)
            if q is None:
                self._evict_if_full(cutoff)
                q = deque()
                self._hits[key] = q
            else:
                self._hits.move_to_end(key, last=True)
            while q and q[0] < cutoff:
                q.popleft()
            if len(q) >= self.max_attempts:
                return False
            q.append(now)
            return True


_DUMMY_PASSWORD_HASH = hash_password("dummy-timing-shield-password")


def _reject_nonfinite_json(val: str) -> None:
    raise ValueError(f"Non-standard JSON constant {val!r} is not allowed")


def _safe_json_loads(raw: str) -> dict | None:
    try:
        parsed = json.loads(raw, parse_constant=_reject_nonfinite_json)
        return parsed if isinstance(parsed, dict) else None
    except ValueError:
        return None


def _entry_recorded_ms(entry: dict) -> int | None:
    raw = entry.get("recordedAt")
    if not isinstance(raw, str) or not raw.strip():
        return None
    try:
        dt = datetime.fromisoformat(raw.strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return int(dt.timestamp() * 1000)


# UserDatabase methods live in per-domain mixins under src/backend/userdb/. They import the helpers above
# from this module, so these imports must stay after them.
from src.backend.userdb.accounts import AccountMixin
from src.backend.userdb.admin_reports import AdminReportsMixin
from src.backend.userdb.admin_stats import AdminStatsMixin
from src.backend.userdb.billing import BillingMixin
from src.backend.userdb.history_log import HistoryLogMixin
from src.backend.userdb.inbox import InboxMixin
from src.backend.userdb.teams import TeamMixin
from src.backend.userdb.telemetry import TelemetryMixin
from src.backend.userdb.user_state import UserStateMixin


class UserDatabase(
    BillingMixin,
    TeamMixin,
    AccountMixin,
    UserStateMixin,
    HistoryLogMixin,
    InboxMixin,
    TelemetryMixin,
    AdminStatsMixin,
    AdminReportsMixin,
):
    """Thread-safe SQLite storage isolating draft and combat data per user."""

    def __init__(self, db_path: Path, max_users: int = MAX_USERS_DEFAULT):
        self.db_path = db_path
        self.max_users = max_users
        self._lock = threading.Lock()
        self._initialized_path: Path | None = None
        self._coach_cache_cleanup_after = 0
        self._page_visits_pruned_on: str | None = None
        # One reusable connection per thread: opening a connection per call re-parses the schema and, when the
        # last connection closes, checkpoints the WAL (an fsync). ensure_schema() bumps the generation so a
        # recreated database file is never written through a stale connection.
        self._local = threading.local()
        self._conn_generation = 0
        self.db_path.parent.mkdir(parents=True, exist_ok=True)

    def _open_connection(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.db_path, timeout=5.0, check_same_thread=False)
        try:
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA foreign_keys=ON")
            conn.execute("PRAGMA busy_timeout=5000")
            conn.execute("PRAGMA synchronous=NORMAL")
            conn.execute("PRAGMA temp_store=MEMORY")
            conn.execute("PRAGMA cache_size=-16000")
        except BaseException:
            conn.close()
            raise
        return conn

    def close(self) -> None:
        """Close this thread's cached connection, e.g. before a tool deletes a temporary database file.

        Connections cached by other threads close when those threads or this object are garbage collected.
        """
        conn = getattr(self._local, "conn", None)
        self._local.conn = None
        if conn is not None:
            conn.close()

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        """Yield this thread's connection inside one transaction (commit on success, rollback on error).

        A nested call on the same thread gets its own short-lived connection, so it can never commit or roll
        back the outer transaction.
        """
        local = self._local
        if getattr(local, "in_use", False):
            conn = self._open_connection()
            try:
                with conn:
                    yield conn
            finally:
                conn.close()
            return
        conn = getattr(local, "conn", None)
        if conn is None or local.path != self.db_path or local.generation != self._conn_generation:
            if conn is not None:
                local.conn = None
                conn.close()
            conn = self._open_connection()
            local.conn, local.path, local.generation = conn, self.db_path, self._conn_generation
        local.in_use = True
        try:
            with conn:
                yield conn
        finally:
            local.in_use = False
            if conn.in_transaction:
                conn.rollback()

    def ensure_schema(self) -> None:
        if self._initialized_path == self.db_path and self.db_path.exists():
            return
        with self._lock:
            if self._initialized_path == self.db_path and self.db_path.exists():
                return
            self.db_path.parent.mkdir(parents=True, exist_ok=True)
            self._conn_generation += 1
            with self._connect() as conn:
                conn.execute("PRAGMA journal_mode=WAL")
                conn.executescript(
                    """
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
                        display_name_changed_at INTEGER NOT NULL DEFAULT 0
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
                        updated_at INTEGER NOT NULL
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

                    CREATE TABLE IF NOT EXISTS coach_brief_usage_daily (
                        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                        day_utc TEXT NOT NULL,
                        calls INTEGER NOT NULL,
                        last_requested_at INTEGER NOT NULL,
                        PRIMARY KEY (user_id, day_utc)
                    );
                    CREATE TABLE IF NOT EXISTS coach_brief_global_daily (
                        day_utc TEXT PRIMARY KEY,
                        calls INTEGER NOT NULL
                    );
                    CREATE TABLE IF NOT EXISTS coach_brief_cache (
                        cache_key TEXT PRIMARY KEY,
                        brief_json TEXT,
                        reserved_at INTEGER NOT NULL
                    );
                    CREATE INDEX IF NOT EXISTS idx_coach_brief_cache_reserved_at ON coach_brief_cache(reserved_at);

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
                        tier TEXT NOT NULL CHECK(tier IN ('duo', 'team_pro')),
                        CHECK(user_id <> owner_id)
                    );
                    CREATE INDEX IF NOT EXISTS idx_team_members_owner ON team_memberships(owner_id, tier);
                    CREATE TABLE IF NOT EXISTS team_invites (
                        owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                        tier TEXT NOT NULL CHECK(tier IN ('duo', 'team_pro')),
                        expires_at INTEGER NOT NULL,
                        PRIMARY KEY(owner_id, user_id),
                        CHECK(user_id <> owner_id)
                    );
                    CREATE INDEX IF NOT EXISTS idx_team_invites_user ON team_invites(user_id);
                    CREATE TABLE IF NOT EXISTS team_history (
                        id INTEGER PRIMARY KEY,
                        owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                        tier TEXT NOT NULL CHECK(tier IN ('duo', 'team_pro')),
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
                        tier TEXT NOT NULL DEFAULT '' CHECK(tier IN ('', 'duo', 'team_pro')),
                        team_name TEXT NOT NULL,
                        normalized_name TEXT NOT NULL,
                        lanes_json TEXT NOT NULL,
                        updated_at INTEGER NOT NULL,
                        UNIQUE(owner_id, scope, tier, normalized_name)
                    );
                    CREATE INDEX IF NOT EXISTS idx_hero_pools_owner_sort ON hero_pools(owner_id, scope, tier, updated_at DESC, id DESC);
                    """
                )
                conn.execute("BEGIN IMMEDIATE")
                self._ensure_billing_schema(conn)
                self._ensure_history_log_schema(conn)
                inbox_cols = {row["name"] for row in conn.execute("PRAGMA table_info(inbox_messages)")}
                for column in ("title_th", "body_th", "dedupe_key"):
                    if column not in inbox_cols:
                        conn.execute(f"ALTER TABLE inbox_messages ADD COLUMN {column} TEXT")
                conn.execute(
                    """
                    CREATE UNIQUE INDEX IF NOT EXISTS idx_inbox_dedupe
                    ON inbox_messages(target_user_id, dedupe_key) WHERE dedupe_key IS NOT NULL
                    """
                )
                conn.execute("DROP INDEX IF EXISTS idx_hero_pools_owner")
                cols = {str(r["name"]) for r in conn.execute("PRAGMA table_info(users)").fetchall()}
                if "google_sub" not in cols:
                    conn.execute("ALTER TABLE users ADD COLUMN google_sub TEXT")
                if "email" not in cols:
                    conn.execute("ALTER TABLE users ADD COLUMN email TEXT")
                for column in ("display_name_is_custom", "display_name_change_count", "display_name_changed_at"):
                    if column not in cols:
                        conn.execute(f"ALTER TABLE users ADD COLUMN {column} INTEGER NOT NULL DEFAULT 0")
                conn.execute(
                    "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub ON users(google_sub) WHERE google_sub IS NOT NULL"
                )
                idx_row = conn.execute(
                    "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_auth_sessions_user_created'"
                ).fetchone()
                if idx_row and idx_row["sql"] and "DESC" in str(idx_row["sql"]).upper():
                    conn.execute("DROP INDEX idx_auth_sessions_user_created")
                    conn.execute(
                        "CREATE INDEX IF NOT EXISTS idx_auth_sessions_user_created "
                        "ON auth_sessions(user_id, created_at)"
                    )
                visit_cols = {str(r["name"]) for r in conn.execute("PRAGMA table_info(daily_visits)").fetchall()}
                if "predict_count" not in visit_cols:
                    conn.execute("ALTER TABLE daily_visits ADD COLUMN predict_count INTEGER NOT NULL DEFAULT 0")
                if "device_type" not in visit_cols:
                    conn.execute("ALTER TABLE daily_visits ADD COLUMN device_type TEXT")
                usage_cols = {str(r["name"]) for r in conn.execute("PRAGMA table_info(user_usage_daily)").fetchall()}
                for column in ("practice_complete_count", "rank_game_count", "practice_quota_count"):
                    if column not in usage_cols:
                        conn.execute(f"ALTER TABLE user_usage_daily ADD COLUMN {column} INTEGER NOT NULL DEFAULT 0")
                page_cols = {str(r["name"]) for r in conn.execute("PRAGMA table_info(page_visits_daily)").fetchall()}
                if "user_key" not in page_cols:
                    # One row per account (0 = guest) so two members sharing a browser on one day both count.
                    # The rebuild runs inside one savepoint: a failure at any step restores the original table.
                    conn.execute("SAVEPOINT migrate_page_visits")
                    try:
                        self._rebuild_page_visits_with_user_key(conn)
                    except BaseException:
                        conn.execute("ROLLBACK TO migrate_page_visits")
                        conn.execute("RELEASE migrate_page_visits")
                        raise
                    conn.execute("RELEASE migrate_page_visits")
                conn.execute(
                    "CREATE INDEX IF NOT EXISTS idx_page_visits_daily_date ON page_visits_daily(visit_date, page)"
                )
                conn.execute("CREATE INDEX IF NOT EXISTS idx_users_email ON users(email) WHERE email IS NOT NULL")
                conn.execute("CREATE INDEX IF NOT EXISTS idx_users_created_at ON users(created_at)")
                conn.execute(
                    "CREATE INDEX IF NOT EXISTS idx_daily_visits_user_date ON daily_visits(user_id, visit_date)"
                )
                conn.execute(
                    "CREATE INDEX IF NOT EXISTS idx_pricing_survey_updated ON pricing_survey_responses(updated_at DESC, id DESC)"
                )
                conn.execute(
                    "CREATE INDEX IF NOT EXISTS idx_team_invites_owner_tier_exp ON team_invites(owner_id, tier, expires_at)"
                )
                conn.execute(
                    """
                    INSERT OR IGNORE INTO user_oauth_accounts (user_id, provider, provider_user_id, email, created_at)
                    SELECT id, 'google', google_sub, email, created_at
                    FROM users
                    WHERE google_sub IS NOT NULL
                    """
                )
            self._initialized_path = self.db_path

    @staticmethod
    def _rebuild_page_visits_with_user_key(conn: sqlite3.Connection) -> None:
        conn.execute("ALTER TABLE page_visits_daily RENAME TO page_visits_daily_previous")
        conn.execute("DROP INDEX IF EXISTS idx_page_visits_daily_date")
        conn.execute(
            """
            CREATE TABLE page_visits_daily (
                client_id TEXT NOT NULL,
                visit_date TEXT NOT NULL,
                page TEXT NOT NULL,
                user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
                user_key INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (client_id, visit_date, page, user_key)
            )
            """
        )
        conn.execute(
            """
            INSERT INTO page_visits_daily (client_id, visit_date, page, user_id, user_key)
            SELECT client_id, visit_date, page, user_id, COALESCE(user_id, 0)
            FROM page_visits_daily_previous
            """
        )
        conn.execute("DROP TABLE page_visits_daily_previous")

    @staticmethod
    def _ensure_billing_schema(conn: sqlite3.Connection) -> None:
        for table, definition in BILLING_TABLES.items():
            source = conn.execute("SELECT sql FROM sqlite_master WHERE name = ?", (table,)).fetchone()
            if source is None:
                conn.execute(f"CREATE TABLE {table} ({definition})")
            elif "'duo'" not in source["sql"] or (table == "billing_orders" and "7, 30, 90" not in source["sql"]):
                conn.execute(f"ALTER TABLE {table} RENAME TO {table}_previous")
                conn.execute(f"CREATE TABLE {table} ({definition})")
                columns = ", ".join(str(r["name"]) for r in conn.execute(f"PRAGMA table_info({table})"))
                conn.execute(f"INSERT INTO {table} ({columns}) SELECT {columns} FROM {table}_previous")
                conn.execute(f"DROP TABLE {table}_previous")
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_billing_orders_user_created ON billing_orders(user_id, created_at DESC, id DESC)"
        )
        conn.execute("CREATE INDEX IF NOT EXISTS idx_billing_orders_user_status ON billing_orders(user_id, status)")
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_billing_orders_created ON billing_orders(created_at DESC, id DESC)"
        )
        conn.execute("CREATE INDEX IF NOT EXISTS idx_billing_passes_expires_at ON billing_passes(expires_at)")
        conn.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_billing_orders_pending ON billing_orders(user_id) WHERE status = 'pending'"
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS promo_claims (
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                promo_key TEXT NOT NULL,
                claimed_at INTEGER NOT NULL,
                PRIMARY KEY (user_id, promo_key)
            )
            """
        )
        if "paid_until" not in {str(r["name"]) for r in conn.execute("PRAGMA table_info(billing_passes)")}:
            UserDatabase._add_paid_until(conn)

    def _prune_stale_if_full(self, conn: sqlite3.Connection, now: int) -> None:
        count_row = conn.execute("SELECT COUNT(*) AS cnt FROM users").fetchone()
        if count_row and int(count_row["cnt"]) >= self.max_users:
            # Prune stale unused accounts (>30d old, no active session, no saved data, never billed or granted a
            # pass or promo) before denying signup. Deleting a user cascades to all of these tables.
            stale_cutoff = now - SESSION_TTL_SECONDS
            conn.execute(
                """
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
                      AND NOT EXISTS (SELECT 1 FROM promo_claims pc WHERE pc.user_id = u.id)
                      AND NOT EXISTS (SELECT 1 FROM user_ranked_pools rp WHERE rp.user_id = u.id)
                      AND NOT EXISTS (SELECT 1 FROM hero_pools hp WHERE hp.owner_id = u.id)
                      AND NOT EXISTS (SELECT 1 FROM team_memberships m WHERE m.user_id = u.id AND EXISTS (
                          SELECT 1 FROM billing_passes b
                          WHERE b.user_id = m.owner_id AND b.tier = m.tier AND b.expires_at > ?
                      ))
                    ORDER BY u.created_at ASC
                    LIMIT 100
                )
                """,
                (stale_cutoff, now, now),
            )
            count_row = conn.execute("SELECT COUNT(*) AS cnt FROM users").fetchone()
        if count_row and int(count_row["cnt"]) >= self.max_users:
            raise RuntimeError("User registration limit reached on this server")
