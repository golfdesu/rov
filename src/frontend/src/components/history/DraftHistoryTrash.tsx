import { Lock, Trash2, X } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import { ApiError, getJson, putJson } from "../../api/client";
import type { components } from "../../api/generated";
import { useLanguage } from "../../i18n/language";
import type { DraftSessionPayload, Hero } from "../../types/draft";
import { handleSpaLinkClick } from "../../utils/navigation";
import { HeroPortrait } from "../HeroPortrait";
import { Modal } from "../Modal";
import { StableButtonLabel } from "../StableButtonLabel";

type DeletedGame = components["schemas"]["DeletedGame"];
type RestoreResult = Omit<components["schemas"]["RestoreGamesResponse"], "session"> & {
  session?: DraftSessionPayload | null;
};

const TRASH_PATH = "/draft/session/trash";
const DAY_MS = 86_400_000;
/** A game deleted just before opening the trash is listed once its save has reached the server. */
const LATE_SAVE_MS = 2000;

function restoreError(error: unknown) {
  const detail = error instanceof ApiError ? error.detail : null;
  if (detail === "history_full") return "ประวัติเต็มแล้ว ลบเกมอื่นก่อนกู้คืน";
  if (detail === "pass_required") return "กู้คืนเกมที่ลบได้เมื่อมีแพ็ก Pro, Duo หรือ Business";
  return "กู้คืนไม่สำเร็จ ลองอีกครั้ง";
}

interface DraftHistoryTrashProps {
  scope: "personal" | "team";
  heroMap: Map<string, Hero>;
  onRestored: (restoredIds: string[], session: DraftSessionPayload | null) => void;
  onClose: () => void;
}

/** Games deleted in the last 30 days. The server decides which of them this account may restore. */
export function DraftHistoryTrash({ scope, heroMap, onRestored, onClose }: DraftHistoryTrashProps) {
  const { language, t } = useLanguage();
  const titleId = useId();
  const [openedAt] = useState(() => Date.now());
  const [games, setGames] = useState<DeletedGame[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<number>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; failed: boolean } | null>(null);
  const [revision, setRevision] = useState(0);
  const dates = new Intl.DateTimeFormat(language === "th" ? "th-TH" : "en-GB", {
    dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Bangkok",
  });

  useEffect(() => {
    const ctrl = new AbortController();
    const load = () => getJson<DeletedGame[]>(`${TRASH_PATH}?scope=${scope}`, ctrl.signal).then(
      (items) => {
        setGames(items);
        setLoadFailed(false);
      },
      () => {
        if (!ctrl.signal.aborted) setLoadFailed(true);
      },
    );
    void load();
    const timer = window.setTimeout(() => void load(), LATE_SAVE_MS);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [scope, revision]);

  const ready = games?.filter((game) => game.status === "ready") ?? [];
  const chosen = ready.filter((game) => selected.has(game.id)).map((game) => game.id);
  const allChosen = ready.length > 0 && chosen.length === ready.length;

  async function restore(ids: number[]) {
    setBusy(true);
    setNotice(null);
    try {
      const result = await putJson<RestoreResult>(TRASH_PATH, { scope, ids });
      onRestored(result.restored, result.session ?? null);
      const done = t("กู้คืนแล้ว {0} เกม", result.restored.length);
      setNotice({
        text: result.skipped ? `${done} · ${t("ข้าม {0} เกมที่มีเลขเกมซ้ำหรือกู้ไปแล้ว", result.skipped)}` : done,
        failed: false,
      });
      setSelected(new Set());
    } catch (error) {
      setNotice({ text: t(restoreError(error)), failed: true });
    } finally {
      setBusy(false);
      setRevision((value) => value + 1);
    }
  }

  function toggle(id: number) {
    setSelected((previous) => {
      const next = new Set(previous);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  return createPortal(
    <Modal labelledBy={titleId} className="max-w-lg overflow-hidden" onClose={onClose}>
      {(requestClose) => (
        <>
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-4 py-3">
            <div className="flex min-w-0 items-center gap-2">
              <Trash2 className="size-4 shrink-0 text-gold" aria-hidden="true" />
              <h3 id={titleId} className="min-w-0 font-display text-sm font-bold text-ink">
                {t(scope === "team" ? "ถังขยะของทีม" : "ถังขยะ")}
              </h3>
            </div>
            <button
              type="button"
              onClick={() => requestClose()}
              aria-label={t("ปิด")}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center text-dim hover:bg-panel-2 hover:text-ink"
            >
              <X size={18} />
            </button>
          </div>

          <p className="shrink-0 border-b border-line bg-panel-2/60 px-4 py-2 text-xs text-muted">
            {t("เกมที่ลบจะอยู่ที่นี่ 30 วัน แล้วถูกลบถาวร")}
          </p>
          {games?.some((game) => game.status === "pass_required") && (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-transparent bg-gold/10 px-4 py-2">
              <p className="min-w-0 flex-1 basis-48 text-xs text-ink">{t("กู้คืนเกมที่ลบได้เมื่อมีแพ็ก Pro, Duo หรือ Business")}</p>
              <a
                href="/plans"
                onClick={(event) => handleSpaLinkClick(event, "/plans")}
                className="inline-flex min-h-8 items-center border border-gold bg-gold px-3 font-display text-xs font-bold text-bg hover:bg-gold/90 glow-gold"
              >
                <StableButtonLabel message="ดูแพ็ก" />
              </a>
            </div>
          )}
          {notice && (
            <p role={notice.failed ? "alert" : "status"} className={`shrink-0 border-b border-line px-4 py-2 text-xs font-semibold ${notice.failed ? "text-red" : "text-good"}`}>
              {notice.text}
            </p>
          )}

          <ul className="max-h-[52vh] min-h-32 flex-1 space-y-1.5 overflow-y-auto p-3" aria-busy={games === null && !loadFailed}>
            {games === null || games.length === 0 ? (
              <li className="py-8 text-center text-xs text-muted">
                {t(loadFailed ? "โหลดข้อมูลไม่สำเร็จ" : games === null ? "กำลังโหลด…" : "ไม่มีเกมในถังขยะ")}
              </li>
            ) : games.map((game) => {
              const label = `${game.series} · GAME ${game.game_number}`;
              // The server clock can be slightly ahead of this device.
              const daysLeft = Math.min(30, Math.max(1, Math.ceil((game.expires_at - openedAt) / DAY_MS)));
              return (
                <li key={game.id} className={`border px-3 py-2 ${selected.has(game.id) ? "border-gold bg-gold/10" : "border-line bg-bg/60"}`}>
                  <div className="flex items-start gap-2.5">
                    {ready.length > 1 && game.status === "ready" && (
                      <input
                        type="checkbox"
                        checked={selected.has(game.id)}
                        disabled={busy}
                        onChange={() => toggle(game.id)}
                        aria-label={t("เลือก {0}", label)}
                        className="mt-0.5 size-5 shrink-0 accent-gold"
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="font-display text-xs font-bold wrap-anywhere text-ink sm:text-sm">{label}</p>
                      <p className="mt-0.5 text-[11px] text-muted">
                        {t("ลบเมื่อ {0} · เหลือ {1} วัน", dates.format(new Date(game.deleted_at)), daysLeft)}
                      </p>
                      {game.lost && <p className="mt-0.5 text-[11px] font-semibold text-warn">{t("เกมนี้หายไปโดยไม่ได้กดลบ กู้คืนได้ฟรี")}</p>}
                      {game.status === "number_taken" && (
                        <p className="mt-0.5 text-[11px] text-warn">{t("มีเกมที่ {0} ในแมตช์นี้แล้ว ลบเกมนั้นก่อนกู้คืน", game.game_number)}</p>
                      )}
                    </div>
                    {game.status === "pass_required" ? (
                      <Lock className="mt-1 size-4 shrink-0 text-dim" role="img" aria-label={t("ต้องมีแพ็ก")} />
                    ) : game.status === "ready" && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void restore([game.id])}
                        aria-label={t("กู้คืน {0}", label)}
                        className="min-h-8 shrink-0 border border-transparent bg-gold/10 px-2.5 font-display text-xs font-bold text-gold enabled:hover:bg-gold/25 disabled:opacity-50"
                      >
                        <StableButtonLabel message="กู้คืน" />
                      </button>
                    )}
                  </div>
                  <div className="mt-1.5 grid gap-1 sm:grid-cols-2">
                    {[
                      { side: "blue", team: game.blue_team, picks: game.blue_picks },
                      { side: "red", team: game.red_team, picks: game.red_picks },
                    ].map(({ side, team, picks }) => (
                      <div key={side} className="flex min-w-0 items-center gap-1">
                        <span className={`min-w-0 flex-1 truncate text-[11px] font-semibold ${side === "blue" ? "text-blue" : "text-red"}`}>{team}</span>
                        {picks.map((hero) => (
                          <span key={hero} className="size-6 shrink-0 overflow-hidden border border-line bg-panel">
                            <HeroPortrait name={hero} hero={heroMap.get(hero)} />
                          </span>
                        ))}
                      </div>
                    ))}
                  </div>
                </li>
              );
            })}
          </ul>

          {ready.length > 1 && (
            <div className="flex shrink-0 items-center justify-between gap-2 border-t border-line bg-bg px-4 py-2.5">
              <button
                type="button"
                disabled={busy}
                onClick={() => setSelected(new Set(allChosen ? [] : ready.map((game) => game.id)))}
                className="min-h-8 border border-transparent bg-line px-3 font-display text-xs font-semibold text-muted hover:text-ink"
              >
                <StableButtonLabel message={allChosen ? "ล้างการเลือก" : "เลือกทั้งหมด"} alternatives={["ล้างการเลือก", "เลือกทั้งหมด"]} />
              </button>
              <button
                type="button"
                disabled={busy || chosen.length === 0}
                onClick={() => void restore(chosen)}
                className="min-h-8 border border-gold bg-gold px-3.5 font-display text-xs font-bold text-bg hover:bg-gold/90 disabled:opacity-40 glow-gold"
              >
                {t("กู้คืนที่เลือก ({0})", chosen.length)}
              </button>
            </div>
          )}
        </>
      )}
    </Modal>,
    document.body,
  );
}
