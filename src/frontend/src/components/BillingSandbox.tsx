import { ArrowRight, Check, CreditCard, Crosshair, Gift, Users, Users3 } from "@keyline-icons/react/sharp";
import { useEffect, useId, useRef, useState } from "react";
import { ApiError, getJson, postJson } from "../api/client";
import { claimFreeProPromo, getFreeProPromoError } from "../api/billing";
import type { components } from "../api/generated";
import { type Message, translateMessage, useLanguage } from "../i18n/language";
import { captureAnalyticsEvent } from "../utils/analytics";
import { DAY_MS } from "../utils/bangkokTime";
import {
  type BillingPaymentMethod,
  formatMajorValue,
  formatOrderMoney,
  formatPerSeatMoney,
  formatSavingsMoney,
  normalizeCurrency,
  normalizePaymentMethod,
} from "../utils/billingMoney";
import { handleSpaLinkClick, navigateTo } from "../utils/navigation";
import { type PlanLimits, usePlanCatalog } from "../utils/planCatalog";
import { Alert } from "./Alert";
import { PassGiftCard } from "./PassGiftCard";
import { PlanComparisonTable } from "./PlanComparisonTable";
import { StableButtonLabel } from "./StableButtonLabel";
import { Button, ButtonLink } from "./ui/Button";

type Tier = "pro" | "duo" | "business";
type OrderStatus = "pending" | "paid" | "closed";

type PrepaidPass = components["schemas"]["BillingPackage"];
type BillingOrder = components["schemas"]["BillingOrder"];
type BillingSummary = components["schemas"]["BillingSummary"];

interface TierDetails {
  badge?: string;
  badgeClass?: string;
  Icon: typeof Crosshair;
  cardClass: string;
  iconClass: string;
}

const tierNames: Record<Tier, string> = { pro: "Pro", duo: "Duo", business: "Business" };
const tierDetails: Record<Tier, TierDetails> = {
  pro: {
    badge: "ยอดนิยม",
    badgeClass: "border-transparent bg-gold/15 text-gold",
    Icon: Crosshair,
    cardClass: "border-gold/50 from-gold/12 ring-1 ring-gold/25",
    iconClass: "border-transparent bg-gold/15 text-gold",
  },
  duo: {
    Icon: Users,
    cardClass: "border-good/30 from-good/10",
    iconClass: "border-transparent bg-good/10 text-good",
  },
  business: {
    badge: "คุ้มสุดต่อคน",
    badgeClass: "border-transparent bg-blue/15 text-blue",
    Icon: Users3,
    cardClass: "border-blue/35 from-blue/10",
    iconClass: "border-transparent bg-blue/10 text-blue",
  },
};

/** Seats, description and benefits of a tier, with every number from the server plan catalog. */
function tierCopy(tier: Tier, limits: PlanLimits): { seats: number; description: Message; benefits: readonly Message[] } {
  const seats = tier === "pro" ? 1 : limits.group_seats[tier] ?? 1;
  if (tier === "pro") {
    return {
      seats,
      description: ["สำหรับ {0} บัญชี", seats],
      benefits: [
        ["ประวัติส่วนตัว {0} เกม", limits.paid_history],
        ["กู้คืนเกมที่ลบได้ภายใน {0} วัน", limits.trash_retention_days],
        ["Hero Pools ส่วนตัว {0} ชุด", limits.paid_hero_pools],
        "วิเคราะห์ซ้อมทีมจากข้อมูลตัวเอง",
      ],
    };
  }
  if (tier === "duo") {
    return {
      seats,
      description: ["สำหรับ {0} บัญชี", seats],
      benefits: [
        ["สิทธิ์ Pro ครบทุกฟีเจอร์สำหรับ {0} บัญชี", seats],
        ["ชวนเพื่อนเข้ากลุ่ม {0} คนผ่านหน้าโปรไฟล์", seats - 1],
        "แยกประวัติและ Hero Pools ส่วนตัวคนละชุด",
      ],
    };
  }
  return {
    seats,
    description: ["สำหรับทีมสูงสุด {0} บัญชี", seats],
    benefits: [
      ["สิทธิ์ Pro ครบทุกฟีเจอร์สูงสุด {0} บัญชี", seats],
      ["แชร์ประวัติทีมร่วมกัน {0} เกม + วิเคราะห์สถิติทีม", limits.team_history],
      ["แชร์ Hero Pools ทีม {0} ชุด + จัดการสมาชิก", limits.team_hero_pools],
    ],
  };
}
const passDurations = [7, 30, 90] as const;
const statusMessages: Record<OrderStatus, string> = {
  pending: "รอชำระเงิน",
  paid: "จ่ายสำเร็จ",
  closed: "ปิดรายการแล้ว",
};

export function BillingSandbox({
  username,
  view = "profile",
  livemode = false,
  guest = false,
  onRequireAuth,
}: {
  username: string;
  view?: "profile" | "plans";
  livemode?: boolean;
  /** Signed-out preview of the plans page: static catalog, choosing a plan asks to sign in. */
  guest?: boolean;
  onRequireAuth?: () => void;
}) {
  const { language, t } = useLanguage();
  const sectionId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [summary, setSummary] = useState<BillingSummary | null>(null);
  const [paymentMethodOverride, setPaymentMethodOverride] = useState<BillingPaymentMethod | null>(null);
  const [duration, setDuration] = useState<PrepaidPass["days"]>(30);
  const [processing, setProcessing] = useState<Tier | "cancel" | "promo" | "gift" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [claimReceipt, setClaimReceipt] = useState<{ expiresAt: number; giftTier: Tier | null } | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [showAllOrders, setShowAllOrders] = useState(false);
  const [nowMs] = useState(Date.now);
  const busy = processing !== null;
  const pending = summary?.orders.find((order) => order.status === "pending");
  const activePass = summary?.active_pass;
  const isOwnerAccount = Boolean(summary?.is_owner_account) && activePass?.tier === "business";
  const promoDaysLeft =
    activePass &&
    activePass.source === "promo_free" &&
    !isOwnerAccount &&
    activePass.expires_at * 1000 > nowMs
      ? Math.max(1, Math.ceil((activePass.expires_at * 1000 - nowMs) / DAY_MS))
      : null;
  const showPromoExpiringAlert = promoDaysLeft !== null && promoDaysLeft <= 4;
  const catalog = usePlanCatalog();
  const packages = summary?.packages ?? [];
  const paymentMethod: BillingPaymentMethod = paymentMethodOverride ?? (language === "th" ? "promptpay" : "card");
  const catalogDisplayPackages: PrepaidPass[] = catalog.packages.map((pkg) => ({
    tier: pkg.tier,
    days: pkg.days,
    amount: pkg.amount,
    currency: normalizeCurrency(pkg.currency, pkg.payment_method),
    payment_method: normalizePaymentMethod(pkg.payment_method),
  }));
  const proDisplayPackages: PrepaidPass[] = catalogDisplayPackages.filter((pkg) => pkg.tier === "pro");
  const allDisplayPackages = guest || isOwnerAccount
    ? catalogDisplayPackages
    : activePass?.tier === "pro" && !packages.some((pass) => pass.tier === "pro")
      ? [...proDisplayPackages, ...packages]
      : packages;
  const methodPackages = allDisplayPackages.filter(
    (pass) => normalizePaymentMethod(pass.payment_method) === paymentMethod,
  );
  const activeMethodPackages = methodPackages.length > 0 ? methodPackages : allDisplayPackages;
  const availableDurations = passDurations.filter((days) => activeMethodPackages.some((pass) => pass.days === days));
  const effectiveDuration = availableDurations.includes(duration) ? duration : (availableDurations[0] ?? 30);
  const displayPackages = activeMethodPackages.filter((pass) => pass.days === effectiveDuration);
  const maxSavingsPct = activeMethodPackages.reduce((best, pass) => {
    if (pass.days !== 90) return best;
    const monthly = activeMethodPackages.find((candidate) => candidate.tier === pass.tier && candidate.days === 30);
    if (!monthly || monthly.amount <= 0) return best;
    const pct = Math.round(((monthly.amount * 3 - pass.amount) / (monthly.amount * 3)) * 100);
    return Math.max(best, pct);
  }, 0);
  const canResume = pending && packages.some(
    (pass) =>
      pass.tier === pending.tier &&
      pass.days === pending.days &&
      normalizePaymentMethod(pass.payment_method) === normalizePaymentMethod(pending.payment_method),
  );
  const dateFormat = new Intl.DateTimeFormat(language === "th" ? "th-TH" : "en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
  });

  useEffect(() => headingRef.current?.focus(), []);
  // Tell the app only when the pass changes while this page is open, not on the first summary load:
  // the app already knows the pass it loaded with, and each event forces an /auth/me refresh.
  const passKey = activePass?.tier ? `${activePass.tier}:${activePass.expires_at}` : null;
  const seenPassKeyRef = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (!summary) return;
    const previous = seenPassKeyRef.current;
    seenPassKeyRef.current = passKey;
    if (previous !== undefined && previous !== passKey) {
      window.dispatchEvent(new Event("activepasschange"));
    }
  }, [summary, passKey]);

  useEffect(() => {
    if (guest) return;
    const controller = new AbortController();
    let timer: number | undefined;
    let pending = false;
    let failures = 0;
    let lastLoadedAt = 0;
    async function load() {
      // Pending-order polling pauses in a hidden tab; the focus listener refreshes on return.
      if (pending && document.hidden) {
        timer = window.setTimeout(load, 4000);
        return;
      }
      try {
        const data = await getJson<BillingSummary>("/billing", controller.signal);
        if (controller.signal.aborted) return;
        failures = 0;
        lastLoadedAt = Date.now();
        setSummary(data);
        setError((prev) => (prev === "โหลดข้อมูลการชำระเงินไม่สำเร็จ" ? null : prev));
        pending = data.orders.some((order) => order.status === "pending");
        if (pending) timer = window.setTimeout(load, 4000);
      } catch {
        if (controller.signal.aborted) return;
        setError("โหลดข้อมูลการชำระเงินไม่สำเร็จ");
        // Keep watching a pending payment through brief network drops, backing off up to 60 s.
        if (pending) {
          failures += 1;
          timer = window.setTimeout(load, Math.min(60_000, 4000 * 2 ** failures));
        }
      }
    }
    const reloadOnReturn = () => setRefresh((value) => value + 1);
    // Focus also fires the app's own auth refresh; skip a /billing refetch that would repeat a fresh one,
    // unless a payment is still pending and its status matters right away.
    const reloadOnFocus = () => {
      if (pending || Date.now() - lastLoadedAt >= 15_000) reloadOnReturn();
    };
    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        setProcessing(null);
        reloadOnReturn();
      }
    };
    void load();
    window.addEventListener("focus", reloadOnFocus);
    window.addEventListener("pageshow", handlePageShow);
    window.addEventListener("billingchange", reloadOnReturn);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      window.removeEventListener("focus", reloadOnFocus);
      window.removeEventListener("pageshow", handlePageShow);
      window.removeEventListener("billingchange", reloadOnReturn);
    };
  }, [guest, refresh]);

  async function checkout(pass: PrepaidPass) {
    const method = normalizePaymentMethod(pass.payment_method);
    const currency = normalizeCurrency(pass.currency, method);
    setProcessing(pass.tier);
    setError(null);
    captureAnalyticsEvent("checkout_started", {
      tier: pass.tier,
      days: pass.days,
      amount: pass.amount,
      currency,
      payment_method: method,
    });
    try {
      const { url } = await postJson<{ url: string | null }>("/billing/checkout", {
        tier: pass.tier,
        days: pass.days,
        payment_method: method,
        expected_username: username,
      });
      if (url) {
        window.location.assign(url);
        return;
      }
      if (view === "plans") {
        navigateTo("/profile");
      }
    } catch (error) {
      const detail = error instanceof ApiError ? error.detail : null;
      const message = detail === "pending_order"
        ? "ปิดรายการเดิมก่อนเลือกแพ็กใหม่"
        : detail === "pass_active" || detail === "team_active" || detail === "duo_transition" || detail === "group_member"
          ? "แพ็กปัจจุบันยังไม่หมดอายุ"
          : "เปิดหน้าชำระเงินไม่สำเร็จ";
      setError(message);
    }
    setRefresh((value) => value + 1);
    setProcessing(null);
  }

  async function cancel(order: BillingOrder) {
    setProcessing("cancel");
    setError(null);
    try {
      await postJson<void>(`/billing/orders/${order.id}/cancel`, { expected_username: username });
    } catch (error) {
      const message = error instanceof ApiError && error.detail === "checkout_pending"
        ? "กำลังรอ Stripe ยืนยันยอด"
        : "ปิดรายการไม่สำเร็จ ลองอีกครั้ง";
      setError(message);
    } finally {
      setRefresh((value) => value + 1);
      setProcessing(null);
    }
  }

  async function claimPromo() {
    setProcessing("promo");
    setError(null);
    setClaimReceipt(null);
    try {
      const claimed = await claimFreeProPromo(username);
      setClaimReceipt({ expiresAt: claimed.expires_at, giftTier: null });
    } catch (err) {
      setError(getFreeProPromoError(err).message);
    } finally {
      setRefresh((value) => value + 1);
      setProcessing(null);
    }
  }

  async function claimGift(giftId: number) {
    setProcessing("gift");
    setError(null);
    setClaimReceipt(null);
    try {
      const claimed = await postJson<components["schemas"]["BillingPass"]>("/billing/gift/claim", { gift_id: giftId });
      setClaimReceipt({ expiresAt: claimed.expires_at, giftTier: claimed.tier });
      setSummary((prev) => prev?.gift?.id === giftId ? { ...prev, gift: null } : prev);
      window.dispatchEvent(new Event("activepasschange"));
    } catch (err) {
      const detail = err instanceof ApiError ? err.detail : null;
      const message = detail === "gift_expired" || detail === "gift_not_found"
        ? "หมดเวลารับของขวัญแล้ว"
        : detail === "gift_already_claimed"
          ? "บัญชีนี้รับของขวัญนี้ไปแล้ว"
          : detail === "group_member"
            ? "บัญชีนี้อยู่ในกลุ่มแล้ว"
            : detail === "duo_transition"
              ? "แพ็ก Duo เปลี่ยนไม่ได้ ต้องรอหมดอายุ"
              : detail === "higher_tier_active"
                ? "บัญชีนี้มีแพ็กที่ใช้งานอยู่แล้ว"
                : detail === "paid_pass_active"
                  ? "รับได้หลังวันที่ชำระเงินไว้หมดก่อน"
                  : "รับสิทธิ์ไม่สำเร็จ ลองอีกครั้ง";
      setError(message);
    } finally {
      setRefresh((value) => value + 1);
      setProcessing(null);
    }
  }

  const claimSuccess = claimReceipt && (claimReceipt.giftTier
    ? t("รับ {0} ฟรีแล้ว ใช้ได้ถึง {1}", tierNames[claimReceipt.giftTier], dateFormat.format(claimReceipt.expiresAt * 1000))
    : t("รับ Pro ฟรีแล้ว ใช้ได้ถึง {0}", dateFormat.format(claimReceipt.expiresAt * 1000)));
  const gift = summary?.gift;
  const giftCard = gift && (
    <PassGiftCard
      gift={gift}
      tierName={tierNames[gift.tier]}
      dateFormat={dateFormat}
      busy={busy}
      processing={processing}
      view={view}
      onClaim={(giftId) => void claimGift(giftId)}
      onRefresh={() => setRefresh((value) => value + 1)}
    />
  );

  function passLabel(pass: PrepaidPass) {
    return t("{0} · {1} วัน", tierNames[pass.tier], pass.days);
  }

  const paymentNotice = (
    <>
      {error && (
        <Alert>
          {t(error)}
          <button
            type="button"
            className="ml-2 min-h-7 font-semibold underline"
            onClick={() => { setError(null); setRefresh((value) => value + 1); }}
          >
            {t("เช็กสถานะ")}
          </button>
        </Alert>
      )}
      {!summary && !error && !guest && <p role="status" className="text-sm text-muted">{t("กำลังโหลด…")}</p>}
      {pending && (
        <div className="space-y-2 bg-bg p-3">
          <p role="status" className="text-sm text-ink">
            {passLabel(pending)} · {formatOrderMoney(pending.amount, normalizeCurrency(pending.currency, pending.payment_method), t)} · {t(statusMessages.pending)}
          </p>
          <div className="flex flex-wrap gap-2">
            {canResume && (
              <Button
                type="button"
                disabled={busy}
                variant="primary"
                onClick={() => void checkout(pending)}
              >
                <StableButtonLabel message="จ่ายต่อ" />
              </Button>
            )}
            <Button
              type="button"
              disabled={busy}
              onClick={() => void cancel(pending)}
            >
              <StableButtonLabel message="ปิดรายการ" />
            </Button>
          </div>
        </div>
      )}
    </>
  );

  if (view === "plans") {
    return (
      <main
        aria-labelledby={`${sectionId}-heading`}
        className="min-h-0 flex-1 overflow-y-auto bg-[radial-gradient(ellipse_at_top,var(--color-panel-2),transparent_32rem)] px-4 pt-3 pb-20 sm:px-6 sm:pt-6 lg:pb-24"
      >
        <div className={`mx-auto space-y-4 sm:space-y-6 ${new Set(allDisplayPackages.map((pass) => pass.tier)).size > 2 ? "max-w-6xl" : "max-w-4xl"}`}>
          <header className="space-y-2 px-2 text-center sm:space-y-3 sm:py-2">
            <h1
              ref={headingRef}
              id={`${sectionId}-heading`}
              tabIndex={-1}
              className="font-display text-3xl leading-tight font-extrabold tracking-tight text-ink outline-none sm:text-5xl"
            >
              {t("เลือกแพ็ก MiniDraft")}
            </h1>
            <p className="flex flex-wrap justify-center gap-x-2 text-sm text-muted sm:text-base">
              <span>
                {paymentMethod === "card"
                  ? t("ชำระผ่านบัตร / Apple Pay / Google Pay · ไม่ต่ออายุอัตโนมัติ")
                  : t("ชำระผ่าน PromptPay · ไม่ต่ออายุอัตโนมัติ")}
              </span>
              {!livemode && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{t("โหมดทดสอบ")}</span>
                </>
              )}
            </p>
          </header>
          {paymentNotice}
          {claimSuccess && (
            <p role="status" className="border border-transparent bg-good/10 px-4 py-2.5 text-center text-xs font-semibold text-good sm:text-sm">
              {claimSuccess}
            </p>
          )}
          {giftCard}
          {summary?.promo_claimable && summary.promo_expires_at && (
            <div className="mx-auto flex max-w-2xl flex-col gap-3 border border-transparent bg-gold/10 p-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-start gap-2.5">
                <Gift className="mt-0.5 size-4 shrink-0 text-gold" aria-hidden="true" />
                <div className="min-w-0 space-y-0.5">
                  <p className="font-display text-sm font-bold text-gold">{t("รับสิทธิ์ Pro ฟรี")}</p>
                  <p className="text-xs leading-relaxed text-ink">
                    {t(
                      "ปลดล็อกประวัติ {0} เกม, Pool {1} ชุด และวิเคราะห์ทีม (หมด {2})",
                      catalog.limits.paid_history,
                      catalog.limits.paid_hero_pools,
                      dateFormat.format(summary.promo_expires_at * 1000),
                    )}
                  </p>
                </div>
              </div>
              <Button
                type="button"
                disabled={busy}
                variant="primary" className="w-full shrink-0 sm:w-auto"
                onClick={() => void claimPromo()}
              >
                <span>{processing === "promo" ? t("กำลังรับสิทธิ์…") : t("รับสิทธิ์ Pro ฟรี")}</span>
              </Button>
            </div>
          )}
          {showPromoExpiringAlert && activePass && (
            <div className="mx-auto max-w-2xl border border-transparent bg-gold/15 px-4 py-3 text-center text-xs leading-relaxed text-ink sm:text-sm">
              <strong className="font-display text-gold">
                {t("Pro ฟรีหมดอายุใน {0} วัน ({1})", promoDaysLeft, dateFormat.format(activePass.expires_at * 1000))}
              </strong>
              {" — "}
              <span>{t("ข้อมูลไม่หาย · ต่อ Pro หลังหมดอายุ หรืออัปเป็น Duo/Business ได้เลย")}</span>
            </div>
          )}
          {(summary || guest) && !pending && (allDisplayPackages.length > 0 ? (
            <>
              {isOwnerAccount && (
                <p className="mx-auto max-w-2xl border border-plan-purple/50 bg-plan-purple/12 px-4 py-2 text-center text-xs text-plan-purple">
                  {t("มุมมอง Owner (ปิดชำระเงินไว้)")}
                </p>
              )}
              {activePass?.tier === "pro" && (
                <p className="mx-auto max-w-2xl border border-transparent bg-line px-4 py-2 text-center text-xs text-muted">
                  {t(
                    "ใช้ Pro อยู่ · ต่ออายุหลังหมดอายุ หรืออัปเป็น Duo/Business (แปลงวันเหลือเป็นโบนัส)",
                  )}
                </p>
              )}
              <fieldset
                className="relative mx-auto grid w-full max-w-md grid-cols-2 bg-bg/75 p-1"
                disabled={busy}
              >
                <legend className="sr-only">{t("ช่องทางชำระเงิน")}</legend>
                <span
                  aria-hidden="true"
                  className={`pointer-events-none absolute inset-y-1 left-1 w-[calc((100%-0.5rem)/2)] bg-gold/15 transition-transform duration-200 motion-reduce:transition-none ${paymentMethod === "promptpay" ? "" : "translate-x-full"}`}
                />
                {(["promptpay", "card"] as const).map((method) => (
                  <label key={method} className="relative min-w-0 cursor-pointer">
                    <input
                      className="peer sr-only"
                      type="radio"
                      name={`${sectionId}-payment-method`}
                      checked={paymentMethod === method}
                      onChange={() => {
                        setPaymentMethodOverride(method);
                        if (method === "card" && duration === 7) setDuration(30);
                      }}
                    />
                    <span className="flex min-h-10 items-center justify-center px-2 text-center text-xs font-semibold text-muted hover:text-ink peer-checked:text-gold peer-focus-visible:outline-2 peer-focus-visible:outline-gold peer-disabled:opacity-50 sm:text-sm">
                      {method === "promptpay" ? t("PromptPay · THB") : t("บัตร / Apple Pay · USD")}
                    </span>
                  </label>
                ))}
              </fieldset>
              {availableDurations.length > 0 && (() => {
                const durIdx = Math.max(0, availableDurations.indexOf(effectiveDuration));
                const durCols = availableDurations.length === 2 ? "grid-cols-2" : availableDurations.length === 1 ? "grid-cols-1" : "grid-cols-3";
                const durWidth = availableDurations.length === 2 ? "w-[calc((100%-0.5rem)/2)]" : availableDurations.length === 1 ? "w-[calc(100%-0.5rem)]" : "w-[calc((100%-0.5rem)/3)]";
                return (
              <fieldset
                className={`relative mx-auto grid w-full max-w-sm ${durCols} bg-bg/75 p-1`}
                disabled={busy}
              >
                <legend className="sr-only">{t("ระยะเวลาแพ็ก")}</legend>
                <span
                  aria-hidden="true"
                  className={`pointer-events-none absolute inset-y-1 left-1 ${durWidth} bg-gold/15 transition-transform duration-200 motion-reduce:transition-none`}
                  style={{ transform: `translateX(${durIdx * 100}%)` }}
                />
                {availableDurations.map((days) => (
                  <label key={days} className="relative min-w-0 cursor-pointer">
                    <input
                      className="peer sr-only"
                      type="radio"
                      name={`${sectionId}-duration`}
                      checked={effectiveDuration === days}
                      onChange={() => setDuration(days)}
                    />
                    <span className="flex min-h-10 items-center justify-center gap-1.5 px-2 text-sm font-semibold text-muted hover:text-ink peer-checked:text-gold peer-focus-visible:outline-2 peer-focus-visible:outline-gold peer-disabled:opacity-50">
                      <span>{t("{0} วัน", days)}</span>
                      {days === 90 && maxSavingsPct > 0 && (
                        <span className="border border-transparent bg-good/15 px-1.5 py-0.5 font-mono text-[10px] leading-none font-bold text-good">
                          -{maxSavingsPct}%
                        </span>
                      )}
                    </span>
                  </label>
                ))}
              </fieldset>
                );
              })()}
              <div className={displayPackages.length > 2
                ? "grid gap-3 sm:grid-cols-2 sm:gap-5 lg:grid-cols-3"
                : displayPackages.length === 2 ? "grid gap-3 sm:grid-cols-2 sm:gap-5" : "mx-auto grid max-w-md"}>
                {displayPackages.map((pass) => {
                  const name = tierNames[pass.tier];
                  const details = tierDetails[pass.tier];
                  const copy = tierCopy(pass.tier, catalog.limits);
                  const Icon = details.Icon;
                  const method = normalizePaymentMethod(pass.payment_method);
                  const currency = normalizeCurrency(pass.currency, method);
                  const monthly = activeMethodPackages.find((candidate) => candidate.tier === pass.tier && candidate.days === 30);
                  const savingsMinor = monthly && pass.days === 90 ? monthly.amount * 3 - pass.amount : 0;
                  const isCurrentTier = !isOwnerAccount && activePass?.tier === pass.tier;
                  const isLockedCurrentTier =
                    isCurrentTier && !packages.some(
                      (candidate) =>
                        candidate.tier === pass.tier &&
                        candidate.days === pass.days &&
                        normalizePaymentMethod(candidate.payment_method) === method,
                    );
                  return (
                    <article
                      key={`${pass.tier}-${method}`}
                      aria-labelledby={`${sectionId}-${pass.tier}`}
                      className={`clip-chamfer surface-card flex min-w-0 flex-col border bg-panel bg-linear-to-b to-transparent p-4 shadow-[0_16px_36px_-24px_#000] sm:p-6 ${details.cardClass}`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-3">
                          <div className={`clip-chamfer-sm grid size-10 shrink-0 place-items-center border ${details.iconClass}`}>
                            <Icon className="size-5" aria-hidden="true" />
                          </div>
                          <div className="min-w-0">
                            <h2 id={`${sectionId}-${pass.tier}`} className="font-brand text-xl leading-tight font-bold tracking-wide text-ink sm:text-2xl">{name}</h2>
                            <p className="text-sm text-muted">{translateMessage(t, copy.description)}</p>
                          </div>
                        </div>
                        <div className="flex shrink-0 flex-col items-end gap-1">
                          {isCurrentTier && (
                            <span className="border border-transparent bg-good/15 px-2 py-0.5 font-display text-[11px] font-bold tracking-wide whitespace-nowrap text-good">
                              {t("ใช้อยู่")}
                            </span>
                          )}
                          {details.badge && !isCurrentTier && (
                            <span className={`border px-2 py-0.5 font-display text-[11px] font-bold tracking-wide whitespace-nowrap ${details.badgeClass ?? ""}`}>
                              {t(details.badge)}
                            </span>
                          )}
                        </div>
                      </div>
                      <p className="mt-4 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 sm:mt-5">
                        <span className="font-mono text-3xl leading-none font-bold tracking-tight text-ink tabular-nums sm:text-4xl">
                          {currency === "usd" ? `$${formatMajorValue(pass.amount, currency)}` : formatMajorValue(pass.amount, currency)}
                        </span>
                        <span className="text-sm text-muted">
                          {currency === "usd" ? "USD" : t("บาท")} / {t("{0} วัน", pass.days)}
                        </span>
                      </p>
                      <p className="mt-1.5 flex min-h-5 flex-wrap items-center gap-x-2 text-xs leading-5">
                        {savingsMinor > 0 && (
                          <span className="font-semibold text-good">{formatSavingsMoney(savingsMinor, currency, t)}</span>
                        )}
                        {savingsMinor > 0 && copy.seats > 1 && (
                          <span aria-hidden="true" className="text-dim">·</span>
                        )}
                        {copy.seats > 1 && (
                          <span className="font-mono text-muted">
                            {formatPerSeatMoney(pass.amount, copy.seats, pass.days, currency, t)}
                          </span>
                        )}
                      </p>
                      {isLockedCurrentTier ? (
                        <Button
                          type="button"
                          disabled
                          settled fullWidth className="mt-3 text-muted"
                        >
                          <span>{t("แพ็กเกจปัจจุบัน")}</span>
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          disabled={busy || isOwnerAccount}
                          variant="primary" fullWidth className={`mt-3 ${pass.tier === "duo" ? "bg-good!" : pass.tier === "business" ? "bg-blue!" : ""}`}
                          onClick={() => {
                            if (guest) onRequireAuth?.();
                            else if (!isOwnerAccount) void checkout(pass);
                          }}
                        >
                          <span>
                            {processing === pass.tier
                              ? t("กำลังเปิดหน้าชำระเงิน…")
                              : activePass?.tier === "pro"
                                ? t("อัปเกรดเป็น {0}", name)
                                : t("เลือก {0}", name)}
                          </span>
                          <ArrowRight className="size-4 shrink-0" aria-hidden="true" />
                        </Button>
                      )}
                      <ul className="mt-4 space-y-2 border-t border-line-strong/70 pt-3 text-sm text-ink sm:mt-5 sm:pt-4">
                        {copy.benefits.map((benefit) => (
                          <li key={typeof benefit === "string" ? benefit : benefit[0]} className="flex items-start gap-2">
                            <Check className="mt-0.5 size-4 shrink-0 text-good" aria-hidden="true" />
                            <span>{translateMessage(t, benefit)}</span>
                          </li>
                        ))}
                      </ul>
                    </article>
                  );
                })}
              </div>

              <PlanComparisonTable />

              <p className="text-center text-xs text-muted">
                {t("หมดอายุแล้วกลับเป็น Free ข้อมูลไม่หาย")}
              </p>
            </>
          ) : (
            <p role="status" className="bg-panel p-4 text-sm text-muted">
              {t("ซื้อแพ็กได้อีกครั้งหลังหมดอายุ")}
            </p>
          ))}
        </div>
      </main>
    );
  }

  return (
    <section aria-labelledby={`${sectionId}-heading`} className="clip-chamfer surface-card border border-line/60 bg-panel">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-linear-to-r from-good/10 to-transparent p-4 sm:p-5">
        <div className="flex min-w-0 items-center gap-3">
          <div className="clip-chamfer-sm grid size-10 shrink-0 place-items-center border border-transparent bg-good/10 text-good">
            <CreditCard className="size-5" aria-hidden="true" />
          </div>
          <h2 id={`${sectionId}-heading`} className="font-brand text-lg font-bold tracking-wide text-ink">
            {t("แพ็กและการชำระเงิน")}
          </h2>
        </div>
        {!livemode && (
          <span className="clip-chamfer-sm border border-transparent bg-line px-2 py-0.5 font-mono text-[11px] text-muted">
            {t("โหมดทดสอบ")}
          </span>
        )}
      </header>
      <div className="space-y-4 p-4 sm:p-5">
      {summary && (
        <div aria-live="polite" className="space-y-1">
          <p className="text-xs text-muted">{t("แพ็กปัจจุบัน")}</p>
          <p className="font-display text-base font-bold text-ink">
            {isOwnerAccount ? "Owner" : activePass ? tierNames[activePass.tier] : "Free"}
          </p>
          {isOwnerAccount ? (
            <p className="text-sm font-semibold text-gold">
              {t("สิทธิ์เจ้าของระบบ · ปลดล็อกทุกฟีเจอร์ถาวร")}
            </p>
          ) : (
            activePass && (
              <p className="text-sm font-semibold text-good">
                {t("ใช้ได้ถึง {0}", dateFormat.format(activePass.expires_at * 1000))}
              </p>
            )
          )}
          {!isOwnerAccount &&
            activePass &&
            (activePass.tier === "duo" || activePass.tier === "business") &&
            activePass.is_owner && (
              <p className="pt-0.5 text-xs text-blue">
                <a href="#team-setup" className="font-semibold underline underline-offset-2 hover:text-ink">
                  {t("จัดการสมาชิกและเริ่มใช้งานทีมด้านล่าง")}
                </a>
              </p>
            )}
        </div>
      )}
      {showPromoExpiringAlert && activePass && (
        <div className="space-y-1.5 border border-transparent bg-gold/15 p-3 text-xs leading-relaxed text-ink">
          <p className="font-display font-bold text-gold">
            {t("Pro ฟรีหมดอายุใน {0} วัน ({1})", promoDaysLeft, dateFormat.format(activePass.expires_at * 1000))}
          </p>
          <p>{t("ข้อมูลไม่หาย · ต่อ Pro หลังหมดอายุ หรืออัปเป็น Duo/Business ได้เลย")}</p>
        </div>
      )}
      {paymentNotice}
      {claimSuccess && (
        <p role="status" className="text-xs font-semibold text-good">
          {claimSuccess}
        </p>
      )}
      {giftCard}
      {summary?.promo_claimable && summary.promo_expires_at && (
        <div className="space-y-2.5 border border-transparent bg-gold/10 p-3.5">
          <div className="flex items-start gap-2.5">
            <Gift className="mt-0.5 size-4 shrink-0 text-gold" aria-hidden="true" />
            <div className="min-w-0 flex-1 space-y-1">
              <p className="font-display text-sm font-bold text-gold">{t("รับสิทธิ์ Pro ฟรี")}</p>
              <p className="text-xs leading-relaxed text-ink">
                {t(
                  "ปลดล็อกประวัติ {0} เกม, Pool {1} ชุด และวิเคราะห์ทีม (หมด {2})",
                  catalog.limits.paid_history,
                  catalog.limits.paid_hero_pools,
                  dateFormat.format(summary.promo_expires_at * 1000),
                )}
              </p>
            </div>
          </div>
          <Button
            type="button"
            disabled={busy}
            variant="primary" className="w-full sm:w-auto"
            onClick={() => void claimPromo()}
          >
            <span>{processing === "promo" ? t("กำลังรับสิทธิ์…") : t("รับสิทธิ์ Pro ฟรี")}</span>
          </Button>
        </div>
      )}
      {isOwnerAccount && !pending && (
        <ButtonLink
          href="/plans"
          onClick={(e) => handleSpaLinkClick(e, "/plans")}
          className="w-full bg-plan-purple/12 text-plan-purple hover:bg-plan-purple/20 sm:w-auto"
        >
          <span>{t("ดูหน้าแพ็กเกจ")}</span>
          <ArrowRight className="size-4 shrink-0" aria-hidden="true" />
        </ButtonLink>
      )}
      {!isOwnerAccount && !pending && (packages.length > 0 ? (
        <ButtonLink
          href="/plans"
          onClick={(e) => handleSpaLinkClick(e, "/plans")}
          variant="secondary" className="w-full sm:w-auto"
        >
          <StableButtonLabel message={activePass ? "จัดการ / เปลี่ยนแพ็ก" : "ดูแพ็ก"} alternatives={["จัดการ / เปลี่ยนแพ็ก", "ดูแพ็ก"]} />
          <ArrowRight className="size-4 shrink-0" aria-hidden="true" />
        </ButtonLink>
      ) : activePass && (
        <p className="text-xs text-muted">{t("ต่ออายุ/เปลี่ยนแพ็กได้หลังหมดอายุ")}</p>
      ))}
      {summary?.orders.some((order) => order.status !== "pending") && (() => {
        const completedOrders = summary.orders.filter((order) => order.status !== "pending");
        const visibleOrders = showAllOrders ? completedOrders : completedOrders.slice(0, 5);
        return (
        <div className="border-t border-line pt-3">
          <h3 className="text-sm font-semibold text-ink">{t("รายการล่าสุด")}</h3>
          <ul aria-label={t("รายการล่าสุด")} className="divide-y divide-line">
            {visibleOrders.map((order) => (
              <li key={order.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2 text-xs text-muted">
                <span className="font-mono tabular-nums">
                  {passLabel(order)} · {formatOrderMoney(order.amount, normalizeCurrency(order.currency, order.payment_method), t)}
                </span>
                <span className="flex items-center gap-1.5 font-mono tabular-nums">
                  <span className={`border px-1.5 py-0.5 text-[10px] font-semibold ${order.status === "paid" ? "border-transparent bg-good/10 text-good" : "border-transparent bg-line text-muted"}`}>
                    {t(statusMessages[order.status])}
                  </span>
                  {order.paid_at && <span>{dateFormat.format(order.paid_at * 1000)}</span>}
                </span>
              </li>
            ))}
          </ul>
          {completedOrders.length > 5 && (
            <button
              type="button"
              onClick={() => setShowAllOrders((prev) => !prev)}
              className="mt-2 inline-flex min-h-7 items-center border border-transparent bg-line px-2.5 text-xs font-semibold text-ink hover:bg-line-strong hover:text-gold"
            >
              {showAllOrders ? t("ย่อรายการ") : t("ดูทั้งหมด ({0})", completedOrders.length)}
            </button>
          )}
        </div>
        );
      })()}
      </div>
    </section>
  );
}
