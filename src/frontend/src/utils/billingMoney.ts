import type { Translate } from "../i18n/language";

export type BillingCurrency = "thb" | "usd";
export type BillingPaymentMethod = "promptpay" | "card";

export function normalizePaymentMethod(method?: string | null): BillingPaymentMethod {
  return method === "card" ? "card" : "promptpay";
}

export function normalizeCurrency(currency?: string | null, method?: string | null): BillingCurrency {
  if (currency === "usd" || method === "card") return "usd";
  return "thb";
}

export function formatMajorValue(minor: number, currency: BillingCurrency): string {
  const major = minor / 100;
  return currency === "usd" ? major.toFixed(2) : String(major);
}

export function formatOrderMoney(minor: number, currency: BillingCurrency, t: Translate): string {
  if (currency === "usd") return `$${(minor / 100).toFixed(2)}`;
  return t("{0} บาท", minor / 100);
}

export function formatSavingsMoney(minorDiff: number, currency: BillingCurrency, t: Translate): string {
  if (currency === "usd") return t("ประหยัด ${0}", (minorDiff / 100).toFixed(2));
  return t("ประหยัด {0} บาท", minorDiff / 100);
}

export function formatPerSeatMoney(
  minor: number,
  seats: number,
  days: number,
  currency: BillingCurrency,
  t: Translate,
): string {
  const perSeat = minor / 100 / seats / (days / 30);
  if (currency === "usd") return t("เฉลี่ย ~${0}/คน/30 วัน", perSeat.toFixed(2));
  return t("เฉลี่ย ~{0} บาท/คน/30 วัน", Math.round(perSeat));
}

export function formatAdminRevenuePair(thb: number, usd?: number | null, shortBaht = false): string {
  const usdVal = usd ?? 0;
  const thbText = `${thb.toLocaleString()} ${shortBaht ? "บ." : "บาท"}`;
  if (usdVal <= 0) return thbText;
  const usdText = `$${usdVal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return thb > 0 ? `${thbText} + ${usdText}` : usdText;
}
