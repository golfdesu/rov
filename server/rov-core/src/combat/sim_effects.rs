//! Duel simulator: hero skill effects and effects that follow a hit
//!.

use super::data::{DUEL_DT, SKILL_CAST_GAP, etrue, lerp, pick_effect_val, vf};
use super::engine::CombatEngine;
use super::side::{HeroHot, Side, UsedSkill, add_shield, apply_heal};
use super::sim_damage::{Hit, apply_effect_heal_and_shield, emit_damage};
use super::terrain::{CombatScenario, Pos, resolve_skill_wall_interaction};
use crate::pyfloat::py_round;
use serde_json::{Map, Value, json};

fn sc_val<'a>(scaling: &'a Value, k: &str) -> Option<&'a Value> {
    scaling.as_object().and_then(|m| m.get(k))
}

/// `_apply_hero_skill_effect` for `me.skills[idx]`.
pub fn apply_hero_skill_effect(eng: &CombatEngine, me: &mut Side, opp: &mut Side, idx: usize, t: f64, did_hit: bool) {
    let hero = me.hero.clone();
    let row = me.skills[idx].row.clone();
    let slot = row.slot.as_str();
    let sl = if row.skill_level != 0 { row.skill_level } else { 1 }.max(1);
    let eff = eng.skill_effect(&hero, slot);

    if hero == "Taara" && matches!(slot, "Skill 1" | "Skill 2" | "Ultimate") {
        me.hero_hots.push(HeroHot { per_dt: 0.0, lost_hp_pct_per_dt: 0.03 * DUEL_DT, until: t + 3.0 });
    }
    if hero == "Baldum" && did_hit {
        opp.s.baldum_vuln_until = opp.s.baldum_vuln_until.max(t + 3.0);
    }
    let scaling = &row.scaling;
    let sv = |k: &str| sc_val(scaling, k);
    let svf = |k: &str| sv(k).map_or(0.0, vf);
    if hero == "Zanis" && slot == "Ultimate" && sv("on_hit_target_max_hp_pct").is_some() {
        me.s.zanis_ultimate_until = t + svf("on_hit_duration");
        me.s.zanis_on_hit_target_hp_pct = svf("on_hit_target_max_hp_pct");
    } else if hero == "Butterfly" && slot == "Skill 2" && sv("enhanced_magic_base").is_some() {
        me.s.butterfly_enhanced_attacks = 3.0;
        me.s.butterfly_enhanced_magic_base = sv("enhanced_magic_base").map_or(0.0, |v| pick_effect_val(v, sl));
        me.s.butterfly_enhanced_magic_ad_pct = svf("enhanced_magic_ad_pct");
    } else if hero == "Yan" {
        if slot == "Ultimate" && sv("empowered_duration").is_some() {
            me.s.yan_empowered_until = t + svf("empowered_duration");
            me.s.yan_armor_pierce_pct = sv("empowered_armor_pierce_pct").map_or(0.0, |v| pick_effect_val(v, sl));
            me.s.yan_empowered_rank = sl as f64;
            me.s.yan_ms_bonus_start = t;
            let peak = sv("empowered_move_speed").cloned().unwrap_or_else(|| json!([100, 150, 200]));
            me.s.yan_ms_bonus_peak = pick_effect_val(&peak, sl);
            me.s.yan_ms_bonus_duration = 1.0;
            me.s.yan_recast_unlocked = true;
            me.s.yan_recast_uses = 0.0;
            me.s.yan_recast_ready = t + SKILL_CAST_GAP;
        } else if matches!(slot, "Skill 1" | "Skill 2") {
            me.s.yan_energy = 2.0f64.min(me.s.yan_energy + 1.0);
            if me.s.yan_energy == 2.0 {
                me.yan_enhanced_attack = Some(idx);
            }
        }
    } else if hero == "Skud" && slot == "Skill 2" {
        me.s.skud_s2_ms_peak_pct = [20.0, 24.0, 28.0, 32.0, 36.0, 40.0][(sl.clamp(1, 6) - 1) as usize];
        me.s.skud_s2_ms_start = t;
        me.s.skud_s2_ms_until = t + 5.0;
    }

    let Some(eff) = eff.filter(|e| !e.is_empty()) else { return };
    apply_effect_heal_and_shield(me, eff, t, sl);
    let dur = eff.get("duration").map_or(3.0, |v| pick_effect_val(v, sl));
    let pv = |k: &str| eff.get(k).map_or(0.0, |v| pick_effect_val(v, sl));
    let has = |k: &str| eff.contains_key(k);

    if has("dr_pct") {
        let cur_dr = if me.s.hero_dr_until > t { me.s.hero_dr_pct } else { 0.0 };
        me.s.hero_dr_pct = cur_dr.max(pv("dr_pct"));
        me.s.hero_dr_until = me.s.hero_dr_until.max(t + dur);
    }
    if etrue(eff, "reflect_ba") {
        me.s.omen_s2_reflect_ready = true;
    }
    let set_timed = |val: &mut f64, until: &mut f64, new_val: f64| {
        *val = new_val;
        *until = until.max(t + dur);
    };
    if has("opp_dmg_dealt_pct") && did_hit {
        set_timed(&mut opp.s.hero_opp_debuff_pct, &mut opp.s.hero_opp_debuff_until, pv("opp_dmg_dealt_pct"));
    }
    if has("opp_armor_shred") && did_hit {
        set_timed(&mut opp.s.opp_armor_shred, &mut opp.s.opp_armor_shred_until, pv("opp_armor_shred"));
    }
    if has("opp_mdef_shred") && did_hit {
        set_timed(&mut opp.s.opp_mdef_shred, &mut opp.s.opp_mdef_shred_until, pv("opp_mdef_shred"));
    }
    if has("opp_def_shred_pct") && did_hit {
        set_timed(&mut opp.s.opp_def_shred_pct, &mut opp.s.opp_def_shred_until, pv("opp_def_shred_pct"));
    }
    if has("bonus_pierce_flat") {
        set_timed(&mut me.s.hero_pierce_flat, &mut me.s.hero_pierce_until, pv("bonus_pierce_flat"));
    }
    if has("lifesteal_pct") {
        set_timed(&mut me.s.hero_ls_pct, &mut me.s.hero_ls_until, pv("lifesteal_pct"));
    }
    if has("dmg_dealt_pct") {
        set_timed(&mut me.s.hero_dmg_dealt_pct, &mut me.s.hero_dmg_dealt_until, pv("dmg_dealt_pct"));
    }
    if has("phys_immune_duration") {
        me.s.phys_immune_until = me.s.phys_immune_until.max(t + vf(&eff["phys_immune_duration"]));
    }
    if has("invuln_duration") {
        me.s.invuln_until = me.s.invuln_until.max(t + vf(&eff["invuln_duration"]));
    }
    if has("bonus_def") {
        set_timed(&mut me.s.hero_bonus_def, &mut me.s.hero_bonus_def_until, pv("bonus_def"));
    }
    if has("bonus_ad") {
        set_timed(&mut me.s.hero_temp_ad, &mut me.s.hero_temp_ad_until, pv("bonus_ad"));
    }
    if has("as_pct") {
        set_timed(&mut me.s.hero_as_pct, &mut me.s.hero_as_until, pv("as_pct"));
    }
    if etrue(eff, "lauriel_zone") {
        me.s.lauriel_zone_until = me.s.lauriel_zone_until.max(t + dur);
    }
    if etrue(eff, "maloch_cleave") || etrue(eff, "maloch_plunder") {
        me.s.maloch_plunder_until = me.s.maloch_plunder_until.max(t + 8.0);
    }
    let stack_toggle = |emp: &mut bool, stacks: &mut f64, skills: &mut [super::side::SimSkill], slots: &[&str]| {
        if *emp {
            *emp = false;
        } else {
            *stacks += 1.0;
            if *stacks >= 2.0 {
                *stacks = 0.0;
                *emp = true;
                for other in skills.iter_mut() {
                    if slots.contains(&other.slot()) {
                        other.ready = t + 0.5;
                    }
                }
            }
        }
    };
    if etrue(eff, "yue_stack") {
        stack_toggle(&mut me.s.yue_empowered, &mut me.s.yue_stacks, &mut me.skills, &["Skill 1", "Skill 2"]);
    }
    if etrue(eff, "oracle_stack") {
        stack_toggle(&mut me.s.ilumia_empowered, &mut me.s.ilumia_stacks, &mut me.skills, &["Skill 1"]);
    }
    if etrue(eff, "reset_s2") {
        for other in me.skills.iter_mut().filter(|o| o.slot() == "Skill 2") {
            other.ready = t + 0.5;
        }
    }
    if etrue(eff, "reset_longest_cd") {
        let mut best: Option<usize> = None;
        for (i, other) in me.skills.iter().enumerate() {
            if other.slot() != "Ultimate" && other.ready > t && best.is_none_or(|b| other.ready > me.skills[b].ready) {
                best = Some(i);
            }
        }
        if let Some(b) = best {
            me.skills[b].ready = t + 0.5;
        }
    }
    if etrue(eff, "kilgroth_enrage") {
        me.s.kilgroth_enrage_until = me.s.kilgroth_enrage_until.max(t + dur);
        me.s.kilgroth_on_hit_magic = pv("on_hit_magic") + 0.25 * me.rs("bonus_attack_damage");
        me.s.kilgroth_on_hit_heal = pv("on_hit_heal") + 0.25 * me.rs("attack_damage");
    }
    if etrue(eff, "fanatic_max") {
        me.s.kilgroth_fanatic = 5.0;
        me.s.kilgroth_fanatic_until = me.s.kilgroth_fanatic_until.max(t + dur);
    }
    if etrue(eff, "lubu_on_hit_heal") && sv("on_hit_heal_base").is_some() {
        me.s.lubu_on_hit_heal_until = me.s.lubu_on_hit_heal_until.max(t + dur);
        me.s.lubu_on_hit_heal_base = sv("on_hit_heal_base").map_or(0.0, |v| pick_effect_val(v, sl));
        me.s.lubu_on_hit_heal_ad_pct = svf("on_hit_heal_ad_pct");
    }
    if etrue(eff, "lunge_heal") {
        let pct = 0.02 + 0.005 * (me.rs("bonus_attack_damage") / 100.0);
        let amt = pct * me.max_hp;
        apply_heal(me, amt, t);
    }
    if etrue(eff, "snare_duration") && did_hit {
        let sn = vf(&eff["snare_duration"]);
        me.s.stasis_until = me.s.stasis_until.max(t + sn);
        opp.s.stasis_until = opp.s.stasis_until.max(t + sn);
        opp.s.silence_until = opp.s.silence_until.max(t + sn);
    }
    if etrue(eff, "reset_s1_s2") {
        for other in me.skills.iter_mut().filter(|o| matches!(o.slot(), "Skill 1" | "Skill 2")) {
            other.ready = t + 0.5;
        }
    }
    if etrue(eff, "marja_summon") {
        me.s.marja_spirits = 6.0f64.min(me.s.marja_spirits + (vf(&eff["marja_summon"]) as i64) as f64);
        me.s.marja_spirit_decay = t + 6.0;
    }
}

fn ready(ready_at: f64, t: f64) -> bool {
    t + 1e-9 >= ready_at
}

/// `_handle_post_hit_effects`.
#[allow(clippy::too_many_arguments)]
pub fn handle_post_hit_effects(
    me: &mut Side,
    opp: &mut Side,
    t: f64,
    did_skill: bool,
    did_attack: bool,
    skill_used: Option<&UsedSkill>,
    base_hit_count: i64,
    skill_cast: Option<&UsedSkill>,
) {
    let cast_ref = skill_cast.or(if did_skill { skill_used } else { None });
    let hero = me.hero.clone();
    let lvl = me.level;
    if let Some(cr) = cast_ref {
        if hero == "Lu Bu" {
            me.s.hero_as_pct = lerp(35.0, 70.0, lvl);
            me.s.hero_as_until = me.s.hero_as_until.max(t + 3.0);
        }
        if me.has_ench("Shadow Blade") && cr.is_mobility {
            me.s.shadow_blade_stacks = 3.0f64.min(me.s.shadow_blade_stacks + 1.0);
            me.s.shadow_blade_until = t + 2.0;
        }
        if me.has_ench("Devil's Awakening") && cr.level_slot == "Ultimate" && ready(me.s.devils_ready, t) {
            me.s.devils_ready = t + 30.0;
            me.s.devils_until = t + 6.0;
            for sk in me.skills.iter_mut() {
                if sk.level_slot() != "Ultimate" && sk.ready > t {
                    sk.ready = t + 0.70 * (sk.ready - t);
                }
            }
        }
    }

    if did_skill || did_attack {
        match hero.as_str() {
            "Max" => {
                me.s.max_shock_until = t + 3.0;
                if me.s.max_shock_next.is_none_or(|n| n < t) {
                    me.s.max_shock_next = Some(py_round(t + 1.0, 4));
                }
            }
            "Errol" => {
                me.s.errol_stacks = 5.0f64.min(me.s.errol_stacks + 1.0);
                me.s.errol_until = t + 5.0;
            }
            "Dextra" => {
                me.s.dextra_stacks = 12.0f64.min(me.s.dextra_stacks + 2.0);
                me.s.dextra_until = t + 5.0;
            }
            "Arduin" if me.s.arduin_bloodlust_until > t => {
                let amt = 180.0 + 13.0 * lvl as f64 + 0.05 * me.bonus_hp;
                apply_heal(me, amt, t);
            }
            "Stuart" if did_attack || skill_used.is_some_and(|s| matches!(s.slot.as_str(), "Skill 1" | "Ultimate")) => {
                me.s.stuart_stacks = 4.0f64.min(me.s.stuart_stacks + 1.0);
                if me.s.stuart_stacks >= 4.0 {
                    me.s.stuart_stacks = 0.0;
                    me.s.stuart_empowered_until = me.s.stuart_empowered_until.max(t + 6.0);
                }
            }
            "Ignis" if did_skill => me.s.ignis_until = t + 3.0,
            "Tachi" => {
                me.s.tachi_hits += 1.0;
                if me.s.tachi_hits >= 3.0 {
                    me.s.tachi_hits = 0.0;
                    let raw = 0.04 * opp.max_hp;
                    emit_damage(me, opp, "Spellbound (Passive True)", raw, "true", t, Hit::PROC);
                    let amt = 0.15 * me.max_hp;
                    add_shield(me, amt, t + 4.0, "all");
                }
            }
            "Rourke" if did_attack => {
                opp.s.rourke_stacks = 12.0f64.min(opp.s.rourke_stacks + 1.0);
                opp.s.rourke_until = t + 6.0;
            }
            "Laville" if did_attack => {
                me.s.laville_stacks = 3.0f64.min(me.s.laville_stacks + 1.0);
                me.s.laville_until = t + 3.0;
            }
            "Celica" if did_attack => {
                me.s.celica_stacks = 5.0f64.min(me.s.celica_stacks + 1.0);
                me.s.celica_until = t + 3.0;
            }
            _ => {}
        }
        if did_skill && hero == "Qi" {
            me.s.qi_stacks = 3.0f64.min(me.s.qi_stacks + 1.0);
            me.s.qi_until = t + 5.0;
        }
        if hero == "Lu Bu" && me.s.lubu_on_hit_heal_until > t {
            let skill_hit = did_skill && skill_used.is_some_and(|s| s.slot != "Ultimate" && s.raw_damage > 0.0);
            let hits = i64::from(did_attack) + i64::from(skill_hit);
            let mut ad = me.rs("attack_damage");
            if me.s.hero_temp_ad_until > t {
                ad += me.s.hero_temp_ad;
            }
            let amt = hits as f64 * (me.s.lubu_on_hit_heal_base + ad * me.s.lubu_on_hit_heal_ad_pct / 100.0);
            apply_heal(me, amt, t);
        }
        if did_skill && skill_used.is_some_and(|s| s.is_cc) && opp.hero == "Zanis" {
            opp.s.zanis_stacks = 3.0f64.min(opp.s.zanis_stacks + 2.0);
            opp.s.zanis_until = t + 6.0;
        }
        if me.has_item("Light Shield") && ready(me.s.light_shield_ready, t) {
            me.s.light_shield_ready = t + if me.is_ranged { 12.5 } else { 10.0 };
            let sh = (lerp(250.0, 500.0, lvl) + 0.04 * me.max_hp) * 1.5;
            add_shield(me, sh, t + 3.0, "all");
        }
        if me.has_item("Frost Hammer") && ready(me.s.frost_hammer_ready, t) {
            me.s.frost_hammer_ready = t + 3.0;
            let raw = lerp(140.0, 280.0, lvl) + 0.45 * me.rs("bonus_attack_damage");
            emit_damage(me, opp, "Frost Hammer (Scar)", raw, "physical", t, Hit::PROC);
        }
        if me.has_item("Spear of Longinus") && ready(me.s.longinus_ready, t) {
            me.s.longinus_ready = t + 0.3;
            me.s.longinus_stacks = 4.0f64.min(me.s.longinus_stacks + 1.0);
            me.s.longinus_until = t + 5.0;
        }
        if me.has_item("Soaring Aura") {
            me.s.soaring_stacks = 10.0f64.min(me.s.soaring_stacks + 1.0);
            me.s.soaring_until = t + 3.0;
        }
        if me.has_ench("Desperate Duel") {
            let inc = if me.is_ranged { 1.0 } else { 2.0 };
            me.s.desperate_stacks = 10.0f64.min(me.s.desperate_stacks + inc);
            me.s.desperate_until = t + 3.0;
            if me.s.desperate_stacks >= 10.0 {
                me.s.desperate_active = true;
                if !me.s.desperate_healed {
                    me.s.desperate_healed = true;
                    let amt = 0.10 * 0.0f64.max(me.max_hp - me.hp);
                    apply_heal(me, amt, t);
                }
            }
        }
        for p in me.procs.iter_mut() {
            if p.canonical_name.as_deref() == Some("Holy Thunder") && p.ready > t {
                p.ready = t.max(p.ready - 1.0);
            }
        }
    }

    if did_skill && let Some(su) = skill_used {
        if me.has_item("Boomstick") && ready(me.s.boomstick_ready, t) {
            me.s.boomstick_ready = t + 5.0;
            let raw = 120.0 + 0.40 * me.rs("ability_power");
            emit_damage(me, opp, "Boomstick (Echo)", raw, "magic", t, Hit::PROC);
        } else if me.has_item("Orrery") && ready(me.s.boomstick_ready, t) {
            me.s.boomstick_ready = t + 5.0;
            emit_damage(me, opp, "Orrery (Echo)", 180.0, "magic", t, Hit::PROC);
        }
        if me.has_item("Berith's Agony") {
            me.s.berith_until = t + 3.0;
            if me.s.berith_next.is_none_or(|n| n < t) {
                me.s.berith_next = Some(py_round(t + 1.0, 4));
            }
        }
        if me.has_item("Evil Secrets") {
            opp.s.evil_curse_until = opp.s.evil_curse_until.max(t + 3.0);
        }
        if me.has_item("The Diminisher") && ready(me.s.cripple_ready, t) {
            me.s.cripple_ready = t + 8.0;
            opp.s.cripple_until = opp.s.cripple_until.max(t + 3.0);
        }
        if me.has_ench("Nature's Rage") && su.is_cc && ready(me.s.nature_rage_ready, t) {
            me.s.nature_rage_ready = t + 20.0;
            me.s.nature_rage_burn_until = t + 3.0;
            me.s.nature_rage_next = Some(py_round(t + 0.5, 4));
            opp.s.nature_rage_debuff_until = opp.s.nature_rage_debuff_until.max(t + 0.6);
        }
    }

    if did_attack {
        on_attack_effects(me, opp, t);
    }

    for i in 0..me.procs.len() {
        let trig = me.procs[i].trigger.clone();
        if trig == "damage_taken" || (trig == "attack" && !did_attack) || (trig == "skill" && !did_skill) {
            continue;
        }
        let inc = if trig == "attack" {
            1
        } else if trig == "skill"
            && let Some(su) = skill_used
        {
            su.hits
        } else {
            base_hit_count
        };
        let cname = me.procs[i].canonical_name.clone();
        if cname.as_deref() == Some("Holy Summoner") && t < me.procs[i].ready - 1e-9 {
            continue;
        }
        me.procs[i].hits += inc as f64;
        let p = &me.procs[i];
        if t + 1e-9 >= p.ready && p.hits >= p.hits_needed {
            let p = &mut me.procs[i];
            p.ready = t + p.cooldown;
            p.hits -= p.hits_needed;
            let (name, damage, dtype, heal) = (p.name.clone(), p.damage, p.damage_type.clone(), p.heal.clone());
            let hit = Hit { precalculated: Some(damage), ..Hit::PROC };
            match cname.as_deref() {
                Some("Holy Summoner") => {
                    me.s.fairy_until = t + 5.0;
                    me.s.fairy_next = Some(py_round(t + 1.0, 4));
                }
                Some("Curse of Death") => {
                    me.s.curse_detonate_at = Some(py_round(t + 1.0, 4));
                    emit_damage(me, opp, &name, damage, &dtype, t, hit);
                }
                _ => {
                    emit_damage(me, opp, &name, damage, &dtype, t, hit);
                }
            }
            apply_effect_heal_and_shield(me, &heal, t, 1);
        }
    }
}

fn on_attack_effects(me: &mut Side, opp: &mut Side, t: f64) {
    let hero = me.hero.clone();
    let lvl = me.level;
    match hero.as_str() {
        "Omen" => {
            if me.s.omen_thirst_until > t {
                emit_damage(me, opp, "Thirst (Passive True)", 60.0, "true", t, Hit::PROC);
                for sk in me.skills.iter_mut() {
                    if matches!(sk.slot(), "Skill 1" | "Skill 2") && sk.ready > t {
                        sk.ready = t.max(sk.ready - 1.0);
                    }
                }
            } else {
                me.s.omen_thirst += 1.0;
                if me.s.omen_thirst >= 5.0 {
                    me.s.omen_thirst = 0.0;
                    me.s.omen_thirst_until = t + 5.0;
                }
            }
        }
        "Kil'Groth" => {
            me.s.kilgroth_fanatic = 5.0f64.min(me.s.kilgroth_fanatic + 1.0);
            me.s.kilgroth_fanatic_until = t + 2.5;
            if me.s.kilgroth_enrage_until > t {
                let raw = me.s.kilgroth_on_hit_magic;
                emit_damage(me, opp, "Enraged Spear (On-Hit)", raw, "magic", t, Hit::PROC);
                let heal = me.s.kilgroth_on_hit_heal;
                apply_heal(me, heal, t);
            }
        }
        "Mina" => {
            me.s.mina_stacks += 1.0;
            me.s.mina_until = t + 5.0;
        }
        "Keera" => {
            let raw = 0.35 * me.rs("ability_power");
            emit_damage(me, opp, "Dark Tides (Basic Magic)", raw, "magic", t, Hit::PROC);
        }
        "Thorne" if me.s.thorne_s1_level > 0.0 => {
            let sl_s1 = me.s.thorne_s1_level as i64;
            let pct = [0.03, 0.045, 0.06][((sl_s1 - 1).div_euclid(2)).clamp(0, 2) as usize];
            let raw = pct * opp.max_hp;
            emit_damage(me, opp, "Magic Bullet (Purple)", raw, "magic", t, Hit::PROC);
        }
        "Sinestrea" => {
            me.s.sinestrea_stacks = 4.0f64.min(me.s.sinestrea_stacks + 1.0);
            me.s.sinestrea_until = t + 4.0;
        }
        "Edras" if me.s.edras_normal_passive => {
            me.s.edras_hits += 1.0;
            if me.s.edras_hits >= 2.0 {
                me.s.edras_hits = 0.0;
                let raw = 0.50 * me.rs("attack_damage");
                emit_damage(me, opp, "Edras Passive (+50% AD)", raw, "physical", t, Hit::PROC);
            }
        }
        "Allain" => {
            me.s.allain_stacks = 16.0f64.min(me.s.allain_stacks + 1.0);
            me.s.allain_until = t + 1.5;
            if me.s.allain_stacks == 16.0 {
                let amt = 0.03 * 0.0f64.max(me.max_hp - me.hp);
                apply_heal(me, amt, t);
            }
            let raw = 10.0 + 0.12 * me.rs("attack_damage");
            emit_damage(me, opp, "Howling Sword (Passive True)", raw, "true", t, Hit::PROC);
        }
        "Bright" => {
            if me.s.bright_marks_until <= t {
                me.s.bright_marks = 0.0;
            }
            me.s.bright_marks = 5.0f64.min(me.s.bright_marks + 1.0);
            me.s.bright_marks_until = t + 5.0;
            let mult = if me.s.bright_marks >= 3.0 { 1.0 } else { 0.35 };
            let raw = (12.0 + 0.50 * me.rs("attack_damage")) * mult;
            emit_damage(me, opp, "Holy Light (Passive True)", raw, "true", t, Hit::PROC);
        }
        _ => {}
    }
    if matches!(hero.as_str(), "Butterfly" | "Yan" | "Zanis") {
        apply_hero_enhanced_attack(me, opp, t);
    }
    let ranged = me.is_ranged;
    if me.has_item("Fafnir's Talon") && ready(me.s.fafnir_ready, t) {
        me.s.fafnir_ready = t + 0.35;
        let raw = 0.08 * 0.0f64.max(opp.hp);
        emit_damage(me, opp, "Fafnir's Talon", raw, "physical", t, Hit::PROC);
    }
    if me.has_item("Blitz Blade") {
        emit_damage(me, opp, "Blitz Blade (Hit)", lerp(45.0, 87.0, lvl), "magic", t, Hit::PROC);
        me.s.blitz_counter += 1.0;
        if me.s.blitz_counter >= 3.0 && ready(me.s.blitz_ready, t) {
            me.s.blitz_counter = 0.0;
            me.s.blitz_ready = t + 0.30;
            emit_damage(me, opp, "Blitz Blade (Chain)", lerp(150.0, 430.0, lvl), "magic", t, Hit::PROC);
        }
    }
    if me.has_item("The Morning Star") {
        emit_damage(me, opp, "Morning Star", if ranged { 100.0 } else { 50.0 }, "physical", t, Hit::PROC);
    }
    if me.has_item("Eclipsing Bow") && ready(me.s.eclipsing_ready, t) {
        me.s.eclipsing_ready = t + 0.35;
        emit_damage(me, opp, "Eclipsing Bow", if ranged { 100.0 } else { 50.0 }, "physical", t, Hit::PROC);
    }
    if me.has_item("Shuriken") && ready(me.s.shuriken_ready, t) {
        me.s.shuriken_ready = t + 0.30;
        let (lo, hi) = if ranged { (42.0, 70.0) } else { (21.0, 35.0) };
        emit_damage(me, opp, "Shuriken (Heel)", lerp(lo, hi, lvl), "physical", t, Hit::PROC);
    }
    if me.has_item("Zweihander") {
        if ready(me.s.zweihander_ready, t) {
            me.s.zweihander_ready = t + 0.35;
            let raw = 40.0 + 0.20 * me.rs("ability_power");
            emit_damage(me, opp, "Zweihander (Scorching)", raw, "magic", t, Hit::PROC);
        }
        if ready(me.s.sudden_strike_ready, t) {
            me.s.sudden_strike_stacks = 2.0f64.min(me.s.sudden_strike_stacks + 1.0);
            me.s.sudden_strike_until = t + 4.0;
            if me.s.sudden_strike_stacks >= 2.0 {
                me.s.sudden_strike_ready = t + 10.0;
            }
        }
    }
    if me.has_item("Ifrit's Claw") {
        me.s.ifrit_stacks = 5.0f64.min(me.s.ifrit_stacks + 1.0);
        me.s.ifrit_until = t + 2.0;
    }
    if me.has_item("Firestorm Bow") && ready(me.s.firestorm_ready, t) {
        me.s.firestorm_ready = t + 0.30;
        me.s.firestorm_stacks = 6.0f64.min(me.s.firestorm_stacks + 1.0);
        let raw = me.s.firestorm_stacks * (15.0 + lvl.div_euclid(3) as f64);
        emit_damage(me, opp, "Firestorm Bow", raw, "magic", t, Hit::PROC);
    }
    if me.has_item("War Boots") {
        apply_heal(me, 20.0, t);
    }
    if me.has_ench("Shadow Blade") && me.s.shadow_blade_stacks > 0.0 && me.s.shadow_blade_until > t {
        let raw = me.s.shadow_blade_stacks * lerp(30.0, 100.0, lvl);
        me.s.shadow_blade_stacks = 0.0;
        emit_damage(me, opp, "Shadow Blade", raw, "physical", t, Hit::PROC);
    }
    if me.s.spellblade_armed {
        me.s.spellblade_armed = false;
        let (ad, bad, ap) = (me.rs("attack_damage"), me.rs("bonus_attack_damage"), me.rs("ability_power"));
        if me.has_item("Apocalypse") && ready(me.s.sb_apoc_ready, t) {
            me.s.sb_apoc_ready = t + 2.0;
            emit_damage(me, opp, "Apocalypse (Spellblade)", 0.30 * ad + 0.80 * ap, "magic", t, Hit::PROC);
        } else if me.has_item("Trick Blade") && ready(me.s.sb_trick_ready, t) {
            me.s.sb_trick_ready = t + 3.0;
            emit_damage(me, opp, "Trick Blade (Spellblade)", 0.30 * ad + 0.18 * ap, "magic", t, Hit::PROC);
        }
        if me.has_item("Loki's Curse") && ready(me.s.sb_loki_ready, t) {
            me.s.sb_loki_ready = t + 2.0;
            emit_damage(me, opp, "Loki's Curse (Spellblade)", 0.35 * ad + 0.50 * ap, "magic", t, Hit::PROC);
        }
        if me.has_item("Frost Cape") && ready(me.s.sb_frost_ready, t) {
            me.s.sb_frost_ready = t + 0.65;
            emit_damage(me, opp, "Frost Cape (Frost Power)", 100.0 + 0.30 * bad, "physical", t, Hit::PROC);
        }
    }
}

fn apply_hero_enhanced_attack(me: &mut Side, opp: &mut Side, t: f64) {
    if me.hero == "Zanis" && me.s.zanis_ultimate_until > t {
        let raw = opp.max_hp * me.s.zanis_on_hit_target_hp_pct / 100.0;
        emit_damage(me, opp, "Dragon's Wrath (On Hit)", raw, "true", t, Hit::PROC);
    } else if me.hero == "Butterfly" && me.s.butterfly_enhanced_attacks > 0.0 {
        me.s.butterfly_enhanced_attacks += -1.0;
        let bonus =
            me.s.butterfly_enhanced_magic_base + me.rs("attack_damage") * me.s.butterfly_enhanced_magic_ad_pct / 100.0;
        let raw = bonus * me.rs("critical_damage") / 100.0;
        emit_damage(me, opp, "Sword Propel (Enhanced Attack)", raw, "magic", t, Hit::PROC);
    } else if me.hero == "Yan" && me.yan_enhanced_attack.is_some() {
        apply_yan_enhanced_attack(me, opp, t, "hero");
    }
}

/// Yan's 2-stack enhanced basic attack, including the rank-2 extension (+2.5s hero / +1.0s non-hero).
pub fn apply_yan_enhanced_attack(me: &mut Side, opp: &mut Side, t: f64, target_type: &str) {
    let Some(idx) = me.yan_enhanced_attack else { return };
    let row = me.skills[idx].row.clone();
    let empowered = me.s.yan_empowered_until > t;
    me.yan_enhanced_attack = None;
    me.s.yan_energy = if empowered { 1.0 } else { 0.0 };
    if empowered && me.s.yan_empowered_rank >= 2.0 {
        me.s.yan_empowered_until += if target_type == "hero" { 2.5 } else { 1.0 };
    }
    if let Some(base) = sc_val(&row.scaling, "normal_atk_base") {
        let base = pick_effect_val(base, row.skill_level);
        let ad_pct = sc_val(&row.scaling, "normal_atk_ad_pct").map_or(0.0, vf);
        let raw = base + me.rs("attack_damage") * ad_pct / 100.0;
        let name = format!("{} (Enhanced Attack)", row.name_str());
        emit_damage(me, opp, &name, raw, "physical", t, Hit::PROC);
    }
}

/// What the main loop needs from a Yan recast.
pub struct RecastOutcome {
    pub event: Value,
    pub did_hit: bool,
    pub knocked_up: bool,
    pub damage: f64,
    pub new_pos: Option<Pos>,
}

/// `_try_cast_yan_recast`: Yan's Ultimate 2nd cast during the empowered state.
pub fn try_cast_yan_recast(
    me: &mut Side,
    opp: &mut Side,
    t: f64,
    scenario: Option<&CombatScenario>,
    caster: Option<Pos>,
    target: Option<Pos>,
) -> Option<RecastOutcome> {
    if me.hero != "Yan" || !me.s.yan_recast_unlocked {
        return None;
    }
    if me.s.yan_empowered_until <= t || me.s.stasis_until > t {
        return None;
    }
    if t + 1e-9 < me.s.yan_recast_ready || t + 1e-9 < me.s.next_cast {
        return None;
    }
    let rank = me.s.yan_empowered_rank as i64;
    if rank < 2 && me.s.yan_recast_uses >= 1.0 {
        return None;
    }
    let cfg = me.yan_recast_config.clone();
    let wall = match (scenario, caster, target) {
        (Some(sc), Some(c), Some(tg)) => {
            let mut ov = Map::new();
            for k in ["dash_range", "max_wall_thickness"] {
                if let Some(v) = cfg.get(k) {
                    ov.insert(k.into(), Value::from(vf(v)));
                }
            }
            let ov = (!ov.is_empty()).then_some(&ov);
            Some(resolve_skill_wall_interaction("Yan", "Ultimate Recast", c, tg, sc, ov))
        }
        _ => None,
    };
    let knocks_up = rank >= 3;
    let did_hit = wall.as_ref().is_none_or(|w| w.hit_target);
    let raw_dmg = cfg.get("damage").filter(|v| crate::pyjson::truthy(v)).map_or(0.0, vf);
    let source = cfg
        .get("source")
        .filter(|v| crate::pyjson::truthy(v))
        .map(|v| match v {
            Value::String(s) => s.clone(),
            other => other.to_string(),
        })
        .unwrap_or_else(|| if raw_dmg > 0.0 { "synthetic_test_fixture" } else { "unmeasured_default_zero" }.into());
    if did_hit && raw_dmg > 0.0 {
        emit_damage(me, opp, "Crushing Mountain (Recast)", raw_dmg, "physical", t, Hit::SKILL);
    }
    if did_hit && knocks_up {
        opp.s.silence_until = opp.s.silence_until.max(t + 0.5);
        opp.s.next_attack = opp.s.next_attack.max(t + 0.5);
    }
    me.s.yan_recast_uses += 1.0;
    me.s.next_cast = t + SKILL_CAST_GAP;
    if rank >= 2 {
        me.s.yan_recast_ready = t + 8.0;
    } else {
        me.s.yan_recast_unlocked = false;
    }
    let new_pos = wall.as_ref().map(|w| w.new_pos);
    let event = json!({
        "t": py_round(t, 2),
        "rank": rank,
        "did_hit": did_hit,
        "knocked_up": did_hit && knocks_up,
        "grouped": did_hit && rank >= 3,
        "damage": raw_dmg,
        "damage_source": source,
        "wall_outcome": wall.as_ref().map(|w| w.outcome),
        "crossed_wall": wall.as_ref().is_some_and(|w| w.crossed_wall),
        "new_pos": new_pos.map(|p| json!([p.0, p.1])),
    });
    me.yan_recast_events.push(event.clone());
    Some(RecastOutcome { event, did_hit, knocked_up: did_hit && knocks_up, damage: raw_dmg, new_pos })
}

/// Skud's S2-empowered basic attack: bonus magic damage, 50% slow and a rank-based cooldown refund.
pub fn resolve_skud_s2_basic_attack(me: &mut Side, opp: &mut Side, t: f64, attack_landed: bool) {
    me.s.skud_s2_empowered_until = -1.0;
    let bonus_raw = me.s.skud_s2_bonus_raw;
    me.s.skud_s2_bonus_raw = 0.0;
    if !attack_landed {
        me.s.skud_s2_misses += 1.0;
        return;
    }
    if bonus_raw > 0.0 {
        emit_damage(me, opp, "Boiling Blood (Empowered Hit)", bonus_raw, "magic", t, Hit::PROC);
    }
    opp.s.slow_pct = opp.s.slow_pct.max(50.0);
    opp.s.slow_until = opp.s.slow_until.max(t + 2.0);
    let lvl = me.s.skud_s2_skill_level as i64;
    let sl = (if lvl != 0 { lvl } else { 1 }).clamp(1, 6);
    let refund_pct = [0.40, 0.44, 0.48, 0.52, 0.56, 0.60][(sl - 1) as usize];
    if let Some(idx) = me.skud_s2_skill_ref {
        let sk = &mut me.skills[idx];
        let refund_sec = sk.cooldown * refund_pct;
        sk.ready = (t + 0.5).max(sk.ready - refund_sec);
    }
    me.s.skud_s2_hits += 1.0;
    me.skud_s2_refunds.push(json!({"t": py_round(t, 2), "skill_level": sl, "refund_pct": refund_pct}));
}
