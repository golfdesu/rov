import { afterEach, expect, test, vi } from "vitest";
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
