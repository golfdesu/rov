import { PRESET_DRAFT_TAGS, type RecordedDraftGame } from "../types/draft";

export const MAX_GAME_NOTE_LENGTH = 500;
export const MAX_GAME_TAGS = 8;
export const MAX_GAME_TAG_LENGTH = 24;

export function normalizeGameNote(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = Array.from(raw.trim()).slice(0, MAX_GAME_NOTE_LENGTH).join("");
  return trimmed.length > 0 ? trimmed : null;
}

export function normalizeGameTags(raw: readonly string[] | null | undefined): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const tag = Array.from(item.trim()).slice(0, MAX_GAME_TAG_LENGTH).join("");
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length >= MAX_GAME_TAGS) break;
  }
  return out;
}

export function collectUniqueTags(games: readonly RecordedDraftGame[]): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const preset of PRESET_DRAFT_TAGS) {
    seen.add(preset.toLowerCase());
    ordered.push(preset);
  }
  const custom: string[] = [];
  for (const game of games) {
    for (const raw of game.tags ?? []) {
      const tag = raw.trim();
      if (!tag) continue;
      const key = tag.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      custom.push(tag);
    }
  }
  custom.sort((a, b) => a.localeCompare(b));
  return [...ordered, ...custom];
}

export function gameMatchesTagAndNote(
  game: Pick<RecordedDraftGame, "notes" | "tags">,
  tagFilter: string,
  noteQuery: string,
): boolean {
  if (tagFilter && tagFilter !== "ALL") {
    const wanted = tagFilter.trim().toLowerCase();
    const hasTag = (game.tags ?? []).some((t) => t.trim().toLowerCase() === wanted);
    if (!hasTag) return false;
  }
  const q = noteQuery.trim().toLowerCase();
  if (q) {
    const noteMatch = (game.notes ?? "").toLowerCase().includes(q);
    const tagMatch = (game.tags ?? []).some((t) => t.toLowerCase().includes(q));
    if (!noteMatch && !tagMatch) return false;
  }
  return true;
}
