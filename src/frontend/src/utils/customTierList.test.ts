import { afterEach, describe, expect, test, vi } from "vitest";
import type { Hero } from "../types/draft";
import {
  addTierRow,
  assignHeroToTier,
  clearTierHeroes,
  COLLECTION_STORAGE_KEY,
  createEmptyTierList,
  createFromProMeta,
  createNewTierList,
  createTierListCollection,
  deleteTierList,
  duplicateTierList,
  getActiveTierList,
  getAssignedHeroSet,
  loadCustomTierList,
  loadTierListCollection,
  moveTierRow,
  removeHeroFromTiers,
  removeTierRow,
  saveCustomTierList,
  saveTierListCollection,
  selectTierList,
  STORAGE_KEY,
  updateActiveTierList,
  updateTierRow,
} from "./customTierList";

afterEach(() => {
  vi.unstubAllGlobals();
});

const SAMPLE_HEROES: Hero[] = [
  {
    id: 1,
    name: "Florentino",
    role: "Fighter",
    lane: "DS_Lane",
    tier: "S",
    lane_tiers: { DS_Lane: "S" },
  },
  {
    id: 2,
    name: "Edras",
    role: "Fighter",
    lane: "Jungle, Dragon_Lane",
    tier: "S",
    lane_tiers: { Jungle: "S", Dragon_Lane: "B" },
  },
  {
    id: 3,
    name: "Nakroth",
    role: "Assassin",
    lane: "Jungle",
    tier: "S+",
    lane_tiers: { Jungle: "S+" },
  },
  {
    id: 4,
    name: "Krixi",
    role: "Mage",
    lane: "Mid",
    tier: "A",
    lane_tiers: { Mid: "A" },
  },
];

describe("customTierList", () => {
  test("createEmptyTierList creates 5 standard rows with no placed heroes", () => {
    const state = createEmptyTierList("My Meta", "Season 2026");
    expect(state.title).toBe("My Meta");
    expect(state.subtitle).toBe("Season 2026");
    expect(state.rows.map((r) => r.label)).toEqual(["S+", "S", "A", "B", "C"]);
    expect(getAssignedHeroSet(state).size).toBe(0);
  });

  test("createFromProMeta populates overall tiers and per-lane tiers cleanly", () => {
    const all = createFromProMeta(SAMPLE_HEROES, null, "Pro Meta");
    const rowByLabel = Object.fromEntries(all.rows.map((r) => [r.label, r.heroes]));
    expect(rowByLabel["S+"]).toEqual(["Nakroth"]);
    expect(rowByLabel.S).toEqual(["Edras", "Florentino"]);
    expect(rowByLabel.A).toEqual(["Krixi"]);

    const dragonOnly = createFromProMeta(SAMPLE_HEROES, "Dragon_Lane", "Dragon Lane");
    const dlByLabel = Object.fromEntries(dragonOnly.rows.map((r) => [r.label, r.heroes]));
    expect(dlByLabel.S).toEqual([]);
    expect(dlByLabel.B).toEqual(["Edras"]);
    expect(getAssignedHeroSet(dragonOnly)).toEqual(new Set(["Edras"]));
  });

  test("assignHeroToTier deduplicates across rows and supports reordering", () => {
    let state = createEmptyTierList();
    state = assignHeroToTier(state, "Nakroth", "tier-s-plus");
    state = assignHeroToTier(state, "Florentino", "tier-s-plus");
    state = assignHeroToTier(state, "Krixi", "tier-s-plus", 0);
    expect(state.rows[0].heroes).toEqual(["Krixi", "Nakroth", "Florentino"]);

    state = assignHeroToTier(state, "Nakroth", "tier-s");
    expect(state.rows[0].heroes).toEqual(["Krixi", "Florentino"]);
    expect(state.rows[1].heroes).toEqual(["Nakroth"]);
    expect(getAssignedHeroSet(state)).toEqual(new Set(["Krixi", "Florentino", "Nakroth"]));

    state = removeHeroFromTiers(state, "Krixi");
    expect(state.rows[0].heroes).toEqual(["Florentino"]);

    state = clearTierHeroes(state);
    expect(getAssignedHeroSet(state).size).toBe(0);
  });

  test("row mutations add, rename, recolor, reorder, and never delete the last row", () => {
    let state = createEmptyTierList();
    state = addTierRow(state, "God", "rose");
    expect(state.rows).toHaveLength(6);
    const added = state.rows[5];
    expect(added.label).toBe("God");
    expect(added.color).toBe("rose");

    state = updateTierRow(state, added.id, { label: "SS", color: "gold" });
    expect(state.rows[5].label).toBe("SS");
    expect(state.rows[5].color).toBe("gold");

    state = moveTierRow(state, added.id, "up");
    expect(state.rows[4].id).toBe(added.id);

    for (const row of state.rows.slice()) {
      state = removeTierRow(state, row.id);
    }
    expect(state.rows).toHaveLength(1);
  });

  test("saveCustomTierList and loadCustomTierList round-trip and deduplicate corrupted storage", () => {
    const entries = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => entries.get(key) ?? null,
        setItem: (key: string, value: string) => entries.set(key, value),
        removeItem: (key: string) => entries.delete(key),
      },
    });

    let state = createEmptyTierList("Saved Board", "Coach");
    state = assignHeroToTier(state, "Florentino", "tier-s-plus");
    saveCustomTierList(state);

    const loaded = loadCustomTierList();
    expect(loaded).not.toBeNull();
    expect(loaded?.title).toBe("Saved Board");
    expect(loaded?.subtitle).toBe("Coach");
    expect(loaded?.rows[0].heroes).toEqual(["Florentino"]);

    entries.set(
      STORAGE_KEY,
      JSON.stringify({
        title: "Corrupt",
        rows: [
          { id: "r1", label: "S", color: "invalid", heroes: ["Edras", "Edras"] },
          { id: "r2", label: "A", color: "sky", heroes: ["Edras", "Krixi"] },
        ],
      }),
    );
    const sanitized = loadCustomTierList();
    expect(sanitized?.rows[0].color).toBe("slate");
    expect(sanitized?.rows[0].heroes).toEqual(["Edras"]);
    expect(sanitized?.rows[1].heroes).toEqual(["Krixi"]);
  });

  test("multi-list collection creates, duplicates, switches, updates, deletes, and migrates v1", () => {
    const entries = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => entries.get(key) ?? null,
        setItem: (key: string, value: string) => entries.set(key, value),
        removeItem: (key: string) => entries.delete(key),
      },
    });

    // Migrate v1 list automatically into v2 collection
    const v1 = assignHeroToTier(createEmptyTierList("Legacy Jungle"), "Nakroth", "tier-s-plus");
    saveCustomTierList(v1);
    let collection = loadTierListCollection();
    expect(collection.lists).toHaveLength(1);
    expect(getActiveTierList(collection).title).toBe("Legacy Jungle");
    expect(getActiveTierList(collection).rows[0].heroes).toEqual(["Nakroth"]);

    // Create second list & modify active
    collection = createNewTierList(collection, "Mid Lane");
    expect(collection.lists).toHaveLength(2);
    expect(getActiveTierList(collection).title).toBe("Mid Lane");
    collection = updateActiveTierList(collection, (active) => assignHeroToTier(active, "Krixi", "tier-s"));
    expect(getActiveTierList(collection).rows[1].heroes).toEqual(["Krixi"]);

    // Duplicate active
    collection = duplicateTierList(collection, collection.activeId, "(Copy)");
    expect(collection.lists).toHaveLength(3);
    expect(getActiveTierList(collection).title).toBe("Mid Lane (Copy)");
    expect(getActiveTierList(collection).rows[1].heroes).toEqual(["Krixi"]);

    // Switch and delete down to last list (must keep at least 1)
    collection = selectTierList(collection, collection.lists[0].id);
    expect(getActiveTierList(collection).title).toBe("Legacy Jungle");
    saveTierListCollection(collection);
    expect(entries.has(`${COLLECTION_STORAGE_KEY}:guest`)).toBe(true);

    const reloaded = loadTierListCollection();
    expect(reloaded.lists).toHaveLength(3);

    // Account scopes are isolated and untouched fresh accounts start with updatedAt === 0
    const aliceFresh = loadTierListCollection("user:alice");
    expect(aliceFresh.updatedAt).toBe(0);
    expect(aliceFresh.lists[0].updatedAt).toBe(0);
    saveTierListCollection(collection, "user:alice");
    const bobFresh = loadTierListCollection("user:bob");
    expect(bobFresh.updatedAt).toBe(0);
    expect(bobFresh.lists).toHaveLength(1);
    expect(loadTierListCollection("user:alice").lists).toHaveLength(3);

    let narrowed = createTierListCollection(collection.lists[0]);
    narrowed = deleteTierList(narrowed, narrowed.activeId);
    expect(narrowed.lists).toHaveLength(1);
  });
});
