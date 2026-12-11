import { type FormEvent, useId, useState } from "react";
import { Pencil } from "lucide-react";
import { teamErrorMessage } from "../api/team";
import { useLanguage } from "../i18n/language";
import type { HistorySeriesEdit, SeriesTeamNames, TournamentRef } from "../types/draft";
import { findDuplicateTournament, normalizeHistoryName, normalizeTournament } from "../utils/draft";
import { Alert } from "./Alert";
import { Modal } from "./Modal";
import { StableButtonLabel } from "./StableButtonLabel";
import { TournamentField } from "./TournamentField";

const editLabels = {
  tournament: "แก้ชื่อทัวร์นาเมนต์",
  series: "แก้ไขแมตช์",
} as const;

export function RenameHistoryButton({ target, onClick, disabled }: {
  target: keyof typeof editLabels;
  onClick: () => void;
  disabled?: boolean;
}) {
  const { t } = useLanguage();
  const label = t(editLabels[target]);
  return (
    <button type="button" title={label} aria-label={label} disabled={disabled} onClick={onClick}
      className={`inline-flex h-8 shrink-0 items-center justify-center border border-line bg-bg text-muted hover:border-gold/50 hover:text-gold focus-visible:outline-2 focus-visible:outline-gold disabled:opacity-50 ${target === "series" ? "w-8 gap-1.5 text-xs font-semibold lg:w-auto lg:px-2" : "w-8"}`}>
      <Pencil className="size-3.5 shrink-0" aria-hidden="true" />
      {target === "series" && <span className="hidden lg:inline"><StableButtonLabel message="แก้ไข" /></span>}
    </button>
  );
}

export type HistoryNameEditor = {
  target: "tournament";
  currentName: string;
  onSave: (name: string) => void | Promise<void>;
} | {
  target: "series";
  current: SeriesTeamNames & { seriesTitle: string; gameName: string | null };
  tournament: TournamentRef | null;
  tournamentOptions: readonly TournamentRef[];
  onSave: (changes: HistorySeriesEdit) => void | Promise<void>;
};

const seriesFields = [
  { key: "seriesTitle", label: "ชื่อแมตช์" },
  { key: "teamAName", label: "ชื่อทีม A" },
  { key: "teamBName", label: "ชื่อทีม B" },
  { key: "gameName", label: "ชื่อเกมในแมตช์" },
] as const;
const tournamentFields = [{ key: "seriesTitle", label: "ชื่อทัวร์นาเมนต์" }] as const;

export function RenameHistoryItemDialog(props: HistoryNameEditor & { onClose: () => void }) {
  const { target, onClose } = props;
  const { t } = useLanguage();
  const titleId = useId();
  const initial = props.target === "series"
    ? props.current
    : { seriesTitle: props.currentName, teamAName: "", teamBName: "", gameName: "" };
  const [values, setValues] = useState({ ...initial, gameName: initial.gameName ?? "" });
  const [tournament, setTournament] = useState(props.target === "series" ? props.tournament : null);
  const [gameNameEdited, setGameNameEdited] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const title = values.seriesTitle.trim();
  const teamAName = normalizeHistoryName(values.teamAName);
  const teamBName = normalizeHistoryName(values.teamBName);
  const gameName = normalizeHistoryName(values.gameName);
  const titleChanged = title !== initial.seriesTitle.trim();
  const teamsChanged = teamAName !== initial.teamAName.trim() || teamBName !== initial.teamBName.trim();
  const gameNameChanged = gameNameEdited && (initial.gameName === null || (gameName ?? "") !== initial.gameName);
  const normalizedTournament = normalizeTournament(tournament);
  const duplicate = props.target === "series" && findDuplicateTournament(tournament, props.tournamentOptions);
  const tournamentChanged = props.target === "series" && normalizedTournament?.id !== props.tournament?.id;
  const valid = (!titleChanged || normalizeHistoryName(title) !== null)
    && (target === "tournament" || (teamAName !== null && teamBName !== null))
    && (!gameNameChanged || gameName !== null || !values.gameName.trim())
    && !duplicate && (tournament === null || normalizedTournament !== null);
  const changed = titleChanged || (target === "series" && (teamsChanged || gameNameChanged || tournamentChanged));
  const saveLabel = target === "series" ? "บันทึก" : "บันทึกชื่อ";

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !valid || !changed) return;
    setBusy(true);
    setError("");
    try {
      if (props.target === "tournament") {
        await props.onSave(title);
      } else {
        const changes: HistorySeriesEdit = {};
        if (titleChanged) changes.seriesTitle = title;
        if (teamsChanged && teamAName !== null && teamBName !== null) changes.teams = { teamAName, teamBName };
        if (gameNameChanged) changes.gameName = gameName;
        if (tournamentChanged) changes.tournament = normalizedTournament;
        await props.onSave(changes);
      }
      onClose();
    } catch (error) {
      setError(t(teamErrorMessage(error)));
      setBusy(false);
    }
  }

  return (
    <Modal labelledBy={titleId} className={target === "series" ? "max-w-md" : "max-w-sm"} dismissDisabled={busy} onClose={onClose}>
      {(requestClose) => (
        <form className="min-w-0" onSubmit={save} aria-busy={busy}>
          <header className="border-b border-line px-4 py-3 sm:px-5">
            <h2 id={titleId} className="font-display text-base font-bold text-ink">{t(editLabels[target])}</h2>
          </header>
          <div className="grid min-w-0 grid-cols-2 gap-3 px-4 py-4 sm:px-5">
            {(target === "series" ? seriesFields : tournamentFields).map(({ key, label }) => (
              <label key={key} className={`grid min-w-0 gap-1 text-xs text-muted ${key === "seriesTitle" || key === "gameName" ? "col-span-2" : ""}`}>
                {t(label)}
                <input
                  type="text"
                  className="min-h-10 w-full min-w-0 border border-line-strong bg-bg px-2.5 text-base text-ink focus-visible:outline-2 focus-visible:outline-gold sm:text-sm"
                  value={values[key]}
                  onChange={(event) => {
                    const value = event.target.value;
                    setValues((previous) => ({ ...previous, [key]: value }));
                    if (key === "gameName") setGameNameEdited(true);
                  }}
                  maxLength={64}
                  required={key !== "gameName"}
                  disabled={busy}
                />
              </label>
            ))}
            {props.target === "series" && (
              <>
                <p className="col-span-2 text-xs text-muted">{t("ใช้ชื่อนี้กับทุกเกมในแมตช์ เว้นว่างเพื่อแสดงแค่เลขเกม")}</p>
                <fieldset className="col-span-2 min-w-0" disabled={busy} inert={busy}>
                  <TournamentField options={props.tournamentOptions} value={tournament} onChange={setTournament} inlineOptions />
                </fieldset>
              </>
            )}
            {error && <Alert className="col-span-2">{error}</Alert>}
          </div>
          <footer className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)] gap-2 border-t border-line bg-bg/60 px-4 py-3 sm:flex sm:justify-end sm:px-5">
            <button type="button" className="min-h-10 min-w-0 border border-line-strong bg-panel px-3 text-sm font-semibold text-ink hover:bg-panel-2 focus-visible:outline-2 focus-visible:outline-gold" disabled={busy} onClick={() => requestClose()}>
              <StableButtonLabel message="ยกเลิก" />
            </button>
            <button type="submit" disabled={busy || !valid || !changed} className="min-h-10 min-w-0 border border-gold bg-gold px-3 text-sm font-bold text-bg hover:bg-gold/90 focus-visible:outline-2 focus-visible:outline-gold disabled:opacity-50">
              <StableButtonLabel message={busy ? "กำลังบันทึก…" : saveLabel} alternatives={["กำลังบันทึก…", saveLabel]} />
            </button>
          </footer>
        </form>
      )}
    </Modal>
  );
}
