// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createTranslator, LanguageContext, loadEnglishMessages, type Language } from "../../i18n/language";
import { LANE_CYCLE, LANE_SHORT } from "../../utils/draft";
import { LaneBar } from "./LaneBar";
import { ToggleChip } from "./ToggleChip";

afterEach(cleanup);

it.each<Language>(["th", "en"])("keeps lane abbreviations and localized accessible labels in %s", async (language) => {
  const t = createTranslator(language, await loadEnglishMessages());
  const onChange = vi.fn();
  render(
    <LanguageContext.Provider value={{ language, setLanguage: () => {}, t }}>
      <LaneBar value="ALL" onChange={onChange} includeAll allValue="ALL" ariaLabel={t("เลน")}
        missingLanes={new Set(["Jungle"])} getButtonProps={(lane) => ({ "data-grid-lane": lane })} />
    </LanguageContext.Provider>,
  );

  const group = within(screen.getByRole("group", { name: t("เลน") }));
  expect(group.getByRole("button", { name: t("ทั้งหมด") }).getAttribute("aria-pressed")).toBe("true");
  for (const lane of LANE_CYCLE) {
    const button = group.getByRole("button", { name: t(LANE_SHORT[lane].th) });
    expect(button.textContent).toBe(LANE_SHORT[lane].en);
    expect(button.getAttribute("data-grid-lane")).toBe(lane);
  }
  const jungle = group.getByRole("button", { name: t(LANE_SHORT.Jungle.th) });
  expect(jungle.title).toBe(`${t(LANE_SHORT.Jungle.th)}${t(" (เลนที่ทีมยังขาด)")}`);
  expect(jungle.getAttribute("aria-description")).toBe(t(" (เลนที่ทีมยังขาด)").trim());
  fireEvent.click(jungle);
  expect(onChange).toHaveBeenCalledWith("Jungle");
  fireEvent.click(group.getByRole("button", { name: t("ทั้งหมด") }));
  expect(onChange).toHaveBeenLastCalledWith("ALL");
});

it("moves the five-lane indicator and preserves count contrast", () => {
  const props = { onChange: vi.fn(), layout: "grid" as const, slidingIndicator: true, counts: { DS_Lane: 0, Jungle: 3 } };
  const { rerender } = render(<LaneBar {...props} value="DS_Lane" />);
  const indicator = screen.getByRole("group").firstElementChild as HTMLElement;
  const expected = document.createElement("span").style;
  expected.width = "calc((100% - 1.5rem) / 5)";
  expect(indicator.style.width).toBe(expected.width);
  expected.transform = "translateX(calc(0 * (100% + 0.375rem)))";
  expect(indicator.style.transform).toBe(expected.transform);
  expect(screen.getByText("(0)").classList.contains("text-gold/90")).toBe(true);
  expect(screen.getByText("(3)").classList.contains("text-muted")).toBe(true);

  rerender(<LaneBar {...props} value="Jungle" />);
  expected.transform = "translateX(calc(100% + 0.375rem))";
  expect(indicator.style.transform).toBe(expected.transform);
  expect(screen.getByRole("button", { name: LANE_SHORT.Jungle.th }).classList.contains("bg-transparent")).toBe(true);
  expect(screen.getByText("(3)").classList.contains("text-gold/90")).toBe(true);
});

it("uses the default All value and six columns when requested", () => {
  const onChange = vi.fn();
  render(<LaneBar value="Mid" onChange={onChange} includeAll layout="grid" showIcons={false} />);
  const group = screen.getByRole("group");
  expect(group.classList.contains("grid-cols-6")).toBe(true);
  expect(within(group).getAllByRole("button")).toHaveLength(6);
  fireEvent.click(within(group).getByRole("button", { name: "ทั้งหมด" }));
  expect(onChange).toHaveBeenCalledWith("All");
});

it("supports standard button props and appends caller styles", () => {
  const onClick = vi.fn();
  render(<ToggleChip active={false} size="lg" inactiveTone="line" disabled type="submit" onClick={onClick} className="custom-chip">Chip</ToggleChip>);
  const button = screen.getByRole("button", { name: "Chip" });
  expect(button.getAttribute("type")).toBe("submit");
  expect(button.getAttribute("aria-pressed")).toBe("false");
  expect(button.classList.contains("bg-line/70")).toBe(true);
  expect(button.className.endsWith("custom-chip")).toBe(true);
  fireEvent.click(button);
  expect(onClick).not.toHaveBeenCalled();
});
