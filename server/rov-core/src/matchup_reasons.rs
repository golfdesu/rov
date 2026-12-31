//! Evidence-first matchup explanation codes shared by `/counter/{slug}`, `/predict/ranked`,
//! `/predict`, and `/draft/game-plan`.
//!
//! Uses reviewed capability tables (`data/matchup_capabilities.json`, `game_plan_facts.json`,
//! `skill_mechanics.json`) plus simulated 1v1 margins from `MatchupIndex`, never noisy regex
//! text dumps. Returns 0..=2 codes per matchup; omits explanations when evidence is weak or
//! ambiguous rather than inventing causes.

use std::collections::BTreeSet;
use std::sync::LazyLock;

use serde::{Deserialize, Serialize};

use crate::combat::skill_mechanics::TABLES as SKILL_TABLES;
use crate::game_plan::facts::TABLES as FACT_TABLES;
use crate::ranked::tips::MatchupIndex;

const DUEL_EDGE: f64 = 10.0;
const PRO_STRONG_MIN_GAMES: i64 = crate::seo::MIN_GAMES;
const PRO_STRONG_MIN_WR: f64 = 0.53;

#[derive(Deserialize)]
pub struct CapabilityTables {
    pub suppress_heroes: BTreeSet<String>,
    pub phys_immune_heroes: BTreeSet<String>,
    pub magic_damage_heroes: BTreeSet<String>,
    pub magic_threat_heroes: BTreeSet<String>,
    pub true_damage_heroes: BTreeSet<String>,
    pub tank_shred_heroes: BTreeSet<String>,
    pub tank_or_shield_heroes: BTreeSet<String>,
    pub cc_immune_or_dodge_heroes: BTreeSet<String>,
    pub heavy_cc_heroes: BTreeSet<String>,
    pub mobile_diver_heroes: BTreeSet<String>,
    pub immobile_melee_heroes: BTreeSet<String>,
}

pub static CAPABILITIES: LazyLock<CapabilityTables> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../data/matchup_capabilities.json")).expect("matchup_capabilities.json")
});

/// Stable reason code serialized across all matchup APIs and mirrored in `matchupReasons.ts`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReasonCode {
    SuppressLock,
    PhysImmune,
    MagicPiercesPhysImmune,
    TankShred,
    ImmuneVsCc,
    RangeKite,
    HeavyCcLock,
    SustainOutlast,
    WeakToSuppress,
    WeakToPhysImmune,
    WeakToMagicPierce,
    WeakToTankShred,
    WeakToCcImmune,
    WeakToRangeKite,
    WeakToHeavyCc,
    WeakToSustain,
    DuelAheadAll,
    DuelAheadEarly,
    DuelAheadMid,
    DuelAheadLate,
    DuelBehindAll,
    DuelBehindEarly,
    DuelBehindMid,
    DuelBehindLate,
    DuelEarlyToLateFalloff,
    DuelEarlyToLateComeback,
    ProBanCounter,
    ProTeamEdge,
    LaneAheadEarlyMid,
    LaneBehindEarlyMid,
    LaneProEdge,
    LaneProBehind,
}

/// Ordered list of `(code, th, en)` kept in sync with `matchupReasons.ts`
/// via `server/rov-core/tests/frontend_mirrors.rs`.
pub const REASON_CATALOG: &[(ReasonCode, &str, &str, &str)] = &[
    (
        ReasonCode::SuppressLock,
        "suppress_lock",
        "ล็อกตายตัวพริ้ว ล้างสถานะไม่ได้",
        "Suppress locks mobile targets through cleanse",
    ),
    (
        ReasonCode::PhysImmune,
        "phys_immune",
        "อมตะกายภาพ กันดาเมจกายภาพได้เต็ม",
        "Physical immunity blocks physical damage",
    ),
    (
        ReasonCode::MagicPiercesPhysImmune,
        "magic_pierces_phys_immune",
        "ดาเมจเวททะลุสกิลกันกายภาพ",
        "Magic damage bypasses physical immunity",
    ),
    (ReasonCode::TankShred, "tank_shred", "ดาเมจจริง/%เลือด ละลายตัวถึกและโล่", "True / %HP damage melts tanks and shields"),
    (ReasonCode::ImmuneVsCc, "immune_vs_cc", "มีอมตะ/ล้างสถานะ สวนจังหวะ CC", "Cleanse or immunity counters heavy CC"),
    (ReasonCode::RangeKite, "range_kite", "ระยะไกลตอดและคายต์ตัวเข้าถึงยาก", "Long range pokes and kites immobile melee"),
    (ReasonCode::HeavyCcLock, "heavy_cc_lock", "CC หนักหยุดจังหวะตัวพริ้ว", "Heavy CC shuts down mobile divers"),
    (ReasonCode::SustainOutlast, "sustain_outlast", "ฮีลและดูดเลือดยื้อไฟต์ได้นาน", "Heavy heal and sustain outlasts trades"),
    (
        ReasonCode::WeakToSuppress,
        "weak_to_suppress",
        "แพ้ทางสกิลล็อกตาย ล้างสถานะไม่ได้",
        "Vulnerable to uncleansable suppress",
    ),
    (
        ReasonCode::WeakToPhysImmune,
        "weak_to_phys_immune",
        "เจอสกิลอมตะกายภาพกันดาเมจ",
        "Damage blocked by physical immunity",
    ),
    (
        ReasonCode::WeakToMagicPierce,
        "weak_to_magic_pierce",
        "เจอดาเมจเวททะลุสกิลกันกายภาพ",
        "Physical immunity bypassed by magic damage",
    ),
    (
        ReasonCode::WeakToTankShred,
        "weak_to_tank_shred",
        "โดนดาเมจจริง/%เลือด ละลายเกราะและโล่",
        "Melted by true or %HP damage",
    ),
    (ReasonCode::WeakToCcImmune, "weak_to_cc_immune", "อีกฝั่งมีอมตะ/ล้างสถานะสวน CC", "Opponent cleanses or dodges CC"),
    (
        ReasonCode::WeakToRangeKite,
        "weak_to_range_kite",
        "โดนยิงไกลตอดและคายต์เข้าถึงยาก",
        "Kited and poked by longer range",
    ),
    (ReasonCode::WeakToHeavyCc, "weak_to_heavy_cc", "โดน CC หนักล็อกหยุดจังหวะเข้าทำ", "Shut down by heavy CC"),
    (ReasonCode::WeakToSustain, "weak_to_sustain", "อีกฝั่งฮีล/ดูดเลือดยื้อไฟต์หนัก", "Outsustained by heavy healing"),
    (ReasonCode::DuelAheadAll, "duel_ahead_all", "ดวล 1v1 ได้เปรียบทุกช่วงเกม", "Ahead in 1v1 across all stages"),
    (ReasonCode::DuelAheadEarly, "duel_ahead_early", "ดวล 1v1 ได้เปรียบต้นเกม Lv.4", "Ahead in early Lv.4 1v1"),
    (ReasonCode::DuelAheadMid, "duel_ahead_mid", "ดวล 1v1 ได้เปรียบกลางเกม Lv.10", "Ahead in mid Lv.10 1v1"),
    (ReasonCode::DuelAheadLate, "duel_ahead_late", "ดวล 1v1 ได้เปรียบเลทเกม Lv.15", "Ahead in late Lv.15 1v1"),
    (ReasonCode::DuelBehindAll, "duel_behind_all", "ดวล 1v1 เสียเปรียบทุกช่วงเกม", "Behind in 1v1 across all stages"),
    (ReasonCode::DuelBehindEarly, "duel_behind_early", "ดวล 1v1 เสียเปรียบต้นเกม Lv.4", "Behind in early Lv.4 1v1"),
    (ReasonCode::DuelBehindMid, "duel_behind_mid", "ดวล 1v1 เสียเปรียบกลางเกม Lv.10", "Behind in mid Lv.10 1v1"),
    (ReasonCode::DuelBehindLate, "duel_behind_late", "ดวล 1v1 เสียเปรียบเลทเกม Lv.15", "Behind in late Lv.15 1v1"),
    (
        ReasonCode::DuelEarlyToLateFalloff,
        "duel_early_to_late_falloff",
        "ต้นเกมได้เปรียบ แต่เลทเกมแพ้สเกล",
        "Strong early, falls off late",
    ),
    (
        ReasonCode::DuelEarlyToLateComeback,
        "duel_early_to_late_comeback",
        "ต้นเกมเสียเปรียบ แต่เลทเกมพลิกชนะ",
        "Weak early, outscales late",
    ),
    (ReasonCode::ProBanCounter, "pro_ban_counter", "โปรแบนหนีเมื่อเจอกัน", "Pro teams protectively ban this counter"),
    (ReasonCode::ProTeamEdge, "pro_team_edge", "ได้เปรียบในไฟต์ทีมและเกมโปรลีก", "Wins 5v5 teamfight and pro matchups"),
    (ReasonCode::LaneAheadEarlyMid, "lane_ahead_early_mid", "คุมเลนต้น–กลางเกมได้เปรียบ", "Controls early-to-mid lane"),
    (ReasonCode::LaneBehindEarlyMid, "lane_behind_early_mid", "โดนกดเลนต้น–กลางเกม", "Pressured in early-to-mid lane"),
    (ReasonCode::LaneProEdge, "lane_pro_edge", "สถิติเลนในเกมโปรลีกได้เปรียบ", "Favored in pro lane stats"),
    (ReasonCode::LaneProBehind, "lane_pro_behind", "สถิติเลนในเกมโปรลีกเสียเปรียบ", "Unfavored in pro lane stats"),
];

pub const REASON_CODE_STRINGS: &[&str] = &[
    "suppress_lock",
    "phys_immune",
    "magic_pierces_phys_immune",
    "tank_shred",
    "immune_vs_cc",
    "range_kite",
    "heavy_cc_lock",
    "sustain_outlast",
    "weak_to_suppress",
    "weak_to_phys_immune",
    "weak_to_magic_pierce",
    "weak_to_tank_shred",
    "weak_to_cc_immune",
    "weak_to_range_kite",
    "weak_to_heavy_cc",
    "weak_to_sustain",
    "duel_ahead_all",
    "duel_ahead_early",
    "duel_ahead_mid",
    "duel_ahead_late",
    "duel_behind_all",
    "duel_behind_early",
    "duel_behind_mid",
    "duel_behind_late",
    "duel_early_to_late_falloff",
    "duel_early_to_late_comeback",
    "pro_ban_counter",
    "pro_team_edge",
    "lane_ahead_early_mid",
    "lane_behind_early_mid",
    "lane_pro_edge",
    "lane_pro_behind",
];

impl ReasonCode {
    pub fn as_str(self) -> &'static str {
        REASON_CATALOG.iter().find(|(c, _, _, _)| *c == self).map(|(_, s, _, _)| *s).unwrap_or("")
    }

    pub fn label_th(self) -> &'static str {
        REASON_CATALOG.iter().find(|(c, _, _, _)| *c == self).map(|(_, _, th, _)| *th).unwrap_or("")
    }

    pub fn label_en(self) -> &'static str {
        REASON_CATALOG.iter().find(|(c, _, _, _)| *c == self).map(|(_, _, _, en)| *en).unwrap_or("")
    }
}

/// Primary verified kit interaction favoring `winner` over `loser`, if any.
pub fn positive_kit_reason(winner: &str, loser: &str) -> Option<ReasonCode> {
    if winner == loser {
        return None;
    }
    let c = &*CAPABILITIES;
    let w_suppress = c.suppress_heroes.contains(winner);
    let w_phys_imm = c.phys_immune_heroes.contains(winner);
    let l_phys_imm = c.phys_immune_heroes.contains(loser);
    let w_magic_threat = c.magic_threat_heroes.contains(winner);
    let l_magic = c.magic_damage_heroes.contains(loser);
    let l_true_dmg = c.true_damage_heroes.contains(loser);
    let w_shred = c.tank_shred_heroes.contains(winner);
    let l_shred = c.tank_shred_heroes.contains(loser);
    let l_tank = c.tank_or_shield_heroes.contains(loser);
    let w_cc_imm = c.cc_immune_or_dodge_heroes.contains(winner);
    let l_cc_imm = c.cc_immune_or_dodge_heroes.contains(loser);
    let w_heavy_cc = c.heavy_cc_heroes.contains(winner);
    let l_heavy_cc = c.heavy_cc_heroes.contains(loser);
    let l_suppress = c.suppress_heroes.contains(loser);
    let l_mobile = c.mobile_diver_heroes.contains(loser);
    let w_poke = SKILL_TABLES.long_range_poke_heroes.contains(winner);
    let l_immobile_melee = c.immobile_melee_heroes.contains(loser);
    let w_sustain = FACT_TABLES.anti_heal_heroes.contains(winner) || FACT_TABLES.team_healer_heroes.contains(winner);
    let l_sustain = FACT_TABLES.anti_heal_heroes.contains(loser) || FACT_TABLES.team_healer_heroes.contains(loser);

    // 1. Physical immunity vs non-magic, non-true-damage damage dealers (physical %HP is still blocked).
    if w_phys_imm && !l_magic && !l_true_dmg && !l_tank {
        return Some(ReasonCode::PhysImmune);
    }
    // 2. Meaningful magic damage threat bypasses physical immunity (e.g. mage/AP vs Stuart).
    if l_phys_imm && w_magic_threat {
        return Some(ReasonCode::MagicPiercesPhysImmune);
    }
    // 3. Uncleansable suppress shuts down high-mobility divers.
    if w_suppress && l_mobile {
        return Some(ReasonCode::SuppressLock);
    }
    // 4. Unconditional true / %Max HP damage melts tanks and shield frontlines.
    if w_shred && l_tank {
        return Some(ReasonCode::TankShred);
    }
    // 5. Verified cleanse / CC immunity / untargetability answers non-suppress hard CC.
    if w_cc_imm && l_heavy_cc && !l_suppress {
        return Some(ReasonCode::ImmuneVsCc);
    }
    // 6. Long-range poke kites immobile melee heroes.
    if w_poke && l_immobile_melee {
        return Some(ReasonCode::RangeKite);
    }
    // 7. Heavy lockdown CC punishes mobile divers lacking cleanse/immunity.
    if w_heavy_cc && l_mobile && !l_cc_imm {
        return Some(ReasonCode::HeavyCcLock);
    }
    // 8. Heavy sustain outlasts opponents without matching sustain, tank-shred, or suppress.
    if w_sustain && !l_sustain && !l_shred && !l_suppress {
        return Some(ReasonCode::SustainOutlast);
    }
    None
}

fn invert_kit_reason(code: ReasonCode) -> Option<ReasonCode> {
    match code {
        ReasonCode::SuppressLock => Some(ReasonCode::WeakToSuppress),
        ReasonCode::PhysImmune => Some(ReasonCode::WeakToPhysImmune),
        ReasonCode::MagicPiercesPhysImmune => Some(ReasonCode::WeakToMagicPierce),
        ReasonCode::TankShred => Some(ReasonCode::WeakToTankShred),
        ReasonCode::ImmuneVsCc => Some(ReasonCode::WeakToCcImmune),
        ReasonCode::RangeKite => Some(ReasonCode::WeakToRangeKite),
        ReasonCode::HeavyCcLock => Some(ReasonCode::WeakToHeavyCc),
        ReasonCode::SustainOutlast => Some(ReasonCode::WeakToSustain),
        _ => None,
    }
}

/// Primary verified kit reason explaining why `hero` is disadvantaged against `opponent`.
pub fn negative_kit_reason(hero: &str, opponent: &str) -> Option<ReasonCode> {
    positive_kit_reason(opponent, hero).and_then(invert_kit_reason)
}

/// Stage/curve reason strictly derived from simulated 1v1 margins `(lv4, lv10, lv15)`.
pub fn duel_stage_reason(lv4: f64, lv10: f64, lv15: f64) -> Option<ReasonCode> {
    let ahead = [lv4 >= DUEL_EDGE, lv10 >= DUEL_EDGE, lv15 >= DUEL_EDGE];
    let behind = [lv4 <= -DUEL_EDGE, lv10 <= -DUEL_EDGE, lv15 <= -DUEL_EDGE];

    if ahead[0] && ahead[1] && ahead[2] {
        return Some(ReasonCode::DuelAheadAll);
    }
    if behind[0] && behind[1] && behind[2] {
        return Some(ReasonCode::DuelBehindAll);
    }
    if ahead[0] && behind[2] {
        return Some(ReasonCode::DuelEarlyToLateFalloff);
    }
    if behind[0] && ahead[2] {
        return Some(ReasonCode::DuelEarlyToLateComeback);
    }

    let stages = [
        (lv4, ReasonCode::DuelAheadEarly, ReasonCode::DuelBehindEarly),
        (lv10, ReasonCode::DuelAheadMid, ReasonCode::DuelBehindMid),
        (lv15, ReasonCode::DuelAheadLate, ReasonCode::DuelBehindLate),
    ];
    let best_pos = stages.iter().max_by(|a, b| a.0.total_cmp(&b.0)).unwrap();
    let worst_neg = stages.iter().min_by(|a, b| a.0.total_cmp(&b.0)).unwrap();

    if best_pos.0 >= DUEL_EDGE && best_pos.0 >= worst_neg.0.abs() {
        return Some(best_pos.1);
    }
    if worst_neg.0 <= -DUEL_EDGE {
        return Some(worst_neg.2);
    }
    None
}

/// Explain a simulated 1v1 duel for `hero` vs `opponent` (used by Counter Page duels and Ranked enemy matchups).
/// Strictly aligns kit reasons with the simulated verdict; returns empty when genuinely even.
pub fn explain_duel(hero: &str, opponent: &str, margins: (f64, f64, f64)) -> Vec<ReasonCode> {
    let (lv4, lv10, lv15) = margins;
    let mut out = Vec::with_capacity(2);
    let avg = (lv4 + lv10 + lv15) / 3.0;
    let stage = duel_stage_reason(lv4, lv10, lv15);

    if avg >= DUEL_EDGE {
        if let Some(k) = positive_kit_reason(hero, opponent) {
            out.push(k);
        }
    } else if avg <= -DUEL_EDGE {
        if let Some(k) = negative_kit_reason(hero, opponent) {
            out.push(k);
        }
    } else if matches!(stage, Some(ReasonCode::DuelAheadEarly | ReasonCode::DuelAheadMid | ReasonCode::DuelAheadLate)) {
        if let Some(k) = positive_kit_reason(hero, opponent) {
            out.push(k);
        }
    } else if matches!(
        stage,
        Some(ReasonCode::DuelBehindEarly | ReasonCode::DuelBehindMid | ReasonCode::DuelBehindLate)
    ) && let Some(k) = negative_kit_reason(hero, opponent)
    {
        out.push(k);
    }

    if let Some(s) = stage {
        out.push(s);
    }
    out
}

/// Explain a pro-league counter pairing (`winner` beats `loser`) on `/counter/{slug}` (`counters` / `strong_against`).
/// Respects disagreement between 5v5 pro results and 1v1 simulation (e.g. Ryoma vs Marja).
pub fn explain_pro_counter(
    winner: &str,
    loser: &str,
    is_ban_counter: bool,
    wins: i64,
    games: i64,
    matchups: &MatchupIndex,
) -> Vec<ReasonCode> {
    let mut out = Vec::with_capacity(2);
    if is_ban_counter {
        out.push(ReasonCode::ProBanCounter);
        if let Some(k) = positive_kit_reason(winner, loser) {
            out.push(k);
        }
        return out;
    }

    let kit = positive_kit_reason(winner, loser);
    let margins = matchups.margins.get(&(winner.to_string(), loser.to_string())).copied();
    let has_pro_majority = games >= PRO_STRONG_MIN_GAMES && 2 * wins > games;
    let has_pro_edge = games >= PRO_STRONG_MIN_GAMES && (wins as f64 / games as f64) >= PRO_STRONG_MIN_WR;

    if let Some((lv4, lv10, lv15, _)) = margins {
        let avg = (lv4 + lv10 + lv15) / 3.0;
        let stage = duel_stage_reason(lv4, lv10, lv15);
        let all_behind = lv4 <= -DUEL_EDGE && lv10 <= -DUEL_EDGE && lv15 <= -DUEL_EDGE;
        let strongly_behind =
            all_behind || (avg <= -DUEL_EDGE && lv4 < DUEL_EDGE && lv10 < DUEL_EDGE && lv15 < DUEL_EDGE);

        if strongly_behind {
            // Pro 5v5 winner loses 1v1 simulation: keep verified kit cause or pro >50% team edge,
            // and only pair the 1v1 disadvantage when a positive cause exists (never emit a lone negative).
            if let Some(k) = kit {
                out.push(k);
            } else if has_pro_majority {
                out.push(ReasonCode::ProTeamEdge);
            } else {
                return out;
            }
            if all_behind {
                out.push(ReasonCode::DuelBehindAll);
            } else if let Some(s) = stage {
                out.push(s);
            }
            return out;
        }

        if let Some(k) = kit {
            out.push(k);
        }
        if matches!(
            stage,
            Some(
                ReasonCode::DuelAheadAll
                    | ReasonCode::DuelAheadEarly
                    | ReasonCode::DuelAheadMid
                    | ReasonCode::DuelAheadLate
                    | ReasonCode::DuelEarlyToLateComeback
            )
        ) {
            out.push(stage.unwrap());
        } else if out.is_empty() && has_pro_edge {
            out.push(ReasonCode::ProTeamEdge);
        }
        return out;
    }

    if let Some(k) = kit {
        out.push(k);
    } else if has_pro_edge {
        out.push(ReasonCode::ProTeamEdge);
    }
    out
}

/// Explain why a Draft Board AI recommendation counters `opponent` (`trigger_reason == "counter"`).
/// Uses verified kit interaction + compatible 1v1 stage edge, falling back to `ProTeamEdge` when
/// the pro counter graph drives the recommendation without a compatible 1v1 duel edge.
pub fn explain_draft_counter(hero: &str, opponent: &str, matchups: &MatchupIndex) -> Vec<ReasonCode> {
    let mut out = Vec::with_capacity(2);
    let kit = positive_kit_reason(hero, opponent);
    let margins = matchups.margins.get(&(hero.to_string(), opponent.to_string())).copied();

    if let Some((lv4, lv10, lv15, _)) = margins {
        let avg = (lv4 + lv10 + lv15) / 3.0;
        let stage = duel_stage_reason(lv4, lv10, lv15);
        let all_behind = lv4 <= -DUEL_EDGE && lv10 <= -DUEL_EDGE && lv15 <= -DUEL_EDGE;
        let strongly_behind =
            all_behind || (avg <= -DUEL_EDGE && lv4 < DUEL_EDGE && lv10 < DUEL_EDGE && lv15 < DUEL_EDGE);

        if strongly_behind {
            if let Some(k) = kit {
                out.push(k);
            } else {
                out.push(ReasonCode::ProTeamEdge);
            }
            if all_behind {
                out.push(ReasonCode::DuelBehindAll);
            } else if out.len() < 2 && kit.is_some() {
                out.push(ReasonCode::ProTeamEdge);
            }
            return out;
        }
        if let Some(k) = kit {
            out.push(k);
        }
        if matches!(
            stage,
            Some(
                ReasonCode::DuelAheadAll
                    | ReasonCode::DuelAheadEarly
                    | ReasonCode::DuelAheadMid
                    | ReasonCode::DuelAheadLate
                    | ReasonCode::DuelEarlyToLateComeback
            )
        ) {
            out.push(stage.unwrap());
        }
        if out.is_empty() {
            out.push(ReasonCode::ProTeamEdge);
        }
        return out;
    }

    if let Some(k) = kit {
        out.push(k);
    } else {
        out.push(ReasonCode::ProTeamEdge);
    }
    out
}

/// Explain a Game Plan lane matchup strictly aligned with the signals that produced `edge`:
/// `DS_Lane`, `Mid`, and `Dragon_Lane` use Lv.4/10 mechanical margin + pro lane WR + graph;
/// `Jungle` and `Roam` use pro lane WR + graph only (never Lv.15 or 1v1 duel claims).
pub fn explain_game_plan_lane(
    lane: &str,
    ally: &str,
    enemy: &str,
    edge: &str,
    shrunk_pro_wr: Option<f64>,
    matchups: Option<&MatchupIndex>,
) -> Vec<ReasonCode> {
    if edge == "unassigned" {
        return vec![];
    }
    let uses_mech = matches!(lane, "DS_Lane" | "Mid" | "Dragon_Lane");
    let margins = matchups.and_then(|idx| idx.margins.get(&(ally.to_string(), enemy.to_string())).copied());
    let early_mid_avg = margins.filter(|_| uses_mech).map(|(lv4, lv10, _, _)| (lv4 + lv10) / 2.0);
    let mut out = Vec::with_capacity(2);

    match edge {
        "strong" => {
            if let Some(k) = positive_kit_reason(ally, enemy) {
                out.push(k);
            }
            if early_mid_avg.is_some_and(|m| m >= DUEL_EDGE) {
                out.push(ReasonCode::LaneAheadEarlyMid);
            } else if shrunk_pro_wr.is_some_and(|w| w >= 0.02) {
                out.push(ReasonCode::LaneProEdge);
            } else if out.is_empty() {
                out.push(ReasonCode::ProTeamEdge);
            }
        }
        "weak" => {
            if let Some(k) = negative_kit_reason(ally, enemy) {
                out.push(k);
            }
            if early_mid_avg.is_some_and(|m| m <= -DUEL_EDGE) {
                out.push(ReasonCode::LaneBehindEarlyMid);
            } else if shrunk_pro_wr.is_some_and(|w| w <= -0.02) {
                out.push(ReasonCode::LaneProBehind);
            }
        }
        "even" => {
            if uses_mech && let Some((lv4, _, lv15, _)) = margins {
                if lv4 >= DUEL_EDGE && lv15 <= -DUEL_EDGE {
                    out.push(ReasonCode::DuelEarlyToLateFalloff);
                } else if lv4 <= -DUEL_EDGE && lv15 >= DUEL_EDGE {
                    out.push(ReasonCode::DuelEarlyToLateComeback);
                }
            }
        }
        _ => {}
    }
    out
}

/// Format reason codes in Thai for server-rendered SEO HTML (`/counter/{slug}`).
pub fn format_reasons_th(reasons: &[ReasonCode]) -> String {
    reasons.iter().map(|c| c.label_th()).filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" · ")
}

/// Whether any recommendation in `res` qualifies for counter matchup explanations.
pub fn needs_draft_explanations(res: &crate::predictor::types::DraftPredictionResponse) -> bool {
    res.recommendations
        .iter()
        .any(|rec| rec.trigger_reason.as_deref() == Some("counter") && !rec.triggered_by.is_empty())
}

/// Enrich counter-triggered recommendations on a draft prediction response with per-opponent
/// matchup explanations. Keeps `Predictor` independent of `MatchupIndex`.
pub fn attach_draft_explanations(res: &mut crate::predictor::types::DraftPredictionResponse, matchups: &MatchupIndex) {
    let enrich = |recs: &mut [crate::predictor::types::HeroRecommendation]| {
        for rec in recs {
            if rec.trigger_reason.as_deref() != Some("counter") || rec.triggered_by.is_empty() {
                continue;
            }
            rec.matchup_explanations = rec
                .triggered_by
                .iter()
                .filter_map(|opp| {
                    let reasons = explain_draft_counter(&rec.hero_name, opp, matchups);
                    (!reasons.is_empty())
                        .then(|| crate::predictor::types::MatchupExplanation { opponent: opp.clone(), reasons })
                })
                .collect();
        }
    };
    enrich(&mut res.recommendations);
}
