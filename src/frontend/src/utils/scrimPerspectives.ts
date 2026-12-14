/** Reads one team's side of each recorded game: lanes, draft slots and comp archetype. */
import type { Hero, LaneKey, RecordedDraftGame } from "../types/draft";
import { laneKey } from "./draft";
import type { DraftPickSlotKey, CompArchetypeKey, PerspectiveRecord } from "./scrimAdvancedTypes";

export const CANONICAL_LANES: readonly LaneKey[] = ["DS_Lane", "Jungle", "Mid", "Dragon_Lane", "Roam"];

export const VALID_LANE_SET: ReadonlySet<string> = new Set(CANONICAL_LANES);

export function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function resolveHeroLane(
  hero: string,
  pickLanes: Record<string, LaneKey> | undefined,
  heroMap: Map<string, Hero>,
): LaneKey | null {
  const explicit = pickLanes?.[hero];
  if (explicit && VALID_LANE_SET.has(explicit)) return explicit;
  const meta = heroMap.get(hero);
  const raw = laneKey(meta?.main_pro_lane ?? meta?.lane);
  return VALID_LANE_SET.has(raw) ? (raw as LaneKey) : null;
}

export function extractPerspectives(
  games: readonly RecordedDraftGame[],
  focusTeam: string,
  opponentFilter: string,
): PerspectiveRecord[] {
  const focusLower = focusTeam.trim().toLowerCase();
  const oppLower = opponentFilter === "ALL" ? null : opponentFilter.trim().toLowerCase();
  const out: PerspectiveRecord[] = [];

  for (const game of games) {
    const decided = game.winner === "A" || game.winner === "B";
    const blueWon = decided && game.winner === game.blueSideTeam;

    if (!focusLower) {
      out.push({
        game,
        isBlue: true,
        decided,
        didWin: blueWon,
        ourPicks: game.bluePicks,
        theirPicks: game.redPicks,
      });
      out.push({
        game,
        isBlue: false,
        decided,
        didWin: decided && !blueWon,
        ourPicks: game.redPicks,
        theirPicks: game.bluePicks,
      });
      continue;
    }

    const bName = game.blueTeamName?.trim() ?? "";
    const rName = game.redTeamName?.trim() ?? "";
    const isBlue = bName.toLowerCase() === focusLower;
    const isRed = rName.toLowerCase() === focusLower;
    if (isBlue === isRed) continue;

    const oppKey = (isBlue ? rName : bName).toLowerCase();
    if (oppLower && oppKey !== oppLower) continue;

    const teamId = isBlue ? game.blueSideTeam : game.blueSideTeam === "A" ? "B" : "A";
    const didWin = decided && game.winner === teamId;
    out.push({
      game,
      isBlue,
      decided,
      didWin,
      ourPicks: isBlue ? game.bluePicks : game.redPicks,
      theirPicks: isBlue ? game.redPicks : game.bluePicks,
    });
  }

  return out;
}

export function classifyCompArchetype(picks: readonly string[], heroMap: Map<string, Hero>): CompArchetypeKey {
  const counts = { Tank: 0, Fighter: 0, Assassin: 0, Mage: 0, Carry: 0, Support: 0 };
  for (const name of picks) {
    const role = heroMap.get(name)?.role;
    if (role && role in counts) {
      counts[role] += 1;
    }
  }
  if (counts.Assassin >= 2 || (counts.Assassin >= 1 && counts.Fighter >= 2 && counts.Tank === 0)) {
    return "dive_pick";
  }
  if (counts.Support >= 2 || (counts.Support >= 1 && counts.Tank >= 2)) {
    return "protect_utility";
  }
  if (counts.Carry >= 2 || (counts.Mage >= 2 && counts.Tank === 0)) {
    return "double_carry_poke";
  }
  if (counts.Tank + counts.Fighter >= 2 && counts.Carry >= 1 && counts.Mage >= 1) {
    return "frontline_teamfight";
  }
  return "balanced";
}

export function slotForPick(isBlue: boolean, idx: number): DraftPickSlotKey {
  if (isBlue) {
    if (idx === 0) return "B1";
    if (idx <= 2) return "B2-3";
    return "B4-5";
  }
  if (idx <= 1) return "R1-2";
  if (idx === 2) return "R3";
  if (idx === 3) return "R4";
  return "R5";
}
