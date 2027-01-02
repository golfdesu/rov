// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { createTranslator, LanguageContext, loadEnglishMessages } from "../../i18n/language";
import { hasAnyOpenDialog, hasCompetingDialog } from "../../utils/dialogRegistry";
import { Modal } from "../Modal";
import { IconButton } from "./IconButton";
import { ModalHeader } from "./ModalHeader";

afterEach(cleanup);

it("renders an accessible button with standard props, ref and inset focus styles", () => {
  const ref = createRef<HTMLButtonElement>();
  const onClick = vi.fn();
  render(<IconButton ref={ref} aria-label="Close" data-test-close="yes" className="custom" onClick={onClick}>×</IconButton>);
  const button = screen.getByRole("button", { name: "Close" });
  expect(ref.current).toBe(button);
  expect(button.getAttribute("type")).toBe("button");
  expect(button.getAttribute("data-test-close")).toBe("yes");
  expect([...button.classList]).toEqual(expect.arrayContaining(["size-8", "text-dim", "focus-visible:-outline-offset-2", "custom"]));
  fireEvent.click(button);
  expect(onClick).toHaveBeenCalledOnce();
});

it.each([
  ["ghost", "text-dim"],
  ["subtle", "bg-panel-2"],
  ["danger", "text-red"],
] as const)("supports the %s variant and a disabled medium button", (variant, tone) => {
  const onClick = vi.fn();
  render(<IconButton aria-label="Close" size="md" variant={variant} disabled onClick={onClick} />);
  const button = screen.getByRole("button", { name: "Close" });
  expect([...button.classList]).toEqual(expect.arrayContaining(["size-9", tone, "disabled:opacity-45"]));
  expect((button as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(button);
  expect(onClick).not.toHaveBeenCalled();
});

it("names the modal, renders header content and actions, and localizes the close button", async () => {
  const t = createTranslator("en", await loadEnglishMessages());
  const onClose = vi.fn();
  const onAction = vi.fn();
  render(
    <LanguageContext.Provider value={{ language: "en", setLanguage: () => {}, t }}>
      <Modal labelledBy="report-title" onClose={onClose}>
        <ModalHeader
          id="report-title"
          title={<span>Report</span>}
          subtitle="Team overview"
          icon={<span data-testid="report-icon" />}
          actions={<button type="button" onClick={onAction}>Copy</button>}
          onClose={onClose}
          className="custom-header"
        />
      </Modal>
    </LanguageContext.Provider>,
  );
  expect(screen.getByRole("dialog", { name: "Report" })).toBeTruthy();
  expect(screen.getByText("Team overview")).toBeTruthy();
  expect(screen.getByTestId("report-icon")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Report" }).closest("header")?.classList.contains("custom-header")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Copy" }));
  expect(onAction).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(onClose).toHaveBeenCalledOnce();
});

it("supports custom close labels, disabling close, and omitting the close action", () => {
  const onClose = vi.fn();
  const { rerender } = render(<ModalHeader id="title" title="Title" closeLabel="Dismiss" onClose={onClose} closeDisabled />);
  const button = screen.getByRole("button", { name: "Dismiss" });
  expect((button as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(button);
  expect(onClose).not.toHaveBeenCalled();

  rerender(<ModalHeader id="title" title="Title" />);
  expect(screen.queryByRole("button")).toBeNull();
});

it("keeps an open dialog registered when one stacked modal closes before another", () => {
  const first = render(<Modal labelledBy="drawer-title" dialogKind="drawer" onClose={() => {}}><h2 id="drawer-title">Menu</h2></Modal>);
  const second = render(<Modal labelledBy="report-title" onClose={() => {}}><h2 id="report-title">Report</h2></Modal>);
  try {
    expect(document.querySelectorAll("dialog[open]").length).toBe(2);
    expect(hasAnyOpenDialog()).toBe(true);
    expect(hasCompetingDialog("announcement")).toBe(true);
    first.unmount();
    expect(document.querySelectorAll("dialog[open]").length).toBe(1);
    expect(hasAnyOpenDialog()).toBe(true);
    second.unmount();
    expect(document.querySelectorAll("dialog[open]").length).toBe(0);
    expect(hasAnyOpenDialog()).toBe(false);
  } finally {
    first.unmount();
    second.unmount();
  }
});
