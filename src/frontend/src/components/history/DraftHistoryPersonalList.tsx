import { StableButtonLabel } from "../StableButtonLabel";
import { formatMatchCount, useLanguage } from "../../i18n/language";
import {
  ChevronDown,
  Clock,
  Copy,
  Download,
  Layers,
  Lock,
  PlayCircle,
  PlusCircle,
  Share2,
  StickyNote,
  Trash2,
  Trophy,
  Unlock,
} from "lucide-react";
import { useState, type Dispatch, type SetStateAction } from "react";
import type { Team } from "../../api/team";
import type { GameNotesEdit, Hero, HistorySeriesEdit, RecordedDraftGame, TeamId, TournamentRef } from "../../types/draft";
import { shareTeamSeriesInChunks } from "../../utils/teamHistoryShare";
import { DraftGameNotesEditor } from "../DraftGameNotesEditor";
import { DraftHeroPreview, ShareSeriesButton } from "./DraftHistoryPreviews";
import { RenameHistoryButton, type HistoryNameEditor } from "../RenameHistoryItemDialog";
import type { HistoryGroup, HistoryTournamentBucket } from "../../utils/historyGrouping";

interface DraftHistoryPersonalListProps {
  personalTournamentBuckets: readonly HistoryTournamentBucket<HistoryGroup<RecordedDraftGame>>[];
  isTournamentExpanded: (id: string, bucketCount: number) => boolean;
  setCollapsedTournaments: Dispatch<SetStateAction<Record<string, boolean>>>;
  onRenameTournament?: (key: string, name: string) => void;
  setNameEdit: (editor: HistoryNameEditor | null) => void;
  onOpenNewSeries?: (tournament: TournamentRef | null, options: TournamentRef[]) => void;
  requestClose: (afterClose?: () => void) => void;
  tournaments: TournamentRef[];
  isGroupExpanded: (groupName: string) => boolean;
  setExpandedGroups: Dispatch<SetStateAction<Record<string, boolean>>>;
  onEditSeries?: (key: string, edit: HistorySeriesEdit) => void;
  team: Team | null;
  teamBusy: boolean;
  setConfirmState: (state: { title: string; message: string; confirmLabel: string; onConfirm: () => void } | null) => void;
  onDeleteGroup: (groupName: string) => void;
  onSetGameWinner?: (id: string, winner?: TeamId) => void;
  onToggleGameLock?: (id: string) => void;
  onUpdateGameMeta?: (id: string, meta: GameNotesEdit) => void;
  onLoadGame: (game: RecordedDraftGame, source: "personal" | "team") => void;
  onDeleteGame: (id: string) => void;
  heroMap: Map<string, Hero>;
  openSeriesShare: (seriesTitle: string, tournament: TournamentRef | null, games: readonly RecordedDraftGame[], isTeamHistory: boolean) => void;
  openSeriesEditor: (seriesTitle: string, gameName: string | null, game: RecordedDraftGame, onSave: (edit: HistorySeriesEdit) => void | Promise<void>) => void;
  updateTeamHistory: <T = void>(operation: () => Promise<T>, success?: string | ((result: T) => string)) => Promise<void>;
  openShareCard: (game: RecordedDraftGame, seriesLabel?: string, isTeamHistory?: boolean) => void;
  openReplay?: (game: RecordedDraftGame) => void;
}

/** Personal history grouped by tournament and series, moved verbatim from DraftHistoryModal. */
export function DraftHistoryPersonalList({
  personalTournamentBuckets,
  isTournamentExpanded,
  setCollapsedTournaments,
  onRenameTournament,
  setNameEdit,
  onOpenNewSeries,
  requestClose,
  tournaments,
  isGroupExpanded,
  setExpandedGroups,
  onEditSeries,
  team,
  teamBusy,
  setConfirmState,
  onDeleteGroup,
  onSetGameWinner,
  onToggleGameLock,
  onUpdateGameMeta,
  onLoadGame,
  onDeleteGame,
  heroMap,
  openSeriesShare,
  openSeriesEditor,
  updateTeamHistory,
  openShareCard,
  openReplay,
}: DraftHistoryPersonalListProps) {
  const { t } = useLanguage();
  const [editingNotesId, setEditingNotesId] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-3.5">
      {personalTournamentBuckets.map((bucket) => {
          const tKey = `personal:${bucket.id || "__none"}`;
          const tExpanded = isTournamentExpanded(tKey, personalTournamentBuckets.length);
          const isNamed = bucket.tournament !== null;
          return (
            <section
              key={tKey}
              className={isNamed
                ? "border border-gold/35 border-l-2 border-l-gold bg-panel/40"
                : "border border-line bg-panel/25"}
            >
              <div className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2 ${isNamed ? "border-b border-gold/25 bg-gradient-to-r from-gold/12 via-gold/5 to-transparent" : "border-b border-line bg-panel-2/40"}`}>
                <button
                  type="button"
                  aria-expanded={tExpanded}
                  onClick={() => setCollapsedTournaments((prev) => ({ ...prev, [tKey]: tExpanded }))}
                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                >
                  <ChevronDown
                    className={`size-4 shrink-0 transition-transform ${isNamed ? "text-gold" : "text-muted"} ${tExpanded ? "rotate-0" : "-rotate-90"}`}
                    aria-hidden="true"
                  />
                  {isNamed
                    ? <Trophy className="size-4 shrink-0 text-gold" aria-hidden="true" />
                    : <Layers className="size-3.5 shrink-0 text-muted" aria-hidden="true" />}
                  <h3 className={`min-w-0 truncate font-display text-xs font-extrabold tracking-wide sm:text-sm ${isNamed ? "text-gold" : "text-muted"}`}>
                    {bucket.tournament?.name ?? t("ไม่สังกัดทัวร์นาเมนต์")}
                  </h3>
                  <span className="shrink-0 border border-transparent bg-line/80 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-ink sm:px-2">
                    <span className="sm:hidden">{bucket.groups.length}s·{bucket.gameCount}g</span>
                    <span className="hidden sm:inline">{t("{0} · {1} เกม", formatMatchCount(t, bucket.groups.length), bucket.gameCount)}</span>
                  </span>
                </button>
                <div className="flex shrink-0 items-center gap-1">
                  {onRenameTournament && bucket.tournament && (
                    <RenameHistoryButton target="tournament"
                      onClick={() => {
                        const tournament = bucket.tournament;
                        if (!tournament) return;
                        setNameEdit({
                          target: "tournament",
                          currentName: tournament.name,
                          onSave: (name) => onRenameTournament(tournament.id, name),
                        });
                      }} />
                  )}
                  {onOpenNewSeries && bucket.tournament && (
                    <button
                      type="button"
                      onClick={() => requestClose(() => onOpenNewSeries(bucket.tournament, tournaments))}
                      title={t("เริ่มแมตช์ใหม่ในทัวร์นาเมนต์นี้")}
                      aria-label={t("เริ่มแมตช์ใหม่ในทัวร์นาเมนต์นี้")}
                      className="inline-flex h-8 items-center gap-1 border border-transparent bg-gold/10 px-2 font-display text-[11px] font-bold text-gold hover:bg-gold/25"
                    >
                      <PlusCircle className="size-3.5" aria-hidden="true" />
                      <span className="hidden sm:inline">{t("+ แมตช์ใหม่")}</span>
                    </button>
                  )}
                </div>
              </div>

              {tExpanded && (
                <div className="flex flex-col gap-2.5 p-2.5 sm:p-3">
                  {bucket.groups.map((grp) => {
                    const expanded = isGroupExpanded(grp.key);
                    const { aWins, bWins } = grp;
                    return (
                      <div key={grp.key} className="flex flex-col gap-2.5 border border-line bg-panel/75 p-2.5 sm:p-3">
                        {/* Group Section Header */}
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <button
                            type="button"
                            aria-expanded={expanded}
                            onClick={() =>
                              setExpandedGroups((prev) => ({
                                ...prev,
                                [grp.key]: !expanded,
                              }))
                            }
                            className="flex min-w-0 flex-1 basis-40 items-center gap-2 text-left"
                          >
                            <ChevronDown
                              className={`size-4 shrink-0 text-gold transition-transform ${expanded ? "rotate-0" : "-rotate-90"}`}
                              aria-hidden="true"
                            />
                            <span className="truncate border border-transparent bg-gold/15 px-2 py-0.5 font-display text-xs font-bold text-gold lg:text-sm">
                              {grp.name}
                            </span>
                            <span className="shrink-0 font-mono text-xs text-muted">
                              ({grp.count})
                            </span>
                            {aWins + bWins > 0 && (
                              <span className="shrink-0 border border-transparent bg-line px-1.5 py-0.5 font-mono text-[11px] font-bold text-ink">
                                {aWins}-{bWins}
                              </span>
                            )}
                            {grp.latestTimestamp && (
                              <span className="hidden shrink-0 items-center gap-1 whitespace-nowrap font-mono text-[11px] text-dim md:flex">
                                <Clock className="h-3 w-3" />
                                {grp.latestTimestamp}
                              </span>
                            )}
                          </button>

                          <div className="flex flex-wrap items-center gap-1">
                            <ShareSeriesButton onClick={() => openSeriesShare(grp.name, grp.tournament, grp.items, false)} />
                            {onEditSeries && (
                              <RenameHistoryButton target="series"
                                onClick={() => openSeriesEditor(grp.name, grp.commonGameName, grp.items[0], (edit) => onEditSeries(grp.key, edit))} />
                            )}
                            {team && (
                              <button
                                type="button"
                                disabled={teamBusy}
                                onClick={() => {
                                  const orderedGames = [...grp.items].sort((a, b) => a.gameNumber - b.gameNumber);
                                  void updateTeamHistory(
                                    () => shareTeamSeriesInChunks(team, orderedGames),
                                    ({ copied, skipped }) =>
                                      copied === 0
                                        ? t("แมตช์นี้ถูกคัดลอกเข้าประวัติทีมครบแล้ว")
                                        : skipped > 0
                                          ? t("คัดลอกเข้าประวัติทีมแล้ว {0} เกม (มีอยู่แล้ว {1} เกม)", copied, skipped)
                                          : t("คัดลอกแมตช์เข้าประวัติทีมแล้ว ({0} เกม)", copied),
                                  );
                                }}
                                title={t("คัดลอกแมตช์ \"{0}\" ({1} เกม) เข้าประวัติทีม", grp.name, grp.count)}
                                aria-label={t("คัดลอกแมตช์ \"{0}\" ({1} เกม) เข้าประวัติทีม", grp.name, grp.count)}
                                className="inline-flex h-8 w-8 items-center justify-center gap-1 border border-transparent bg-line font-display text-xs font-semibold text-muted transition-colors enabled:hover:bg-line-strong enabled:hover:text-gold focus-visible:outline-2 focus-visible:outline-gold disabled:opacity-50 lg:w-auto lg:px-2"
                              >
                                <Copy className="size-3.5 shrink-0" aria-hidden="true" />
                                <span className="hidden lg:inline"><StableButtonLabel message="คัดลอกเข้าทีม" /></span>
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={grp.items.some((g) => Boolean(g.locked))}
                              onClick={() =>
                                setConfirmState({
                                  title: t("ลบประวัติกลุ่ม \"{0}\"?", grp.name),
                                  message: t("ต้องการลบประวัติทั้งหมดของกลุ่ม \"{0}\" ({1} เกม) ออกจากระบบหรือไม่?", grp.name, grp.count),
                                  confirmLabel: "ลบกลุ่มนี้",
                                  onConfirm: () => {
                                    setConfirmState(null);
                                    onDeleteGroup(grp.key);
                                  },
                                })
                              }
                              title={t(
                                grp.items.some((g) => Boolean(g.locked))
                                  ? "มีเกมที่ถูกล็อกอยู่ในแมตช์นี้ ปลดล็อกก่อนลบ"
                                  : "ลบประวัติเฉพาะกลุ่ม {0}",
                                grp.name,
                              )}
                              aria-label={t("ลบประวัติเฉพาะกลุ่ม {0}", grp.name)}
                              className="inline-flex h-8 w-8 items-center justify-center gap-1 border border-transparent bg-red/10 font-display text-xs font-semibold text-red transition-colors enabled:hover:bg-red enabled:hover:text-ink disabled:cursor-not-allowed disabled:opacity-35 xl:w-auto xl:px-2"
                            >
                              <Trash2 className="size-3.5 shrink-0" aria-hidden="true" />
                              <span className="hidden xl:inline"><StableButtonLabel message="ลบเฉพาะกลุ่มนี้" /></span>
                            </button>
                          </div>
                        </div>

                        {/* Games in this Group */}
                        {expanded && <div className="flex flex-col gap-2.5 border-t border-line pt-2.5">
                          {grp.items.map((g) => {
                            const blueTeamId: TeamId = g.blueSideTeam;
                            const redTeamId: TeamId = g.blueSideTeam === "A" ? "B" : "A";
                            const isGameLocked = Boolean(g.locked);
                            return (
                              <div
                                key={g.id}
                                className={`flex flex-col gap-2.5 border p-3 transition-colors ${
                                  isGameLocked
                                    ? "border-gold/35 bg-panel-2/75"
                                    : "border-line bg-panel-2/60 hover:bg-line-strong"
                                }`}
                              >
                                {/* Top Bar: Game Number, Teams, Winner, Actions */}
                                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="border border-transparent bg-line px-2 py-0.5 font-mono text-xs font-bold tabular-nums text-ink lg:text-sm">
                                      GAME {g.gameNumber}
                                    </span>
                                    {g.gameName && <span className="min-w-0 font-display text-xs font-bold break-words text-ink lg:text-sm">{g.gameName}</span>}
                                    <span className="font-display text-xs font-bold text-blue lg:text-sm">{g.blueTeamName} (BLUE)</span>
                                    <span className="font-mono text-[11px] text-dim lg:text-xs">vs</span>
                                    <span className="font-display text-xs font-bold text-red lg:text-sm">{g.redTeamName} (RED)</span>
                                    <span className="flex items-center gap-1 font-mono text-[11px] text-dim lg:text-xs">
                                      <Clock className="h-3 w-3 lg:h-3.5 lg:w-3.5" />
                                      {g.timestamp}
                                    </span>
                                    {onSetGameWinner && (
                                      <div title={isGameLocked ? t("ปลดล็อกเกมนี้ก่อนเปลี่ยนผู้ชนะ") : "WINNER"} className="inline-flex items-center gap-1 border border-transparent bg-line px-1.5 py-0.5 lg:px-2">
                                        <Trophy className="h-3 w-3 text-gold lg:h-3.5 lg:w-3.5" aria-hidden="true" />
                                        <button
                                          type="button"
                                          disabled={isGameLocked}
                                          onClick={() =>
                                            onSetGameWinner(g.id, g.winner === blueTeamId ? undefined : blueTeamId)
                                          }
                                          className={`inline-flex min-h-6 min-w-7 max-w-[96px] items-center justify-center px-1.5 py-0.5 font-display text-[10px] font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-50 lg:px-2 lg:text-xs ${
                                            g.winner === blueTeamId
                                              ? "bg-blue text-bg"
                                              : "text-blue enabled:hover:bg-blue/15"
                                          }`}
                                        >
                                          <span className="truncate">{g.blueTeamName}</span>
                                        </button>
                                        <button
                                          type="button"
                                          disabled={isGameLocked}
                                          onClick={() =>
                                            onSetGameWinner(g.id, g.winner === redTeamId ? undefined : redTeamId)
                                          }
                                          className={`inline-flex min-h-6 min-w-7 max-w-[96px] items-center justify-center px-1.5 py-0.5 font-display text-[10px] font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-50 lg:px-2 lg:text-xs ${
                                            g.winner === redTeamId
                                              ? "bg-red text-bg"
                                              : "text-red enabled:hover:bg-red/15"
                                          }`}
                                        >
                                          <span className="truncate">{g.redTeamName}</span>
                                        </button>
                                      </div>
                                    )}
                                  </div>

                                  <div className="flex flex-wrap items-center gap-2">
                                    {onToggleGameLock && (
                                      <button
                                        type="button"
                                        onClick={() => onToggleGameLock(g.id)}
                                        aria-pressed={isGameLocked}
                                        aria-label={t(isGameLocked ? "ปลดล็อกเกมที่ {0}" : "ล็อกเกมที่ {0}", g.gameNumber)}
                                        title={t(isGameLocked ? "ปลดล็อกเกมนี้ (แก้ไขได้)" : "ล็อกเกมนี้ (อ่านอย่างเดียว)")}
                                        className={`flex h-7 w-7 items-center justify-center border transition-colors lg:h-8 lg:w-8 ${
                                          isGameLocked
                                            ? "border-transparent bg-gold/15 text-gold hover:bg-gold/25"
                                            : "border-transparent bg-line text-muted hover:bg-line-strong hover:text-gold"
                                        }`}
                                      >
                                        {isGameLocked ? <Lock className="h-3.5 w-3.5 lg:h-4 lg:w-4" /> : <Unlock className="h-3.5 w-3.5 lg:h-4 lg:w-4" />}
                                      </button>
                                    )}
                                    {onUpdateGameMeta && (
                                      <button
                                        type="button"
                                        disabled={isGameLocked}
                                        aria-expanded={editingNotesId === g.id}
                                        onClick={() => setEditingNotesId((prev) => (prev === g.id ? null : g.id))}
                                        title={t(isGameLocked ? "ปลดล็อกเกมนี้ก่อนแก้โน้ต" : "โน้ตและแท็ก")}
                                        aria-label={t("โน้ตเกมที่ {0}", g.gameNumber)}
                                        className={`flex h-7 w-7 items-center justify-center border border-transparent transition-colors disabled:pointer-events-none disabled:opacity-35 lg:h-8 lg:w-8 ${
                                          editingNotesId === g.id || g.notes || (g.tags?.length ?? 0) > 0
                                            ? "bg-gold/15 text-gold hover:bg-gold/25"
                                            : "bg-line text-muted hover:bg-line-strong hover:text-gold"
                                        }`}
                                      >
                                        <StickyNote className="h-3.5 w-3.5 lg:h-4 lg:w-4" aria-hidden="true" />
                                      </button>
                                    )}
                                    {openReplay && (
                                      <button
                                        type="button"
                                        onClick={() => openReplay(g)}
                                        title={t("รีวิวดราฟต์ย้อนหลัง")}
                                        className="flex h-7 items-center gap-1 border border-transparent bg-line px-2 font-display text-[11px] font-bold text-ink transition-colors hover:bg-line-strong hover:text-gold lg:h-8 lg:px-2.5 lg:text-xs"
                                      >
                                        <PlayCircle className="h-3 w-3 lg:h-3.5 lg:w-3.5" aria-hidden="true" />
                                        <span><StableButtonLabel message="รีวิว" /></span>
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => openShareCard(g, grp.name)}
                                      title={t("แชร์รูปการ์ดดราฟต์")}
                                      className="flex h-7 items-center gap-1 border border-transparent bg-line px-2 font-display text-[11px] font-bold text-ink transition-colors hover:bg-line-strong hover:text-gold lg:h-8 lg:px-2.5 lg:text-xs"
                                    >
                                      <Share2 className="h-3 w-3 lg:h-3.5 lg:w-3.5" aria-hidden="true" />
                                      <span><StableButtonLabel message="แชร์รูป" /></span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        onLoadGame(g, "personal");
                                        requestClose();
                                      }}
                                      title={t(isGameLocked ? "โหลดขึ้นกระดานแบบอ่านอย่างเดียว (เกมนี้ถูกล็อกไว้)" : "โหลดเกมนี้ขึ้นกระดาน")}
                                      className="flex h-7 items-center gap-1 border border-transparent bg-gold/15 px-2.5 font-display text-[11px] font-bold text-gold transition-colors hover:bg-gold/25 lg:h-8 lg:px-3 lg:text-xs"
                                    >
                                      <Download className="h-3 w-3 lg:h-3.5 lg:w-3.5" aria-hidden="true" />
                                      <span><StableButtonLabel message="โหลดขึ้นกระดาน" /></span>
                                    </button>
                                    <button
                                      type="button"
                                      disabled={isGameLocked}
                                      onClick={() =>
                                        setConfirmState({
                                          title: t("ลบเกมที่ {0}?", g.gameNumber),
                                          message: t(
                                            'ต้องการลบ GAME {0} ({1} vs {2}) ออกจากกลุ่ม "{3}" หรือไม่?',
                                            g.gameNumber,
                                            g.blueTeamName,
                                            g.redTeamName,
                                            grp.name,
                                          ),
                                          confirmLabel: "ลบเกมนี้",
                                          onConfirm: () => {
                                            setConfirmState(null);
                                            onDeleteGame(g.id);
                                          },
                                        })
                                      }
                                      title={t(isGameLocked ? "ปลดล็อกเกมนี้ก่อนลบ" : "ลบเกมนี้")}
                                      aria-label={t("ลบเกมที่ {0}", g.gameNumber)}
                                      className="flex h-7 w-7 items-center justify-center border border-transparent bg-line text-muted transition-colors enabled:hover:bg-line-strong enabled:hover:text-red disabled:pointer-events-none disabled:opacity-35 lg:h-8 lg:w-8"
                                    >
                                      <Trash2 className="h-3.5 w-3.5 lg:h-4 lg:w-4" />
                                    </button>
                                  </div>
                                </div>

                                <DraftHeroPreview game={g} heroMap={heroMap} />
                                {editingNotesId === g.id && onUpdateGameMeta ? (
                                  <DraftGameNotesEditor
                                    notes={g.notes ?? ""}
                                    tags={g.tags ?? []}
                                    compact
                                    onCancel={() => setEditingNotesId(null)}
                                    onSave={(edit) => {
                                      onUpdateGameMeta(g.id, edit);
                                      setEditingNotesId(null);
                                    }}
                                  />
                                ) : ((g.tags?.length ?? 0) > 0 || g.notes) ? (
                                  <div className="flex min-w-0 flex-wrap items-center gap-1.5 bg-bg/50 px-2 py-1.5 text-[11px]">
                                    {(g.tags ?? []).map((tag) => (
                                      <span key={tag} className="border border-transparent bg-gold/15 px-1.5 py-0.5 font-display text-[10px] font-semibold text-gold">
                                        {tag}
                                      </span>
                                    ))}
                                    {g.notes && <span className="min-w-0 flex-1 break-words text-muted">{g.notes}</span>}
                                  </div>
                                ) : null}
                              </div>
                            );
                          })}
                        </div>}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          );
        })}
    </div>
  );
}
