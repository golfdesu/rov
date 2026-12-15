"""Per-user JSON state: draft session, combat builds and practice history (UserDatabase mixin)."""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Sequence
from typing import TYPE_CHECKING

from src.backend.schemas import MAX_EPOCH_MS

if TYPE_CHECKING:
    from src.backend.userdb.history_log import SaveOrigin

from src.backend import db
from src.backend.db import (
    DraftStateConflict,
    _entry_recorded_ms,
    _safe_json_loads,
)


class UserStateMixin:
    """Per-user JSON state: draft session, combat builds and practice history. Mixed into ``UserDatabase``; relies on its ``_connect`` and helpers."""

    _USER_STATE_TABLES = ("user_draft_states", "user_combat_builds", "user_practice_histories", "user_tier_lists")

    def _get_user_json_state(self, table: str, user_id: int) -> dict | None:
        if table not in self._USER_STATE_TABLES:
            raise ValueError(f"Unsupported user state table: {table}")
        self.ensure_schema()
        with self._connect() as conn:
            row = conn.execute(
                f"SELECT payload_json FROM {table} WHERE user_id = ?",
                (user_id,),
            ).fetchone()
        if row is None:
            return None
        return _safe_json_loads(str(row["payload_json"]))

    def _save_user_json_state(
        self,
        table: str,
        user_id: int,
        payload: dict,
        updated_at: int,
        *,
        limit_draft_history: bool = False,
        base_updated_at: int | None = None,
        own_versions: Sequence[int] = (),
        origin: SaveOrigin | None = None,
    ) -> dict:
        if table not in self._USER_STATE_TABLES:
            raise ValueError(f"Unsupported user state table: {table}")
        encoded = json.dumps(payload, ensure_ascii=False, allow_nan=False)
        self.ensure_schema()
        is_draft = table == "user_draft_states"
        with self._lock, self._connect() as conn:
            previous = None
            if is_draft or limit_draft_history or base_updated_at is not None:
                conn.execute("BEGIN IMMEDIATE")
                previous = conn.execute(
                    f"SELECT payload_json, updated_at FROM {table} WHERE user_id = ?", (user_id,)
                ).fetchone()
                if (
                    base_updated_at is not None
                    and previous is not None
                    and previous["updated_at"] > base_updated_at
                    and previous["updated_at"] not in own_versions
                ):
                    raise DraftStateConflict(_safe_json_loads(str(previous["payload_json"])) or {})
                if limit_draft_history and (previous is None or updated_at >= previous["updated_at"]):
                    self._check_history_capacity(conn, user_id, payload, previous)
            stored = conn.execute(
                f"""
                INSERT INTO {table} (user_id, payload_json, updated_at)
                VALUES (?, ?, ?)
                ON CONFLICT(user_id) DO UPDATE SET
                    payload_json = excluded.payload_json,
                    updated_at = excluded.updated_at
                WHERE excluded.updated_at >= {table}.updated_at
                """,
                (user_id, encoded, updated_at),
            ).rowcount
            if is_draft and stored:
                before = str(previous["payload_json"]) if previous is not None else None
                self._log_draft_save(conn, user_id, before, encoded, payload, origin)
            row = conn.execute(
                f"SELECT payload_json FROM {table} WHERE user_id = ?",
                (user_id,),
            ).fetchone()
        if row is not None:
            parsed = _safe_json_loads(str(row["payload_json"]))
            if parsed is not None:
                return parsed
        return payload

    @classmethod
    def _check_history_capacity(
        cls, conn: sqlite3.Connection, user_id: int, payload: dict, previous: sqlite3.Row | None
    ) -> None:
        games = payload.get("seriesGames", [])
        if len(games) <= cls._personal_history_limit(conn, user_id):
            return
        stored = (_safe_json_loads(previous["payload_json"]) or {}) if previous else {}

        def game_slot(game: dict) -> tuple[str, str, int]:
            kind, key = cls._series_key(game)
            return kind, key.casefold() if kind == "name" else key, game.get("gameNumber", 1)

        stored_games = stored.get("seriesGames", [])
        known_slots = {game_slot(game) for game in stored_games}
        if len(games) > len(stored_games) or any(game_slot(game) not in known_slots for game in games):
            raise ValueError("history_full")

    def _clear_user_json_state(self, table: str, user_id: int, origin: SaveOrigin | None = None) -> int:
        # Store a tombstone strictly newer than any stored updated_at so clock-skewed writes cannot survive delete.
        if table not in self._USER_STATE_TABLES:
            raise ValueError(f"Unsupported user state table: {table}")
        self.ensure_schema()
        with self._lock, self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            existing = conn.execute(
                f"SELECT payload_json, updated_at FROM {table} WHERE user_id = ?", (user_id,)
            ).fetchone()
            prev_ts = int(existing["updated_at"]) if existing is not None else 0
            tombstone_at = min(max(int(db.time.time() * 1000), prev_ts + 1), MAX_EPOCH_MS)
            encoded = json.dumps({"updatedAt": tombstone_at}, ensure_ascii=False, allow_nan=False)
            conn.execute(
                f"""
                INSERT INTO {table} (user_id, payload_json, updated_at)
                VALUES (?, ?, ?)
                ON CONFLICT(user_id) DO UPDATE SET
                    payload_json = excluded.payload_json,
                    updated_at = excluded.updated_at
                """,
                (user_id, encoded, tombstone_at),
            )
            if table == "user_draft_states" and existing is not None:
                self._log_draft_save(conn, user_id, str(existing["payload_json"]), encoded, {}, origin, cleared=True)
        return tombstone_at

    def get_user_draft_state(self, user_id: int) -> dict | None:
        return self._get_user_json_state("user_draft_states", user_id)

    def save_user_draft_state(
        self,
        user_id: int,
        payload: dict,
        updated_at: int,
        *,
        limit_draft_history: bool = False,
        base_updated_at: int | None = None,
        own_versions: Sequence[int] = (),
        origin: SaveOrigin | None = None,
    ) -> dict:
        """Store the draft session.

        A ``base_updated_at`` older than the stored version raises ``DraftStateConflict``, unless the stored version
        is in ``own_versions`` (saved by the same browser, which did not wait for the reply).
        """
        return self._save_user_json_state(
            "user_draft_states",
            user_id,
            payload,
            updated_at,
            limit_draft_history=limit_draft_history,
            base_updated_at=base_updated_at,
            own_versions=own_versions,
            origin=origin,
        )

    def clear_user_draft_state(self, user_id: int, origin: SaveOrigin | None = None) -> int:
        return self._clear_user_json_state("user_draft_states", user_id, origin)

    def get_user_combat_builds(self, user_id: int) -> dict | None:
        return self._get_user_json_state("user_combat_builds", user_id)

    def save_user_combat_builds(self, user_id: int, payload: dict, updated_at: int) -> dict:
        return self._save_user_json_state("user_combat_builds", user_id, payload, updated_at)

    def clear_user_combat_builds(self, user_id: int) -> None:
        self._clear_user_json_state("user_combat_builds", user_id)

    def get_user_practice_history(self, user_id: int) -> dict | None:
        return self._get_user_json_state("user_practice_histories", user_id)

    def save_user_practice_history(self, user_id: int, payload: dict, updated_at: int) -> dict:
        self.ensure_schema()
        with self._lock, self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute(
                "SELECT payload_json, updated_at FROM user_practice_histories WHERE user_id = ?",
                (user_id,),
            ).fetchone()
            existing = _safe_json_loads(str(row["payload_json"])) if row is not None else None
            existing_updated_at = int(row["updated_at"]) if row is not None else 0
            existing_cleared_at = int((existing or {}).get("clearedAt") or 0)
            effective_cleared_at = max(existing_cleared_at, int(payload.get("clearedAt") or 0))

            if existing is not None and effective_cleared_at > 0 and updated_at < effective_cleared_at:
                return existing

            existing_entries = [e for e in (existing or {}).get("entries", []) if isinstance(e, dict)]
            incoming_entries = [e for e in payload.get("entries", []) if isinstance(e, dict)]
            existing_deleted = [str(d) for d in (existing or {}).get("deletedIds", []) if isinstance(d, str) and d]
            incoming_deleted = [str(d) for d in (payload.get("deletedIds") or []) if isinstance(d, str) and d]
            deleted_ids = list(dict.fromkeys([*incoming_deleted, *existing_deleted]))[:100]
            deleted_set = set(deleted_ids)

            if (
                existing is not None
                and not incoming_entries
                and not incoming_deleted
                and updated_at < existing_updated_at
            ):
                return existing

            # Newer payload wins per entry id; distinct games from concurrent devices are preserved.
            if updated_at >= existing_updated_at:
                primary, secondary = incoming_entries, existing_entries
            else:
                primary, secondary = existing_entries, incoming_entries

            merged_entries: list[dict] = []
            seen_ids: set[str] = set()
            seen_sigs: set[str] = set()
            for entry in [*primary, *secondary]:
                eid = str(entry.get("id") or "").strip()
                sig = str(entry.get("signature") or "").strip()
                if not eid or eid in deleted_set or eid in seen_ids:
                    continue
                if effective_cleared_at > 0:
                    rec_ms = _entry_recorded_ms(entry)
                    if rec_ms is not None and rec_ms < effective_cleared_at:
                        continue
                if sig and sig in seen_sigs:
                    continue
                seen_ids.add(eid)
                if sig:
                    seen_sigs.add(sig)
                merged_entries.append(entry)

            merged_entries.sort(key=lambda e: str(e.get("recordedAt") or ""), reverse=True)
            limit = self._practice_history_limit(conn, user_id)
            merged_entries = merged_entries[:limit]
            merged_updated_at = max(existing_updated_at, int(updated_at or 0))
            changed = (
                (merged_entries != existing_entries)
                or (deleted_ids != existing_deleted)
                or (effective_cleared_at != existing_cleared_at)
            )
            if existing is not None and changed and merged_updated_at <= existing_updated_at:
                # Server-issued monotonic bump so concurrent devices detect merges from older client clocks.
                merged_updated_at = min(max(existing_updated_at + 1, int(db.time.time() * 1000)), MAX_EPOCH_MS)
            stored_payload: dict = {
                "entries": merged_entries,
                "updatedAt": merged_updated_at,
                "deletedIds": deleted_ids,
                "clearedAt": effective_cleared_at,
            }

            encoded = json.dumps(stored_payload, ensure_ascii=False, allow_nan=False)
            conn.execute(
                """
                INSERT INTO user_practice_histories (user_id, payload_json, updated_at)
                VALUES (?, ?, ?)
                ON CONFLICT(user_id) DO UPDATE SET
                    payload_json = excluded.payload_json,
                    updated_at = excluded.updated_at
                """,
                (user_id, encoded, merged_updated_at),
            )
            return stored_payload

    def clear_user_practice_history(self, user_id: int) -> int:
        self.ensure_schema()
        with self._lock, self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            existing = conn.execute(
                "SELECT updated_at FROM user_practice_histories WHERE user_id = ?", (user_id,)
            ).fetchone()
            prev_ts = int(existing["updated_at"]) if existing is not None else 0
            tombstone_at = min(max(int(db.time.time() * 1000), prev_ts + 1), MAX_EPOCH_MS)
            cleared_payload = {"entries": [], "updatedAt": tombstone_at, "clearedAt": tombstone_at, "deletedIds": []}
            encoded = json.dumps(cleared_payload, ensure_ascii=False, allow_nan=False)
            conn.execute(
                """
                INSERT INTO user_practice_histories (user_id, payload_json, updated_at)
                VALUES (?, ?, ?)
                ON CONFLICT(user_id) DO UPDATE SET
                    payload_json = excluded.payload_json,
                    updated_at = excluded.updated_at
                """,
                (user_id, encoded, tombstone_at),
            )
        return tombstone_at

    def get_user_tier_lists(self, user_id: int) -> dict | None:
        return self._get_user_json_state("user_tier_lists", user_id)

    def save_user_tier_lists(
        self,
        user_id: int,
        payload: dict,
        updated_at: int,
        *,
        base_updated_at: int | None = None,
    ) -> dict:
        """Store custom Tier Lists with atomic optimistic locking and a monotonic server timestamp."""
        self.ensure_schema()
        with self._lock, self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            previous = conn.execute(
                "SELECT payload_json, updated_at FROM user_tier_lists WHERE user_id = ?",
                (user_id,),
            ).fetchone()
            stored_at = int(previous["updated_at"]) if previous is not None else None
            if stored_at is not None and (base_updated_at is None or base_updated_at < stored_at):
                conn.rollback()
                raise DraftStateConflict(_safe_json_loads(str(previous["payload_json"])) or {})
            if stored_at is not None:
                next_ts = min(max(int(db.time.time() * 1000), updated_at, stored_at + 1), MAX_EPOCH_MS)
            else:
                next_ts = min(updated_at if updated_at > 0 else int(db.time.time() * 1000), MAX_EPOCH_MS)
            payload_copy = {**payload, "updatedAt": next_ts}
            encoded = json.dumps(payload_copy, ensure_ascii=False, allow_nan=False)
            conn.execute(
                """
                INSERT INTO user_tier_lists (user_id, payload_json, updated_at)
                VALUES (?, ?, ?)
                ON CONFLICT(user_id) DO UPDATE SET
                    payload_json = excluded.payload_json,
                    updated_at = excluded.updated_at
                """,
                (user_id, encoded, next_ts),
            )
        return payload_copy
