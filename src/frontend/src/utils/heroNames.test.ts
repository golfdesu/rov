import { describe, expect, it } from "vitest";
import { matchesHeroQuery } from "./heroNames";

describe("matchesHeroQuery", () => {
  it("finds heroes by the other names players still use", () => {
    expect(matchesHeroQuery("Kaine", "batman")).toBe(true);
    expect(matchesHeroQuery("Stuart", "joker")).toBe(true);
    expect(matchesHeroQuery("Helen", "payna")).toBe(true);
    expect(matchesHeroQuery("Mortos", "arthur")).toBe(true);
    expect(matchesHeroQuery("Kaine", "joker")).toBe(false);
  });
});
