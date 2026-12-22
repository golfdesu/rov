//! Macro calls of the game plan: early objectives and lanes, then mid and late game
//!.

use super::facts::{HeroFacts, HeroMacroProfile, MACRO_CORE, TABLES};
use super::text::text;
use super::types::{GamePlanLane, GamePlanMacroCall};
use crate::pyfloat::py_sum;
use indexmap::IndexMap;
use serde_json::Value;

fn status(margin: f64, threshold: f64) -> &'static str {
    if margin >= threshold {
        "advantage"
    } else if margin <= -threshold {
        "caution"
    } else {
        "even"
    }
}

/// Python `rules.get(key, default)` interpolated into an f-string.
fn rule(rules: Option<&Value>, key: &str, default: &str) -> String {
    match rules.and_then(|r| r.get(key)) {
        Some(Value::String(s)) => s.clone(),
        Some(other) => other.to_string(),
        None => default.to_string(),
    }
}

fn pick(lang: usize, th: String, en: String) -> String {
    if lang == 1 { en } else { th }
}

type Calls = Vec<GamePlanMacroCall>;

fn push(calls: &mut Calls, kind: &str, st: &str, headline: String, detail: String, heroes: Vec<String>) {
    calls.push(GamePlanMacroCall { kind: kind.into(), status: st.into(), headline, detail, heroes });
}

pub fn build_early_macro(
    lanes: &[GamePlanLane],
    facts: &IndexMap<String, HeroFacts>,
    knowledge: &Value,
    lang: usize,
) -> Calls {
    let ally: IndexMap<&str, &str> =
        lanes.iter().filter_map(|r| r.ally.as_deref().map(|a| (r.lane.as_str(), a))).collect();
    let enemy: IndexMap<&str, &str> =
        lanes.iter().filter_map(|r| r.enemy.as_deref().map(|e| (r.lane.as_str(), e))).collect();
    let prof = |m: &IndexMap<&str, &str>| -> IndexMap<String, HeroMacroProfile> {
        m.iter().map(|(l, h)| (l.to_string(), facts[*h].macro_)).collect()
    };
    let (ap, ep) = (prof(&ally), prof(&enemy));
    let mut calls = Calls::new();
    let headline = |kind: &str| text("macro_headlines", &[kind], lang);
    let check = || text("macro_check_lanes", &[], lang);
    let detail = |kind: &str, st: &str| text("macro_details", &[kind, st], lang);
    let names = |m: &IndexMap<&str, &str>, ls: &[&str]| -> Vec<String> {
        ls.iter().filter_map(|l| m.get(l).map(|h| h.to_string())).collect()
    };

    let mid_heroes: Vec<String> = [&ally, &enemy].iter().filter_map(|t| t.get("Mid").map(|h| h.to_string())).collect();
    let mut mid_margin = 0.0;
    if [&ap, &ep].iter().all(|t| t.contains_key("Mid") && t.contains_key("Roam")) {
        mid_margin = ap["Mid"].waveclear_lv1 + 0.25 * ap["Roam"].waveclear_lv1
            - ep["Mid"].waveclear_lv1
            - 0.25 * ep["Roam"].waveclear_lv1;
        let st = status(mid_margin, 0.75);
        let (am, em) = (ally["Mid"], enemy["Mid"]);
        let mid_detail = match st {
            "advantage" => pick(
                lang,
                format!("{am} เคลียร์เวฟกลางเร็วกว่า {em} ใช้จังหวะนี้คุมแม่น้ำหรือเดินเติมเลนข้างก่อน"),
                format!("{am} clears mid faster than {em}. Use first move to control river or roam to a side lane."),
            ),
            "caution" => pick(
                lang,
                format!("{em} มีโอกาสเคลียร์กลางเดินก่อน {am} อย่าเดินเช็กพุ่มแม่น้ำคนเดียว"),
                format!("{em} can clear and move before {am}. Avoid face-checking river brush alone."),
            ),
            _ => detail("mid_prio", st),
        };
        push(&mut calls, "mid_prio", st, headline("mid_prio"), mid_detail, mid_heroes);
    } else {
        push(&mut calls, "mid_prio", "caution", headline("mid_prio"), check(), mid_heroes);
    }

    let core_heroes = names(&ally, &MACRO_CORE);
    let objective_heroes = names(&ally, &["Jungle", "Dragon_Lane", "Roam"]);
    if MACRO_CORE.iter().any(|l| !ap.contains_key(*l) || !ep.contains_key(*l)) {
        push(&mut calls, "river_control", "caution", headline("river_control"), check(), core_heroes.clone());
        push(&mut calls, "jungle_invade", "caution", headline("jungle_invade"), check(), core_heroes);
        push(&mut calls, "first_objective", "caution", headline("first_objective"), check(), objective_heroes);
        return calls;
    }
    let fight = |t: &IndexMap<String, HeroMacroProfile>| py_sum(MACRO_CORE.iter().map(|l| t[*l].skirmish_lv1_2)) / 3.0;
    let (ally_fight, enemy_fight) = (fight(&ap), fight(&ep));
    let river_margin = ally_fight - enemy_fight;
    let river_status = status(river_margin, 0.7);
    push(
        &mut calls,
        "river_control",
        river_status,
        headline("river_control"),
        detail("river_control", river_status),
        core_heroes.clone(),
    );

    let pressure = |t: &IndexMap<String, HeroMacroProfile>| {
        (2.0 * t["Jungle"].invade_power + t["Mid"].invade_power + t["Roam"].invade_power) / 4.0
    };
    let (ally_pressure, enemy_pressure) = (pressure(&ap), pressure(&ep));
    let ally_hold = 0.6 * ap["Jungle"].invade_power + 0.4 * ally_fight;
    let enemy_hold = 0.6 * ep["Jungle"].invade_power + 0.4 * enemy_fight;
    let (ally_invade, enemy_invade) = (ally_pressure - enemy_hold, enemy_pressure - ally_hold);
    let mut invade_status = "even";
    if ally_invade >= 0.8 && ally_invade - enemy_invade >= 0.5 && mid_margin >= -0.75 {
        invade_status = "advantage";
    } else if enemy_invade >= 0.8 && enemy_invade - ally_invade >= 0.5 && mid_margin <= 0.75 {
        invade_status = "caution";
    }
    let profiles = knowledge.get("hero_macro_profiles");
    let rules = knowledge.get("patch_rules");
    let obj_min = rule(rules, "first_objective_min", "2:00");
    let shield_min = rule(rules, "tower_shield_end_min", "4:00");
    let buff = |hero: &str| -> Option<String> {
        profiles.and_then(|p| p.get(hero)).and_then(|p| p.get("start_buff")).and_then(Value::as_str).map(String::from)
    };
    let (ally_buff, enemy_buff) = (buff(ally["Jungle"]), buff(enemy["Jungle"]));
    let (aj, ej) = (ally["Jungle"], enemy["Jungle"]);
    let invade_detail = match (invade_status, ally_buff.as_deref(), enemy_buff.as_deref()) {
        ("advantage", _, Some("blue")) => pick(
            lang,
            format!("{ej} พึ่งบัฟฟ้า หากเคลียร์กลางก่อนให้กดดันฝั่งบัฟฟ้าและเช็กตำแหน่งป่าตั้งแต่ต้นเกม"),
            format!("{ej} relies on Blue buff. If mid clears first, pressure their Blue side early."),
        ),
        ("advantage", _, Some("red")) => pick(
            lang,
            format!("{ej} เปิดบัฟแดงบ่อย หากเคลียร์กลางก่อนให้เช็กฝั่งแดงหรือเวดบัฟอีกฝั่งสวน"),
            format!("{ej} often starts Red. If mid clears first, contest their Red side or trade buffs."),
        ),
        ("caution", Some("blue"), _) => pick(
            lang,
            format!("{aj} พึ่งบัฟฟ้าและเสี่ยงโดน {ej} เวด ให้โรมกับเมจเช็กทางเข้าบัฟฟ้าก่อนเริ่มฟาร์ม"),
            format!(
                "{aj} needs Blue buff and faces invade pressure from {ej}. Have support and mid guard Blue entrances."
            ),
        ),
        ("caution", Some("red"), _) => pick(
            lang,
            format!("ระวัง {ej} เวดต้นเกม ให้โรมช่วยเช็กทางเข้าบัฟแดงของ {aj} และพร้อมสลับไปเอาบัฟฝั่งตรงข้าม"),
            format!(
                "Watch for an early invade from {ej}. Have support guard {aj}'s Red entrances and be ready to split the map."
            ),
        ),
        _ => detail("jungle_invade", invade_status),
    };
    push(&mut calls, "jungle_invade", invade_status, headline("jungle_invade"), invade_detail, core_heroes);

    if !ap.contains_key("Dragon_Lane") || !ep.contains_key("Dragon_Lane") {
        push(&mut calls, "first_objective", "caution", headline("first_objective"), check(), objective_heroes);
        return calls;
    }
    let burn = |t: &IndexMap<String, HeroMacroProfile>| {
        (2.0 * t["Jungle"].objective_burn + 2.0 * t["Dragon_Lane"].objective_burn + t["Mid"].objective_burn) / 5.0
    };
    let (ally_burn, enemy_burn) = (burn(&ap), burn(&ep));
    let lv4_power = knowledge.get("hero_lv4_power");
    let lv4 = |m: &IndexMap<&str, &str>| {
        py_sum([("Jungle", 0.35), ("Mid", 0.25), ("Dragon_Lane", 0.25), ("Roam", 0.15)].iter().map(|(ln, w)| {
            let hero = m.get(ln).copied().unwrap_or("");
            let v = lv4_power.and_then(|p| p.get(hero)).and_then(Value::as_f64).unwrap_or(5.0);
            v * w
        }))
    };
    let (ally_lv4, enemy_lv4) = (lv4(&ally), lv4(&enemy));
    let edges: IndexMap<&str, &str> = lanes.iter().map(|r| (r.lane.as_str(), r.edge.as_str())).collect();
    let side = |e: &str| match e {
        "strong" => 1,
        "weak" => -1,
        _ => 0,
    };
    let side_priority = side(edges["Dragon_Lane"]) + side(edges["DS_Lane"]);
    let mut objective_status = status(
        0.65 * river_margin
            + 0.55 * (ally_burn - enemy_burn)
            + 0.6 * f64::from(side_priority)
            + 0.25 * (ally_lv4 - enemy_lv4),
        0.65,
    );
    if river_status == "caution" {
        objective_status = "caution";
    } else if objective_status == "advantage" && edges["Dragon_Lane"] == "weak" && edges["DS_Lane"] != "strong" {
        objective_status = "even";
    }
    let mut objective_heroes = objective_heroes;
    let elandorr = "Eland'orr";
    let detail = if objective_status == "advantage" && edges["DS_Lane"] == "strong" && edges["Dragon_Lane"] != "strong"
    {
        objective_heroes = ["Jungle", "DS_Lane", "Roam"].iter().map(|l| ally[l].to_string()).collect();
        pick(
            lang,
            format!("เล่นรอบฝั่งออฟเลนที่ได้เปรียบ คุมทางเข้าดาร์กก่อนนาที {obj_min} แล้วค่อยเริ่มเมื่อเห็นป่าอีกฝั่ง"),
            format!(
                "Play around your stronger offlane. Set up near Dark Slayer before {obj_min} and start only when you see their jungler."
            ),
        )
    } else if objective_status == "advantage" {
        if ally["Dragon_Lane"] == elandorr {
            pick(
                lang,
                format!(
                    "ดันเวฟ Dragon ด้วย Eland'orr (หัวร้อน) เพื่อชิงจังหวะเบิร์นมังกรนาที {obj_min} ก่อน แล้วรอเร่งตีป้อมเมื่อเกราะป้อมหมด {shield_min}"
                ),
                format!(
                    "Push Dragon Lane with Eland'orr (Roar) to burst {obj_min} Dragon early, then press towers once armor drops at {shield_min}."
                ),
            )
        } else {
            pick(
                lang,
                format!(
                    "ดันเวฟข้างก่อนมังกรเกิดนาที {obj_min} แล้วคุมจังหวะเก็บออปเจกต์ต่อ เพื่อรอเร่งตีป้อมเมื่อเกราะป้อมหมดนาที {shield_min}"
                ),
                format!(
                    "Push side waves before {obj_min} Dragon to secure objective control, then press towers once armor drops at {shield_min}."
                ),
            )
        }
    } else if objective_status == "caution" {
        if enemy["Dragon_Lane"] == elandorr {
            pick(
                lang,
                format!(
                    "ระวัง Eland'orr (หัวร้อน) เทรดและเบิร์นมังกรนาที {obj_min} เร็ว ถ้าอีกฝั่งลงก่อนให้ดันเวฟหรือแลกออปเจกต์อีกฝั่ง แล้วค่อยกดดันป้อมช่วงเกราะป้อมหมด {shield_min}"
                ),
                format!(
                    "Watch Eland'orr's Roar trades and fast {obj_min} Dragon burn. If they start first, shove waves or trade cross-map, then pressure towers at {shield_min} armor drop."
                ),
            )
        } else {
            pick(
                lang,
                format!(
                    "ถ้าอีกฝั่งลงมังกรนาที {obj_min} ก่อน ให้ดันเวฟหรือแลกออปเจกต์อีกฝั่งแทนการฝืนแย่ง แล้วค่อยกดดันป้อมช่วงเกราะป้อมหมด {shield_min}"
                ),
                format!(
                    "If they start {obj_min} Dragon first, shove waves or trade cross-map instead of forcing a contest, then pressure towers at {shield_min} armor drop."
                ),
            )
        }
    } else if ally["Dragon_Lane"] == elandorr {
        pick(
            lang,
            format!("ใช้จังหวะ Eland'orr (หัวร้อน) ชิงเทรดเลน Dragon ก่อนนาที {obj_min} แล้วดึงป่ากับโรมมาคุมโซนเปิดมังกร"),
            format!(
                "Use Eland'orr's Roar trade window in Dragon Lane before {obj_min}, then bring jungle and support to secure the pit."
            ),
        )
    } else if enemy["Dragon_Lane"] == elandorr {
        pick(
            lang,
            format!("ระวัง Eland'orr (หัวร้อน) เทรดเลน Dragon ก่อนนาที {obj_min} ให้ป่ากับโรมเช็กฝั่งมังกรก่อนเริ่มออปเจกต์"),
            format!(
                "Watch Eland'orr's Roar trade window in Dragon Lane before {obj_min}; bring jungle and support toward Dragon before starting."
            ),
        )
    } else {
        pick(
            lang,
            format!("ดูว่าเลนไหนดันเวฟได้ก่อนนาที {obj_min} แล้วให้ป่ากับโรมเดินไปฝั่งนั้นก่อนเริ่มออปเจกต์"),
            format!(
                "Play toward the lane that pushes first around {obj_min}. Move jungle and support there before starting."
            ),
        )
    };
    push(&mut calls, "first_objective", objective_status, headline("first_objective"), detail, objective_heroes);
    calls
}

pub fn build_mid_late_macro(
    allies: &[String],
    enemies: &[String],
    lanes: &[GamePlanLane],
    facts: &IndexMap<String, HeroFacts>,
    margins: &[f64; 3],
    knowledge: &Value,
    lang: usize,
) -> Calls {
    let mut calls = Calls::new();
    let headline = |kind: &str| text("late_macro_headlines", &[kind], lang);
    let edges: IndexMap<&str, &str> = lanes.iter().map(|r| (r.lane.as_str(), r.edge.as_str())).collect();
    let ally_by: IndexMap<&str, &str> =
        lanes.iter().filter_map(|r| r.ally.as_deref().map(|a| (r.lane.as_str(), a))).collect();
    let enemy_by: IndexMap<&str, &str> =
        lanes.iter().filter_map(|r| r.enemy.as_deref().map(|e| (r.lane.as_str(), e))).collect();
    let in_set = |team: &[String], set: &std::collections::BTreeSet<String>| -> Vec<String> {
        let mut v: Vec<String> = team.iter().filter(|h| set.contains(*h)).cloned().collect();
        v.sort();
        v
    };
    let first = |v: &[String], k: usize| v[..k.min(v.len())].to_vec();

    let ally_split = in_set(allies, &TABLES.split_push_heroes);
    let enemy_split = in_set(enemies, &TABLES.split_push_heroes);
    let ds_edge = match edges.get("DS_Lane").copied().unwrap_or("even") {
        "strong" => 1.0,
        "weak" => -1.0,
        _ => 0.0,
    };
    let mut split_status = status((ally_split.len() as f64 - enemy_split.len() as f64) + 0.75 * ds_edge, 0.75);
    if (split_status == "advantage" && ally_split.is_empty()) || (split_status == "caution" && enemy_split.is_empty()) {
        split_status = "even";
    }
    if !(split_status == "even" && ally_split.is_empty() && enemy_split.is_empty()) {
        let (split_detail, split_heroes) = match split_status {
            "advantage" => {
                let h = first(&ally_split, 3);
                let names = h.join(", ");
                (
                    pick(
                        lang,
                        format!("ให้ {names} ดันครีปเลนข้างสุดทางแล้วดึงตัวกันมา ก่อนเดินอ้อมเข้าไฟต์ 5v4 หรือตีป้อมอีกฝั่ง"),
                        format!(
                            "Have {names} push a side wave deep to draw a defender, then flank for a 5v4 or pressure an opposite tower."
                        ),
                    ),
                    h,
                )
            }
            "caution" => {
                let h = first(&enemy_split, 3);
                let names = h.join(", ");
                (
                    pick(
                        lang,
                        format!("ระวัง {names} แยกดันแรง อย่าเสียเวลาไฟต์ยืดเยื้อ คุมเวฟข้างไว้ก่อนเกิดออปเจกต์ใหญ่"),
                        format!(
                            "Watch {names}'s split threat. Keep side waves caught before objectives and avoid stalled fights."
                        ),
                    ),
                    h,
                )
            }
            _ => {
                let mut heroes = first(&ally_split, 2);
                if heroes.is_empty() {
                    heroes = ally_by.get("DS_Lane").map(|h| vec![h.to_string()]).unwrap_or_default();
                }
                (
                    pick(
                        lang,
                        "ดันครีปเลนข้างให้ข้ามกลางแม่น้ำก่อนรวมทีม อย่าเปิดไฟต์ขณะที่ป้อมข้างโดนดันติดตัว".into(),
                        "Push side waves past river before grouping; avoid fighting while enemy waves crash your side towers."
                            .into(),
                    ),
                    heroes,
                )
            }
        };
        push(&mut calls, "split_push", split_status, headline("split_push"), split_detail, split_heroes);
    }

    let team_burn = |by: &IndexMap<&str, &str>, roster: &[String]| -> f64 {
        if ["Jungle", "Dragon_Lane", "Mid"].iter().all(|l| by.contains_key(l)) {
            (2.0 * facts[by["Jungle"]].macro_.objective_burn
                + 2.0 * facts[by["Dragon_Lane"]].macro_.objective_burn
                + facts[by["Mid"]].macro_.objective_burn)
                / 5.0
        } else {
            py_sum(roster.iter().map(|h| facts[h].macro_.objective_burn)) / roster.len().max(1) as f64
        }
    };
    let ally_burn = team_burn(&ally_by, allies);
    let enemy_burn = team_burn(&enemy_by, enemies);
    let mid_late_tempo = (margins[1] + margins[2]) / 2.0;
    let obj_status = status(0.6 * (ally_burn - enemy_burn) + 0.35 * mid_late_tempo, 0.65);
    let mut obj_heroes: Vec<String> =
        ["Jungle", "Dragon_Lane", "Roam"].iter().filter_map(|l| ally_by.get(l).map(|h| h.to_string())).collect();
    if obj_heroes.is_empty() {
        let mut s = allies.to_vec();
        s.sort();
        obj_heroes = first(&s, 3);
    }
    let rules = knowledge.get("patch_rules");
    let inf_min = rule(rules, "infinite_slayer_min", "8:00");
    let god_min = rule(rules, "god_slayer_min", "15:00");
    let obj_detail = match obj_status {
        "advantage" => pick(
            lang,
            format!(
                "มีดาเมจเบิร์นและคุมพื้นที่ช่วง {inf_min} (Infinite Slayer) ถึง {god_min} (God Slayer) ดันกลางกับข้างแล้วคุมพุ่มรอบดาร์กเพื่อซุ่มเปิดหรือเร่งปิด"
            ),
            format!(
                "You win {inf_min} Infinite Slayer / {god_min} God Slayer burn and setup. Shove mid and a side lane, hold pit vision, and ambush or melt it."
            ),
        ),
        "caution" => pick(
            lang,
            format!(
                "อีกฝั่งปิดดาร์กช่วง {inf_min}/{god_min} ได้เร็วและสู้หน้าหลุมได้เปรียบ เช็กพุ่มจากระยะไกลหรือดันแลกป้อมอีกฝั่งแทนการฝืนแย่ง 50/50"
            ),
            format!(
                "They melt {inf_min}/{god_min} Slayer faster. Scout safely from range or trade cross-map towers instead of forcing a 50/50 pit fight."
            ),
        ),
        _ => pick(
            lang,
            format!(
                "ดันเวฟให้สูงก่อนรอบ {inf_min} (Infinite Slayer) และ {god_min} (God Slayer) เก็บสกิลใหญ่กับ Punish ไว้จังหวะปิดออปเจกต์"
            ),
            format!(
                "Shove waves before {inf_min} Infinite Slayer and {god_min} God Slayer, and save key ultimates plus Punish to secure the pit."
            ),
        ),
    };
    push(&mut calls, "objective_setup", obj_status, headline("objective_setup"), obj_detail, obj_heroes);

    let ally_global = in_set(allies, &TABLES.global_pressure_heroes);
    let enemy_global = in_set(enemies, &TABLES.global_pressure_heroes);
    let global_status = status(ally_global.len() as f64 - enemy_global.len() as f64, 1.0);
    if !(global_status == "even" && ally_global.is_empty() && enemy_global.is_empty()) {
        let (global_detail, global_heroes) = match global_status {
            "advantage" => {
                let h = first(&ally_global, 3);
                let names = h.join(", ");
                let d = if ally_global.iter().any(|x| x == "Rouie") {
                    pick(
                        lang,
                        "ใช้คอมโบวาร์ปของ Rouie กดดัน 2 เลนสลับกัน เติมเลือดกลับบ่อแล้ววนเข้าไฟต์ต่อได้ทันที".into(),
                        "Use Rouie's portals to pressure two lanes, reset to base, and immediately rejoin fights at full HP."
                            .into(),
                    )
                } else if ally_global.iter().any(|x| TABLES.global_join_heroes.contains(x)) {
                    pick(
                        lang,
                        format!("เล่นแผน 1-4 ให้ {names} ดันเลนไกลสุด แล้ววาร์ป/พุ่งเติมเมื่อเริ่มเปิดไฟต์อีกฝั่ง"),
                        format!(
                            "Run a 1-4 split with {names} on the far lane, then collapse into fights when a skirmish starts."
                        ),
                    )
                } else {
                    pick(
                        lang,
                        format!("{names} เคลื่อนที่ข้ามเลนเร็วกว่าอีกฝั่ง กดดันเวฟข้างแล้วรีบมารวมตีไฟต์คนเยอะกว่า"),
                        format!(
                            "{names} rotate faster cross-map. Shove side waves and collapse first to force outnumbered fights."
                        ),
                    )
                };
                (d, h)
            }
            "caution" => {
                let h = first(&enemy_global, 3);
                let names = h.join(", ");
                (
                    pick(
                        lang,
                        format!("ระวัง {names} เติมไฟต์ข้ามแมปเร็ว อย่าดันเดี่ยวล้ำหน้าเมื่อไม่เห็นตำแหน่งบนแมป"),
                        format!(
                            "Watch {names}'s fast cross-map join. Avoid overextending solo in side lanes without tracking them."
                        ),
                    ),
                    h,
                )
            }
            _ => {
                let mut heroes: Vec<String> =
                    first(&ally_global, 2).into_iter().chain(first(&enemy_global, 2)).collect();
                heroes.truncate(3);
                (
                    pick(
                        lang,
                        "ทั้งสองฝั่งมีตัวเติมไฟต์ข้ามแมป เคลียร์เวฟกลางก่อนเดินเติมเลนข้างเพื่อไม่ให้เสียป้อมกลาง".into(),
                        "Both sides have cross-map mobility. Clear mid wave before rotating so you arrive without conceding mid tower."
                            .into(),
                    ),
                    heroes,
                )
            }
        };
        push(&mut calls, "global_pressure", global_status, headline("global_pressure"), global_detail, global_heroes);
    }
    calls
}
