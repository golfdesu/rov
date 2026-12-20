// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Badge } from "./Badge";

describe("Badge", () => {
  it("renders tone and size classes", () => {
    render(<Badge tone="gold" size="sm">PRO</Badge>);
    const badge = screen.getByText("PRO");
    expect(badge.className).toContain("text-gold");
    expect(badge.className).toContain("text-[11px]");
    expect(badge.className).toContain("clip-chamfer-sm");
  });
});
