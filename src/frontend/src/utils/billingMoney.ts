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

export interface SavingsPassCandidate {
  tier: string;
  days: number;
  amount: number;
  currency?: string | null;
  payment_method?: string | null;
}

export function findMonthlyBaseline<T extends SavingsPassCandidate>(pass: T, candidates: readonly T[]): T | undefined {
  const method = normalizePaymentMethod(pass.payment_method);
  const currency = normalizeCurrency(pass.currency, method);
  return candidates.find(
    (candidate) =>
      candidate.days === 30 &&
      candidate.tier === pass.tier &&
      normalizePaymentMethod(candidate.payment_method) === method &&
      normalizeCurrency(candidate.currency, candidate.payment_method) === currency,
  );
}

export function computeQuarterSavingsMinor(
  pass: SavingsPassCandidate,
  candidates: readonly SavingsPassCandidate[],
): number {
  if (pass.days !== 90) return 0;
  const monthly = findMonthlyBaseline(pass, candidates);
  if (!monthly || monthly.amount <= 0) return 0;
  return Math.max(0, monthly.amount * 3 - pass.amount);
}

export function computeMaxQuarterSavingsPct(candidates: readonly SavingsPassCandidate[]): number {
  return candidates.reduce((best, pass) => {
    if (pass.days !== 90) return best;
    const monthly = findMonthlyBaseline(pass, candidates);
    if (!monthly || monthly.amount <= 0) return best;
    const diff = monthly.amount * 3 - pass.amount;
    if (diff <= 0) return best;
    return Math.max(best, Math.round((diff / (monthly.amount * 3)) * 100));
  }, 0);
}
