import { browserStorage } from "./utils/storage";
import { type Message, translateMessage, useLanguage } from "./i18n/language";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { ApiError, getJson, postJson, putJson, setExpectedAuthUser, setSessionMismatchHandler } from "./api/client";
import { MiniDraftLogo } from "./components/MiniDraftLogo";

const AuthLanding = lazy(() =>
  import("./components/AuthModal").then((m) => ({ default: m.AuthLanding })),
);
const AuthModal = lazy(() =>
  import("./components/AuthModal").then((m) => ({ default: m.AuthModal })),
);
const GuestMigrationNotice = lazy(() => import("./components/GuestMigrationNotice"));
const GuestMigrationConfirmModal = lazy(() =>
  import("./components/GuestMigrationConfirmModal").then((m) => ({
    default: m.GuestMigrationConfirmModal,
  })),
);
const DonateModal = lazy(() =>
  import("./components/DonateModal").then((m) => ({ default: m.DonateModal })),
);
const MobileNavDrawer = lazy(() =>
  import("./components/MobileNavDrawer").then((m) => ({ default: m.MobileNavDrawer })),
);
const PricingSurveyModal = lazy(() =>
  import("./components/PricingSurveyModal").then((m) => ({ default: m.PricingSurveyModal })),
);
const InboxModal = lazy(() =>
  import("./components/InboxModal").then((m) => ({ default: m.InboxModal })),
);
const AnnouncementModal = lazy(() =>
  import("./components/AnnouncementModal").then((m) => ({ default: m.AnnouncementModal })),
);
const UserGuideModal = lazy(() =>
  import("./components/UserGuideModal").then((m) => ({ default: m.UserGuideModal })),
);
import { MAX_SERIES_GAMES, mergeGuestIntoAccountSession, normalizeSessionPayload } from "./hooks/useDraft";
import { fingerprintGames, mergeSeriesGames } from "./utils/draftSync";
import { useAnnouncements } from "./hooks/useAnnouncements";
import { useInbox } from "./hooks/useInbox";
import type {
  AuthStatusResponse,
  AuthUser,
  FeedbackSubmitResponse,
  PricingSurveyChoice,
} from "./types/auth";
import type { DraftSessionPayload } from "./types/draft";
import { identifyAnalyticsUser, resetAnalyticsUser, setAnalyticsOptOut } from "./utils/analytics";
import {
  ANNOUNCEMENT_VERSION,
  AUTH_SYNC_STORAGE_KEY,
  broadcastAuthChange,
  commitGuestDraftMigration,
  CUSTOM_TIER_LIST_STORAGE_KEY,
  DRAFT_STORAGE_PREFIX,
  formatOAuthError,
  getLocalDateKey,
  getOrCreateSurveyClientId,
  loadAnnouncementState,
  loadGuestEntered,
  prepareAuthenticatedUser,
  readLocalUserDraft,
  saveAnnouncementState,
  type AnnouncementStorage,
  type PendingGuestDraft,
} from "./utils/appStorage";
import { navigateTo, usePathname } from "./utils/navigation";
import { flushTelemetryNow, trackTelemetryEvent } from "./utils/telemetry";
import { useDropPrerender, usePageMeta } from "./utils/pageMeta";
import { bangkokDate } from "./utils/bangkokTime";
import { notePageView } from "./utils/pageUsage";
import { type AppTheme, applyTheme, DEFAULT_THEME, isAppTheme, resolveNameFrameColor, setStoredTheme } from "./utils/theme";

import { initialTab, tabPath, visibleTabs, type DraftToolModal, type Tab } from "./appTabs";
import { useAuthSession } from "./hooks/useAuthSession";
import { Workspace } from "./Workspace";

export type { DraftToolModal, Tab };



export function App() {
  const { language, t } = useLanguage();
  const [requestedTab, setTab] = useState<Tab>(initialTab);
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const authUserRef = useRef<AuthUser | null>(null);
  const authRefreshInFlightRef = useRef(false);
  const pendingForceRefreshRef = useRef(false);
  const authRefreshAbortRef = useRef<AbortController | null>(null);
  const lastAuthCheckAtRef = useRef(0);
  const [authLoading, setAuthLoading] = useState(true);
  const [billingEnabled, setBillingEnabled] = useState(false);
  const [freePromoUntil, setFreePromoUntil] = useState<number | null>(null);
  const [pricingSurveyChoice, setPricingSurveyChoice] = useState<PricingSurveyChoice | null>(null);
  const [willingNudgeDismissed, setWillingNudgeDismissed] = useState<boolean>(() => {
    try {
      return browserStorage.getItem("minidraft_willing_promo_nudge_v1") === "1";
    } catch {
      return false;
    }
  });
  const [googleLoginEnabled, setGoogleLoginEnabled] = useState(false);
  const [discordLoginEnabled, setDiscordLoginEnabled] = useState(false);
  const [oauthError, setOauthError] = useState<string | null>(() => {
    const err = new URLSearchParams(window.location.search).get("auth_error");
    return formatOAuthError(err);
  });
  const [guestEntered, setGuestEntered] = useState<boolean>(loadGuestEntered);
  const [authModalOpen, setAuthModalOpen] = useState<boolean>(() => Boolean(oauthError && loadGuestEntered()));
  const [donateModalOpen, setDonateModalOpen] = useState(false);
  const [guideModalOpen, setGuideModalOpen] = useState(false);
  const [isAdminUser, setIsAdminUser] = useState(false);
  const tab =
    (requestedTab === "profile" && !authUser) ||
    (requestedTab === "plans" && !billingEnabled) ||
    (requestedTab === "analytics" && !billingEnabled) ||
    (requestedTab === "admin" && !isAdminUser) ? "draft" : requestedTab;
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [activeDraftTool, setActiveDraftTool] = useState<DraftToolModal | null>(null);
  const [manualSurveyOpen, setManualSurveyOpen] = useState(false);
  const [announcementByScope, setAnnouncementByScope] = useState<Record<string, AnnouncementStorage>>({});
  const [surveyBusy, setSurveyBusy] = useState(false);
  const [surveyError, setSurveyError] = useState<Message | null>(null);
  const [pendingMigration, setPendingMigration] = useState<{ user: AuthUser; draft: PendingGuestDraft } | null>(null);
  const [migrationBusy, setMigrationBusy] = useState(false);
  const [migrationNoticeFor, setMigrationNoticeFor] = useState<string | null>(null);
  const [migrationError, setMigrationError] = useState<Message | null>(null);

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
  const [openInboxScope, setOpenInboxScope] = useState<typeof inboxScope>(null);
  const inboxOpen = inboxScope !== null && openInboxScope === inboxScope;
  const openInbox = () => {
    if (inboxScope === null) return;
    if (!inbox.loading) inbox.retry();
    setOpenInboxScope(inboxScope);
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
  const [openAnnouncementsScope, setOpenAnnouncementsScope] = useState<string | null>(null);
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

  const { updateGuestEntered, refreshAuthSession, applyAuthenticatedUser, finalizeAuthenticatedUser } = useAuthSession({
    setGuestEntered,
    lastAuthCheckAtRef,
    setOauthError,
    setAuthUser,
    setAuthModalOpen,
    setIsAdminUser,
    setPricingSurveyChoice,
    setPendingMigration,
    authUserRef,
    authUser,
    setTab,
    authRefreshInFlightRef,
    pendingForceRefreshRef,
    authRefreshAbortRef,
    setBillingEnabled,
    setFreePromoUntil,
    setGoogleLoginEnabled,
    setDiscordLoginEnabled,
    setAuthLoading,
  });

  // Unique per-page usage for the owner dashboard (once per day, account scope and page; interaction-gated)
  const pathname = usePathname();
  const normalizedPath = pathname.replace(/\/+$/, "") || "/";
  const trackedPage =
    tab === "tier"
      ? normalizedPath === "/meta"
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

  // Detect expired/evicted sessions or cross-tab account switches immediately
  useEffect(() => {
    setSessionMismatchHandler((status) => {
      setExpectedAuthUser(null);
      setAuthUser(null);
      setMobileDrawerOpen(false);
      setOpenInboxScope(null);
      setOpenAnnouncementsScope(null);
      setManualSurveyOpen(false);
      setIsAdminUser(false);
      setPricingSurveyChoice(null);
      setActiveDraftTool(null);
      setPendingMigration(null);
      setMigrationBusy(false);
      setMigrationError(null);
      updateGuestEntered(false);
      setOauthError(
        status === 409
          ? "มีการเปลี่ยนบัญชีในแท็บอื่น กรุณาเข้าสู่ระบบใหม่"
          : "เซสชันหมดอายุ กรุณาล็อกอินใหม่",
      );
    });
    return () => setSessionMismatchHandler(null);
  }, [updateGuestEntered]);

  const isSignedIn = authUser !== null;
  useEffect(() => {
    if (!isSignedIn) return;
    const onFocusOrVisible = () => {
      if (document.visibilityState === "visible") {
        void refreshAuthSession();
      }
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        void refreshAuthSession(undefined, false, true);
      }
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === AUTH_SYNC_STORAGE_KEY) {
        void refreshAuthSession(undefined, false, true);
      }
    };
    const onBillingChange = () => { void refreshAuthSession(undefined, false, true); };
    window.addEventListener("focus", onFocusOrVisible);
    document.addEventListener("visibilitychange", onFocusOrVisible);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("storage", onStorage);
    window.addEventListener("billingchange", onBillingChange);
    window.addEventListener("activepasschange", onBillingChange);
    return () => {
      // eslint-disable-next-line react-hooks/exhaustive-deps -- holds an AbortController (set in useAuthSession), not a DOM node
      authRefreshAbortRef.current?.abort();
      window.removeEventListener("focus", onFocusOrVisible);
      document.removeEventListener("visibilitychange", onFocusOrVisible);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("billingchange", onBillingChange);
      window.removeEventListener("activepasschange", onBillingChange);
    };
  }, [isSignedIn, refreshAuthSession]);

  // A signed-out tab still has to notice a sign-in made in another tab, or one restored from the back/forward
  // cache, or it keeps editing the guest draft under a session cookie that is already valid.
  useEffect(() => {
    if (isSignedIn || authLoading) return;
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) void refreshAuthSession(undefined, true, true);
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === AUTH_SYNC_STORAGE_KEY) void refreshAuthSession(undefined, true, true);
    };
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("storage", onStorage);
    };
  }, [isSignedIn, authLoading, refreshAuthSession]);

  const selectTab = (next: Tab) => {
    setTab(next);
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
      for (const prefix of [DRAFT_STORAGE_PREFIX, CUSTOM_TIER_LIST_STORAGE_KEY, "minidraft_rank_sync_v1"]) {
        try {
          const oldKey = `${prefix}:user:${prevUsername}`;
          const newKey = `${prefix}:user:${user.username}`;
          const value = browserStorage.getItem(oldKey);
          if (value !== null && browserStorage.getItem(newKey) === null) {
            browserStorage.setItem(newKey, value);
          }
        } catch {
          // Ignore storage quota or privacy-mode errors.
        }
      }
      setExpectedAuthUser(user.username);
    }
    setAuthUser((prev) => (prev?.id === user.id ? user : prev));
    broadcastAuthChange(user.username);
  };

  const handleLogout = async () => {
    authRefreshAbortRef.current?.abort();
    pendingForceRefreshRef.current = false;
    await flushTelemetryNow();
    try {
      await postJson<AuthStatusResponse>("/auth/logout", {});
    } catch {
      // clear client state regardless
    }
    if (
      requestedTab === "profile" || requestedTab === "plans" || requestedTab === "analytics" || requestedTab === "admin" ||
      ["/profile", "/plans", "/analytics", "/admin"].includes(window.location.pathname)
    ) {
      setTab("draft");
      navigateTo("/", true);
    }
    setExpectedAuthUser(null);
    setAuthUser(null);
    setMobileDrawerOpen(false);
    setOpenInboxScope(null);
    setOpenAnnouncementsScope(null);
    setManualSurveyOpen(false);
    setActiveDraftTool(null);
    setIsAdminUser(false);
    setPricingSurveyChoice(null);
    updateGuestEntered(false);
    broadcastAuthChange(null);
  };

  useEffect(() => {
    if (authLoading) return;
    if (isAdminUser) {
      setAnalyticsOptOut(true);
      return;
    }
    setAnalyticsOptOut(false);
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

  const [hasCompetingDialog, setHasCompetingDialog] = useState(false);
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
    !manualSurveyOpen &&
    activeDraftTool === null;

  useEffect(() => {
    if (!canAutoOpenAnnouncements || typeof document === "undefined") {
      setHasCompetingDialog(false);
      return;
    }
    const check = () => {
      setHasCompetingDialog(
        document.querySelector('[role="dialog"]:not([data-dialog-kind="announcement"])') !== null,
      );
    };
    check();
    const observer = new MutationObserver(check);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [canAutoOpenAnnouncements]);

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

  const workspaceKey = authUser ? `id:${authUser.id}` : "guest";

  return (
    <>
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
        disableShortcuts={
          authModalOpen ||
          pendingMigration !== null ||
          donateModalOpen ||
          guideModalOpen ||
          mobileDrawerOpen ||
          inboxOpen ||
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
      {migrationNoticeFor && migrationNoticeFor === authUser?.username && (
        <Suspense fallback={null}>
          <GuestMigrationNotice onClose={() => setMigrationNoticeFor(null)} />
        </Suspense>
      )}
      {mobileDrawerOpen && (
        <Suspense fallback={null}>
          <MobileNavDrawer
            tabs={visibleTabs(billingEnabled)}
            activeTab={tab}
            authUser={authUser}
            isAdmin={isAdminUser}
            billingEnabled={billingEnabled}
            nameFrameColor={activeNameFrameColor}
            unreadInbox={inbox.unread}
            unreadAnnouncements={siteAnnouncements.unreadCount}
            onSelectTab={(next) => selectTab(next as Tab)}
            onOpenGuide={() => setGuideModalOpen(true)}
            onOpenAnnouncements={openAnnouncements}
            onOpenInbox={openInbox}
            onOpenFeedback={openFeedbackModal}
            onOpenDonate={() => setDonateModalOpen(true)}
            onOpenAdminDashboard={() => selectTab("admin")}
            onOpenHeroPools={() => openDraftTool("pools")}
            onOpenPlans={() => {
              selectTab("plans");
              // Plans belong to an account: a guest signs in first, then lands on /plans.
              if (!authUser) setAuthModalOpen(true);
            }}
            onOpenAuth={() => setAuthModalOpen(true)}
            onOpenProfile={() => selectTab("profile")}
            onLogout={() => void handleLogout()}
            onClose={() => setMobileDrawerOpen(false)}
          />
        </Suspense>
      )}
      {inboxOpen && (
        <Suspense fallback={null}>
          <InboxModal
            {...inbox}
            onClose={() => setOpenInboxScope(null)}
            onOpenFeedback={openFeedbackModal}
          />
        </Suspense>
      )}
      {announcementsModalOpen && (
        <Suspense fallback={null}>
          <AnnouncementModal
            announcements={siteAnnouncements.announcements}
            loading={siteAnnouncements.loading}
            failed={siteAnnouncements.failed}
            retry={siteAnnouncements.retry}
            onNavigate={(path) => navigateTo(path)}
            onOpenFeedback={openFeedbackModal}
            onClose={closeAnnouncementsModal}
          />
        </Suspense>
      )}
      {pricingSurveyOpen && (
        <Suspense fallback={null}>
          <PricingSurveyModal
            busy={surveyBusy}
            error={surveyError && translateMessage(t, surveyError)}
            feedbackSent={feedbackSent}
            onSubmitFeedback={handleSubmitFeedback}
            onAfterSubmit={handleAfterFeedbackSubmit}
            onAcknowledge={handleAcknowledgeAnnouncement}
            onSnooze={handleSnoozeSurvey}
            onOpenAnalytics={billingEnabled ? () => selectTab("analytics") : undefined}
            freePromoUntil={authUser?.is_paid ? null : freePromoUntil}
            isAuthenticated={authUser !== null}
            onOpenPromoProfile={
              billingEnabled
                ? (authUser ? () => selectTab("profile") : () => setAuthModalOpen(true))
                : undefined
            }
          />
        </Suspense>
      )}
      {donateModalOpen && (
        <Suspense fallback={null}>
          <DonateModal onClose={() => setDonateModalOpen(false)} />
        </Suspense>
      )}
      {guideModalOpen && (
        <Suspense fallback={null}>
          <UserGuideModal onClose={() => setGuideModalOpen(false)} />
        </Suspense>
      )}
      {authModalOpen && (
        <Suspense fallback={null}>
          <AuthModal
            googleLoginEnabled={googleLoginEnabled}
            discordLoginEnabled={discordLoginEnabled}
            initialError={oauthError}
            onSuccess={(user, surveyAnswered, surveyChoice, isAdmin) =>
              applyAuthenticatedUser(user, true, surveyAnswered, surveyChoice ?? null, Boolean(isAdmin))
            }
            onClose={() => {
              setOauthError(null);
              setAuthModalOpen(false);
              if (requestedTab === "plans" && !authUser) selectTab("draft");
            }}
          />
        </Suspense>
      )}
      {pendingMigration && (
        <Suspense fallback={null}>
          <GuestMigrationConfirmModal
            pendingMigration={pendingMigration}
            migrationBusy={migrationBusy}
            migrationError={migrationError}
            onIgnore={handleIgnoreMigration}
            onConfirm={handleConfirmMigration}
          />
        </Suspense>
      )}
    </>
  );
}

export default App;
