import { ArrowLeftRight } from "@keyline-icons/react/sharp";
import { useLanguage } from "../../i18n/language";
import type { TeamId } from "../../types/draft";
import type { LiveRoomConfig } from "../../types/rooms";

interface Props {
  config: LiveRoomConfig;
  blueTeam: TeamId;
  label?: string;
  /** Shows a "swapped" badge and replays the flash when the sides change. */
  swapped?: boolean;
}

/** Blue and Red side boxes with the team on each, so a side swap is visible at a glance. */
export function LiveRoomSides({ config, blueTeam, label, swapped = false }: Props) {
  const { t } = useLanguage();
  const blueName = blueTeam === "A" ? config.team_a_name : config.team_b_name;
  const redName = blueTeam === "A" ? config.team_b_name : config.team_a_name;
  return (
    <div className="min-w-0 space-y-1.5">
      {(label || swapped) && (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          {label && <span className="text-xs font-semibold text-muted">{label}</span>}
          {swapped && (
            <span className="inline-flex items-center gap-1 clip-chamfer-sm bg-gold/15 px-2 py-0.5 font-display text-xs font-bold text-gold">
              <ArrowLeftRight className="size-3.5 shrink-0" aria-hidden="true" />
              {t("สลับฝั่งแล้ว")}
            </span>
          )}
        </div>
      )}
      <div key={blueTeam} className="grid min-w-0 animate-side-swap-flash grid-cols-2 gap-2">
        <div className="min-w-0 clip-chamfer-sm border border-blue/40 border-t-2 border-t-blue bg-blue/10 px-3 py-2">
          <span className="block text-xs font-bold text-blue">Blue</span>
          <span className="block min-w-0 break-words font-brand text-base font-bold text-ink">{blueName}</span>
        </div>
        <div className="min-w-0 clip-chamfer-sm border border-red/40 border-t-2 border-t-red bg-red/10 px-3 py-2 text-right">
          <span className="block text-xs font-bold text-red">Red</span>
          <span className="block min-w-0 break-words font-brand text-base font-bold text-ink">{redName}</span>
        </div>
      </div>
    </div>
  );
}
