// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createTranslator, LanguageContext } from "../i18n/language";
import type { AppTheme } from "../utils/theme";
import { ProfileView } from "./ProfileView";

const themeNames = ["Nakroth", "Murad", "Lorion", "Enzo", "Omen", "Y'bneth", "Maloch", "Keera", "Raz"];

beforeEach(() => {
  document.documentElement.removeAttribute("data-theme");
});

afterEach(cleanup);

function renderProfile(
  isPaid: boolean,
  isAdmin: boolean,
  overrides?: { theme?: AppTheme; name_frame_color?: string | null; pass_tier?: "pro" | "duo" | "business" | null },
) {
  const onOpenPlans = vi.fn();
  const onSaveAppearance = vi.fn(async () => {});
  const onLogout = vi.fn();
  render(
    <LanguageContext.Provider value={{ language: "th", setLanguage: () => {}, t: createTranslator("th") }}>
      <ProfileView
        user={{
          id: 1,
          username: "player",
          display_name: "Player",
          is_paid: isPaid,
          pass_tier: overrides?.pass_tier ?? null,
          theme: overrides?.theme ?? "violet",
          name_frame_color: overrides?.name_frame_color ?? null,
        }}
        isAdmin={isAdmin}
        onSaveDisplayName={vi.fn(async () => {})}
        onSaveUsername={vi.fn(async () => {})}
        onSaveAppearance={onSaveAppearance}
        onOpenHeroPools={vi.fn()}
        onOpenPlans={onOpenPlans}
        onLogout={onLogout}
      />
    </LanguageContext.Provider>,
  );
  const themeButton = screen.getByRole<HTMLButtonElement>("button", { name: "ธีม" });
  const frameGroup = within(screen.getByRole("radiogroup", { name: "กรอบชื่อ" }));
  return { themeButton, frameGroup, onOpenPlans, onSaveAppearance, onLogout };
}

it("locks custom themes and name frame colors for free users and offers an upgrade", () => {
  const { themeButton, frameGroup, onOpenPlans, onSaveAppearance } = renderProfile(
    false,
    false,
    { theme: "navy", name_frame_color: "#3b9eff" },
  );

  expect(themeButton.disabled).toBe(true);
  expect(themeButton.textContent).toContain("Nakroth");
  fireEvent.click(themeButton);
  expect(screen.queryByRole("listbox", { name: "ธีม" })).toBeNull();
  const frameRadios = frameGroup.getAllByRole<HTMLButtonElement>("radio");
  expect(frameRadios.map((radio) => radio.getAttribute("aria-label"))).toEqual([
    "ทอง",
    "ฟ้า",
    "เขียว",
    "ม่วง",
    "แดง",
    "ส้ม",
    "เงิน",
  ]);
  for (const radio of frameRadios) {
    expect(radio.disabled).toBe(true);
    expect(radio.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(radio);
  }
  expect(screen.getByLabelText<HTMLInputElement>("สีอื่น").disabled).toBe(true);
  expect(screen.getByText("เฉพาะแพ็กเกจ Pro ขึ้นไป")).toBeTruthy();
  expect(onSaveAppearance).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "ดูแพ็กเกจ" }));
  expect(onOpenPlans).toHaveBeenCalledTimes(1);
});

it.each([
  ["pro", false, "ทอง", "rgb(245, 196, 81)"],
  ["duo", false, "เขียว", "rgb(52, 211, 153)"],
  ["business", false, "ฟ้า", "rgb(59, 158, 255)"],
  ["pro", true, "ม่วง", "rgb(192, 132, 252)"],
] as const)("defaults %s (admin=%s) name frame color to %s when unset", (tier, isAdmin, label, rgb) => {
  const { frameGroup } = renderProfile(true, isAdmin, { pass_tier: tier, name_frame_color: null });
  expect(frameGroup.getByRole<HTMLButtonElement>("radio", { name: label }).getAttribute("aria-checked")).toBe("true");
  const preview = screen.getByTestId("name-frame-preview");
  expect(preview.style.borderColor).toBe(rgb);
  expect(preview.querySelector("svg")?.style.color).toBe(rgb);
  expect(within(preview).getByText("@player").className).toContain("text-ink");
  expect(screen.queryByRole("button", { name: "รีเซ็ต" })).toBeNull();
});

it.each([
  ["paid subscriber", true, false],
  ["admin (server sends is_paid: true)", true, true],
] as const)("allows a %s to save theme and name frame colors to their account", async (_label, isPaid, isAdmin) => {
  const { themeButton, frameGroup, onSaveAppearance } = renderProfile(isPaid, isAdmin, {
    theme: "navy",
    name_frame_color: "#3b9eff",
  });

  expect(themeButton.disabled).toBe(false);
  expect(themeButton.textContent).toContain("Lorion");
  expect(frameGroup.getByRole<HTMLButtonElement>("radio", { name: "ฟ้า" }).getAttribute("aria-checked")).toBe("true");
  const preview = screen.getByTestId("name-frame-preview");
  expect(preview.style.borderColor).toBe("rgb(59, 158, 255)");
  expect(preview.style.backgroundColor).toBe("rgba(59, 158, 255, 0.133)");
  expect(preview.querySelector("svg")?.style.color).toBe("rgb(59, 158, 255)");
  expect(within(preview).getByText("@player").className).toContain("text-ink");

  fireEvent.click(themeButton);
  const listbox = within(screen.getByRole("listbox", { name: "ธีม" }));
  for (const name of themeNames) {
    expect(listbox.getByRole("option", { name })).toBeTruthy();
  }
  expect(listbox.getByRole("option", { name: "Lorion" }).getAttribute("aria-selected")).toBe("true");
  fireEvent.click(listbox.getByRole("option", { name: "Y'bneth" }));
  await waitFor(() => expect(onSaveAppearance).toHaveBeenCalledWith({ theme: "forest" }));

  fireEvent.click(frameGroup.getByRole("radio", { name: "เขียว" }));
  await waitFor(() => expect(onSaveAppearance).toHaveBeenCalledWith({ name_frame_color: "#34d399" }));

  const picker = screen.getByLabelText<HTMLInputElement>("สีอื่น");
  fireEvent.change(picker, { target: { value: "#12ab34" } });
  fireEvent.click(screen.getByRole("button", { name: "ใช้สีนี้" }));
  await waitFor(() => expect(onSaveAppearance).toHaveBeenCalledWith({ name_frame_color: "#12ab34" }));

  fireEvent.click(screen.getByRole("button", { name: "รีเซ็ต" }));
  await waitFor(() => expect(onSaveAppearance).toHaveBeenCalledWith({ name_frame_color: null }));
});

it("renders a logout button in the profile header and calls onLogout when clicked", () => {
  const { onLogout } = renderProfile(false, false);
  fireEvent.click(screen.getByRole("button", { name: "ออกจากระบบ" }));
  expect(onLogout).toHaveBeenCalledTimes(1);
});
