// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRef, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { createTranslator, LanguageContext, loadEnglishMessages } from "../../i18n/language";
import { SearchField } from "./SearchField";

afterEach(cleanup);

it("forwards the input ref and native input attributes", () => {
  const ref = createRef<HTMLInputElement>();
  render(
    <SearchField
      ref={ref}
      value=""
      onChange={vi.fn()}
      ariaLabel="Hero search"
      placeholder="Find a hero"
      autoComplete="off"
      data-search="heroes"
      rightSlot={<kbd>/</kbd>}
    />,
  );

  const input = screen.getByRole("searchbox", { name: "Hero search" });
  expect(ref.current).toBe(input);
  ref.current?.focus();
  expect(document.activeElement).toBe(input);
  expect(input.getAttribute("autocomplete")).toBe("off");
  expect(input.getAttribute("data-search")).toBe("heroes");
  expect(input.classList.contains("text-base")).toBe(true);
  expect(input.classList.contains("sm:text-xs")).toBe(true);
  expect(screen.getByPlaceholderText("Find a hero")).toBe(input);
  expect(screen.getByText("/")).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
});

it("keeps caller font sizes effective at their respective breakpoints", () => {
  const { rerender } = render(<SearchField value="" onChange={vi.fn()} inputClassName="font-display sm:text-sm" />);
  const input = screen.getByRole("searchbox");
  expect(input.classList.contains("text-base")).toBe(true);
  expect(input.classList.contains("sm:text-xs")).toBe(false);
  expect(input.classList.contains("sm:text-sm")).toBe(true);

  rerender(<SearchField value="" onChange={vi.fn()} inputClassName="text-lg" />);
  expect(input.classList.contains("text-base")).toBe(false);
  expect(input.classList.contains("text-lg")).toBe(true);
  expect(input.classList.contains("sm:text-xs")).toBe(true);
});

it("forwards typed values and clears the controlled input on click", () => {
  const onChange = vi.fn();
  function ControlledSearch() {
    const [value, setValue] = useState("");
    return <SearchField value={value} onChange={(next) => {
      onChange(next);
      setValue(next);
    }} />;
  }
  render(<ControlledSearch />);
  const input = screen.getByRole<HTMLInputElement>("searchbox");
  fireEvent.change(input, { target: { value: "Krixi" } });
  expect(onChange).toHaveBeenLastCalledWith("Krixi");
  expect(input.value).toBe("Krixi");

  const clear = screen.getByRole("button", { name: "ล้างคำค้นหา" });
  expect(clear.getAttribute("type")).toBe("button");
  fireEvent.click(clear);
  expect(onChange).toHaveBeenLastCalledWith("");
  expect(input.value).toBe("");
  expect(document.activeElement).toBe(input);
  expect(screen.queryByRole("button")).toBeNull();
});

it("uses the localized clear label and custom clear callback", async () => {
  const t = createTranslator("en", await loadEnglishMessages());
  const onClear = vi.fn();
  const onChange = vi.fn();
  const { rerender } = render(
    <LanguageContext.Provider value={{ language: "en", setLanguage: () => {}, t }}>
      <SearchField value="Krixi" onChange={onChange} onClear={onClear} />
    </LanguageContext.Provider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Clear Search" }));
  expect(onClear).toHaveBeenCalledOnce();
  expect(onChange).not.toHaveBeenCalled();

  rerender(<SearchField value="Krixi" onChange={onChange} onClear={onClear} clearLabel="Reset filter" />);
  fireEvent.click(screen.getByRole("button", { name: "Reset filter" }));
  expect(onClear).toHaveBeenCalledTimes(2);
});

it("clears on the first Escape and lets the next Escape reach window listeners", () => {
  const onWindowKeyDown = vi.fn();
  const onKeyDown = vi.fn();
  function ControlledSearch() {
    const [value, setValue] = useState("Krixi");
    return <SearchField value={value} onChange={setValue} onKeyDown={onKeyDown} />;
  }
  render(<ControlledSearch />);
  const input = screen.getByRole<HTMLInputElement>("searchbox");
  window.addEventListener("keydown", onWindowKeyDown);
  try {
    expect(fireEvent.keyDown(input, { key: "Escape" })).toBe(false);
    expect(input.value).toBe("");
    expect(onKeyDown).toHaveBeenCalledOnce();
    expect(onWindowKeyDown).not.toHaveBeenCalled();

    expect(fireEvent.keyDown(input, { key: "Escape" })).toBe(true);
    expect(onKeyDown).toHaveBeenCalledTimes(2);
    expect(onWindowKeyDown).toHaveBeenCalledOnce();
  } finally {
    window.removeEventListener("keydown", onWindowKeyDown);
  }
});

it("honors a custom clear callback on Escape", () => {
  const onClear = vi.fn();
  const onChange = vi.fn();
  render(<SearchField value="Krixi" onChange={onChange} onClear={onClear} />);
  fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Escape" });
  expect(onClear).toHaveBeenCalledOnce();
  expect(onChange).not.toHaveBeenCalled();
});

it("forwards Enter and ArrowDown to the caller", () => {
  const onKeyDown = vi.fn();
  const onChange = vi.fn();
  render(<SearchField value="Krixi" onChange={onChange} onKeyDown={onKeyDown} />);
  const input = screen.getByRole("searchbox");
  fireEvent.keyDown(input, { key: "Enter" });
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(onKeyDown).toHaveBeenCalledTimes(2);
  expect(onKeyDown).toHaveBeenNthCalledWith(1, expect.objectContaining({ key: "Enter", defaultPrevented: false }));
  expect(onKeyDown).toHaveBeenNthCalledWith(2, expect.objectContaining({ key: "ArrowDown", defaultPrevented: false }));
  expect(onChange).not.toHaveBeenCalled();
});
