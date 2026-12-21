// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createTranslator, LanguageContext } from "../i18n/language";
import { browserStorage } from "../utils/storage";
import { initTheme } from "../utils/theme";
import { ProfileView } from "./ProfileView";

const themeStorageKey = "minidraft_theme_v1";
const themeNames = ["สนธยา", "ชาร์โคล", "กรมท่า", "ทับทิม"];

beforeEach(() => {
  browserStorage.removeItem(themeStorageKey);
  document.documentElement.removeAttribute("data-theme");
});

afterEach(cleanup);

function renderProfile(isPaid: boolean, isAdmin: boolean) {
  const onOpenPlans = vi.fn();
  render(
    <LanguageContext.Provider value={{ language: "th", setLanguage: () => {}, t: createTranslator("th") }}>
      <ProfileView
        user={{ id: 1, username: "player", display_name: "Player", is_paid: isPaid }}
        isAdmin={isAdmin}
        onSaveDisplayName={vi.fn(async () => {})}
        onSaveUsername={vi.fn(async () => {})}
        onOpenHeroPools={vi.fn()}
        onOpenPlans={onOpenPlans}
      />
    </LanguageContext.Provider>,
  );
  const group = within(screen.getByRole("radiogroup", { name: "ธีมสี" }));
  const radios = themeNames.map((name) => group.getByRole<HTMLButtonElement>("radio", { name }));
  return { radios, onOpenPlans };
}

it("locks custom themes for free users and offers an upgrade", () => {
  browserStorage.setItem(themeStorageKey, "navy");
  initTheme();
  const { radios: [violet, ...customThemes], onOpenPlans } = renderProfile(false, false);

  expect(violet.getAttribute("aria-checked")).toBe("true");
  expect(violet.disabled).toBe(false);
  for (const radio of customThemes) {
    expect(radio.disabled).toBe(true);
    expect(radio.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(radio);
  }
  expect(screen.getByText("เปลี่ยนธีมสีได้เฉพาะแพ็กเกจ Pro ขึ้นไป")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "ดูแพ็กเกจ" }));
  expect(onOpenPlans).toHaveBeenCalledTimes(1);
  expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
  expect(browserStorage.getItem(themeStorageKey)).toBe("navy");
});

it.each([
  ["paid subscriber", true, false],
  ["admin (server sends is_paid: true)", true, true],
] as const)("allows a %s to select and persist a custom theme", (_label, isPaid, isAdmin) => {
  const { radios } = renderProfile(isPaid, isAdmin);

  expect(radios.every((radio) => !radio.disabled)).toBe(true);
  const crimson = screen.getByRole("radio", { name: "ทับทิม" });
  fireEvent.click(crimson);
  expect(crimson.getAttribute("aria-checked")).toBe("true");
  expect(document.documentElement.getAttribute("data-theme")).toBe("crimson");
  expect(browserStorage.getItem(themeStorageKey)).toBe("crimson");
});
