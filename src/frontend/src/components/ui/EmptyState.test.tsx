// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { EmptyState } from "./EmptyState";

afterEach(cleanup);

describe("EmptyState", () => {
  it("renders polite status output with variant styling", () => {
    render(<EmptyState variant="dashed">No heroes</EmptyState>);
    const node = screen.getByRole("status");
    expect(node.textContent).toBe("No heroes");
    expect(node.className).toContain("border-dashed");
  });
});
