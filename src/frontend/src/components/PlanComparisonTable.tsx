import { useId } from "react";
import { useLanguage } from "../i18n/language";

const comparisonRows: readonly { feature: string; free: string | null; pro: string | null; duo: string | null; team_pro: string }[] = [
  {
    feature: "Draft Board + AI + Global Ban",
    free: "✓",
    pro: "✓",
    duo: "✓",
    team_pro: "✓",
  },
  {
    feature: "ดราฟต์ vs AI",
    free: "35 เกม/สัปดาห์",
    pro: "ไม่จำกัด",
    duo: "ไม่จำกัด",
    team_pro: "ไม่จำกัด",
  },
  {
    feature: "จำนวนบัญชี",
    free: "1",
    pro: "1",
    duo: "2",
    team_pro: "สูงสุด 5",
  },
  {
    feature: "ประวัติส่วนตัว",
    free: "7 เกม",
    pro: "500 เกม",
    duo: "คนละ 500 เกม",
    team_pro: "คนละ 500 เกม",
  },
  {
    feature: "กู้คืนเกมที่ลบ",
    free: null,
    pro: "ภายใน 30 วัน",
    duo: "ภายใน 30 วัน",
    team_pro: "ภายใน 30 วัน",
  },
  {
    feature: "Hero Pools ส่วนตัว",
    free: "2 ชุด",
    pro: "50 ชุด",
    duo: "คนละ 50 ชุด",
    team_pro: "คนละ 50 ชุด",
  },
  {
    feature: "วิเคราะห์ซ้อมทีม",
    free: "โหมดตัวอย่าง",
    pro: "ข้อมูลตัวเอง",
    duo: "ข้อมูลตัวเอง",
    team_pro: "ข้อมูลตัวเอง & ทีม",
  },
  {
    feature: "พื้นที่แชร์ร่วมกันในทีม",
    free: null,
    pro: null,
    duo: null,
    team_pro: "500 เกม · 50 ชุด",
  },
];

/** What each plan includes, on the plans page. */
export function PlanComparisonTable() {
  const { t } = useLanguage();
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className="border border-line bg-panel/70 p-4 sm:p-5">
      <h2 id={titleId} className="mb-3 font-display text-sm font-bold tracking-wide text-ink">
        {t("เทียบสิทธิ์แต่ละแพ็ก")}
      </h2>
      <div className="overflow-x-auto">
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
                <td className="px-3 py-2.5 font-mono text-muted">
                  {row.free === null ? <span className="text-dim">—</span> : row.free === "✓" ? <span className="font-bold text-good">✓</span> : t(row.free)}
                </td>
                <td className="px-3 py-2.5 font-mono text-ink">
                  {row.pro === null ? <span className="text-dim">—</span> : row.pro === "✓" ? <span className="font-bold text-good">✓</span> : t(row.pro)}
                </td>
                <td className="px-3 py-2.5 font-mono text-ink">
                  {row.duo === null ? <span className="text-dim">—</span> : row.duo === "✓" ? <span className="font-bold text-good">✓</span> : t(row.duo)}
                </td>
                <td className="py-2.5 pl-3 font-mono text-ink">
                  {row.team_pro === "✓" ? <span className="font-bold text-good">✓</span> : t(row.team_pro)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
