"""The Rust combat engine from Python, through one long-lived `rov-cli combat` process.

`RustCombat` answers like the old Python engine for the calls tests and scripts make: `build_stats` returns the
stats dict (and normalizes the `Build` in place: aliases resolved, as the engine did), `skill_damage` takes the
stats dicts `build_stats` returned, `duel` returns the `/combat/duel` result. Engine errors raise `ValueError`.
"""

from __future__ import annotations

import json
import subprocess
import threading
from dataclasses import asdict, dataclass, field
from typing import Any

from tests.rust_backend import CLI_BIN, ROOT


@dataclass
class Build:
    hero: str
    level: int = 12
    items: list[str] = field(default_factory=list)
    arcana: dict[str, int] = field(default_factory=dict)
    primary_faction: str | None = None
    primary_enchantments: list[str] = field(default_factory=list)
    secondary_faction: str | None = None
    secondary_enchantments: list[str] = field(default_factory=list)
    skill_levels: dict[str, int] = field(default_factory=dict)
    skill_hits: dict[str, int] = field(default_factory=dict)
    skill_charges: dict[str, float] = field(default_factory=dict)
    active_combo_slots: list[str] | None = None
    enable_kiting: bool = True
    enable_actives: bool = True
    yan_recast_config: dict[str, Any] | None = None


class Stats(dict):
    """A `build_stats` result that remembers the build it came from (for `skill_damage` and the like)."""

    build: dict


class RustCombat:
    def __init__(self) -> None:
        self.proc = subprocess.Popen(
            [str(CLI_BIN), "combat"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            bufsize=1,
            cwd=ROOT,
        )
        self._lock = threading.Lock()
        self._tables: dict[str, Any] = {}
        self.CDR_CAP = self.call("constants")["CDR_CAP"]

    def call(self, method: str, **args: Any) -> Any:
        with self._lock:
            self.proc.stdin.write(json.dumps({"method": method, "args": args}) + "\n")
            self.proc.stdin.flush()
            reply = json.loads(self.proc.stdout.readline())
        if "error" in reply:
            raise ValueError(reply["error"]["msg"])
        return reply["ok"]

    def __enter__(self) -> RustCombat:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    def close(self) -> None:
        if self.proc.poll() is None:
            self.proc.stdin.close()
            self.proc.wait(timeout=10)

    # ---- data tables
    def _table(self, name: str) -> Any:
        if name not in self._tables:
            self._tables[name] = self.call("table", name=name)
        return self._tables[name]

    level_stats = property(lambda self: self._table("level_stats"))
    items = property(lambda self: self._table("items"))
    arcana = property(lambda self: self._table("arcana"))
    skills = property(lambda self: self._table("skills"))
    hero_meta = property(lambda self: self._table("hero_meta"))

    # ---- pure helpers
    def auto_skill_levels(self, level: int) -> dict:
        return self.call("auto_skill_levels", level=level)

    def mitigation_multiplier(self, defense: float, flat_pierce: float, pct_pierce: float) -> float:
        return self.call("mitigation_multiplier", defense=defense, flat_pierce=flat_pierce, pct_pierce=pct_pierce)

    def normalize_ratio(self, value: float) -> float:
        return self.call("normalize_ratio", value=value)

    # ---- engine
    def build_stats(self, build: Build) -> Stats:
        reply = self.call("build_stats", build=asdict(build))
        for key, value in reply["build"].items():
            setattr(build, key, value)
        stats = Stats(reply["result"])
        stats.build = reply["build"]
        return stats

    def skill_levels_for(self, build: Build) -> dict:
        return self.call("skill_levels_for", build=asdict(build))

    def _pair(self, method: str, build: Build, target: Stats, **extra: Any) -> Any:
        return self.call(method, build=asdict(build), target=target.build, **extra)

    def skill_damage(self, attacker: Stats, target: Stats, build: Build, target_hp_ratio: float = 1.0) -> list:
        return self._pair("skill_damage", build, target, target_hp_ratio=target_hp_ratio)

    def basic_attack(self, attacker: Stats, target: Stats) -> dict:
        return self.call("basic_attack", build=attacker.build, target=target.build)

    def burst(self, build: Build, target: Stats) -> float:
        return self._pair("burst", build, target)

    def procs(self, attacker: Stats, build: Build, target: Stats, skills: list | None = None) -> list:
        return self._pair("procs", build, target, with_skills=skills is not None)

    def duel(self, a: Build, b: Build, scenario: dict | None = None) -> dict:
        return self.call("duel", a=asdict(a), b=asdict(b), scenario=scenario)

    def recommend_matchup_runes(self, my_hero: str, enemy_hero: str, lane: str = "DS_Lane", level: int = 2) -> dict:
        return self.call("recommend_matchup_runes", my_hero=my_hero, enemy_hero=enemy_hero, lane=lane, level=level)
