import type { AdminStatsResponse, AdminUsersResponse } from "../../types/auth";

interface AdminFooterPanelsProps {
  usersReport: AdminUsersResponse | null;
  stats: AdminStatsResponse | null;
  refererRange: "today" | "7d";
  onRefererRangeChange: (range: "today" | "7d") => void;
}

export function AdminFooterPanels({ usersReport, stats, refererRange, onRefererRangeChange }: AdminFooterPanelsProps) {
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <section className="flex flex-col gap-3 border border-line bg-panel p-4">
        <h2 className="font-display text-sm font-bold tracking-wide text-ink sm:text-base">
          เครื่อง Guest ที่ใช้งานบ่อย (ไม่ได้ล็อกอิน)
        </h2>
        <div className="max-h-72 overflow-y-auto border border-line bg-bg/50">
          <table className="w-full border-collapse text-left font-mono text-xs sm:text-sm">
            <thead>
              <tr className="border-b border-line bg-panel-2/70 text-xs text-muted">
                <th className="px-3 py-2">รหัสเครื่อง</th>
                <th className="px-3 py-2 text-center">อุปกรณ์</th>
                <th className="px-3 py-2 text-right">วันใช้งาน</th>
                <th className="px-3 py-2 text-right">เรียก AI</th>
                <th className="px-3 py-2 text-right">ล่าสุด</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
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
        <section className="flex flex-col gap-3 border border-line bg-panel p-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-sm font-bold tracking-wide text-ink sm:text-base">
              ช่องทางเข้าเว็บ
            </h2>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => onRefererRangeChange("today")}
                className={`border px-2.5 py-1 font-mono text-xs font-semibold ${
                  refererRange === "today"
                    ? "border-gold/60 bg-gold/15 text-gold"
                    : "border-line bg-bg text-muted hover:text-ink"
                }`}
              >
                วันนี้
              </button>
              <button
                type="button"
                onClick={() => onRefererRangeChange("7d")}
                className={`border px-2.5 py-1 font-mono text-xs font-semibold ${
                  refererRange === "7d"
                    ? "border-gold/60 bg-gold/15 text-gold"
                    : "border-line bg-bg text-muted hover:text-ink"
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
              <div className="flex flex-col gap-2 border border-line bg-bg/50 p-3.5">
                {items.length === 0 ? (
                  <div className="py-4 text-center font-mono text-xs text-dim sm:text-sm">ยังไม่มีข้อมูลช่องทาง</div>
                ) : (
                  items.map((item) => {
                    const pct = total > 0 ? Math.round((item.visits / total) * 100) : 0;
                    return (
                      <div key={item.source} className="flex items-center gap-2.5 font-mono text-xs sm:text-sm">
                        <span className="w-36 shrink-0 truncate text-ink">{item.source}</span>
                        <div className="h-2.5 flex-1 overflow-hidden bg-panel-2">
                          <div className="h-full bg-gold/80" style={{ width: `${Math.max(4, pct)}%` }} />
                        </div>
                        <span className="w-24 shrink-0 text-right text-muted">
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
