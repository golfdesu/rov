import { CirclePlay, Crown, Gift, LogIn, Menu, User, X } from "@keyline-icons/react/sharp";
import { Activity, lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { TABS, tabPath, visibleTabs, initialTab, type DraftToolModal, type Tab } from "./appTabs";
import { AppBottomNav } from "./components/AppBottomNav";
import { AppDock } from "./components/AppDock";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { MiniDraftLogo } from "./components/MiniDraftLogo";
import { FREE_RANK_POOL_LANE_LIMIT, RANK_POOL_LANE_LIMIT } from "./components/rankPoolLimits";
import { StableButtonLabel } from "./components/StableButtonLabel";
import { useDraft } from "./hooks/useDraft";
import { useLanguage } from "./i18n/language";
import type { AuthUser, PricingSurveyChoice } from "./types/auth";
import { DRAFT_STORAGE_PREFIX } from "./utils/appStorage";
import { accountLabel } from "./utils/auth";
import { computeTransitionDir, handleSpaLinkClick, type TransitionDir } from "./utils/navigation";
import { useAppUpdateAvailable } from "./utils/pwa";
import { Button } from "./components/ui/Button";

const loadDraftBoardView = () => import("./components/DraftBoardView");
const loadPracticeDraftView = () => import("./components/PracticeDraftView");
const loadRankAssistantView = () => import("./components/RankAssistantView");
const loadTierListView = () => import("./components/TierListView");
const loadLiveRoomView = () => import("./components/room/LiveRoomView");
const loadScrimDashboardView = () => import("./components/ScrimDashboardView");

const DraftBoardView = lazy(() =>
  loadDraftBoardView().then((m) => ({ default: m.DraftBoardView })),
);

if (typeof window !== "undefined" && initialTab() === "draft") {
  void loadDraftBoardView();
}

const AdminDashboardView = lazy(() =>
  import("./components/AdminDashboardView").then((m) => ({ default: m.AdminDashboardView })),
);
const BillingSandbox = lazy(() =>
  import("./components/BillingSandbox").then((m) => ({ default: m.BillingSandbox })),
);
const PracticeDraftView = lazy(() =>
  loadPracticeDraftView().then((m) => ({ default: m.PracticeDraftView })),
);
const RankAssistantView = lazy(() =>
  loadRankAssistantView().then((m) => ({ default: m.RankAssistantView })),
);
const ProfileView = lazy(() =>
  import("./components/ProfileView").then((m) => ({ default: m.ProfileView })),
);
const TierListView = lazy(() =>
  loadTierListView().then((m) => ({ default: m.TierListView })),
);
const ScrimDashboardView = lazy(() =>
  loadScrimDashboardView().then((m) => ({ default: m.ScrimDashboardView })),
);
const LiveRoomView = lazy(() =>
  loadLiveRoomView().then((m) => ({ default: m.LiveRoomView })),
);

const KEEP_ALIVE_TABS: ReadonlySet<Tab> = new Set<Tab>(["draft", "rank", "tier", "practice"]);

interface NavigatorWithHints extends Navigator {
  deviceMemory?: number;
  connection?: { saveData?: boolean; effectiveType?: string };
}

function isLowMemoryDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  const mem = (navigator as NavigatorWithHints).deviceMemory;
  return typeof mem === "number" && mem <= 2;
}

function shouldSkipIdlePreload(): boolean {
  if (typeof navigator === "undefined") return false;
  const nav = navigator as NavigatorWithHints;
  if (nav.connection?.saveData) return true;
  const eff = nav.connection?.effectiveType;
  if (eff === "2g" || eff === "slow-2g") return true;
  return isLowMemoryDevice();
}

function preloadTab(tab: Tab): void {
  if (tab === "draft") void loadDraftBoardView();
  else if (tab === "rank") void loadRankAssistantView();
  else if (tab === "tier") void loadTierListView();
  else if (tab === "practice") void loadPracticeDraftView();
  else if (tab === "room") void loadLiveRoomView();
  else if (tab === "analytics") void loadScrimDashboardView();
}

export interface WorkspaceProps {
  tab: Tab;
  selectTab: (next: Tab) => void;
  authUser: AuthUser | null;
  isAdmin: boolean;
  authLoading: boolean;
  sandboxBilling: boolean;
  freePromoUntil: number | null;
  pricingSurveyChoice: PricingSurveyChoice | null;
  willingNudgeDismissed: boolean;
  onDismissWillingNudge: () => void;
  activeDraftTool: DraftToolModal | null;
  onCloseDraftTool: () => void;
  onOpenHeroPools: () => void;
  unreadInbox: number;
  onOpenInbox: () => void;
  disableShortcuts: boolean;
  onOpenAuthModal: () => void;
  onOpenGuide: () => void;
  onOpenMobileDrawer: () => void;
  onSaveDisplayName: (displayName: string) => Promise<void>;
  onSaveUsername: (username: string) => Promise<void>;
}

export function Workspace({
  tab,
  selectTab,
  authUser,
  isAdmin,
  authLoading,
  sandboxBilling,
  freePromoUntil,
  pricingSurveyChoice,
  willingNudgeDismissed,
  onDismissWillingNudge,
  activeDraftTool,
  onCloseDraftTool,
  onOpenHeroPools,
  unreadInbox,
  onOpenInbox,
  disableShortcuts,
  onOpenAuthModal,
  onOpenGuide,
  onOpenMobileDrawer,
  onSaveDisplayName,
  onSaveUsername,
}: WorkspaceProps) {
  const { language, t } = useLanguage();
  const updateAvailable = useAppUpdateAvailable();
  const [nowMs, setNowMs] = useState(Date.now);
  const isAuthenticated = authUser !== null;
  const accountName = isAuthenticated ? accountLabel(authUser) : "";
  const scope = isAuthenticated ? `user:${authUser.username}` : "guest";
  const showFreePromoBadge = Boolean(
    sandboxBilling &&
      !authLoading &&
      !authUser?.is_paid &&
      freePromoUntil &&
      freePromoUntil * 1000 > nowMs,
  );
  useEffect(() => {
    if (!showFreePromoBadge || !freePromoUntil) return;
    const wait = Math.max(0, freePromoUntil * 1000 - Date.now());
    const timer = window.setTimeout(() => setNowMs(Date.now()), Math.min(wait, 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [showFreePromoBadge, freePromoUntil, nowMs]);
  const showFreePromoExpiryWarning = Boolean(
    sandboxBilling &&
      !authLoading &&
      !isAdmin &&
      authUser?.pass_source === "promo_free" &&
      authUser.pass_expires_at &&
      authUser.pass_expires_at * 1000 > nowMs &&
      authUser.pass_expires_at * 1000 - nowMs <= 4 * 86_400_000,
  );
  const promoDisplayTimestamp = showFreePromoBadge
    ? freePromoUntil
    : showFreePromoExpiryWarning
      ? (authUser?.pass_expires_at ?? null)
      : null;
  const freePromoShortDate = promoDisplayTimestamp
    ? new Intl.DateTimeFormat(language === "th" ? "th-TH" : "en-GB", {
        day: "numeric",
        month: "short",
        timeZone: "Asia/Bangkok",
      }).format(promoDisplayTimestamp * 1000)
    : "";
  const showWillingPromoNudge = Boolean(
    isAuthenticated &&
      pricingSurveyChoice === "willing" &&
      showFreePromoBadge &&
      !willingNudgeDismissed &&
      tab !== "rank" &&
      tab !== "profile" &&
      tab !== "plans",
  );
  const isProfileTab = tab === "profile";
  const profileButtonClass = isAdmin
    ? isProfileTab
      ? "border-plan-purple bg-plan-purple/20 text-plan-purple"
      : "border-transparent bg-plan-purple/12 text-plan-purple hover:bg-plan-purple/20"
    : authUser?.pass_tier === "business"
      ? isProfileTab
        ? "border-transparent bg-blue/20 text-blue"
        : "border-transparent bg-blue/12 text-blue hover:bg-blue/20"
      : authUser?.pass_tier === "duo"
        ? isProfileTab
          ? "border-transparent bg-good/20 text-good"
          : "border-transparent bg-good/12 text-good hover:bg-good/20"
        : authUser?.pass_tier === "pro"
          ? isProfileTab
            ? "border-transparent bg-gold/20 text-gold"
            : "border-transparent bg-gold/12 text-gold hover:bg-gold/20"
          : isProfileTab
            ? "border-transparent bg-gold/10 text-gold"
            : "border-transparent bg-line text-ink hover:bg-line-strong hover:text-gold";

  const handleOpenPromo = () => {
    if (isAuthenticated) {
      selectTab("profile");
    } else {
      onOpenAuthModal();
    }
  };
  const activeTabLabel = t(
    tab === "profile"
      ? "โปรไฟล์"
      : tab === "plans"
        ? "แพ็ก"
        : tab === "analytics"
          ? "วิเคราะห์ซ้อมทีม"
          : tab === "admin"
            ? "สถิติระบบ"
            : tab === "tier"
            ? "Tier List"
            : tab === "room"
              ? "ห้องดราฟต์สด"
              : TABS.find((item) => item.key === tab)?.label ?? "กระดานดราฟต์",
  );

  // Unified Draft Machine isolated per user account (or local-only in Guest mode)
  const [assistantEnabled, setAssistantEnabled] = useState(true);
  const maxKeepAlive = isLowMemoryDevice() ? 2 : KEEP_ALIVE_TABS.size;
  const [visitedTabs, setVisitedTabs] = useState<Tab[]>(() =>
    KEEP_ALIVE_TABS.has(tab) ? [tab] : [],
  );
  useEffect(() => {
    if (!KEEP_ALIVE_TABS.has(tab)) return;
    setVisitedTabs((prev) => {
      if (prev[prev.length - 1] === tab && prev.length <= maxKeepAlive) return prev;
      const next = [...prev.filter((t) => t !== tab), tab];
      return next.length > maxKeepAlive ? next.slice(next.length - maxKeepAlive) : next;
    });
  }, [tab, maxKeepAlive]);

  useEffect(() => {
    if (shouldSkipIdlePreload()) return;
    const warm = () => {
      void loadDraftBoardView();
      void loadRankAssistantView();
      void loadTierListView();
      void loadPracticeDraftView();
    };
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(warm, { timeout: 2000 });
      return () => window.cancelIdleCallback(id);
    }
    const timer = window.setTimeout(warm, 1200);
    return () => window.clearTimeout(timer);
  }, []);

  const [transition, setTransition] = useState<{
    tab: Tab;
    leaving: Tab | null;
    dir: TransitionDir;
    seq: number;
  }>({ tab, leaving: null, dir: "none", seq: 0 });
  if (transition.tab !== tab) {
    const prev = transition.tab;
    const reduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const dir = computeTransitionDir(tabPath(prev), tabPath(tab));
    const isMobile = typeof window !== "undefined" && window.innerWidth < 1024;
    setTransition({
      tab,
      leaving: isMobile && !reduced && KEEP_ALIVE_TABS.has(prev) ? prev : null,
      dir,
      seq: transition.seq + 1,
    });
  }
  const leavingTab = transition.leaving;

  const hasDraft = tab === "draft" || leavingTab === "draft" || visitedTabs.includes("draft");
  const hasRank = tab === "rank" || leavingTab === "rank" || visitedTabs.includes("rank");
  const hasTier = tab === "tier" || leavingTab === "tier" || visitedTabs.includes("tier");
  const hasPractice = tab === "practice" || leavingTab === "practice" || visitedTabs.includes("practice");

  const draft = useDraft({
    storageKey: `${DRAFT_STORAGE_PREFIX}:${scope}`,
    persistSession: isAuthenticated,
    waitForPoolContext: true,
    predictUnlimited: Boolean(authUser?.is_paid),
    enabled: tab === "draft" && assistantEnabled,
    personalHistoryLimit: authUser?.draft_history_limit ?? (sandboxBilling && !authUser ? 3 : undefined),
  });

  const navTabs = visibleTabs(sandboxBilling);
  const paneRefs = useRef<Partial<Record<Tab, HTMLDivElement | null>>>({});
  const otherPaneRef = useRef<HTMLDivElement | null>(null);
  const lastAnimatedSeqRef = useRef(0);
  const setPaneRef = (key: Tab) => (node: HTMLDivElement | null) => {
    paneRefs.current[key] = node;
  };
  useLayoutEffect(() => {
    const { seq, dir, tab: nextTab, leaving } = transition;
    if (seq === 0 || lastAnimatedSeqRef.current === seq) return;
    lastAnimatedSeqRef.current = seq;
    const reduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) return;

    for (const node of Object.values(paneRefs.current)) {
      node?.getAnimations?.().forEach((a) => a.cancel());
    }
    otherPaneRef.current?.getAnimations?.().forEach((a) => a.cancel());

    const inEl = KEEP_ALIVE_TABS.has(nextTab) ? paneRefs.current[nextTab] : otherPaneRef.current;
    const outEl = leaving && KEEP_ALIVE_TABS.has(leaving) ? paneRefs.current[leaving] : null;
    if (!inEl || typeof inEl.animate !== "function") return;

    const mobile = typeof window !== "undefined" && window.innerWidth < 1024;
    let inAnim: Animation;
    let outAnim: Animation | null = null;

    if (mobile) {
      const opts: KeyframeAnimationOptions = {
        duration: dir === "none" ? 160 : 300,
        easing: "cubic-bezier(0.32, 0.72, 0, 1)",
        fill: "both",
      };
      if (dir === "right") {
        outAnim = outEl?.animate(
          [{ transform: "translate3d(0, 0, 0)" }, { transform: "translate3d(-100%, 0, 0)" }],
          opts,
        ) ?? null;
        inAnim = inEl.animate(
          [{ transform: "translate3d(100%, 0, 0)" }, { transform: "translate3d(0, 0, 0)" }],
          opts,
        );
      } else if (dir === "left") {
        outAnim = outEl?.animate(
          [{ transform: "translate3d(0, 0, 0)" }, { transform: "translate3d(100%, 0, 0)" }],
          opts,
        ) ?? null;
        inAnim = inEl.animate(
          [{ transform: "translate3d(-100%, 0, 0)" }, { transform: "translate3d(0, 0, 0)" }],
          opts,
        );
      } else {
        outAnim = outEl?.animate([{ opacity: 1 }, { opacity: 0 }], opts) ?? null;
        inAnim = inEl.animate([{ opacity: 0 }, { opacity: 1 }], opts);
      }
    } else {
      const inOpts: KeyframeAnimationOptions = {
        duration: 140,
        easing: "cubic-bezier(0.16, 1, 0.3, 1)",
        fill: "both",
      };
      if (dir === "right") {
        inAnim = inEl.animate(
          [
            { opacity: 0, transform: "translate3d(20px, 0, 0)" },
            { opacity: 1, transform: "translate3d(0, 0, 0)" },
          ],
          inOpts,
        );
      } else if (dir === "left") {
        inAnim = inEl.animate(
          [
            { opacity: 0, transform: "translate3d(-20px, 0, 0)" },
            { opacity: 1, transform: "translate3d(0, 0, 0)" },
          ],
          inOpts,
        );
      } else {
        inAnim = inEl.animate([{ opacity: 0 }, { opacity: 1 }], inOpts);
      }
    }

    inAnim.onfinish = () => {
      inAnim.cancel();
      outAnim?.cancel();
      setTransition((cur) => (cur.seq === seq ? { ...cur, leaving: null } : cur));
    };
  }, [transition]);

  const paneClass = (key: Tab) =>
    tab === key
      ? "absolute inset-0 z-10 flex min-h-0 min-w-0 flex-col overflow-hidden bg-bg"
      : leavingTab === key
        ? "absolute inset-0 z-0 flex min-h-0 min-w-0 flex-col overflow-hidden bg-bg pointer-events-none"
        : "hidden";
  useEffect(() => {
    if (disableShortcuts) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      const tabs = visibleTabs(sandboxBilling);
      if (tabs.length === 0) return;
      const currentIdx = tabs.findIndex((item) => item.key === tab);
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        const base = currentIdx >= 0 ? currentIdx : 0;
        selectTab(tabs[(base - 1 + tabs.length) % tabs.length].key);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        const base = currentIdx >= 0 ? currentIdx : -1;
        selectTab(tabs[(base + 1) % tabs.length].key);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [disableShortcuts, sandboxBilling, tab, selectTab]);

  // Draft boards keep the whole phone height for the hero grid, so the menu moves into the header there.
  const boardTab = tab === "draft" || tab === "practice" || tab === "room";

  return (
    <div className="flex h-dvh max-h-dvh flex-col overflow-hidden bg-bg">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {/* Mobile slim glass header */}
        <header className="relative z-10 shrink-0 border-b border-line bg-panel/95 lg:hidden" aria-label={t("โหมด")}>
          <div className="mx-auto flex items-center justify-between gap-2 px-3 py-2">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <a
                href="/"
                onClick={(event) => handleSpaLinkClick(event, "/")}
                aria-label="MiniDraft Home"
                className="inline-flex min-h-8 shrink-0 items-center gap-1.5 text-left transition-opacity hover:opacity-85 focus-visible:outline-2 focus-visible:outline-gold"
              >
                <MiniDraftLogo className="h-6 w-6 shrink-0" />
              </a>
              <span className="min-w-0 truncate font-display text-sm font-bold text-ink">
                {activeTabLabel}
              </span>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {showFreePromoBadge ? (
                <Button
                  type="button"
                  onClick={handleOpenPromo}
                  variant="secondary" size="sm" bold className="max-sm:hidden whitespace-nowrap px-3"
                >
                  <Gift className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{t("รับ Pro ฟรีถึง {0}", freePromoShortDate)}</span>
                </Button>
              ) : showFreePromoExpiryWarning && (
                <Button
                  type="button"
                  onClick={() => selectTab("plans")}
                  variant="secondary" size="sm" bold className="max-sm:hidden whitespace-nowrap px-3"
                >
                  <Gift className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{t("Pro ฟรีหมดอายุ {0} · ต่อแพ็ก", freePromoShortDate)}</span>
                </Button>
              )}
              {authLoading ? null : isAuthenticated ? (
                <a
                  href="/profile"
                  onClick={(e) => handleSpaLinkClick(e, "/profile")}
                  aria-label={t("เปิดโปรไฟล์ของ {0}", accountName)}
                  aria-current={tab === "profile" ? "page" : undefined}
                  title={t("เปิดโปรไฟล์ของ {0}", accountName)}
                  className={`inline-flex min-h-8 items-center gap-1.5 clip-chamfer-sm border px-3 font-mono text-[11px] font-bold whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-gold ${profileButtonClass}`}
                >
                  {isAdmin ? (
                    <Crown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  ) : (
                    <User className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  )}
                  <span className="max-w-[76px] truncate sm:max-w-[120px]">{accountName}</span>
                </a>
              ) : (
                <Button
                  type="button"
                  onClick={onOpenAuthModal}
                  variant="secondary" size="sm" bold className="whitespace-nowrap px-3"
                >
                  <LogIn className="h-3.5 w-3.5 shrink-0" />
                  <span><StableButtonLabel message="เข้าสู่ระบบ" /></span>
                </Button>
              )}
              <button
                type="button"
                onClick={onOpenGuide}
                aria-label={t("คู่มือการใช้งาน")}
                title={t("คู่มือการใช้งาน")}
                className="inline-flex h-8 min-w-8 items-center justify-center gap-1.5 clip-chamfer-sm border border-transparent bg-panel-2 text-ink transition-colors hover:bg-line-strong hover:text-gold sm:px-3"
              >
                <CirclePlay className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="hidden text-xs font-semibold sm:inline">{t("วิดีโอสอน")}</span>
              </button>
              {boardTab && (
                <button
                  type="button"
                  onClick={onOpenMobileDrawer}
                  aria-label={unreadInbox > 0 ? t("เปิดเมนูเพิ่มเติม · มีข้อความใหม่") : t("เปิดเมนูเพิ่มเติม")}
                  title={t("เมนูเพิ่มเติม")}
                  className="relative inline-flex size-8 items-center justify-center clip-chamfer-sm bg-panel-2 text-ink transition-colors hover:bg-line-strong hover:text-gold"
                >
                  <Menu className="size-4 shrink-0" aria-hidden="true" />
                  {unreadInbox > 0 && (
                    <span aria-hidden="true" className="absolute top-1 right-1 size-1.5 rounded-full bg-red" />
                  )}
                </button>
              )}
            </div>
          </div>
          {showFreePromoBadge ? (
            <Button
              type="button"
              onClick={handleOpenPromo}
              variant="secondary" size="sm" bold fullWidth className="sm:hidden"
            >
              <Gift className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>{t("รับ Pro ฟรีถึง {0}", freePromoShortDate)}</span>
              <span aria-hidden="true">·</span>
              <span className="underline underline-offset-2">{t("กดรับเลย")}</span>
            </Button>
          ) : showFreePromoExpiryWarning && (
            <Button
              type="button"
              onClick={() => selectTab("plans")}
              variant="secondary" size="sm" bold fullWidth className="sm:hidden"
            >
              <Gift className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>{t("Pro ฟรีหมดอายุ {0} · ต่อแพ็ก", freePromoShortDate)}</span>
            </Button>
          )}
        </header>

        {/* Cross-viewport promo nudge & app update banners */}
        {showWillingPromoNudge && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-gold/30 bg-gold/10 px-3 py-1.5 text-xs text-ink sm:px-4">
            <div className="flex min-w-0 items-center gap-2">
              <Gift className="h-3.5 w-3.5 shrink-0 text-gold" aria-hidden="true" />
              <span className="min-w-0">
                {t("คุณเคยแจ้งสนใจแพ็กเกจ — ตอนนี้รับ Pro ฟรีได้ถึง {0} เพื่อปลดล็อก 500 เกม & วิเคราะห์ซ้อมทีม", freePromoShortDate)}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                type="button"
                onClick={() => selectTab("plans")}
                variant="primary" size="sm"
              >
                {t("รับ Pro ฟรีเลย")}
              </Button>
              <button
                type="button"
                onClick={onDismissWillingNudge}
                aria-label={t("ปิด")}
                className="inline-flex h-7 w-7 items-center justify-center clip-chamfer-sm border border-transparent bg-panel-2 text-muted hover:text-ink"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}
        {updateAvailable && (
          <div role="status" className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-gold/30 bg-gold/10 px-3 py-1.5 text-xs text-ink sm:px-4">
            <span className="min-w-0">{t("มีเวอร์ชันใหม่")}</span>
            <Button
              type="button"
              onClick={() => window.location.reload()}
              variant="primary" size="sm" className="shrink-0"
            >
              {t("รีโหลด")}
            </Button>
          </div>
        )}

      <ErrorBoundary resetKey={`${tab}:${scope}`}>
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden contain-[layout_paint]">
        {hasDraft && (
          <div ref={setPaneRef("draft")} className={paneClass("draft")} aria-hidden={tab !== "draft" || undefined}>
          <Activity mode={tab === "draft" || leavingTab === "draft" ? "visible" : "hidden"}>
            <Suspense fallback={null}>
              <DraftBoardView
                key={`draft:${scope}`}
                draft={draft}
                teamHistoryUsername={authUser?.stripe_sandbox_enabled ? authUser.username : undefined}
                isPaidUser={Boolean(authUser?.is_paid)}
                isAuthenticated={isAuthenticated}
                sandboxBilling={sandboxBilling}
                freePromoUntil={showFreePromoBadge ? freePromoUntil : null}
                freePromoShortDate={freePromoShortDate}
                promoClaimUsername={showFreePromoBadge ? authUser?.username : undefined}
                onOpenAuthModal={onOpenAuthModal}
                activeDraftTool={activeDraftTool}
                onCloseDraftTool={onCloseDraftTool}
                isActiveTab={tab === "draft"}
                disableShortcuts={disableShortcuts}
                assistantEnabled={assistantEnabled}
                onToggleAssistant={() => setAssistantEnabled((prev) => !prev)}
              />
            </Suspense>
          </Activity>
          </div>
        )}
        {hasRank && RankAssistantView && (
          <div ref={setPaneRef("rank")} className={paneClass("rank")} aria-hidden={tab !== "rank" || undefined}>
          <Activity mode={tab === "rank" || leavingTab === "rank" ? "visible" : "hidden"}>
            <Suspense fallback={null}>
              <RankAssistantView
                key={scope}
                scope={scope}
                signedIn={isAuthenticated}
                isPaid={Boolean(authUser?.is_paid)}
                comfortPoolLimit={!sandboxBilling || authUser?.is_paid ? RANK_POOL_LANE_LIMIT : FREE_RANK_POOL_LANE_LIMIT}
                onOpenAuthModal={onOpenAuthModal}
                heroes={draft.heroes}
                heroMap={draft.heroMap}
              />
            </Suspense>
          </Activity>
          </div>
        )}
        {hasTier && (
          <div ref={setPaneRef("tier")} className={paneClass("tier")} aria-hidden={tab !== "tier" || undefined}>
          <Activity mode={tab === "tier" || leavingTab === "tier" ? "visible" : "hidden"}>
            <Suspense fallback={null}>
              <TierListView
                heroes={draft.heroes}
                heroMap={draft.heroMap}
                isLoading={draft.isHeroesLoading}
                unavailable={draft.heroesFallback}
                authUser={authUser}
                onOpenPlans={() => selectTab("plans")}
              />
            </Suspense>
          </Activity>
          </div>
        )}
        {hasPractice && (
          <div ref={setPaneRef("practice")} className={paneClass("practice")} aria-hidden={tab !== "practice" || undefined}>
          <Activity mode={tab === "practice" || leavingTab === "practice" ? "visible" : "hidden"}>
            <Suspense fallback={null}>
              <PracticeDraftView
                key={scope}
                scope={scope}
                authUser={authUser}
                isAuthenticated={isAuthenticated}
                billingEnabled={sandboxBilling}
                onOpenAuthModal={onOpenAuthModal}
                onOpenPlans={() => selectTab("plans")}
              />
            </Suspense>
          </Activity>
          </div>
        )}
        {!KEEP_ALIVE_TABS.has(tab) && (
        <div ref={otherPaneRef} className="absolute inset-0 z-10 flex min-h-0 min-w-0 flex-col overflow-hidden bg-bg">
        <Suspense fallback={null}>
        {tab === "admin" && isAdmin ? (
          <AdminDashboardView />
        ) : tab === "analytics" && sandboxBilling ? (
          <ScrimDashboardView
            personalGames={draft.seriesGames}
            heroMap={draft.heroMap}
            isPaid={Boolean(authUser?.is_paid)}
            isAuthenticated={isAuthenticated}
            teamHistoryEnabled={Boolean(authUser?.stripe_sandbox_enabled)}
            freePromoUntil={authUser?.is_paid ? null : freePromoUntil}
            defaultTeamName={draft.globalBans.teamAName}
            onStartPrepDraft={(ourTeamName, opponentName) => {
              const teamA = ourTeamName.trim() || draft.globalBans.teamAName || "TEAM A";
              draft.startNewSeries(teamA, opponentName, `${teamA} vs ${opponentName}`, null);
              selectTab("draft");
            }}
            onOpenAuthModal={onOpenAuthModal}
          />
        ) : tab === "profile" && authUser ? (
          <ProfileView
            user={authUser}
            isAdmin={isAdmin}
            onSaveDisplayName={onSaveDisplayName}
            onSaveUsername={onSaveUsername}
            onOpenHeroPools={onOpenHeroPools}
            onOpenPlans={authUser.stripe_sandbox_enabled ? () => selectTab("plans") : undefined}
          />
        ) : tab === "plans" && authUser?.stripe_sandbox_enabled ? (
          <BillingSandbox key={authUser.id} username={authUser.username} view="plans" livemode={Boolean(authUser.stripe_livemode)} />
        ) : tab === "plans" && !authUser && sandboxBilling ? (
          <BillingSandbox key="guest" username="" view="plans" livemode guest onRequireAuth={onOpenAuthModal} />
        ) : tab === "room" ? (
          <LiveRoomView
            heroes={draft.heroes}
            heroMap={draft.heroMap}
            isHeroesLoading={draft.isHeroesLoading}
            authUser={authUser}
            isPaid={Boolean(authUser?.is_paid)}
            sandboxBilling={sandboxBilling}
            onOpenAuthModal={onOpenAuthModal}
            onOpenPlans={() => selectTab("plans")}
            onImportGames={draft.importSeriesGames}
          />
        ) : null}
        </Suspense>
        </div>
        )}
        </div>
      </ErrorBoundary>

      {!boardTab && <AppBottomNav activeTab={tab} unreadInbox={unreadInbox} onOpenMore={onOpenMobileDrawer} />}
      </div>

      {/* Desktop elevated floating bottom dock */}
      <AppDock
        tabs={navTabs}
        activeTab={tab}
        authUser={authUser}
        isAdmin={isAdmin}
        authLoading={authLoading}
        accountName={accountName}
        profileButtonClass={profileButtonClass}
        unreadInbox={unreadInbox}
        showFreePromoBadge={showFreePromoBadge}
        showFreePromoExpiryWarning={showFreePromoExpiryWarning}
        freePromoShortDate={freePromoShortDate}
        onOpenPromo={handleOpenPromo}
        onSelectPlans={() => selectTab("plans")}
        onOpenAuthModal={onOpenAuthModal}
        onOpenGuide={onOpenGuide}
        onOpenInbox={onOpenInbox}
        onOpenMobileDrawer={onOpenMobileDrawer}
        onPreloadTab={preloadTab}
      />
    </div>
  );
}
