import { browserStorage } from "./utils/storage";
import { StableButtonLabel } from "./components/StableButtonLabel";
import { type Message, translateMessage, useLanguage } from "./i18n/language";
import { X } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useId, useRef, useState } from "react";
import { ApiError, getJson, postJson, putJson, setExpectedAuthUser, setSessionMismatchHandler } from "./api/client";
import { MiniDraftLogo } from "./components/MiniDraftLogo";
import { Modal } from "./components/Modal";

const AuthLanding = lazy(() =>
  import("./components/AuthModal").then((m) => ({ default: m.AuthLanding })),
);
const AuthModal = lazy(() =>
  import("./components/AuthModal").then((m) => ({ default: m.AuthModal })),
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
const AnnouncementPopupModal = lazy(() =>
  import("./components/InboxModal").then((m) => ({ default: m.AnnouncementPopupModal })),
);
const UserGuideModal = lazy(() =>
  import("./components/UserGuideModal").then((m) => ({ default: m.UserGuideModal })),
);
import {
  fetchHeroCatalogOnce,
  mergeGuestIntoAccountSession,
  normalizeSessionPayload,
} from "./hooks/useDraft";
import { useInbox } from "./hooks/useInbox";
import type {
  AuthStatusResponse,
  AuthUser,
  FeedbackSubmitResponse,
  PricingSurveyChoice,
} from "./types/auth";
import type { DraftSessionPayload } from "./types/draft";
import { identifyAnalyticsUser, resetAnalyticsUser } from "./utils/analytics";
import { accountLabel } from "./utils/auth";
import {
  ANNOUNCEMENT_VERSION,
  AUTH_SYNC_STORAGE_KEY,
  broadcastAuthChange,
  commitGuestDraftMigration,
  formatOAuthError,
  getLocalDateKey,
  getOrCreateSurveyClientId,
  loadAnnouncementState,
  loadGuestEntered,
  prepareAuthenticatedUser,
  readLocalUserDraft,
  readPendingGuestDraft,
  readPoppedAnnouncementId,
  saveAnnouncementState,
  saveGuestEntered,
  writePoppedAnnouncementId,
  type AnnouncementStorage,
  type PendingGuestDraft,
} from "./utils/appStorage";
import { APP_NAVIGATE_EVENT, navigateTo } from "./utils/navigation";
import { flushTelemetryNow, trackTelemetryEvent } from "./utils/telemetry";
import { notePageView } from "./utils/pageUsage";

import { visibleTabs, type DraftToolModal, type Tab } from "./appTabs";
import { Workspace } from "./Workspace";

export type { DraftToolModal, Tab };


function initialTab(): Tab {
  const path = window.location.pathname.replace(/\/+$/, "") || "/";
  if (path === "/admin") return "admin";
  if (path === "/analytics") return "analytics";
  if (path === "/profile") return "profile";
  if (path === "/plans") return "plans";
  if (path === "/practice") return "practice";
  if (path === "/rank") return "rank";
  return "draft";
}

export function App() {
  const { t } = useLanguage();
  const [requestedTab, setTab] = useState<Tab>(initialTab);
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const authUserRef = useRef<AuthUser | null>(null);
  const authRefreshInFlightRef = useRef(false);
  const pendingForceRefreshRef = useRef(false);
  const authRefreshAbortRef = useRef<AbortController | null>(null);
  const lastAuthCheckAtRef = useRef(0);
  const [authLoading, setAuthLoading] = useState(true);
  const [sandboxBilling, setSandboxBilling] = useState(false);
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
    (requestedTab === "plans" && !authUser?.stripe_sandbox_enabled) ||
    (requestedTab === "analytics" && !sandboxBilling) ||
    (requestedTab === "admin" && !isAdminUser) ? "draft" : requestedTab;
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [activeDraftTool, setActiveDraftTool] = useState<DraftToolModal | null>(null);
  const [manualSurveyOpen, setManualSurveyOpen] = useState(false);
  const [announcementByScope, setAnnouncementByScope] = useState<Record<string, AnnouncementStorage>>({});
  const [surveyBusy, setSurveyBusy] = useState(false);
  const [surveyError, setSurveyError] = useState<Message | null>(null);
  const [pendingMigration, setPendingMigration] = useState<{ user: AuthUser; draft: PendingGuestDraft } | null>(null);
  const [migrationBusy, setMigrationBusy] = useState(false);
  const [migrationError, setMigrationError] = useState<Message | null>(null);
  const migrationTitleId = useId();

  const inboxScope = authLoading ? null : authUser?.id ?? "guest";
  const inbox = useInbox(inboxScope);
  const [openInboxScope, setOpenInboxScope] = useState<typeof inboxScope>(null);
  const inboxOpen = inboxScope !== null && openInboxScope === inboxScope;
  const openInbox = () => {
    if (!inbox.loading) inbox.retry();
    setOpenInboxScope(inboxScope);
  };
  const [poppedIds, setPoppedIds] = useState<Record<string, number>>({});
  const announcementScopeKey = inboxScope === null ? null : String(inboxScope);
  const latestUnreadAnnouncement =
    !inbox.loading && inboxScope !== null
      ? inbox.messages.find(
          (m) => (m.is_broadcast ?? (m.category === "update" || m.category === "promo")) && !m.is_read,
        ) ?? null
      : null;
  const lastPoppedId = announcementScopeKey
    ? (poppedIds[announcementScopeKey] ?? readPoppedAnnouncementId(announcementScopeKey))
    : 0;
  const surveyScope = authUser ? `user:${authUser.username.toLowerCase()}` : "guest";
  const announcementState = announcementByScope[surveyScope] ?? loadAnnouncementState(surveyScope);
  const feedbackSent = Boolean(announcementState.feedbackSent);

  const updateGuestEntered = useCallback((enabled: boolean) => {
    saveGuestEntered(enabled);
    setGuestEntered(enabled);
  }, []);

  const finalizeAuthenticatedUser = useCallback(
    (user: AuthUser) => {
      lastAuthCheckAtRef.current = Date.now();
      prepareAuthenticatedUser(user);
      setOauthError(null);
      setAuthUser(user);
      updateGuestEntered(false);
      setAuthModalOpen(false);
      broadcastAuthChange(user.username);
    },
    [updateGuestEntered],
  );

  const applyAuthenticatedUser = useCallback(
    (
      user: AuthUser,
      fromGuestFlow: boolean,
      _surveyAnswered = false,
      surveyChoice: string | null = null,
      isAdmin = false,
    ) => {
      setIsAdminUser(isAdmin);
      setPricingSurveyChoice(
        surveyChoice === "willing" || surveyChoice === "not_willing" ? surveyChoice : null,
      );
      if (fromGuestFlow) {
        const pending = readPendingGuestDraft();
        if (pending) {
          setAuthModalOpen(false);
          setPendingMigration({ user, draft: pending });
          return;
        }
      }
      finalizeAuthenticatedUser(user);
    },
    [finalizeAuthenticatedUser],
  );

  // Strip ?auth_error=... in an effect so React StrictMode double-init never erases the initial error
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (!params.has("auth_error")) return;
    params.delete("auth_error");
    const nextQuery = params.toString();
    const nextUrl = `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ""}`;
    window.history.replaceState(null, "", nextUrl);
  }, []);

  useEffect(() => {
    authUserRef.current = authUser;
    setExpectedAuthUser(authUser?.username ?? null);
  }, [authUser]);

  useEffect(() => {
    const syncTab = () => setTab(initialTab());
    window.addEventListener("popstate", syncTab);
    window.addEventListener(APP_NAVIGATE_EVENT, syncTab);
    return () => {
      window.removeEventListener("popstate", syncTab);
      window.removeEventListener(APP_NAVIGATE_EVENT, syncTab);
    };
  }, []);

  const refreshAuthSession = useCallback(
    async (_signal?: AbortSignal, allowGuestMigration = false, force = false) => {
      const now = Date.now();
      if (authRefreshInFlightRef.current) {
        if (force) pendingForceRefreshRef.current = true;
        return;
      }
      if (!force && now - lastAuthCheckAtRef.current < 30_000) return;
      const controller = new AbortController();
      authRefreshAbortRef.current = controller;
      authRefreshInFlightRef.current = true;
      lastAuthCheckAtRef.current = now;
      try {
        do {
          pendingForceRefreshRef.current = false;
          const res = await getJson<AuthStatusResponse>("/auth/me", controller.signal);
          if (controller.signal.aborted) return;
          setSandboxBilling(Boolean(res.stripe_sandbox_enabled));
          setFreePromoUntil(res.free_promo_until ?? null);
          setGoogleLoginEnabled(Boolean(res.google_login_enabled));
          setDiscordLoginEnabled(Boolean(res.discord_login_enabled));
          if (res.authenticated && res.user) {
            setIsAdminUser(Boolean(res.is_admin));
            setPricingSurveyChoice(res.pricing_survey_choice ?? null);
            if (allowGuestMigration && loadGuestEntered()) {
              const pending = readPendingGuestDraft();
              if (pending) {
                setAuthModalOpen(false);
                setPendingMigration({ user: res.user, draft: pending });
                pendingForceRefreshRef.current = false;
                return;
              }
              updateGuestEntered(false);
            }
            const user = res.user;
            prepareAuthenticatedUser(user);
            setAuthUser((prev) => (
              prev?.id === user.id &&
              prev.username === user.username &&
              prev.display_name === user.display_name &&
              prev.display_name_is_custom === user.display_name_is_custom &&
              prev.display_label === user.display_label &&
              prev.display_name_changes_remaining === user.display_name_changes_remaining &&
              prev.display_name_next_change_at === user.display_name_next_change_at &&
              prev.stripe_sandbox_enabled === user.stripe_sandbox_enabled &&
              prev.stripe_livemode === user.stripe_livemode &&
              prev.draft_history_limit === user.draft_history_limit &&
              prev.practice_history_limit === user.practice_history_limit &&
              prev.is_paid === user.is_paid &&
              prev.pass_tier === user.pass_tier &&
              prev.pass_source === user.pass_source &&
              prev.pass_expires_at === user.pass_expires_at &&
              prev.auth_provider === user.auth_provider
                ? prev : user
            ));
          } else {
            setExpectedAuthUser(null);
            setIsAdminUser(false);
            setPricingSurveyChoice(null);
            if (authUserRef.current !== null) {
              setOauthError("เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่");
            }
            setAuthUser(null);
          }
        } while (pendingForceRefreshRef.current && !controller.signal.aborted);
      } catch {
        // Keep current client state on transient offline checks during focus refresh
      } finally {
        if (authRefreshAbortRef.current === controller) {
          authRefreshAbortRef.current = null;
        }
        authRefreshInFlightRef.current = false;
      }
    },
    [updateGuestEntered],
  );

  useEffect(() => {
    const ctrl = new AbortController();
    void fetchHeroCatalogOnce().catch(() => {});
    getJson<AuthStatusResponse>("/auth/me", ctrl.signal)
      .then((res) => {
        if (ctrl.signal.aborted) return;
        lastAuthCheckAtRef.current = Date.now();
        setSandboxBilling(Boolean(res.stripe_sandbox_enabled));
        setFreePromoUntil(res.free_promo_until ?? null);
        setGoogleLoginEnabled(Boolean(res.google_login_enabled));
        setDiscordLoginEnabled(Boolean(res.discord_login_enabled));
        if (res.authenticated && res.user) {
          setIsAdminUser(Boolean(res.is_admin));
          setPricingSurveyChoice(res.pricing_survey_choice ?? null);
          if (loadGuestEntered()) {
            const pending = readPendingGuestDraft();
            if (pending) {
              setPendingMigration({ user: res.user, draft: pending });
              return;
            }
            updateGuestEntered(false);
          }
          prepareAuthenticatedUser(res.user);
          setAuthUser(res.user);
        } else {
          setExpectedAuthUser(null);
          setIsAdminUser(false);
          setPricingSurveyChoice(null);
          setAuthUser(null);
        }
      })
      .catch(() => {
        setExpectedAuthUser(null);
        setAuthUser(null);
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setAuthLoading(false);
      });
    return () => ctrl.abort();
  }, [updateGuestEntered]);

  // Unique per-page usage for the owner dashboard (once per day, account scope and page; interaction-gated)
  useEffect(() => {
    if (authLoading) return;
    notePageView(tab, authUser?.username ?? "guest");
  }, [authLoading, tab, authUser?.username]);

  // Lightweight first-party daily visit ping (at most once per UTC+7 day per browser/user,
  // gated on visible tab + first real user interaction so background/suspended tab reloads do not inflate DAU)
  useEffect(() => {
    if (authLoading) return;
    const todayTh = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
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
          : "เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่",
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
      authRefreshAbortRef.current?.abort();
      window.removeEventListener("focus", onFocusOrVisible);
      document.removeEventListener("visibilitychange", onFocusOrVisible);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("billingchange", onBillingChange);
      window.removeEventListener("activepasschange", onBillingChange);
    };
  }, [isSignedIn, refreshAuthSession]);

  const selectTab = (next: Tab) => {
    setTab(next);
    navigateTo(next === "draft" ? "/" : `/${next}`);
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
    setManualSurveyOpen(false);
    setActiveDraftTool(null);
    setIsAdminUser(false);
    setPricingSurveyChoice(null);
    updateGuestEntered(false);
    broadcastAuthChange(null);
  };

  useEffect(() => {
    if (authLoading) return;
    if (authUser) {
      identifyAnalyticsUser(authUser.username, {
        plan_tier: authUser.pass_tier ?? "free",
        is_paid: Boolean(authUser.is_paid),
      });
    } else {
      resetAnalyticsUser();
    }
  }, [authLoading, authUser]);

  const lastTrackedTabRef = useRef<Tab | null>(null);
  useEffect(() => {
    if (authLoading || tab === lastTrackedTabRef.current) return;
    lastTrackedTabRef.current = tab;
    if (tab === "practice") trackTelemetryEvent("tab_practice");
    else if (tab === "rank") trackTelemetryEvent("tab_rank");
    else if (tab === "analytics") trackTelemetryEvent("tab_analytics");
    else if (tab === "plans") trackTelemetryEvent("tab_plans");
    else if (tab === "profile") trackTelemetryEvent("tab_profile");
  }, [authLoading, tab]);

  if (authLoading) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-bg px-4">
        <div className="flex items-center gap-3 border border-line bg-panel px-5 py-3.5 shadow-xl clip-chamfer-sm">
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

  if (!authUser && !guestEntered && tab !== "rank") {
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
      const existingAccount =
        localAccount && localAccount.updatedAt > remoteNormalized.updatedAt ? localAccount : remoteNormalized;

      const merged = mergeGuestIntoAccountSession(draft.parsed, existingAccount, user.draft_history_limit ?? undefined);
      const saved = await putJson<DraftSessionPayload>("/draft/session", merged);

      commitGuestDraftMigration(user.username, normalizeSessionPayload(saved ?? merged), draft.rawKey);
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

  const announcementPopupMessage =
    tab !== "rank" &&
    latestUnreadAnnouncement &&
    latestUnreadAnnouncement.id > lastPoppedId &&
    !authModalOpen &&
    pendingMigration === null &&
    !donateModalOpen &&
    !guideModalOpen &&
    !mobileDrawerOpen &&
    !inboxOpen &&
    !pricingSurveyOpen &&
    activeDraftTool === null
      ? latestUnreadAnnouncement
      : null;

  const dismissAnnouncementPopup = () => {
    if (!announcementPopupMessage || !announcementScopeKey) return;
    const { id } = announcementPopupMessage;
    setPoppedIds((prev) => ({ ...prev, [announcementScopeKey]: id }));
    writePoppedAnnouncementId(announcementScopeKey, id);
    void inbox.markRead([id]).catch(() => {});
  };

  const openDraftTool = (tool: DraftToolModal) => {
    if (tool === "pools") trackTelemetryEvent("feat_hero_pools");
    selectTab("draft");
    setActiveDraftTool(tool);
  };

  const workspaceKey = authUser ? `user:${authUser.username}` : "guest";

  return (
    <>
      <Workspace
        key={workspaceKey}
        tab={tab}
        selectTab={selectTab}
        authUser={authUser}
        isAdmin={isAdminUser}
        authLoading={authLoading}
        sandboxBilling={sandboxBilling}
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
        unreadInbox={inbox.unread}
        onOpenInbox={openInbox}
        disableShortcuts={
          authModalOpen ||
          pendingMigration !== null ||
          donateModalOpen ||
          guideModalOpen ||
          mobileDrawerOpen ||
          inboxOpen ||
          pricingSurveyOpen ||
          announcementPopupMessage !== null
        }
        onOpenAuthModal={() => setAuthModalOpen(true)}
        onOpenGuide={() => setGuideModalOpen(true)}
        onOpenMobileDrawer={() => setMobileDrawerOpen(true)}
        onSaveDisplayName={handleSaveDisplayName}
      />
      {mobileDrawerOpen && (
        <Suspense fallback={null}>
          <MobileNavDrawer
            tabs={visibleTabs(sandboxBilling)}
            activeTab={tab}
            authUser={authUser}
            isAdmin={isAdminUser}
            sandboxBilling={sandboxBilling}
            unreadInbox={inbox.unread}
            onSelectTab={(next) => selectTab(next as Tab)}
            onOpenGuide={() => setGuideModalOpen(true)}
            onOpenInbox={openInbox}
            onOpenDonate={() => setDonateModalOpen(true)}
            onOpenAdminDashboard={() => selectTab("admin")}
            onOpenHeroPools={() => openDraftTool("pools")}
            onOpenPlans={() => selectTab("plans")}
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
            onOpenFeedback={() => {
              setSurveyError(null);
              setManualSurveyOpen(true);
            }}
          />
        </Suspense>
      )}
      {announcementPopupMessage && (
        <Suspense fallback={null}>
          <AnnouncementPopupModal
            message={announcementPopupMessage}
            onDismiss={dismissAnnouncementPopup}
            onOpenInbox={openInbox}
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
            onOpenAnalytics={sandboxBilling ? () => selectTab("analytics") : undefined}
            freePromoUntil={authUser?.is_paid ? null : freePromoUntil}
            isAuthenticated={authUser !== null}
            onOpenPromoProfile={
              sandboxBilling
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
            }}
          />
        </Suspense>
      )}
      {pendingMigration && (
        <Modal
          labelledBy={migrationTitleId}
          className="max-w-md border-gold/40"
          dismissDisabled={migrationBusy}
          onClose={migrationBusy ? () => {} : handleIgnoreMigration}
        >
          <div className="flex items-center justify-between gap-2 border-b border-line px-5 py-3.5">
            <h2 id={migrationTitleId} className="font-display text-sm font-bold tracking-wide text-ink sm:text-base">
              {t("พบข้อมูลดราฟต์จากโหมด Guest")}
            </h2>
            {!migrationBusy && (
              <button
                type="button"
                onClick={handleIgnoreMigration}
                aria-label={t("ปิด")}
                className="inline-flex h-8 w-8 items-center justify-center text-dim transition-colors hover:bg-panel-2 hover:text-ink"
              >
                <X size={18} />
              </button>
            )}
          </div>
          <div className="space-y-3 px-5 py-4 text-xs leading-relaxed text-muted sm:text-sm">
            <p className="text-ink">
              {t(
                "พบดราฟต์ในโหมด Guest ({0}) ย้ายเข้าบัญชี {1} ไหม?",
                [
                  pendingMigration.draft.actionsCount > 0 ? t("เลือก/แบน {0} ตัว", pendingMigration.draft.actionsCount) : null,
                  pendingMigration.draft.seriesCount > 0 ? t("บันทึก {0} เกม", pendingMigration.draft.seriesCount) : null,
                  pendingMigration.draft.globalBanCount > 0
                    ? t("Global Ban {0} ตัว", pendingMigration.draft.globalBanCount)
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · "),
                accountLabel(pendingMigration.user),
              )}
            </p>
            <p className="text-[11px] text-dim sm:text-xs">
              {t("รวมเข้ากับประวัติเดิมในบัญชีโดยไม่ลบของเก่า")}
            </p>
            {migrationError && (
              <div className="border border-red/40 bg-red/10 px-3 py-2 text-[11px] text-red sm:text-xs">
                {translateMessage(t, migrationError)}
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line bg-panel-2/40 px-5 py-3">
            <button
              type="button"
              disabled={migrationBusy}
              onClick={handleIgnoreMigration}
              className="min-h-9 border border-line-strong bg-panel px-4 py-1.5 font-display text-xs font-semibold text-muted transition-colors hover:border-ink/40 hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
            >
              <StableButtonLabel message="ข้าม" />
            </button>
            <button
              type="button"
              disabled={migrationBusy}
              onClick={() => void handleConfirmMigration()}
              className="min-h-9 border border-gold bg-gold px-4 py-1.5 font-display text-xs font-bold text-bg transition-colors hover:bg-gold/90 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <StableButtonLabel message={migrationBusy ? "กำลังรวมข้อมูล..." : "รวมเข้าบัญชี"} alternatives={["กำลังรวมข้อมูล...", "รวมเข้าบัญชี"]} />
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}

export default App;
