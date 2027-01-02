import { browserStorage } from "./utils/storage";
import { type Message, useLanguage } from "./i18n/language";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { ApiError, getJson, postJson, putJson, setExpectedAuthUser } from "./api/client";
import { MiniDraftLogo } from "./components/MiniDraftLogo";
import { AppOverlays } from "./components/AppOverlays";

const AuthLanding = lazy(() =>
  import("./components/AuthModal").then((m) => ({ default: m.AuthLanding })),
);
const TenacityConfetti = lazy(() =>
  import("./components/TenacityConfetti").then((m) => ({ default: m.TenacityConfetti })),
);
import { MAX_SERIES_GAMES, mergeGuestIntoAccountSession, normalizeSessionPayload } from "./hooks/useDraft";
import { fingerprintGames, mergeSeriesGames } from "./utils/draftSync";
import { useAdminNotifications } from "./hooks/useAdminNotifications";
import { useAnnouncements } from "./hooks/useAnnouncements";
import { useInbox } from "./hooks/useInbox";
import type { AdminNotificationSection } from "./types/adminNotifications";
import type {
  AuthStatusResponse,
  FeedbackSubmitResponse,
} from "./types/auth";
import type { DraftSessionPayload } from "./types/draft";
import { identifyAnalyticsUser, initAnalytics, resetAnalyticsUser, setAnalyticsOptOut } from "./utils/analytics";
import {
  ANNOUNCEMENT_VERSION,
  broadcastAuthChange,
  commitGuestDraftMigration,
  getLocalDateKey,
  getOrCreateSurveyClientId,
  loadAnnouncementState,
  loadGuestEntered,
  migrateUserScopedStorage,
  prepareAuthenticatedUser,
  readLocalUserDraft,
  saveAnnouncementState,
  type AnnouncementStorage,
} from "./utils/appStorage";
import { useHasCompetingDialog } from "./utils/dialogRegistry";
import { navigateTo, usePathname } from "./utils/navigation";
import { flushTelemetryNow, trackTelemetryEvent } from "./utils/telemetry";
import { useDropPrerender, usePageMeta } from "./utils/pageMeta";
import { bangkokDate } from "./utils/bangkokTime";
import { notePageView } from "./utils/pageUsage";
import { type AppTheme, applyTheme, DEFAULT_THEME, isAppTheme, resolveNameFrameColor, setStoredTheme } from "./utils/theme";

import { tabFromPathname, tabPath, type DraftToolModal, type Tab } from "./appTabs";
import { useAuthSession } from "./hooks/useAuthSession";
import { Workspace } from "./Workspace";
import { isTenacityCelebrationActive } from "./components/TenacityCelebration";

export type { DraftToolModal, Tab };



export function App() {
  const { language, t } = useLanguage();
  const pathname = usePathname();
  const requestedTab = tabFromPathname(pathname);
  const [willingNudgeDismissed, setWillingNudgeDismissed] = useState<boolean>(() => {
    try {
      return browserStorage.getItem("minidraft_willing_promo_nudge_v1") === "1";
    } catch {
      return false;
    }
  });
  const [authModalOpen, setAuthModalOpen] = useState<boolean>(() =>
    Boolean(new URLSearchParams(window.location.search).get("auth_error") && loadGuestEntered()),
  );
  const [donateModalOpen, setDonateModalOpen] = useState(false);
  const [guideModalOpen, setGuideModalOpen] = useState(false);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [activeDraftTool, setActiveDraftTool] = useState<DraftToolModal | null>(null);
  const [manualSurveyOpen, setManualSurveyOpen] = useState(false);
  const [announcementByScope, setAnnouncementByScope] = useState<Record<string, AnnouncementStorage>>({});
  const [surveyBusy, setSurveyBusy] = useState(false);
  const [surveyError, setSurveyError] = useState<Message | null>(null);
  const [migrationBusy, setMigrationBusy] = useState(false);
  const [migrationNoticeFor, setMigrationNoticeFor] = useState<string | null>(null);
  const [migrationError, setMigrationError] = useState<Message | null>(null);

  const [openInboxScope, setOpenInboxScope] = useState<number | null>(null);
  const [openAdminNotifScope, setOpenAdminNotifScope] = useState<number | null>(null);
  const [openAnnouncementsScope, setOpenAnnouncementsScope] = useState<string | null>(null);

  const closeAuthModal = useCallback(() => setAuthModalOpen(false), []);
  const clearTransientUi = useCallback(() => {
    setMobileDrawerOpen(false);
    setOpenInboxScope(null);
    setOpenAdminNotifScope(null);
    setOpenAnnouncementsScope(null);
    setManualSurveyOpen(false);
    setActiveDraftTool(null);
    setMigrationBusy(false);
    setMigrationError(null);
  }, []);

  const {
    authUser,
    setAuthUser,
    authUserRef,
    authLoading,
    billingEnabled,
    freePromoUntil,
    pricingSurveyChoice,
    googleLoginEnabled,
    discordLoginEnabled,
    isAdminUser,
    guestEntered,
    oauthError,
    setOauthError,
    pendingMigration,
    setPendingMigration,
    updateGuestEntered,
    applyAuthenticatedUser,
    finalizeAuthenticatedUser,
    cancelInFlightAuthRefresh,
    clearSignedInState,
  } = useAuthSession({
    onCloseAuthModal: closeAuthModal,
    onSessionMismatch: clearTransientUi,
  });

  const tab =
    (requestedTab === "profile" && !authUser) ||
    (requestedTab === "plans" && !billingEnabled) ||
    (requestedTab === "analytics" && !billingEnabled) ||
    (requestedTab === "admin" && !isAdminUser) ? "draft" : requestedTab;

  // The Tier List and hero pages name themselves.
  usePageMeta(
    tab === "tier"
      ? null
      : language === "en"
        ? "MiniDraft — RoV Draft Simulator and AI Picks & Bans"
        : "MiniDraft — โปรแกรมจำลองดราฟต์ RoV & AI แนะนำ Pick/Ban",
    "/",
  );
  useDropPrerender(!authLoading && tab !== "tier");

  const inboxScope = authLoading ? null : authUser?.id ?? null;
  const inbox = useInbox(inboxScope);
  const inboxOpen = inboxScope !== null && openInboxScope === inboxScope;
  const openInbox = () => {
    if (inboxScope === null) return;
    if (!inbox.loading) inbox.retry();
    setOpenInboxScope(inboxScope);
  };
  const adminNotifScope = authLoading || !isAdminUser ? null : authUser?.id ?? null;
  const adminNotifications = useAdminNotifications(adminNotifScope);
  const adminNotificationsOpen = adminNotifScope !== null && openAdminNotifScope === adminNotifScope;
  const openAdminNotifications = () => {
    if (adminNotifScope === null) return;
    if (!adminNotifications.loading) adminNotifications.retry();
    setOpenAdminNotifScope(adminNotifScope);
  };
  const [adminSectionJump, setAdminSectionJump] = useState<{ id: AdminNotificationSection; key: number } | null>(null);
  const navigateAdminSection = (section: AdminNotificationSection) => {
    setAdminSectionJump((prev) => ({ id: section, key: (prev?.key ?? 0) + 1 }));
    selectTab("admin");
  };
  const isAuthLanding = !authLoading && !authUser && !guestEntered && tab !== "rank" && tab !== "tier" && tab !== "room";
  const announcementStorageScope = authLoading || isAuthLanding ? null : authUser ? `user:${authUser.id}` : "guest";
  const announcementFetchScope =
    authLoading || isAuthLanding
      ? null
      : authUser
        ? `user:${authUser.id}:${authUser.is_paid ? "paid" : "free"}`
        : "guest";
  const siteAnnouncements = useAnnouncements(announcementFetchScope, announcementStorageScope);
  const manualAnnouncementsOpen =
    announcementStorageScope !== null && openAnnouncementsScope === announcementStorageScope;
  const openAnnouncements = () => {
    if (announcementStorageScope === null) return;
    if (!siteAnnouncements.loading) siteAnnouncements.retry();
    setOpenAnnouncementsScope(announcementStorageScope);
  };
  const surveyScope = authUser ? `user:${authUser.username.toLowerCase()}` : "guest";
  const announcementState = announcementByScope[surveyScope] ?? loadAnnouncementState(surveyScope);
  const feedbackSent = Boolean(announcementState.feedbackSent);

  // Unique per-page usage for the owner dashboard (once per day, account scope and page; interaction-gated)
  const normalizedPath = pathname.replace(/\/+$/, "") || "/";
  const trackedPage =
    tab === "tier"
      ? normalizedPath === "/meta" || normalizedPath === "/pro-pools"
        ? "meta"
        : normalizedPath.startsWith("/counter/")
          ? "counter"
          : "tier"
      : tab;
  useEffect(() => {
    if (authLoading) return;
    notePageView(trackedPage, authUser?.username ?? "guest");
  }, [authLoading, trackedPage, authUser?.username]);

  const canCustomizeAppearance = Boolean(authUser?.is_paid);
  const authUsername = authUser?.username ?? null;
  const authTheme = authUser?.theme ?? null;
  const activeNameFrameColor = resolveNameFrameColor(authUser, isAdminUser);
  // Sync the account theme from server state and cache per username only.
  useEffect(() => {
    if (!canCustomizeAppearance || !authUsername) {
      applyTheme(DEFAULT_THEME);
      return;
    }
    const nextTheme = isAppTheme(authTheme) ? authTheme : DEFAULT_THEME;
    applyTheme(nextTheme);
    setStoredTheme(nextTheme, authUsername);
  }, [canCustomizeAppearance, authTheme, authUsername]);

  // Lightweight first-party daily visit ping (at most once per UTC+7 day per browser/user,
  // gated on visible tab + first real user interaction so background/suspended tab reloads do not inflate DAU)
  useEffect(() => {
    if (authLoading) return;
    const todayTh = bangkokDate();
    const scopeKey = `${todayTh}:${authUser?.username ?? "guest"}`;
    try {
      if (browserStorage.getItem("minidraft_last_visit_ping_v1") === scopeKey) return;
    } catch {
      return;
    }

    let sent = false;
    const cleanup = () => {
      window.removeEventListener("pointerdown", sendVisitPing);
      window.removeEventListener("keydown", sendVisitPing);
    };
    const sendVisitPing = () => {
      if (sent || document.visibilityState !== "visible") return;
      sent = true;
      cleanup();
      try {
        if (browserStorage.getItem("minidraft_last_visit_ping_v1") === scopeKey) return;
        const clientId = getOrCreateSurveyClientId();
        const deviceType = window.innerWidth < 768 ? "mobile" : "desktop";
        postJson<{ recorded: boolean; visit_date: string }>("/telemetry/visit", {
          client_id: clientId,
          device_type: deviceType,
        })
          .then(() => {
            try {
              browserStorage.setItem("minidraft_last_visit_ping_v1", scopeKey);
            } catch {
              // ignore storage errors
            }
          })
          .catch(() => {
            // non-blocking telemetry
          });
      } catch {
        // ignore localStorage access errors
      }
    };

    window.addEventListener("pointerdown", sendVisitPing, { passive: true });
    window.addEventListener("keydown", sendVisitPing, { passive: true });
    return cleanup;
  }, [authLoading, authUser?.username]);

  const selectTab = (next: Tab) => {
    navigateTo(tabPath(next));
  };

  const handleSaveDisplayName = async (displayName: string) => {
    if (!authUser) throw new ApiError(401, "Session expired or logged out");
    const { user } = await putJson<AuthStatusResponse>("/auth/profile", {
      user_id: authUser.id,
      display_name: displayName,
    });
    if (!user) throw new ApiError(401, "Session expired or logged out");
    setAuthUser((prev) => (prev?.id === user.id ? user : prev));
    broadcastAuthChange(user.username);
  };

  const handleSaveAppearance = async (patch: { theme?: AppTheme; name_frame_color?: string | null }) => {
    if (!authUser) throw new ApiError(401, "Session expired or logged out");
    const { user } = await putJson<AuthStatusResponse>("/auth/appearance", {
      user_id: authUser.id,
      ...patch,
    });
    if (!user) throw new ApiError(401, "Session expired or logged out");
    setAuthUser((prev) => (prev?.id === user.id ? user : prev));
    broadcastAuthChange(user.username);
  };

  const handleSaveUsername = async (username: string) => {
    if (!authUser) throw new ApiError(401, "Session expired or logged out");
    const prevUsername = authUser.username;
    const { user } = await putJson<AuthStatusResponse>("/auth/username", {
      user_id: authUser.id,
      username,
    });
    if (!user) throw new ApiError(401, "Session expired or logged out");
    if (user.username !== prevUsername) {
      migrateUserScopedStorage(prevUsername, user.username);
      setExpectedAuthUser(user.username);
    }
    setAuthUser((prev) => (prev?.id === user.id ? user : prev));
    broadcastAuthChange(user.username);
  };

  const handleLogout = async () => {
    cancelInFlightAuthRefresh();
    await flushTelemetryNow();
    try {
      await postJson<AuthStatusResponse>("/auth/logout", {});
    } catch {
      // clear client state regardless
    }
    cancelInFlightAuthRefresh();
    if (
      requestedTab === "profile" || requestedTab === "plans" || requestedTab === "analytics" || requestedTab === "admin" ||
      ["/profile", "/plans", "/analytics", "/admin"].includes(window.location.pathname)
    ) {
      navigateTo("/", true);
    }
    clearSignedInState();
    clearTransientUi();
    broadcastAuthChange(null);
  };

  useEffect(() => {
    if (authLoading) return;
    if (isAdminUser) {
      setAnalyticsOptOut(true);
      return;
    }
    setAnalyticsOptOut(false);
    initAnalytics();
    if (authUser) {
      identifyAnalyticsUser(authUser.username, {
        plan_tier: authUser.pass_tier ?? "free",
        pass_source: authUser.pass_source ?? null,
        is_paid: Boolean(authUser.is_paid),
        auth_provider: authUser.auth_provider ?? "password",
        language,
        theme: authUser.theme ?? DEFAULT_THEME,
      });
    } else {
      resetAnalyticsUser();
    }
  }, [authLoading, authUser, isAdminUser, language]);

  const lastTrackedTabRef = useRef<Tab | null>(null);
  useEffect(() => {
    if (authLoading || tab === lastTrackedTabRef.current) return;
    lastTrackedTabRef.current = tab;
    if (tab === "practice") trackTelemetryEvent("tab_practice");
    else if (tab === "rank") trackTelemetryEvent("tab_rank");
    else if (tab === "room") trackTelemetryEvent("tab_room");
    else if (tab === "tier") trackTelemetryEvent("tab_tier");
    else if (tab === "analytics") trackTelemetryEvent("tab_analytics");
    else if (tab === "plans") trackTelemetryEvent("tab_plans");
    else if (tab === "profile") trackTelemetryEvent("tab_profile");
  }, [authLoading, tab]);

  const hasCompetingDialog = useHasCompetingDialog("announcement");
  const canAutoOpenAnnouncements =
    !authLoading &&
    !isAuthLanding &&
    tab !== "rank" &&
    tab !== "room" &&
    !siteAnnouncements.loading &&
    siteAnnouncements.unseenAnnouncements.length > 0 &&
    !manualAnnouncementsOpen &&
    !authModalOpen &&
    pendingMigration === null &&
    !donateModalOpen &&
    !guideModalOpen &&
    !mobileDrawerOpen &&
    !inboxOpen &&
    !adminNotificationsOpen &&
    !manualSurveyOpen &&
    activeDraftTool === null;

  if (authLoading) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-bg px-4">
        <div className="flex items-center gap-3 border border-line bg-panel px-5 py-3.5 surface-overlay clip-chamfer-sm">
          <MiniDraftLogo className="h-6 w-6 shrink-0" />
          <div className="flex flex-col gap-0.5">
            <span className="font-display text-xs font-extrabold tracking-widest text-ink">
              MINI<span className="text-gold">DRAFT</span>
            </span>
            <span className="font-mono text-[11px] text-muted">{t("กำลังโหลด…")}</span>
          </div>
        </div>
      </div>
    );
  }

  if (!authUser && !guestEntered && tab !== "rank" && tab !== "tier" && tab !== "room") {
    return (
      <Suspense fallback={null}>
        <AuthLanding
          googleLoginEnabled={googleLoginEnabled}
          discordLoginEnabled={discordLoginEnabled}
          initialError={oauthError}
          onSuccess={(user, surveyAnswered, surveyChoice, isAdmin) =>
            applyAuthenticatedUser(user, false, surveyAnswered, surveyChoice ?? null, Boolean(isAdmin))
          }
          onContinueGuest={() => {
            trackTelemetryEvent("auth_skip_guest");
            setOauthError(null);
            updateGuestEntered(true);
          }}
        />
      </Suspense>
    );
  }

  const handleConfirmMigration = async () => {
    if (!pendingMigration || migrationBusy) return;
    const { user, draft } = pendingMigration;
    setMigrationBusy(true);
    setMigrationError(null);
    prepareAuthenticatedUser(user);
    try {
      const remoteRaw = await getJson<Partial<DraftSessionPayload>>("/draft/session");
      const remoteNormalized = normalizeSessionPayload(remoteRaw ?? {});
      const localAccount = readLocalUserDraft(user.username);
      const existingAccount = localAccount && localAccount.updatedAt > remoteNormalized.updatedAt
        ? (() => {
            const { sync: localSync, parkedDrafts: _parked, removedGames: _removed, ...localPayload } = localAccount;
            return {
              ...localPayload,
              seriesGames: mergeSeriesGames(
                localSync?.games ?? {},
                localPayload.seriesGames,
                remoteNormalized.seriesGames,
                user.draft_history_limit ?? MAX_SERIES_GAMES,
              ).games,
            };
          })()
        : remoteNormalized;

      const merged = mergeGuestIntoAccountSession(draft.parsed, existingAccount, user.draft_history_limit ?? undefined);
      const saved = await putJson<DraftSessionPayload>("/draft/session", {
        ...merged, baseUpdatedAt: remoteNormalized.updatedAt,
      });

      const savedPayload = normalizeSessionPayload(saved ?? merged);
      const remaining = commitGuestDraftMigration(
        user.username,
        {
          ...savedPayload,
          sync: {
            base: savedPayload.updatedAt,
            sent: [],
            games: fingerprintGames(savedPayload.seriesGames),
          },
        },
        draft.rawKey,
      );
      setMigrationNoticeFor(remaining ? user.username : null);
      setPendingMigration(null);
      finalizeAuthenticatedUser(user);
    } catch (err) {
      if (!authUserRef.current) {
        setExpectedAuthUser(null);
      }
      setMigrationError(
        ["รวมข้อมูลไม่สำเร็จ ({0}) ข้อมูลเดิมยังอยู่ครบ", err instanceof Error ? err.message : "Network error"],
      );
    } finally {
      setMigrationBusy(false);
    }
  };

  const handleIgnoreMigration = () => {
    if (!pendingMigration || migrationBusy) return;
    const user = pendingMigration.user;
    setMigrationError(null);
    setPendingMigration(null);
    finalizeAuthenticatedUser(user);
  };

  const handleSubmitFeedback = async (message: string): Promise<boolean> => {
    if (surveyBusy) return false;
    setSurveyBusy(true);
    setSurveyError(null);
    try {
      await postJson<FeedbackSubmitResponse>("/feedback", {
        message,
        client_id: announcementState.clientId,
        page_context: tab,
      });
      const next: AnnouncementStorage = {
        ...announcementState,
        status: "seen",
        version: ANNOUNCEMENT_VERSION,
        feedbackSent: true,
        updatedAt: Date.now(),
      };
      saveAnnouncementState(surveyScope, next);
      setAnnouncementByScope((prev) => ({ ...prev, [surveyScope]: next }));
      return true;
    } catch (err) {
      setSurveyError(
        ["ส่ง Feedback ไม่สำเร็จ ({0}) ลองใหม่อีกครั้ง", err instanceof Error ? err.message : "Network error"],
      );
      return false;
    } finally {
      setSurveyBusy(false);
    }
  };

  const handleAfterFeedbackSubmit = () => {
    const next: AnnouncementStorage = {
      ...announcementState,
      status: "seen",
      version: ANNOUNCEMENT_VERSION,
      feedbackSent: true,
      updatedAt: Date.now(),
    };
    saveAnnouncementState(surveyScope, next);
    setAnnouncementByScope((prev) => ({ ...prev, [surveyScope]: next }));
    setManualSurveyOpen(false);
  };

  const handleAcknowledgeAnnouncement = () => {
    if (surveyBusy) return;
    setSurveyError(null);
    const next: AnnouncementStorage = {
      ...announcementState,
      status: "seen",
      version: ANNOUNCEMENT_VERSION,
      updatedAt: Date.now(),
    };
    saveAnnouncementState(surveyScope, next);
    setAnnouncementByScope((prev) => ({ ...prev, [surveyScope]: next }));
    setManualSurveyOpen(false);
  };

  const handleSnoozeSurvey = () => {
    if (surveyBusy) return;
    setSurveyError(null);
    setManualSurveyOpen(false);
    setAnnouncementByScope((prev) => {
      const cur = prev[surveyScope] ?? announcementState;
      if (cur.status === "seen" && cur.version === ANNOUNCEMENT_VERSION) return prev;
      const next: AnnouncementStorage = {
        ...cur,
        snoozedDate: getLocalDateKey(),
      };
      saveAnnouncementState(surveyScope, next);
      return { ...prev, [surveyScope]: next };
    });
  };

  const pricingSurveyOpen =
    !authModalOpen &&
    pendingMigration === null &&
    !donateModalOpen &&
    !guideModalOpen &&
    !mobileDrawerOpen &&
    !adminNotificationsOpen &&
    activeDraftTool === null &&
    manualSurveyOpen;

  const autoAnnouncementsOpen = canAutoOpenAnnouncements && !hasCompetingDialog;

  const announcementsModalOpen = manualAnnouncementsOpen || autoAnnouncementsOpen;

  const closeAnnouncementsModal = (dismissedIds: number[]) => {
    setOpenAnnouncementsScope(null);
    if (dismissedIds.length > 0) siteAnnouncements.dismissIds(dismissedIds);
  };

  const openFeedbackModal = () => {
    setSurveyError(null);
    setManualSurveyOpen(true);
  };

  const openDraftTool = (tool: DraftToolModal) => {
    if (tool === "pools") trackTelemetryEvent("feat_hero_pools");
    selectTab("draft");
    setActiveDraftTool(tool);
  };

  const celebrationConfettiReady =
    billingEnabled &&
    isTenacityCelebrationActive() &&
    !siteAnnouncements.loading &&
    !announcementsModalOpen &&
    !hasCompetingDialog &&
    !authModalOpen &&
    pendingMigration === null &&
    !donateModalOpen &&
    !guideModalOpen &&
    !mobileDrawerOpen &&
    !inboxOpen &&
    !adminNotificationsOpen &&
    !pricingSurveyOpen &&
    activeDraftTool === null;

  const workspaceKey = authUser ? `id:${authUser.id}` : "guest";

  return (
    <>
      {billingEnabled && isTenacityCelebrationActive() && (
        <Suspense fallback={null}>
          <TenacityConfetti ready={celebrationConfettiReady} />
        </Suspense>
      )}
      <Workspace
        key={workspaceKey}
        tab={tab}
        selectTab={selectTab}
        authUser={authUser}
        isAdmin={isAdminUser}
        authLoading={authLoading}
        billingEnabled={billingEnabled}
        freePromoUntil={authUser?.is_paid ? null : freePromoUntil}
        pricingSurveyChoice={pricingSurveyChoice}
        willingNudgeDismissed={willingNudgeDismissed}
        onDismissWillingNudge={() => {
          setWillingNudgeDismissed(true);
          try {
            browserStorage.setItem("minidraft_willing_promo_nudge_v1", "1");
          } catch {
            // ignore storage errors
          }
        }}
        activeDraftTool={activeDraftTool}
        onCloseDraftTool={() => setActiveDraftTool(null)}
        onOpenHeroPools={() => openDraftTool("pools")}
        unreadInbox={inbox.unread}
        onOpenInbox={openInbox}
        unreadAnnouncements={siteAnnouncements.unreadCount}
        onOpenAnnouncements={openAnnouncements}
        unreadAdminNotifications={isAdminUser ? adminNotifications.unread : 0}
        onOpenAdminNotifications={openAdminNotifications}
        adminSectionJump={adminSectionJump}
        disableShortcuts={
          authModalOpen ||
          pendingMigration !== null ||
          donateModalOpen ||
          guideModalOpen ||
          mobileDrawerOpen ||
          inboxOpen ||
          adminNotificationsOpen ||
          pricingSurveyOpen ||
          announcementsModalOpen
        }
        onOpenAuthModal={() => setAuthModalOpen(true)}
        onOpenGuide={() => setGuideModalOpen(true)}
        onOpenMobileDrawer={() => setMobileDrawerOpen(true)}
        onSaveDisplayName={handleSaveDisplayName}
        onSaveUsername={handleSaveUsername}
        onSaveAppearance={handleSaveAppearance}
        onLogout={() => void handleLogout()}
        nameFrameColor={activeNameFrameColor}
      />
      <AppOverlays
        tab={tab}
        requestedTab={requestedTab}
        authUser={authUser}
        isAdminUser={isAdminUser}
        billingEnabled={billingEnabled}
        freePromoUntil={freePromoUntil}
        activeNameFrameColor={activeNameFrameColor}
        googleLoginEnabled={googleLoginEnabled}
        discordLoginEnabled={discordLoginEnabled}
        oauthError={oauthError}
        migrationNoticeFor={migrationNoticeFor}
        onCloseMigrationNotice={() => setMigrationNoticeFor(null)}
        mobileDrawerOpen={mobileDrawerOpen}
        onCloseMobileDrawer={() => setMobileDrawerOpen(false)}
        inboxOpen={inboxOpen}
        onCloseInbox={() => setOpenInboxScope(null)}
        inbox={inbox}
        announcementsModalOpen={announcementsModalOpen}
        onCloseAnnouncements={closeAnnouncementsModal}
        siteAnnouncements={siteAnnouncements}
        adminNotificationsOpen={adminNotificationsOpen}
        onCloseAdminNotifications={() => setOpenAdminNotifScope(null)}
        adminNotifications={adminNotifications}
        pricingSurveyOpen={pricingSurveyOpen}
        surveyBusy={surveyBusy}
        surveyError={surveyError}
        feedbackSent={feedbackSent}
        donateModalOpen={donateModalOpen}
        onCloseDonate={() => setDonateModalOpen(false)}
        guideModalOpen={guideModalOpen}
        onCloseGuide={() => setGuideModalOpen(false)}
        authModalOpen={authModalOpen}
        onCloseAuthModal={() => {
          setOauthError(null);
          setAuthModalOpen(false);
        }}
        pendingMigration={pendingMigration}
        migrationBusy={migrationBusy}
        migrationError={migrationError}
        onSelectTab={selectTab}
        onOpenGuide={() => setGuideModalOpen(true)}
        onOpenAnnouncements={openAnnouncements}
        onOpenInbox={openInbox}
        onOpenAdminNotifications={openAdminNotifications}
        onNavigateAdminSection={navigateAdminSection}
        onOpenFeedback={openFeedbackModal}
        onOpenDonate={() => setDonateModalOpen(true)}
        onOpenDraftTool={openDraftTool}
        onOpenAuthModal={() => setAuthModalOpen(true)}
        onLogout={() => void handleLogout()}
        onSubmitFeedback={handleSubmitFeedback}
        onAfterFeedbackSubmit={handleAfterFeedbackSubmit}
        onAcknowledgeAnnouncement={handleAcknowledgeAnnouncement}
        onSnoozeSurvey={handleSnoozeSurvey}
        onAuthSuccess={(user, surveyAnswered, surveyChoice, isAdmin) =>
          applyAuthenticatedUser(user, true, surveyAnswered, surveyChoice ?? null, Boolean(isAdmin))
        }
        onIgnoreMigration={handleIgnoreMigration}
        onConfirmMigration={handleConfirmMigration}
      />
    </>
  );
}

export default App;
