import type { AdminStatsResponse, AdminUsersResponse } from "../../types/auth";
import { TABLE_HEAD_CLASS } from "../ui/tableStyles";

interface AdminFooterPanelsProps {
  usersReport: AdminUsersResponse | null;
  stats: AdminStatsResponse | null;
  refererRange: "today" | "7d";
  onRefererRangeChange: (range: "today" | "7d") => void;
}

export function AdminFooterPanels({ usersReport, stats, refererRange, onRefererRangeChange }: AdminFooterPanelsProps) {
  return (
    <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
      <section className="flex min-w-0 flex-col gap-3 clip-chamfer surface-card border border-line/60 bg-panel p-4">
        <h2 className="font-brand tracking-wide text-[15px] font-bold text-ink">
          เครื่อง Guest ที่ใช้งานบ่อย (ไม่ได้ล็อกอิน)
        </h2>
        <div className="max-h-72 min-w-0 overflow-auto">
          <table className="w-full border-collapse text-left font-mono tabular-nums text-xs sm:text-sm">
            <thead>
              <tr className={TABLE_HEAD_CLASS}>
                <th className="px-3 py-2">รหัสเครื่อง</th>
                <th className="px-3 py-2 text-center">อุปกรณ์</th>
                <th className="px-3 py-2 text-right">วันใช้งาน</th>
                <th className="px-3 py-2 text-right">เรียก AI</th>
                <th className="px-3 py-2 text-right">ล่าสุด</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line/50">
              {(usersReport?.top_guest_clients ?? []).map((g) => (
                <tr key={g.client_id} className="hover:bg-panel-2/40">
                  <td className="max-w-[200px] truncate px-3 py-2 text-ink">{g.client_id}</td>
                  <td className="px-3 py-2 text-center text-xs text-dim">{g.device_type ?? "-"}</td>
                  <td className="px-3 py-2 text-right font-bold text-good">{g.active_days}</td>
                  <td className="px-3 py-2 text-right font-bold text-gold">
                    {(g.predict_calls ?? 0).toLocaleString()}
                  </td>
                  <td className="px-3 py-2 text-right text-muted">{g.last_visit?.slice(5) ?? "-"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {stats?.cloudflare && (
        <section className="flex min-w-0 flex-col gap-3 clip-chamfer surface-card border border-line/60 bg-panel p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-brand tracking-wide text-[15px] font-bold text-ink">
              ช่องทางเข้าเว็บ
            </h2>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => onRefererRangeChange("today")}
                className={`clip-chamfer-sm border px-2.5 py-1 font-display text-xs font-semibold ${
                  refererRange === "today"
                    ? "border-transparent bg-gold/15 text-gold"
                    : "border-transparent bg-line text-muted hover:text-ink"
                }`}
              >
                วันนี้
              </button>
              <button
                type="button"
                onClick={() => onRefererRangeChange("7d")}
                className={`clip-chamfer-sm border px-2.5 py-1 font-display text-xs font-semibold ${
                  refererRange === "7d"
                    ? "border-transparent bg-gold/15 text-gold"
                    : "border-transparent bg-line text-muted hover:text-ink"
                }`}
              >
                7 วัน
              </button>
            </div>
          </div>
          {(() => {
            const items =
              refererRange === "today"
                ? (stats.cloudflare.referers_today ?? [])
                : (stats.cloudflare.referers_7d ?? []);
            const total = items.reduce((acc, item) => acc + item.visits, 0);
            return (
              <div className="flex flex-col gap-2 border-t-2 border-line-strong pt-3">
                {items.length === 0 ? (
                  <div className="py-4 text-center font-mono tabular-nums text-xs text-dim sm:text-sm">ยังไม่มีข้อมูลช่องทาง</div>
                ) : (
                  items.map((item) => {
                    const pct = total > 0 ? Math.round((item.visits / total) * 100) : 0;
                    return (
                      <div key={item.source} className="flex items-center gap-2.5 font-mono tabular-nums text-xs sm:text-sm">
                        <span className="w-28 min-w-0 shrink-0 truncate sm:w-36 text-ink">{item.source}</span>
                        <div className="h-2.5 min-w-0 flex-1 overflow-hidden bg-panel-2">
                          <div className="h-full bg-gold/80" style={{ width: `${Math.max(4, pct)}%` }} />
                        </div>
                        <span className="w-20 shrink-0 text-right sm:w-24 text-muted">
                          {item.visits.toLocaleString()} ({pct}%)
                        </span>
                      </div>
                    );
                  })
                )}
              </div>
            );
          })()}
        </section>
      )}
    </div>
  );
}
