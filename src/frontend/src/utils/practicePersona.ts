import type { HeroRecommendation, LeagueCode, RecordedDraftGame, TeamId } from "../types/draft";
import { browserStorage } from "./storage";

export type PracticeBotPersona = "global" | "rpl" | "gcs" | "aog";
export type PracticeBotStyle = "balanced" | "combo" | "counter";
export type PracticeBotDifficulty = "casual" | "standard" | "pro" | "conqueror";

export interface PracticePersonaOption {
  id: PracticeBotPersona;
  label: string;
  shortLabel: string;
  league: LeagueCode;
  description: string;
}

export interface PracticeStyleOption {
  id: PracticeBotStyle;
  label: string;
  shortLabel: string;
  description: string;
}

export interface PracticeDifficultyOption {
  id: PracticeBotDifficulty;
  label: string;
  description: string;
}

export const PRACTICE_PERSONAS: readonly PracticePersonaOption[] = [
  { id: "global", label: "เมต้า Global", shortLabel: "Global", league: "GLOBAL", description: "ดราฟต์สมดุลตามสถิติโปรรวมทุกโซน" },
  { id: "rpl", label: "เมต้า RPL", shortLabel: "RPL", league: "RPL", description: "อิงสไตล์และลำดับความสำคัญของลีกไทย" },
  { id: "gcs", label: "เมต้า GCS", shortLabel: "GCS", league: "GCS", description: "อิงสไตล์ลีกไต้หวัน เน้นไฟต์และการหมุนเลน" },
  { id: "aog", label: "เมต้า AOG", shortLabel: "AOG", league: "AOG", description: "อิงสไตล์ลีกเวียดนาม เน้นเกมเร็วและจังหวะปะทะ" },
];

export const PRACTICE_STYLES: readonly PracticeStyleOption[] = [
  { id: "balanced", label: "สมดุล", shortLabel: "สมดุล", description: "ดราฟต์ตามเมต้าลีกที่เลือกแบบสมดุล" },
  { id: "combo", label: "สายคอมโบ", shortLabel: "คอมโบ", description: "เน้นหยิบฮีโร่ที่ประสานงานกับทีมตัวเองได้ดีสุด" },
  { id: "counter", label: "สายแก้ทาง", shortLabel: "แก้ทาง", description: "เน้นหยิบตัวเคาน์เตอร์ตัดเกมฝั่งคุณโดยตรง" },
];

export const PRACTICE_DIFFICULTIES: readonly PracticeDifficultyOption[] = [
  { id: "casual", label: "Gold", description: "สุ่มเลือกจาก Top 5 เปิดช่องให้ลองแผนได้หลากหลาย" },
  { id: "standard", label: "Platinum", description: "เน้นตัวท็อป 3 ของเมต้า มีจังหวะเปลี่ยนแผนบ้าง" },
  { id: "pro", label: "Diamond", description: "เลือกตัวที่ดีที่สุดอันดับ 1 เสมอทุกเทิร์น" },
  { id: "conqueror", label: "Conqueror", description: "เลือกอันดับ 1 เสมอ และแบนตัดฮีโร่ที่คุณหยิบบ่อย" },
];

const VALID_PERSONAS = new Set<string>(PRACTICE_PERSONAS.map((p) => p.id));
const VALID_STYLES = new Set<string>(PRACTICE_STYLES.map((s) => s.id));
const VALID_DIFFICULTIES = new Set<string>(PRACTICE_DIFFICULTIES.map((d) => d.id));

export function sanitizePracticePersona(raw: unknown): PracticeBotPersona {
  return typeof raw === "string" && VALID_PERSONAS.has(raw) ? (raw as PracticeBotPersona) : "global";
}

export function sanitizePracticeStyle(raw: unknown): PracticeBotStyle {
  return typeof raw === "string" && VALID_STYLES.has(raw) ? (raw as PracticeBotStyle) : "balanced";
}

export function sanitizePracticeDifficulty(raw: unknown): PracticeBotDifficulty {
  return typeof raw === "string" && VALID_DIFFICULTIES.has(raw) ? (raw as PracticeBotDifficulty) : "standard";
}

export function personaToLeague(persona: PracticeBotPersona): LeagueCode {
  return PRACTICE_PERSONAS.find((p) => p.id === persona)?.league ?? "GLOBAL";
}

export function extractPlayerComfortHeroes(
  seriesGames: readonly RecordedDraftGame[],
  currentPlayerPicks: readonly string[] = [],
  playerTeam: TeamId = "A",
): string[] {
  const counts = new Map<string, { hero: string; count: number }>();
  const add = (hero: string, weight = 1) => {
    const clean = hero.trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    const prev = counts.get(key);
    if (prev) prev.count += weight;
    else counts.set(key, { hero: clean, count: weight });
  };
  for (const game of seriesGames) {
    const picks = game.blueSideTeam === playerTeam ? game.bluePicks : game.redPicks;
    for (const hero of picks) add(hero, 2);
  }
  for (const hero of currentPlayerPicks) add(hero, 1);
  return Array.from(counts.values())
    .sort((a, b) => b.count - a.count || a.hero.localeCompare(b.hero))
    .slice(0, 12)
    .map((entry) => entry.hero);
}

const COMFORT_KEY_PREFIX = "rov_practice_comfort:v1:";

export function loadPracticeComfortCounts(scope: string): Record<string, number> {
  if (typeof window === "undefined") return {};
  try {
    const raw = browserStorage.getItem(`${COMFORT_KEY_PREFIX}${scope}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (k.trim() && typeof v === "number" && Number.isFinite(v) && v > 0) {
        out[k.trim()] = Math.min(999, Math.floor(v));
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function recordPracticeComfortPicks(scope: string, heroes: readonly string[]): Record<string, number> {
  const counts = loadPracticeComfortCounts(scope);
  let changed = false;
  for (const raw of heroes) {
    const hero = raw.trim();
    if (!hero) continue;
    counts[hero] = Math.min(999, (counts[hero] ?? 0) + 1);
    changed = true;
  }
  if (!changed) return counts;
  const trimmed = Object.fromEntries(
    Object.entries(counts)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 40),
  );
  try {
    browserStorage.setItem(`${COMFORT_KEY_PREFIX}${scope}`, JSON.stringify(trimmed));
  } catch {
    // ignore storage quota errors
  }
  return trimmed;
}

export function mergeComfortHeroes(
  seriesComfort: readonly string[],
  historyCounts: Record<string, number>,
  excludeHeroes?: ReadonlySet<string>,
): string[] {
  const weights = new Map<string, { hero: string; weight: number }>();
  const add = (raw: string, weight: number) => {
    const hero = raw.trim();
    if (!hero || (excludeHeroes && excludeHeroes.has(hero))) return;
    const key = hero.toLowerCase();
    const prev = weights.get(key);
    if (prev) prev.weight += weight;
    else weights.set(key, { hero, weight });
  };
  for (const [hero, count] of Object.entries(historyCounts)) add(hero, count);
  seriesComfort.forEach((hero, idx) => add(hero, Math.max(1, 4 - Math.floor(idx / 3))));
  return Array.from(weights.values())
    .sort((a, b) => b.weight - a.weight || a.hero.localeCompare(b.hero))
    .slice(0, 12)
    .map((entry) => entry.hero);
}

export function choosePracticeBotCandidate(
  candidates: readonly HeroRecommendation[],
  {
    style = "balanced",
    difficulty,
    action,
    playerComfortHeroes = [],
    roll = Math.random(),
  }: {
    persona?: PracticeBotPersona;
    style?: PracticeBotStyle;
    difficulty: PracticeBotDifficulty;
    action: "pick" | "ban";
    playerComfortHeroes?: readonly string[];
    roll?: number;
  },
): HeroRecommendation | undefined {
  if (candidates.length === 0) return undefined;
  let ordered: HeroRecommendation[];

  if (action === "pick" && style === "combo") {
    ordered = [...candidates.slice(0, 6)].sort((a, b) => {
      const aScore = a.synergy_edge_pct + (a.trigger_reason === "combo" ? 1.5 : 0);
      const bScore = b.synergy_edge_pct + (b.trigger_reason === "combo" ? 1.5 : 0);
      return bScore - aScore || a.rank - b.rank;
    });
  } else if (action === "pick" && style === "counter") {
    ordered = [...candidates.slice(0, 6)].sort((a, b) => {
      const aScore = a.counter_edge_pct + (a.trigger_reason === "counter" ? 1.5 : 0);
      const bScore = b.counter_edge_pct + (b.trigger_reason === "counter" ? 1.5 : 0);
      return bScore - aScore || a.rank - b.rank;
    });
  } else {
    ordered = candidates.slice(0, 6);
  }

  if (difficulty === "conqueror" && action === "ban" && playerComfortHeroes.length > 0) {
    const comfortSet = new Set(playerComfortHeroes.map((h) => h.trim().toLowerCase()));
    const matched = candidates.filter((c) => comfortSet.has(c.hero_name.trim().toLowerCase()));
    if (matched.length > 0) {
      const rest = ordered.filter((c) => !comfortSet.has(c.hero_name.trim().toLowerCase()));
      ordered = [...matched, ...rest].slice(0, 6);
    }
  }

  let index = 0;
  if (difficulty === "standard") {
    index = roll < 0.65 ? 0 : roll < 0.9 ? 1 : 2;
  } else if (difficulty === "casual") {
    index = roll < 0.35 ? 0 : roll < 0.6 ? 1 : roll < 0.8 ? 2 : roll < 0.92 ? 3 : 4;
  }
  return ordered[Math.min(index, ordered.length - 1)];
}
