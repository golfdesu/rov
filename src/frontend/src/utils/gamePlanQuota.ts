import type { Translate } from "../i18n/language";
import { CANONICAL_DRAFT_STEPS, type PredictQuota } from "../types/draft";

/** Distinct finished drafts a Free account can open the full Game Plan for each week (`FREE_WEEKLY_GAME_PLAN_LIMIT` in rov-db). */
export const FREE_WEEKLY_GAME_PLAN_LIMIT = 20;
export const FREE_WEEKLY_PREDICT_LIMIT = 360;
export const GUEST_DAILY_PREDICT_LIMIT = 36;

export function isNetworkPredictQuota(quota: PredictQuota): boolean {
  return quota.scope === "day" && quota.limit > GUEST_DAILY_PREDICT_LIMIT;
}

export function predictQuotaRemainingText(t: Translate, quota: PredictQuota): string {
  const remaining = Math.max(0, quota.limit - quota.used);
  if (isNetworkPredictQuota(quota)) {
    return t("โควตา AI ของเครือข่ายวันนี้ เหลือ {0}/{1} ครั้ง", remaining, quota.limit);
  }
  if (remaining > 0 && remaining < CANONICAL_DRAFT_STEPS.length) {
    return t(quota.scope === "week" ? "AI ฟรีสัปดาห์นี้ เหลือไม่ถึง 1 ดราฟต์" : "AI ฟรีวันนี้ เหลือไม่ถึง 1 ดราฟต์");
  }
  return t(quota.scope === "week" ? "AI ฟรีสัปดาห์นี้ เหลือประมาณ {0} ดราฟต์" : "AI ฟรีวันนี้ เหลือประมาณ {0} ดราฟต์",
    Math.floor(remaining / CANONICAL_DRAFT_STEPS.length));
}
