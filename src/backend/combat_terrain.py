"""2D terrain, wall traversal, hit-across-wall, and detour routing for Combat scenarios.

All geometric defaults below are abstract test defaults until in-game map wall thicknesses and
exact dash distances are measured. Open terrain remains the default when ``scenario=None``.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any

# Explicit abstract spatial defaults (units are abstract simulation units unless calibrated in-game)
DEFAULT_MELEE_RANGE = 2.2
DEFAULT_RANGED_RANGE = 7.0
DEFAULT_NORMAL_WALL_THICKNESS = 2.0
DEFAULT_THICK_WALL_THICKNESS = 3.5
DEFAULT_DASH_RANGE = 5.0
MOVE_SPEED_TO_UNITS_PER_SEC = 0.01  # 380 movement speed -> 3.80 abstract units/sec


@dataclass
class WallSegment:
    """Axis-aligned 2D wall obstacle."""

    x_min: float
    y_min: float
    x_max: float
    y_max: float
    label: str = "abstract_wall"

    def __post_init__(self) -> None:
        if self.x_min > self.x_max:
            self.x_min, self.x_max = self.x_max, self.x_min
        if self.y_min > self.y_max:
            self.y_min, self.y_max = self.y_max, self.y_min

    @property
    def thickness(self) -> float:
        return min(abs(self.x_max - self.x_min), abs(self.y_max - self.y_min))


@dataclass
class CombatScenario:
    """Explicit spatial scenario for 1v1 duels; defaults to open terrain."""

    terrain_type: str = "open"
    label: str = "open_terrain"
    pos_a: tuple[float, float] = (0.0, 0.0)
    pos_b: tuple[float, float] = (0.0, 0.0)
    walls: list[WallSegment] = field(default_factory=list)
    detour_waypoints: list[tuple[float, float]] = field(default_factory=list)
    attack_range_a: float | None = None
    attack_range_b: float | None = None
    normal_wall_thickness_limit: float = DEFAULT_NORMAL_WALL_THICKNESS
    thick_wall_thickness_limit: float = DEFAULT_THICK_WALL_THICKNESS
    dash_overrides: dict[str, dict[str, Any]] = field(default_factory=dict)


def coerce_scenario(raw: CombatScenario | dict[str, Any] | None) -> CombatScenario | None:
    """Normalize a scenario dataclass or dict; returns None for default open terrain."""
    if raw is None:
        return None
    if isinstance(raw, CombatScenario):
        return None if raw.terrain_type == "open" and not raw.walls else raw
    terrain = str(raw.get("terrain_type") or "open")
    walls_raw = raw.get("walls") or []
    if terrain == "open" and not walls_raw and "pos_a" not in raw and "pos_b" not in raw:
        return None
    walls = [
        w
        if isinstance(w, WallSegment)
        else WallSegment(
            x_min=float(w["x_min"]),
            y_min=float(w["y_min"]),
            x_max=float(w["x_max"]),
            y_max=float(w["y_max"]),
            label=str(w.get("label") or "abstract_wall"),
        )
        for w in walls_raw
    ]
    pa = tuple(float(v) for v in (raw.get("pos_a") or (0.0, 0.0)))
    pb = tuple(float(v) for v in (raw.get("pos_b") or (0.0, 0.0)))
    wps = [tuple(float(v) for v in wp) for wp in (raw.get("detour_waypoints") or [])]
    return CombatScenario(
        terrain_type=terrain,
        label=str(raw.get("label") or ("abstract_wall_scenario" if walls else terrain)),
        pos_a=(pa[0], pa[1]),
        pos_b=(pb[0], pb[1]),
        walls=walls,
        detour_waypoints=[(wp[0], wp[1]) for wp in wps],
        attack_range_a=float(raw["attack_range_a"]) if raw.get("attack_range_a") is not None else None,
        attack_range_b=float(raw["attack_range_b"]) if raw.get("attack_range_b") is not None else None,
        normal_wall_thickness_limit=float(raw.get("normal_wall_thickness_limit", DEFAULT_NORMAL_WALL_THICKNESS)),
        thick_wall_thickness_limit=float(raw.get("thick_wall_thickness_limit", DEFAULT_THICK_WALL_THICKNESS)),
        dash_overrides=dict(raw.get("dash_overrides") or {}),
    )


def distance(p1: tuple[float, float], p2: tuple[float, float]) -> float:
    return math.hypot(p2[0] - p1[0], p2[1] - p1[1])


def point_in_wall(pos: tuple[float, float], walls: list[WallSegment], eps: float = 1e-6) -> WallSegment | None:
    x, y = pos
    for w in walls:
        if (w.x_min - eps) <= x <= (w.x_max + eps) and (w.y_min - eps) <= y <= (w.y_max + eps):
            return w
    return None


def _segment_wall_t_range(
    p1: tuple[float, float],
    p2: tuple[float, float],
    wall: WallSegment,
) -> tuple[float, float] | None:
    """Slab test returning normalized [t_enter, t_exit] along segment p1->p2, or None."""
    dx = p2[0] - p1[0]
    dy = p2[1] - p1[1]
    t_min, t_max = 0.0, 1.0
    for start, delta, lo, hi in ((p1[0], dx, wall.x_min, wall.x_max), (p1[1], dy, wall.y_min, wall.y_max)):
        if abs(delta) < 1e-9:
            if start < lo or start > hi:
                return None
        else:
            inv = 1.0 / delta
            t1 = (lo - start) * inv
            t2 = (hi - start) * inv
            if t1 > t2:
                t1, t2 = t2, t1
            t_min = max(t_min, t1)
            t_max = min(t_max, t2)
            if t_min > t_max + 1e-9:
                return None
    if t_max < 0.0 or t_min > 1.0 or t_max < t_min:
        return None
    return max(0.0, t_min), min(1.0, t_max)


def segment_intersects_wall(p1: tuple[float, float], p2: tuple[float, float], wall: WallSegment) -> bool:
    return _segment_wall_t_range(p1, p2, wall) is not None


def has_wall_between(
    p1: tuple[float, float],
    p2: tuple[float, float],
    walls: list[WallSegment],
) -> WallSegment | None:
    best_wall: WallSegment | None = None
    best_t = 2.0
    for w in walls:
        tr = _segment_wall_t_range(p1, p2, w)
        if tr is not None and tr[0] < best_t:
            best_t = tr[0]
            best_wall = w
    return best_wall


def skill_wall_capabilities(hero: str, slot: str, scenario: CombatScenario) -> dict[str, Any]:
    """Return wall-crossing and hit-across-wall rules for a hero skill slot."""
    caps: dict[str, Any]
    if (hero, slot) == ("Yan", "Skill 2"):
        caps = {
            "can_move_through_wall": True,
            "can_hit_through_wall": True,
            "max_wall_thickness": scenario.thick_wall_thickness_limit,
            "dash_range": 5.5,
            "hit_range": 5.5,
            "rule_source": "patch_2026_12_10_abstract_range",
        }
    elif (hero, slot) in (("Yan", "Ultimate Recast"), ("Yan", "Ultimate (2nd Cast)")):
        caps = {
            "can_move_through_wall": True,
            "can_hit_through_wall": True,
            "max_wall_thickness": scenario.thick_wall_thickness_limit,
            "dash_range": 6.5,
            "hit_range": 6.5,
            "rule_source": "patch_2026_12_10_abstract_range",
        }
    elif (hero, slot) == ("Baldum", "Skill 1"):
        caps = {
            "can_move_through_wall": False,
            "can_hit_through_wall": True,
            "max_wall_thickness": 0.0,
            "dash_range": 4.5,
            "hit_range": 5.0,
            "rule_source": "in_game_skill_card_abstract_range",
        }
    else:
        caps = {
            "can_move_through_wall": True,
            "can_hit_through_wall": True,
            "max_wall_thickness": scenario.normal_wall_thickness_limit,
            "dash_range": DEFAULT_DASH_RANGE,
            "hit_range": DEFAULT_DASH_RANGE,
            "rule_source": "abstract_default",
        }
    key = f"{hero}:{slot}"
    if key in scenario.dash_overrides:
        caps.update(scenario.dash_overrides[key])
    return caps


def resolve_dash_across_walls(
    start: tuple[float, float],
    target: tuple[float, float],
    dash_range: float,
    max_wall_thickness: float,
    walls: list[WallSegment],
    *,
    can_move_through_wall: bool = True,
    landing_margin: float = 0.25,
) -> dict[str, Any]:
    """Resolve dash landing against walls along the line from ``start`` toward ``target``."""
    dist = distance(start, target)
    if dist < 1e-9:
        return {"outcome": "open_move", "crossed_wall": False, "new_pos": start, "wall_label": None}
    ux = (target[0] - start[0]) / dist
    uy = (target[1] - start[1]) / dist
    reach = min(dist, max(0.0, dash_range))
    raw_end = (round(start[0] + ux * reach, 4), round(start[1] + uy * reach, 4))

    # Find the earliest wall intersected along a ray extending slightly past the wall if needed
    probe_end = (
        start[0] + ux * (reach + max_wall_thickness + landing_margin),
        start[1] + uy * (reach + max_wall_thickness + landing_margin),
    )
    first_wall: WallSegment | None = None
    first_t_enter = 2.0
    for w in walls:
        tr = _segment_wall_t_range(start, raw_end, w)
        if tr is not None and tr[0] < first_t_enter:
            first_t_enter = tr[0]
            first_wall = w

    if first_wall is None and point_in_wall(raw_end, walls) is None:
        return {"outcome": "open_move", "crossed_wall": False, "new_pos": raw_end, "wall_label": None}

    if first_wall is None:
        first_wall = point_in_wall(raw_end, walls)
        assert first_wall is not None

    tr_full = _segment_wall_t_range(start, probe_end, first_wall)
    if tr_full is None:
        return {
            "outcome": "blocked_landing",
            "crossed_wall": False,
            "new_pos": start,
            "wall_label": first_wall.label,
        }
    t_enter, t_exit = tr_full
    probe_len = distance(start, probe_end)
    enter_dist = max(0.0, t_enter * probe_len - landing_margin)
    pre_wall_pos = (round(start[0] + ux * enter_dist, 4), round(start[1] + uy * enter_dist, 4))

    if not can_move_through_wall or first_wall.thickness > max_wall_thickness + 1e-9:
        return {
            "outcome": "blocked_landing",
            "crossed_wall": False,
            "new_pos": pre_wall_pos,
            "wall_label": first_wall.label,
        }

    exit_dist = t_exit * probe_len + landing_margin
    if exit_dist > reach + first_wall.thickness * 0.75 + landing_margin:
        return {
            "outcome": "blocked_landing",
            "crossed_wall": False,
            "new_pos": pre_wall_pos,
            "wall_label": first_wall.label,
        }

    # If the dash already extends cleanly past the wall, keep raw_end; otherwise adjust landing just past the wall
    landing_dist = (
        max(reach, exit_dist)
        if point_in_wall(raw_end, walls) is not None or has_wall_between(start, raw_end, [first_wall]) is not None
        else reach
    )
    exit_pos = (round(start[0] + ux * landing_dist, 4), round(start[1] + uy * landing_dist, 4))
    if point_in_wall(exit_pos, walls) is not None:
        return {
            "outcome": "blocked_landing",
            "crossed_wall": False,
            "new_pos": pre_wall_pos,
            "wall_label": first_wall.label,
        }
    return {
        "outcome": "crossed_wall",
        "crossed_wall": True,
        "new_pos": exit_pos,
        "wall_label": first_wall.label,
    }


def resolve_skill_wall_interaction(
    hero: str,
    slot: str,
    caster_pos: tuple[float, float],
    target_pos: tuple[float, float],
    scenario: CombatScenario,
    *,
    overrides: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Evaluate movement across walls and hitting across walls separately."""
    caps = skill_wall_capabilities(hero, slot, scenario)
    if overrides:
        caps = {**caps, **overrides}
    dist = distance(caster_pos, target_pos)
    wall_between = has_wall_between(caster_pos, target_pos, scenario.walls)
    dash_res = resolve_dash_across_walls(
        caster_pos,
        target_pos,
        dash_range=float(caps["dash_range"]),
        max_wall_thickness=float(caps["max_wall_thickness"]),
        walls=scenario.walls,
        can_move_through_wall=bool(caps["can_move_through_wall"]),
    )
    new_pos = dash_res["new_pos"]
    crossed_wall = bool(dash_res["crossed_wall"])
    hit_range = float(caps.get("hit_range", caps["dash_range"]))
    can_hit_through = bool(caps.get("can_hit_through_wall", True))

    if dist > hit_range + 1e-6:
        hit_target = False
    elif wall_between is None:
        hit_target = True
    else:
        hit_target = can_hit_through and (crossed_wall or not caps["can_move_through_wall"])

    hit_across_wall = bool(hit_target and wall_between is not None)
    if hit_across_wall and not crossed_wall:
        outcome = "hit_across_wall_no_crossing"
    elif crossed_wall:
        outcome = "crossed_wall"
    elif wall_between is not None and dash_res["outcome"] == "blocked_landing":
        outcome = "blocked_landing"
    elif not hit_target:
        outcome = "out_of_range"
    else:
        outcome = "open_hit"

    return {
        "outcome": outcome,
        "hit_target": hit_target,
        "hit_across_wall": hit_across_wall,
        "crossed_wall": crossed_wall,
        "moved": distance(caster_pos, new_pos) > 1e-6,
        "new_pos": new_pos,
        "wall_label": dash_res.get("wall_label") or (wall_between.label if wall_between else None),
        "rule_source": caps.get("rule_source", "abstract_default"),
    }


def step_toward_target_with_detour(
    pos: tuple[float, float],
    target: tuple[float, float],
    speed_units_per_sec: float,
    dt: float,
    walls: list[WallSegment],
    detour_waypoints: list[tuple[float, float]] | None = None,
) -> tuple[tuple[float, float], bool]:
    """Advance ``pos`` toward ``target``; route around blocking walls via explicit or corner waypoints."""
    dist = distance(pos, target)
    if dist < 1e-6 or speed_units_per_sec <= 0:
        return pos, False
    step_len = speed_units_per_sec * dt
    blocking = has_wall_between(pos, target, walls)
    if blocking is None:
        frac = min(1.0, step_len / dist)
        nxt = (round(pos[0] + (target[0] - pos[0]) * frac, 4), round(pos[1] + (target[1] - pos[1]) * frac, 4))
        if point_in_wall(nxt, walls) is None:
            return nxt, False

    margin = 0.35
    candidates: list[tuple[float, float]] = list(detour_waypoints or [])
    if blocking is not None:
        candidates.extend(
            [
                (blocking.x_min - margin, blocking.y_min - margin),
                (blocking.x_min - margin, blocking.y_max + margin),
                (blocking.x_max + margin, blocking.y_min - margin),
                (blocking.x_max + margin, blocking.y_max + margin),
            ]
        )

    best_wp: tuple[float, float] | None = None
    best_total = float("inf")
    for wp in candidates:
        if distance(pos, wp) < 0.08:
            continue
        if point_in_wall(wp, walls) is not None:
            continue
        if has_wall_between(pos, wp, walls) is not None:
            continue
        score = distance(pos, wp) + distance(wp, target)
        if score < best_total:
            best_total = score
            best_wp = wp

    if best_wp is None:
        return pos, False
    wp_dist = distance(pos, best_wp)
    frac = min(1.0, step_len / wp_dist)
    nxt = (round(pos[0] + (best_wp[0] - pos[0]) * frac, 4), round(pos[1] + (best_wp[1] - pos[1]) * frac, 4))
    return nxt, True
