import { useLanguage } from "../i18n/language";

interface WinRateBarProps {
  showWinBar: boolean;
  bluePct: number;
  redPct: number;
  isBaseline: boolean;
  isLoading: boolean;
  compact?: boolean;
  compactHeightClass?: string;
  showSplitMarker?: boolean;
  progress: {
    current: number;
    total: number;
    barClassName: string;
    pulse?: boolean;
  };
}

/** Shared blue/red win-probability bar with fallback draft-progress bar when assistant hints are off. */
export function WinRateBar({
  showWinBar,
  bluePct,
  redPct,
  isBaseline,
  isLoading,
  compact = false,
  compactHeightClass = "h-2",
  showSplitMarker = false,
  progress,
}: WinRateBarProps) {
  const { t } = useLanguage();
  const heightClass = compact
    ? compactHeightClass
    : "h-2.5 min-w-[40px] flex-1 sm:h-3 sm:min-w-[56px]";

  if (showWinBar) {
    return (
      <div className={`relative w-full overflow-hidden clip-chamfer-sm bg-panel-2 ${heightClass}`}>
        <div
          className={`absolute inset-y-0 left-0 bg-gradient-to-r from-blue-deep to-blue transition-[width] duration-700 ease-out ${isBaseline ? "opacity-35" : ""}`}
          style={{ width: `${bluePct}%` }}
        />
        <div
          className={`absolute inset-y-0 right-0 bg-gradient-to-l from-red-deep to-red transition-[width] duration-700 ease-out ${isBaseline ? "opacity-35" : ""}`}
          style={{ width: `${redPct}%` }}
        />
        {showSplitMarker && (
          <div
            aria-hidden="true"
            className={`pointer-events-none absolute inset-0 transition-transform duration-700 ease-out ${isBaseline ? "opacity-0" : ""}`}
            style={{ transform: `translateX(${bluePct}%)` }}
          >
            <span className="absolute inset-y-0 left-0 w-0.5 -translate-x-1/2 bg-white/75 shadow-[0_0_6px_rgba(255,255,255,0.55)]" />
          </div>
        )}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-1/2 z-10 w-px -translate-x-1/2 bg-ink/70"
        />
        {isLoading && <div className="absolute inset-0 animate-pulse bg-ink/10" />}
      </div>
    );
  }

  const progressPct =
    progress.total > 0 ? Math.min(100, Math.round((progress.current / progress.total) * 100)) : 0;

  return (
    <div
      role="progressbar"
      aria-label={t("ความคืบหน้าดราฟต์")}
      aria-valuenow={progress.current}
      aria-valuemin={0}
      aria-valuemax={progress.total}
      title={t("เปิดตัวช่วยเพื่อดูโอกาสชนะระหว่างดราฟต์")}
      className={`relative w-full overflow-hidden clip-chamfer-sm bg-panel-2 ${heightClass}`}
    >
      <div
        className={`h-full transition-[width] duration-300 ease-out ${progress.barClassName}`}
        style={{ width: `${progressPct}%` }}
      />
      {progress.pulse && <div className="absolute inset-0 animate-pulse bg-ink/10" />}
    </div>
  );
}
