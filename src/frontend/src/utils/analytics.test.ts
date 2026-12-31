import { afterEach, describe, expect, test, vi } from "vitest";

/** A posthog stand-in that, like the real one, keeps the identified user between page loads. */
function fakePosthog(stored: string | null) {
  let distinctId = stored ?? "anon-1";
  let identified = stored !== null;
  let optedOut = false;
  return {
    calls: [] as string[],
    ready: false,
    init: vi.fn(function (this: { ready: boolean }, _key: string, _config: object) {
      this.ready = true;
    }),
    opt_out_capturing() {
      optedOut = true;
      this.calls.push("opt_out");
    },
    opt_in_capturing() {
      optedOut = false;
      this.calls.push("opt_in");
    },
    has_opted_out_capturing() {
      return optedOut;
    },
    get_property(prop: string) {
      return prop === "$user_state" ? (identified ? "identified" : "anonymous") : undefined;
    },
    get_distinct_id() {
      return distinctId;
    },
    reset() {
      this.calls.push("reset");
      distinctId = "anon-2";
      identified = false;
    },
    identify(id: string) {
      this.calls.push(`identify:${id}`);
      distinctId = id;
      identified = true;
    },
    capture(name: string) {
      this.calls.push(`capture:${name}:${distinctId}`);
    },
  };
}

/** A fresh page load of the analytics module with posthog holding `stored`. */
async function pageLoad(stored: string | null) {
  vi.resetModules();
  const ph = fakePosthog(stored);
  vi.doMock("posthog-js/dist/module.slim.no-external", () => ({ default: ph }));
  vi.stubEnv("VITE_POSTHOG_KEY", "phc_test");
  vi.stubGlobal("window", { setTimeout: (cb: () => void) => cb() });
  const analytics = await import("./analytics");
  const loaded = async () => {
    analytics.initAnalytics();
    // The queue is flushed in the same step that initializes posthog.
    await vi.waitFor(() => expect(ph.ready).toBe(true));
  };
  return { analytics, ph, loaded };
}

describe("analytics identity across page loads", () => {
  afterEach(() => {
    vi.doUnmock("posthog-js/dist/module.slim.no-external");
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  test("a signed-out load drops the user posthog kept from an earlier sign-in", async () => {
    const { analytics, ph, loaded } = await pageLoad("user_a");
    analytics.resetAnalyticsUser(); // /auth/me said guest, before posthog loaded
    analytics.captureAnalyticsEvent("checkout_started");
    await loaded();
    expect(ph.calls).toEqual(["reset", "capture:checkout_started:anon-2"]);
  });

  test("a signed-out load after posthog is ready also drops the stored user", async () => {
    const { analytics, ph, loaded } = await pageLoad("user_a");
    await loaded();
    analytics.resetAnalyticsUser();
    expect(ph.calls).toEqual(["reset"]);
  });

  test("a guest without a stored user keeps its anonymous id", async () => {
    const { analytics, ph, loaded } = await pageLoad(null);
    analytics.resetAnalyticsUser();
    await loaded();
    analytics.resetAnalyticsUser();
    expect(ph.calls).toEqual([]);
  });

  test("does not capture URL fragments containing live room invite tokens", async () => {
    const { ph, loaded } = await pageLoad(null);
    await loaded();
    expect(ph.init).toHaveBeenCalledWith("phc_test", expect.objectContaining({ disable_capture_url_hashes: true }));
  });

  test("another user signing in starts from a clean identity, the same user does not", async () => {
    const other = await pageLoad("user_a");
    other.analytics.identifyAnalyticsUser("user_b");
    await other.loaded();
    expect(other.ph.calls).toEqual(["reset", "identify:user_b"]);

    const same = await pageLoad("user_a");
    await same.loaded();
    same.analytics.identifyAnalyticsUser("user_a");
    expect(same.ph.calls).toEqual(["identify:user_a"]);
  });

  test("enables SPA history_change pageviews", async () => {
    const { ph, loaded } = await pageLoad(null);
    await loaded();
    expect(ph.init).toHaveBeenCalledWith("phc_test", expect.objectContaining({ capture_pageview: "history_change" }));
  });

  test("opt-out drops queued and subsequent admin events before and after load", async () => {
    const before = await pageLoad(null);
    before.analytics.identifyAnalyticsUser("admin_u", { plan_tier: "business" });
    before.analytics.captureAnalyticsEvent("draft_started");
    before.analytics.setAnalyticsOptOut(true);
    before.analytics.captureAnalyticsEvent("tab_plans");
    await before.loaded();
    expect(before.ph.init).toHaveBeenCalledWith(
      "phc_test",
      expect.objectContaining({ opt_out_capturing_by_default: true }),
    );
    expect(before.ph.calls).toEqual(["opt_out"]);

    const after = await pageLoad(null);
    await after.loaded();
    after.analytics.setAnalyticsOptOut(true);
    after.analytics.identifyAnalyticsUser("admin_u");
    after.analytics.captureAnalyticsEvent("tab_plans");
    expect(after.ph.calls).toEqual(["opt_out"]);

    after.analytics.setAnalyticsOptOut(false);
    after.analytics.captureAnalyticsEvent("tab_plans");
    expect(after.ph.calls).toEqual(["opt_out", "opt_in", "capture:tab_plans:anon-1"]);
  });

  test("deduplicates identify calls with identical properties and re-identifies on change", async () => {
    const { analytics, ph, loaded } = await pageLoad(null);
    await loaded();
    analytics.identifyAnalyticsUser("user_a", { plan_tier: "pro", language: "th" });
    analytics.identifyAnalyticsUser("user_a", { language: "th", plan_tier: "pro" });
    analytics.identifyAnalyticsUser("user_a", { plan_tier: "pro", language: "en" });
    expect(ph.calls).toEqual(["identify:user_a", "identify:user_a"]);
  });
});
