import { type FormEvent, useId, useMemo, useState } from "react";
import { teamErrorMessage } from "../api/team";
import { formatMatchCount, useLanguage } from "../i18n/language";
import type { TournamentRef } from "../types/draft";
import { createDraftGroupId, findDuplicateTournament, normalizeTournament } from "../utils/draft";
import { Alert } from "./Alert";
import { Modal } from "./Modal";
import { StableButtonLabel } from "./StableButtonLabel";
import { TournamentField } from "./TournamentField";

interface SeriesChoice {
  key: string;
  name: string;
  count: number;
  latestTimestamp: string;
  tournament: TournamentRef | null;
}

export function CreateTournamentDialog({ series, tournaments, onCreate, onClose }: {
  series: readonly SeriesChoice[];
  tournaments: readonly TournamentRef[];
  onCreate: (keys: ReadonlySet<string>, tournament: TournamentRef) => void | Promise<void>;
  onClose: () => void;
}) {
  const { t } = useLanguage();
  const titleId = useId();
  const selectionId = useId();
  const [value, setValue] = useState<TournamentRef | null>(() => ({ id: createDraftGroupId(), name: "" }));
  const [query, setQuery] = useState("");
  const [checked, setChecked] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const existingTournament = tournaments.find(({ id }) => id === value?.id);
  const duplicate = findDuplicateTournament(value, tournaments);
  const tournament = duplicate ? null : existingTournament ?? normalizeTournament(value);
  const targetId = existingTournament?.id;
  const selected = useMemo(
    () => series.filter((item) => checked.has(item.key) && (!targetId || item.tournament?.id !== targetId)),
    [series, checked, targetId],
  );
  const selectedGames = useMemo(
    () => selected.reduce((count, entry) => count + entry.count, 0),
    [selected],
  );
  const search = query.trim().toLowerCase();
  const visibleSeries = useMemo(
    () =>
      search
        ? series.filter(
            (item) =>
              item.name.toLowerCase().includes(search) || item.tournament?.name.toLowerCase().includes(search),
          )
        : series,
    [series, search],
  );
  const visibleSelectableKeys = visibleSeries
    .filter((item) => !targetId || item.tournament?.id !== targetId)
    .map(({ key }) => key);
  const allVisibleSelected = visibleSelectableKeys.length > 0 && visibleSelectableKeys.every((key) => checked.has(key));

  function toggleVisibleSelection() {
    setChecked((previous) => {
      const next = new Set(previous);
      for (const key of visibleSelectableKeys) {
        if (allVisibleSelected) next.delete(key);
        else next.add(key);
      }
      return next;
    });
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!tournament || selected.length === 0 || busy) return;
    setBusy(true);
    setError("");
    try {
      await onCreate(new Set(selected.map(({ key }) => key)), tournament);
      onClose();
    } catch (error) {
      setError(t(teamErrorMessage(error)));
      setBusy(false);
    }
  }

  return (
    <Modal labelledBy={titleId} className="max-w-md overflow-hidden" dismissDisabled={busy} onClose={onClose}>
      {(requestClose) => (
        <form className="flex min-h-0 flex-col" onSubmit={submit} aria-busy={busy}>
          <div className="min-w-0 shrink-0 space-y-3 border-b border-line p-4">
            <h2 id={titleId} className="font-display text-base font-bold text-ink">
              {t(tournaments.length ? "จัดแมตช์เข้าทัวร์นาเมนต์" : "สร้างทัวร์นาเมนต์")}
            </h2>
            <fieldset className="min-w-0" disabled={busy}>
              <TournamentField options={tournaments} value={value} requireTournament onChange={(next) => {
                setValue(next);
                setError("");
              }} />
            </fieldset>
            {series.length > 6 && (
              <input
                type="search"
                aria-label={t("ค้นหาแมตช์")}
                placeholder={t("ค้นหาแมตช์")}
                className="min-h-9 w-full min-w-0 border border-line-strong bg-bg px-2.5 text-base text-ink focus-visible:outline-2 focus-visible:outline-gold sm:text-sm"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                disabled={busy}
              />
            )}
          </div>
          <div className="flex min-w-0 shrink-0 items-center justify-between gap-2 border-b border-line px-4 py-2">
            <span id={selectionId} className="min-w-0 font-display text-xs font-semibold text-muted">
              {t("เลือกแมตช์ที่จะเข้าทัวร์นาเมนต์")}
            </span>
            <button
              type="button"
              disabled={busy || visibleSelectableKeys.length === 0}
              onClick={toggleVisibleSelection}
              className="min-h-8 shrink-0 border border-line-strong bg-panel px-2 font-display text-xs font-bold text-ink hover:border-gold/50 hover:text-gold focus-visible:outline-2 focus-visible:outline-gold disabled:opacity-45"
            >
              <StableButtonLabel message={allVisibleSelected ? "ล้างการเลือก" : "เพิ่มทั้งหมด"} alternatives={["ล้างการเลือก", "เพิ่มทั้งหมด"]} />
            </button>
          </div>
          <div className="min-h-0 overflow-y-auto px-4 py-3">
            <fieldset aria-labelledby={selectionId} className="min-w-0 space-y-1.5" disabled={busy}>
              {visibleSeries.map((item) => {
                const alreadyAssigned = targetId !== undefined && item.tournament?.id === targetId;
                return (
                  <label key={item.key} className={`flex min-h-10 min-w-0 items-center gap-2 border border-line px-2.5 py-1.5 has-checked:border-gold/50 has-checked:bg-gold/10 ${alreadyAssigned ? "opacity-75" : "cursor-pointer"}`}>
                    <input
                      type="checkbox"
                      checked={!alreadyAssigned && checked.has(item.key)}
                      disabled={alreadyAssigned}
                      className="size-4 shrink-0 accent-gold focus-visible:outline-2 focus-visible:outline-gold"
                      onChange={(event) => {
                        const checkedNow = event.target.checked;
                        setChecked((previous) => {
                          const next = new Set(previous);
                          if (checkedNow) next.add(item.key);
                          else next.delete(item.key);
                          return next;
                        });
                      }}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block break-words text-sm font-semibold text-ink">{item.name}</span>
                      {(item.tournament || item.latestTimestamp) && (
                        <span className="block break-words text-xs text-muted">
                          {[item.tournament?.name, item.latestTimestamp].filter(Boolean).join(" · ")}
                        </span>
                      )}
                    </span>
                    <span className="shrink-0 text-right text-xs text-muted">
                      {t("{0} เกม", item.count)}
                      {alreadyAssigned && <span className="block">{t("อยู่ในทัวร์นี้แล้ว")}</span>}
                    </span>
                  </label>
                );
              })}
              {visibleSeries.length === 0 && <p className="text-sm text-muted">{t("ไม่พบเกมตามตัวกรอง")}</p>}
            </fieldset>
          </div>
          <div className="shrink-0 space-y-2 border-t border-line px-4 py-3">
            <p className="text-xs text-muted" aria-live="polite">{t("เลือกแล้ว {0} ({1} เกม)", formatMatchCount(t, selected.length), selectedGames)}</p>
            {selected.some((item) => item.tournament) && (
              <p className="text-xs text-gold">{t("แมตช์ที่มีทัวร์อยู่แล้วจะย้ายเข้าทัวร์นาเมนต์ที่เลือก")}</p>
            )}
            {error && <Alert>{error}</Alert>}
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className="min-h-9 clip-chamfer-sm border border-line-strong bg-panel px-4 text-sm font-semibold text-muted transition-colors hover:border-ink/40 hover:text-ink focus-visible:outline-2 focus-visible:outline-gold" disabled={busy} onClick={() => requestClose()}>
                <StableButtonLabel message="ยกเลิก" />
              </button>
              <button type="submit" disabled={busy || !tournament || selected.length === 0} className="min-h-9 clip-chamfer-sm border border-gold bg-gold px-3 text-sm font-bold text-bg disabled:opacity-50">
                <StableButtonLabel
                  message={busy ? "กำลังบันทึก…" : existingTournament ? "เพิ่มเข้าทัวร์นาเมนต์" : "สร้างทัวร์นาเมนต์"}
                  alternatives={["กำลังบันทึก…", "สร้างทัวร์นาเมนต์", "เพิ่มเข้าทัวร์นาเมนต์"]}
                />
              </button>
            </div>
          </div>
        </form>
      )}
    </Modal>
  );
}
