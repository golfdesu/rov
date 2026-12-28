import { Shield, Users } from "@keyline-icons/react/sharp";
import { useMemo, useState } from "react";
import type { ProPoolsLeague, ProPoolsResponse } from "../../api/proPools";
import { useLanguage } from "../../i18n/language";
import type { AuthUser } from "../../types/auth";
import type { Hero } from "../../types/draft";
import { aggregateProPlayers, type ProPlayerSort } from "../../utils/proPools";
import { SearchField } from "../ui/SearchField";
import { Spinner } from "../ui/Spinner";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Select } from "../ui/Select";
import { ProPlayerCard } from "./ProPlayerCard";
import { ProTeamRosterView } from "./ProTeamRosterView";

interface ProHeroPoolsPanelProps {
  data: ProPoolsResponse | null;
  loading: boolean;
  error: boolean;
  heroes: Hero[];
  heroMap: Map<string, Hero>;
  league: ProPoolsLeague;
  lane: string;
  query: string;
  authUser: AuthUser | null;
  billingEnabled: boolean;
  onOpenAuthModal?: () => void;
}

type ProPoolsMode = "players" | "teams";

const MIN_GAME_OPTIONS = [0, 5, 10] as const;

export function ProHeroPoolsPanel({
  data,
  loading,
  error,
  heroMap,
  league,
  lane,
  query,
  authUser,
  billingEnabled,
  onOpenAuthModal,
}: ProHeroPoolsPanelProps) {
  const { t } = useLanguage();
  const [mode, setMode] = useState<ProPoolsMode>("players");
  const [playerQuery, setPlayerQuery] = useState<string>("");
  const [tournamentId, setTournamentId] = useState<string>("ALL");
  const [team, setTeam] = useState<string>("ALL");
  const [minGames, setMinGames] = useState<number>(0);
  const [sortBy, setSortBy] = useState<ProPlayerSort>("games");

  const availableTournaments = useMemo(() => {
    if (!data) return [];
    return league === "ALL" ? data.tournaments : data.tournaments.filter((tr) => tr.league === league);
  }, [data, league]);

  const effectiveTournamentId = useMemo(() => {
    if (tournamentId === "ALL") return "ALL";
    return availableTournaments.some((tr) => tr.id === tournamentId) ? tournamentId : "ALL";
  }, [availableTournaments, tournamentId]);

  const availableTeams = useMemo(() => {
    if (!data) return [];
    const validCodes = new Set<string>();
    for (const tt of data.team_tournaments) {
      if (league !== "ALL" && tt.league !== league) continue;
      if (effectiveTournamentId !== "ALL" && tt.tournament_id !== effectiveTournamentId) continue;
      validCodes.add(tt.team);
    }
    return data.teams.filter((tm) => validCodes.has(tm.code));
  }, [data, league, effectiveTournamentId]);

  const effectiveTeam = useMemo(() => {
    if (team === "ALL") return "ALL";
    return availableTeams.some((tm) => tm.code === team) ? team : "ALL";
  }, [availableTeams, team]);

  const playerEntries = useMemo(
    () =>
      data
        ? aggregateProPlayers(data, {
            league,
            tournamentId: effectiveTournamentId,
            team: effectiveTeam,
            lane,
            query,
            playerQuery,
            minGames,
            sortBy,
          })
        : [],
    [data, league, effectiveTournamentId, effectiveTeam, lane, query, playerQuery, minGames, sortBy],
  );

  if (loading && !data) {
    return (
      <div className="flex items-center justify-center gap-2 clip-chamfer surface-card border border-line/60 bg-panel p-8 text-xs text-muted">
        <Spinner size="md" className="text-gold" />
        <span>{t("กำลังโหลดข้อมูลผู้เล่นโปรปี 2026…")}</span>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div role="alert" className="clip-chamfer-sm bg-red/10 p-4 text-xs text-red">
        {t("โหลดข้อมูล Hero Pool นักแข่งไม่สำเร็จ ลองอีกครั้ง")}
      </div>
    );
  }

  return (
    <div className="min-w-0 space-y-3">
      {/* Secondary toolbar: Players vs Team 5-Lane + Player Search + Tournament / Team / Min Games / Sort */}
      <section className="clip-chamfer surface-card border border-line/60 bg-panel p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            <SegmentedControl
              options={[
                {
                  value: "players" as const,
                  label: t("รายผู้เล่น"),
                  icon: <Users className="size-3.5 shrink-0" aria-hidden="true" />,
                },
                {
                  value: "teams" as const,
                  label: t("ทีม 5 เลน"),
                  icon: <Shield className="size-3.5 shrink-0" aria-hidden="true" />,
                },
              ]}
              value={mode}
              onChange={setMode}
              ariaLabel={t("มุมมอง Hero Pool โปร")}
              className="max-w-full shrink-0"
            />

            <SearchField
              size="sm"
              value={playerQuery}
              onChange={setPlayerQuery}
              placeholder={t("ค้นหาชื่อนักแข่ง…")}
              ariaLabel={t("ค้นหาชื่อนักแข่ง")}
              className="min-w-0 flex-1 basis-full sm:basis-auto sm:max-w-[240px]"
              inputClassName="font-display"
            />
          </div>

          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <Select
              aria-label={t("เลือกทัวร์นาเมนต์")}
              value={effectiveTournamentId}
              onChange={(e) => setTournamentId(e.target.value)}
              className="min-w-[140px]"
            >
              <option value="ALL" className="bg-panel text-ink">
                {t("ทั้งปี 2026")}
              </option>
              {availableTournaments.map((tr) => (
                <option key={tr.id} value={tr.id} className="bg-panel text-ink">
                  {tr.name} ({tr.games})
                </option>
              ))}
            </Select>

            {mode === "players" && (
              <>
                <Select
                  aria-label={t("เลือกทีม")}
                  value={effectiveTeam}
                  onChange={(e) => setTeam(e.target.value)}
                  className="min-w-[110px]"
                >
                  <option value="ALL" className="bg-panel text-ink">
                    {t("ทุกทีม")}
                  </option>
                  {availableTeams.map((tm) => (
                    <option key={tm.code} value={tm.code} className="bg-panel text-ink">
                      {tm.code} · {tm.name}
                    </option>
                  ))}
                </Select>

                <Select
                  aria-label={t("จำนวนเกมขั้นต่ำ")}
                  value={String(minGames)}
                  onChange={(e) => setMinGames(Number(e.target.value))}
                  className="min-w-[96px]"
                >
                  {MIN_GAME_OPTIONS.map((n) => (
                    <option key={n} value={String(n)} className="bg-panel text-ink">
                      {n === 0 ? t("ทุกเกม") : t("อย่างน้อย {0} เกม", n)}
                    </option>
                  ))}
                </Select>

                <Select
                  aria-label={t("เรียงลำดับผู้เล่น")}
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as ProPlayerSort)}
                  className="min-w-[110px]"
                >
                  <option value="games" className="bg-panel text-ink">
                    {t("จำนวนเกม")}
                  </option>
                  <option value="winRate" className="bg-panel text-ink">
                    {t("Win Rate")}
                  </option>
                  <option value="depth" className="bg-panel text-ink">
                    {t("ความกว้าง Pool")}
                  </option>
                </Select>
              </>
            )}
          </div>
        </div>

        <p className="mt-2 text-[11px] text-dim">
          {t(
            "สถิติปี {0} จาก {1} เกม · {2} ทีม · {3} ผู้เล่น (ยืนยันรายชื่อและตำแหน่งรายเกมจากหน้าดราฟต์ถ่ายทอดสด)",
            data.season,
            data.total_games,
            data.teams.length,
            data.players.length,
          )}
        </p>
      </section>

      {mode === "players" ? (
        playerEntries.length === 0 ? (
          <div className="clip-chamfer surface-card border border-line/60 bg-panel p-6 text-center text-xs text-muted">
            {t("ไม่พบผู้เล่นโปรที่ตรงกับเงื่อนไขที่เลือก")}
          </div>
        ) : (
          <div className="grid min-w-0 grid-cols-1 gap-2.5 lg:grid-cols-2">
            {playerEntries.map((entry) => (
              <ProPlayerCard
                key={entry.player.id}
                entry={entry}
                heroMap={heroMap}
                onSelectTeam={(code) => {
                  setTeam(code);
                  setMode("teams");
                }}
              />
            ))}
          </div>
        )
      ) : (
        <ProTeamRosterView
          data={data}
          heroMap={heroMap}
          league={league}
          tournamentId={effectiveTournamentId}
          selectedTeam={effectiveTeam}
          playerQuery={playerQuery}
          onSelectTeam={setTeam}
          authUser={authUser}
          billingEnabled={billingEnabled}
          onOpenAuthModal={onOpenAuthModal}
        />
      )}
    </div>
  );
}
