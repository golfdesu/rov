import {
  Bin2 as Trash2,
  ChevronDown,
  CirclePlay as PlayCircle,
  FolderOpen,
  Layers,
  Share2,
  StickyNote,
  Trophy,
  Users as UsersRound,
} from "@keyline-icons/react/sharp";
import { useState } from "react";
import { formatMatchCount, useLanguage } from "../../i18n/language";
import type { Team, TeamGame } from "../../api/team";
import { teamErrorMessage } from "../../api/team";
import type { GameNotesEdit, Hero, HistorySeriesEdit, RecordedDraftGame, TournamentRef } from "../../types/draft";
import type { HistoryGroup, HistoryTournamentBucket } from "../../utils/historyGrouping";
import { DraftGameNotesEditor } from "../DraftGameNotesEditor";
import type { HistoryNameEditor } from "../RenameHistoryItemDialog";
import { RenameHistoryButton } from "../RenameHistoryItemDialog";
import { EmptyState } from "../ui/EmptyState";
import { DraftHeroPreview, ShareSeriesButton, TeamGlobalBanPreview } from "./DraftHistoryPreviews";

export type TeamHistoryGroup = HistoryGroup<TeamGame> & { visibleItems: TeamGame[] };

interface DraftHistoryTeamListProps {
  teamGames: TeamGame[] | null;
  teamError: string | null;
  displayedTeamGroups: readonly TeamHistoryGroup[];
  teamTournamentBuckets: readonly HistoryTournamentBucket<TeamHistoryGroup>[];
  isTournamentExpanded: (key: string, total: number) => boolean;
  setCollapsedTournaments: (updater: (prev: Record<string, boolean>) => Record<string, boolean>) => void;
  restrictedTeamTournaments: ReadonlySet<string>;
  editableTeamSeriesKeys: ReadonlySet<string>;
  teamBusy: boolean;
  setNameEdit: (editor: HistoryNameEditor | null) => void;
  saveTeamNames: (action: () => Promise<void>) => Promise<void>;
  onRenameTeamTournament: (gameId: number, name: string) => Promise<void>;
  onSaveSeriesEdit: (anchorId: number, edit: HistorySeriesEdit) => Promise<void>;
  onSaveTeamGameNotes?: (gameId: number, edit: GameNotesEdit) => Promise<void>;
  onDeleteTeamGame: (id: number) => void;
  openSeriesShare: (seriesTitle: string, tournament: TournamentRef | null, games: readonly RecordedDraftGame[], isTeamHistory: boolean) => void;
  openSeriesEditor: (seriesTitle: string, gameName: string | null, game: RecordedDraftGame, onSave: (edit: HistorySeriesEdit) => void | Promise<void>) => void;
  onLoadGame: (game: RecordedDraftGame, source: "personal" | "team") => void;
  requestClose: (afterClose?: () => void) => void;
  setConfirmState: (state: { title: string; message: string; confirmLabel: string; onConfirm: () => void } | null) => void;
  heroMap: Map<string, Hero>;
  team: Team | null;
  teamHistoryUsername?: string;
  openShareCard: (game: RecordedDraftGame, seriesLabel?: string, isTeamHistory?: boolean) => void;
  openReplay?: (game: RecordedDraftGame) => void;
}

export function DraftHistoryTeamList({
  teamGames,
  teamError,
  displayedTeamGroups,
  teamTournamentBuckets,
  isTournamentExpanded,
  setCollapsedTournaments,
  restrictedTeamTournaments,
  editableTeamSeriesKeys,
  teamBusy,
  setNameEdit,
  saveTeamNames,
  onRenameTeamTournament,
  onSaveSeriesEdit,
  onSaveTeamGameNotes,
  onDeleteTeamGame,
  openSeriesShare,
  openSeriesEditor,
  onLoadGame,
  requestClose,
  setConfirmState,
  heroMap,
  team,
  teamHistoryUsername,
  openShareCard,
  openReplay,
}: DraftHistoryTeamListProps) {
  const { t } = useLanguage();
  const [editingNotesId, setEditingNotesId] = useState<number | null>(null);
  const [savingNotes, setSavingNotes] = useState(false);
  const [notesError, setNotesError] = useState<string | null>(null);

  return (
    <div className="min-h-[240px] p-3 sm:min-h-0 sm:flex-1 sm:overflow-y-auto sm:p-4">
      {teamGames === null && !teamError && <p role="status">{t("กำลังโหลด…")}</p>}
      {teamGames?.length === 0 && (
        <EmptyState variant="dashed" className="px-4 py-8">
          <UsersRound className="size-5 text-muted" aria-hidden="true" />
          <p className="text-sm font-semibold text-ink">{t("ยังไม่มีเกมในประวัติทีม")}</p>
          <p className="text-xs text-muted">{t("บันทึกกระดานปัจจุบัน หรือคัดลอกแมตช์จากประวัติส่วนตัว")}</p>
        </EmptyState>
      )}
      {teamGames && teamGames.length > 0 && displayedTeamGroups.length === 0 && (
        <EmptyState variant="dashed" className="p-4">{t("ไม่พบเกมตามตัวกรอง")}</EmptyState>
      )}
      <div className="space-y-3.5">
        {teamTournamentBuckets.map((bucket) => {
          const tKey = `team:${bucket.id || "__none"}`;
          const tExpanded = isTournamentExpanded(tKey, teamTournamentBuckets.length);
          const isNamed = bucket.tournament !== null;
          return (
            <section
              key={tKey}
              className={isNamed
                ? "border border-gold/35 border-l-2 border-l-gold bg-panel/40"
                : "border border-line bg-panel/25"}
            >
              <div className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2 ${isNamed ? "border-b border-gold/25 bg-gradient-to-r from-gold/12 via-gold/5 to-transparent" : "border-b border-line bg-panel-2/40"}`}>
                <h3 className="m-0 flex min-w-0 flex-1">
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
                    <span className={`min-w-0 truncate font-display text-xs font-extrabold tracking-wide sm:text-sm ${isNamed ? "text-gold" : "text-muted"}`}>
                      {bucket.tournament?.name ?? t("ไม่มีทัวร์นาเมนต์")}
                    </span>
                    <span className="shrink-0 border border-transparent bg-line/80 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-ink sm:px-2">
                      <span className="sm:hidden">{bucket.groups.length}s·{bucket.gameCount}g</span>
                      <span className="hidden sm:inline">{t("{0} · {1} เกม", formatMatchCount(t, bucket.groups.length), bucket.gameCount)}</span>
                    </span>
                  </button>
                </h3>
                <div className="flex shrink-0 items-center gap-1">
                  {bucket.tournament && !restrictedTeamTournaments.has(bucket.tournament.id) && (
                    <RenameHistoryButton target="tournament" disabled={teamBusy}
                      onClick={() => {
                        const tournament = bucket.tournament;
                        if (!tournament) return;
                        const firstGame = bucket.groups[0]?.items[0];
                        if (!firstGame) return;
                        setNameEdit({
                          target: "tournament",
                          currentName: tournament.name,
                          onSave: (name) => saveTeamNames(() => onRenameTeamTournament(firstGame.id, name)),
                        });
                      }} />
                  )}
                </div>
              </div>
              {tExpanded && (
                <div className="space-y-2.5 p-2.5 sm:p-3">
                  {bucket.groups.map((group) => (
                    <section key={group.key} className="space-y-2 border border-line bg-panel/70 p-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0 break-words">
                          <h4 className="font-display text-sm font-bold text-ink">{group.name}</h4>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <ShareSeriesButton onClick={() => openSeriesShare(group.name, group.tournament, group.items.map(({ game }) => game), true)} />
                          {editableTeamSeriesKeys.has(group.key) && (
                            <RenameHistoryButton target="series" disabled={teamBusy}
                              onClick={() => {
                                const anchor = group.items[0];
                                openSeriesEditor(group.name, group.commonGameName, anchor.game, (edit) =>
                                  saveTeamNames(() => onSaveSeriesEdit(anchor.id, edit)));
                              }} />
                          )}
                        </div>
                      </div>
                      <ul className="space-y-2">
                        {group.visibleItems.map(({ id, game, author }) => (
                          <li key={id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border border-line bg-panel p-2.5 text-sm">
                            <div className="flex min-w-0 flex-1 basis-40 items-center gap-2.5 break-words">
                              <span className="shrink-0 border border-transparent bg-blue/10 px-2 py-1 font-mono text-xs font-bold text-blue">G{game.gameNumber}</span>
                              <div className="min-w-0">
                                {game.gameName && <p className="font-semibold break-words text-ink">{game.gameName}</p>}
                                <p className="text-xs text-muted">{game.blueTeamName} vs {game.redTeamName} · {author ? `@${author}` : t("ไม่ทราบผู้บันทึก")}</p>
                              </div>
                            </div>
                            <div className="ml-auto flex shrink-0 gap-1.5">
                              {onSaveTeamGameNotes && (team?.is_owner || author === teamHistoryUsername) && (
                                <button
                                  type="button"
                                  disabled={teamBusy}
                                  aria-expanded={editingNotesId === id}
                                  title={t("โน้ตและแท็ก")}
                                  aria-label={t("โน้ตเกมที่ {0}", game.gameNumber)}
                                  className={`inline-flex min-h-8 items-center gap-1 border border-transparent px-2 font-display text-xs font-bold focus-visible:outline-2 focus-visible:outline-gold disabled:opacity-50 ${
                                    editingNotesId === id || game.notes || (game.tags?.length ?? 0) > 0
                                      ? "bg-gold/15 text-gold hover:bg-gold/25"
                                      : "bg-line text-muted hover:bg-line-strong hover:text-gold"
                                  }`}
                                  onClick={() => {
                                    setNotesError(null);
                                    setEditingNotesId((prev) => (prev === id ? null : id));
                                  }}
                                >
                                  <StickyNote className="size-3.5" aria-hidden="true" />
                                </button>
                              )}
                              {openReplay && (
                                <button type="button" title={t("รีวิวดราฟต์ย้อนหลัง")} className="inline-flex min-h-8 items-center gap-1.5 border border-transparent bg-line px-2 font-display text-xs font-bold text-ink hover:bg-line-strong hover:text-gold focus-visible:outline-2 focus-visible:outline-gold" onClick={() => openReplay(game)}>
                                  <PlayCircle className="size-3.5" aria-hidden="true" />
                                  {t("รีวิว")}
                                </button>
                              )}
                              <button type="button" title={t("แชร์รูปการ์ดดราฟต์")} className="inline-flex min-h-8 items-center gap-1.5 border border-transparent bg-line px-2 font-display text-xs font-bold text-ink hover:bg-line-strong hover:text-gold focus-visible:outline-2 focus-visible:outline-gold" onClick={() => openShareCard(game, group.name, true)}>
                                <Share2 className="size-3.5" aria-hidden="true" />
                                {t("แชร์รูป")}
                              </button>
                              <button type="button" className="inline-flex min-h-8 items-center gap-1.5 border border-transparent bg-gold/10 px-2 font-display text-xs font-bold text-gold hover:bg-gold/20 focus-visible:outline-2 focus-visible:outline-gold" onClick={() => {
                                onLoadGame(game, "team");
                                requestClose();
                              }}>
                                <FolderOpen className="size-3.5" aria-hidden="true" />
                                {t("เปิดเกม")}
                              </button>
                              {(team?.is_owner || author === teamHistoryUsername) && (
                                <button type="button" disabled={teamBusy} className="inline-flex min-h-8 items-center gap-1.5 border border-transparent bg-line px-2 font-display text-xs text-muted enabled:hover:bg-line-strong enabled:hover:text-red focus-visible:outline-2 focus-visible:outline-gold disabled:opacity-50" onClick={() => setConfirmState({
                                  title: t("ลบเกมนี้"),
                                  message: t("ลบเกมออกจากประวัติทีมใช่ไหม"),
                                  confirmLabel: "ลบเกมนี้",
                                  onConfirm: () => {
                                    setConfirmState(null);
                                    onDeleteTeamGame(id);
                                  },
                                })}>
                                  <Trash2 className="size-3.5" aria-hidden="true" />
                                  {t("ลบเกมนี้")}
                                </button>
                              )}
                            </div>
                            <div className="min-w-0 basis-full space-y-1.5">
                              <DraftHeroPreview game={game} heroMap={heroMap} />
                              <TeamGlobalBanPreview game={game} heroMap={heroMap} />
                              {editingNotesId === id && onSaveTeamGameNotes ? (
                                <DraftGameNotesEditor
                                  notes={game.notes ?? ""}
                                  tags={game.tags ?? []}
                                  compact
                                  saving={savingNotes}
                                  error={notesError ? t(notesError) : null}
                                  onCancel={() => {
                                    setNotesError(null);
                                    setEditingNotesId(null);
                                  }}
                                  onSave={async (edit) => {
                                    setSavingNotes(true);
                                    setNotesError(null);
                                    try {
                                      await onSaveTeamGameNotes(id, edit);
                                      setEditingNotesId(null);
                                    } catch (err) {
                                      setNotesError(teamErrorMessage(err));
                                    } finally {
                                      setSavingNotes(false);
                                    }
                                  }}
                                />
                              ) : ((game.tags?.length ?? 0) > 0 || game.notes) ? (
                                <div className="flex min-w-0 flex-wrap items-center gap-1.5 bg-bg/50 px-2 py-1.5 text-[11px]">
                                  {(game.tags ?? []).map((tag) => (
                                    <span key={tag} className="border border-transparent bg-gold/15 px-1.5 py-0.5 font-display text-[10px] font-semibold text-gold">
                                      {tag}
                                    </span>
                                  ))}
                                  {game.notes && <span className="min-w-0 flex-1 break-words text-muted">{game.notes}</span>}
                                </div>
                              ) : null}
                            </div>
                          </li>
                        ))}
                      </ul>
                    </section>
                  ))}
                </div>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}
