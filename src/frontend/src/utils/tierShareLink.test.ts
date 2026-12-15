import { describe, expect, it } from "vitest";
import type { Hero } from "../types/draft";
import { buildTierShareUrl, decodeTierListShareParam, encodeTierListShareParam } from "./tierShareLink";

const HEROES: Hero[] = [
  { id: 0, name: "Nakroth", role: "Assassin", lane: "Jungle", tier: "S" },
  { id: 5, name: "Florentino", role: "Fighter", lane: "DS_Lane", tier: "S" },
  { id: 12, name: "Krixi", role: "Mage", lane: "Mid", tier: "A" },
];

describe("tierShareLink", () => {
  it("encodes and decodes a Thai/EN tier board roundtrip", () => {
    const board = {
      id: "tl-1",
      title: "เมต้าป่า SS26",
      subtitle: "คัดเฉพาะตัวแบก",
      rows: [
        { id: "tier-s-plus", label: "เทพสุด", color: "gold" as const, heroes: ["Nakroth", "Florentino"] },
        { id: "tier-a", label: "A", color: "sky" as const, heroes: ["Krixi"] },
      ],
      updatedAt: 12345,
    };

    const encoded = encodeTierListShareParam(board, HEROES);
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);

    const decoded = decodeTierListShareParam(encoded, HEROES);
    expect(decoded).not.toBeNull();
    expect(decoded?.title).toBe("เมต้าป่า SS26");
    expect(decoded?.subtitle).toBe("คัดเฉพาะตัวแบก");
    expect(decoded?.rows).toHaveLength(2);
    expect(decoded?.rows[0]).toMatchObject({ label: "เทพสุด", color: "gold", heroes: ["Nakroth", "Florentino"] });
    expect(decoded?.rows[1]).toMatchObject({ label: "A", color: "sky", heroes: ["Krixi"] });
    expect(buildTierShareUrl(board, HEROES)).toContain(`?share=${encoded}`);
  });

  it("rejects malformed or oversized share strings cleanly", () => {
    expect(decodeTierListShareParam("", HEROES)).toBeNull();
    expect(decodeTierListShareParam("not!valid@base64", HEROES)).toBeNull();
    expect(decodeTierListShareParam("e30", HEROES)).toBeNull();
    expect(decodeTierListShareParam("a".repeat(5000), HEROES)).toBeNull();
  });
});
