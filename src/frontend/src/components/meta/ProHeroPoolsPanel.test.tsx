// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as heroPoolsApi from "../../api/heroPools";
import * as metaExplorerApi from "../../api/metaExplorer";
import * as proPoolsApi from "../../api/proPools";
import { LanguageProvider } from "../../i18n/LanguageProvider";
import type { Hero } from "../../types/draft";
import { MetaExplorerView } from "../MetaExplorerView";
import { ProHeroPoolsPanel } from "./ProHeroPoolsPanel";

const HEROES: Hero[] = [
  { id: 1, name: "Iggy", role: "Mage", lane: "Mid", main_pro_lane: "Mid", tier: "S" },
  { id: 2, name: "Tamyn", role: "Support", lane: "Roam", main_pro_lane: "Roam", tier: "S+" },
  { id: 3, name: "Florentino", role: "Fighter", lane: "DS_Lane", main_pro_lane: "DS_Lane", tier: "S" },
];
const HERO_MAP = new Map(HEROES.map((h) => [h.name, h]));

const DATA: proPoolsApi.ProPoolsResponse = {
  season: 2026,
  source_updated_at: "2026-12-20",
  total_games: 10,
  tournaments: [{ id: "rpl-2026-winter", league: "RPL", name: "RPL 2026 Winter", games: 10 }],
  teams: [
    { code: "BRU", name: "Buriram United Esports", league: "RPL" },
    { code: "BOOM", name: "BOOM Esports", league: "AOG" },
  ],
  team_tournaments: [
    {
      tournament_id: "rpl-2026-winter",
      league: "RPL",
      team: "BRU",
      games: 10,
      wins: 7,
      ban_slots_recorded: 40,
      ban_slots_expected: 40,
      opponent_bans: [{ hero: "Tamyn", bans: 4 }],
    },
    {
      tournament_id: "rpl-2026-winter",
      league: "RPL",
      team: "BOOM",
      games: 6,
      wins: 4,
      ban_slots_recorded: 24,
      ban_slots_expected: 24,
      opponent_bans: [],
    },
  ],
  players: [
    { id: "nunu", name: "NuNu", flag: "th", primary_lane: "Mid", latest_team: "BRU", latest_league: "RPL", teams: ["BRU"] },
    { id: "deawwy", name: "Deawwy", flag: "th", primary_lane: "Roam", latest_team: "BRU", latest_league: "RPL", teams: ["BRU"] },
    { id: "summer", name: "Summer", flag: "th", primary_lane: "Roam", latest_team: "BRU", latest_league: "RPL", teams: ["BRU"] },
    { id: "ductiep", name: "DucTiep", flag: "vn", primary_lane: "DS_Lane", latest_team: "BOOM", latest_league: "AOG", teams: ["BOOM"] },
  ],
  lane_pools: [
    {
      tournament_id: "rpl-2026-winter",
      league: "RPL",
      team: "BRU",
      lane: "Mid",
      games: 10,
      wins: 7,
      attribution: "verified",
      player_ids: ["nunu"],
      heroes: [{ hero: "Iggy", games: 6, wins: 5 }],
    },
    {
      tournament_id: "rpl-2026-winter",
      league: "RPL",
      team: "BRU",
      lane: "Roam",
      games: 10,
      wins: 7,
      attribution: "shared_lane",
      player_ids: ["deawwy", "summer"],
      heroes: [{ hero: "Tamyn", games: 4, wins: 3 }],
    },
    {
      tournament_id: "rpl-2026-winter",
      league: "RPL",
      team: "BOOM",
      lane: "DS_Lane",
      games: 6,
      wins: 4,
      attribution: "verified",
      player_ids: ["ductiep"],
      heroes: [{ hero: "Florentino", games: 6, wins: 4 }],
    },
  ],
};

describe("ProHeroPoolsPanel & /pro-pools routing", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    proPoolsApi.clearCachedProPoolsForTest();
  });

  it("renders shared-lane badges and handles safe Merge/Replace import with billingchange dispatch", async () => {
    const getPools = vi.spyOn(heroPoolsApi, "getHeroPools").mockResolvedValue({
      personal: [
        {
          id: 9,
          scope: "personal",
          team_name: "BRU",
          lanes: { DS_Lane: ["Florentino"], Jungle: [], Mid: [], Dragon_Lane: [], Roam: [] },
          updated_at: 12345,
        },
      ],
      team: [],
      personal_limit: 2,
      team_limit: 0,
      is_paid: false,
      team_tier: null,
    });
    const savePool = vi.spyOn(heroPoolsApi, "saveHeroPool").mockResolvedValue({
      id: 9,
      scope: "personal",
      team_name: "BRU",
      lanes: { DS_Lane: ["Florentino"], Jungle: [], Mid: ["Iggy"], Dragon_Lane: [], Roam: ["Tamyn"] },
      updated_at: 12346,
    });
    const onBillingChange = vi.fn();
    window.addEventListener("billingchange", onBillingChange);

    try {
      render(
        <LanguageProvider>
          <ProHeroPoolsPanel
            data={DATA}
            loading={false}
            error={false}
            heroes={HEROES}
            heroMap={HERO_MAP}
            league="ALL"
            lane="ALL"
            query=""
            authUser={{ id: 1, username: "coach", is_paid: false } as never}
            billingEnabled
          />
        </LanguageProvider>,
      );

      // Shared lane badge is visible on Deawwy's card.
      expect(document.querySelector('[data-pro-player="deawwy"]')?.textContent).toContain("Summer");

      // Switch to Team 5-Lane view by clicking BRU chip on NuNu's card.
      const teamChip = document.querySelector('[data-pro-player="nunu"] button') as HTMLButtonElement;
      fireEvent.click(teamChip);

      const importBtn = document.querySelector('[data-import-pro-pool="BRU"]') as HTMLButtonElement;
      expect(importBtn).toBeTruthy();
      fireEvent.click(importBtn);

      await waitFor(() => expect(getPools).toHaveBeenCalledTimes(1));
      // Conflict dialog appears because BRU already exists; clicking confirm merges without losing Florentino.
      const mergeBtn = Array.from(document.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("รวมเข้าของเดิม"),
      ) as HTMLButtonElement;
      expect(mergeBtn).toBeTruthy();
      fireEvent.click(mergeBtn);

      await waitFor(() => expect(savePool).toHaveBeenCalledTimes(1));
      expect(savePool).toHaveBeenCalledWith(
        expect.objectContaining({
          scope: "personal",
          team_name: "BRU",
          pool_id: 9,
          base_updated_at: 12345,
          lanes: expect.objectContaining({
            DS_Lane: ["Florentino"],
            Mid: ["Iggy"],
            Roam: ["Tamyn"],
          }),
        }),
      );
      expect(onBillingChange).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener("billingchange", onBillingChange);
    }
  });

  it("prompts sign-in for guests without calling saveHeroPool", () => {
    const onAuth = vi.fn();
    const savePool = vi.spyOn(heroPoolsApi, "saveHeroPool");

    render(
      <LanguageProvider>
        <ProHeroPoolsPanel
          data={DATA}
          loading={false}
          error={false}
          heroes={HEROES}
          heroMap={HERO_MAP}
          league="ALL"
          lane="ALL"
          query=""
          authUser={null}
          billingEnabled
          onOpenAuthModal={onAuth}
        />
      </LanguageProvider>,
    );

    fireEvent.click(document.querySelector('[data-pro-player="nunu"] button') as HTMLButtonElement);
    fireEvent.click(document.querySelector('[data-import-pro-pool="BRU"]') as HTMLButtonElement);
    expect(onAuth).toHaveBeenCalledTimes(1);
    expect(savePool).not.toHaveBeenCalled();
  });

  it("skips fetchMetaExplorer when viewing /pro-pools and loads only fetchProPools", async () => {
    const metaSpy = vi.spyOn(metaExplorerApi, "fetchMetaExplorer");
    const poolsSpy = vi.spyOn(proPoolsApi, "fetchProPools").mockResolvedValue(DATA);

    render(
      <LanguageProvider>
        <MetaExplorerView
          heroes={HEROES}
          heroMap={HERO_MAP}
          initialTab="players"
          canonicalPath="/pro-pools"
          authUser={null}
          billingEnabled
        />
      </LanguageProvider>,
    );

    await waitFor(() => expect(poolsSpy).toHaveBeenCalledTimes(1));
    expect(metaSpy).not.toHaveBeenCalled();
    expect(document.querySelector('[data-pro-player="nunu"]')).toBeTruthy();
  });

  it("filters players via the dedicated player search box and restores team selection when cleared in Team 5-Lane mode", () => {
    render(
      <LanguageProvider>
        <ProHeroPoolsPanel
          data={DATA}
          loading={false}
          error={false}
          heroes={HEROES}
          heroMap={HERO_MAP}
          league="ALL"
          lane="ALL"
          query=""
          authUser={null}
          billingEnabled={false}
        />
      </LanguageProvider>,
    );

    const searchInput = document.querySelector('input[aria-label="ค้นหาชื่อนักแข่ง"]') as HTMLInputElement;
    expect(searchInput).toBeTruthy();

    // Accent-insensitive Vietnamese search matches DucTiep.
    fireEvent.change(searchInput, { target: { value: "ĐứcTiệp" } });
    expect(document.querySelector('[data-pro-player="ductiep"]')).toBeTruthy();
    expect(document.querySelector('[data-pro-player="nunu"]')).toBeNull();

    // Zero results state.
    fireEvent.change(searchInput, { target: { value: "nobody-here" } });
    expect(document.querySelectorAll("[data-pro-player]").length).toBe(0);

    // Clear search, switch to Team 5-Lane mode, select BRU explicitly, then search DucTiep -> BOOM auto-displays with highlight.
    fireEvent.change(searchInput, { target: { value: "" } });
    const teamModeBtn = Array.from(document.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("ทีม 5 เลน"),
    ) as HTMLButtonElement;
    fireEvent.click(teamModeBtn);
    fireEvent.click(document.querySelector('[data-pro-team-btn="BRU"]') as HTMLButtonElement);
    expect(document.querySelector('[data-pro-team-btn="BRU"]')?.getAttribute("aria-pressed")).toBe("true");

    fireEvent.change(searchInput, { target: { value: "ductiep" } });
    expect(document.querySelector('[data-pro-team-btn="BOOM"]')).toBeTruthy();
    expect(document.querySelector('[data-pro-team-btn="BRU"]')).toBeNull();
    expect(document.querySelector('[data-pro-roster-player="ductiep"]')?.getAttribute("data-matched")).toBe("true");

    // Clearing search restores prior BRU selection.
    fireEvent.change(searchInput, { target: { value: "" } });
    expect(document.querySelector('[data-pro-team-btn="BRU"]')?.getAttribute("aria-pressed")).toBe("true");
  });
});
