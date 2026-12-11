import {
  ArrowUpDown,
  BookOpen,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Info,
  Lightbulb,
  Search,
  Sparkles,
  TrendingDown,
  TrendingUp,
  Users,
  X,
} from "lucide-react";
import { useState } from "react";
import { translateMessage, useLanguage } from "../../i18n/language";
import type { Hero } from "../../types/draft";
import { LANE_SHORT } from "../../utils/draft";
import { displayName } from "../../utils/heroNames";
import type { ScrimInsight } from "../../utils/scrimInsights";
import type { DuoStat, EwmaPoint, HeroPerf } from "../../utils/scrimStats";
import { HeroPortrait } from "../HeroPortrait";
import { LaneIcon } from "../LaneIcon";
import { CollapsibleCard } from "./ScrimAdvancedCards";
import {
  fmtSignedPct,
  LANES,
  SCRIM_TABS,
  wrPct,
  type HeroSortKey,
  type LaneFilterKey,
  type ScrimDashboardTab,
} from "./scrimPresentation";

export function HeroTableToolbar({
  laneFilter,
  onLaneChange,
  heroSearch,
  onSearchChange,
  sortBy,
  onSortChange,
  includeContestSort,
  includeDeltaSort,
  showAdvanced,
}: {
  laneFilter: LaneFilterKey;
  onLaneChange: (lane: LaneFilterKey) => void;
  heroSearch: string;
  onSearchChange: (q: string) => void;
  sortBy: HeroSortKey;
  onSortChange: (key: HeroSortKey) => void;
  includeContestSort?: boolean;
  includeDeltaSort?: boolean;
  showAdvanced: boolean;
}) {
  const { t } = useLanguage();
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <div className="flex flex-wrap gap-1">
        <button
          type="button"
          aria-pressed={laneFilter === "ALL"}
          onClick={() => onLaneChange("ALL")}
          className="min-h-8 border border-line bg-bg px-2 font-mono text-[11px] font-bold text-muted aria-pressed:border-gold aria-pressed:bg-gold aria-pressed:text-bg"
        >
          ALL
        </button>
        {LANES.map((lane) => (
          <button
            key={lane}
            type="button"
            aria-pressed={laneFilter === lane}
            onClick={() => onLaneChange(lane)}
            className="inline-flex min-h-8 items-center gap-1 border border-line bg-bg px-2 font-mono text-[11px] font-bold text-muted aria-pressed:border-gold aria-pressed:bg-gold aria-pressed:text-bg"
          >
            <LaneIcon lane={lane} className="size-3" />
            <span>{LANE_SHORT[lane]?.en ?? lane}</span>
          </button>
        ))}
      </div>
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-dim" />
        <input
          type="text"
          value={heroSearch}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder={t("ค้นหาฮีโร่…")}
          className="h-8 w-full border border-line-strong bg-bg pr-8 pl-7 text-base text-ink sm:w-44 sm:text-xs"
        />
        {heroSearch && (
          <button
            type="button"
            onClick={() => onSearchChange("")}
            aria-label={t("ล้างคำค้นหา")}
            className="absolute top-1/2 right-0.5 grid size-7 -translate-y-1/2 place-items-center text-dim hover:text-ink"
          >
            <X className="size-3.5" />
          </button>
        )}
      </div>
      <label className="inline-flex items-center gap-1 text-xs text-muted">
        <ArrowUpDown className="size-3.5 text-gold" />
        <select
          value={sortBy}
          onChange={(e) => onSortChange(e.target.value as HeroSortKey)}
          className="h-8 max-w-full border border-line-strong bg-bg px-2 text-base text-ink sm:text-xs"
        >
          <option value="games">{t("เรียงตามจำนวนเกม")}</option>
          {includeContestSort && <option value="contest">{t("เรียงตาม Contest Rate")}</option>}
          {showAdvanced && <option value="bayesian">{t("เรียงตาม WR ถ่วงน้ำหนัก")}</option>}
          {showAdvanced && includeDeltaSort && <option value="delta">{t("เรียงตามส่วนต่างเทียบทีม")}</option>}
          <option value="winRate">{t("เรียงตาม Win Rate")}</option>
          <option value="phase1">{t("เรียงตาม % หยิบ Phase 1")}</option>
        </select>
      </label>
    </div>
  );
}

export function PhasePickCard({
  phase1Top,
  phase2Top,
  heroMap,
  previewLimit = 6,
  showAdvanced,
}: {
  phase1Top: readonly HeroPerf[];
  phase2Top: readonly HeroPerf[];
  heroMap: Map<string, Hero>;
  previewLimit?: number;
  showAdvanced: boolean;
}) {
  const { t } = useLanguage();
  const [expanded, setExpanded] = useState(false);
  const maxRows = Math.max(phase1Top.length, phase2Top.length);
  const expandedHeightClass = previewLimit >= 9 ? "max-h-[28rem]" : "max-h-80";
  return (
    <CollapsibleCard icon={<Sparkles className="size-4 text-gold" />} title={t("จังหวะการหยิบ (Phase 1 vs Phase 2)")}>
      <div className="grid gap-4 sm:grid-cols-2">
        {(
          [
            ["หยิบเปิด Phase 1 (P1–P3)", "text-gold", phase1Top, (h: HeroPerf) => h.phase1Count, "p1"],
            ["หยิบปิด Phase 2 (P4–P5)", "text-blue", phase2Top, (h: HeroPerf) => h.phase2Count, "p2"],
          ] as const
        ).map(([label, colorClass, rows, getCount, prefix]) => {
          const visibleRows = expanded ? rows : rows.slice(0, previewLimit);
          return (
            <div key={prefix}>
              <p className={`mb-2 font-mono text-[11px] font-bold ${colorClass}`}>{t(label)}</p>
              <ul className={expanded ? `${expandedHeightClass} space-y-1.5 overflow-y-auto pr-1` : "space-y-1.5"}>
                {visibleRows.map((h) => (
                  <li
                    key={`${prefix}-${h.hero}`}
                    className="flex items-center justify-between gap-2 border border-line bg-bg px-2 py-1.5 text-xs"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <div className="size-6 shrink-0 overflow-hidden border border-line">
                        <HeroPortrait name={h.hero} hero={heroMap.get(h.hero)} />
                      </div>
                      <span className="truncate font-semibold text-ink">{displayName(h.hero)}</span>
                    </div>
                    <span className="shrink-0 font-mono text-muted">
                      {getCount(h)}g ·{" "}
                      {showAdvanced ? (
                        <>
                          <strong className="text-good">{(h.bayesianWr * 100).toFixed(1)}%</strong>
                          <span className="text-[10px] text-dim"> ({wrPct(h.wins, h.decided)})</span>
                        </>
                      ) : (
                        <strong className="text-good">{wrPct(h.wins, h.decided)}</strong>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>
      <ExpandScrollButton
        expanded={expanded}
        totalCount={maxRows}
        previewLimit={previewLimit}
        onToggle={() => setExpanded((v) => !v)}
      />
    </CollapsibleCard>
  );
}

export function ExpandScrollButton({
  expanded,
  totalCount,
  previewLimit,
  onToggle,
}: {
  expanded: boolean;
  totalCount: number;
  previewLimit: number;
  onToggle: () => void;
}) {
  const { t } = useLanguage();
  if (totalCount <= previewLimit) return null;
  return (
    <button
      type="button"
      aria-expanded={expanded}
      onClick={onToggle}
      className="mt-2.5 flex min-h-7 w-full items-center justify-center gap-1.5 border border-line bg-bg/70 px-2.5 py-1 font-mono text-[11px] font-semibold text-muted transition-colors hover:border-gold/50 hover:text-gold"
    >
      {expanded ? (
        <>
          <ChevronUp className="size-3.5 shrink-0" aria-hidden="true" />
          <span>{t("ย่อกลับ")}</span>
        </>
      ) : (
        <>
          <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
          <span>{t("ดูทั้งหมด ({0})", totalCount)}</span>
        </>
      )}
    </button>
  );
}

export function DuosCard({
  duos,
  heroMap,
  showAdvanced,
}: {
  duos: readonly DuoStat[];
  heroMap: Map<string, Hero>;
  showAdvanced: boolean;
}) {
  const { t } = useLanguage();
  const [expanded, setExpanded] = useState(false);
  const previewLimit = 8;
  const visibleDuos = expanded ? duos : duos.slice(0, previewLimit);
  return (
    <CollapsibleCard
      icon={<Users className="size-4 text-good" />}
      title={t("คู่คอมโบเด่น")}
      badge={
        duos.length > previewLimit ? <span className="font-mono text-[11px] text-dim">({duos.length})</span> : undefined
      }
      headerRight={<span className="font-mono text-[10px] text-dim">{t("ชนะมากกว่าคาด")}</span>}
    >
      {duos.length === 0 ? (
        <p className="text-xs text-dim">{t("ยังไม่มีข้อมูลคู่คอมโบเพียงพอ")}</p>
      ) : (
        <>
          <ul className={expanded ? "max-h-96 space-y-2 overflow-y-auto pr-1" : "space-y-2"}>
            {visibleDuos.map((d) => (
              <li
                key={`${d.a}-${d.b}`}
                className="flex flex-wrap items-center justify-between gap-2 border border-line bg-bg px-2.5 py-2 text-xs"
              >
                <div className="flex min-w-0 items-center gap-1.5">
                  <div className="size-6 shrink-0 overflow-hidden border border-line">
                    <HeroPortrait name={d.a} hero={heroMap.get(d.a)} />
                  </div>
                  <div className="size-6 shrink-0 overflow-hidden border border-line">
                    <HeroPortrait name={d.b} hero={heroMap.get(d.b)} />
                  </div>
                  <span className="truncate font-semibold text-ink">
                    {displayName(d.a)} + {displayName(d.b)}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-2 font-mono">
                  <span className={`font-bold ${d.synergyLiftPct >= 0 ? "text-good" : "text-red"}`}>
                    {fmtSignedPct(d.synergyLiftPct)}
                  </span>
                  <span className="text-ink">{wrPct(d.wins, d.decided)}</span>
                  <span className="text-[11px] text-dim">
                    ({d.wins}W-{d.losses}L
                    {showAdvanced && (
                      <>
                        {" "}
                        · {t("เสริมจริง")} {d.probSynergyPct.toFixed(0)}%
                      </>
                    )}
                    )
                  </span>
                </div>
              </li>
            ))}
          </ul>
          <ExpandScrollButton
            expanded={expanded}
            totalCount={duos.length}
            previewLimit={previewLimit}
            onToggle={() => setExpanded((v) => !v)}
          />
        </>
      )}
    </CollapsibleCard>
  );
}

export function MethodsReferenceCard() {
  const { t } = useLanguage();
  return (
    <details className="border border-line bg-panel/60 px-4 py-3 font-mono text-xs leading-relaxed text-muted">
      <summary className="flex cursor-pointer items-center gap-2 font-display text-xs font-bold text-ink select-none hover:text-gold sm:text-sm">
        <BookOpen className="size-4 text-gold" />
        <span>{t("คำอธิบายค่าสถิติ")}</span>
      </summary>
      <div className="mt-3 grid grid-cols-1 gap-3 border-t border-line pt-3 md:grid-cols-2">
        <div>
          <strong className="text-ink">1. {t("ช่วงอัตราชนะ & โอกาสปิดแมตช์")}:</strong>{" "}
          {t("ประเมินช่วงอัตราชนะที่น่าเชื่อถือเมื่อจำนวนเกมยังน้อย และคำนวณโอกาสชนะแมตช์ Bo5/Bo7 แบบสลับฝั่ง Blue/Red")}
        </div>
        <div>
          <strong className="text-ink">2. {t("อัตราชนะถ่วงน้ำหนัก & เทียบคาดการณ์ AI")}:</strong>{" "}
          {t("ลดความเพี้ยนของฮีโร่ที่เพิ่งเล่นไม่กี่เกมให้เทียบกับค่าเฉลี่ยทีมได้ยุติธรรมขึ้น และเทียบจำนวนเกมที่ชนะจริงกับค่าที่ AI คาดการณ์ไว้")}
        </div>
        <div>
          <strong className="text-ink">3. {t("คู่คอมโบ & การชนเลนตรง")}:</strong>{" "}
          {t("วัดว่าฮีโร่ที่หยิบคู่กันหรือชนเลนกันช่วยเพิ่มโอกาสชนะได้มากกว่าปกติแค่ไหน พร้อมจับคู่ฮีโร่ที่มักโดนแบนเพื่อป้องกันแผน")}
        </div>
        <div>
          <strong className="text-ink">4. {t("ความกว้างคลังฮีโร่ & ฟอร์มช่วงหลัง")}:</strong>{" "}
          {t("นับจำนวนฮีโร่ตัวหลักที่ทีมหมุนใช้งานจริงในระบบ Global Ban พร้อมดูอาการล้าช่วงท้ายแมตช์ (G1–G7) และแนวโน้มฟอร์มล่าสุด")}
        </div>
        <div>
          <strong className="text-ink">{t("5. คลังฮีโร่รายเลน, ตัว Flex & หยิบเปิด/แก้ทาง:")}</strong>{" "}
          {t(
            "เช็กความลึกของคลังฮีโร่ทั้ง 5 เลนเพื่อเตือนจุดเสี่ยงโดนบีบแบน แยกผลงานตอนหยิบเปิด (P1–P3) กับหยิบปิด (P4–P5) และดูผลของการใช้ตัว Flex",
          )}
        </div>
        <div>
          <strong className="text-ink">{t("6. สามประสาน, แผนคอมพ์ทีม & เทียบช่วงเวลา:")}</strong>{" "}
          {t("วิเคราะห์แกน 3 ตัว (ป่า+เมจ+โรม), แบ่งสไตล์คอมพ์ทีมจากบทบาทฮีโร่, ดูความหลากหลายช่วงเปิดดราฟต์ และเทียบเมต้าข้ามช่วงเวลา")}
        </div>
        <div className="md:col-span-2">
          <strong className="text-ink">{t("7. จำนวนเกมที่แนะนำ:")}</strong>{" "}
          {t(
            "20+ เกมสำหรับดูภาพรวมเบื้องต้น · 40+ เกมสำหรับจัดลำดับแบน/หยิบและฟอร์มทีม · 100+ เกมสำหรับสถิติคอมโบ คู่เลน และสเกาต์คู่แข่ง",
          )}
        </div>
      </div>
    </details>
  );
}

export function SampleSizeNotice({ decided }: { decided: number }) {
  const { t } = useLanguage();
  const message =
    decided < 20
      ? t("ข้อมูลที่มีผลแพ้-ชนะยังมี {0} เกม — ควรมีอย่างน้อย 40 เกมเพื่อให้สถิติทีมแม่นยำ และ 100+ เกมสำหรับคอมโบกับคู่เลน", decided)
      : t("ข้อมูลที่มีผลแพ้-ชนะมี {0} เกม — พอเห็นภาพรวมแล้ว ควรเก็บให้ครบ 40 เกมเพื่อให้สถิติทีมนิ่งขึ้น", decided);
  return (
    <p
      role="status"
      className="flex items-start gap-2 border border-gold/35 bg-gold/10 px-3.5 py-2.5 text-xs text-ink/90"
    >
      <Info className="mt-0.5 size-4 shrink-0 text-gold" aria-hidden="true" />
      <span>{message}</span>
    </p>
  );
}

export function CiRangeBar({ ratePct, ci }: { ratePct: number; ci: [number, number] }) {
  const { t } = useLanguage();
  const lo = Math.max(0, Math.min(100, ci[0]));
  const hi = Math.max(lo, Math.min(100, ci[1]));
  const pt = Math.max(0, Math.min(100, ratePct));
  return (
    <div className="mt-2 space-y-1">
      <div className="relative h-2.5 w-full bg-bg">
        <div className="absolute top-0 bottom-0 left-1/2 w-px border-l border-dashed border-dim/60" />
        <div
          className="absolute top-1/2 h-1.5 -translate-y-1/2 bg-gold/40"
          style={{ left: `${lo}%`, width: `${Math.max(1.5, hi - lo)}%` }}
        />
        <div
          className="absolute top-1/2 h-2.5 w-1.5 -translate-x-1/2 -translate-y-1/2 bg-gold"
          style={{ left: `${pt}%` }}
        />
      </div>
      <div className="flex justify-between font-mono text-[10px] text-dim">
        <span>0%</span>
        <span>{t("ช่วงที่น่าเชื่อถือ: {0}% – {1}%", lo.toFixed(1), hi.toFixed(1))}</span>
        <span>100%</span>
      </div>
    </div>
  );
}

export function EwmaSparkline({
  points,
  currentPct,
  deltaPct,
  showChart,
}: {
  points: EwmaPoint[];
  currentPct: number | null;
  deltaPct: number | null;
  showChart: boolean;
}) {
  const { t } = useLanguage();
  if (points.length < 2 || currentPct === null) {
    return (
      <div className="flex h-28 items-center justify-center border border-dashed border-line bg-bg/60 text-xs text-dim">
        {t("ต้องมีเกมที่ลงผลชนะอย่างน้อย 2 เกมเพื่อสร้างกราฟแนวโน้มฟอร์ม")}
      </div>
    );
  }

  const recent10 = points.slice(-10);
  const recentWins = recent10.filter((p) => p.win).length;
  const recentWr = Math.round((recentWins / recent10.length) * 100);
  const trendLabel =
    deltaPct !== null && deltaPct >= 5
      ? "ฟอร์มกำลังขึ้น"
      : deltaPct !== null && deltaPct <= -5
        ? "ฟอร์มดรอปลง"
        : "ฟอร์มทรงตัว";
  const trendClass =
    deltaPct !== null && deltaPct >= 5
      ? "border-good/40 bg-good/15 text-good"
      : deltaPct !== null && deltaPct <= -5
        ? "border-red/40 bg-red/15 text-red"
        : "border-line-strong bg-panel text-muted";

  const w = 320;
  const h = 86;
  const padLeft = 8;
  const padRight = 32;
  const padY = 10;
  const toX = (i: number) => padLeft + (i / Math.max(1, points.length - 1)) * (w - padLeft - padRight);
  const toY = (pct: number) => h - padY - (Math.max(0, Math.min(100, pct)) / 100) * (h - padY * 2);
  const poly = points.map((p, i) => `${toX(i).toFixed(1)},${toY(p.ewmaPct).toFixed(1)}`).join(" ");
  const y50 = toY(50);
  const last = points[points.length - 1];

  return (
    <div className="space-y-2.5 border border-line bg-bg p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-mono text-xs text-muted">
          {t("ชนะ {0} จาก {1} เกมล่าสุด ({2}%)", recentWins, recent10.length, recentWr)}
        </span>
        <span
          title={t("ดัชนีความต่อเนื่องฟอร์มล่าสุด {0}% (ให้น้ำหนักแมตช์ใหม่มากสุด)", currentPct.toFixed(1))}
          className={`border px-2 py-0.5 font-display text-[11px] font-bold ${trendClass}`}
        >
          {t(trendLabel)}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-1" aria-label={t("ผล {0} เกมล่าสุด", recent10.length)}>
        {recent10.map((p) => (
          <span
            key={`wl-${p.idx}`}
            title={`${p.label} · ${p.win ? t("ชนะ") : t("แพ้")}`}
            className={`grid size-6 place-items-center border font-mono text-[11px] font-extrabold ${
              p.win ? "border-good/50 bg-good/20 text-good" : "border-red/50 bg-red/20 text-red"
            }`}
          >
            {p.win ? "W" : "L"}
          </span>
        ))}
      </div>

      {showChart && (
        <>
          <svg viewBox={`0 0 ${w} ${h}`} className="h-20 w-full overflow-visible">
            <line
              x1={padLeft}
              y1={y50}
              x2={w - padRight}
              y2={y50}
              stroke="currentColor"
              strokeDasharray="3 3"
              className="text-dim/40"
            />
            <polyline fill="none" stroke="var(--color-gold)" strokeWidth="2" points={poly} />
            {points.map((p, i) => (
              <circle
                key={p.idx}
                cx={toX(i)}
                cy={toY(p.ewmaPct)}
                r={i === points.length - 1 ? 3.5 : 2.2}
                fill={p.win ? "var(--color-good)" : "var(--color-red)"}
              >
                <title>{`${p.label} · ${p.win ? t("ชนะ") : t("แพ้")} (${p.ewmaPct.toFixed(1)}%)`}</title>
              </circle>
            ))}
            <text x={w - 2} y={y50 + 3} textAnchor="end" className="fill-dim font-mono text-[9px]">
              50%
            </text>
          </svg>

          <div className="flex flex-wrap items-center justify-between gap-x-2 font-mono text-[10px] text-dim">
            <span>
              {t("จุดเขียว = ชนะ · จุดแดง = แพ้")} ({points.length} {t("เกม")})
            </span>
            <span className={`min-w-0 break-words font-semibold ${last.win ? "text-good" : "text-red"}`}>
              {t("ล่าสุด:")} {last.label} ({last.win ? t("ชนะ") : t("แพ้")})
            </span>
          </div>
        </>
      )}
    </div>
  );
}

export function ScrimTabBar({
  activeTab,
  onSelectTab,
}: {
  activeTab: ScrimDashboardTab;
  onSelectTab: (tab: ScrimDashboardTab) => void;
}) {
  const { t } = useLanguage();
  return (
    <div
      role="tablist"
      aria-label={t("หมวดวิเคราะห์สถิติ")}
      className="grid grid-cols-2 gap-1.5 border-b border-line pb-2 sm:flex sm:flex-wrap sm:justify-end lg:sticky lg:-top-5 lg:z-20 lg:bg-bg lg:pt-3"
    >
      {SCRIM_TABS.map(([tabKey, tabLabel]) => {
        const selected = activeTab === tabKey;
        return (
          <button
            key={tabKey}
            type="button"
            role="tab"
            aria-selected={selected}
            onClick={() => onSelectTab(tabKey)}
            className={`min-h-10 min-w-0 border px-2.5 py-1.5 text-center font-display text-xs font-bold leading-tight tracking-wide transition-colors sm:shrink-0 sm:px-4 ${
              selected
                ? "border-gold/70 bg-gold/15 text-gold"
                : "border-line bg-panel text-muted hover:border-line-strong hover:text-ink"
            }`}
          >
            {t(tabLabel)}
          </button>
        );
      })}
    </div>
  );
}

const INSIGHT_TONE_STYLE = {
  good: { card: "border-good/35 border-l-good", Icon: TrendingUp, icon: "text-good" },
  bad: { card: "border-red/35 border-l-red", Icon: TrendingDown, icon: "text-red" },
  info: { card: "border-gold/30 border-l-gold", Icon: Info, icon: "text-gold" },
} as const;

export function ScrimInsightCards({
  heading,
  insights,
  heroMap,
  onOpen,
}: {
  heading: string;
  insights: readonly ScrimInsight[];
  heroMap: Map<string, Hero>;
  onOpen: (insight: ScrimInsight) => void;
}) {
  const { t } = useLanguage();
  return (
    <section aria-label={heading} className="space-y-2">
      <h2 className="flex min-w-0 items-center gap-1.5 font-display text-sm font-bold text-ink">
        <Lightbulb className="size-4 shrink-0 text-gold" aria-hidden="true" />
        <span className="min-w-0 [overflow-wrap:anywhere]">{heading}</span>
      </h2>
      {insights.length === 0 ? (
        <p className="border border-dashed border-line bg-panel/40 px-3 py-2.5 text-xs text-muted">
          {t("ยังไม่เจอจุดเด่นที่ชัดพอ เก็บเกมเพิ่มอีกนิดแล้วสรุปจะขึ้นตรงนี้")}
        </p>
      ) : (
        <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4">
          {insights.map((item) => {
            const tone = INSIGHT_TONE_STYLE[item.tone];
            return (
              <li key={item.id} className="min-w-0">
                <button
                  type="button"
                  onClick={() => onOpen(item)}
                  className={`group flex h-full min-h-14 w-full min-w-0 items-center gap-2.5 border border-l-2 bg-panel px-3 py-2.5 text-left transition-colors hover:bg-panel-2 focus-visible:outline-2 focus-visible:outline-gold ${tone.card}`}
                >
                  {item.heroes.length > 0 ? (
                    <span className="flex shrink-0 -space-x-2" aria-hidden="true">
                      {item.heroes.slice(0, 2).map((hero) => (
                        <span key={hero} className="size-8 overflow-hidden border border-line-strong bg-bg">
                          <HeroPortrait name={hero} hero={heroMap.get(hero)} />
                        </span>
                      ))}
                    </span>
                  ) : (
                    <tone.Icon className={`size-5 shrink-0 ${tone.icon}`} aria-hidden="true" />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] font-bold leading-snug text-ink [overflow-wrap:anywhere]">
                      {translateMessage(t, item.title)}
                    </span>
                    <span className="mt-0.5 block text-[11px] leading-snug text-muted [overflow-wrap:anywhere]">
                      {translateMessage(t, item.detail)}
                    </span>
                  </span>
                  <ChevronRight className="size-4 shrink-0 text-dim group-hover:text-gold" aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function KpiStrip({
  items,
  label,
}: {
  items: { label: string; value: string; sub?: string; valueClass?: string }[];
  label: string;
}) {
  return (
    <dl aria-label={label} className="grid grid-cols-2 border border-line bg-panel/70 sm:grid-cols-4">
      {items.map((item, index) => (
        <div
          key={item.label}
          className={`min-w-0 px-3 py-2 ${index % 2 === 1 ? "border-l border-line" : ""} ${index >= 2 ? "border-t border-line sm:border-t-0" : ""} ${index === 2 ? "sm:border-l" : ""}`}
        >
          <dt className="truncate font-mono text-[11px] text-muted">{item.label}</dt>
          <dd className="mt-0.5 flex min-w-0 flex-wrap items-baseline gap-x-1.5">
            <span className={`font-mono text-base font-extrabold tabular-nums ${item.valueClass ?? "text-ink"}`}>
              {item.value}
            </span>
            {item.sub && <span className="font-mono text-[11px] tabular-nums text-dim">{item.sub}</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}
