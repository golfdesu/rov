//! Arcana recommendation for a lane matchup (port of `src/backend/combat_runes.py`).

use super::build::Build;
use super::data::{MAX_LEVEL, TABLES, VALID_LANES};
use super::engine::{CombatEngine, HeroMeta, py_repr_list};
use crate::pyfloat::{py_repr, py_round};
use anyhow::{Result, bail};
use indexmap::IndexMap;
use serde_json::{Value, json};

type Runes = IndexMap<String, i64>;

fn runes(list: &[(&str, i64)]) -> Runes {
    list.iter().map(|(k, v)| (k.to_string(), *v)).collect()
}

fn standard_rune(meta: &HeroMeta) -> (&'static str, Runes) {
    let role = meta.primary_role.as_deref().unwrap_or("");
    if role == "Carry" {
        return ("Rampage Crit (มาตรฐานแครี่)", runes(&[("Rampage", 10), ("Spirit", 10), ("Dragon's Claw", 10)]));
    }
    if matches!(role, "Tank" | "Support") {
        return (
            "Bulky Frontline (มาตรฐานแทงค์/ซัพพอร์ต)",
            runes(&[("Golden Body", 10), ("Colossus", 10), ("Prowess", 10)]),
        );
    }
    if role == "Mage" || meta.damage_type == "Magic" {
        return ("Magic Pierce 88 (มาตรฐานเมจ)", runes(&[("Desolate", 10), ("Spirit", 10), ("Stain", 10)]));
    }
    ("Armor Pierce 100 (มาตรฐานไฟต์เตอร์/แอสซาซิน)", runes(&[("Onslaught", 10), ("Spirit", 10), ("Dragon's Claw", 10)]))
}

struct Outcome {
    winner: String,
    my_rem: f64,
    my_pct: Value,
    en_rem: f64,
}

struct Preset {
    name: String,
    runes: Runes,
    reason: String,
    out: Outcome,
    score: f64,
}

impl CombatEngine {
    fn rune_duel(&self, hero: &str, level: i64, r: &Runes, enemy: &Build) -> Result<Outcome> {
        let mut mine = Build::new(hero, level);
        mine.arcana = r.clone();
        let mut en = enemy.clone();
        let res = self.duel(&mut mine, &mut en, false, None)?;
        let sim = &res["simulation"];
        Ok(Outcome {
            winner: sim["winner"].as_str().unwrap_or_default().to_string(),
            my_rem: sim["a"]["remaining_hp"].as_f64().unwrap_or(0.0),
            my_pct: sim["a"]["remaining_hp_pct"].clone(),
            en_rem: sim["b"]["remaining_hp"].as_f64().unwrap_or(0.0),
        })
    }

    /// Best 30-slot Tier 3 arcana against `enemy_hero` in lane, by early-game duel results.
    pub fn recommend_matchup_runes(&self, my_hero: &str, enemy_hero: &str, lane: &str, level: i64) -> Result<Value> {
        if !VALID_LANES.contains(&lane) {
            let listed = py_repr_list(&VALID_LANES);
            bail!("Unknown lane: {lane}. Expected one of ({})", &listed[1..listed.len() - 1]);
        }
        let alias = |h: &str| TABLES.hero_aliases.get(h).cloned().unwrap_or_else(|| h.to_string());
        let (my_h, enemy_h) = (alias(my_hero), alias(enemy_hero));
        let Some(my_meta) = self.hero_meta.get(&my_h) else { bail!("Unknown hero: {my_hero}") };
        let Some(enemy_meta) = self.hero_meta.get(&enemy_h) else { bail!("Unknown hero: {enemy_hero}") };
        if !(1..=MAX_LEVEL).contains(&level) {
            bail!("Level must be 1-{MAX_LEVEL}");
        }
        let my_role = my_meta.primary_role.as_deref().unwrap_or("");
        let enemy_role = enemy_meta.primary_role.as_deref().unwrap_or("");
        let (std_my_name, std_my_runes) = standard_rune(my_meta);
        let (_, std_enemy_runes) = standard_rune(enemy_meta);

        let mut cands: Vec<(&str, Runes, &str)> = Vec::new();
        let my_is_magic =
            my_role == "Mage" || (my_meta.damage_type == "Magic" && !matches!(my_role, "Tank" | "Support"));
        let has_true = enemy_meta.has_true_damage
            || ["Florentino", "Airi", "Riktor", "Hayate", "Maloch", "Lauriel", "Thorne", "Allain"]
                .contains(&enemy_h.as_str());
        if has_true {
            if matches!(my_role, "Fighter" | "Tank" | "Support") || (my_role == "Assassin" && !my_is_magic) {
                cands.push((
                    "Anti-True Damage Bulk (เลือดต้านทรูดาเมจ)",
                    runes(&[("Golden Body", 10), ("Colossus", 10), ("Prowess", 10)]),
                    "ศัตรูมีทรูดาเมจทะลุเกราะ 100% การเสริม Max HP (+1,462 HP) ช่วยให้รอดพ้นคอมโบชุดแรกแล้วเทรดสวนกลับชนะ",
                ));
            } else if my_role == "Carry" {
                cands.push((
                    "Sustain & Spacing (ดูดเลือดเว้นระยะ)",
                    runes(&[("Awake", 10), ("Essence Reaver", 6), ("Spirit", 4), ("Dragon's Claw", 10)]),
                    "เสริมดูดเลือด 9.6% และความเร็วโจมตีเพื่อยิงตอดและรีเจนเลือด ป้องกันการโดนเข้าประชิด",
                ));
            } else if my_is_magic {
                cands.push((
                    "Max HP Kite (เสริมเลือดเว้นระยะ)",
                    runes(&[("Desolate", 10), ("Colossus", 10), ("Stain", 10)]),
                    "เสริมเลือด +750 HP ป้องกันการโดนล้วงเบิร์สต์ในจังหวะเดียว",
                ));
            }
        }
        let magic_heroes = [
            "Marja",
            "Mganga",
            "Zata",
            "Liliana",
            "Tulen",
            "Krixi",
            "Iggy",
            "Yue",
            "Veera",
            "Diao Chan",
            "Paine",
            "Keera",
            "Sephera",
        ];
        let is_enemy_magic = enemy_meta.primary_role.as_deref() == Some("Mage")
            || enemy_meta.damage_type == "Magic"
            || magic_heroes.contains(&enemy_h.as_str());
        if is_enemy_magic {
            if matches!(my_role, "Fighter" | "Tank" | "Support") {
                cands.push((
                    "Anti-Magic Bulwark (ต้านทานเวทยืนเลน)",
                    runes(&[("Golden Body", 10), ("Protect", 10), ("Authority", 10)]),
                    "ศัตรูเน้นการตอดดาเมจเวท เสริมเกราะเวท (+90) และเลือด (+787) ลดทอนดาเมจเวทลงกว่า 25%",
                ));
            } else if my_is_magic {
                cands.push((
                    "Magic Life Steal Sustain (ดูดเลือดเวทชิงจังหวะ)",
                    runes(&[("Desolate", 10), ("Pray", 10), ("Stain", 10)]),
                    "เพิ่มดูดเลือดเวท 16% ทำให้ยืนเทรดแลกสกิลในเลนกลางได้ต่อเนื่องโดยไม่ต้องกลับบ้าน",
                ));
            } else if my_role == "Carry" {
                cands.push((
                    "Magic Guard Carry (กันเวท & ดูดเลือด)",
                    runes(&[("Rampage", 10), ("Feast", 10), ("Dragon's Claw", 10)]),
                    "เพิ่มเกราะเวท +41 และดูดเลือด +10% ต้านทานเวทตอดช่วงต้นเกม",
                ));
            }
        }
        let burst_heroes = ["Biron", "Qi", "Kriknak", "Nakroth", "Ryoma", "Kaine", "Skud", "Wukong", "Zuka", "Aoi"];
        let is_enemy_phys_burst =
            (matches!(enemy_role, "Assassin" | "Fighter") && enemy_meta.damage_type != "Magic" && !has_true)
                || burst_heroes.contains(&enemy_h.as_str());
        if is_enemy_phys_burst {
            if matches!(my_role, "Fighter" | "Tank") {
                cands.push((
                    "Anti-Burst Fortification (เสริมเกราะและฟื้นฟู)",
                    runes(&[("Golden Body", 10), ("Protect", 10), ("Dragon's Claw", 10)]),
                    "ศัตรูมีเบิร์สต์กายภาพรุนแรง เสริมเกราะ +23 และเลือด +937 ฟื้นฟู +45 ช่วยทนรับสกิลชุดแรกแล้วเทรดชนะ",
                ));
            } else if my_role == "Carry" {
                cands.push((
                    "Early Armor Shred & Sustain (เจาะเกราะ & ดูดเลือด)",
                    runes(&[("Onslaught", 10), ("Essence Reaver", 6), ("Spirit", 4), ("Dragon's Claw", 10)]),
                    "เสริมดูดเลือด 9.6% และเจาะเกราะ 100 สำหรับเทรดระยะประชิด",
                ));
            }
        }
        if ["Omen", "Kil'Groth", "Allain", "Stuart", "Tel'Annas", "Slimz", "Hayate", "Valhein"].contains(&my_h.as_str())
        {
            cands.push((
                "Hyper Attack Speed (ตีเร็วเปิด Passive)",
                runes(&[("Awake", 10), ("Spirit", 10), ("Dragon's Claw", 10)]),
                "เร่งความเร็วโจมตี +26% ทำให้เปิดติด Passive หรือยิงสกิลได้เร็วกว่าอีกฝ่าย",
            ));
        }
        if matches!(my_role, "Fighter" | "Assassin" | "Carry") {
            cands.push((
                "Max Armor Shred 100 (เจาะเกราะเต็มพิกัด)",
                runes(&[("Onslaught", 10), ("Spirit", 10), ("Dragon's Claw", 10)]),
                "เจาะเกราะ 100 หักล้างเกราะเลเวลต้นของศัตรูเกือบหมด",
            ));
        }

        let mut enemy = Build::new(&enemy_h, level);
        enemy.arcana = std_enemy_runes;
        let std = self.rune_duel(&my_h, level, &std_my_runes, &enemy)?;
        let std_score = std.my_rem - std.en_rem;
        let std_json = json!({
            "name": std_my_name, "runes": std_my_runes, "winner": std.winner,
            "remaining_hp": std.my_rem, "remaining_hp_pct": std.my_pct,
        });
        let std_winner = std.winner.clone();
        let mut best = Preset {
            name: std_my_name.into(),
            runes: std_my_runes,
            reason: "เซ็ตมาตรฐานตามสายอาชีพ".into(),
            score: std_score,
            out: std,
        };
        for (name, r, reason) in cands {
            let out = self.rune_duel(&my_h, level, &r, &enemy)?;
            let score = out.my_rem - out.en_rem;
            let (w, bw) = (out.winner == "a", best.out.winner == "a");
            if (w && !bw) || (w && bw && out.my_rem > best.out.my_rem) || (!w && !bw && score > best.score) {
                best = Preset { name: name.into(), runes: r, reason: reason.into(), out, score };
            }
        }
        let hp_advantage = py_round(best.score - std_score, 1);
        let detailed: Vec<Value> = best
            .runes
            .iter()
            .map(|(rname, count)| {
                let info = self.arcana.get(rname);
                let g = |k: &str, d: Value| info.and_then(|i| i.get(k)).cloned().unwrap_or(d);
                json!({
                    "name": rname,
                    "name_th": g("name_th", json!(rname)),
                    "color": g("color", json!("Red")),
                    "count": count,
                    "stats": g("stats", json!({})),
                    "icon": g("icon", json!("")),
                })
            })
            .collect();
        let adv = py_repr(hp_advantage);
        let pct = match &best.out.my_pct {
            Value::Number(n) => n.as_f64().map_or_else(|| n.to_string(), py_repr),
            other => other.to_string(),
        };
        let verdict = if best.out.winner == "a" && std_winner != "a" {
            format!("พลิกสถานการณ์จาก {} เป็นชนะเลน! (HP ได้เปรียบขึ้น +{adv} HP)", std_winner.to_uppercase())
        } else if best.out.winner == "a" {
            format!("ชนะเลนเด็ดขาด (เหลือเลือด {pct}%, ได้เปรียบขึ้น +{adv} HP)")
        } else if hp_advantage > 0.0 {
            format!("เทรดได้เปรียบเลือดขึ้น +{adv} HP (เสียเลือดน้อยลง)")
        } else {
            "รักษาความได้เปรียบด้วยเซ็ตมาตรฐาน".to_string()
        };
        Ok(json!({
            "my_hero": my_h,
            "enemy_hero": enemy_h,
            "lane": lane,
            "level": level,
            "standard_preset": std_json,
            "recommended_preset": {
                "name": best.name, "runes": best.runes, "winner": best.out.winner,
                "remaining_hp": best.out.my_rem, "remaining_hp_pct": best.out.my_pct,
                "tactical_reason": best.reason,
            },
            "hp_advantage": hp_advantage,
            "trade_verdict": verdict,
            "detailed_runes": detailed,
        }))
    }
}
