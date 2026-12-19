import { CirclePlay, Crown, Gift, LogIn, Mail, Menu, User, X } from "lucide-react";
import { lazy, Suspense, useEffect, useState } from "react";
import { TABS, initialTab, tabPath, visibleTabs, type DraftToolModal, type Tab } from "./appTabs";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { MiniDraftLogo } from "./components/MiniDraftLogo";
import { FREE_RANK_POOL_LANE_LIMIT, RANK_POOL_LANE_LIMIT } from "./components/rankPoolLimits";
import { StableButtonLabel } from "./components/StableButtonLabel";
import { useDraft } from "./hooks/useDraft";
import { useLanguage } from "./i18n/language";
import type { AuthUser, PricingSurveyChoice } from "./types/auth";
import { DRAFT_STORAGE_PREFIX } from "./utils/appStorage";
import { accountLabel } from "./utils/auth";
import { handleSpaLinkClick } from "./utils/navigation";
import { useAppUpdateAvailable } from "./utils/pwa";

const loadDraftBoardView = () => import("./components/DraftBoardView");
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
  import("./components/PracticeDraftView").then((m) => ({ default: m.PracticeDraftView })),
);
const RankAssistantView = lazy(() =>
  import("./components/RankAssistantView").then((m) => ({ default: m.RankAssistantView })),
);
const ProfileView = lazy(() =>
  import("./components/ProfileView").then((m) => ({ default: m.ProfileView })),
);
const TierListView = lazy(() =>
  import("./components/TierListView").then((m) => ({ default: m.TierListView })),
);
const ScrimDashboardView = lazy(() =>
  import("./components/ScrimDashboardView").then((m) => ({ default: m.ScrimDashboardView })),
);
const LiveRoomView = lazy(() =>
  import("./components/room/LiveRoomView").then((m) => ({ default: m.LiveRoomView })),
);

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
      ? "border-purple-400 bg-purple-500/20 text-purple-300"
      : "border-transparent bg-purple-500/12 text-purple-300 hover:bg-purple-500/20"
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
  const draft = useDraft({
    storageKey: `${DRAFT_STORAGE_PREFIX}:${scope}`,
    persistSession: isAuthenticated,
    waitForPoolContext: true,
    predictUnlimited: Boolean(authUser?.is_paid),
    enabled: tab === "draft" && assistantEnabled,
    personalHistoryLimit: authUser?.draft_history_limit ?? (sandboxBilling && !authUser ? 3 : undefined),
  });

  return (
    <div className="flex h-dvh max-h-dvh flex-col overflow-hidden bg-bg">
      {/* Unified Top Navigation */}
      <nav className="relative z-10 shrink-0 border-b border-line bg-panel/90 shadow-[0_10px_24px_-14px_rgb(0_0_0/0.9)]" aria-label={t("โหมด")}>
        <div className="mx-auto flex max-w-[1920px] items-center justify-between gap-2 px-2.5 py-1.5 sm:px-4 lg:py-0">
          <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
            <a
              href="/"
              onClick={(event) => handleSpaLinkClick(event, "/")}
              aria-label="MiniDraft Home"
              className="hidden min-h-8 shrink-0 items-center gap-1.5 text-left transition-opacity hover:opacity-85 focus-visible:outline-2 focus-visible:outline-gold sm:inline-flex lg:border-r lg:border-line lg:pr-3"
            >
              <MiniDraftLogo className="h-6 w-6 shrink-0" />
              <span className="font-display text-xs font-extrabold tracking-widest text-ink sm:text-sm">
                MINI<span className="text-gold">DRAFT</span>
              </span>
            </a>
            <span className="min-w-0 max-w-[155px] shrink truncate font-display text-xs font-semibold text-ink lg:hidden">
              {activeTabLabel}
            </span>
            <div className="hidden min-w-0 flex-1 items-center gap-1 overflow-x-auto lg:flex">
              {visibleTabs(sandboxBilling).map((item) => (
                <a
                  key={item.key}
                  href={tabPath(item.key)}
                  onClick={(event) => handleSpaLinkClick(event, tabPath(item.key))}
                  aria-current={tab === item.key ? "page" : undefined}
                  className={`border-b-2 px-3 py-2.5 font-display text-sm font-semibold tracking-wide whitespace-nowrap transition-colors ${
                    tab === item.key ? "border-gold text-ink" : "border-transparent text-dim hover:text-muted"
                  }`}
                >
                  {t(item.label)}
                </a>
              ))}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {showFreePromoBadge ? (
              <button
                type="button"
                onClick={handleOpenPromo}
                className="hidden min-h-8 items-center gap-1.5 border border-transparent bg-gold/15 px-2.5 font-display text-xs font-bold whitespace-nowrap text-gold transition-colors hover:bg-gold/10 focus-visible:outline-2 focus-visible:outline-gold sm:inline-flex"
              >
                <Gift className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{t("รับ Pro ฟรีถึง {0}", freePromoShortDate)}</span>
              </button>
            ) : showFreePromoExpiryWarning && (
              <button
                type="button"
                onClick={() => selectTab("plans")}
                className="hidden min-h-8 items-center gap-1.5 border border-transparent bg-gold/20 px-2.5 font-display text-xs font-bold whitespace-nowrap text-gold transition-colors hover:bg-gold/25 focus-visible:outline-2 focus-visible:outline-gold sm:inline-flex"
              >
                <Gift className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{t("Pro ฟรีหมดอายุ {0} · ต่อแพ็ก", freePromoShortDate)}</span>
              </button>
            )}
            {authLoading ? null : isAuthenticated ? (
              <a
                href="/profile"
                onClick={(e) => handleSpaLinkClick(e, "/profile")}
                aria-label={t("เปิดโปรไฟล์ของ {0}", accountName)}
                aria-current={tab === "profile" ? "page" : undefined}
                title={t("เปิดโปรไฟล์ของ {0}", accountName)}
                className={`inline-flex min-h-8 items-center gap-1.5 border px-2.5 font-mono text-[11px] font-bold whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-gold ${profileButtonClass}`}
              >
                {isAdmin ? (
                  <Crown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <User className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                )}
                <span className="max-w-[76px] truncate sm:max-w-[120px]">{accountName}</span>
              </a>
            ) : (
              <button
                type="button"
                onClick={onOpenAuthModal}
                className="inline-flex min-h-8 items-center gap-1.5 border border-transparent bg-gold/10 px-2.5 font-display text-xs font-bold whitespace-nowrap text-gold transition-colors hover:bg-gold/25"
              >
                <LogIn className="h-3.5 w-3.5 shrink-0" />
                <span><StableButtonLabel message="เข้าสู่ระบบ" /></span>
              </button>
            )}
            <button
              type="button"
              onClick={onOpenGuide}
              aria-label={t("คู่มือการใช้งาน")}
              title={t("คู่มือการใช้งาน")}
              className="inline-flex h-8 min-w-8 items-center justify-center gap-1.5 border border-transparent bg-line text-ink transition-colors hover:bg-line-strong hover:text-gold sm:px-2.5"
            >
              <CirclePlay className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="hidden text-xs font-semibold sm:inline">{t("วิดีโอสอน")}</span>
            </button>
            <button
              type="button"
              onClick={onOpenInbox}
              aria-label={unreadInbox > 0 ? t("กล่องข้อความ · ยังไม่อ่าน {0}", unreadInbox) : t("กล่องข้อความ")}
              title={t("กล่องข้อความ")}
              className="relative hidden size-8 place-items-center border border-transparent bg-line text-ink transition-colors hover:bg-line-strong hover:text-gold focus-visible:outline-2 focus-visible:outline-gold lg:grid"
            >
              <Mail className="size-4" aria-hidden="true" />
              {unreadInbox > 0 && (
                <span aria-hidden="true" className="absolute -top-1 -right-1 min-w-4 rounded-full bg-red px-0.5 text-center font-mono text-[10px] leading-4 font-bold text-bg">
                  {unreadInbox}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={onOpenMobileDrawer}
              aria-label={unreadInbox > 0 ? t("เปิดเมนูเพิ่มเติม · มีข้อความใหม่") : t("เปิดเมนูเพิ่มเติม")}
              title={t("เมนูเพิ่มเติม")}
              className="relative inline-flex h-8 w-8 items-center justify-center border border-transparent bg-line text-ink transition-colors hover:bg-line-strong hover:text-gold"
            >
              <Menu className="h-4 w-4" />
              {unreadInbox > 0 && (
                <span
                  aria-hidden="true"
                  className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-red lg:hidden"
                />
              )}
            </button>
          </div>
        </div>
        {showFreePromoBadge ? (
          <button
            type="button"
            onClick={handleOpenPromo}
            className="flex min-h-7 w-full items-center justify-center gap-1.5 border-t border-gold/25 bg-gold/10 px-3 py-1 font-display text-[11px] font-bold text-gold transition-colors hover:bg-gold/20 sm:hidden"
          >
            <Gift className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span>{t("รับ Pro ฟรีถึง {0}", freePromoShortDate)}</span>
            <span aria-hidden="true">·</span>
            <span className="underline underline-offset-2">{t("กดรับเลย")}</span>
          </button>
        ) : showFreePromoExpiryWarning && (
          <button
            type="button"
            onClick={() => selectTab("plans")}
            className="flex min-h-7 w-full items-center justify-center gap-1.5 border-t border-gold/40 bg-gold/15 px-3 py-1 font-display text-[11px] font-bold text-gold transition-colors hover:bg-gold/25 sm:hidden"
          >
            <Gift className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span>{t("Pro ฟรีหมดอายุ {0} · ต่อแพ็ก", freePromoShortDate)}</span>
          </button>
        )}
        {showWillingPromoNudge && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-gold/35 bg-gold/10 px-3 py-1.5 text-xs text-ink sm:px-4">
            <div className="flex min-w-0 items-center gap-2">
              <Gift className="h-3.5 w-3.5 shrink-0 text-gold" aria-hidden="true" />
              <span className="min-w-0">
                {t("คุณเคยแจ้งสนใจแพ็กเกจ — ตอนนี้รับ Pro ฟรีได้ถึง {0} เพื่อปลดล็อก 500 เกม & วิเคราะห์ซ้อมทีม", freePromoShortDate)}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => selectTab("plans")}
                className="inline-flex min-h-7 items-center border border-gold bg-gold px-2.5 font-display text-[11px] font-bold text-bg hover:bg-gold/90"
              >
                {t("รับ Pro ฟรีเลย")}
              </button>
              <button
                type="button"
                onClick={onDismissWillingNudge}
                aria-label={t("ปิด")}
                className="inline-flex h-7 w-7 items-center justify-center border border-transparent bg-line text-muted hover:text-ink"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}
        {updateAvailable && (
          <div role="status" className="flex flex-wrap items-center justify-between gap-2 border-t border-gold/35 bg-gold/10 px-3 py-1.5 text-xs text-ink sm:px-4">
            <span className="min-w-0">{t("มีเวอร์ชันใหม่")}</span>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex min-h-7 shrink-0 items-center border border-gold bg-gold px-2.5 font-display text-[11px] font-bold text-bg hover:bg-gold/90"
            >
              {t("รีโหลด")}
            </button>
          </div>
        )}
      </nav>

      <ErrorBoundary resetKey={`${tab}:${scope}`}>
        <Suspense fallback={null}>
        {tab === "admin" && isAdmin ? (
          <AdminDashboardView onBack={() => selectTab("draft")} />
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
            onBack={() => selectTab("draft")}
          />
        ) : tab === "profile" && authUser ? (
          <ProfileView user={authUser} onSaveDisplayName={onSaveDisplayName} onOpenHeroPools={onOpenHeroPools} />
        ) : tab === "plans" && authUser?.stripe_sandbox_enabled ? (
          <BillingSandbox key={authUser.id} username={authUser.username} view="plans" livemode={Boolean(authUser.stripe_livemode)} />
        ) : tab === "plans" && !authUser && sandboxBilling ? (
          <BillingSandbox key="guest" username="" view="plans" livemode guest onRequireAuth={onOpenAuthModal} />
        ) :tab === "practice" ? (
          <PracticeDraftView
            key={scope}
            scope={scope}
            authUser={authUser}
            isAuthenticated={isAuthenticated}
            billingEnabled={sandboxBilling}
            onOpenAuthModal={onOpenAuthModal}
            onOpenPlans={() => selectTab("plans")}
          />
        ) : tab === "tier" ? (
          <TierListView
            heroes={draft.heroes}
            heroMap={draft.heroMap}
            isLoading={draft.isHeroesLoading}
            unavailable={draft.heroesFallback}
            authUser={authUser}
            onOpenPlans={() => selectTab("plans")}
          />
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
            onBack={() => selectTab("draft")}
          />
        ) : tab === "rank" && RankAssistantView ? (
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
        ) : (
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
        )}
        </Suspense>
      </ErrorBoundary>
    </div>
  );
}
