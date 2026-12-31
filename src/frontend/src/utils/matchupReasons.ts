import { displayName } from "./heroNames";

/**
 * Mirrored from `REASON_CATALOG` in `server/rov-core/src/matchup_reasons.rs`
 * and verified by `server/rov-core/tests/frontend_mirrors.rs`.
 */
export const MATCHUP_REASON_LABELS = {
  suppress_lock: "ล็อกตายตัวพริ้ว ล้างสถานะไม่ได้",
  phys_immune: "อมตะกายภาพ กันดาเมจกายภาพได้เต็ม",
  magic_pierces_phys_immune: "ดาเมจเวททะลุสกิลกันกายภาพ",
  tank_shred: "ดาเมจจริง/%เลือด ละลายตัวถึกและโล่",
  immune_vs_cc: "มีอมตะ/ล้างสถานะ สวนจังหวะ CC",
  range_kite: "ระยะไกลตอดและคายต์ตัวเข้าถึงยาก",
  heavy_cc_lock: "CC หนักหยุดจังหวะตัวพริ้ว",
  sustain_outlast: "ฮีลและดูดเลือดยื้อไฟต์ได้นาน",
  weak_to_suppress: "แพ้ทางสกิลล็อกตาย ล้างสถานะไม่ได้",
  weak_to_phys_immune: "เจอสกิลอมตะกายภาพกันดาเมจ",
  weak_to_magic_pierce: "เจอดาเมจเวททะลุสกิลกันกายภาพ",
  weak_to_tank_shred: "โดนดาเมจจริง/%เลือด ละลายเกราะและโล่",
  weak_to_cc_immune: "อีกฝั่งมีอมตะ/ล้างสถานะสวน CC",
  weak_to_range_kite: "โดนยิงไกลตอดและคายต์เข้าถึงยาก",
  weak_to_heavy_cc: "โดน CC หนักล็อกหยุดจังหวะเข้าทำ",
  weak_to_sustain: "อีกฝั่งฮีล/ดูดเลือดยื้อไฟต์หนัก",
  duel_ahead_all: "ดวล 1v1 ได้เปรียบทุกช่วงเกม",
  duel_ahead_early: "ดวล 1v1 ได้เปรียบต้นเกม Lv.4",
  duel_ahead_mid: "ดวล 1v1 ได้เปรียบกลางเกม Lv.10",
  duel_ahead_late: "ดวล 1v1 ได้เปรียบเลทเกม Lv.15",
  duel_behind_all: "ดวล 1v1 เสียเปรียบทุกช่วงเกม",
  duel_behind_early: "ดวล 1v1 เสียเปรียบต้นเกม Lv.4",
  duel_behind_mid: "ดวล 1v1 เสียเปรียบกลางเกม Lv.10",
  duel_behind_late: "ดวล 1v1 เสียเปรียบเลทเกม Lv.15",
  duel_early_to_late_falloff: "ต้นเกมได้เปรียบ แต่เลทเกมแพ้สเกล",
  duel_early_to_late_comeback: "ต้นเกมเสียเปรียบ แต่เลทเกมพลิกชนะ",
  pro_ban_counter: "โปรแบนหนีเมื่อเจอกัน",
  pro_team_edge: "ได้เปรียบในไฟต์ทีมและเกมโปรลีก",
  lane_ahead_early_mid: "คุมเลนต้น–กลางเกมได้เปรียบ",
  lane_behind_early_mid: "โดนกดเลนต้น–กลางเกม",
  lane_pro_edge: "สถิติเลนในเกมโปรลีกได้เปรียบ",
  lane_pro_behind: "สถิติเลนในเกมโปรลีกเสียเปรียบ",
} as const;

export type MatchupReasonCode = keyof typeof MATCHUP_REASON_LABELS;

export interface MatchupExplanationItem {
  opponent: string;
  reasons: readonly string[];
}

export function translateMatchupReason(
  code: string,
  t: (message: string, ...args: (string | number)[]) => string,
): string | null {
  const thai = (MATCHUP_REASON_LABELS as Record<string, string | undefined>)[code];
  return thai ? t(thai) : null;
}

export function formatMatchupReasons(
  reasons: readonly string[] | undefined | null,
  t: (message: string, ...args: (string | number)[]) => string,
): string {
  if (!reasons || reasons.length === 0) return "";
  return reasons
    .map((code) => translateMatchupReason(code, t))
    .filter((label): label is string => Boolean(label))
    .join(" · ");
}

/** Concise tooltip/detail text for counter-triggered draft recommendations (supports 1 or 2 opponents). */
export function formatMatchupExplanations(
  explanations: readonly MatchupExplanationItem[] | undefined | null,
  t: (message: string, ...args: (string | number)[]) => string,
): string {
  if (!explanations || explanations.length === 0) return "";
  if (explanations.length === 1) {
    return formatMatchupReasons(explanations[0].reasons, t);
  }
  return explanations
    .map((item) => {
      const text = formatMatchupReasons(item.reasons, t);
      return text ? `${displayName(item.opponent)}: ${text}` : "";
    })
    .filter(Boolean)
    .join(" | ");
}
