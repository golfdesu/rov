// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { usePopover } from "./usePopover";

afterEach(cleanup);

function Demo({ onClose }: { onClose: () => void }) {
  const [open, setOpen] = useState(true);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  usePopover({
    open,
    ref: wrapRef,
    returnFocusRef: triggerRef,
    onClose: () => {
      setOpen(false);
      onClose();
    },
  });
  return (
    <div>
      <button type="button">Outside</button>
      <div ref={wrapRef}>
        <button ref={triggerRef} type="button">Trigger</button>
        {open && <div role="menu">Menu</div>}
      </div>
    </div>
  );
}

describe("usePopover", () => {
  it("closes on outside click", () => {
    const onClose = vi.fn();
    render(<Demo onClose={onClose} />);
    fireEvent.pointerDown(screen.getByText("Outside"));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("closes on Escape and restores focus to trigger", () => {
    const onClose = vi.fn();
    render(<Demo onClose={onClose} />);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(screen.getByText("Trigger"));
  });
});
