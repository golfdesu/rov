import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Message } from "../i18n/language";
import { englishMessages } from "../i18n/englishMessages";
import { gamesArb, makeGame, TEAMS } from "../test/scrimArbitraries";
import { buildAllTeamsInsights, buildTeamInsights, type ScrimInsight } from "./scrimInsights";
import insightsSource from "./scrimInsights.ts?raw";
import { computeAllTeamsAnalytics, computeScrimAnalytics } from "./scrimStats";

const ANCHORS = new Set(["scrim-form", "scrim-draft", "scrim-heroes", "scrim-matchups"]);
const filler = (i: number) => [`F${i}a`, `F${i}b`, `F${i}c`, `F${i}d`];

function expectTranslatable(message: Message) {
  const [key, ...values] = typeof message === "string" ? [message] : message;
  expect(englishMessages[key], `missing English copy for "${key}"`).toBeTypeOf("string");
  const used = [...key.matchAll(/\{(\d+)\}/g)].map((m) => Number(m[1]));
  expect(values.length).toBeGreaterThanOrEqual(used.length ? Math.max(...used) + 1 : 0);
}

function expectWellFormed(insights: ScrimInsight[]) {
  expect(insights.length).toBeLessThanOrEqual(4);
  expect(new Set(insights.map((i) => i.id)).size).toBe(insights.length);
  for (const i of insights) {
    expectTranslatable(i.title);
    expectTranslatable(i.detail);
    expect(ANCHORS.has(i.anchor)).toBe(true);
    expect(Number.isFinite(i.score)).toBe(true);
  }
}

describe("insight copy", () => {
  it("has English copy for every message the rules can emit", () => {
    const keys = [...insightsSource.matchAll(/\[\s*"([^"\n]+)"/g)].map((m) => m[1]);
    expect(keys.length).toBeGreaterThan(20);
    expect(keys.filter((k) => typeof englishMessages[k] !== "string")).toEqual([]);
  });
});

describe("buildTeamInsights", () => {
  it("stays quiet with fewer than 6 decided games", () => {
    const games = Array.from({ length: 5 }, (_, i) =>
      makeGame({ blue: "AAA", red: "BBB", bluePicks: ["Carry", ...filler(i)], redPicks: filler(i + 50), winner: "blue" }),
    );
    expect(buildTeamInsights(computeScrimAnalytics(games, "AAA", "ALL"))).toEqual([]);
  });

  it("flags a lopsided side record and the weaker side as a weakness", () => {
    const games = Array.from({ length: 20 }, (_, i) => {
      const onBlue = i % 2 === 0;
      return makeGame({
        blue: onBlue ? "AAA" : "BBB",
        red: onBlue ? "BBB" : "AAA",
        bluePicks: filler(i).concat(`X${i}`),
        redPicks: filler(i + 100).concat(`Y${i}`),
        winner: "blue",
      });
    });
    const side = buildTeamInsights(computeScrimAnalytics(games, "AAA", "ALL")).find((i) => i.id === "side");
    expect(side?.tone).toBe("bad");
    expect(side?.title).toEqual(["ฝั่ง Blue ชนะ {0}% แต่ฝั่ง Red ชนะแค่ {1}%", 100, 0]);
  });

  it("calls out a hero that wins almost every game it is picked in", () => {
    const games = Array.from({ length: 16 }, (_, i) => {
      const withCarry = i < 8;
      return makeGame({
        blue: "AAA",
        red: "BBB",
        bluePicks: withCarry ? ["Carry", ...filler(i)] : [`Z${i}`, ...filler(i)],
        redPicks: filler(i + 100).concat(`Q${i}`),
        winner: withCarry ? "blue" : i % 2 === 0 ? "blue" : "red",
      });
    });
    const carry = buildTeamInsights(computeScrimAnalytics(games, "AAA", "ALL")).find((i) => i.id === "carry-Carry");
    expect(carry?.tone).toBe("good");
    expect(carry?.heroSearch).toBe("Carry");
    expect(carry?.tab).toBe("heroes");
  });

  it("always returns a short, translatable, navigable list", () => {
    fc.assert(
      fc.property(gamesArb, fc.constantFrom(...TEAMS), (games, team) => {
        expectWellFormed(buildTeamInsights(computeScrimAnalytics(games, team, "ALL")));
      }),
      { numRuns: 200 },
    );
  });
});

describe("buildAllTeamsInsights", () => {
  it("always returns a short, translatable, navigable list", () => {
    fc.assert(
      fc.property(gamesArb, (games) => {
        expectWellFormed(buildAllTeamsInsights(computeAllTeamsAnalytics(games)));
      }),
      { numRuns: 200 },
    );
  });
});
