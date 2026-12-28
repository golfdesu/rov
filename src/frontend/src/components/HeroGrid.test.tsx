// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LanguageProvider } from "../i18n/LanguageProvider";
import type { DraftStep, Hero, HeroRecommendation } from "../types/draft";
import { AiPanel } from "./AiPanel";
import { HeroGrid } from "./HeroGrid";

const STEP: DraftStep = { step: 4, side: "blue", action: "pick", phase: 1, label: "Blue Pick 1" };

const HEROES: Hero[] = [
  ...Array.from({ length: 10 }, (_, i) => ({
    id: i + 1,
    name: `Jungle${i + 1}`,
    role: "Assassin" as const,
    lane: "Jungle",
    main_pro_lane: "Jungle",
    tier: "S" as const,
  })),
  ...Array.from({ length: 12 }, (_, i) => ({
    id: i + 20,
    name: `Mid${i + 1}`,
    role: "Mage" as const,
    lane: "Mid",
    main_pro_lane: "Mid",
    tier: "A" as const,
  })),
];

const RECS: HeroRecommendation[] = HEROES.map((hero, idx) => ({
  hero_name: hero.name,
  rank: idx + 1,
  probability_pct: 50 - idx,
  predicted_win_rate_pct: 56 - idx * 0.2,
  primary_lane: hero.lane,
  primary_role: hero.role,
  synergy_edge_pct: 0,
  counter_edge_pct: 0,
  capabilities: [],
  flex_lanes: hero.name === "Jungle6" ? ["Mid"] : [],
}));

describe("HeroGrid lane-synced Top-10 AI ranking", () => {
  afterEach(() => {
    cleanup();
  });

  it("ranks contiguous Top 10 for the selected lane without leaking off-lane flex heroes", () => {
    const onLockHero = vi.fn();
    render(
      <LanguageProvider>
        <HeroGrid
          heroes={HEROES}
          unavailableHeroes={new Set()}
          recommendedRanks={new Map()}
          recommendations={RECS}
          missingAllyLanes={[]}
          currentStep={STEP}
          isHeroesLoading={false}
          onLockHero={onLockHero}
        />
      </LanguageProvider>,
    );

    expect(document.querySelector('[data-ai-top10-deck] [data-grid-hero="Jungle1"] [data-recommendation-rank="1"]')).toBeTruthy();
    expect(document.querySelector('[data-grid-hero="Jungle1"] [data-recommendation-wr="56"]')?.textContent).toBe("56%");
    expect(document.querySelector('[data-ai-top10-deck] [data-grid-hero="Mid1"]')).toBeNull();
    expect(document.querySelector('[data-grid-hero="Mid1"] [data-recommendation-rank]')).toBeNull();
    expect(document.querySelector('[data-grid-hero="Mid1"] [data-recommendation-wr]')).toBeNull();

    // Filter to Mid -> Jungle6 (not a Mid hero in catalog) does not leak into Mid grid,
    // and Mid1..Mid10 receive contiguous ranks #1..#10 inside the AI Top-10 deck with win rate badges.
    const midBtn = document.querySelector('[data-grid-lane="Mid"]') as HTMLButtonElement;
    fireEvent.click(midBtn);

    expect(document.querySelector('[data-grid-hero="Jungle6"]')).toBeNull();
    for (let i = 1; i <= 10; i++) {
      expect(document.querySelector(`[data-ai-top10-deck] [data-grid-hero="Mid${i}"] [data-recommendation-rank="${i}"]`)).toBeTruthy();
      expect(document.querySelector(`[data-grid-hero="Mid${i}"] [data-recommendation-wr]`)).toBeTruthy();
    }
    expect(document.querySelector('[data-ai-top10-deck] [data-grid-hero="Mid11"]')).toBeNull();
  });

  it("toggles mobile AI detail view synced with the active lane filter", () => {
    const onLockHero = vi.fn();
    render(
      <LanguageProvider>
        <HeroGrid
          heroes={HEROES}
          unavailableHeroes={new Set()}
          recommendedRanks={new Map()}
          recommendations={RECS}
          missingAllyLanes={[]}
          currentStep={STEP}
          isHeroesLoading={false}
          renderDetailView={({ recommendations: detailRecs, selectedLane }) => (
            <div data-testid="detail-view">
              <span data-testid="detail-lane">{selectedLane ?? "ALL"}</span>
              <span data-testid="detail-first">{detailRecs[0]?.hero_name ?? "none"}</span>
            </div>
          )}
          onLockHero={onLockHero}
        />
      </LanguageProvider>,
    );

    expect(document.querySelector('[data-testid="detail-view"]')).toBeNull();
    fireEvent.click(document.querySelector('[data-grid-mode="detail"]') as HTMLButtonElement);
    expect(document.querySelector('[data-testid="detail-lane"]')?.textContent).toBe("ALL");
    expect(document.querySelector('[data-testid="detail-first"]')?.textContent).toBe("Jungle1");

    fireEvent.click(document.querySelector('[data-grid-lane="Mid"]') as HTMLButtonElement);
    expect(document.querySelector('[data-testid="detail-lane"]')?.textContent).toBe("Mid");
    expect(document.querySelector('[data-testid="detail-first"]')?.textContent).toBe("Mid1");

    fireEvent.click(document.querySelector('[data-grid-mode="grid"]') as HTMLButtonElement);
    expect(document.querySelector('[data-testid="detail-view"]')).toBeNull();
  });

  it("filters mobile AI detail view by search while preserving original rank, Enter lock, and focus-safe toggle", () => {
    const onLockHero = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: query === "(max-width: 767px)",
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });

    try {
      render(
        <LanguageProvider>
          <HeroGrid
            heroes={HEROES}
            unavailableHeroes={new Set()}
            recommendedRanks={new Map()}
            recommendations={RECS}
            missingAllyLanes={[]}
            currentStep={STEP}
            isHeroesLoading={false}
            renderDetailView={({ recommendations: detailRecs, selectedLane, searchQuery, onLockHero: lockDetail }) => (
              <AiPanel
                recommendations={detailRecs}
                missingAllyLanes={[]}
                heroMap={new Map(HEROES.map((h) => [h.name, h]))}
                blueWinRate={52}
                winHistory={[50, 52]}
                searchQuery={searchQuery}
                embeddedList
                externalLane={selectedLane ?? "ALL"}
                maxItems={10}
                currentStep={STEP}
                isLoading={false}
                onLockHero={(hero, lane) => lockDetail(hero, lane)}
              />
            )}
            onLockHero={onLockHero}
          />
        </LanguageProvider>,
      );

      // Single semantic toggle flips aria-pressed without losing focus.
      const toggleBtn = document.querySelector("[data-grid-mode-toggle]") as HTMLButtonElement;
      toggleBtn.focus();
      expect(document.activeElement).toBe(toggleBtn);
      expect(toggleBtn.getAttribute("aria-pressed")).toBe("false");
      fireEvent.click(toggleBtn);
      expect(toggleBtn.getAttribute("aria-pressed")).toBe("true");
      expect(document.activeElement).toBe(toggleBtn);

      // Grid hero counter is hidden while in mobile Detail mode.
      expect(document.body.textContent).not.toContain(`${HEROES.length}/${HEROES.length}`);

      // Filtering for rank #8 keeps its original #8 rank badge (not renumbered or promoted to #1).
      const searchInput = document.querySelector("input") as HTMLInputElement;
      expect(searchInput).toBeTruthy();
      fireEvent.change(searchInput, { target: { value: "Jungle8" } });
      expect(document.querySelector('[data-recommendation-rank="8"]')?.textContent).toBe("#8");
      expect(document.querySelector('[data-recommendation-rank="1"]')).toBeNull();

      // Enter on 0 matches does not lock any hero.
      fireEvent.change(searchInput, { target: { value: "NoSuchHero" } });
      fireEvent.keyDown(searchInput, { key: "Enter" });
      expect(onLockHero).not.toHaveBeenCalled();

      // Enter on a matching detail hero locks it; when onLockHero returns false, search stays intact.
      fireEvent.change(searchInput, { target: { value: "Jungle8" } });
      fireEvent.keyDown(searchInput, { key: "Enter" });
      expect(onLockHero).toHaveBeenCalledWith("Jungle8", undefined);
      expect(searchInput.value).toBe("Jungle8");

      // Second lock succeeds (returns true) -> clears search query.
      fireEvent.keyDown(searchInput, { key: "Enter" });
      expect(onLockHero).toHaveBeenCalledTimes(2);
      expect(searchInput.value).toBe("");
    } finally {
      Object.defineProperty(window, "matchMedia", { writable: true, value: originalMatchMedia });
    }
  });

  it("ignores allyPoolHeroLanes lane overrides on BAN turns", () => {
    const banStep: DraftStep = { step: 0, side: "blue", action: "ban", phase: 1, label: "Blue Ban 1" };
    const allyPoolHeroLanes = new Map<string, Set<"DS_Lane" | "Jungle" | "Mid" | "Dragon_Lane" | "Roam">>([
      ["Jungle1", new Set(["Mid"])],
    ]);
    render(
      <LanguageProvider>
        <HeroGrid
          heroes={HEROES}
          unavailableHeroes={new Set()}
          recommendedRanks={new Map()}
          recommendations={RECS}
          missingAllyLanes={[]}
          allyPoolHeroLanes={allyPoolHeroLanes}
          currentStep={banStep}
          isHeroesLoading={false}
          onLockHero={vi.fn()}
        />
      </LanguageProvider>,
    );

    fireEvent.click(document.querySelector('[data-grid-lane="Mid"]') as HTMLButtonElement);
    expect(document.querySelector('[data-grid-hero="Jungle1"]')).toBeNull();
    expect(document.querySelector('[data-grid-hero="Mid1"]')).toBeTruthy();
  });
});
