import { captureAnalyticsEvent } from "../utils/analytics";
import { ApiError, postJson } from "./client";

type PromoPass = { tier: "pro"; expires_at: number };

export interface PracticeQuotaConsumeResult {
  used: number;
  limit: number | null;
  reset_at: number;
}

export async function consumePracticeQuota(): Promise<PracticeQuotaConsumeResult> {
  return postJson<PracticeQuotaConsumeResult>("/practice/start", {});
}

export async function claimFreeProPromo(username: string): Promise<PromoPass> {
  const pass = await postJson<PromoPass>("/billing/promo/claim", { expected_username: username });
  captureAnalyticsEvent("promo_claimed", { tier: pass.tier });
  window.dispatchEvent(new Event("activepasschange"));
  return pass;
}

export function getFreeProPromoError(error: unknown): { message: string; terminal: boolean } {
  const detail = error instanceof ApiError ? error.detail : null;
  switch (detail) {
    case "promo_ended":
      return { message: "หมดเวลารับสิทธิ์ Pro ฟรีแล้ว", terminal: true };
    case "promo_already_claimed":
      return { message: "บัญชีนี้รับสิทธิ์ Pro ฟรีไปแล้ว", terminal: true };
    case "pass_active":
      return { message: "บัญชีนี้มีแพ็กที่ใช้งานอยู่แล้ว", terminal: true };
    default:
      return { message: "รับสิทธิ์ไม่สำเร็จ ลองอีกครั้ง", terminal: false };
  }
}
