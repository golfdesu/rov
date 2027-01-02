import {
  type MouseEvent,
  type ReactNode,
  type RefObject,
  type SyntheticEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { registerDialog } from "../utils/dialogRegistry";

const FOCUSABLE = "a[href], button, input, select, textarea, [tabindex]";

function isVisible(element: HTMLElement): boolean {
  return element.getClientRects().length > 0 && window.getComputedStyle(element).visibility === "visible";
}

function getTabStops(panel: HTMLElement): HTMLElement[] {
  return Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (element) => element.tabIndex >= 0 && !element.matches(":disabled") && !element.closest("[inert]") && isVisible(element),
  );
}

function isOutsideDialogBox(dialog: HTMLDialogElement, clientX: number, clientY: number): boolean {
  if (clientX === 0 && clientY === 0) return false;
  const rect = dialog.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return false;
  return clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom;
}

interface ModalProps {
  /** id of the element that names the dialog */
  labelledBy: string;
  /** Classes for the dialog panel (size); shared chrome is applied here */
  className?: string;
  /** Element to focus on open; defaults to the first focusable element */
  initialFocusRef?: RefObject<HTMLElement | null>;
  dismissDisabled?: boolean;
  /** When true, plays the smooth exit (fade + scale-down) transition before unmounting */
  isClosing?: boolean;
  /** Optional marker exposed as `data-dialog-kind` on the `<dialog>` element */
  dialogKind?: string;
  onClose: () => void;
  children: ReactNode | ((requestClose: (afterClose?: () => void) => void) => ReactNode);
}

/** Accessible native `<dialog>` modal: top-layer stacking, Escape/backdrop close, scroll lock via CSS `:has(dialog[open])`, and touch-safe focus. */
export function Modal({
  labelledBy,
  className = "",
  initialFocusRef,
  dismissDisabled = false,
  isClosing = false,
  dialogKind,
  onClose,
  children,
}: ModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const onCloseRef = useRef(onClose);
  const dismissDisabledRef = useRef(dismissDisabled);
  const backdropDownRef = useRef(false);
  const [isEntered, setIsEntered] = useState(false);
  const [internalClosing, setInternalClosing] = useState(false);
  const [afterCloseCb, setAfterCloseCb] = useState<(() => void) | null>(null);

  useEffect(() => {
    onCloseRef.current = onClose;
    dismissDisabledRef.current = dismissDisabled;
  }, [onClose, dismissDisabled]);

  const requestClose = useCallback((afterClose?: () => void) => {
    setInternalClosing(true);
    if (afterClose) {
      setAfterCloseCb(() => afterClose);
    }
  }, []);

  useEffect(() => {
    if (!internalClosing) return;
    const reducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reducedMotion) {
      onCloseRef.current();
      afterCloseCb?.();
      return;
    }
    const timerId = window.setTimeout(() => {
      onCloseRef.current();
      afterCloseCb?.();
    }, 180);
    return () => window.clearTimeout(timerId);
  }, [internalClosing, afterCloseCb]);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const unregister = registerDialog(dialogKind);
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const supportsShowModal = typeof dialog.showModal === "function";

    if (supportsShowModal) {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute("open", "");
    }

    const isCoarsePointer =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(pointer: coarse)").matches;
    const preferred = initialFocusRef?.current;
    const candidate =
      preferred && dialog.contains(preferred) && isVisible(preferred) && !preferred.matches(":disabled")
        ? preferred
        : getTabStops(dialog)[0] ?? dialog;
    const isTextEntry = candidate.tagName === "INPUT" || candidate.tagName === "TEXTAREA";
    const initialTarget = isCoarsePointer && isTextEntry ? dialog : candidate;
    initialTarget.focus({ preventScroll: true });

    const rafId = window.requestAnimationFrame(() => {
      setIsEntered(true);
    });

    // Fallback Escape listener only for test environments without native HTMLDialogElement.showModal (jsdom).
    const onFallbackKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.key !== "Escape") return;
      const openDialogs = document.querySelectorAll<HTMLDialogElement>("dialog[open]");
      if (openDialogs[openDialogs.length - 1] !== dialog) return;
      e.preventDefault();
      e.stopPropagation();
      if (!dismissDisabledRef.current) requestClose();
    };
    if (!supportsShowModal) {
      window.addEventListener("keydown", onFallbackKeyDown);
    }

    return () => {
      window.cancelAnimationFrame(rafId);
      if (!supportsShowModal) {
        window.removeEventListener("keydown", onFallbackKeyDown);
      }
      if (typeof dialog.close === "function") {
        if (dialog.open) dialog.close();
      } else {
        dialog.removeAttribute("open");
      }
      unregister();
      if (previouslyFocused && previouslyFocused.isConnected) {
        previouslyFocused.focus();
      }
    };
  }, [dialogKind, initialFocusRef, requestClose]);

  const handleCancel = (e: SyntheticEvent<HTMLDialogElement>) => {
    e.preventDefault();
    if (!dismissDisabledRef.current) requestClose();
  };

  const handleMouseDown = (e: MouseEvent<HTMLDialogElement>) => {
    const dialog = dialogRef.current;
    backdropDownRef.current =
      Boolean(dialog && e.target === dialog && isOutsideDialogBox(dialog, e.clientX, e.clientY));
  };

  const handleClick = (e: MouseEvent<HTMLDialogElement>) => {
    e.stopPropagation();
    const dialog = dialogRef.current;
    if (
      !dismissDisabled &&
      dialog &&
      e.target === dialog &&
      backdropDownRef.current &&
      isOutsideDialogBox(dialog, e.clientX, e.clientY)
    ) {
      requestClose();
    }
    backdropDownRef.current = false;
  };

  const show = isEntered && !isClosing && !internalClosing;

  return (
    <dialog
      ref={dialogRef}
      aria-modal="true"
      aria-labelledby={labelledBy}
      data-dialog-kind={dialogKind}
      data-dialog-visible={show ? "true" : undefined}
      tabIndex={-1}
      onCancel={handleCancel}
      onMouseDown={handleMouseDown}
      onClick={handleClick}
      className={`minidraft-dialog open:flex max-h-[92dvh] w-[calc(100dvw-1.5rem)] flex-col overflow-y-auto border border-line-strong/80 bg-panel surface-overlay outline-none transition-all duration-200 ease-out motion-reduce:transition-none clip-chamfer ${
        show ? "translate-y-0 scale-100 opacity-100" : "translate-y-2 scale-95 opacity-0"
      } ${className}`}
    >
      {typeof children === "function" ? children(requestClose) : children}
    </dialog>
  );
}
