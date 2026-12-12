"""Log of saved-game changes and a 30-day copy of deleted games (UserDatabase mixin)."""

from __future__ import annotations

import json
import re
import sqlite3
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

from src.backend import db
from src.backend.schemas import MAX_EPOCH_MS

HISTORY_EVENT_RETENTION_DAYS = 90
DELETED_GAME_RETENTION_DAYS = 30
RESTORED_HISTORY_MAX = 500
_DAY_MS = 86_400_000
_REJECTION_REPEAT_MS = 10 * 60_000
_LOGGED_GAMES_MAX = 100
_BUILD_RE = re.compile(r"[A-Za-z0-9_-]{1,32}")
_DRAFT_FIELDS = ("bluePicks", "redPicks", "blueBans", "redBans")


@dataclass(frozen=True)
class SaveOrigin:
    """Where a save came from. ``removed`` maps a game id to the button that removed it."""

    build: str | None = None
    device: str | None = None
    removed: Mapping[str, str] = field(default_factory=dict)

    @classmethod
    def from_headers(cls, build: str | None, user_agent: str | None) -> SaveOrigin:
        agent = user_agent or ""
        device = ("mobile" if re.search(r"Mobi|Android|iPhone|iPad", agent) else "desktop") if agent else None
        return cls(build if build and _BUILD_RE.fullmatch(build) else None, device)


def _account_name(text: str) -> str:
    return text.strip().lstrip("@").lower()


def _games_text(encoded: str) -> str | None:
    """The saved games inside an encoded draft session, or None if it has another layout."""
    start, end = encoded.find('"seriesGames": ['), encoded.rfind('], "updatedAt": ')
    return encoded[start:end] if 0 <= start < end else None


class HistoryLogMixin:
    """Records how saved games change and keeps deleted ones for a while. Mixed into ``UserDatabase``."""

    _history_pruned_day: int | None = None

    @staticmethod
    def _ensure_history_log_schema(conn: sqlite3.Connection) -> None:
        for statement in (
            """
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
            """,
            "CREATE INDEX IF NOT EXISTS idx_history_events_user ON history_events(user_id, id DESC)",
            "CREATE INDEX IF NOT EXISTS idx_history_events_created ON history_events(created_at)",
            """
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
            """,
            "CREATE INDEX IF NOT EXISTS idx_deleted_games_user ON deleted_games(user_id, id DESC)",
            "CREATE INDEX IF NOT EXISTS idx_deleted_games_deleted ON deleted_games(deleted_at)",
        ):
            conn.execute(statement)

    @staticmethod
    def _now_ms() -> int:
        return int(db.time.time() * 1000)

    def _prune_history_log(self, conn: sqlite3.Connection) -> None:
        """Delete expired rows, at most once per day. Every draft save calls this, so it does not wait for an event."""
        now = self._now_ms()
        if self._history_pruned_day == now // _DAY_MS:
            return
        conn.execute("DELETE FROM history_events WHERE created_at < ?", (now - HISTORY_EVENT_RETENTION_DAYS * _DAY_MS,))
        conn.execute("DELETE FROM deleted_games WHERE deleted_at < ?", (now - DELETED_GAME_RETENTION_DAYS * _DAY_MS,))
        self._history_pruned_day = now // _DAY_MS

    @staticmethod
    def _game_label(game: Mapping[str, Any]) -> str:
        name = game.get("seriesTitle") or game.get("seriesName") or ""
        return f"{name} G{game.get('gameNumber', '?')}".strip()[:100]

    def _add_history_event(
        self,
        conn: sqlite3.Connection,
        user_id: int,
        action: str,
        cause: str,
        games: Sequence[Mapping[str, Any]],
        *,
        scope: str = "personal",
        actor_id: int | None = None,
        before: int | None = None,
        after: int | None = None,
        origin: SaveOrigin | None = None,
    ) -> None:
        conn.execute(
            """
            INSERT INTO history_events (created_at, user_id, actor_id, scope, action, cause, game_count,
                                        games_before, games_after, games_json, client_build, device)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                self._now_ms(),
                user_id,
                actor_id,
                scope,
                action,
                cause,
                len(games),
                before,
                after,
                json.dumps(list(games[:_LOGGED_GAMES_MAX]), ensure_ascii=False),
                origin.build if origin else None,
                origin.device if origin else None,
            ),
        )

    def _keep_deleted_game(
        self,
        conn: sqlite3.Connection,
        user_id: int,
        source_id: str,
        cause: str,
        game_json: str,
        *,
        scope: str = "personal",
        tier: str | None = None,
        author_id: int | None = None,
    ) -> None:
        conn.execute(
            """
            INSERT INTO deleted_games (deleted_at, user_id, scope, tier, author_id, source_id, cause, game_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (self._now_ms(), user_id, scope, tier, author_id, source_id, cause, game_json),
        )

    def _log_draft_save(
        self,
        conn: sqlite3.Connection,
        user_id: int,
        previous: str | None,
        encoded: str,
        payload: Mapping[str, Any],
        origin: SaveOrigin | None,
        *,
        cleared: bool = False,
    ) -> None:
        """Log how a draft save changed the saved games. Most saves only move the board and stop at the text check."""
        self._prune_history_log(conn)
        stored_text = _games_text(previous) if previous else None
        if stored_text is not None and stored_text == _games_text(encoded):
            return

        def slot(game: Mapping[str, Any]) -> tuple:
            return (*self._series_key(game), game.get("gameNumber", 1))

        def by_id(games: Any) -> dict[str, dict]:
            return {str(game.get("id") or f"slot:{slot(game)}"): game for game in games or () if isinstance(game, dict)}

        old = by_id((db._safe_json_loads(previous) or {}).get("seriesGames")) if previous else {}
        new = by_id(payload.get("seriesGames"))
        added = [gid for gid in new if gid not in old]
        added_slots = {slot(new[gid]): gid for gid in added}
        origin = origin or SaveOrigin()
        changes: dict[tuple[str, str], list[dict]] = {}
        replacements = set()
        for gid, game in old.items():
            if gid in new:
                current = new[gid]
                fields = sorted(
                    key for key in game.keys() | current.keys() if (game.get(key) or None) != (current.get(key) or None)
                )
                if fields:
                    entry = {"id": gid, "label": self._game_label(current), "fields": fields}
                    changes.setdefault(("edited", "save"), []).append(entry)
                continue
            successor = added_slots.get(slot(game))
            if cleared:
                action, cause = "removed", "clear_all"
            elif gid in origin.removed:
                action, cause = "removed", f"delete_{origin.removed[gid]}"
            elif successor is not None:
                # Saving a game number again gives the game a new id.
                action, cause = "replaced", "save"
                replacements.add(successor)
            else:
                action, cause = "removed", "unknown" if origin.build else "old_client"
            changes.setdefault((action, cause), []).append({"id": gid, "label": self._game_label(game)})
            if action == "removed" or any(game.get(key) != new[successor].get(key) for key in _DRAFT_FIELDS):
                self._keep_deleted_game(
                    conn, user_id, gid, cause, json.dumps(game, ensure_ascii=False), author_id=user_id
                )
        fresh = [{"id": gid, "label": self._game_label(new[gid])} for gid in added if gid not in replacements]
        if fresh:
            changes["added", "save"] = fresh
        for (action, cause), games in changes.items():
            self._add_history_event(
                conn,
                user_id,
                action,
                cause,
                games,
                actor_id=user_id,
                before=len(old),
                after=len(new),
                origin=origin,
            )

    def record_rejected_save(
        self, user_id: int, cause: str, stored: int | None, sent: int, origin: SaveOrigin | None
    ) -> None:
        """Log a refused save. A browser may repeat it on every pick, so one row stands for ten minutes."""
        self.ensure_schema()
        with self._lock, self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            repeated = conn.execute(
                """
                SELECT 1 FROM history_events
                WHERE user_id = ? AND action = 'rejected' AND cause = ? AND created_at > ?
                """,
                (user_id, cause, self._now_ms() - _REJECTION_REPEAT_MS),
            ).fetchone()
            if not repeated:
                self._add_history_event(
                    conn, user_id, "rejected", cause, [], actor_id=user_id, before=stored, after=sent, origin=origin
                )

    def get_history_events(
        self, username: str | None = None, *, only_unknown: bool = False, limit: int = 100
    ) -> dict[str, Any]:
        """Newest events for the owner dashboard, with the number of unexplained losses in the last seven days."""
        self.ensure_schema()
        wheres: list[str] = []
        params: list[Any] = []
        if username and username.strip():
            wheres.append("u.username = ?")
            params.append(_account_name(username))
        if only_unknown:
            wheres.append("e.action = 'removed' AND e.cause = 'unknown'")
        where = f"WHERE {' AND '.join(wheres)}" if wheres else ""
        with self._connect() as conn:
            rows = conn.execute(
                f"""
                SELECT e.id, e.created_at, e.scope, e.action, e.cause, e.game_count, e.games_before, e.games_after,
                       e.games_json, e.client_build, e.device, u.username, a.username AS actor
                FROM history_events e
                JOIN users u ON u.id = e.user_id LEFT JOIN users a ON a.id = e.actor_id
                {where} ORDER BY e.id DESC LIMIT ?
                """,
                (*params, limit),
            ).fetchall()
            unknown = conn.execute(
                """
                SELECT COUNT(*) FROM history_events
                WHERE created_at > ? AND action = 'removed' AND cause = 'unknown'
                """,
                (self._now_ms() - 7 * _DAY_MS,),
            ).fetchone()[0]
        items = []
        for row in rows:
            item = dict(row)
            item["games"] = json.loads(item.pop("games_json"))
            moment = datetime.fromtimestamp(item["created_at"] / 1000, db.THAILAND_TZ)
            items.append({**item, "created_at": moment.isoformat(timespec="seconds")})
        return {"items": items, "unknown_7d": unknown}

    def list_deleted_games(self, username: str) -> list[dict[str, Any]]:
        self.ensure_schema()
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT d.* FROM deleted_games d JOIN users u ON u.id = d.user_id
                WHERE u.username = ? ORDER BY d.id DESC
                """,
                (_account_name(username),),
            ).fetchall()
        return [{**dict(row), "label": self._game_label(json.loads(row["game_json"]))} for row in rows]

    def restore_deleted_games(self, username: str, row_ids: Sequence[int]) -> list[str]:
        """Put deleted games back without touching the others. Returns the labels of the restored games.

        A game that is already in the history is skipped. Raises LookupError for an unknown row and ValueError
        when the history has no room.
        """
        self.ensure_schema()
        with self._lock, self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            name = _account_name(username)
            user = conn.execute("SELECT id FROM users WHERE username = ?", (name,)).fetchone()
            if user is None:
                raise LookupError("account not found")
            rows = []
            for row_id in dict.fromkeys(row_ids):
                row = conn.execute(
                    "SELECT * FROM deleted_games WHERE id = ? AND user_id = ?", (row_id, user["id"])
                ).fetchone()
                if row is None:
                    raise LookupError(f"deleted game {row_id} not found for this account")
                rows.append(row)
            restored = self._restore_personal_games(conn, user["id"], [r for r in rows if r["scope"] == "personal"])
            restored += self._restore_team_games(conn, user["id"], [r for r in rows if r["scope"] == "team"])
            now = self._now_ms()
            conn.executemany("UPDATE deleted_games SET restored_at = ? WHERE id = ?", [(now, r["id"]) for r in rows])
        return restored

    def _restore_personal_games(self, conn: sqlite3.Connection, user_id: int, rows: list[sqlite3.Row]) -> list[str]:
        saved = conn.execute(
            "SELECT payload_json, updated_at FROM user_draft_states WHERE user_id = ?", (user_id,)
        ).fetchone()
        state = (db._safe_json_loads(saved["payload_json"]) or {}) if saved else {}
        games = list(state.get("seriesGames") or [])
        before, known = len(games), {game.get("id") for game in games}
        added = []
        for row in rows:
            if row["source_id"] in known:
                continue
            games.append(json.loads(row["game_json"]))
            known.add(row["source_id"])
            added.append({"id": row["source_id"], "label": self._game_label(games[-1])})
        if not added:
            return []
        if len(games) > RESTORED_HISTORY_MAX:
            raise ValueError("history_full")
        # A newer version makes an open tab merge the restored games instead of overwriting them.
        version = min(max(self._now_ms(), (saved["updated_at"] if saved else 0) + 1), MAX_EPOCH_MS)
        state = {key: value for key, value in state.items() if key not in ("seriesGames", "updatedAt")}
        state |= {"seriesGames": games, "updatedAt": version}
        conn.execute(
            """
            INSERT INTO user_draft_states (user_id, payload_json, updated_at) VALUES (?, ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at
            """,
            (user_id, json.dumps(state, ensure_ascii=False, allow_nan=False), version),
        )
        self._add_history_event(conn, user_id, "restored", "support", added, before=before, after=len(games))
        return [game["label"] for game in added]

    def _restore_team_games(self, conn: sqlite3.Connection, owner_id: int, rows: list[sqlite3.Row]) -> list[str]:
        added = []
        for row in rows:
            inserted = conn.execute(
                """
                INSERT OR IGNORE INTO team_history (owner_id, tier, author_id, source_id, game_json)
                VALUES (?, ?, ?, ?, ?)
                """,
                (owner_id, row["tier"], row["author_id"], row["source_id"], row["game_json"]),
            ).rowcount
            if inserted:
                added.append({"id": row["source_id"], "label": self._game_label(json.loads(row["game_json"]))})
        for tier in {row["tier"] for row in rows}:
            total = conn.execute(
                "SELECT COUNT(*) FROM team_history WHERE owner_id = ? AND tier = ?", (owner_id, tier)
            ).fetchone()[0]
            if added and total > db.TEAM_HISTORY_LIMIT:
                raise ValueError("history_full")
        if added:
            self._add_history_event(conn, owner_id, "restored", "support", added, scope="team")
        return [game["label"] for game in added]
