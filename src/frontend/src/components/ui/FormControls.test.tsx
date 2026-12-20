// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { FormField } from "./FormField";
import { Select } from "./Select";
import { TextInput } from "./TextInput";

describe("Select, TextInput, FormField", () => {
  it("renders Select with mobile-safe font size and inset focus outline", () => {
    render(
      <Select aria-label="Role">
        <option value="all">All</option>
      </Select>,
    );
    const select = screen.getByLabelText("Role");
    expect(select.className).toContain("text-base");
    expect(select.className).toContain("focus-visible:-outline-offset-2");
    expect(select.className).toContain("clip-chamfer-sm");
  });

  it("renders TextInput with invalid aria state", () => {
    render(<TextInput aria-label="Name" invalid />);
    const input = screen.getByLabelText("Name");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.className).toContain("border-red/60");
  });

  it("wires FormField label, id, and error description", () => {
    render(
      <FormField label="Team name" error="Required">
        <TextInput />
      </FormField>,
    );
    const input = screen.getByLabelText("Team name");
    const err = screen.getByRole("alert");
    expect(err.textContent).toBe("Required");
    expect(input.getAttribute("aria-describedby")).toBe(err.id);
  });
});
