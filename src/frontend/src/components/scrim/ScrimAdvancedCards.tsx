import {
  Activity,
  Crosshair,
  Layers,
  Repeat,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import { useMemo, useState } from "react";
import { useLanguage } from "../../i18n/language";
import type { Hero } from "../../types/draft";
import { LANE_SHORT } from "../../utils/draft";
import { displayName } from "../../utils/heroNames";
import { type ScrimAdvancedStats, type SqueezeRiskLevel } from "../../utils/scrimAdvancedStats";
import { HeroPortrait } from "../HeroPortrait";
import { LaneIcon } from "../LaneIcon";
import { wrText } from "./scrimCardFormat";
import { CardExpandButton, CollapsibleCard } from "./ScrimCardShell";

export { CollapsibleCard } from "./ScrimCardShell";
export { CompArchetypeCard, TrioSynergyCard } from "./ScrimCompositionCards";
export { PeriodDiffCard } from "./ScrimPeriodDiffCard";

function riskBadge(risk: SqueezeRiskLevel, t: (m: string) => string) {
  if (risk === "high") {
    return {
      label: t("เสี่ยงโดนบีบสูง"),
      cls: "border-red/50 bg-red/15 text-red",
    };
  }
  if (risk === "medium") {
    return {
      label: t("เสี่ยงปานกลาง"),
      cls: "border-gold/50 bg-gold/15 text-gold",
    };
  }
  if (risk === "low") {
    return {
      label: t("คลังลึก"),
      cls: "border-good/50 bg-good/15 text-good",
    };
  }
  return {
    label: t("ข้อมูลน้อย"),
    cls: "border-line bg-panel-2 text-dim",
  };
}

export function PositionalPoolCard({
  advanced,
  heroMap,
}: {
  advanced: ScrimAdvancedStats;
  heroMap: Map<string, Hero>;
}) {
  const { t } = useLanguage();
  const [expandedLanes, setExpandedLanes] = useState<Set<string>>(() => new Set());
  const toggleExpandedLanes = (key: string) =>
    setExpandedLanes((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const hasLaneData = advanced.positionalPools.some((p) => p.totalPicks > 0);
  const highRiskCount = advanced.positionalPools.filter((p) => p.squeezeRisk === "high").length;

  return (
    <CollapsibleCard
      title={t("คลังฮีโร่ 5 เลน & จุดเสี่ยงโดนบีบแบน")}
      icon={<Layers className="size-4 shrink-0 text-gold" />}
      badge={
        highRiskCount > 0 ? (
          <span className="border border-red/40 bg-red/10 px-1.5 py-0.5 font-mono text-[10px] font-bold text-red">
            {t("เลนเสี่ยงสูง {0} เลน", highRiskCount)}
          </span>
        ) : undefined
      }
    >
      {!hasLaneData ? (
        <p className="text-xs text-dim">{t("ยังไม่มีข้อมูลตำแหน่งเลนของฮีโร่ในชุดเกมนี้")}</p>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {advanced.positionalPools.map((pool) => {
            const badge = riskBadge(pool.squeezeRisk, t);
            const short = LANE_SHORT[pool.lane];
            return (
              <div key={pool.lane} className="flex flex-col justify-between border border-line bg-bg p-3">
                <div>
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <LaneIcon lane={pool.lane} className="size-4 text-gold" />
                      <span className="font-mono text-xs font-bold text-ink">{short?.en ?? pool.lane}</span>
                      <span className="text-[11px] text-dim">{t(short?.th ?? "")}</span>
                    </div>
                    <span className={`border px-1.5 py-0.5 font-mono text-[10px] font-bold ${badge.cls}`}>
                      {badge.label}
                    </span>
                  </div>

                  <div className="mb-2 flex items-baseline justify-between font-mono text-xs tabular-nums">
                    <div>
                      <strong className="text-lg text-ink">{pool.uniqueHeroes}</strong>{" "}
                      <span className="text-[11px] text-dim">{t("ตัว")}</span>
                    </div>
                    <div className="text-right text-[11px] text-muted">
                      {t("ตัวหลัก")} <strong className="text-gold">{pool.effectivePool.toFixed(1)}</strong> ·{" "}
                      <span>{pool.totalPicks}g</span>
                    </div>
                  </div>

                  <div className="mb-2.5 space-y-1">
                    <div className="h-1.5 w-full bg-panel-2">
                      <div
                        className={
                          pool.squeezeRisk === "high"
                            ? "h-full bg-red"
                            : pool.squeezeRisk === "medium"
                              ? "h-full bg-gold"
                              : "h-full bg-good"
                        }
                        style={{ width: `${pool.evennessPct}%` }}
                      />
                    </div>
                    <div className="flex justify-between font-mono text-[10px] text-dim">
                      <span>{t("กระจาย {0}%", pool.evennessPct.toFixed(0))}</span>
                      <span>{t("ตัวหลัก {0}%", pool.topHeroSharePct.toFixed(0))}</span>
                    </div>
                  </div>
                </div>

                {pool.topHeroes.length === 0 ? (
                  <p className="text-[11px] text-dim">—</p>
                ) : (
                  <div>
                    <ul
                      className={`space-y-1 border-t border-line/70 pt-2 ${expandedLanes.has(pool.lane) ? "max-h-64 overflow-y-auto pr-1" : ""}`}
                    >
                      {(expandedLanes.has(pool.lane) ? pool.topHeroes : pool.topHeroes.slice(0, 3)).map((h) => (
                        <li key={`${pool.lane}-${h.hero}`} className="flex items-center justify-between gap-1.5 text-[11px]">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <div className="size-5 shrink-0 overflow-hidden border border-line">
                              <HeroPortrait name={h.hero} hero={heroMap.get(h.hero)} />
                            </div>
                            <span className="truncate font-semibold text-ink">{displayName(h.hero)}</span>
                          </div>
                          <span className="shrink-0 font-mono tabular-nums text-muted">
                            {h.games}g ·{" "}
                            <strong className={h.decided > 0 && h.wins / h.decided >= 0.5 ? "text-good" : "text-ink"}>
                              {wrText(h.wins, h.decided)}
                            </strong>
                          </span>
                        </li>
                      ))}
                    </ul>
                    <CardExpandButton
                      expanded={expandedLanes.has(pool.lane)}
                      totalCount={pool.topHeroes.length}
                      previewLimit={3}
                      onToggle={() => toggleExpandedLanes(pool.lane)}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </CollapsibleCard>
  );
}

export function FlexEffectivenessCard({
  advanced,
  heroMap,
}: {
  advanced: ScrimAdvancedStats;
  heroMap: Map<string, Hero>;
}) {
  const { t } = useLanguage();
  const [expanded, setExpanded] = useState(false);
  const { flexHeroes, withFlexGames, withFlexWins, withFlexDecided, withoutFlexGames, withoutFlexWins, withoutFlexDecided } =
    advanced.flexSummary;
  const previewLimit = 6;
  const visible = expanded ? flexHeroes : flexHeroes.slice(0, previewLimit);

  return (
    <CollapsibleCard
      title={t("สถิติตัว Flex")}
      icon={<Repeat className="size-4 shrink-0 text-blue" />}
      badge={
        flexHeroes.length > 0 ? (
          <span className="font-mono text-[11px] text-dim">({flexHeroes.length})</span>
        ) : undefined
      }
    >
      {flexHeroes.length === 0 ? (
        <p className="text-xs text-dim">
          {t("ยังไม่พบฮีโร่ที่ถูกโยกเล่นอย่างน้อย 2 เลนในขอบเขตนี้")}
        </p>
      ) : (
        <>
          <div className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div className="flex items-center justify-between border border-blue/35 bg-blue/10 px-3 py-2 text-xs">
              <span className="font-semibold text-ink">{t("เกมที่มีตัว Flex ร่วมทีม")}</span>
              <span className="font-mono tabular-nums">
                <strong className="text-blue">{wrText(withFlexWins, withFlexDecided)}</strong>{" "}
                <span className="text-dim">({withFlexGames}g)</span>
              </span>
            </div>
            <div className="flex items-center justify-between border border-line bg-bg px-3 py-2 text-xs">
              <span className="text-muted">{t("เกมที่ไม่มีตัว Flex")}</span>
              <span className="font-mono tabular-nums">
                <strong className="text-ink">{wrText(withoutFlexWins, withoutFlexDecided)}</strong>{" "}
                <span className="text-dim">({withoutFlexGames}g)</span>
              </span>
            </div>
          </div>

          <ul className={expanded ? "grid max-h-80 grid-cols-1 gap-2 overflow-y-auto pr-1 md:grid-cols-2 xl:grid-cols-3" : "grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3"}>
            {visible.map((fh) => (
              <li key={fh.hero} className="flex flex-col gap-1.5 border border-line bg-bg px-2.5 py-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <div className="size-6 shrink-0 overflow-hidden border border-line">
                      <HeroPortrait name={fh.hero} hero={heroMap.get(fh.hero)} />
                    </div>
                    <span className="truncate font-semibold text-ink">{displayName(fh.hero)}</span>
                    <span className="border border-blue/40 bg-blue/10 px-1 py-0.5 font-mono text-[9px] font-bold text-blue">
                      FLEX {fh.laneBreakdown.length}
                    </span>
                  </div>
                  <span className="shrink-0 font-mono tabular-nums">
                    <strong className={fh.wrPct !== null && fh.wrPct >= 50 ? "text-good" : "text-red"}>
                      {wrText(fh.wins, fh.decided)}
                    </strong>{" "}
                    <span className="text-dim">({fh.wins}W-{fh.losses}L)</span>
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {fh.laneBreakdown.map((lb) => (
                    <span
                      key={`${fh.hero}-${lb.lane}`}
                      className="inline-flex items-center gap-1 border border-line bg-panel px-1.5 py-0.5 font-mono text-[10px] text-muted"
                    >
                      <LaneIcon lane={lb.lane} className="size-3 text-gold" />
                      <span>{LANE_SHORT[lb.lane]?.en ?? lb.lane}</span>
                      <strong className="text-ink">{lb.games}g</strong>
                      <span className={lb.wrPct !== null && lb.wrPct >= 50 ? "text-good" : "text-dim"}>
                        ({wrText(lb.wins, lb.decided)})
                      </span>
                    </span>
                  ))}
                </div>
              </li>
            ))}
          </ul>

          <CardExpandButton
            expanded={expanded}
            totalCount={flexHeroes.length}
            previewLimit={previewLimit}
            onToggle={() => setExpanded((v) => !v)}
          />
        </>
      )}
    </CollapsibleCard>
  );
}

export function BlindCounterSlotCard({
  advanced,
  heroMap,
}: {
  advanced: ScrimAdvancedStats;
  heroMap: Map<string, Hero>;
}) {
  const { t } = useLanguage();
  const [tab, setTab] = useState<"blind" | "slots">("blind");
  const [onlyBothPhases, setOnlyBothPhases] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [expandedSlots, setExpandedSlots] = useState<Set<string>>(() => new Set());
  const toggleExpandedSlots = (key: string) =>
    setExpandedSlots((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const filteredBlind = useMemo(() => {
    const list = onlyBothPhases
      ? advanced.blindCounterHeroes.filter((h) => h.p1Games > 0 && h.p2Games > 0)
      : advanced.blindCounterHeroes;
    return list;
  }, [advanced.blindCounterHeroes, onlyBothPhases]);

  const previewLimit = 7;
  const visibleBlind = expanded ? filteredBlind : filteredBlind.slice(0, previewLimit);

  return (
    <CollapsibleCard
      title={t("หยิบเปิด vs แก้ทาง & สถิติตามช่องดราฟต์")}
      icon={<Crosshair className="size-4 shrink-0 text-gold" />}
    >
      <div role="tablist" aria-label={t("Blind Pick vs Counter Pick & สถิติตาม Pick Slot")} className="mb-3 grid grid-cols-2 gap-1.5 border border-line bg-bg p-1">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "blind"}
          onClick={() => setTab("blind")}
          className={`flex min-h-8 items-center justify-center gap-1.5 border px-2 font-display text-xs font-bold transition-colors ${
            tab === "blind"
              ? "border-gold/60 bg-gold/15 text-gold"
              : "border-transparent text-muted hover:text-ink"
          }`}
        >
          <span>{t("เทียบ Blind vs Counter")}</span>
          <span className="font-mono text-[11px] tabular-nums opacity-85">({advanced.blindCounterHeroes.length})</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "slots"}
          onClick={() => setTab("slots")}
          className={`flex min-h-8 items-center justify-center gap-1.5 border px-2 font-display text-xs font-bold transition-colors ${
            tab === "slots"
              ? "border-blue/60 bg-blue/15 text-blue"
              : "border-transparent text-muted hover:text-ink"
          }`}
        >
          <span>{t("ผลงานตาม Pick Slot")}</span>
        </button>
      </div>

      {tab === "blind" ? (
        <>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <span className="font-mono text-dim">{t("เทียบตอนหยิบเปิด (P1–P3) กับหยิบปิด (P4–P5)")}</span>
            <label className="inline-flex min-h-7 cursor-pointer items-center gap-1.5 font-mono text-muted hover:text-ink">
              <input
                type="checkbox"
                className="size-3.5 accent-gold"
                checked={onlyBothPhases}
                onChange={(e) => setOnlyBothPhases(e.target.checked)}
              />
              <span>{t("เฉพาะตัวที่มีทั้ง P1 และ P2")}</span>
            </label>
          </div>
          {filteredBlind.length === 0 ? (
            <p className="text-xs text-dim">{t("ยังไม่มีข้อมูลฮีโร่เพียงพอในโหมดนี้")}</p>
          ) : (
            <>
              <ul className={expanded ? "max-h-96 space-y-1.5 overflow-y-auto pr-1" : "space-y-1.5"}>
                {visibleBlind.map((h) => {
                  const classBadge =
                    h.classification === "blind_safe"
                      ? { text: t("เปิดก่อนคุ้ม"), cls: "border-good/40 bg-good/10 text-good" }
                      : h.classification === "counter_specialist"
                        ? { text: t("ตัวแก้ทาง"), cls: "border-blue/40 bg-blue/10 text-blue" }
                        : h.classification === "blind_risk"
                          ? { text: t("เปิดก่อนเสี่ยง"), cls: "border-red/40 bg-red/10 text-red" }
                          : { text: t("สมดุล"), cls: "border-line bg-panel-2 text-dim" };
                  return (
                    <li key={h.hero} className="flex flex-wrap items-center justify-between gap-2 border border-line bg-bg px-2.5 py-1.5 text-xs">
                      <div className="flex min-w-0 items-center gap-2">
                        <div className="size-6 shrink-0 overflow-hidden border border-line">
                          <HeroPortrait name={h.hero} hero={heroMap.get(h.hero)} />
                        </div>
                        <span className="truncate font-semibold text-ink">{displayName(h.hero)}</span>
                        <span className={`border px-1.5 py-0.5 font-mono text-[10px] font-bold ${classBadge.cls}`}>
                          {classBadge.text}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-2.5 font-mono text-[11px] tabular-nums">
                        <span className="text-muted">
                          P1–3:{" "}
                          <strong className={h.p1WrPct === null ? "text-dim" : h.p1WrPct >= 50 ? "text-good" : "text-red"}>
                            {h.p1WrPct !== null ? `${h.p1WrPct.toFixed(0)}%` : "—"}
                          </strong>{" "}
                          <span className="text-[10px] text-dim">({h.p1Games}g)</span>
                        </span>
                        <span className="text-dim">|</span>
                        <span className="text-muted">
                          P4–5:{" "}
                          <strong className={h.p2WrPct === null ? "text-dim" : h.p2WrPct >= 50 ? "text-good" : "text-red"}>
                            {h.p2WrPct !== null ? `${h.p2WrPct.toFixed(0)}%` : "—"}
                          </strong>{" "}
                          <span className="text-[10px] text-dim">({h.p2Games}g)</span>
                        </span>
                      </div>
                    </li>
                  );
                })}
              </ul>
              <CardExpandButton
                expanded={expanded}
                totalCount={filteredBlind.length}
                previewLimit={previewLimit}
                onToggle={() => setExpanded((v) => !v)}
              />
            </>
          )}
        </>
      ) : (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">
          {advanced.draftSlots.map((slot) => (
            <div key={slot.slot} className="flex flex-col justify-between border border-line bg-bg p-2">
              <div>
                <div className="flex items-center justify-between font-mono text-[11px]">
                  <span className={`font-extrabold ${slot.side === "blue" ? "text-blue" : "text-red"}`}>
                    {slot.slot}
                  </span>
                  <span className="text-[10px] text-dim">P{slot.phase}</span>
                </div>
                <p className={`mt-1 font-mono text-base font-extrabold tabular-nums ${slot.wrPct === null ? "text-dim" : slot.wrPct >= 50 ? "text-good" : "text-red"}`}>
                  {slot.wrPct !== null ? `${slot.wrPct.toFixed(0)}%` : "—"}
                </p>
                <p className="font-mono text-[10px] text-dim">
                  {slot.wins}W-{slot.losses}L ({slot.games}g)
                </p>
              </div>
              <div>
                <div
                  className={`mt-2 space-y-1 border-t border-line/70 pt-1.5 ${expandedSlots.has(slot.slot) ? "max-h-40 overflow-y-auto pr-1" : ""}`}
                >
                  {(expandedSlots.has(slot.slot) ? slot.topHeroes : slot.topHeroes.slice(0, 2)).map((th) => (
                    <div key={`${slot.slot}-${th.hero}`} className="flex items-center gap-1 text-[10px]">
                      <div className="size-4 shrink-0 overflow-hidden border border-line">
                        <HeroPortrait name={th.hero} hero={heroMap.get(th.hero)} />
                      </div>
                      <span className="min-w-0 truncate text-ink">{displayName(th.hero)}</span>
                      <span className="ml-auto shrink-0 font-mono text-dim">{th.count}</span>
                    </div>
                  ))}
              </div>
              <CardExpandButton
                expanded={expandedSlots.has(slot.slot)}
                totalCount={slot.topHeroes.length}
                previewLimit={2}
                onToggle={() => toggleExpandedSlots(slot.slot)}
              />
              </div>
            </div>
          ))}
        </div>
      )}
    </CollapsibleCard>
  );
}

// Re-export icons used only in Section headers when imported by ScrimDashboardView if desired
export { Activity, ShieldAlert, Sparkles };
