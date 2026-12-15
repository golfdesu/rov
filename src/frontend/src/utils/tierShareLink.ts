import type { Hero } from "../types/draft";
import {
  type CustomTierListState,
  DEFAULT_TIER_LIST_TITLE,
  TIER_COLOR_KEYS,
  type TierColorKey,
} from "./customTierList";

interface CompactSharePayload {
  v: 1;
  t?: string;
  s?: string;
  r: [string, number, number[]][];
}

const MAX_SHARE_PARAM_CHARS = 4096;
const MAX_SHARE_ROWS = 12;

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(raw: string): Uint8Array | null {
  if (!raw || raw.length > MAX_SHARE_PARAM_CHARS || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  const padded = raw.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((raw.length + 3) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

export function encodeTierListShareParam(board: CustomTierListState, heroes: readonly Hero[]): string {
  const idByName = new Map(heroes.map((hero) => [hero.name, hero.id]));
  const rows: CompactSharePayload["r"] = board.rows.slice(0, MAX_SHARE_ROWS).map((row) => {
    const colorIdx = Math.max(0, TIER_COLOR_KEYS.indexOf(row.color));
    const heroIds = row.heroes
      .map((name) => idByName.get(name))
      .filter((id): id is number => typeof id === "number");
    return [row.label.slice(0, 12), colorIdx, heroIds];
  });
  const payload: CompactSharePayload = { v: 1, r: rows };
  const title = board.title.trim();
  const subtitle = board.subtitle.trim();
  if (title && title !== DEFAULT_TIER_LIST_TITLE) payload.t = title.slice(0, 60);
  if (subtitle) payload.s = subtitle.slice(0, 80);
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  return toBase64Url(bytes);
}

export function decodeTierListShareParam(raw: string, heroes: readonly Hero[]): CustomTierListState | null {
  const bytes = fromBase64Url(raw.trim());
  if (!bytes) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const record = parsed as Partial<CompactSharePayload>;
  if (record.v !== 1 || !Array.isArray(record.r) || record.r.length === 0 || record.r.length > MAX_SHARE_ROWS) {
    return null;
  }

  const nameById = new Map(heroes.map((hero) => [hero.id, hero.name]));
  const seenHeroes = new Set<string>();
  const rows = record.r
    .map((entry, idx) => {
      if (!Array.isArray(entry) || entry.length < 3) return null;
      const [rawLabel, rawColorIdx, rawIds] = entry;
      if (typeof rawLabel !== "string" || typeof rawColorIdx !== "number" || !Array.isArray(rawIds)) return null;
      const color: TierColorKey = TIER_COLOR_KEYS[rawColorIdx] ?? "slate";
      const heroNames: string[] = [];
      for (const id of rawIds) {
        if (typeof id !== "number") continue;
        const heroName = nameById.get(id);
        if (!heroName || seenHeroes.has(heroName)) continue;
        seenHeroes.add(heroName);
        heroNames.push(heroName);
      }
      return {
        id: `tier-shared-${idx + 1}`,
        label: rawLabel.trim().slice(0, 12) || `T${idx + 1}`,
        color,
        heroes: heroNames,
      };
    })
    .filter((row): row is NonNullable<typeof row> => row !== null);

  if (rows.length === 0) return null;

  return {
    id: `tl-shared-${Date.now().toString(36)}`,
    title: typeof record.t === "string" && record.t.trim() ? record.t.trim().slice(0, 60) : DEFAULT_TIER_LIST_TITLE,
    subtitle: typeof record.s === "string" ? record.s.trim().slice(0, 80) : "",
    rows,
    updatedAt: Date.now(),
  };
}

export function buildTierShareUrl(board: CustomTierListState, heroes: readonly Hero[]): string {
  const encoded = encodeTierListShareParam(board, heroes);
  const origin = typeof window !== "undefined" ? window.location.origin : "https://minidraft.app";
  return `${origin}/tier?share=${encoded}`;
}
