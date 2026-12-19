import { CheckCircle2, PlusCircle, StickyNote, Trophy, X } from "lucide-react";
import { useId, useState } from "react";
import { useLanguage } from "../i18n/language";
import type { GameNotesEdit, TeamId } from "../types/draft";
import { normalizeGameNote, normalizeGameTags } from "../utils/gameNotes";
import { DraftGameNotesEditor } from "./DraftGameNotesEditor";
import { Modal } from "./Modal";
import { Button } from "./ui/Button";

type SaveDestination = "current" | "next" | "newMatch";

interface FinishGameModalProps {
  gameNumber: number;
  seriesName: string;
  blueTeamName: string;
  redTeamName: string;
  blueSideTeam: TeamId;
  blueWins: number;
  redWins: number;
  onSave: (winner: TeamId | undefined, destination: SaveDestination, meta?: GameNotesEdit) => boolean;
  onClose: () => void;
}

export function FinishGameModal({
  gameNumber,
  seriesName,
  blueTeamName,
  redTeamName,
  blueSideTeam,
  blueWins,
  redWins,
  onSave,
  onClose,
}: FinishGameModalProps) {
  const { t } = useLanguage();
  const titleId = useId();
  const [winner, setWinner] = useState<TeamId | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [notes, setNotes] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const sides = [
    { id: blueSideTeam, side: t("ฝั่งน้ำเงิน"), name: blueTeamName, wins: blueWins, blue: true },
    { id: blueSideTeam === "A" ? "B" : "A", side: t("ฝั่งแดง"), name: redTeamName, wins: redWins, blue: false },
  ] as const;

  const save = (destination: SaveDestination) => {
    const cleanNotes = normalizeGameNote(notes);
    const cleanTags = normalizeGameTags(tags);
    const meta: GameNotesEdit | undefined =
      cleanNotes !== null || cleanTags.length > 0
        ? { notes: cleanNotes, tags: cleanTags }
        : undefined;
    if (!onSave(winner ?? undefined, destination, meta)) setSaveFailed(true);
  };

  return (
    <Modal labelledBy={titleId} className="max-w-lg" onClose={onClose}>
      {(requestClose) => (
        <>
          <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-3 sm:px-5">
            <div className="flex min-w-0 items-center gap-2.5">
              <Trophy className="size-5 shrink-0 text-gold" aria-hidden="true" />
              <div className="min-w-0">
                <h2 id={titleId} className="font-display text-base font-bold text-ink">
                  {t("เลือกผู้ชนะเกมนี้")}
                </h2>
                <p className="truncate text-xs text-muted">{t("เกม {0}", gameNumber)} · {seriesName}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => requestClose()}
              aria-label={t("ปิดหน้าต่าง")}
              className="grid size-8 shrink-0 place-items-center text-muted transition-colors hover:bg-panel-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-gold"
            >
              <X className="size-4" aria-hidden="true" />
            </button>
          </header>

          <div className="grid gap-2.5 p-4 sm:gap-3 sm:p-5">
            <p className="text-xs text-muted">{t("ไม่บังคับ — ระบุผู้ชนะทีหลังในประวัติได้")}</p>
            <div className="grid grid-cols-2 gap-2 sm:gap-3">
              {sides.map(({ id, side, name, wins, blue }) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={winner === id}
                  onClick={() => { setWinner((prev) => (prev === id ? null : id)); setSaveFailed(false); }}
                  className={`grid min-w-0 gap-1.5 border px-3 py-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-gold ${
                    blue
                      ? "border-blue/35 bg-blue/5 text-blue hover:border-blue/70 aria-pressed:border-blue aria-pressed:bg-blue/20"
                      : "border-red/35 bg-red/5 text-red hover:border-red/70 aria-pressed:border-red aria-pressed:bg-red/20"
                  }`}
                >
                  <span className="flex min-w-0 items-center justify-between gap-1 text-xs font-bold">
                    {side}
                    <CheckCircle2 className={`size-4 shrink-0 ${winner === id ? "" : "invisible"}`} aria-hidden="true" />
                  </span>
                  <span className="truncate font-display text-base font-bold text-ink" title={name}>{name}</span>
                  <span className="text-xs text-muted">{t("ชนะแล้ว")} {wins} {t("เกม")}</span>
                </button>
              ))}
            </div>
            <div className="grid gap-2 pt-1">
              <button
                type="button"
                aria-expanded={notesOpen}
                onClick={() => setNotesOpen((v) => !v)}
                className="inline-flex min-h-8 w-fit items-center gap-1.5 border border-transparent bg-panel-2 px-2.5 font-display text-xs font-semibold text-muted transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-gold"
              >
                <StickyNote className="size-3.5 text-gold" aria-hidden="true" />
                <span>{notesOpen ? t("ซ่อนโน้ตและแท็ก") : t("เพิ่มโน้ตและแท็ก")}</span>
                {(tags.length > 0 || notes.trim()) && (
                  <span className="font-mono text-[10px] text-gold">
                    {tags.length > 0 ? tags.length : "•"}
                  </span>
                )}
              </button>
              {notesOpen && (
                <DraftGameNotesEditor
                  notes={notes}
                  tags={tags}
                  compact
                  onChange={(next) => {
                    setNotes(next.notes);
                    setTags(next.tags);
                  }}
                />
              )}
            </div>
          </div>

          <footer className="grid gap-2 border-t border-line bg-bg/60 px-4 py-3 sm:px-5">
            {saveFailed && <p role="alert" className="mb-1 text-xs text-warn">{t("บันทึกผลไม่สำเร็จ ลองอีกครั้ง")}</p>}
            <div className="flex gap-2">
              <Button
                variant="primary"
                onClick={() => save("current")}
                className="flex-1"
              >
                {t("บันทึกเกม {0}", gameNumber)}
              </Button>
              {gameNumber < 7 ? (
                <Button
                  variant="secondary"
                  onClick={() => save("next")}
                  className="flex-1"
                >
                  <span className="min-w-0">{t("บันทึก → เริ่มเกม {0}", gameNumber + 1)}</span>
                </Button>
              ) : (
                <Button
                  variant="secondary"
                  icon={PlusCircle}
                  onClick={() => save("newMatch")}
                  className="flex-1"
                >
                  <span className="min-w-0">{t("บันทึก → แมตช์ใหม่")}</span>
                </Button>
              )}
            </div>
            <Button
              size="sm"
              fullWidth
              className="min-h-10"
              onClick={() => requestClose()}
            >
              {t("ไว้ทีหลัง")}
            </Button>
          </footer>
        </>
      )}
    </Modal>
  );
}
