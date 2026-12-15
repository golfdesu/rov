//! 2D terrain, wall traversal, hit-across-wall and detour routing for combat scenarios
//! (port of `src/backend/combat_terrain.py`). Geometric defaults are abstract units until measured in game.

use crate::pyfloat::py_round;
use serde::Serialize;
use serde_json::{Map, Value, json};

pub const DEFAULT_MELEE_RANGE: f64 = 2.2;
pub const DEFAULT_RANGED_RANGE: f64 = 7.0;
pub const DEFAULT_NORMAL_WALL_THICKNESS: f64 = 2.0;
pub const DEFAULT_THICK_WALL_THICKNESS: f64 = 3.5;
pub const DEFAULT_DASH_RANGE: f64 = 5.0;
pub const MOVE_SPEED_TO_UNITS_PER_SEC: f64 = 0.01;

pub type Pos = (f64, f64);

#[derive(Clone, Debug)]
pub struct WallSegment {
    pub x_min: f64,
    pub y_min: f64,
    pub x_max: f64,
    pub y_max: f64,
    pub label: String,
}

impl WallSegment {
    pub fn new(x_min: f64, y_min: f64, x_max: f64, y_max: f64, label: String) -> Self {
        let (x_min, x_max) = if x_min > x_max { (x_max, x_min) } else { (x_min, x_max) };
        let (y_min, y_max) = if y_min > y_max { (y_max, y_min) } else { (y_min, y_max) };
        WallSegment { x_min, y_min, x_max, y_max, label }
    }

    pub fn thickness(&self) -> f64 {
        (self.x_max - self.x_min).abs().min((self.y_max - self.y_min).abs())
    }
}

#[derive(Clone, Debug)]
pub struct CombatScenario {
    pub terrain_type: String,
    pub label: String,
    pub pos_a: Pos,
    pub pos_b: Pos,
    pub walls: Vec<WallSegment>,
    pub detour_waypoints: Vec<Pos>,
    pub attack_range_a: Option<f64>,
    pub attack_range_b: Option<f64>,
    pub normal_wall_thickness_limit: f64,
    pub thick_wall_thickness_limit: f64,
    pub dash_overrides: Map<String, Value>,
}

fn fnum(v: Option<&Value>) -> Option<f64> {
    v.and_then(Value::as_f64)
}

fn pos_of(v: Option<&Value>) -> Pos {
    match v.and_then(Value::as_array) {
        Some(a) if !a.is_empty() => (a[0].as_f64().unwrap_or(0.0), a.get(1).and_then(Value::as_f64).unwrap_or(0.0)),
        _ => (0.0, 0.0),
    }
}

fn truthy_str(v: Option<&Value>) -> Option<String> {
    v.and_then(Value::as_str).filter(|s| !s.is_empty()).map(String::from)
}

/// `coerce_scenario`: a scenario dict, or `None` for default open terrain.
pub fn coerce_scenario(raw: Option<&Value>) -> Option<CombatScenario> {
    let raw = raw?.as_object()?;
    let terrain = truthy_str(raw.get("terrain_type")).unwrap_or_else(|| "open".into());
    let walls_raw: Vec<Value> = raw.get("walls").and_then(Value::as_array).cloned().unwrap_or_default();
    if terrain == "open" && walls_raw.is_empty() && !raw.contains_key("pos_a") && !raw.contains_key("pos_b") {
        return None;
    }
    let walls: Vec<WallSegment> = walls_raw
        .iter()
        .map(|w| {
            let g = |k: &str| w.get(k).and_then(Value::as_f64).unwrap_or(0.0);
            WallSegment::new(
                g("x_min"),
                g("y_min"),
                g("x_max"),
                g("y_max"),
                truthy_str(w.get("label")).unwrap_or_else(|| "abstract_wall".into()),
            )
        })
        .collect();
    let wps: Vec<Pos> = raw
        .get("detour_waypoints")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|wp| pos_of(Some(wp)))
        .collect();
    let label = truthy_str(raw.get("label"))
        .unwrap_or_else(|| if walls.is_empty() { terrain.clone() } else { "abstract_wall_scenario".into() });
    Some(CombatScenario {
        terrain_type: terrain,
        label,
        pos_a: pos_of(raw.get("pos_a")),
        pos_b: pos_of(raw.get("pos_b")),
        walls,
        detour_waypoints: wps,
        attack_range_a: fnum(raw.get("attack_range_a")),
        attack_range_b: fnum(raw.get("attack_range_b")),
        normal_wall_thickness_limit: fnum(raw.get("normal_wall_thickness_limit"))
            .unwrap_or(DEFAULT_NORMAL_WALL_THICKNESS),
        thick_wall_thickness_limit: fnum(raw.get("thick_wall_thickness_limit")).unwrap_or(DEFAULT_THICK_WALL_THICKNESS),
        dash_overrides: raw.get("dash_overrides").and_then(Value::as_object).cloned().unwrap_or_default(),
    })
}

pub fn distance(p1: Pos, p2: Pos) -> f64 {
    (p2.0 - p1.0).hypot(p2.1 - p1.1)
}

pub fn point_in_wall(pos: Pos, walls: &[WallSegment]) -> Option<&WallSegment> {
    let eps = 1e-6;
    let (x, y) = pos;
    walls.iter().find(|w| (w.x_min - eps) <= x && x <= (w.x_max + eps) && (w.y_min - eps) <= y && y <= (w.y_max + eps))
}

/// Slab test returning normalized `[t_enter, t_exit]` along segment p1->p2.
fn segment_wall_t_range(p1: Pos, p2: Pos, wall: &WallSegment) -> Option<(f64, f64)> {
    let dx = p2.0 - p1.0;
    let dy = p2.1 - p1.1;
    let (mut t_min, mut t_max) = (0.0f64, 1.0f64);
    for (start, delta, lo, hi) in [(p1.0, dx, wall.x_min, wall.x_max), (p1.1, dy, wall.y_min, wall.y_max)] {
        if delta.abs() < 1e-9 {
            if start < lo || start > hi {
                return None;
            }
        } else {
            let inv = 1.0 / delta;
            let mut t1 = (lo - start) * inv;
            let mut t2 = (hi - start) * inv;
            if t1 > t2 {
                std::mem::swap(&mut t1, &mut t2);
            }
            t_min = t_min.max(t1);
            t_max = t_max.min(t2);
            if t_min > t_max + 1e-9 {
                return None;
            }
        }
    }
    if t_max < 0.0 || t_min > 1.0 || t_max < t_min {
        return None;
    }
    Some((0.0f64.max(t_min), 1.0f64.min(t_max)))
}

pub fn has_wall_between(p1: Pos, p2: Pos, walls: &[WallSegment]) -> Option<&WallSegment> {
    let mut best: Option<&WallSegment> = None;
    let mut best_t = 2.0;
    for w in walls {
        if let Some(tr) = segment_wall_t_range(p1, p2, w)
            && tr.0 < best_t
        {
            best_t = tr.0;
            best = Some(w);
        }
    }
    best
}

/// Wall-crossing and hit-across-wall rules for a hero skill slot (a dict, as overrides patch it).
pub fn skill_wall_capabilities(hero: &str, slot: &str, scenario: &CombatScenario) -> Map<String, Value> {
    let caps = match (hero, slot) {
        ("Yan", "Skill 2") => json!({
            "can_move_through_wall": true, "can_hit_through_wall": true,
            "max_wall_thickness": scenario.thick_wall_thickness_limit, "dash_range": 5.5, "hit_range": 5.5,
            "rule_source": "patch_2026_12_10_abstract_range",
        }),
        ("Yan", "Ultimate Recast") | ("Yan", "Ultimate (2nd Cast)") => json!({
            "can_move_through_wall": true, "can_hit_through_wall": true,
            "max_wall_thickness": scenario.thick_wall_thickness_limit, "dash_range": 6.5, "hit_range": 6.5,
            "rule_source": "patch_2026_12_10_abstract_range",
        }),
        ("Baldum", "Skill 1") => json!({
            "can_move_through_wall": false, "can_hit_through_wall": true, "max_wall_thickness": 0.0,
            "dash_range": 4.5, "hit_range": 5.0, "rule_source": "in_game_skill_card_abstract_range",
        }),
        _ => json!({
            "can_move_through_wall": true, "can_hit_through_wall": true,
            "max_wall_thickness": scenario.normal_wall_thickness_limit, "dash_range": DEFAULT_DASH_RANGE,
            "hit_range": DEFAULT_DASH_RANGE, "rule_source": "abstract_default",
        }),
    };
    let mut caps = caps.as_object().cloned().unwrap_or_default();
    if let Some(Value::Object(ov)) = scenario.dash_overrides.get(&format!("{hero}:{slot}")) {
        for (k, v) in ov {
            caps.insert(k.clone(), v.clone());
        }
    }
    caps
}

pub struct DashResult {
    pub outcome: &'static str,
    pub crossed_wall: bool,
    pub new_pos: Pos,
    pub wall_label: Option<String>,
}

fn r4(x: f64) -> f64 {
    py_round(x, 4)
}

/// Dash landing against walls along the line from `start` toward `target`.
pub fn resolve_dash_across_walls(
    start: Pos,
    target: Pos,
    dash_range: f64,
    max_wall_thickness: f64,
    walls: &[WallSegment],
    can_move_through_wall: bool,
) -> DashResult {
    let landing_margin = 0.25;
    let dist = distance(start, target);
    if dist < 1e-9 {
        return DashResult { outcome: "open_move", crossed_wall: false, new_pos: start, wall_label: None };
    }
    let ux = (target.0 - start.0) / dist;
    let uy = (target.1 - start.1) / dist;
    let reach = dist.min(0.0f64.max(dash_range));
    let raw_end = (r4(start.0 + ux * reach), r4(start.1 + uy * reach));
    let probe_end = (
        start.0 + ux * (reach + max_wall_thickness + landing_margin),
        start.1 + uy * (reach + max_wall_thickness + landing_margin),
    );
    let mut first_wall: Option<&WallSegment> = None;
    let mut first_t = 2.0;
    for w in walls {
        if let Some(tr) = segment_wall_t_range(start, raw_end, w)
            && tr.0 < first_t
        {
            first_t = tr.0;
            first_wall = Some(w);
        }
    }
    if first_wall.is_none() && point_in_wall(raw_end, walls).is_none() {
        return DashResult { outcome: "open_move", crossed_wall: false, new_pos: raw_end, wall_label: None };
    }
    let Some(first_wall) = first_wall.or_else(|| point_in_wall(raw_end, walls)) else {
        unreachable!("raw_end lies in a wall")
    };
    let blocked = |pos: Pos| DashResult {
        outcome: "blocked_landing",
        crossed_wall: false,
        new_pos: pos,
        wall_label: Some(first_wall.label.clone()),
    };
    let Some((t_enter, t_exit)) = segment_wall_t_range(start, probe_end, first_wall) else {
        return blocked(start);
    };
    let probe_len = distance(start, probe_end);
    let enter_dist = 0.0f64.max(t_enter * probe_len - landing_margin);
    let pre_wall_pos = (r4(start.0 + ux * enter_dist), r4(start.1 + uy * enter_dist));
    if !can_move_through_wall || first_wall.thickness() > max_wall_thickness + 1e-9 {
        return blocked(pre_wall_pos);
    }
    let exit_dist = t_exit * probe_len + landing_margin;
    if exit_dist > reach + first_wall.thickness() * 0.75 + landing_margin {
        return blocked(pre_wall_pos);
    }
    let landing_dist = if point_in_wall(raw_end, walls).is_some()
        || has_wall_between(start, raw_end, std::slice::from_ref(first_wall)).is_some()
    {
        reach.max(exit_dist)
    } else {
        reach
    };
    let exit_pos = (r4(start.0 + ux * landing_dist), r4(start.1 + uy * landing_dist));
    if point_in_wall(exit_pos, walls).is_some() {
        return blocked(pre_wall_pos);
    }
    DashResult {
        outcome: "crossed_wall",
        crossed_wall: true,
        new_pos: exit_pos,
        wall_label: Some(first_wall.label.clone()),
    }
}

/// `resolve_skill_wall_interaction` result (key order matches the Python dict).
#[derive(Clone, Debug, Serialize)]
pub struct WallInteraction {
    pub outcome: &'static str,
    pub hit_target: bool,
    pub hit_across_wall: bool,
    pub crossed_wall: bool,
    pub moved: bool,
    pub new_pos: Pos,
    pub wall_label: Option<String>,
    pub rule_source: Value,
}

fn cap_f(caps: &Map<String, Value>, k: &str) -> f64 {
    caps.get(k).and_then(Value::as_f64).unwrap_or(0.0)
}

fn cap_b(caps: &Map<String, Value>, k: &str, default: bool) -> bool {
    caps.get(k).map_or(default, |v| super::skill_mechanics::truthy(Some(v)))
}

/// Movement across walls and hitting across walls, evaluated separately.
pub fn resolve_skill_wall_interaction(
    hero: &str,
    slot: &str,
    caster: Pos,
    target: Pos,
    scenario: &CombatScenario,
    overrides: Option<&Map<String, Value>>,
) -> WallInteraction {
    let mut caps = skill_wall_capabilities(hero, slot, scenario);
    if let Some(ov) = overrides {
        for (k, v) in ov {
            caps.insert(k.clone(), v.clone());
        }
    }
    let dist = distance(caster, target);
    let wall_between = has_wall_between(caster, target, &scenario.walls);
    let can_move = cap_b(&caps, "can_move_through_wall", false);
    let dash = resolve_dash_across_walls(
        caster,
        target,
        cap_f(&caps, "dash_range"),
        cap_f(&caps, "max_wall_thickness"),
        &scenario.walls,
        can_move,
    );
    let crossed = dash.crossed_wall;
    let hit_range = caps.get("hit_range").and_then(Value::as_f64).unwrap_or_else(|| cap_f(&caps, "dash_range"));
    let can_hit_through = cap_b(&caps, "can_hit_through_wall", true);
    let hit_target = if dist > hit_range + 1e-6 {
        false
    } else if wall_between.is_none() {
        true
    } else {
        can_hit_through && (crossed || !can_move)
    };
    let hit_across_wall = hit_target && wall_between.is_some();
    let outcome = if hit_across_wall && !crossed {
        "hit_across_wall_no_crossing"
    } else if crossed {
        "crossed_wall"
    } else if wall_between.is_some() && dash.outcome == "blocked_landing" {
        "blocked_landing"
    } else if !hit_target {
        "out_of_range"
    } else {
        "open_hit"
    };
    WallInteraction {
        outcome,
        hit_target,
        hit_across_wall,
        crossed_wall: crossed,
        moved: distance(caster, dash.new_pos) > 1e-6,
        new_pos: dash.new_pos,
        wall_label: dash.wall_label.or_else(|| wall_between.map(|w| w.label.clone())),
        rule_source: caps.get("rule_source").cloned().unwrap_or_else(|| json!("abstract_default")),
    }
}

/// Advance `pos` toward `target`, routing around blocking walls via explicit or corner waypoints.
pub fn step_toward_target_with_detour(
    pos: Pos,
    target: Pos,
    speed: f64,
    dt: f64,
    walls: &[WallSegment],
    detour_waypoints: &[Pos],
) -> (Pos, bool) {
    let dist = distance(pos, target);
    if dist < 1e-6 || speed <= 0.0 {
        return (pos, false);
    }
    let step_len = speed * dt;
    let blocking = has_wall_between(pos, target, walls);
    if blocking.is_none() {
        let frac = 1.0f64.min(step_len / dist);
        let nxt = (r4(pos.0 + (target.0 - pos.0) * frac), r4(pos.1 + (target.1 - pos.1) * frac));
        if point_in_wall(nxt, walls).is_none() {
            return (nxt, false);
        }
    }
    let margin = 0.35;
    let mut candidates: Vec<Pos> = detour_waypoints.to_vec();
    if let Some(b) = blocking {
        candidates.extend([
            (b.x_min - margin, b.y_min - margin),
            (b.x_min - margin, b.y_max + margin),
            (b.x_max + margin, b.y_min - margin),
            (b.x_max + margin, b.y_max + margin),
        ]);
    }
    let mut best: Option<Pos> = None;
    let mut best_total = f64::INFINITY;
    for wp in candidates {
        if distance(pos, wp) < 0.08 || point_in_wall(wp, walls).is_some() || has_wall_between(pos, wp, walls).is_some()
        {
            continue;
        }
        let score = distance(pos, wp) + distance(wp, target);
        if score < best_total {
            best_total = score;
            best = Some(wp);
        }
    }
    let Some(wp) = best else { return (pos, false) };
    let wp_dist = distance(pos, wp);
    let frac = 1.0f64.min(step_len / wp_dist);
    ((r4(pos.0 + (wp.0 - pos.0) * frac), r4(pos.1 + (wp.1 - pos.1) * frac)), true)
}
