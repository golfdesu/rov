import { describe, expect, it } from "vitest";
import { coachA, coachB, config, completed, owner, seats, state } from "./roomTestFixtures";
import { canOwnerAct, canPause, canReady, canRequestSwap, canSaveHistory, controlsSide, globalBanActive, isSwapApprover, sideOfSeat, upcomingSideOfSeat, type RoomSide } from "./liveRoomPermissions";

describe("live room permissions", () => {
  const empty = { team_a: null, team_b: null };
  const ownerA = { ...coachA, is_owner: true };
  const spectator = { ...owner, is_owner: false };

  it.each([
    [coachA, seats, "blue", true], [coachA, seats, "red", false],
    [ownerA, { ...seats, team_b: null }, "red", true], [ownerA, seats, "red", false],
    [owner, empty, "blue", true], [owner, empty, "red", true],
    [owner, seats, "blue", false], [spectator, empty, "red", false],
  ] as const)("mirrors the server control table (%#)", (actor, occupancy, side, allowed) => {
    expect(controlsSide(actor, state, occupancy, side as RoomSide)).toBe(allowed);
  });

  it("keeps permissions on the team after a swap", () => {
    const swapped = { ...state, blue_side_team: "B" as const };
    expect(controlsSide(coachA, swapped, seats, "red")).toBe(true);
    expect(controlsSide(coachB, swapped, seats, "blue")).toBe(true);
    expect(canOwnerAct(owner)).toBe(true);
    expect(canPause(coachA)).toBe(true);
    expect(canSaveHistory(spectator)).toBe(false);
    expect(canReady(owner, config, state)).toBe(false);
    expect(canReady(coachA, config, completed)).toBe(true);
    expect(canReady(coachA, { ...config, best_of: 1 }, completed)).toBe(false);
  });

  it("only allows swaps in lobby or between undecided games", () => {
    const pending = { ...state, pending_swap: { from_team: "A" as const, requested_at_ms: 0 } };
    expect(canRequestSwap(coachA, config, state)).toBe(true);
    expect(canRequestSwap(coachA, config, completed)).toBe(true);
    expect(canRequestSwap(coachA, config, pending)).toBe(false);
    expect(canRequestSwap(coachA, config, { ...state, status: "drafting" })).toBe(false);
    expect(isSwapApprover(coachB, pending, seats)).toBe(true);
    expect(isSwapApprover(coachA, pending, seats)).toBe(false);
    expect(isSwapApprover(owner, pending, seats)).toBe(false);
    expect(isSwapApprover(owner, pending, { ...seats, team_b: null })).toBe(true);
  });

  it("shows an accepted between-games swap as the upcoming side only", () => {
    const swapped = { ...completed, next_blue_side_team: "B" as const };
    expect([sideOfSeat("team_a", swapped), upcomingSideOfSeat("team_a", swapped)]).toEqual(["blue", "red"]);
    expect([upcomingSideOfSeat("team_b", swapped), upcomingSideOfSeat("spectator", swapped)]).toEqual(["blue", null]);
    expect(upcomingSideOfSeat("team_a", completed)).toBe("blue");
  });

  it("disables Global Ban in the Bo7 decider only", () => {
    expect(globalBanActive({ ...config, best_of: 7 }, 6)).toBe(true);
    expect(globalBanActive({ ...config, best_of: 7 }, 7)).toBe(false);
    expect(globalBanActive({ ...config, global_ban: false }, 1)).toBe(false);
  });
});
