"""Duo/Business teams, shared team history, hero pools and the ranked comfort pool (UserDatabase mixin)."""

from __future__ import annotations

import json
import sqlite3
from typing import TYPE_CHECKING

from src.backend.schemas import RANKED_POOL_LANE_LIMIT, RecordedDraftGameSchema

if TYPE_CHECKING:
    from src.backend.schemas import DraftHistoryNameTarget
    from src.backend.userdb.history_log import SaveOrigin

from src.backend import db
from src.backend.db import (
    FREE_HERO_POOL_LIMIT,
    GROUP_CAPACITY,
    HERO_POOL_LANES,
    PAID_HERO_POOL_LIMIT,
    PASS_TIER_NAME,
    TEAM_HERO_POOL_LIMIT,
    RankedPoolConflict,
    _safe_json_loads,
    normalize_username,
)


class TeamMixin:
    """Duo/Business teams, shared team history, hero pools and the ranked comfort pool. Mixed into ``UserDatabase``; relies on its ``_connect`` and helpers."""

    def team_overview(self, user_id: int) -> dict:
        self.ensure_schema()
        with self._connect() as conn:
            conn.execute("BEGIN")
            now = int(db.time.time())
            team = self._active_team(conn, user_id, now)
            received = conn.execute(
                """
                SELECT i.owner_id, u.username AS owner_username, i.tier
                FROM team_invites i JOIN users u ON u.id = i.owner_id
                JOIN billing_passes b ON b.user_id = i.owner_id AND b.tier = i.tier
                WHERE i.user_id = ? AND i.expires_at > ? AND b.expires_at > ?
                ORDER BY i.expires_at
                """,
                (user_id, now, now),
            ).fetchall()
            if team is None:
                return {"team": None, "received": [dict(row) for row in received]}
            owner_id, tier = team["owner_id"], team["tier"]
            members = conn.execute(
                """
                SELECT u.id, u.username FROM team_memberships m JOIN users u ON u.id = m.user_id
                WHERE m.owner_id = ? AND m.tier = ? ORDER BY u.username
                """,
                (owner_id, tier),
            ).fetchall()
            sent = (
                conn.execute(
                    """
                    SELECT u.id, u.username FROM team_invites i JOIN users u ON u.id = i.user_id
                    WHERE i.owner_id = ? AND i.tier = ? AND i.expires_at > ? ORDER BY u.username
                    """,
                    (owner_id, tier, now),
                ).fetchall()
                if team["is_owner"]
                else []
            )
        return {
            "team": {
                **dict(team),
                "capacity": GROUP_CAPACITY[tier],
                "members": [{"id": owner_id, "username": team["owner_username"]}, *map(dict, members)],
                "sent": list(map(dict, sent)),
            },
            "received": list(map(dict, received)),
        }

    def invite_team_member(self, owner_id: int, username: str) -> None:
        self.ensure_schema()
        username = normalize_username(username)
        with self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            now = int(db.time.time())
            team = self._active_team(conn, owner_id, now)
            if team is None or not team["is_owner"]:
                raise PermissionError("owner_required")
            target = conn.execute("SELECT id FROM users WHERE username = ?", (username,)).fetchone()
            if target is None or target["id"] == owner_id:
                raise ValueError("invite_unavailable")
            member_id, tier = target["id"], team["tier"]
            if self._active_team(conn, member_id, now) is not None:
                raise ValueError("already_in_group")
            pending = conn.execute(
                """
                SELECT COUNT(*) FROM team_invites WHERE owner_id = ? AND tier = ? AND expires_at > ? AND user_id <> ?
                """,
                (owner_id, tier, now, member_id),
            ).fetchone()[0]
            if self._team_member_count(conn, team) + pending >= GROUP_CAPACITY[tier]:
                raise ValueError("team_full")
            existing = conn.execute(
                "SELECT 1 FROM team_invites WHERE owner_id = ? AND user_id = ? AND tier = ? AND expires_at > ?",
                (owner_id, member_id, tier, now),
            ).fetchone()
            conn.execute(
                """
                INSERT INTO team_invites(owner_id, user_id, tier, expires_at) VALUES (?, ?, ?, ?)
                ON CONFLICT(owner_id, user_id)
                DO UPDATE SET tier = excluded.tier, expires_at = excluded.expires_at
                """,
                (owner_id, member_id, tier, team["expires_at"]),
            )
            if existing is None:
                owner = team["owner_username"]
                name = PASS_TIER_NAME[tier]
                self._insert_system_inbox_message(
                    conn,
                    member_id,
                    "direct",
                    f"team_invite:{owner_id}:{member_id}:{db.time.time_ns()}",
                    now,
                    (
                        "Team invitation",
                        f"@{owner} invited you to join their {name} team. Open Profile → Manage Team to accept.",
                    ),
                    ("คำเชิญเข้าทีม", f"@{owner} เชิญคุณเข้าทีม {name} ไปที่โปรไฟล์ → จัดการทีม เพื่อตอบรับ"),
                )

    def respond_to_team_invite(self, user_id: int, owner_id: int, accept: bool) -> None:
        self.ensure_schema()
        with self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            now = int(db.time.time())
            if accept:
                team = self._active_team(conn, owner_id, now)
                invite = conn.execute(
                    "SELECT tier FROM team_invites WHERE owner_id = ? AND user_id = ? AND expires_at > ?",
                    (owner_id, user_id, now),
                ).fetchone()
                current = self._active_team(conn, user_id, now)
                if current and current["owner_id"] == owner_id and not current["is_owner"]:
                    return
                if not invite or not team or not team["is_owner"] or invite["tier"] != team["tier"]:
                    raise LookupError("invite_unavailable")
                if current:
                    raise ValueError("already_in_group")
                if conn.execute(
                    "SELECT 1 FROM billing_orders WHERE user_id = ? AND status = 'pending'", (user_id,)
                ).fetchone():
                    raise ValueError("pending_order")
                if self._team_member_count(conn, team) >= GROUP_CAPACITY[team["tier"]]:
                    raise ValueError("team_full")
                conn.execute(
                    """
                    INSERT INTO team_memberships(user_id, owner_id, tier) VALUES (?, ?, ?)
                    ON CONFLICT(user_id) DO UPDATE SET owner_id = excluded.owner_id, tier = excluded.tier
                    """,
                    (user_id, owner_id, team["tier"]),
                )
            conn.execute("DELETE FROM team_invites WHERE owner_id = ? AND user_id = ?", (owner_id, user_id))

    def manage_team_member(self, owner_id: int, member_id: int, *, revoke_invite: bool) -> None:
        self.ensure_schema()
        with self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            team = self._active_team(conn, owner_id, int(db.time.time()))
            if team is None or not team["is_owner"]:
                raise PermissionError("owner_required")
            table = "team_invites" if revoke_invite else "team_memberships"
            conn.execute(
                f"DELETE FROM {table} WHERE owner_id = ? AND tier = ? AND user_id = ?",
                (owner_id, team["tier"], member_id),
            )

    def leave_team(self, user_id: int, owner_id: int) -> None:
        self.ensure_schema()
        with self._connect() as conn:
            conn.execute("DELETE FROM team_memberships WHERE user_id = ? AND owner_id = ?", (user_id, owner_id))

    def team_history(self, user_id: int) -> list[dict]:
        self.ensure_schema()
        with self._connect() as conn:
            conn.execute("BEGIN")
            team = self._active_team_pro(conn, user_id, int(db.time.time()))
            if team is None:
                raise PermissionError("membership_required")
            rows = conn.execute(
                """
                SELECT h.id, h.game_json, u.username AS author
                FROM team_history h LEFT JOIN users u ON u.id = h.author_id
                WHERE h.owner_id = ? AND h.tier = ? ORDER BY h.id DESC
                """,
                (team["owner_id"], team["tier"]),
            ).fetchall()
        return [{"id": row["id"], "game": json.loads(row["game_json"]), "author": row["author"]} for row in rows]

    @staticmethod
    def _series_key(game: dict) -> tuple[str, str]:
        if series_id := game.get("seriesId"):
            return "id", series_id
        if name := (game.get("seriesName") or "").strip():
            return "name", name
        blue = (game.get("blueTeamName") or "").strip() or "BLUE"
        red = (game.get("redTeamName") or "").strip() or "RED"
        return "name", f"{red} vs {blue}" if game.get("blueSideTeam") == "B" else f"{blue} vs {red}"

    @staticmethod
    def _recorded_team_names(game: dict) -> dict[str, str]:
        if game.get("blueSideTeam") == "B":
            return {"teamAName": game["redTeamName"], "teamBName": game["blueTeamName"]}
        return {"teamAName": game["blueTeamName"], "teamBName": game["redTeamName"]}

    @classmethod
    def _set_recorded_team_names(cls, game: dict, teams: dict[str, str]) -> dict:
        swapped = game.get("blueSideTeam") == "B"
        anchored = {} if game.get("seriesId") else {"seriesName": cls._series_key(game)[1]}
        return {
            **game,
            **anchored,
            "blueTeamName": teams["teamBName" if swapped else "teamAName"],
            "redTeamName": teams["teamAName" if swapped else "teamBName"],
            "teamNamesShared": True,
        }

    @staticmethod
    def _team_group_rows(conn: sqlite3.Connection, owner_id: int, tier: str) -> list[sqlite3.Row]:
        return conn.execute(
            "SELECT id, author_id, game_json FROM team_history WHERE owner_id = ? AND tier = ? ORDER BY id",
            (owner_id, tier),
        ).fetchall()

    @classmethod
    def _team_history_metadata(
        cls, conn: sqlite3.Connection, owner_id: int, tier: str
    ) -> tuple[dict[tuple[str, str], dict], dict[str, dict], dict[tuple[str, str], dict[str, str]]]:
        series: dict[tuple[str, str], dict] = {}
        tournaments: dict[str, dict] = {}
        teams: dict[tuple[str, str], dict[str, str]] = {}
        for row in cls._team_group_rows(conn, owner_id, tier):
            game = json.loads(row["game_json"])
            tournament = game.get("tournament")
            key = cls._series_key(game)
            metadata = series.setdefault(key, {"tournament": tournament, "seriesTitle": game.get("seriesTitle")})
            if game.get("gameNameShared"):
                metadata.update(gameNameShared=True)
                metadata.setdefault("gameName", game.get("gameName"))
            if tournament:
                tournaments.setdefault(tournament["id"], tournament)
            if game.get("teamNamesShared"):
                teams.setdefault(key, cls._recorded_team_names(game))
        return series, tournaments, teams

    @classmethod
    def _apply_team_history_metadata(
        cls,
        game: dict,
        series: dict[tuple[str, str], dict],
        tournaments: dict[str, dict],
        teams: dict[tuple[str, str], dict[str, str]],
    ) -> dict:
        key = cls._series_key(game)
        if key not in series:
            series[key] = {"tournament": game.get("tournament"), "seriesTitle": game.get("seriesTitle")}
            if game.get("gameNameShared"):
                series[key].update(gameNameShared=True, gameName=game.get("gameName"))
            if game.get("teamNamesShared"):
                teams[key] = cls._recorded_team_names(game)
        metadata = series[key]
        tournament = metadata["tournament"]
        if tournament:
            tournament = tournaments.setdefault(tournament["id"], tournament)
        saved = {**game, "gameNameShared": False, "teamNamesShared": False, **metadata, "tournament": tournament}
        return cls._set_recorded_team_names(saved, teams[key]) if key in teams else saved

    def _read_team_history_for_edit(self, conn: sqlite3.Connection, user_id: int) -> tuple[bool, dict]:
        team = self._active_team_pro(conn, user_id, int(db.time.time()))
        if team is None:
            raise PermissionError("membership_required")
        games = {
            row["id"]: (row["author_id"], json.loads(row["game_json"]))
            for row in self._team_group_rows(conn, team["owner_id"], team["tier"])
        }
        return team["is_owner"], games

    @staticmethod
    def _existing_team_tournament(tournament: dict | None, games: dict) -> dict | None:
        if not tournament:
            return None
        return next(
            (
                existing
                for _, game in games.values()
                if (existing := game.get("tournament")) and existing["id"] == tournament["id"]
            ),
            tournament,
        )

    def assign_team_series_tournaments(self, user_id: int, game_ids: list[int], tournament: dict | None) -> None:
        self.ensure_schema()
        with self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            is_owner, games = self._read_team_history_for_edit(conn, user_id)
            if any(game_id not in games for game_id in game_ids):
                raise LookupError("game_not_found")
            tournament = self._existing_team_tournament(tournament, games)
            series_keys = {self._series_key(games[game_id][1]) for game_id in game_ids}
            updates = []
            for game_id, (author_id, game) in games.items():
                if self._series_key(game) not in series_keys:
                    continue
                if not is_owner and author_id != user_id:
                    raise PermissionError("owner_required")
                game["tournament"] = tournament
                updates.append((json.dumps(game, ensure_ascii=False, allow_nan=False), game_id))
            conn.executemany("UPDATE team_history SET game_json = ? WHERE id = ?", updates)

    def rename_team_history_item(
        self, user_id: int, game_id: int, target: DraftHistoryNameTarget, name: str | None
    ) -> None:
        if target != "tournament":
            field = "seriesTitle" if target == "series" else "gameName"
            self.edit_team_history_series(user_id, game_id, {field: name})
            return
        self.ensure_schema()
        with self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            is_owner, games = self._read_team_history_for_edit(conn, user_id)
            if game_id not in games:
                raise LookupError("game_not_found")
            anchor = games[game_id][1]
            tournament = anchor.get("tournament")
            if not tournament:
                raise LookupError("game_not_found")
            tournament_id = tournament["id"]
            matching_ids = [
                row_id
                for row_id, (_, game) in games.items()
                if (game.get("tournament") or {}).get("id") == tournament_id
            ]
            changes = {"tournament": {"id": tournament_id, "name": name}}
            if not is_owner and any(games[row_id][0] != user_id for row_id in matching_ids):
                raise PermissionError("owner_required")
            updates = [
                (json.dumps({**games[row_id][1], **changes}, ensure_ascii=False, allow_nan=False), row_id)
                for row_id in matching_ids
            ]
            conn.executemany("UPDATE team_history SET game_json = ? WHERE id = ?", updates)

    def edit_team_history_series(self, user_id: int, game_id: int, edit: dict) -> None:
        changes = {field: edit[field] for field in ("seriesTitle", "gameName") if field in edit}
        if "gameName" in changes:
            changes["gameNameShared"] = True
        teams = edit.get("teams")
        self.ensure_schema()
        with self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            is_owner, games = self._read_team_history_for_edit(conn, user_id)
            if game_id not in games:
                raise LookupError("game_not_found")
            if "tournament" in edit:
                changes["tournament"] = self._existing_team_tournament(edit["tournament"], games)
            key = self._series_key(games[game_id][1])
            updates = []
            for row_id, (author_id, game) in games.items():
                if self._series_key(game) != key:
                    continue
                if not is_owner and author_id != user_id:
                    raise PermissionError("owner_required")
                updated = {**game, **changes}
                if teams:
                    updated = self._set_recorded_team_names(updated, teams)
                updates.append((json.dumps(updated, ensure_ascii=False, allow_nan=False), row_id))
            conn.executemany("UPDATE team_history SET game_json = ? WHERE id = ?", updates)

    def save_team_game(self, user_id: int, owner_id: int, tier: str, game_id: str, game: dict | None = None) -> int:
        self.ensure_schema()
        with self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            team = self._active_team_pro(conn, user_id, int(db.time.time()))
            if team is None or (team["owner_id"], team["tier"]) != (owner_id, tier):
                raise PermissionError("membership_required")
            existing = conn.execute(
                "SELECT id FROM team_history WHERE owner_id = ? AND tier = ? AND author_id = ? AND source_id = ?",
                (owner_id, tier, user_id, game_id),
            ).fetchone()
            if existing:
                return existing["id"]
            if (
                conn.execute(
                    "SELECT COUNT(*) FROM team_history WHERE owner_id = ? AND tier = ?", (owner_id, tier)
                ).fetchone()[0]
                >= db.TEAM_HISTORY_LIMIT
            ):
                raise ValueError("history_full")
            if game is None:
                saved = conn.execute(
                    "SELECT payload_json FROM user_draft_states WHERE user_id = ?", (user_id,)
                ).fetchone()
                state = (_safe_json_loads(saved["payload_json"]) or {}) if saved else {}
                game = next((item for item in state.get("seriesGames", []) if item.get("id") == game_id), None)
                if game is None:
                    raise LookupError("game_not_found")
                game = RecordedDraftGameSchema.model_validate(game).model_dump()
            metadata = self._team_history_metadata(conn, owner_id, tier)
            game = self._apply_team_history_metadata(game, *metadata)
            row_id = conn.execute(
                """
                INSERT INTO team_history(owner_id, tier, author_id, source_id, game_json)
                VALUES (?, ?, ?, ?, ?) RETURNING id
                """,
                (owner_id, tier, user_id, game_id, json.dumps(game, ensure_ascii=False, allow_nan=False)),
            ).fetchone()["id"]
            added = [{"id": game_id, "label": self._game_label(game)}]
            self._log_team_games(conn, owner_id, tier, user_id, "added", "copy", added)
            return row_id

    def save_team_games(
        self,
        user_id: int,
        owner_id: int,
        tier: str,
        game_ids: list[str],
        games: list[dict] | None = None,
    ) -> dict[str, int]:
        """Atomically copy an ordered batch of personal series games into shared team history."""
        unique_ids = list(dict.fromkeys(game_ids))
        if not unique_ids:
            return {"copied": 0, "skipped": 0}
        provided_by_id = {
            item["id"]: item for item in (games or ()) if isinstance(item, dict) and isinstance(item.get("id"), str)
        }
        self.ensure_schema()
        with self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            team = self._active_team_pro(conn, user_id, int(db.time.time()))
            if team is None or (team["owner_id"], team["tier"]) != (owner_id, tier):
                raise PermissionError("membership_required")
            placeholders = ",".join("?" for _ in unique_ids)
            existing_rows = conn.execute(
                f"""
                SELECT source_id FROM team_history
                WHERE owner_id = ? AND tier = ? AND author_id = ? AND source_id IN ({placeholders})
                """,
                (owner_id, tier, user_id, *unique_ids),
            ).fetchall()
            existing_ids = {row["source_id"] for row in existing_rows}
            pending_ids = [gid for gid in unique_ids if gid not in existing_ids]
            if not pending_ids:
                return {"copied": 0, "skipped": len(unique_ids)}
            current_count = conn.execute(
                "SELECT COUNT(*) FROM team_history WHERE owner_id = ? AND tier = ?", (owner_id, tier)
            ).fetchone()[0]
            if current_count + len(pending_ids) > db.TEAM_HISTORY_LIMIT:
                raise ValueError("history_full")
            saved = conn.execute("SELECT payload_json FROM user_draft_states WHERE user_id = ?", (user_id,)).fetchone()
            state = (_safe_json_loads(saved["payload_json"]) or {}) if saved else {}
            by_id = {
                item["id"]: item
                for item in state.get("seriesGames", [])
                if isinstance(item, dict) and isinstance(item.get("id"), str)
            }
            games_to_insert: list[tuple[str, str]] = []
            added: list[dict] = []
            metadata = self._team_history_metadata(conn, owner_id, tier)
            for gid in pending_ids:
                if stored_game := by_id.get(gid):
                    game = RecordedDraftGameSchema.model_validate(stored_game).model_dump()
                else:
                    game = provided_by_id.get(gid)
                    if game is None:
                        raise LookupError("game_not_found")
                game = self._apply_team_history_metadata(game, *metadata)
                games_to_insert.append((gid, json.dumps(game, ensure_ascii=False, allow_nan=False)))
                added.append({"id": gid, "label": self._game_label(game)})
            conn.executemany(
                """
                INSERT INTO team_history(owner_id, tier, author_id, source_id, game_json)
                VALUES (?, ?, ?, ?, ?)
                """,
                [(owner_id, tier, user_id, gid, payload) for gid, payload in games_to_insert],
            )
            self._log_team_games(conn, owner_id, tier, user_id, "added", "copy", added)
        return {"copied": len(pending_ids), "skipped": len(unique_ids) - len(pending_ids)}

    def delete_team_game(self, user_id: int, game_id: int, origin: SaveOrigin | None = None) -> None:
        self.ensure_schema()
        with self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            team = self._active_team_pro(conn, user_id, int(db.time.time()))
            if team is None:
                raise PermissionError("membership_required")
            owner_id, tier = team["owner_id"], team["tier"]
            row = conn.execute(
                """
                DELETE FROM team_history WHERE id = ? AND owner_id = ? AND tier = ? AND (author_id = ? OR ?)
                RETURNING author_id, source_id, game_json
                """,
                (game_id, owner_id, tier, user_id, team["is_owner"]),
            ).fetchone()
            if row is None:
                raise LookupError("game_not_found")
            self._keep_deleted_game(
                conn,
                owner_id,
                row["source_id"],
                "delete_game",
                row["game_json"],
                scope="team",
                tier=tier,
                author_id=row["author_id"],
            )
            games = [{"id": row["source_id"], "label": self._game_label(json.loads(row["game_json"]))}]
            self._log_team_games(conn, owner_id, tier, user_id, "removed", "delete_game", games, origin)

    def _log_team_games(
        self,
        conn: sqlite3.Connection,
        owner_id: int,
        tier: str,
        actor_id: int | None,
        action: str,
        cause: str,
        games: list[dict],
        origin: SaveOrigin | None = None,
    ) -> None:
        after = conn.execute(
            "SELECT COUNT(*) FROM team_history WHERE owner_id = ? AND tier = ?", (owner_id, tier)
        ).fetchone()[0]
        before = after + len(games) if action == "removed" else after - len(games)
        self._add_history_event(
            conn,
            owner_id,
            action,
            cause,
            games,
            scope="team",
            actor_id=actor_id,
            before=before,
            after=after,
            origin=origin,
        )

    @staticmethod
    def _sanitize_pool_lanes(lanes: dict[str, list[str]]) -> dict[str, list[str]]:
        sanitized: dict[str, list[str]] = {}
        for lane in HERO_POOL_LANES:
            seen: set[str] = set()
            clean: list[str] = []
            for raw_hero in lanes.get(lane, ()):
                hero = str(raw_hero).strip()
                if not hero or len(hero) > 64 or hero in seen:
                    continue
                seen.add(hero)
                clean.append(hero)
                if len(clean) >= 60:
                    break
            sanitized[lane] = clean
        return sanitized

    @staticmethod
    def _row_to_hero_pool(row: sqlite3.Row) -> dict:
        raw_lanes = _safe_json_loads(str(row["lanes_json"])) or {}
        lanes = {lane: list(raw_lanes.get(lane, [])) for lane in HERO_POOL_LANES}
        return {
            "id": int(row["id"]),
            "scope": str(row["scope"]),
            "team_name": str(row["team_name"]),
            "lanes": lanes,
            "updated_at": int(row["updated_at"]),
        }

    def list_hero_pools(self, user_id: int) -> dict:
        self.ensure_schema()
        with self._connect() as conn:
            conn.execute("BEGIN")
            now = int(db.time.time())
            is_paid = self._is_paid_user(conn, user_id, now)
            team = self._active_team_pro(conn, user_id, now)
            personal_rows = conn.execute(
                """
                SELECT id, scope, team_name, lanes_json, updated_at
                FROM hero_pools
                WHERE owner_id = ? AND scope = 'personal' AND tier = ''
                ORDER BY updated_at DESC, id DESC
                """,
                (user_id,),
            ).fetchall()
            team_rows = (
                conn.execute(
                    """
                    SELECT id, scope, team_name, lanes_json, updated_at
                    FROM hero_pools
                    WHERE owner_id = ? AND scope = 'team' AND tier = ?
                    ORDER BY updated_at DESC, id DESC
                    """,
                    (team["owner_id"], team["tier"]),
                ).fetchall()
                if team is not None
                else []
            )
        return {
            "personal": [self._row_to_hero_pool(row) for row in personal_rows],
            "team": [self._row_to_hero_pool(row) for row in team_rows],
            "personal_limit": PAID_HERO_POOL_LIMIT if is_paid else FREE_HERO_POOL_LIMIT,
            "team_limit": TEAM_HERO_POOL_LIMIT if team is not None else 0,
            "is_paid": is_paid,
            "team_tier": str(team["tier"]) if team is not None else None,
        }

    def upsert_hero_pool(
        self,
        user_id: int,
        scope: str,
        team_name: str,
        lanes: dict[str, list[str]],
        create_only: bool = False,
        pool_id: int | None = None,
        base_updated_at: int | None = None,
    ) -> dict:
        """Create or update a pool. A ``base_updated_at`` that is not the stored one raises ``stale_hero_pool``."""
        clean_name = team_name.strip()
        if not clean_name or len(clean_name) > 32:
            raise ValueError("invalid_team_name")
        norm = clean_name.casefold()
        clean_lanes = self._sanitize_pool_lanes(lanes)
        encoded_lanes = json.dumps(clean_lanes, ensure_ascii=False, allow_nan=False)
        self.ensure_schema()
        with self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            now = int(db.time.time())
            if scope == "personal":
                owner_id = user_id
                tier = ""
                limit = PAID_HERO_POOL_LIMIT if self._is_paid_user(conn, user_id, now) else FREE_HERO_POOL_LIMIT
            elif scope == "team":
                team = self._active_team_pro(conn, user_id, now)
                if team is None:
                    raise PermissionError("membership_required")
                owner_id = int(team["owner_id"])
                tier = str(team["tier"])
                limit = TEAM_HERO_POOL_LIMIT
            else:
                raise ValueError("invalid_scope")
            if pool_id is not None:
                target = conn.execute(
                    "SELECT id, updated_at FROM hero_pools WHERE id = ? AND owner_id = ? AND scope = ? AND tier = ?",
                    (pool_id, owner_id, scope, tier),
                ).fetchone()
                if target is None:
                    raise LookupError("pool_not_found")
                if base_updated_at is not None and base_updated_at != int(target["updated_at"]):
                    raise ValueError("stale_hero_pool")
                conflict = conn.execute(
                    """
                    SELECT id FROM hero_pools
                    WHERE owner_id = ? AND scope = ? AND tier = ? AND normalized_name = ? AND id != ?
                    """,
                    (owner_id, scope, tier, norm, pool_id),
                ).fetchone()
                if conflict is not None:
                    raise ValueError("duplicate_team_name")
                row = conn.execute(
                    """
                    UPDATE hero_pools
                    SET team_name = ?, normalized_name = ?, lanes_json = ?, updated_at = ?
                    WHERE id = ?
                    RETURNING id, scope, team_name, lanes_json, updated_at
                    """,
                    # Two saves within one second must still get different versions.
                    (clean_name, norm, encoded_lanes, max(now, int(target["updated_at"]) + 1), pool_id),
                ).fetchone()
                return self._row_to_hero_pool(row)
            exists = conn.execute(
                """
                SELECT id FROM hero_pools
                WHERE owner_id = ? AND scope = ? AND tier = ? AND normalized_name = ?
                """,
                (owner_id, scope, tier, norm),
            ).fetchone()
            if exists is not None and create_only:
                raise ValueError("duplicate_team_name")
            if exists is None:
                count = int(
                    conn.execute(
                        "SELECT COUNT(*) FROM hero_pools WHERE owner_id = ? AND scope = ? AND tier = ?",
                        (owner_id, scope, tier),
                    ).fetchone()[0]
                )
                if count >= limit:
                    raise ValueError("pool_limit_reached")
            row = conn.execute(
                """
                INSERT INTO hero_pools(owner_id, scope, tier, team_name, normalized_name, lanes_json, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(owner_id, scope, tier, normalized_name)
                DO UPDATE SET
                    team_name = excluded.team_name,
                    lanes_json = excluded.lanes_json,
                    updated_at = excluded.updated_at
                RETURNING id, scope, team_name, lanes_json, updated_at
                """,
                (owner_id, scope, tier, clean_name, norm, encoded_lanes, now),
            ).fetchone()
            return self._row_to_hero_pool(row)

    def delete_hero_pool(self, user_id: int, pool_id: int) -> None:
        self.ensure_schema()
        with self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute(
                "SELECT id, owner_id, scope, tier FROM hero_pools WHERE id = ?",
                (pool_id,),
            ).fetchone()
            if row is None:
                raise LookupError("pool_not_found")
            if row["scope"] == "personal":
                if int(row["owner_id"]) != user_id:
                    raise LookupError("pool_not_found")
            else:
                team = self._active_team_pro(conn, user_id, int(db.time.time()))
                if team is None or (int(team["owner_id"]), str(team["tier"])) != (
                    int(row["owner_id"]),
                    str(row["tier"]),
                ):
                    raise PermissionError("membership_required")
            conn.execute("DELETE FROM hero_pools WHERE id = ?", (pool_id,))

    @staticmethod
    def _sanitize_ranked_pool_lanes(lanes: dict[str, list[str]]) -> dict[str, list[str]]:
        sanitized: dict[str, list[str]] = {}
        for lane in HERO_POOL_LANES:
            seen: set[str] = set()
            clean: list[str] = []
            for raw_hero in lanes.get(lane, ()):
                hero = str(raw_hero).strip()
                if not hero or len(hero) > 64 or hero in seen:
                    continue
                seen.add(hero)
                clean.append(hero)
                if len(clean) >= RANKED_POOL_LANE_LIMIT:
                    break
            sanitized[lane] = clean
        return sanitized

    def _ranked_pool_from_row(self, row: sqlite3.Row) -> dict:
        position = str(row["position"])
        if position not in HERO_POOL_LANES:
            position = "DS_Lane"
        mode = str(row["mode"])
        if mode not in ("off", "boost", "only"):
            mode = "boost"
        raw_lanes = _safe_json_loads(str(row["lanes_json"])) or {}
        lanes = self._sanitize_ranked_pool_lanes(raw_lanes if isinstance(raw_lanes, dict) else {})
        return {
            "position": position,
            "mode": mode,
            "lanes": lanes,
            "updated_at": max(0, int(row["updated_at"])),
        }

    def get_user_ranked_pool(self, user_id: int) -> dict | None:
        self.ensure_schema()
        with self._connect() as conn:
            row = conn.execute(
                "SELECT position, mode, lanes_json, updated_at FROM user_ranked_pools WHERE user_id = ?",
                (user_id,),
            ).fetchone()
        if row is None:
            return None
        return self._ranked_pool_from_row(row)

    def save_user_ranked_pool(
        self,
        user_id: int,
        position: str,
        mode: str,
        lanes: dict[str, list[str]],
        base_updated_at: int | None = None,
    ) -> dict:
        """Upsert the Ranked comfort pool with optimistic concurrency.

        Once a pool exists, the caller must send the ``updated_at`` it last loaded; an older (or missing)
        base raises ``RankedPoolConflict`` so a stale tab or old bundle cannot overwrite newer edits.
        """
        clean_pos = position if position in HERO_POOL_LANES else "DS_Lane"
        clean_mode = mode if mode in ("off", "boost", "only") else "boost"
        clean_lanes = self._sanitize_ranked_pool_lanes(lanes)
        encoded_lanes = json.dumps(clean_lanes, ensure_ascii=False, allow_nan=False)
        self.ensure_schema()
        with self._lock, self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            current = conn.execute(
                "SELECT position, mode, lanes_json, updated_at FROM user_ranked_pools WHERE user_id = ?",
                (user_id,),
            ).fetchone()
            stored_at = int(current["updated_at"]) if current is not None else None
            if stored_at is not None and (base_updated_at is None or base_updated_at < stored_at):
                conn.rollback()
                raise RankedPoolConflict(self._ranked_pool_from_row(current))
            now = int(db.time.time() * 1000)  # milliseconds, strictly increasing per user
            if stored_at is not None:
                now = max(now, stored_at + 1)
            row = conn.execute(
                """
                INSERT INTO user_ranked_pools (user_id, position, mode, lanes_json, updated_at)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(user_id) DO UPDATE SET
                    position = excluded.position,
                    mode = excluded.mode,
                    lanes_json = excluded.lanes_json,
                    updated_at = excluded.updated_at
                RETURNING position, mode, updated_at
                """,
                (user_id, clean_pos, clean_mode, encoded_lanes, now),
            ).fetchone()
        return {
            "position": str(row["position"]),
            "mode": str(row["mode"]),
            "lanes": clean_lanes,
            "updated_at": int(row["updated_at"]),
        }
