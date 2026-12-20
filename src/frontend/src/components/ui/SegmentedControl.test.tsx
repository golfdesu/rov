// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { SegmentedControl } from "./SegmentedControl";

afterEach(cleanup);

const OPTIONS = [
  { value: "first", label: "First" },
  { value: "locked", label: "Locked", disabled: true },
  { value: "last", label: "Last", ariaLabel: "Last option", title: "Select last", testId: "last-option" },
] as const;

it("renders an accessible radio group with one selected and tabbable option", () => {
  const { rerender } = render(
    <SegmentedControl options={OPTIONS} value="first" onChange={vi.fn()} ariaLabel="View mode" />,
  );
  const group = within(screen.getByRole("radiogroup", { name: "View mode" }));
  const first = group.getByRole("radio", { name: "First" });
  const locked = group.getByRole<HTMLButtonElement>("radio", { name: "Locked" });
  const last = group.getByRole("radio", { name: "Last option" });
  expect(first.getAttribute("aria-checked")).toBe("true");
  expect(first.tabIndex).toBe(0);
  expect(locked.disabled).toBe(true);
  expect(locked.tabIndex).toBe(-1);
  expect(last.getAttribute("aria-checked")).toBe("false");
  expect(last.tabIndex).toBe(-1);
  expect(last.title).toBe("Select last");
  expect(last).toBe(screen.getByTestId("last-option"));

  rerender(<SegmentedControl options={OPTIONS} value="last" onChange={vi.fn()} ariaLabel="View mode" />);
  expect(first.tabIndex).toBe(-1);
  expect(last.tabIndex).toBe(0);
  expect(last.getAttribute("aria-checked")).toBe("true");
});

it("selects an enabled option on click and ignores disabled options", () => {
  const onChange = vi.fn();
  render(<SegmentedControl options={OPTIONS} value="first" onChange={onChange} />);
  fireEvent.click(screen.getByRole("radio", { name: "Locked" }));
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("radio", { name: "Last option" }));
  expect(onChange).toHaveBeenCalledExactlyOnceWith("last");
});

it("selects and focuses options with arrows, Home and End, wrapping and skipping disabled options", () => {
  const onChange = vi.fn();
  function Controlled() {
    const [value, setValue] = useState<string>("first");
    return <SegmentedControl options={OPTIONS} value={value} onChange={(next) => {
      setValue(next);
      onChange(next);
    }} />;
  }
  render(<Controlled />);
  const first = screen.getByRole("radio", { name: "First" });
  const last = screen.getByRole("radio", { name: "Last option" });
  first.focus();

  for (const [key, target, value] of [
    ["ArrowRight", last, "last"],
    ["ArrowDown", first, "first"],
    ["ArrowLeft", last, "last"],
    ["ArrowUp", first, "first"],
    ["End", last, "last"],
    ["Home", first, "first"],
  ] as const) {
    fireEvent.keyDown(document.activeElement!, { key });
    expect(document.activeElement).toBe(target);
    expect(target.getAttribute("aria-checked")).toBe("true");
    expect(target.tabIndex).toBe(0);
    expect(onChange).toHaveBeenLastCalledWith(value);
  }
});

it("keeps keyboard entry available when the controlled selection is disabled", () => {
  render(<SegmentedControl options={OPTIONS} value="locked" onChange={vi.fn()} />);
  expect(screen.getByRole("radio", { name: "First" }).tabIndex).toBe(0);
  expect(screen.getByRole("radio", { name: "Locked" }).tabIndex).toBe(-1);
});

it("moves Home and End to the first and last enabled options", () => {
  const onChange = vi.fn();
  render(<SegmentedControl
    options={[
      { value: 1, label: "One", disabled: true },
      { value: 2, label: "Two" },
      { value: 3, label: "Three" },
      { value: 4, label: "Four", disabled: true },
    ]}
    value={2}
    onChange={onChange}
  />);
  const two = screen.getByRole("radio", { name: "Two" });
  const three = screen.getByRole("radio", { name: "Three" });
  fireEvent.keyDown(two, { key: "End" });
  expect(document.activeElement).toBe(three);
  expect(onChange).toHaveBeenLastCalledWith(3);
  fireEvent.keyDown(three, { key: "Home" });
  expect(document.activeElement).toBe(two);
  expect(onChange).toHaveBeenLastCalledWith(2);
});
