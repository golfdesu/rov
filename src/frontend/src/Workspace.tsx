import { Gift, X } from "@keyline-icons/react/sharp";
import { BANGKOK_TIME_ZONE, DAY_MS } from "./utils/bangkokTime";
import { Activity, lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { tabPath, visibleTabs, initialTab, type DraftToolModal, type Tab } from "./appTabs";
import { AppBottomNav } from "./components/AppBottomNav";
import { AppDock } from "./components/AppDock";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { usePlanCatalog } from "./utils/planCatalog";
import { useDraft } from "./hooks/useDraft";
import { useLanguage } from "./i18n/language";
import type { AuthUser, PricingSurveyChoice } from "./types/auth";
import type { AdminNotificationSection } from "./types/adminNotifications";
import type { AppTheme } from "./utils/theme";
import { DRAFT_STORAGE_PREFIX } from "./utils/appStorage";
import { accountLabel } from "./utils/auth";
import { computeTransitionDir, type TransitionDir } from "./utils/navigation";
import { applyAppUpdate, registerAutoUpdateGuard, useAppUpdateAvailable } from "./utils/pwa";
import { hasAnyOpenDialog } from "./utils/dialogRegistry";
import { Button } from "./components/ui/Button";
import { TenacityCelebrationBanner } from "./components/TenacityCelebration";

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
  billingEnabled: boolean;
  freePromoUntil: number | null;
  pricingSurveyChoice: PricingSurveyChoice | null;
  willingNudgeDismissed: boolean;
  onDismissWillingNudge: () => void;
  activeDraftTool: DraftToolModal | null;
  onCloseDraftTool: () => void;
  onOpenHeroPools: () => void;
  unreadInbox: number;
  onOpenInbox: () => void;
  unreadAnnouncements: number;
  onOpenAnnouncements: () => void;
  unreadAdminNotifications: number;
  onOpenAdminNotifications: () => void;
  adminSectionJump: { id: AdminNotificationSection; key: number } | null;
  disableShortcuts: boolean;
  onOpenAuthModal: () => void;
  onOpenGuide: () => void;
  onOpenMobileDrawer: () => void;
  onSaveDisplayName: (displayName: string) => Promise<void>;
  onSaveUsername: (username: string) => Promise<void>;
  onSaveAppearance: (patch: { theme?: AppTheme; name_frame_color?: string | null }) => Promise<void>;
  onLogout?: () => void;
  nameFrameColor?: string | null;
}

export function Workspace({
  tab,
  selectTab,
  authUser,
  isAdmin,
  authLoading,
  billingEnabled,
  freePromoUntil,
  pricingSurveyChoice,
  willingNudgeDismissed,
  onDismissWillingNudge,
  activeDraftTool,
  onCloseDraftTool,
  onOpenHeroPools,
  unreadInbox,
  onOpenInbox,
  unreadAnnouncements,
  onOpenAnnouncements,
  unreadAdminNotifications,
  onOpenAdminNotifications,
  adminSectionJump,
  disableShortcuts,
  onOpenAuthModal,
  onOpenGuide,
  onOpenMobileDrawer,
  onSaveDisplayName,
  onSaveUsername,
  onSaveAppearance,
  onLogout,
  nameFrameColor,
}: WorkspaceProps) {
  const { language, t } = useLanguage();
  const updateAvailable = useAppUpdateAvailable();
  const [nowMs, setNowMs] = useState(Date.now);
  const isAuthenticated = authUser !== null;
  const accountName = isAuthenticated ? accountLabel(authUser) : "";
  const scope = isAuthenticated ? `user:${authUser.username}` : "guest";
  const showFreePromoBadge = Boolean(
    billingEnabled &&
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
    billingEnabled &&
      !authLoading &&
      !isAdmin &&
      authUser?.pass_source === "promo_free" &&
      authUser.pass_expires_at &&
      authUser.pass_expires_at * 1000 > nowMs &&
      authUser.pass_expires_at * 1000 - nowMs <= 4 * DAY_MS,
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
        timeZone: BANGKOK_TIME_ZONE,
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
  const profileButtonClass = isProfileTab
    ? "border-transparent bg-gold/10 text-gold"
    : "border-transparent bg-line text-ink hover:bg-line-strong hover:text-gold";

  const handleOpenPromo = () => {
    if (isAuthenticated) {
      selectTab("profile");
    } else {
      onOpenAuthModal();
    }
  };

  // Unified Draft Machine isolated per user account (or local-only in Guest mode)
  const [assistantEnabled, setAssistantEnabled] = useState(true);
  const maxKeepAlive = isLowMemoryDevice() ? 2 : KEEP_ALIVE_TABS.size;
  const [visitedTabs, setVisitedTabs] = useState<Tab[]>(() =>
    KEEP_ALIVE_TABS.has(tab) ? [tab] : [],
  );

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

  const prevTabRef = useRef<Tab>(tab);
  const [transition, setTransition] = useState<{
    tab: Tab;
    leaving: Tab | null;
    dir: TransitionDir;
    seq: number;
  }>({ tab, leaving: null, dir: "none", seq: 0 });

  useLayoutEffect(() => {
    if (KEEP_ALIVE_TABS.has(tab)) {
      setVisitedTabs((prev) => {
        if (prev[prev.length - 1] === tab && prev.length <= maxKeepAlive) return prev;
        const next = [...prev.filter((t) => t !== tab), tab];
        return next.length > maxKeepAlive ? next.slice(next.length - maxKeepAlive) : next;
      });
    }
    const prev = prevTabRef.current;
    if (prev === tab) return;
    prevTabRef.current = tab;
    const reduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const dir = computeTransitionDir(tabPath(prev), tabPath(tab));
    const isMobile = typeof window !== "undefined" && window.innerWidth < 1024;
    setTransition((cur) => ({
      tab,
      leaving: isMobile && !reduced && KEEP_ALIVE_TABS.has(prev) ? prev : null,
      dir,
      seq: cur.seq + 1,
    }));
  }, [tab, maxKeepAlive]);

  const leavingTab = transition.leaving;

  const hasDraft = tab === "draft" || leavingTab === "draft" || visitedTabs.includes("draft");
  const hasRank = tab === "rank" || leavingTab === "rank" || visitedTabs.includes("rank");
  const hasTier = tab === "tier" || leavingTab === "tier" || visitedTabs.includes("tier");
  const hasPractice = tab === "practice" || leavingTab === "practice" || visitedTabs.includes("practice");

  const { limits: planLimits } = usePlanCatalog();
  const draft = useDraft({
    storageKey: `${DRAFT_STORAGE_PREFIX}:${scope}`,
    persistSession: isAuthenticated,
    waitForPoolContext: true,
    predictUnlimited: Boolean(authUser?.is_paid),
    enabled: tab === "draft" && assistantEnabled,
    personalHistoryLimit: authUser?.draft_history_limit ?? (billingEnabled && !authUser ? planLimits.guest_history : undefined),
  });

  const autoUpdateSafeRef = useRef(false);
  autoUpdateSafeRef.current = tab !== "room" && !authLoading && !hasAnyOpenDialog();
  useEffect(() => registerAutoUpdateGuard(() => autoUpdateSafeRef.current), []);

  const navTabs = visibleTabs(billingEnabled);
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
    if (!inEl || typeof inEl.animate !== "function") {
      if (leaving) setTransition((prev) => (prev.seq === seq ? { ...prev, leaving: null } : prev));
      return;
    }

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
      const tabs = visibleTabs(billingEnabled);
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
  }, [disableShortcuts, billingEnabled, tab, selectTab]);

  return (
    <div className="flex h-dvh max-h-dvh flex-col overflow-hidden bg-bg">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {/* Phones and tablets have no top bar: profile, sign-in and the guide live in the bottom nav's menu.
            Only an active Pro promo keeps a slim row here, since the menu has no promo entry. */}
        {(showFreePromoBadge || showFreePromoExpiryWarning) && (
          <header className="relative z-10 shrink-0 border-b border-line bg-panel/95 px-3 py-1.5 lg:hidden" aria-label={t("โหมด")}>
            {showFreePromoBadge ? (
              <Button
                type="button"
                onClick={handleOpenPromo}
                variant="secondary" size="sm" bold fullWidth
              >
                <Gift className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>{t("รับ Pro ฟรีถึง {0}", freePromoShortDate)}</span>
                <span aria-hidden="true">·</span>
                <span className="underline underline-offset-2">{t("กดรับเลย")}</span>
              </Button>
            ) : (
              <Button
                type="button"
                onClick={() => selectTab("plans")}
                variant="secondary" size="sm" bold fullWidth
              >
                <Gift className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>{t("Pro ฟรีหมดอายุ {0} · ต่อแพ็ก", freePromoShortDate)}</span>
              </Button>
            )}
          </header>
        )}

        {/* Tenacity AIC 2026 championship celebration strip (desktop + non-board mobile views) */}
        {billingEnabled && (
          <TenacityCelebrationBanner
            isAuthenticated={isAuthenticated}
            compactBoard={tab === "draft" || tab === "practice" || tab === "room"}
            onClaim={() => {
              if (isAuthenticated) selectTab("plans");
              else onOpenAuthModal();
            }}
          />
        )}

        {/* Cross-viewport promo nudge & app update banners */}
        {showWillingPromoNudge && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-gold/30 bg-gold/10 px-3 py-1.5 text-xs text-ink sm:px-4">
            <div className="flex min-w-0 items-center gap-2">
              <Gift className="h-3.5 w-3.5 shrink-0 text-gold" aria-hidden="true" />
              <span className="min-w-0">
                {t("คุณเคยแจ้งสนใจแพ็กเกจ — ตอนนี้รับ Pro ฟรีได้ถึง {0} เพื่อปลดล็อก {1} เกม & วิเคราะห์ซ้อมทีม", freePromoShortDate, planLimits.paid_history)}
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
              onClick={() => applyAppUpdate()}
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
                teamHistoryUsername={billingEnabled ? authUser?.username : undefined}
                isPaidUser={Boolean(authUser?.is_paid)}
                isAuthenticated={isAuthenticated}
                billingEnabled={billingEnabled}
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
                comfortPoolLimit={authUser?.is_paid ? planLimits.ranked_pool_per_lane : planLimits.free_ranked_pool_per_lane}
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
                billingEnabled={billingEnabled}
                onOpenAuthModal={onOpenAuthModal}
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
                billingEnabled={billingEnabled}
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
          <AdminDashboardView
            unreadNotifications={unreadAdminNotifications}
            onOpenNotifications={onOpenAdminNotifications}
            sectionJumpRequest={adminSectionJump}
          />
        ) : tab === "analytics" && billingEnabled ? (
          <ScrimDashboardView
            key={authUser?.is_paid ? "paid" : "demo"}
            personalGames={draft.seriesGames}
            heroMap={draft.heroMap}
            isPaid={Boolean(authUser?.is_paid)}
            isAuthenticated={isAuthenticated}
            teamHistoryEnabled={billingEnabled}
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
            onSaveAppearance={onSaveAppearance}
            onOpenHeroPools={onOpenHeroPools}
            onOpenPlans={billingEnabled ? () => selectTab("plans") : undefined}
            onLogout={onLogout}
            billingEnabled={billingEnabled}
          />
        ) : tab === "plans" && authUser && billingEnabled ? (
          <BillingSandbox key={authUser.id} username={authUser.username} view="plans" livemode={Boolean(authUser.stripe_livemode)} />
        ) : tab === "plans" && !authUser && billingEnabled ? (
          <BillingSandbox key="guest" username="" view="plans" livemode guest onRequireAuth={onOpenAuthModal} />
        ) : tab === "room" ? (
          <LiveRoomView
            heroes={draft.heroes}
            heroMap={draft.heroMap}
            isHeroesLoading={draft.isHeroesLoading}
            authUser={authUser}
            isPaid={Boolean(authUser?.is_paid)}
            billingEnabled={billingEnabled}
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

      <AppBottomNav
        tabs={navTabs}
        activeTab={tab}
        unreadInbox={(authUser ? unreadInbox : 0) + unreadAnnouncements + (isAdmin ? unreadAdminNotifications : 0)}
        onOpenMore={onOpenMobileDrawer}
        floating={tab !== "rank"}
      />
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
        nameFrameColor={nameFrameColor}
        unreadInbox={unreadInbox}
        unreadAnnouncements={unreadAnnouncements}
        unreadAdminNotifications={isAdmin ? unreadAdminNotifications : 0}
        showFreePromoBadge={showFreePromoBadge}
        showFreePromoExpiryWarning={showFreePromoExpiryWarning}
        freePromoShortDate={freePromoShortDate}
        onOpenPromo={handleOpenPromo}
        onSelectPlans={() => selectTab("plans")}
        onOpenAuthModal={onOpenAuthModal}
        onOpenGuide={onOpenGuide}
        onOpenInbox={onOpenInbox}
        onOpenAnnouncements={onOpenAnnouncements}
        onOpenAdminNotifications={isAdmin ? onOpenAdminNotifications : undefined}
        onOpenMobileDrawer={onOpenMobileDrawer}
        onPreloadTab={preloadTab}
      />
    </div>
  );
}
