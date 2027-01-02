import type { ReactNode } from "react";

interface BroadcastBoardGridProps {
  compactBlue: ReactNode;
  compactRed: ReactNode;
  desktopBlue: ReactNode;
  desktopRed: ReactNode;
  center: ReactNode;
  /** Optional extra content rendered between the compact HUD and desktop grid (e.g. mobile full-teams view). */
  mobileOverlay?: ReactNode;
  compactClassName?: string;
  compactBlueClassName?: string;
  compactRedClassName?: string;
  gridClassName?: string;
  desktopBlueClassName?: string;
  desktopRedClassName?: string;
  swapKey?: number;
}

/** Shared responsive 3-column RoV broadcast layout: compact 2-col HUD (< lg) + 240/300/340px side columns on lg+. */
export function BroadcastBoardGrid({
  compactBlue,
  compactRed,
  desktopBlue,
  desktopRed,
  center,
  mobileOverlay,
  compactClassName = "grid shrink-0 grid-cols-2 gap-1.5 sm:gap-2 lg:hidden",
  compactBlueClassName = "min-w-0",
  compactRedClassName = "min-w-0",
  gridClassName = "flex min-h-0 flex-1 flex-col gap-2 md:grid md:grid-cols-12 md:gap-3 lg:grid-cols-[240px_minmax(0,1fr)_240px] lg:gap-3 xl:grid-cols-[300px_minmax(0,1fr)_300px] xl:gap-3.5 2xl:grid-cols-[340px_minmax(0,1fr)_340px]",
  desktopBlueClassName = "hidden min-h-0 min-w-0 flex-col lg:order-1 lg:flex",
  desktopRedClassName = "hidden min-h-0 min-w-0 flex-col lg:order-3 lg:flex",
  swapKey = 0,
}: BroadcastBoardGridProps) {
  return (
    <>
      <div className={compactClassName}>
        <div key={`compact-blue-${swapKey}`} className={compactBlueClassName}>
          {compactBlue}
        </div>
        <div key={`compact-red-${swapKey}`} className={compactRedClassName}>
          {compactRed}
        </div>
      </div>

      {mobileOverlay}

      <div className={gridClassName}>
        <div key={`desktop-blue-${swapKey}`} className={desktopBlueClassName}>
          {desktopBlue}
        </div>
        <div key={`desktop-red-${swapKey}`} className={desktopRedClassName}>
          {desktopRed}
        </div>
        {center}
      </div>
    </>
  );
}
