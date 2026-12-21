import { SegmentedControl } from "../ui/SegmentedControl";
import { TABLE_HEAD_CLASS } from "../ui/tableStyles";
import type { AdminBillingSummary } from "../../types/auth";
import { formatPassTierLabel, type PassSourceFilter } from "./adminFormat";

interface AdminBillingPanelProps {
  billing: AdminBillingSummary;
  passSourceFilter: PassSourceFilter;
  onPassSourceFilterChange: (filter: PassSourceFilter) => void;
}

export function AdminBillingPanel({ billing, passSourceFilter, onPassSourceFilterChange }: AdminBillingPanelProps) {
  return (
    <section className="flex min-w-0 flex-col gap-3.5 clip-chamfer surface-card border border-line/60 bg-panel p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <h2 className="font-brand tracking-wide text-[15px] font-bold text-ink">
            แพ็กที่ใช้งานอยู่
          </h2>
        </div>
        <SegmentedControl<PassSourceFilter>
          options={[
            { value: "all", label: `ทั้งหมด (${billing.active_total.toLocaleString()})` },
            { value: "paid", label: `เติมเงินจริง (${billing.active_paid_users.toLocaleString()})` },
            { value: "team_member", label: `สมาชิกทีม (${(billing.active_team_members ?? 0).toLocaleString()})` },
            { value: "promo_free", label: `รับ Pro ฟรี (${billing.active_promo_users.toLocaleString()})` },
            { value: "gift", label: `ของขวัญ (${(billing.active_gift_users ?? 0).toLocaleString()})` },
            { value: "manual", label: `ให้ด้วยมือ (${billing.active_manual_users.toLocaleString()})` },
            ...((billing.active_admin_passes ?? 0) > 0
              ? [{ value: "admin_test" as const, label: `แอดมิน / Owner (${(billing.active_admin_passes ?? 0).toLocaleString()})` }]
              : []),
          ]}
          value={passSourceFilter}
          onChange={onPassSourceFilterChange}
          ariaLabel="แพ็กที่ใช้งานอยู่"
          className="max-w-full flex! flex-wrap"
        />
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="border-t-2 border-line-strong pt-3">
          <div className="font-display text-xs font-bold text-muted">เติมเงินจริง (กำลังใช้งาน)</div>
          <div className="mt-1 font-mono tabular-nums text-2xl font-extrabold text-good">
            {billing.active_paid_users.toLocaleString()}{" "}
            <span className="text-sm font-normal text-muted">คน</span>
          </div>
          <div className="mt-1 font-mono tabular-nums text-xs text-dim">
            {`Pro ${billing.active_paid_by_tier.pro ?? 0} · Duo ${billing.active_paid_by_tier.duo ?? 0} · Business ${billing.active_paid_by_tier.business ?? 0}`}
          </div>
          <div className="mt-0.5 font-mono tabular-nums text-[11px] text-dim/90">
            {`ยอดชำระรวม ${billing.total_revenue_thb.toLocaleString()} บาท (${billing.total_paid_orders.toLocaleString()} ออเดอร์)`}
          </div>
          {(billing.admin_test_orders ?? 0) > 0 && (
            <div className="mt-0.5 font-mono tabular-nums text-[11px] text-dim">
              {`ไม่รวมทดสอบแอดมิน ${billing.admin_test_orders} รายการ (${(billing.admin_test_revenue_thb ?? 0).toLocaleString()} บ.)`}
            </div>
          )}
        </div>

        <div className="border-t-2 border-line-strong pt-3">
          <div className="font-display text-xs font-bold text-muted">รับ Pro ฟรี (กำลังใช้งาน)</div>
          <div className="mt-1 font-mono tabular-nums text-2xl font-extrabold text-gold">
            {billing.active_promo_users.toLocaleString()}{" "}
            <span className="text-sm font-normal text-muted">คน</span>
          </div>
          <div className="mt-1 font-mono tabular-nums text-xs text-dim">
            {`กดรับโปรสะสมทั้งหมด ${billing.total_promo_claims.toLocaleString()} บัญชี`}
          </div>
        </div>

        <div className="border-t-2 border-line-strong pt-3">
          <div className="font-display text-xs font-bold text-muted">สิทธิ์ที่กำลังใช้งานรวม</div>
          <div className="mt-1 font-mono tabular-nums text-2xl font-extrabold text-ink">
            {billing.active_total.toLocaleString()}{" "}
            <span className="text-sm font-normal text-muted">คน</span>
          </div>
          <div className="mt-1 font-mono tabular-nums text-xs text-dim">
            {`Pro ${billing.active_by_tier.pro ?? 0} · Duo ${billing.active_by_tier.duo ?? 0} · Business ${billing.active_by_tier.business ?? 0}`}
          </div>
          <div className="mt-0.5 font-mono tabular-nums text-[11px] text-dim/90">
            {`สมาชิกทีม (Duo/Business) ${(billing.active_team_members ?? 0).toLocaleString()} คน`}
          </div>
        </div>
      </div>

      <div className="max-h-80 min-w-0 overflow-auto">
        <table className="w-full min-w-[780px] border-collapse text-left font-mono tabular-nums text-xs sm:text-sm">
          <thead>
            <tr className={TABLE_HEAD_CLASS}>
              <th className="px-3 py-2 text-xs font-bold text-dim">#</th>
              <th className="px-3 py-2 text-xs font-bold">บัญชี</th>
              <th className="px-3 py-2 text-xs font-bold">แพ็ก</th>
              <th className="px-3 py-2 text-xs font-bold">ประเภท</th>
              <th className="px-3 py-2 text-right text-xs font-bold">ซื้อ / รับสิทธิ์ (เวลาไทย)</th>
              <th className="px-3 py-2 text-right text-xs font-bold">หมดอายุ (เวลาไทย)</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line/50">
            {(() => {
              const list = (billing.active_passes ?? []).filter((item) => {
                if (passSourceFilter === "admin_test") return Boolean(item.is_admin);
                if (item.is_admin) return false;
                if (passSourceFilter === "paid") return item.source === "paid";
                if (passSourceFilter === "team_member") return item.source === "team_member";
                if (passSourceFilter === "promo_free") return item.source === "promo_free";
                if (passSourceFilter === "gift") return item.source === "gift";
                if (passSourceFilter === "manual") return item.source === "manual";
                return true;
              });
              if (list.length === 0) {
                return (
                  <tr>
                    <td colSpan={6} className="px-4 py-6 text-center text-dim">
                      ยังไม่มีผู้ใช้ที่มีสิทธิ์กำลังใช้งาน
                    </td>
                  </tr>
                );
              }
              return list.map((item, idx) => (
                <tr key={`${item.user_id}-${item.tier}`} className="hover:bg-panel-2/40">
                  <td className="px-3 py-2 text-dim">{idx + 1}</td>
                  <td className="max-w-[260px] px-3 py-2">
                    <div className="truncate font-bold text-gold">@{item.username}</div>
                    <div className="truncate text-xs text-ink">{item.display_name}</div>
                  </td>
                  <td className="px-3 py-2">
                    <span className="inline-block clip-chamfer-sm border border-transparent bg-line px-2 py-0.5 font-display text-xs font-bold text-ink">
                      {formatPassTierLabel(item.tier)}
                    </span>
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex flex-col items-start gap-0.5">
                      {item.is_admin ? (
                        <span className="inline-block clip-chamfer-sm border border-transparent bg-blue/15 px-2 py-0.5 font-display text-xs font-bold text-blue">
                          Owner / แอดมิน
                        </span>
                      ) : item.source === "paid" ? (
                        <span className="inline-block clip-chamfer-sm border border-transparent bg-good/15 px-2 py-0.5 font-display text-xs font-bold text-good">
                          {`เติมเงิน · ${item.paid_amount_thb.toLocaleString()} บ.`}
                        </span>
                      ) : item.source === "team_member" ? (
                        <span className="inline-block clip-chamfer-sm border border-transparent bg-blue/15 px-2 py-0.5 font-display text-xs font-bold text-blue">
                          {`สมาชิกทีม (@${item.team_owner_username ?? "-"})`}
                        </span>
                      ) : item.source === "promo_free" ? (
                        <span className="inline-block clip-chamfer-sm border border-transparent bg-gold/15 px-2 py-0.5 font-display text-xs font-bold text-gold">
                          Pro ฟรี
                        </span>
                      ) : item.source === "gift" ? (
                        <span className="inline-block clip-chamfer-sm border border-transparent bg-gold/15 px-2 py-0.5 font-display text-xs font-bold text-gold">
                          ของขวัญ
                        </span>
                      ) : (
                        <span className="inline-block clip-chamfer-sm border border-transparent bg-line px-2 py-0.5 font-display text-xs text-muted">
                          ให้ด้วยมือ
                        </span>
                      )}
                      {item.is_admin && item.paid_orders > 0 && (
                        <span className="text-[11px] text-dim">
                          {`ทดสอบ · ${item.paid_amount_thb.toLocaleString()} บ.`}
                        </span>
                      )}
                      {item.source !== "team_member" && item.team_owner_username && (
                        <span className="text-[11px] text-dim">
                          {`ทีม @${item.team_owner_username}`}
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-3 py-2 text-right">
                    <div className="font-bold text-ink">{item.acquired_at_th ?? item.claimed_at_th ?? "-"}</div>
                    <div className="text-[11px] text-dim">
                      {item.source === "paid"
                        ? "ชำระเงิน"
                        : item.source === "promo_free" || item.source === "gift"
                          ? "กดรับฟรี"
                          : item.source === "team_member"
                            ? "สิทธิ์ทีม"
                            : "กำหนดเอง"}
                    </div>
                  </td>
                  <td className="px-3 py-2 text-right">
                    <div className="font-bold text-ink">{item.expires_at_th}</div>
                    <div className="text-[11px] text-dim">{`เหลือ ${item.days_left} วัน`}</div>
                  </td>
                </tr>
              ));
            })()}
          </tbody>
        </table>
      </div>

      {(billing.recent_orders ?? []).length > 0 && (
        <details className="border-t border-line/60 pt-2.5 text-xs">
          <summary className="cursor-pointer font-display font-bold text-ink select-none hover:text-gold">
            {`ประวัติคำสั่งซื้อทั้งหมด (${(billing.recent_orders ?? []).length.toLocaleString()} รายการล่าสุด)`}
          </summary>
          <div className="mt-2.5 max-h-64 min-w-0 overflow-auto border-t border-line pt-2.5">
            <table className="w-full min-w-[680px] border-collapse text-left font-mono tabular-nums text-xs">
              <thead>
                <tr className={TABLE_HEAD_CLASS}>
                  <th className="px-2.5 py-1.5 font-bold">บัญชี</th>
                  <th className="px-2.5 py-1.5 font-bold">แพ็ก</th>
                  <th className="px-2.5 py-1.5 font-bold">ราคา</th>
                  <th className="px-2.5 py-1.5 font-bold">สถานะ</th>
                  <th className="px-2.5 py-1.5 text-right font-bold">สร้างเมื่อ (เวลาไทย)</th>
                  <th className="px-2.5 py-1.5 text-right font-bold">ชำระเมื่อ (เวลาไทย)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line/50">
                {(billing.recent_orders ?? []).map((order) => (
                  <tr key={order.id} className="hover:bg-panel-2/40">
                    <td className="px-2.5 py-1.5">
                      <span className="font-bold text-gold">@{order.username}</span>
                      {order.is_admin && (
                        <span className="inline-block clip-chamfer-sm ml-1.5 border border-transparent bg-blue/10 px-1.5 py-0.5 font-display text-xs text-blue">
                          แอดมิน
                        </span>
                      )}
                    </td>
                    <td className="px-2.5 py-1.5 text-ink">{`${formatPassTierLabel(order.tier)} · ${order.days} วัน`}</td>
                    <td className="px-2.5 py-1.5 tabular-nums text-ink">{`${order.amount_thb.toLocaleString()} บ.`}</td>
                    <td className="px-2.5 py-1.5">
                      <span
                        className={`inline-block clip-chamfer-sm border px-2 py-0.5 font-display text-xs font-bold ${
                          order.status === "paid"
                            ? "border-transparent bg-good/15 text-good"
                            : order.status === "pending"
                              ? "border-transparent bg-gold/15 text-gold"
                              : "border-transparent bg-line text-muted"
                        }`}
                      >
                        {order.status === "paid" ? "จ่ายสำเร็จ" : order.status === "pending" ? "รอชำระ" : "ปิดรายการ"}
                      </span>
                    </td>
                    <td className="px-2.5 py-1.5 text-right text-dim">{order.created_at_th}</td>
                    <td className="px-2.5 py-1.5 text-right text-ink">{order.paid_at_th ?? "-"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </section>
  );
}
