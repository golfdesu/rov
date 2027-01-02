import { afterEach, expect, test, vi } from "vitest";
import { migrateUserScopedStorage } from "./appStorage";
import { navigateTo } from "./navigation";
import { browserStorage } from "./storage";

afterEach(() => vi.unstubAllGlobals());

test("browser storage preserves strings and distinguishes missing values", () => {
  const entries = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => entries.set(key, value),
      removeItem: (key: string) => entries.delete(key),
    },
  });
  browserStorage.setItem("draft", "");
  expect(browserStorage.getItem("draft")).toBe("");
  browserStorage.removeItem("draft");
  expect(browserStorage.getItem("draft")).toBeNull();
});

test("a blocked storage getter leaves error handling to the caller", () => {
  vi.stubGlobal("window", {
    get localStorage() {
      throw new DOMException("Blocked", "SecurityError");
    },
  });
  expect(() => browserStorage.getItem("guest")).toThrow("Blocked");
  expect(() => browserStorage.setItem("guest", "1")).toThrow("Blocked");
  expect(() => browserStorage.removeItem("guest")).toThrow("Blocked");
});

test("migrateUserScopedStorage migrates tier v2, practice, session board, and paired rank state+sync safely", () => {
  const local = new Map<string, string>([
    ["minidraft_custom_tier_lists_v2:user:oldname", '{"lists":[{"id":"1"}]}'],
    ["minidraft_rank_state_v1:user:oldname", '{"localPools":{"Mid":["Tulen"]}}'],
    ["minidraft_rank_sync_v1:user:oldname", '{"version":5,"unsynced":true}'],
    ["rov_practice_draft:v1:user:oldname", '{"stepIndex":2}'],
    ["rov_practice_meta:v1:user:oldname", '{"gameCount":3}'],
    ["rov_practice_comfort:v1:user:oldname", '{"Tulen":4}'],
  ]);
  const session = new Map<string, string>([
    ["minidraft_rank_board_v1:user:oldname", '{"hidden":["Aya"]}'],
  ]);
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (k: string) => local.get(k) ?? null,
      setItem: (k: string, v: string) => local.set(k, v),
      removeItem: (k: string) => local.delete(k),
    },
    sessionStorage: {
      getItem: (k: string) => session.get(k) ?? null,
      setItem: (k: string, v: string) => session.set(k, v),
    },
  });

  migrateUserScopedStorage("oldname", "newname");
  expect(local.get("minidraft_custom_tier_lists_v2:user:newname")).toBe('{"lists":[{"id":"1"}]}');
  expect(local.get("minidraft_rank_state_v1:user:newname")).toBe('{"localPools":{"Mid":["Tulen"]}}');
  expect(local.get("minidraft_rank_sync_v1:user:newname")).toBe('{"version":5,"unsynced":true}');
  expect(local.get("rov_practice_draft:v1:user:newname")).toBe('{"stepIndex":2}');
  expect(local.get("rov_practice_meta:v1:user:newname")).toBe('{"gameCount":3}');
  expect(local.get("rov_practice_comfort:v1:user:newname")).toBe('{"Tulen":4}');
  expect(session.get("minidraft_rank_board_v1:user:newname")).toBe('{"hidden":["Aya"]}');

  // Orphaned rank_sync without rank_state must never be copied onto another username.
  local.set("minidraft_rank_sync_v1:user:orphan", '{"version":9,"unsynced":true}');
  migrateUserScopedStorage("orphan", "fresh");
  expect(local.has("minidraft_rank_sync_v1:user:fresh")).toBe(false);
});

test("navigateTo strips query strings on same-path navigation and skips duplicate hash room pushes", () => {
  const pushed: string[] = [];
  const loc = { pathname: "/tier", search: "?share=ABC", hash: "" };
  const dispatched: string[] = [];
  vi.stubGlobal("window", {
    location: loc,
    history: {
      pushState: (_s: unknown, _t: string, url: string) => {
        pushed.push(url);
        const parsed = new URL(url, "https://minidraft.app");
        loc.pathname = parsed.pathname;
        loc.search = parsed.search;
        loc.hash = parsed.hash;
      },
      replaceState: vi.fn(),
    },
    dispatchEvent: (ev: Event) => {
      dispatched.push(ev.type);
      return true;
    },
  });

  navigateTo("/tier");
  expect(pushed).toEqual(["/tier"]);
  expect(loc.search).toBe("");

  navigateTo("/room/ABCD2345#t=secret");
  navigateTo("/room/ABCD2345#t=secret");
  expect(pushed).toEqual(["/tier", "/room/ABCD2345#t=secret"]);
  expect(dispatched).toHaveLength(2);
});
