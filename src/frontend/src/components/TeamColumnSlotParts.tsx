import { useLanguage } from "../i18n/language";
import type { Hero } from "../types/draft";
import { displayName } from "../utils/heroNames";
import { HeroPortrait } from "./HeroPortrait";

// Slot pieces shared by the compact and full TeamColumn layouts.

export function ConflictOutline() {
  return (
    <span
      aria-hidden="true"
      data-conflict-outline
      className="pointer-events-none absolute inset-0 z-20 border-2 border-red opacity-0 shadow-[inset_0_0_8px_var(--color-red)]"
    />
  );
}

export function SplitStampOverlays({ side }: { side: "blue" | "red" }) {
  const isBlue = side === "blue";
  return (
    <>
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute inset-x-0 top-1/2 z-20 h-[2px] -translate-y-1/2 origin-center opacity-0 motion-safe:animate-lock-horizon-line ${
          isBlue
            ? "bg-gradient-to-r from-transparent via-blue to-transparent shadow-[0_0_6px_var(--color-blue)]"
            : "bg-gradient-to-r from-transparent via-red to-transparent shadow-[0_0_6px_var(--color-red)]"
        }`}
      />
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute inset-0 z-20 opacity-0 motion-safe:animate-lock-stamp-flash ${
          isBlue
            ? "shadow-[inset_0_0_0_1.5px_var(--color-blue),inset_0_0_14px_color-mix(in_oklab,var(--color-blue)_38%,transparent)]"
            : "shadow-[inset_0_0_0_1.5px_var(--color-red),inset_0_0_14px_color-mix(in_oklab,var(--color-red)_38%,transparent)]"
        }`}
      />
    </>
  );
}

/** The hero a side is hovering, shown in its active square slot before it locks. */
export function SlotPreviewTile({ name, hero, action }: { name: string; hero?: Hero; action: "pick" | "ban" }) {
  return (
    <div data-slot-preview={name} className="relative h-full w-full">
      <div key={name} className="h-full w-full opacity-75 motion-safe:animate-ghost-enter">
        <HeroPortrait name={name} hero={hero} className={action === "ban" ? "grayscale" : ""} />
      </div>
      {action === "pick" && (
        <div className="hidden absolute inset-x-0 bottom-0 truncate bg-bg/85 px-0.5 text-center font-display text-[8px] font-bold text-gold sm:block sm:text-[9px]">
          {displayName(name)}
        </div>
      )}
    </div>
  );
}

/** Row version of {@link SlotPreviewTile} for the full pick list. */
export function SlotPreviewRow({ name, hero, side }: { name: string; hero?: Hero; side: "blue" | "red" }) {
  const { t } = useLanguage();
  const isBlue = side === "blue";
  return (
    <div
      data-slot-preview={name}
      className={`absolute inset-0 ${isBlue ? "bg-gradient-to-r from-blue-deep/25 to-transparent" : "bg-gradient-to-l from-red-deep/25 to-transparent"}`}
    >
      <div key={name} className={`relative flex h-full w-full items-center motion-safe:animate-ghost-enter ${isBlue ? "" : "flex-row-reverse"}`}>
        <div className="aspect-square h-full shrink-0 opacity-80">
          <HeroPortrait name={name} hero={hero} />
        </div>
        <div className={`flex min-w-0 flex-1 flex-col justify-center px-2 sm:px-3 ${isBlue ? "" : "items-end text-right"}`}>
          <span className="font-mono text-[9px] font-semibold tracking-wider text-gold uppercase sm:text-[10px]">
            {t("กำลังเล็ง")}
          </span>
          <span className="max-w-full truncate font-display text-xs font-bold leading-tight tracking-wide text-ink sm:text-base xl:text-lg">
            {displayName(name)}
          </span>
        </div>
      </div>
    </div>
  );
}
