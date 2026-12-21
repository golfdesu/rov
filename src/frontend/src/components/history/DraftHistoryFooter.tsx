import { useLanguage } from "../../i18n/language";
import { MAX_SERIES_GAMES } from "../../hooks/useDraft";
import { usePlanCatalog } from "../../utils/planCatalog";
import type { RecordedDraftGame } from "../../types/draft";
import type { TeamGame } from "../../api/team";
import { StableButtonLabel } from "../StableButtonLabel";

interface DraftHistoryFooterProps {
  showTeamHistory: boolean;
  teamGames: readonly TeamGame[] | null;
  personalHistoryLimit?: number;
  games: readonly RecordedDraftGame[];
  historyLimit: number;
  clearing: boolean;
  requestClose: () => void;
}

export function DraftHistoryFooter({
  showTeamHistory,
  teamGames,
  personalHistoryLimit,
  games,
  historyLimit,
  clearing,
  requestClose,
}: DraftHistoryFooterProps) {
  const { t } = useLanguage();
  const { limits: planLimits } = usePlanCatalog();

  return (
    <div inert={clearing} className="flex shrink-0 items-center justify-between gap-2 border-t border-line bg-bg px-3 py-2 sm:px-4 sm:py-2.5">
      <span className="min-w-0 truncate font-mono text-[11px] text-muted sm:text-xs">
        {showTeamHistory ? (
          <>
            {t("ประวัติทีม")} · <strong className="text-ink">{teamGames?.length ?? 0}/{planLimits.team_history}</strong>
          </>
        ) : personalHistoryLimit !== undefined ? (
          `${games.length}/${historyLimit}`
        ) : (
          <>
            <span className="hidden sm:inline">{t("เก็บสูงสุด {0} เกมล่าสุด", MAX_SERIES_GAMES)} · </span>
            <strong className={games.length >= MAX_SERIES_GAMES - 10 ? "text-gold" : "text-ink"}>
              {games.length}/{MAX_SERIES_GAMES}
            </strong>
          </>
        )}
      </span>
      <button
        type="button"
        onClick={() => requestClose()}
        className="ml-auto shrink-0 border border-transparent bg-line px-3 py-1.5 font-display text-xs font-bold tracking-wider whitespace-nowrap text-ink transition-colors hover:bg-line-strong hover:text-gold sm:px-4 lg:text-sm"
      >
        <StableButtonLabel message="ปิดหน้าต่าง" />
      </button>
    </div>
  );
}
