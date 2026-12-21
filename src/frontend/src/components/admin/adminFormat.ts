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

export type SignupRange = "all" | "today" | "3d" | "7d" | "30d" | "custom";

export const INITIAL_VISIBLE_USERS = 20;

export function formatPassTierLabel(tier: string): string {
  if (tier === "pro") return "Pro";
  if (tier === "duo") return "Duo";
  if (tier === "business") return "Business";
  return tier;
}

export function lastActivityKey(u: AdminUserActivityItem): string {
  return (
    [u.last_draft_save_th ?? "", u.last_practice_save_th ?? "", u.last_visit ?? "", u.created_at_th ?? ""]
      .sort()
      .reverse()[0] ?? ""
  );
}
