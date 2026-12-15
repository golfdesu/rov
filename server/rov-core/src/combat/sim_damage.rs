//! Duel simulator: damage dealt, damage taken and the heals and shields damage triggers
//! (port of `src/backend/combat_sim_damage.py`).

use super::data::{DUEL_DT, lerp, pick_effect_val, vf};
use super::side::{HeroHot, Hot, Side, add_shield, apply_heal, calc_live_damage, current_ba_raw};
use super::skill_mechanics::Effect;
use crate::pyfloat::py_round;
use serde_json::Value;

/// Keyword flags of `_emit_damage`.
#[derive(Clone, Copy, Default)]
pub struct Hit {
    pub is_skill: bool,
    pub is_attack: bool,
    pub is_proc: bool,
    pub precalculated: Option<f64>,
    pub is_reflect: bool,
}

impl Hit {
    pub const PROC: Hit =
        Hit { is_skill: false, is_attack: false, is_proc: true, precalculated: None, is_reflect: false };
    pub const SKILL: Hit =
        Hit { is_skill: true, is_attack: false, is_proc: false, precalculated: None, is_reflect: false };
    pub const ATTACK: Hit =
        Hit { is_skill: false, is_attack: true, is_proc: false, precalculated: None, is_reflect: false };
    pub const REFLECT: Hit =
        Hit { is_skill: false, is_attack: false, is_proc: false, precalculated: None, is_reflect: true };
}

/// `_emit_damage`: returns whether damage landed.
pub fn emit_damage(a: &mut Side, d: &mut Side, name: &str, raw: f64, dtype: &str, t: f64, hit: Hit) -> bool {
    if a.reviving() || (a.n("stasis_until") > t && (hit.is_attack || hit.is_skill)) {
        return false;
    }
    if d.reviving() || d.n("invuln_until") > t {
        return false;
    }
    if dtype == "physical" && d.n("phys_immune_until") > t {
        return false;
    }
    let dmg = hit.precalculated.unwrap_or_else(|| calc_live_damage(a, d, raw, dtype, t));
    if dmg <= 0.0 {
        return false;
    }
    a.dealt += dmg;
    let cur = a.breakdown.get(name).copied().unwrap_or(0.0);
    a.breakdown.insert(name.to_string(), cur + dmg);

    if a.hero == "Max" || ["Curse of Death", "Soul Scroll", "Mantle of Ra"].iter().any(|it| a.has_item(it)) {
        d.set("anti_heal_until", d.n("anti_heal_until").max(t + 3.0));
    }
    if hit.is_attack {
        let mut ls = a.steal_physical;
        if a.n("hercules_ls_until") > t {
            ls += 0.20;
        }
        if a.n("bow_ls_until") > t {
            ls += 0.60;
        }
        if a.n("errol_until") > t {
            ls += 0.05 * a.n("errol_stacks");
        }
        if a.n("hero_ls_until") > t {
            ls += a.n("hero_ls_pct") / 100.0;
        }
        apply_heal(a, dmg * ls, t);
    } else if hit.is_skill && dtype == "magic" && !hit.is_proc {
        let mut mls = a.steal_magic;
        if a.n("sacred_prot_ls_until") > t {
            mls += 0.20;
        }
        apply_heal(a, dmg * mls, t);
    }
    if hit.is_attack && !hit.is_reflect && d.f("omen_s2_reflect_ready") && d.n("hero_dr_until") > t {
        d.set_f("omen_s2_reflect_ready", false);
        let ref_raw = current_ba_raw(a, t, true);
        emit_damage(d, a, "Untouchable (Reflect)", ref_raw, "physical", t, Hit::REFLECT);
    }
    take_damage(d, a, dmg, dtype, t, hit.is_reflect, hit.is_proc);
    true
}

fn ready(side: &Side, key: &str, t: f64) -> bool {
    t + 1e-9 >= side.n(key)
}

/// `_take_damage`.
pub fn take_damage(d: &mut Side, a: &mut Side, dmg: f64, dtype: &str, t: f64, is_reflect: bool, is_proc: bool) {
    if dmg <= 0.0 || d.reviving() || d.n("invuln_until") > t {
        return;
    }
    if d.enable_actives && !is_reflect {
        if d.has_item("Mail of Pain") && ready(d, "counter_stab_ready", t) {
            d.set("counter_stab_ready", t + 75.0);
            d.set("counter_stab_until", t + 3.0);
        }
        if d.has_item("The Diminisher") && ready(d, "diminisher_sturdy_ready", t) && d.hp < 0.65 * d.max_hp {
            d.set("diminisher_sturdy_ready", t + 90.0);
            d.set("sturdy_until", t + 2.0);
        }
    }
    d.shields.retain(|sh| sh.expires_at > t && sh.amount > 0.0);
    let mut remaining = dmg;
    let kinds: &[&str] = if dtype == "magic" { &["magic", "all"] } else { &["all"] };
    for kind in kinds {
        for sh in d.shields.iter_mut() {
            if sh.kind == *kind && remaining > 0.0 {
                let absorbed = sh.amount.min(remaining);
                sh.amount -= absorbed;
                remaining -= absorbed;
            }
        }
    }
    if remaining > 0.0 {
        if d.hero == "Dirak" && d.n("dirak_mana") > 0.0 && d.hp - remaining <= 0.0 {
            if d.hp <= 1.0 {
                let cap = d.n("dirak_mana") * 1.5;
                let blocked = remaining.min(cap);
                d.add("dirak_mana", -(blocked / 1.5));
                remaining -= blocked;
                if remaining <= 0.0 {
                    d.dmg_history.push((t, blocked));
                }
            } else {
                let overflow = remaining - 0.0f64.max(d.hp);
                let cap = d.n("dirak_mana") * 1.5;
                let blocked = overflow.min(cap);
                d.add("dirak_mana", -(blocked / 1.5));
                remaining -= blocked;
                if blocked >= overflow - 1e-6 {
                    d.hp = 1.0;
                    d.dmg_history.push((t, remaining));
                    remaining = 0.0;
                }
            }
        }
        if remaining > 0.0 {
            d.hp -= remaining;
            d.dmg_history.push((t, remaining));
        }
    }

    d.dmg_history.retain(|(ts, _)| t - ts <= 3.0);
    if d.has_ench("Sacred Protection") && ready(d, "sacred_prot_ready", t) {
        let total = crate::pyfloat::py_sum(d.dmg_history.iter().map(|(_, amt)| *amt));
        if total > 0.30 * d.max_hp {
            d.set("sacred_prot_ready", t + 30.0);
            d.set("sacred_prot_ls_until", t + 6.0);
            let amt = lerp(400.0, 820.0, d.level);
            add_shield(d, amt, t + 6.0, "all");
        }
    }

    let hp_ratio = if d.max_hp > 0.0 { d.hp / d.max_hp } else { 0.0 };
    let lvl = d.level;
    if d.has_item("Hercules's Madness") && ready(d, "hercules_ready", t) && 0.0 < hp_ratio && hp_ratio < 0.40 {
        d.set("hercules_ready", t + 60.0);
        d.set("hercules_ls_until", t + 8.0);
        add_shield(d, 800.0 + lvl as f64 * 80.0, t + 8.0, "all");
    }
    if d.has_item("Uriel's Brand") && ready(d, "uriel_ready", t) && 0.0 < hp_ratio && hp_ratio < 0.40 {
        d.set("uriel_ready", t + 75.0);
        add_shield(d, lerp(600.0, 2000.0, lvl), t + 5.0, "magic");
    }
    if d.has_item("Carano's Pledge") && ready(d, "carano_ready", t) && 0.0 < hp_ratio && hp_ratio < 0.30 {
        d.set("carano_ready", t + 75.0);
        let amt = lerp(510.0, 1000.0, lvl) + d.rs("ability_power") + 0.08 * d.bonus_hp;
        add_shield(d, amt, t + 4.0, "all");
    }
    if d.has_item("The Beast") && ready(d, "beast_ready", t) && 0.0 < hp_ratio && hp_ratio < 0.30 {
        d.set("beast_ready", t + 20.0);
        let heal_total = lerp(400.0, 610.0, lvl);
        d.hots.push(Hot { per_dt: heal_total / (5.0 / DUEL_DT), until: t + 5.0 });
    }

    if d.enable_actives && d.hp > 0.0 {
        if d.has_item("Rock Shield") && ready(d, "rock_shield_ready", t) && hp_ratio < 0.60 {
            d.set("rock_shield_ready", t + 60.0);
            d.set("rock_shield_ad_until", t + 3.0);
            let amt = 0.30 * d.max_hp + 0.10 * 0.0f64.max(d.max_hp - d.hp);
            add_shield(d, amt, t + 3.0, "all");
        }
        if ["Wildfire - Barrier", "Mother Earth - Barrier"].iter().any(|it| d.has_item(it))
            && ready(d, "barrier_ready", t)
            && hp_ratio < 0.70
        {
            d.set("barrier_ready", t + 60.0);
            add_shield(d, lerp(680.0, 1800.0, lvl), t + 3.0, "all");
        }
        if ["Wildfire - Rejuvenate", "Mother Earth - Rejuvenate", "Aquaflame - Rejuvenate"]
            .iter()
            .any(|it| d.has_item(it))
            && ready(d, "rejuv_ready", t)
            && hp_ratio < 0.75
        {
            d.set("rejuv_ready", t + 50.0);
            let heal_total = 0.20 * (lerp(500.0, 1000.0, lvl) + 0.20 * d.max_hp);
            d.hots.push(Hot { per_dt: heal_total / (5.0 / DUEL_DT), until: t + 5.0 });
        }
        if d.has_item("Bow of Slaughter") && d.is_ranged && ready(d, "bow_ready", t) && hp_ratio < 0.75 {
            d.set("bow_ready", t + 60.0);
            d.set("bow_ls_until", t + 3.0);
        }
        if d.has_item("Arctic Orb") && ready(d, "arctic_ready", t) && hp_ratio < 0.35 {
            d.set("arctic_ready", t + 75.0);
            for k in ["invuln_until", "stasis_until", "silence_until"] {
                d.set(k, d.n(k).max(t + 2.0));
            }
            d.set_o("arctic_shield_at", Some(py_round(t + 2.0, 4)));
        }
    }

    if !is_reflect && d.hp > 0.0 {
        if d.hero == "Mina" && !is_proc && ready(d, "mina_spin_ready", t) {
            d.add("mina_stacks", 1.0);
            d.set("mina_until", t + 5.0);
            if d.n("mina_stacks") >= 10.0 {
                d.add("mina_stacks", -10.0);
                d.set("mina_spin_ready", t + 2.5);
                let spin_raw = 350.0 + 0.60 * d.rs("attack_damage") + 0.09 * d.max_hp;
                emit_damage(d, a, "Sweet Revenge (True Spin)", spin_raw, "true", t, Hit::REFLECT);
                let heal = 140.0 + 0.08 * 0.0f64.max(d.max_hp - d.hp);
                apply_heal(d, heal, t);
            }
        }
        if d.hero == "Arduin" && d.hp < 0.5 * d.max_hp && ready(d, "arduin_bloodlust_ready", t) {
            d.set("arduin_bloodlust_ready", t + 25.0);
            d.set("arduin_bloodlust_until", t + 8.0);
        }
        if d.hero == "Thane" && 0.0 < d.hp && d.hp < 0.30 * d.max_hp && ready(d, "thane_passive_ready", t) {
            d.set("thane_passive_ready", t + 75.0);
            let cur_dr = if d.n("hero_dr_until") > t { d.n("hero_dr_pct") } else { 0.0 };
            d.set("hero_dr_pct", cur_dr.max(40.0));
            d.set("hero_dr_until", d.n("hero_dr_until").max(t + 4.0));
            let heal_total = 0.24 * d.max_hp;
            d.hots.push(Hot { per_dt: heal_total / (4.0 / DUEL_DT), until: t + 4.0 });
        }
    }

    if !is_reflect {
        if d.has_item("Mail of Pain") {
            let mut pct = if d.n("counter_stab_until") > t { 0.25 } else { 0.05 };
            if a.is_ranged {
                pct *= 0.50;
            }
            let amt = dmg * pct;
            let hit = Hit { precalculated: Some(amt), ..Hit::REFLECT };
            emit_damage(d, a, "Mail of Pain (Reflect)", amt, "true", t, hit);
        }
        if d.has_item("Shield of the Lost") {
            a.set("sentinel_until", a.n("sentinel_until").max(t + 2.0));
        }
        if d.has_item("Odin's Will") {
            d.set("odin_stacks", 5.0f64.min(d.n("odin_stacks") + 1.0));
        }
        if d.has_item("Gaia's Standard") && ready(d, "gaia_ready", t) {
            d.set("gaia_ready", t + 10.0);
            d.hots.push(Hot { per_dt: (0.04 * d.max_hp) / (2.0 / DUEL_DT), until: t + 2.0 });
        }
        for i in 0..d.procs.len() {
            if d.procs[i].trigger != "damage_taken" {
                continue;
            }
            let is_exp_shield = d.procs[i].canonical_name.as_deref() == Some("Explosive Shield");
            if is_exp_shield && t + 1e-9 < d.n("exp_shield_icd_until") {
                continue;
            }
            if is_exp_shield {
                d.set("exp_shield_icd_until", t + 1.0);
            }
            d.procs[i].hits += 1.0;
            let p = &d.procs[i];
            if t + 1e-9 >= p.ready && p.hits >= p.hits_needed {
                let p = &mut d.procs[i];
                p.ready = t + p.cooldown;
                p.hits -= p.hits_needed;
                let (name, damage, dtype2, heal) = (p.name.clone(), p.damage, p.damage_type.clone(), p.heal.clone());
                if damage > 0.0 {
                    let hit = Hit { precalculated: Some(damage), ..Hit::REFLECT };
                    emit_damage(d, a, &name, damage, &dtype2, t, hit);
                }
                if is_exp_shield {
                    let amt = 0.07 * d.max_hp;
                    apply_heal(d, amt, t);
                } else {
                    apply_effect_heal_and_shield(d, &heal, t, 1);
                }
            }
        }
    }

    if d.hp <= 0.0 {
        if d.has_item("Death Sickle") && ready(d, "death_sickle_ready", t) {
            d.set("death_sickle_ready", t + 120.0);
            d.hp = 1.0;
            d.set("invuln_until", d.n("invuln_until").max(t + 0.75));
            d.set("death_sickle_as_until", d.n("death_sickle_as_until").max(t + 0.75));
        } else if d.has_item("Blade of Eternity") && !d.f("boE_used") {
            d.set_f("boE_used", true);
            d.hp = 0.0;
            d.set_o("revive_pending_until", Some(py_round(t + 2.0, 4)));
        }
    }
}

fn pv(eff: &Effect, k: &str, sl: i64) -> f64 {
    eff.get(k).map_or(0.0, |v| pick_effect_val(v, sl))
}

fn fv(eff: &Effect, k: &str) -> f64 {
    eff.get(k).map_or(0.0, vf)
}

/// `_apply_effect_heal_and_shield`: instant heals, HoTs and shields from a skill/passive effect dict.
pub fn apply_effect_heal_and_shield(me: &mut Side, eff: &Effect, t: f64, sl: i64) {
    let ad = me.rs("attack_damage");
    let bad = me.rs("bonus_attack_damage");
    let ap = me.rs("ability_power");
    let lost_hp = 0.0f64.max(me.max_hp - me.hp);
    let has = |k: &str| eff.contains_key(k);

    let mut heal = 0.0;
    if has("heal_base") {
        heal += pv(eff, "heal_base", sl);
    }
    if has("heal_ad") {
        heal += fv(eff, "heal_ad") * ad;
    }
    if has("heal_bonus_ad") {
        heal += fv(eff, "heal_bonus_ad") * bad;
    }
    if has("heal_ap") {
        heal += fv(eff, "heal_ap") * ap;
    }
    if has("heal_bonus_hp_pct") {
        heal += pv(eff, "heal_bonus_hp_pct", sl) / 100.0 * me.bonus_hp;
    }
    if has("heal_lost_hp_pct") {
        heal += pv(eff, "heal_lost_hp_pct", sl) / 100.0 * lost_hp;
    }
    if has("heal_max_hp_pct") {
        heal += pv(eff, "heal_max_hp_pct", sl) / 100.0 * me.max_hp;
    }
    if has("heal_max_hp_per_100_bad") {
        heal += (pv(eff, "heal_max_hp_per_100_bad", sl) / 100.0) * (bad / 100.0) * me.max_hp;
    }
    if heal > 0.0 {
        apply_heal(me, heal, t);
    }

    let dur = eff.get("duration").map_or(3.0, |v| pick_effect_val(v, sl));
    let mut hot_per_dt = 0.0;
    if has("hot_base_sec") {
        hot_per_dt += pv(eff, "hot_base_sec", sl) * DUEL_DT;
    }
    if has("hot_bonus_ad_sec") {
        hot_per_dt += fv(eff, "hot_bonus_ad_sec") * bad * DUEL_DT;
    }
    if has("hot_ap_sec") {
        hot_per_dt += fv(eff, "hot_ap_sec") * ap * DUEL_DT;
    }
    if has("hot_max_hp_pct_sec") {
        hot_per_dt += (pv(eff, "hot_max_hp_pct_sec", sl) / 100.0 * me.max_hp) * DUEL_DT;
    }
    let lost_pct_dt = (eff.get("hot_lost_hp_pct_sec").map_or(0.0, vf) / 100.0) * DUEL_DT;
    if hot_per_dt > 0.0 || lost_pct_dt > 0.0 {
        me.hero_hots.push(HeroHot { per_dt: hot_per_dt, lost_hp_pct_per_dt: lost_pct_dt, until: t + dur });
    }

    let mut shield = 0.0;
    if has("shield_base") {
        shield += pv(eff, "shield_base", sl);
    }
    if has("shield_ad") {
        shield += fv(eff, "shield_ad") * ad;
    }
    if has("shield_bonus_ad") {
        shield += fv(eff, "shield_bonus_ad") * bad;
    }
    if has("shield_ap") {
        shield += fv(eff, "shield_ap") * ap;
    }
    if has("shield_bonus_hp_pct") {
        shield += fv(eff, "shield_bonus_hp_pct") / 100.0 * me.bonus_hp;
    }
    if has("shield_own_hp_pct") {
        shield += pv(eff, "shield_own_hp_pct", sl) / 100.0 * me.max_hp;
    }
    if has("shield_max_hp_pct") {
        shield += pv(eff, "shield_max_hp_pct", sl) / 100.0 * me.max_hp;
    }
    if shield > 0.0 {
        add_shield(me, shield, t + dur, "all");
    }
}

/// `Value` of an integer-valued state (stack counters print as Python ints).
pub fn int_json(v: f64) -> Value {
    Value::from(v as i64)
}
