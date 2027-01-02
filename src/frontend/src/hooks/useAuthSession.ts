import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { getJson, setExpectedAuthUser, setSessionMismatchHandler } from "../api/client";
import type { AuthStatusResponse, AuthUser, PricingSurveyChoice } from "../types/auth";
import {
  broadcastAuthChange,
  formatOAuthError,
  loadGuestEntered,
  prepareAuthenticatedUser,
  readPendingGuestDraft,
  saveGuestEntered,
  subscribeAuthChange,
  type PendingGuestDraft,
} from "../utils/appStorage";
import { setPlanCatalog } from "../utils/planCatalog";
import { fetchHeroCatalogOnce } from "./useDraft";

interface UseAuthSessionOptions {
  onCloseAuthModal: () => void;
  onSessionMismatch?: () => void;
}

function sameAuthUser(prev: AuthUser | null, user: AuthUser): boolean {
  return (
    prev !== null &&
    prev.id === user.id &&
    prev.username === user.username &&
    prev.display_name === user.display_name &&
    prev.display_name_is_custom === user.display_name_is_custom &&
    prev.display_label === user.display_label &&
    prev.display_name_changes_remaining === user.display_name_changes_remaining &&
    prev.display_name_next_change_at === user.display_name_next_change_at &&
    prev.username_next_change_at === user.username_next_change_at &&
    prev.theme === user.theme &&
    prev.name_frame_color === user.name_frame_color &&
    prev.stripe_sandbox_enabled === user.stripe_sandbox_enabled &&
    prev.stripe_livemode === user.stripe_livemode &&
    prev.draft_history_limit === user.draft_history_limit &&
    prev.practice_history_limit === user.practice_history_limit &&
    prev.practice_weekly_used === user.practice_weekly_used &&
    prev.practice_weekly_limit === user.practice_weekly_limit &&
    prev.practice_weekly_reset_at === user.practice_weekly_reset_at &&
    prev.is_paid === user.is_paid &&
    prev.pass_tier === user.pass_tier &&
    prev.pass_source === user.pass_source &&
    prev.pass_expires_at === user.pass_expires_at &&
    prev.auth_provider === user.auth_provider
  );
}

/** Account session owner: guest entry, /auth/me refresh, sign-in finalization, and cross-tab auth sync. */
export function useAuthSession({ onCloseAuthModal, onSessionMismatch }: UseAuthSessionOptions) {
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [billingEnabled, setBillingEnabled] = useState(false);
  const [freePromoUntil, setFreePromoUntil] = useState<number | null>(null);
  const [pricingSurveyChoice, setPricingSurveyChoice] = useState<PricingSurveyChoice | null>(null);
  const [googleLoginEnabled, setGoogleLoginEnabled] = useState(false);
  const [discordLoginEnabled, setDiscordLoginEnabled] = useState(false);
  const [isAdminUser, setIsAdminUser] = useState(false);
  const [guestEntered, setGuestEntered] = useState<boolean>(loadGuestEntered);
  const [oauthError, setOauthError] = useState<string | null>(() => {
    const err = new URLSearchParams(window.location.search).get("auth_error");
    return formatOAuthError(err);
  });
  const [pendingMigration, setPendingMigration] = useState<{ user: AuthUser; draft: PendingGuestDraft } | null>(null);

  const authUserRef = useRef<AuthUser | null>(null);
  const authRefreshInFlightRef = useRef(false);
  const pendingForceRefreshRef = useRef(false);
  const authRefreshAbortRef = useRef<AbortController | null>(null);
  const lastAuthCheckAtRef = useRef(0);
  const authGenerationRef = useRef(0);

  const notifySessionMismatch = useEffectEvent(() => onSessionMismatch?.());

  const cancelInFlightAuthRefresh = useCallback(() => {
    authGenerationRef.current += 1;
    authRefreshAbortRef.current?.abort();
    authRefreshAbortRef.current = null;
    authRefreshInFlightRef.current = false;
    pendingForceRefreshRef.current = false;
  }, []);

  const updateGuestEntered = useCallback((enabled: boolean) => {
    saveGuestEntered(enabled);
    setGuestEntered(enabled);
  }, []);

  const finalizeAuthenticatedUser = useCallback(
    (user: AuthUser) => {
      cancelInFlightAuthRefresh();
      lastAuthCheckAtRef.current = Date.now();
      prepareAuthenticatedUser(user);
      setOauthError(null);
      setAuthUser(user);
      updateGuestEntered(false);
      onCloseAuthModal();
      broadcastAuthChange(user.username);
    },
    [cancelInFlightAuthRefresh, updateGuestEntered, onCloseAuthModal],
  );

  const applyAuthenticatedUser = useCallback(
    (
      user: AuthUser,
      fromGuestFlow: boolean,
      _surveyAnswered = false,
      surveyChoice: string | null = null,
      isAdmin = false,
    ) => {
      // Cancel any pre-login /auth/me before even branching into guest draft migration.
      cancelInFlightAuthRefresh();
      setIsAdminUser(isAdmin);
      setPricingSurveyChoice(
        surveyChoice === "willing" || surveyChoice === "not_willing" ? surveyChoice : null,
      );
      if (fromGuestFlow) {
        const pending = readPendingGuestDraft();
        if (pending) {
          onCloseAuthModal();
          setPendingMigration({ user, draft: pending });
          return;
        }
      }
      finalizeAuthenticatedUser(user);
    },
    [cancelInFlightAuthRefresh, finalizeAuthenticatedUser, onCloseAuthModal],
  );

  const clearSignedInState = useCallback(
    (nextOauthError?: string) => {
      cancelInFlightAuthRefresh();
      setExpectedAuthUser(null);
      setAuthUser(null);
      setIsAdminUser(false);
      setPricingSurveyChoice(null);
      setPendingMigration(null);
      updateGuestEntered(false);
      if (nextOauthError !== undefined) setOauthError(nextOauthError);
    },
    [cancelInFlightAuthRefresh, updateGuestEntered],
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

  const refreshAuthSession = useCallback(
    async (_signal?: AbortSignal, allowGuestMigration = false, force = false) => {
      const now = Date.now();
      if (authRefreshInFlightRef.current) {
        if (force) pendingForceRefreshRef.current = true;
        return;
      }
      if (!force && now - lastAuthCheckAtRef.current < 30_000) return;
      const generation = authGenerationRef.current;
      const controller = new AbortController();
      authRefreshAbortRef.current = controller;
      authRefreshInFlightRef.current = true;
      lastAuthCheckAtRef.current = now;
      try {
        do {
          pendingForceRefreshRef.current = false;
          const res = await getJson<AuthStatusResponse>("/auth/me", controller.signal);
          if (controller.signal.aborted || authGenerationRef.current !== generation) return;
          setBillingEnabled(Boolean(res.stripe_sandbox_enabled));
          setFreePromoUntil(res.free_promo_until ?? null);
          setPlanCatalog(res.plan_catalog);
          setGoogleLoginEnabled(Boolean(res.google_login_enabled));
          setDiscordLoginEnabled(Boolean(res.discord_login_enabled));
          if (res.authenticated && res.user) {
            setIsAdminUser(Boolean(res.is_admin));
            setPricingSurveyChoice(res.pricing_survey_choice ?? null);
            if (allowGuestMigration && loadGuestEntered()) {
              const pending = readPendingGuestDraft();
              if (pending) {
                onCloseAuthModal();
                setPendingMigration({ user: res.user, draft: pending });
                pendingForceRefreshRef.current = false;
                return;
              }
              updateGuestEntered(false);
            }
            const user = res.user;
            prepareAuthenticatedUser(user);
            setAuthUser((prev) => (sameAuthUser(prev, user) ? prev : user));
          } else {
            setExpectedAuthUser(null);
            setIsAdminUser(false);
            setPricingSurveyChoice(null);
            if (authUserRef.current !== null) {
              setOauthError("เซสชันหมดอายุ กรุณาล็อกอินใหม่");
            }
            setAuthUser(null);
          }
        } while (pendingForceRefreshRef.current && !controller.signal.aborted && authGenerationRef.current === generation);
      } catch {
        // Keep current client state on transient offline checks during focus refresh
      } finally {
        if (authRefreshAbortRef.current === controller) {
          authRefreshAbortRef.current = null;
          authRefreshInFlightRef.current = false;
        }
      }
    },
    [updateGuestEntered, onCloseAuthModal],
  );

  // Initial /auth/me hydration + hero catalog preload
  useEffect(() => {
    const ctrl = new AbortController();
    void fetchHeroCatalogOnce().catch(() => {});
    getJson<AuthStatusResponse>("/auth/me", ctrl.signal)
      .then((res) => {
        if (ctrl.signal.aborted) return;
        lastAuthCheckAtRef.current = Date.now();
        setBillingEnabled(Boolean(res.stripe_sandbox_enabled));
        setFreePromoUntil(res.free_promo_until ?? null);
        setPlanCatalog(res.plan_catalog);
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
        if (ctrl.signal.aborted) return;
        setExpectedAuthUser(null);
        setAuthUser(null);
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setAuthLoading(false);
      });
    return () => ctrl.abort();
  }, [updateGuestEntered]);

  // Detect expired/evicted sessions or cross-tab account switches immediately
  useEffect(() => {
    setSessionMismatchHandler((status) => {
      clearSignedInState(
        status === 409
          ? "มีการเปลี่ยนบัญชีในแท็บอื่น กรุณาเข้าสู่ระบบใหม่"
          : "เซสชันหมดอายุ กรุณาล็อกอินใหม่",
      );
      notifySessionMismatch();
    });
    return () => setSessionMismatchHandler(null);
  }, [clearSignedInState]);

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
    const onBillingChange = () => {
      void refreshAuthSession(undefined, false, true);
    };
    const unsubscribeAuth = subscribeAuthChange(() => {
      void refreshAuthSession(undefined, false, true);
    });
    window.addEventListener("focus", onFocusOrVisible);
    document.addEventListener("visibilitychange", onFocusOrVisible);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("billingchange", onBillingChange);
    window.addEventListener("activepasschange", onBillingChange);
    return () => {
      authRefreshAbortRef.current?.abort();
      unsubscribeAuth();
      window.removeEventListener("focus", onFocusOrVisible);
      document.removeEventListener("visibilitychange", onFocusOrVisible);
      window.removeEventListener("pageshow", onPageShow);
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
    const unsubscribeAuth = subscribeAuthChange(() => {
      void refreshAuthSession(undefined, true, true);
    });
    window.addEventListener("pageshow", onPageShow);
    return () => {
      cancelInFlightAuthRefresh();
      unsubscribeAuth();
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [isSignedIn, authLoading, refreshAuthSession, cancelInFlightAuthRefresh]);

  return {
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
    refreshAuthSession,
    applyAuthenticatedUser,
    finalizeAuthenticatedUser,
    cancelInFlightAuthRefresh,
    clearSignedInState,
  };
}
