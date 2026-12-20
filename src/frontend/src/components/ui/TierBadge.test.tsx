// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { TIER_STYLE } from "../../utils/draft";
import { TierBadge } from "./TierBadge";

afterEach(cleanup);

it.each(["S+", "S", "A", "B", "C"])("renders the shared token classes for tier %s", (tier) => {
  render(<TierBadge tier={tier} />);
  const badge = screen.getByText(tier);
  expect([...badge.classList]).toEqual(expect.arrayContaining(TIER_STYLE[tier].split(" ")));
});

it("uses neutral tier B styling for unknown tier values", () => {
  render(<TierBadge tier="constructor" />);
  expect([...screen.getByText("constructor").classList]).toEqual(expect.arrayContaining(TIER_STYLE.B.split(" ")));
});

it.each([
  ["xs", "text-[9px]", "font-mono"],
  ["sm", "min-w-8", "text-xs"],
  ["md", "min-w-10", "text-sm"],
] as const)("supports %s sizing and caller styles", (size, firstClass, secondClass) => {
  render(<TierBadge tier="S" size={size} className="custom-badge" />);
  const badge = screen.getByText("S");
  expect([...badge.classList]).toEqual(expect.arrayContaining([firstClass, secondClass, "custom-badge", "text-tier-s"]));
});
