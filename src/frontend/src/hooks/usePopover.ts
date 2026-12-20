import { useEffect, type RefObject } from "react";

interface UsePopoverOptions {
  open: boolean;
  ref: RefObject<HTMLElement | null>;
  onClose: () => void;
  /** Optional ref to focus when Escape closes the popover. */
  returnFocusRef?: RefObject<HTMLElement | null>;
}

/** Shared outside-click and Escape dismissal for menus, dropdowns and popovers. */
export function usePopover({ open, ref, onClose, returnFocusRef }: UsePopoverOptions): void {
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent | TouchEvent) => {
      const target = event.target as Node | null;
      if (target && ref.current && !ref.current.contains(target)) {
        onClose();
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      onClose();
      returnFocusRef?.current?.focus();
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("touchstart", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("touchstart", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, ref, onClose, returnFocusRef]);
}
