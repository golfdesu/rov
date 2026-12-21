import { SearchField } from "../ui/SearchField";
import { BANGKOK_TIME_ZONE } from "../../utils/bangkokTime";
import { TABLE_HEAD_CLASS } from "../ui/tableStyles";
import { useEffect, useState } from "react";
import { getJson } from "../../api/client";
import type { components } from "../../api/generated";
import { useLanguage } from "../../i18n/language";

type HistoryEvents = components["schemas"]["HistoryEventsResponse"];
type HistoryEvent = components["schemas"]["HistoryEvent"];

const CAUSE: Record<string, string> = {
  "removed:delete_game": "ลบเกมเดียว",
  "removed:delete_series": "ลบทั้งแมตช์",
  "removed:clear_all": "ล้างประวัติทั้งหมด",
  "removed:unknown": "หายโดยไม่ทราบสาเหตุ",
  "removed:old_client": "หายจากหน้าเว็บเวอร์ชันเก่า",
  "added:save": "เพิ่มเกม",
  "added:copy": "คัดลอกเข้าประวัติทีม",
  "edited:save": "แก้ไขเกม",
  "replaced:save": "บันทึกทับเกมเดิม",
  "restored:support": "ผู้ดูแลกู้คืนให้",
  "restored:user": "ผู้ใช้กู้คืนเอง",
  "rejected:newer_version": "ไม่รับบันทึก: มีเวอร์ชันใหม่กว่า",
  "rejected:history_full": "ไม่รับบันทึก: ประวัติเต็ม",
};

/** Shows who lost, deleted or restored saved games, so a lost game can be told from a deleted one. */
export function AdminHistoryLog() {
  const { language, t } = useLanguage();
  const [data, setData] = useState<HistoryEvents | null>(null);
  const [failed, setFailed] = useState(false);
  const [username, setUsername] = useState("");
  const [onlyUnknown, setOnlyUnknown] = useState(false);
  const dates = new Intl.DateTimeFormat(language === "th" ? "th-TH" : "en-GB", {
    dateStyle: "short", timeStyle: "medium", timeZone: BANGKOK_TIME_ZONE,
  });

  useEffect(() => {
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      const query = new URLSearchParams({ only_unknown: String(onlyUnknown) });
      if (username.trim()) query.set("username", username.trim());
      getJson<HistoryEvents>(`/admin/history-events?${query}`, ctrl.signal).then(
        (events) => {
          setData(events);
          setFailed(false);
        },
        () => {
          if (!ctrl.signal.aborted) setFailed(true);
        },
      );
    }, 300);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [username, onlyUnknown]);

  const names = (event: HistoryEvent) => {
    const shown = event.games.slice(0, 5).map((game) => game.label).join(", ");
    return event.game_count > 5 ? t("{0} และอีก {1} เกม", shown, event.game_count - 5) : shown;
  };

  return (
    <section className="flex min-w-0 flex-col gap-3 clip-chamfer surface-card border border-line/60 bg-panel p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-brand tracking-wide text-[15px] font-bold text-ink">{t("ประวัติการเปลี่ยนแปลงเกม")}</h2>
        <p className={`text-sm ${data?.unknown_7d ? "font-bold text-red" : "text-muted"}`}>
          {t("หายโดยไม่ทราบสาเหตุใน 7 วัน: {0} ครั้ง", data?.unknown_7d ?? 0)}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-ink">
        <SearchField
          value={username}
          maxLength={40}
          onChange={setUsername}
          placeholder={t("ชื่อบัญชี")}
          ariaLabel={t("ชื่อบัญชี")}
          className="min-h-10 max-w-full"
          inputClassName="font-display"
        />
        <label className="flex min-h-10 items-center gap-2 font-display">
          <input className="clip-chamfer-sm" type="checkbox" checked={onlyUnknown} onChange={(event) => setOnlyUnknown(event.target.checked)} />
          {t("เฉพาะที่ไม่ทราบสาเหตุ")}
        </label>
      </div>
      {failed && <p role="alert" className="text-sm text-red">{t("โหลดข้อมูลไม่สำเร็จ")}</p>}
      <div className="max-h-96 min-w-0 overflow-auto">
        <table className="w-full border-collapse text-left text-xs sm:text-sm">
          <thead>
            <tr className={`${TABLE_HEAD_CLASS} whitespace-nowrap`}>
              <th className="px-3 py-2">{t("เวลา")}</th>
              <th className="px-3 py-2">{t("บัญชี")}</th>
              <th className="px-3 py-2">{t("เหตุการณ์")}</th>
              <th className="px-3 py-2 text-right">{t("จำนวนเกม")}</th>
              <th className="px-3 py-2">{t("รายชื่อเกม")}</th>
              <th className="px-3 py-2">{t("อุปกรณ์")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line/50">
            {data?.items.map((event) => (
              <tr key={event.id} className={event.cause === "unknown" ? "bg-red/10" : undefined}>
                <td className="px-3 py-2 whitespace-nowrap font-mono tabular-nums text-muted">{dates.format(new Date(event.created_at))}</td>
                <td className="px-3 py-2 text-ink">
                  @{event.username}
                  {event.scope === "team" && <span className="block text-xs text-dim">{t("ทีม")}{event.actor ? ` · @${event.actor}` : ""}</span>}
                </td>
                <td className={`px-3 py-2 ${event.cause === "unknown" ? "font-bold text-red" : "text-ink"}`}>
                  {t(CAUSE[`${event.action}:${event.cause}`] ?? event.action)}
                </td>
                <td className="px-3 py-2 text-right whitespace-nowrap font-mono tabular-nums text-ink">
                  {event.games_before ?? "-"} → {event.games_after ?? "-"}
                </td>
                <td className="min-w-48 px-3 py-2 wrap-anywhere text-muted">{names(event)}</td>
                <td className="px-3 py-2 text-xs text-dim">
                  {event.device ? t(event.device === "mobile" ? "มือถือ" : "คอมพิวเตอร์") : "-"}
                  <span className="block font-mono tabular-nums">{event.client_build ?? "-"}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {data?.items.length === 0 && <p className="px-3 py-4 text-sm text-muted">{t("ยังไม่มีรายการ")}</p>}
      </div>
    </section>
  );
}
