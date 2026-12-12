import { expect, test } from "vitest";
import { emptyPoolLanes, mergePoolLanes } from "./heroPools";

test("saving over a newer shared pool keeps the edits of both people", () => {
  const base = { ...emptyPoolLanes(), Mid: ["Liliana", "Tulen"], Roam: ["Alice"] };
  const mine = { ...emptyPoolLanes(), Mid: ["Tulen", "Yena"], Roam: ["Alice"] };
  const latest = { ...emptyPoolLanes(), Mid: ["Liliana", "Tulen", "Raz"], Roam: [], Jungle: ["Nakroth"] };
  expect(mergePoolLanes(base, mine, latest)).toEqual({
    ...emptyPoolLanes(),
    Mid: ["Tulen", "Raz", "Yena"],
    Jungle: ["Nakroth"],
  });
});
