import { useId } from "react";
import { useLanguage } from "../i18n/language";
import { usePlanCatalog } from "../utils/planCatalog";

type Cell = string | null;

/** What each plan includes, on the plans page. All numbers come from the server plan catalog. */
export function PlanComparisonTable() {
  const { t } = useLanguage();
  const { limits } = usePlanCatalog();
  const titleId = useId();

  const unlimited = t("ไม่จำกัด");
  const freeRoom = t("{0} ห้อง · {1} ชม. · Bo{2} · AI ส่วนตัว", limits.free_rooms, limits.free_room_hours, limits.free_room_best_of);
  const paidRoom = t("{0} ห้อง · {1} ชม. · Bo{2} · AI ส่วนตัว", limits.paid_rooms, limits.paid_room_hours, limits.room_best_of);
  const paidHistory = t("{0} เกม", limits.paid_history);
  const eachHistory = t("คนละ {0} เกม", limits.paid_history);
  const paidPools = t("{0} ชุด", limits.paid_hero_pools);
  const eachPools = t("คนละ {0} ชุด", limits.paid_hero_pools);
  const paidRankPool = t("{0} ตัวต่อเลน", limits.ranked_pool_per_lane);

  const comparisonRows: readonly { feature: string; free: Cell; pro: Cell; duo: Cell; business: string }[] = [
    {
      feature: "Draft Board + AI + Global Ban",
      free: "✓",
      pro: "✓",
      duo: "✓",
      business: "✓",
    },
    {
      feature: "คำแนะนำ AI (ดราฟต์ & ฝึกดราฟต์)",
      free: t("{0} ครั้ง/สัปดาห์", limits.free_weekly_predict),
      pro: unlimited,
      duo: unlimited,
      business: unlimited,
    },
    {
      feature: "แผนการเล่น",
      free: t("{0} ดราฟต์/สัปดาห์", limits.free_weekly_game_plan),
      pro: unlimited,
      duo: unlimited,
      business: unlimited,
    },
    {
      feature: "ดราฟต์ vs AI",
      free: t("{0} เกม/สัปดาห์", limits.free_weekly_practice),
      pro: unlimited,
      duo: unlimited,
      business: unlimited,
    },
    {
      feature: "ห้องดราฟต์สด",
      free: freeRoom,
      pro: paidRoom,
      duo: paidRoom,
      business: paidRoom,
    },
    {
      feature: "ตัวช่วยโหมด Ranked",
      free: t("{0} ตัวต่อเลน", limits.free_ranked_pool_per_lane),
      pro: paidRankPool,
      duo: paidRankPool,
      business: paidRankPool,
    },
    {
      feature: "ย้อนดูดราฟต์",
      free: null,
      pro: "✓",
      duo: "✓",
      business: "✓",
    },
    {
      feature: "ซิงก์ Tier List ข้ามเครื่อง",
      free: null,
      pro: "✓",
      duo: "✓",
      business: "✓",
    },
    {
      feature: "จำนวนบัญชี",
      free: "1",
      pro: "1",
      duo: String(limits.group_seats.duo),
      business: t("สูงสุด {0}", limits.group_seats.business),
    },
    {
      feature: "ประวัติส่วนตัว",
      free: t("{0} เกม", limits.free_history),
      pro: paidHistory,
      duo: eachHistory,
      business: eachHistory,
    },
    {
      feature: "กู้คืนเกมที่ลบ",
      free: null,
      pro: t("ภายใน {0} วัน", limits.trash_retention_days),
      duo: t("ภายใน {0} วัน", limits.trash_retention_days),
      business: t("ภายใน {0} วัน", limits.trash_retention_days),
    },
    {
      feature: "Hero Pools ส่วนตัว",
      free: t("{0} ชุด", limits.free_hero_pools),
      pro: paidPools,
      duo: eachPools,
      business: eachPools,
    },
    {
      feature: "วิเคราะห์ซ้อมทีม",
      free: t("โหมดตัวอย่าง"),
      pro: t("ข้อมูลตัวเอง"),
      duo: t("ข้อมูลตัวเอง"),
      business: t("ข้อมูลตัวเอง & ทีม"),
    },
    {
      feature: "พื้นที่แชร์ร่วมกันในทีม",
      free: null,
      pro: null,
      duo: null,
      business: t("{0} เกม · {1} ชุด", limits.team_history, limits.team_hero_pools),
    },
  ];

  const renderCell = (value: Cell) => {
    if (value === null) return <span className="text-dim">—</span>;
    if (value === "✓") return <span className="font-bold text-good">✓</span>;
    return value;
  };

  return (
    <section aria-labelledby={titleId} className="min-w-0 bg-panel/70 p-4 sm:p-5">
      <h2 id={titleId} className="mb-3 font-display text-sm font-bold tracking-wide text-ink">
        {t("เทียบสิทธิ์แต่ละแพ็ก")}
      </h2>
      <div className="min-w-0 overflow-x-auto">
        <table className="w-full min-w-[540px] border-collapse text-left text-xs sm:text-sm">
          <thead>
            <tr className="border-b border-line-strong text-muted">
              <th className="sticky left-0 z-10 bg-panel py-2 pr-3 font-display font-semibold">{t("ฟีเจอร์")}</th>
              <th className="px-3 py-2 font-display font-semibold">Free</th>
              <th className="px-3 py-2 font-display font-bold text-gold">Pro</th>
              <th className="px-3 py-2 font-display font-bold text-good">Duo</th>
              <th className="py-2 pl-3 font-display font-bold text-blue">Business</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line/70">
            {comparisonRows.map((row) => (
              <tr key={row.feature}>
                <td className="sticky left-0 z-10 bg-panel py-2.5 pr-3 font-medium text-ink">{t(row.feature)}</td>
                <td className="px-3 py-2.5 font-mono text-muted">{renderCell(row.free)}</td>
                <td className="px-3 py-2.5 font-mono text-ink">{renderCell(row.pro)}</td>
                <td className="px-3 py-2.5 font-mono text-ink">{renderCell(row.duo)}</td>
                <td className="py-2.5 pl-3 font-mono text-ink">{renderCell(row.business)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
