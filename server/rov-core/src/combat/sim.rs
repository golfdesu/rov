//! 1v1 duel simulator loop: per-tick timers and `simulate_duel` (port of `src/backend/combat_sim.py`).

use super::build::BuildStats;
use super::data::{DUEL_DT, DUEL_MAX_SECONDS, SKILL_CAST_GAP, lerp, pick_effect_val, vf};
use super::engine::CombatEngine;
use super::side::{
    Side, SimMeta, UsedSkill, add_shield, apply_heal, attack_interval_for, current_ba_raw, init_sim_side,
    live_move_speed,
};
use super::sim_damage::{Hit, emit_damage, int_json};
use super::sim_effects::{
    apply_hero_skill_effect, handle_post_hit_effects, resolve_skud_s2_basic_attack, try_cast_yan_recast,
};
use super::skill_damage::{BasicAttack, Proc, SkillRow};
use super::skill_mechanics::truthy;
use super::terrain::{
    DEFAULT_MELEE_RANGE, DEFAULT_RANGED_RANGE, MOVE_SPEED_TO_UNITS_PER_SEC, Pos, coerce_scenario, distance,
    has_wall_between, resolve_skill_wall_interaction, step_toward_target_with_detour,
};
use crate::pyfloat::py_round;
use serde_json::{Map, Value, json};

/// One side's inputs: stats, castable skill rows, basic attack and procs.
pub struct SimInput<'a> {
    pub stats: &'a BuildStats,
    pub skills: Vec<SkillRow>,
    pub ba: BasicAttack,
    pub procs: Vec<Proc>,
}

fn due(t: f64, at: Option<f64>) -> bool {
    at.is_some_and(|a| t + 1e-9 >= a)
}

fn tick_side_timers(me: &mut Side, opp: &mut Side, t: f64) {
    if let Some(until) = me.o("revive_pending_until") {
        if t + 1e-9 >= until {
            me.set_o("revive_pending_until", None);
            me.hp = me.max_hp.min(2000.0 + me.level as f64 * 100.0);
        }
        return;
    }
    let mut accel = 0.0;
    if me.n("devils_until") > t {
        accel += 0.20;
    }
    if me.n("lauriel_zone_until") > t {
        accel += 1.0;
    }
    if accel > 0.0 {
        let bonus_dt = DUEL_DT * accel;
        for sk in me.skills.iter_mut() {
            if sk.level_slot() != "Ultimate" && sk.ready > t {
                sk.ready -= bonus_dt;
            }
        }
    }
    for sk in me.skills.iter_mut() {
        if due(t, sk.recharge_at) {
            let charges = sk.max_charges.min(sk.charges.unwrap_or(0) + 1);
            sk.charges = Some(charges);
            sk.recharge_at = (charges < sk.max_charges).then(|| py_round(t + sk.recharge_cd, 4));
        }
    }
    if due(t, me.o("arctic_shield_at")) {
        me.set_o("arctic_shield_at", None);
        let amt = 500.0 + me.level as f64 * 40.0 + 0.5 * me.rs("ability_power");
        add_shield(me, amt, t + 1.0, "all");
    }
    if me.n("desperate_until") <= t {
        me.set("desperate_stacks", 0.0);
        me.set_f("desperate_active", false);
    }
    for (until, stacks) in [
        ("longinus_until", "longinus_stacks"),
        ("soaring_until", "soaring_stacks"),
        ("ifrit_until", "ifrit_stacks"),
        ("sudden_strike_until", "sudden_strike_stacks"),
        ("shadow_blade_until", "shadow_blade_stacks"),
        ("slow_until", "slow_pct"),
    ] {
        if me.n(until) <= t {
            me.set(stacks, 0.0);
        }
    }
    if me.n("yan_empowered_until") <= t {
        me.set_f("yan_recast_unlocked", false);
    }
    if me.n("skud_s2_empowered_until") > 0.0 && t >= me.n("skud_s2_empowered_until") - 1e-9 {
        me.set("skud_s2_empowered_until", -1.0);
        me.set("skud_s2_bonus_raw", 0.0);
        me.add("skud_s2_expirations", 1.0);
    }

    if me.hp < me.max_hp && me.rs("hp_regen_5s") > 0.0 {
        let amt = (me.rs("hp_regen_5s") / 5.0) * DUEL_DT;
        apply_heal(me, amt, t);
    }
    let hots = std::mem::take(&mut me.hots);
    let mut active = Vec::new();
    for h in hots {
        if h.until > t - 1e-9 {
            apply_heal(me, h.per_dt, t);
            active.push(h);
        }
    }
    me.hots = active;

    if due(t, me.o("vital_aid_ready")) {
        me.set_o("vital_aid_ready", Some(py_round(t + 15.0, 4)));
        let amt = 210.0 + me.level as f64 * 15.0;
        apply_heal(me, amt, t);
    }
    if let Some(next) = me.o("berith_next")
        && me.n("berith_until") + 1e-9 >= next
        && t + 1e-9 >= next
    {
        me.set_o("berith_next", Some(py_round(next + 1.0, 4)));
        let raw = 80.0 + 0.02 * opp.max_hp;
        emit_damage(me, opp, "Berith's Agony (Torture)", raw, "magic", t, Hit::PROC);
    }
    if due(t, me.o("aura_next")) {
        me.set_o("aura_next", Some(py_round(t + 1.0, 4)));
        if me.has_item("Mantle of Ra") || me.has_item("Leviathan") {
            let raw = 0.02 * me.max_hp;
            emit_damage(me, opp, "Incantation Burn", raw, "magic", t, Hit::PROC);
        } else if me.has_item("Heart of Incubus") {
            let raw = lerp(50.0, 78.0, me.level);
            emit_damage(me, opp, "Incantation Burn", raw, "magic", t, Hit::PROC);
        }
    }
    if due(t, me.o("fairy_next")) {
        if t <= me.n("fairy_until") + 1e-9 {
            me.set_o("fairy_next", Some(py_round(t + 1.0, 4)));
            let raw = 0.02 * opp.max_hp;
            emit_damage(me, opp, "Holy Summoner (Fairy)", raw, "true", t, Hit::PROC);
        } else {
            me.set_o("fairy_next", None);
        }
    }
    if due(t, me.o("nature_rage_next")) {
        if t <= me.n("nature_rage_until") + 1e-9 {
            me.set_o("nature_rage_next", Some(py_round(t + 0.5, 4)));
            opp.set("nature_rage_until", opp.n("nature_rage_until").max(t + 0.6));
            let raw = 0.02 * opp.max_hp;
            emit_damage(me, opp, "Nature's Rage Burn", raw, "magic", t, Hit::PROC);
        } else {
            me.set_o("nature_rage_next", None);
        }
    }
    if due(t, me.o("curse_detonate_at")) {
        me.set_o("curse_detonate_at", None);
        let lost_hp = 0.0f64.max(opp.max_hp - opp.hp);
        let pct = 6.0 + me.rs("bonus_attack_damage") / 100.0 + me.rs("ability_power") / 200.0;
        emit_damage(me, opp, "Curse of Death (Detonation)", pct / 100.0 * lost_hp, "magic", t, Hit::PROC);
    }
    if due(t, me.o("magic_eye_next_tick")) {
        let raw = 0.08 * 0.0f64.max(opp.hp);
        emit_damage(me, opp, "Magic Eye (Active)", raw, "magic", t, Hit::PROC);
        me.add("magic_eye_ticks_left", -1.0);
        let next = (me.n("magic_eye_ticks_left") > 0.0).then(|| py_round(t + 1.0, 4));
        me.set_o("magic_eye_next_tick", next);
    }

    let hero_hots = std::mem::take(&mut me.hero_hots);
    let mut active = Vec::new();
    for hh in hero_hots {
        if hh.until > t - 1e-9 {
            let mut amt = hh.per_dt;
            if hh.lost_hp_pct_per_dt > 0.0 {
                amt += hh.lost_hp_pct_per_dt * 0.0f64.max(me.max_hp - me.hp);
            }
            apply_heal(me, amt, t);
            active.push(hh);
        }
    }
    me.hero_hots = active;

    if let Some(next) = me.o("max_shock_next") {
        if t <= me.n("max_shock_until") + 1e-9 && t + 1e-9 >= next {
            me.set_o("max_shock_next", Some(py_round(t + 1.0, 4)));
            let raw = 70.0 + 7.0 * (me.level - 1) as f64 + 0.35 * me.rs("bonus_attack_damage");
            emit_damage(me, opp, "Static Shock (Passive)", raw, "true", t, Hit::PROC);
        } else if t > me.n("max_shock_until") + 1e-9 {
            me.set_o("max_shock_next", None);
        }
    }
    if me.hero == "Marja" && me.n("marja_spirits") > 0.0 && due(t, me.o("marja_spirit_next")) {
        me.set_o("marja_spirit_next", Some(py_round(t + 1.0, 4)));
        let spirits = me.n("marja_spirits");
        let ap = me.rs("ability_power");
        let spirit_raw = 50.0 + 0.07 * ap;
        let spirit_heal = (20.0 + 0.04 * ap) * if spirits >= 3.0 { 1.10 } else { 1.0 };
        emit_damage(me, opp, "Soul Devourer (Passive)", spirits * spirit_raw, "magic", t, Hit::PROC);
        apply_heal(me, spirits * spirit_heal, t);
        if t > me.n("marja_spirit_decay") {
            me.set("marja_spirits", 1.0f64.max(spirits - 1.0));
            me.set("marja_spirit_decay", t + 4.0);
        }
    }
}

/// `(me, opp)` as two mutable borrows.
fn pair(sides: &mut [Side; 2], i: usize) -> (&mut Side, &mut Side) {
    let (l, r) = sides.split_at_mut(1);
    if i == 0 { (&mut l[0], &mut r[0]) } else { (&mut r[0], &mut l[0]) }
}

fn pos_json(p: Pos) -> Value {
    json!([p.0, p.1])
}

fn in_range(me: &Side, pos: &[Pos; 2], i: usize, rng: f64, walls: &[super::terrain::WallSegment]) -> bool {
    let blocking = has_wall_between(pos[i], pos[1 - i], walls);
    distance(pos[i], pos[1 - i]) <= rng + 1e-6 && (me.is_ranged || blocking.is_none())
}

/// Fixed-step 50 ms duel with passives, actives, enchantments, kiting and optional terrain.
#[allow(clippy::too_many_arguments)]
pub fn simulate_duel(
    eng: &CombatEngine,
    a: SimInput,
    b: SimInput,
    kite_a: (f64, f64),
    kite_b: (f64, f64),
    meta_a: &SimMeta,
    meta_b: &SimMeta,
    scenario: Option<&Value>,
) -> Value {
    let mut sides = [
        init_sim_side(eng, a.stats, &a.skills, &a.ba, &a.procs, kite_a, meta_a),
        init_sim_side(eng, b.stats, &b.skills, &b.ba, &b.procs, kite_b, meta_b),
    ];
    sides[0].opp_items = sides[1].items.clone();
    sides[1].opp_items = sides[0].items.clone();

    let scen = coerce_scenario(scenario);
    let mut positions: [Pos; 2] = scen.as_ref().map_or([(0.0, 0.0), (0.0, 0.0)], |s| [s.pos_a, s.pos_b]);
    let mut wall_events: Vec<Value> = Vec::new();
    let mut detour_steps = [0i64, 0];
    let mut first_contact: [Option<f64>; 2] = [None, None];
    let default_range = |s: &Side| if s.is_ranged { DEFAULT_RANGED_RANGE } else { DEFAULT_MELEE_RANGE };
    let atk_ranges = [
        scen.as_ref().and_then(|s| s.attack_range_a).unwrap_or_else(|| default_range(&sides[0])),
        scen.as_ref().and_then(|s| s.attack_range_b).unwrap_or_else(|| default_range(&sides[1])),
    ];
    for me in sides.iter_mut() {
        if me.enable_actives && me.items.iter().any(|it| it.contains("Magic Eye")) {
            me.set("magic_eye_ready", 45.0);
            me.set_o("magic_eye_next_tick", Some(0.0));
            me.set("magic_eye_ticks_left", 2.0);
        }
    }

    let mut timeline: Vec<Value> = Vec::new();
    let mut t = 0.0;
    let mut winner: Option<&str> = None;
    let mut step: i64 = 0;
    while t <= DUEL_MAX_SECONDS {
        for i in 0..2 {
            let (me, opp) = pair(&mut sides, i);
            tick_side_timers(me, opp, t);
        }
        for i in 0..2 {
            let (me, opp) = pair(&mut sides, i);
            if me.reviving() || me.n("silence_until") > t {
                continue;
            }
            let mut in_attack_range = true;
            if let Some(sc) = &scen {
                let mut cur_dist = distance(positions[i], positions[1 - i]);
                let mut blocking = has_wall_between(positions[i], positions[1 - i], &sc.walls).is_some();
                let need_close = cur_dist > atk_ranges[i] + 1e-6 || (blocking && !me.is_ranged);
                if need_close && me.n("stasis_until") <= t {
                    let speed = live_move_speed(me, t) * MOVE_SPEED_TO_UNITS_PER_SEC;
                    let (new_pos, detour) = step_toward_target_with_detour(
                        positions[i],
                        positions[1 - i],
                        speed,
                        DUEL_DT,
                        &sc.walls,
                        &sc.detour_waypoints,
                    );
                    positions[i] = new_pos;
                    if detour {
                        detour_steps[i] += 1;
                    }
                    cur_dist = distance(positions[i], positions[1 - i]);
                    blocking = has_wall_between(positions[i], positions[1 - i], &sc.walls).is_some();
                }
                in_attack_range = cur_dist <= atk_ranges[i] + 1e-6 && (me.is_ranged || !blocking);
                if in_attack_range && first_contact[i].is_none() {
                    first_contact[i] = Some(py_round(t, 2));
                }
            }

            let mut did_skill = false;
            let mut did_attack = false;
            let mut skill_used: Option<UsedSkill> = None;
            let mut skill_cast: Option<UsedSkill> = None;
            let mut base_hit_count: i64 = 0;

            let (caster, target) = match &scen {
                Some(_) => (Some(positions[i]), Some(positions[1 - i])),
                None => (None, None),
            };
            if let Some(rc) = try_cast_yan_recast(me, opp, t, scen.as_ref(), caster, target) {
                if let (Some(_), Some(np)) = (&scen, rc.new_pos) {
                    positions[i] = np;
                    let mut ev = Map::new();
                    ev.insert("t".into(), rc.event["t"].clone());
                    ev.insert("hero".into(), json!(me.hero));
                    ev.insert("slot".into(), json!("Ultimate Recast"));
                    for (k, v) in rc.event.as_object().into_iter().flatten() {
                        ev.insert(k.clone(), v.clone());
                    }
                    wall_events.push(Value::Object(ev));
                }
                if rc.did_hit {
                    did_skill = true;
                    skill_used = Some(UsedSkill {
                        slot: "Ultimate Recast".into(),
                        level_slot: "Ultimate Recast".into(),
                        raw_damage: rc.damage,
                        hits: 1,
                        is_cc: rc.knocked_up,
                        is_mobility: true,
                    });
                    base_hit_count += 1;
                    if let Some(sc) = &scen {
                        in_attack_range = in_range(me, &positions, i, atk_ranges[i], &sc.walls);
                    }
                }
            }

            if t + 1e-9 >= me.n("next_cast") && me.n("stasis_until") <= t {
                for idx in 0..me.skills.len() {
                    let sk = &me.skills[idx];
                    if sk.charges.unwrap_or(1) <= 0 || t + 1e-9 < sk.ready {
                        continue;
                    }
                    let slot = sk.row.slot.clone();
                    let eff_raw = eng.skill_effect(&me.hero, &slot);
                    let eff = eff_raw.filter(|e| !e.is_empty());
                    let mut raw_dmg = sk.row.raw_damage;
                    let mut sk_dtype = sk.row.damage_type.clone();
                    let sk_level = sk.row.skill_level;
                    let sk_name = sk.row.name_str().to_string();
                    let (cur_pct, lost_pct, sk_is_cc, sk_is_mob) =
                        (sk.row.target_current_hp_pct, sk.row.target_lost_hp_pct, sk.is_cc, sk.is_mobility);
                    if let Some(eff) = eff {
                        if let Some(m) = eff.get("sim_mult") {
                            raw_dmg *= vf(m);
                        }
                        if let Some(ex) = eff.get("extra_sim").filter(|v| truthy(Some(v))) {
                            let pv = |k: &str| ex.get(k).map_or(0.0, |v| pick_effect_val(v, sk_level));
                            raw_dmg += pv("base");
                            raw_dmg += pv("ap") * me.rs("ability_power");
                            raw_dmg += pv("ad") * me.rs("attack_damage");
                            if let Some(tb) = ex.get("true_base").filter(|v| truthy(Some(v))) {
                                let name = format!("{sk_name} (True)");
                                emit_damage(me, opp, &name, vf(tb), "true", t, Hit::PROC);
                            }
                        }
                    }
                    let hero = me.hero.clone();
                    if hero == "Yue" && me.f("yue_empowered") && matches!(slot.as_str(), "Skill 1" | "Skill 2") {
                        raw_dmg *= 1.35;
                    } else if hero == "Ilumia" && me.f("ilumia_empowered") && slot == "Skill 1" {
                        raw_dmg *= 1.25;
                    } else if hero == "Yan"
                        && me.n("yan_empowered_until") > t
                        && me.n("yan_empowered_rank") >= 3.0
                        && slot == "Skill 1"
                    {
                        raw_dmg *= 2.0;
                    } else if hero == "Maloch" && me.n("maloch_plunder_until") > t && slot == "Skill 1" {
                        sk_dtype = "true".into();
                        let amt = 0.06 * 0.0f64.max(me.max_hp - me.hp);
                        apply_heal(me, amt, t);
                    }
                    if sk_dtype == "physical" && me.n("rock_shield_ad_until") > t {
                        raw_dmg *= 0.30;
                    }
                    let opp_ratio = if opp.max_hp > 0.0 { 0.0f64.max(opp.hp) / opp.max_hp } else { 1.0 };
                    if cur_pct != 0.0 {
                        raw_dmg -= (1.0 - opp_ratio) * (cur_pct / 100.0) * opp.max_hp;
                    }
                    if lost_pct != 0.0 {
                        raw_dmg += (1.0 - opp_ratio) * (lost_pct / 100.0) * opp.max_hp;
                    }

                    let mut skill_can_hit = true;
                    if let Some(sc) = &scen
                        && (sk_is_mob || (hero == "Baldum" && slot == "Skill 1"))
                    {
                        let w = resolve_skill_wall_interaction(&hero, &slot, positions[i], positions[1 - i], sc, None);
                        if w.moved {
                            positions[i] = w.new_pos;
                        }
                        let mut ev = Map::new();
                        ev.insert("t".into(), json!(py_round(t, 2)));
                        ev.insert("hero".into(), json!(hero));
                        ev.insert("slot".into(), json!(slot));
                        if let Value::Object(wm) = serde_json::to_value(&w).unwrap_or_default() {
                            ev.extend(wm);
                        }
                        wall_events.push(Value::Object(ev));
                        skill_can_hit = w.hit_target;
                        in_attack_range = in_range(me, &positions, i, atk_ranges[i], &sc.walls);
                    } else if scen.is_some()
                        && raw_dmg > 0.0
                        && !in_attack_range
                        && eff_raw.is_none()
                        && !(hero == "Skud" && slot == "Skill 2")
                    {
                        continue;
                    }

                    skill_cast = Some(UsedSkill::of(&me.skills[idx]));
                    if hero == "Skud" && slot == "Skill 2" {
                        me.set("skud_s2_bonus_raw", 0.0f64.max(raw_dmg));
                        me.set("skud_s2_empowered_until", t + 5.0);
                        me.set("skud_s2_skill_level", sk_level as f64);
                        me.skud_s2_skill_ref = Some(idx);
                    } else if skill_can_hit && raw_dmg > 0.0 {
                        if emit_damage(me, opp, &sk_name, 0.0f64.max(raw_dmg), &sk_dtype, t, Hit::SKILL) {
                            did_skill = true;
                            skill_used = Some(UsedSkill::of(&me.skills[idx]));
                            base_hit_count += match eff.and_then(|e| e.get("sim_hit_marks")).filter(|v| truthy(Some(v)))
                            {
                                Some(v) => vf(v) as i64,
                                None => me.skills[idx].row.hits,
                            };
                        }
                    } else if skill_can_hit && sk_is_cc {
                        did_skill = true;
                        skill_used = Some(UsedSkill::of(&me.skills[idx]));
                    }
                    apply_hero_skill_effect(eng, me, opp, idx, t, did_skill);
                    me.set_f("spellblade_armed", true);
                    if hero == "Elsu" && slot == "Skill 2" {
                        me.set("next_attack", me.n("next_attack").max(t + 1.2));
                    }
                    let dual = me.dual_form;
                    let sk = &mut me.skills[idx];
                    if let Some(c) = sk.charges {
                        sk.charges = Some(c - 1);
                        if sk.recharge_at.is_none() {
                            sk.recharge_at = Some(py_round(t + sk.recharge_cd, 4));
                        }
                        sk.ready = t + 0.5;
                    } else {
                        let refund = eff.and_then(|e| e.get("cd_refund_sec")).map_or(0.0, vf);
                        let cd_ready = t + (sk.cooldown - refund).max(0.5);
                        if sk.ready <= t + 1e-9 {
                            sk.ready = cd_ready;
                        }
                        if dual {
                            let grp = sk.row.level_slot.clone();
                            for other in me.skills.iter_mut() {
                                if other.row.level_slot == grp {
                                    other.ready = other.ready.max(cd_ready);
                                }
                            }
                        }
                    }
                    me.set("next_cast", t + SKILL_CAST_GAP);
                    break;
                }
            }

            if t + 1e-9 >= me.n("next_attack") && me.n("stasis_until") <= t && in_attack_range {
                let skud_emp = me.hero == "Skud" && me.n("skud_s2_empowered_until") > t;
                let mut raw_atk = current_ba_raw(me, t, !skud_emp);
                let atk_dtype = if me.hero == "Bolt Baron" {
                    raw_atk += 0.25 * me.rs("ability_power");
                    "magic"
                } else if me.hero == "Maloch" && me.n("maloch_plunder_until") > t {
                    "true"
                } else {
                    "physical"
                };
                if emit_damage(me, opp, "Normal Attack", raw_atk, atk_dtype, t, Hit::ATTACK) {
                    did_attack = true;
                    base_hit_count += 1;
                    if skud_emp {
                        resolve_skud_s2_basic_attack(me, opp, t, true);
                    }
                    if me.hero == "Bolt Baron" {
                        me.add("bolt_baron_hits", 1.0);
                        if me.n("bolt_baron_hits") >= 2.0 {
                            me.set("bolt_baron_hits", 0.0);
                            let raw = 60.0 + 10.0 * me.level as f64 + 0.35 * me.rs("ability_power");
                            emit_damage(me, opp, "Thunder Conductor (Passive)", raw, "magic", t, Hit::PROC);
                        }
                    }
                } else if skud_emp {
                    resolve_skud_s2_basic_attack(me, opp, t, false);
                }
                let interval = attack_interval_for(me, t);
                me.set("next_attack", t + interval);
            }

            if did_skill || did_attack || skill_cast.is_some() {
                handle_post_hit_effects(
                    me,
                    opp,
                    t,
                    did_skill,
                    did_attack,
                    skill_used.as_ref(),
                    base_hit_count,
                    skill_cast.as_ref(),
                );
            }
        }

        let dead: Vec<bool> = sides.iter().map(|s| s.hp <= 0.0 && !s.reviving()).collect();
        let any_dead = dead[0] || dead[1];
        if step % 5 == 0 || any_dead {
            timeline.push(json!({
                "t": py_round(t, 2),
                "hp_a": py_round(0.0f64.max(sides[0].hp), 1),
                "hp_b": py_round(0.0f64.max(sides[1].hp), 1),
            }));
        }
        if any_dead {
            winner = Some(if dead[0] && dead[1] {
                "draw"
            } else if dead[0] {
                "b"
            } else {
                "a"
            });
            break;
        }
        step += 1;
        t = py_round(step as f64 * DUEL_DT, 4);
    }

    let mut result = Map::new();
    result.insert("winner".into(), json!(winner.unwrap_or("timeout")));
    result.insert("time_to_kill".into(), if winner.is_some() { json!(py_round(t, 2)) } else { Value::Null });
    result.insert("a".into(), side_out(&sides[0]));
    result.insert("b".into(), side_out(&sides[1]));
    result.insert("timeline".into(), Value::Array(timeline));
    if let Some(sc) = &scen {
        result.insert(
            "terrain".into(),
            json!({
                "terrain_type": sc.terrain_type,
                "label": sc.label,
                "final_pos_a": pos_json(positions[0]),
                "final_pos_b": pos_json(positions[1]),
                "first_contact_t": {"a": first_contact[0], "b": first_contact[1]},
                "detour_steps": {"a": detour_steps[0], "b": detour_steps[1]},
                "wall_events": wall_events,
            }),
        );
    }
    Value::Object(result)
}

fn side_out(s: &Side) -> Value {
    let mut bd: Vec<(&String, f64)> = s.breakdown.iter().map(|(k, v)| (k, *v)).collect();
    bd.sort_by(|x, y| y.1.partial_cmp(&x.1).unwrap_or(std::cmp::Ordering::Equal));
    let breakdown: Map<String, Value> = bd.into_iter().map(|(k, v)| (k.clone(), json!(py_round(v, 1)))).collect();
    let mut out = Map::new();
    out.insert("remaining_hp".into(), json!(py_round(0.0f64.max(s.hp), 1)));
    out.insert("remaining_hp_pct".into(), json!(py_round(100.0 * 0.0f64.max(s.hp) / s.max_hp, 1)));
    out.insert("damage_dealt".into(), json!(py_round(s.dealt, 1)));
    out.insert("damage_breakdown".into(), Value::Object(breakdown));
    out.insert("kiting".into(), json!({"initial_delay": s.kiting.0, "interval_multiplier": s.kiting.1}));
    if !s.yan_recast_events.is_empty() {
        out.insert("yan_recast_events".into(), json!(s.yan_recast_events));
    }
    if s.hero == "Skud" {
        out.insert(
            "skud_s2_stats".into(),
            json!({
                "hits": int_json(s.n("skud_s2_hits")),
                "expirations": int_json(s.n("skud_s2_expirations")),
                "misses": int_json(s.n("skud_s2_misses")),
                "refunds": s.skud_s2_refunds,
            }),
        );
    }
    Value::Object(out)
}
