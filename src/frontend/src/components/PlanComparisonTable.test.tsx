// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { createTranslator, LanguageContext, loadEnglishMessages } from "../i18n/language";
import { DEFAULT_PLAN_CATALOG, resetPlanCatalog, setPlanCatalog } from "../utils/planCatalog";
import { PlanComparisonTable } from "./PlanComparisonTable";

afterEach(() => {
  cleanup();
  resetPlanCatalog();
});

it("renders the new feature rows from the server plan catalog", async () => {
  setPlanCatalog({
    ...DEFAULT_PLAN_CATALOG,
    limits: {
      ...DEFAULT_PLAN_CATALOG.limits,
      free_weekly_predict: 420,
      free_weekly_game_plan: 25,
      free_weekly_practice: 40,
      free_rooms: 2,
      paid_rooms: 6,
      free_room_hours: 3,
      paid_room_hours: 48,
      free_ranked_pool_per_lane: 4,
      ranked_pool_per_lane: 12,
    },
  });
  const t = createTranslator("en", await loadEnglishMessages());
  render(
    <LanguageContext.Provider value={{ language: "en", setLanguage: () => {}, t }}>
      <PlanComparisonTable />
    </LanguageContext.Provider>,
  );

  const table = within(screen.getByRole("table"));
  expect(table.getByText("AI suggestions (Draft & Practice)")).toBeTruthy();
  expect(table.getByText("420/week")).toBeTruthy();
  expect(table.getByText("25 drafts/week")).toBeTruthy();
  expect(table.getByText("40 games/week")).toBeTruthy();
  expect(table.getByText("2 rooms · 3h · Bo7 · Private AI")).toBeTruthy();
  expect(table.getAllByText("6 rooms · 48h · Bo7 · Private AI")).toHaveLength(3);
  expect(table.getByText("4 per lane")).toBeTruthy();
  expect(table.getAllByText("12 per lane")).toHaveLength(3);
  expect(table.getByText("Draft replay review")).toBeTruthy();
  expect(table.getByText("Cross-device Tier List sync")).toBeTruthy();
});
