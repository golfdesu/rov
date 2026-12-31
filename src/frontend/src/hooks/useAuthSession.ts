import { useCallback, useEffect, useRef } from "react";
import { getJson, setExpectedAuthUser } from "../api/client";

import { fetchHeroCatalogOnce } from "./useDraft";
import type { AuthStatusResponse, AuthUser, PricingSurveyChoice } from "../types/auth";
import {
  broadcastAuthChange,
  loadGuestEntered,
  prepareAuthenticatedUser,
  readPendingGuestDraft,
  saveGuestEntered,
  type PendingGuestDraft,
} from "../utils/appStorage";
import { APP_NAVIGATE_EVENT } from "../utils/navigation";
import { setPlanCatalog } from "../utils/planCatalog";
import type { Dispatch, RefObject, SetStateAction } from "react";
import { initialTab, type Tab } from "../appTabs";

export interface AuthSessionDeps {
  setGuestEntered: Dispatch<SetStateAction<boolean>>;
  lastAuthCheckAtRef: RefObject<number>;
  setOauthError: Dispatch<SetStateAction<string | null>>;
  setAuthUser: Dispatch<SetStateAction<AuthUser | null>>;
  setAuthModalOpen: Dispatch<SetStateAction<boolean>>;
  setIsAdminUser: Dispatch<SetStateAction<boolean>>;
  setPricingSurveyChoice: Dispatch<SetStateAction<PricingSurveyChoice | null>>;
  setPendingMigration: Dispatch<SetStateAction<{ user: AuthUser; draft: PendingGuestDraft } | null>>;
  authUserRef: RefObject<AuthUser | null>;
  authUser: AuthUser | null;
  setTab: Dispatch<SetStateAction<Tab>>;
  authRefreshInFlightRef: RefObject<boolean>;
  pendingForceRefreshRef: RefObject<boolean>;
  authRefreshAbortRef: RefObject<AbortController | null>;
  setBillingEnabled: Dispatch<SetStateAction<boolean>>;
  setFreePromoUntil: Dispatch<SetStateAction<number | null>>;
  setGoogleLoginEnabled: Dispatch<SetStateAction<boolean>>;
  setDiscordLoginEnabled: Dispatch<SetStateAction<boolean>>;
  setAuthLoading: Dispatch<SetStateAction<boolean>>;
}

/** Account session: guest entry, /auth/me refresh, sign-in finalization and cross-tab auth sync (moved from App). */
export function useAuthSession({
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
}: AuthSessionDeps) {
  const authGenerationRef = useRef(0);

  const cancelInFlightAuthRefresh = useCallback(() => {
    authGenerationRef.current += 1;
    authRefreshAbortRef.current?.abort();
    authRefreshAbortRef.current = null;
    authRefreshInFlightRef.current = false;
    pendingForceRefreshRef.current = false;
  }, [authRefreshAbortRef, authRefreshInFlightRef, pendingForceRefreshRef]);

  const updateGuestEntered = useCallback((enabled: boolean) => {
    saveGuestEntered(enabled);
    setGuestEntered(enabled);
  }, [setGuestEntered]);

  const finalizeAuthenticatedUser = useCallback(
    (user: AuthUser) => {
      cancelInFlightAuthRefresh();
      lastAuthCheckAtRef.current = Date.now();
      prepareAuthenticatedUser(user);
      setOauthError(null);
      setAuthUser(user);
      updateGuestEntered(false);
      setAuthModalOpen(false);
      broadcastAuthChange(user.username);
    },
    [cancelInFlightAuthRefresh, updateGuestEntered, lastAuthCheckAtRef, setOauthError, setAuthModalOpen, setAuthUser],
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
          setAuthModalOpen(false);
          setPendingMigration({ user, draft: pending });
          return;
        }
      }
      finalizeAuthenticatedUser(user);
    },
    [cancelInFlightAuthRefresh, finalizeAuthenticatedUser, setPricingSurveyChoice, setPendingMigration, setIsAdminUser, setAuthModalOpen],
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
  }, [authUser, authUserRef]);

  useEffect(() => {
    const syncTab = () => setTab(initialTab());
    window.addEventListener("popstate", syncTab);
    window.addEventListener(APP_NAVIGATE_EVENT, syncTab);
    return () => {
      window.removeEventListener("popstate", syncTab);
      window.removeEventListener(APP_NAVIGATE_EVENT, syncTab);
    };
  }, [setTab]);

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
                ? prev : user
            ));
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
    [updateGuestEntered, pendingForceRefreshRef, authUserRef, setDiscordLoginEnabled, setIsAdminUser, setAuthModalOpen, setBillingEnabled, authRefreshAbortRef, setAuthUser, setPricingSurveyChoice, lastAuthCheckAtRef, setFreePromoUntil, setPendingMigration, authRefreshInFlightRef, setGoogleLoginEnabled, setOauthError],
  );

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
  }, [updateGuestEntered, setPricingSurveyChoice, setAuthUser, setDiscordLoginEnabled, lastAuthCheckAtRef, setFreePromoUntil, setPendingMigration, setIsAdminUser, setGoogleLoginEnabled, setBillingEnabled, setAuthLoading]);

  return { updateGuestEntered, refreshAuthSession, applyAuthenticatedUser, finalizeAuthenticatedUser, cancelInFlightAuthRefresh };
}
