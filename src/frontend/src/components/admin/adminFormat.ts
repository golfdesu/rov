import type { AdminUserActivityItem } from "../../types/auth";

export type UserFilterMode =
  | "all"
  | "paid"
  | "promo_free"
  | "gift"
  | "manual"
  | "team_member"
  | "returning"
  | "engaged"
  | "draft_saved"
  | "practice_played"
  | "willing"
  | "not_willing";

export type PassSourceFilter = "all" | "paid" | "team_member" | "promo_free" | "gift" | "manual" | "admin_test";

export type SortColumn =
  | "active_days"
  | "saved_series_games"
  | "practice_games"
  | "rank_games"
  | "predict_calls"
  | "p_alive"
  | "last_activity"
  | "created_at";

export type UsageRange = "all" | "today" | "week" | "month" | "custom";

export const INITIAL_VISIBLE_USERS = 20;

export function formatPassTierLabel(tier: string): string {
  if (tier === "pro") return "Pro";
  if (tier === "duo") return "Duo";
  if (tier === "business") return "Business";
  return tier;
}

export function passSourceBadgeTone(source?: string | null, isAdmin = false): string {
  if (isAdmin || source === "team_member") return "border-transparent bg-blue/15 text-blue";
  if (source === "paid") return "border-transparent bg-good/15 text-good";
  if (source === "promo_free" || source === "gift") return "border-transparent bg-gold/15 text-gold";
  return "border-transparent bg-line text-ink";
}

export function passSourceShortLabel(source?: string | null): string {
  if (source === "paid") return "เติมเงิน";
  if (source === "team_member") return "สมาชิก";
  if (source === "promo_free") return "ฟรี";
  if (source === "gift") return "ของขวัญ";
  return "";
}

export function lastActivityKey(u: AdminUserActivityItem): string {
  return (
    [u.last_draft_save_th ?? "", u.last_practice_save_th ?? "", u.last_visit ?? "", u.created_at_th ?? ""]
      .sort()
      .reverse()[0] ?? ""
  );
}
