// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Card } from "./Card";

afterEach(cleanup);

describe("Card", () => {
  it("renders chamfered surface-card shell with configured element and padding", () => {
    render(<Card as="section" padding="sm" aria-label="Panel">Body</Card>);
    const card = screen.getByLabelText("Panel");
    expect(card.tagName).toBe("SECTION");
    expect(card.className).toContain("clip-chamfer");
    expect(card.className).toContain("surface-card");
    expect(card.className).toContain("p-3");
  });
});
