import type { Hero, LaneKey } from "../types/draft";
import { CUSTOM_TIER_LIST_STORAGE_KEY } from "./appStorage";
import { heroLanes } from "./draft";
import { browserStorage } from "./storage";

export type TierColorKey = "gold" | "amber" | "sky" | "emerald" | "violet" | "rose" | "slate";

export interface CustomTierRow {
  id: string;
  label: string;
  color: TierColorKey;
  heroes: string[];
}

export interface CustomTierListState {
  id: string;
  title: string;
  subtitle: string;
  rows: CustomTierRow[];
  updatedAt: number;
}

export interface CustomTierListCollection {
  lists: CustomTierListState[];
  activeId: string;
  updatedAt: number;
}

export interface TierColorStyle {
  /** Tailwind classes for the tier badge cell in UI. */
  badgeClass: string;
  /** Tailwind background class for the color picker swatch dot. */
  swatchClass: string;
  /** Hex background fill for the Canvas share card badge. */
  badgeBg: string;
  /** Hex text color for the Canvas share card badge. */
  badgeText: string;
  /** Hex accent stroke for the Canvas share card row. */
  accentHex: string;
}

export const TIER_COLOR_KEYS: readonly TierColorKey[] = [
  "gold",
  "amber",
  "sky",
  "emerald",
  "violet",
  "rose",
  "slate",
];

export const TIER_COLOR_PALETTE: Record<TierColorKey, TierColorStyle> = {
  gold: {
    badgeClass: "bg-gold/20 text-gold",
    swatchClass: "bg-gold",
    badgeBg: "#3d3014",
    badgeText: "#f5c451",
    accentHex: "#f5c451",
  },
  amber: {
    badgeClass: "bg-amber-500/20 text-amber-300",
    swatchClass: "bg-amber-400",
    badgeBg: "#3b2814",
    badgeText: "#fcd34d",
    accentHex: "#fbbf24",
  },
  sky: {
    badgeClass: "bg-sky-500/20 text-sky-300",
    swatchClass: "bg-sky-400",
    badgeBg: "#132c3d",
    badgeText: "#7dd3fc",
    accentHex: "#38bdf8",
  },
  emerald: {
    badgeClass: "bg-emerald-500/20 text-emerald-300",
    swatchClass: "bg-emerald-400",
    badgeBg: "#123328",
    badgeText: "#6ee7b7",
    accentHex: "#34d399",
  },
  violet: {
    badgeClass: "bg-violet-500/20 text-violet-300",
    swatchClass: "bg-violet-400",
    badgeBg: "#281e42",
    badgeText: "#c4b5fd",
    accentHex: "#a78bfa",
  },
  rose: {
    badgeClass: "bg-rose-500/20 text-rose-300",
    swatchClass: "bg-rose-400",
    badgeBg: "#3c1925",
    badgeText: "#fda4af",
    accentHex: "#fb7185",
  },
  slate: {
    badgeClass: "bg-panel-2 text-dim",
    swatchClass: "bg-slate-400",
    badgeBg: "#1c2638",
    badgeText: "#cbd5e1",
    accentHex: "#94a3b8",
  },
};

export const DEFAULT_TIER_ROWS: readonly Omit<CustomTierRow, "heroes">[] = [
  { id: "tier-s-plus", label: "S+", color: "gold" },
  { id: "tier-s", label: "S", color: "amber" },
  { id: "tier-a", label: "A", color: "sky" },
  { id: "tier-b", label: "B", color: "emerald" },
  { id: "tier-c", label: "C", color: "slate" },
];

export const STORAGE_KEY = CUSTOM_TIER_LIST_STORAGE_KEY;
export const COLLECTION_STORAGE_KEY = "minidraft_custom_tier_lists_v2";
export const DEFAULT_TIER_LIST_TITLE = "RoV Tier List";
export const MAX_TIER_LISTS = 30;
export const MAX_TIER_ROWS = 12;

let lastTimestamp = 0;

function nowMs(minAfter = 0): number {
  const next = Math.max(Date.now(), lastTimestamp + 1, minAfter + 1);
  lastTimestamp = next;
  return next;
}

function makeListId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `tl-${crypto.randomUUID().slice(0, 12)}`;
  }
  return `tl-${nowMs().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function isTierColorKey(value: unknown): value is TierColorKey {
  return typeof value === "string" && (TIER_COLOR_KEYS as readonly string[]).includes(value);
}

function parseTimestamp(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return Math.floor(value);
  if (typeof value === "string") {
    const ms = Date.parse(value);
    if (Number.isFinite(ms) && ms > 0) return Math.floor(ms);
  }
  return nowMs();
}

export function createEmptyTierList(
  title = DEFAULT_TIER_LIST_TITLE,
  subtitle = "",
  id = makeListId(),
): CustomTierListState {
  return {
    id,
    title,
    subtitle,
    rows: DEFAULT_TIER_ROWS.map((row) => ({ ...row, heroes: [] })),
    updatedAt: nowMs(),
  };
}

export function createFromProMeta(
  heroes: readonly Hero[],
  lane: LaneKey | null,
  title = DEFAULT_TIER_LIST_TITLE,
  subtitle = "",
  id = makeListId(),
): CustomTierListState {
  const buckets = new Map<string, string[]>();
  for (const row of DEFAULT_TIER_ROWS) buckets.set(row.label, []);

  const filtered = heroes
    .filter((hero) => lane === null || heroLanes(hero.lane).includes(lane))
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name));

  const seen = new Set<string>();
  for (const hero of filtered) {
    if (seen.has(hero.name)) continue;
    seen.add(hero.name);
    const tier = (lane && hero.lane_tiers?.[lane]) ?? hero.tier;
    const bucket = buckets.get(tier) ?? buckets.get("C");
    if (bucket) bucket.push(hero.name);
  }

  return {
    id,
    title,
    subtitle,
    rows: DEFAULT_TIER_ROWS.map((row) => ({
      ...row,
      heroes: buckets.get(row.label) ?? [],
    })),
    updatedAt: nowMs(),
  };
}

export function getAssignedHeroSet(state: CustomTierListState): Set<string> {
  const assigned = new Set<string>();
  for (const row of state.rows) {
    for (const hero of row.heroes) assigned.add(hero);
  }
  return assigned;
}

export function countPlacedHeroes(state: CustomTierListState): number {
  return getAssignedHeroSet(state).size;
}

export function assignHeroToTier(
  state: CustomTierListState,
  heroName: string,
  targetRowId: string,
  targetIndex?: number,
): CustomTierListState {
  if (!state.rows.some((row) => row.id === targetRowId)) return state;
  const rows = state.rows.map((row) => {
    const cleaned = row.heroes.filter((name) => name !== heroName);
    if (row.id !== targetRowId) {
      return cleaned.length === row.heroes.length ? row : { ...row, heroes: cleaned };
    }
    const nextHeroes = cleaned.slice();
    const index =
      targetIndex === undefined
        ? nextHeroes.length
        : Math.max(0, Math.min(targetIndex, nextHeroes.length));
    nextHeroes.splice(index, 0, heroName);
    return { ...row, heroes: nextHeroes };
  });
  return { ...state, rows, updatedAt: nowMs(state.updatedAt) };
}

export function removeHeroFromTiers(state: CustomTierListState, heroName: string): CustomTierListState {
  let changed = false;
  const rows = state.rows.map((row) => {
    if (!row.heroes.includes(heroName)) return row;
    changed = true;
    return { ...row, heroes: row.heroes.filter((name) => name !== heroName) };
  });
  return changed ? { ...state, rows, updatedAt: nowMs(state.updatedAt) } : state;
}

export function clearTierHeroes(state: CustomTierListState): CustomTierListState {
  return {
    ...state,
    rows: state.rows.map((row) => (row.heroes.length > 0 ? { ...row, heroes: [] } : row)),
    updatedAt: nowMs(state.updatedAt),
  };
}

export function addTierRow(
  state: CustomTierListState,
  label?: string,
  color?: TierColorKey,
): CustomTierListState {
  if (state.rows.length >= MAX_TIER_ROWS) return state;
  const existingIds = new Set(state.rows.map((row) => row.id));
  let suffix = state.rows.length + 1;
  while (existingIds.has(`tier-custom-${suffix}`)) suffix += 1;
  const nextColor = color ?? TIER_COLOR_KEYS[state.rows.length % TIER_COLOR_KEYS.length];
  const nextLabel = (label ?? `T${state.rows.length + 1}`).slice(0, 12);
  return {
    ...state,
    rows: [...state.rows, { id: `tier-custom-${suffix}`, label: nextLabel, color: nextColor, heroes: [] }],
    updatedAt: nowMs(state.updatedAt),
  };
}

export function removeTierRow(state: CustomTierListState, rowId: string): CustomTierListState {
  if (state.rows.length <= 1) return state;
  const rows = state.rows.filter((row) => row.id !== rowId);
  return rows.length === state.rows.length ? state : { ...state, rows, updatedAt: nowMs(state.updatedAt) };
}

export function updateTierRow(
  state: CustomTierListState,
  rowId: string,
  patch: { label?: string; color?: TierColorKey },
): CustomTierListState {
  let changed = false;
  const rows = state.rows.map((row) => {
    if (row.id !== rowId) return row;
    changed = true;
    return {
      ...row,
      label: patch.label !== undefined ? patch.label.slice(0, 12) : row.label,
      color: patch.color !== undefined ? patch.color : row.color,
    };
  });
  return changed ? { ...state, rows, updatedAt: nowMs(state.updatedAt) } : state;
}

export function moveTierRow(
  state: CustomTierListState,
  rowId: string,
  direction: "up" | "down",
): CustomTierListState {
  const index = state.rows.findIndex((row) => row.id === rowId);
  if (index < 0) return state;
  const target = direction === "up" ? index - 1 : index + 1;
  if (target < 0 || target >= state.rows.length) return state;
  const rows = state.rows.slice();
  const [moved] = rows.splice(index, 1);
  rows.splice(target, 0, moved);
  return { ...state, rows, updatedAt: nowMs(state.updatedAt) };
}

export function createTierListCollection(initialList?: CustomTierListState): CustomTierListCollection {
  const first = initialList ?? createEmptyTierList();
  return {
    lists: [first],
    activeId: first.id,
    updatedAt: first.updatedAt,
  };
}

export function getActiveTierList(collection: CustomTierListCollection): CustomTierListState {
  return collection.lists.find((item) => item.id === collection.activeId) ?? collection.lists[0];
}

export function selectTierList(collection: CustomTierListCollection, listId: string): CustomTierListCollection {
  if (collection.activeId === listId || !collection.lists.some((item) => item.id === listId)) {
    return collection;
  }
  return {
    ...collection,
    activeId: listId,
    updatedAt: nowMs(collection.updatedAt),
  };
}

export function createNewTierList(
  collection: CustomTierListCollection,
  title?: string,
  subtitle = "",
): CustomTierListCollection {
  if (collection.lists.length >= MAX_TIER_LISTS) return collection;
  const nextTitle = (title ?? `Tier List ${collection.lists.length + 1}`).slice(0, 60);
  const created = createEmptyTierList(nextTitle, subtitle);
  return {
    lists: [...collection.lists, created],
    activeId: created.id,
    updatedAt: nowMs(collection.updatedAt),
  };
}

export function duplicateTierList(
  collection: CustomTierListCollection,
  listId: string,
  copySuffix = "(Copy)",
): CustomTierListCollection {
  if (collection.lists.length >= MAX_TIER_LISTS) return collection;
  const source = collection.lists.find((item) => item.id === listId);
  if (!source) return collection;
  const stamp = nowMs(collection.updatedAt);
  const baseTitle = source.title.trim() || DEFAULT_TIER_LIST_TITLE;
  const cloned: CustomTierListState = {
    id: makeListId(),
    title: `${baseTitle} ${copySuffix}`.slice(0, 60),
    subtitle: source.subtitle,
    rows: source.rows.map((row) => ({ ...row, heroes: row.heroes.slice() })),
    updatedAt: stamp,
  };
  return {
    lists: [...collection.lists, cloned],
    activeId: cloned.id,
    updatedAt: stamp,
  };
}

export function deleteTierList(collection: CustomTierListCollection, listId: string): CustomTierListCollection {
  if (collection.lists.length <= 1) return collection;
  const index = collection.lists.findIndex((item) => item.id === listId);
  if (index < 0) return collection;
  const lists = collection.lists.filter((item) => item.id !== listId);
  const nextActive =
    collection.activeId === listId
      ? (lists[Math.min(index, lists.length - 1)]?.id ?? lists[0].id)
      : collection.activeId;
  return {
    lists,
    activeId: nextActive,
    updatedAt: nowMs(collection.updatedAt),
  };
}

export function updateActiveTierList(
  collection: CustomTierListCollection,
  updater: (active: CustomTierListState) => CustomTierListState,
): CustomTierListCollection {
  const active = getActiveTierList(collection);
  const updated = updater(active);
  if (updated === active) return collection;
  const stamp = nowMs(Math.max(collection.updatedAt, updated.updatedAt));
  const stamped: CustomTierListState = { ...updated, id: active.id, updatedAt: stamp };
  return {
    lists: collection.lists.map((item) => (item.id === active.id ? stamped : item)),
    activeId: active.id,
    updatedAt: stamp,
  };
}

function sanitizeTierListItem(raw: unknown, fallbackId: string): CustomTierListState | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  if (!Array.isArray(record.rows) || record.rows.length === 0) return null;

  const seenHeroes = new Set<string>();
  const seenRowIds = new Set<string>();
  const rows: CustomTierRow[] = [];

  for (const item of record.rows.slice(0, MAX_TIER_ROWS)) {
    if (!item || typeof item !== "object") continue;
    const rowObj = item as Record<string, unknown>;
    const rawId = typeof rowObj.id === "string" && rowObj.id.trim() ? rowObj.id.trim() : `tier-${rows.length + 1}`;
    if (seenRowIds.has(rawId)) continue;
    seenRowIds.add(rawId);

    const rawLabel = typeof rowObj.label === "string" ? rowObj.label.slice(0, 12) : `T${rows.length + 1}`;
    const color: TierColorKey = isTierColorKey(rowObj.color) ? rowObj.color : "slate";
    const heroes: string[] = [];
    if (Array.isArray(rowObj.heroes)) {
      for (const hero of rowObj.heroes) {
        if (typeof hero === "string" && hero && !seenHeroes.has(hero)) {
          seenHeroes.add(hero);
          heroes.push(hero);
        }
      }
    }
    rows.push({ id: rawId, label: rawLabel, color, heroes });
  }

  if (rows.length === 0) return null;
  const id = typeof record.id === "string" && record.id.trim() ? record.id.trim().slice(0, 64) : fallbackId;
  return {
    id,
    title: typeof record.title === "string" ? record.title.slice(0, 60) : DEFAULT_TIER_LIST_TITLE,
    subtitle: typeof record.subtitle === "string" ? record.subtitle.slice(0, 80) : "",
    rows,
    updatedAt: parseTimestamp(record.updatedAt),
  };
}

export function sanitizeTierListCollection(raw: unknown): CustomTierListCollection | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  if (!Array.isArray(record.lists) || record.lists.length === 0) return null;

  const seenIds = new Set<string>();
  const lists: CustomTierListState[] = [];
  for (const item of record.lists.slice(0, MAX_TIER_LISTS)) {
    const cleaned = sanitizeTierListItem(item, `tl-${lists.length + 1}`);
    if (!cleaned || seenIds.has(cleaned.id)) continue;
    seenIds.add(cleaned.id);
    lists.push(cleaned);
  }
  if (lists.length === 0) return null;

  const activeId =
    typeof record.activeId === "string" && seenIds.has(record.activeId) ? record.activeId : lists[0].id;
  return {
    lists,
    activeId,
    updatedAt: parseTimestamp(record.updatedAt),
  };
}

export function loadCustomTierList(): CustomTierListState | null {
  try {
    const raw = browserStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return sanitizeTierListItem(JSON.parse(raw), "tl-v1-migrated");
  } catch {
    return null;
  }
}

export function saveCustomTierList(state: CustomTierListState): void {
  try {
    browserStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Storage quota exhausted or blocked by privacy mode.
  }
}

function collectionStorageKey(scope = "guest"): string {
  return `${COLLECTION_STORAGE_KEY}:${scope}`;
}

function createFreshTierListCollection(): CustomTierListCollection {
  const empty = { ...createEmptyTierList(), updatedAt: 0 };
  return {
    lists: [empty],
    activeId: empty.id,
    updatedAt: 0,
  };
}

export function loadTierListCollection(scope = "guest"): CustomTierListCollection {
  const scopedKey = collectionStorageKey(scope);
  try {
    const rawScoped = browserStorage.getItem(scopedKey);
    if (rawScoped) {
      const parsed = sanitizeTierListCollection(JSON.parse(rawScoped));
      if (parsed) return parsed;
    }
  } catch {
    // Fall back to legacy migration or a fresh collection.
  }

  if (scope === "guest") {
    try {
      const rawV2 = browserStorage.getItem(COLLECTION_STORAGE_KEY);
      if (rawV2) {
        const parsed = sanitizeTierListCollection(JSON.parse(rawV2));
        if (parsed) return parsed;
      }
    } catch {
      // Fall back to v1 migration or a fresh collection.
    }

    const migrated = loadCustomTierList();
    if (migrated) return createTierListCollection(migrated);
  }

  return createFreshTierListCollection();
}

export function saveTierListCollection(collection: CustomTierListCollection, scope = "guest"): void {
  try {
    browserStorage.setItem(collectionStorageKey(scope), JSON.stringify(collection));
  } catch {
    // Storage quota exhausted or blocked by privacy mode.
  }
}
