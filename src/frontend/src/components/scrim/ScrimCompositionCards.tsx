import { Compass, Flame } from "lucide-react";
import { useState } from "react";
import { useLanguage } from "../../i18n/language";
import type { Hero } from "../../types/draft";
import { displayName } from "../../utils/heroNames";
import { COMP_ARCHETYPE_LABELS, type ScrimAdvancedStats } from "../../utils/scrimAdvancedStats";
import { HeroPortrait } from "../HeroPortrait";
import { wrText } from "./scrimCardFormat";
import { CardExpandButton, CollapsibleCard } from "./ScrimCardShell";

export function CompArchetypeCard({
  advanced,
  heroMap,
}: {
  advanced: ScrimAdvancedStats;
  heroMap: Map<string, Hero>;
}) {
  const { t } = useLanguage();
  const [tab, setTab] = useState<"archetype" | "openings">("archetype");
  const [expanded, setExpanded] = useState(false);
  const [matchupsExpanded, setMatchupsExpanded] = useState(false);
  const { archetypeStats, archetypeMatchups, openingDiversityPct, openingEntropyLabel, topOpenings } =
    advanced.compSummary;

  const diversityBadge =
    openingEntropyLabel === "unpredictable"
      ? { text: t("เดายาก / หลากหลาย"), cls: "border-good/50 bg-good/15 text-good" }
      : openingEntropyLabel === "moderate"
        ? { text: t("หลากหลายปานกลาง"), cls: "border-gold/50 bg-gold/15 text-gold" }
        : openingEntropyLabel === "predictable"
          ? { text: t("เดาทางง่าย"), cls: "border-red/50 bg-red/15 text-red" }
          : { text: t("ข้อมูลน้อย"), cls: "border-line bg-panel-2 text-dim" };

  return (
    <CollapsibleCard
      title={t("แผนคอมพ์ทีม & คู่เปิดดราฟต์")}
      icon={<Compass className="size-4 shrink-0 text-gold" />}
    >
      <div role="tablist" aria-label={t("แผนคอมพ์ทีม & คู่เปิดดราฟต์")} className="mb-3 grid grid-cols-2 gap-1.5 border border-line bg-bg p-1">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "archetype"}
          onClick={() => setTab("archetype")}
          className={`flex min-h-8 items-center justify-center gap-1.5 border px-2 py-1.5 font-display text-xs font-bold transition-colors ${
            tab === "archetype"
              ? "border-gold/60 bg-gold/15 text-gold"
              : "border-transparent text-muted hover:text-ink"
          }`}
        >
          <span>{t("แผนคอมพ์ & คู่ชน")}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "openings"}
          onClick={() => setTab("openings")}
          className={`flex min-w-0 min-h-8 items-center justify-center gap-1.5 border px-2 py-1.5 font-display text-xs font-bold transition-colors ${
            tab === "openings"
              ? "border-blue/60 bg-blue/15 text-blue"
              : "border-transparent text-muted hover:text-ink"
          }`}
        >
          <span>{t("คู่เปิดดราฟต์")}</span>
        </button>
      </div>

      {tab === "archetype" ? (
        archetypeStats.length === 0 ? (
          <p className="text-xs text-dim">{t("ต้องมีเกมที่เลือกครบ 5 ตัวเพื่อจำแนกสไตล์คอมพ์")}</p>
        ) : (
          <div className="space-y-3">
            <ul className="space-y-1.5">
              {archetypeStats.map((arch) => (
                <li key={arch.key} className="border border-line bg-bg px-2.5 py-2 text-xs">
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <span className="font-semibold text-ink">{t(COMP_ARCHETYPE_LABELS[arch.key])}</span>
                    <span className="font-mono tabular-nums">
                      <strong className={arch.wrPct !== null && arch.wrPct >= 50 ? "text-good" : "text-red"}>
                        {wrText(arch.wins, arch.decided)}
                      </strong>{" "}
                      <span className="text-dim">
                        ({arch.wins}W-{arch.losses}L · {arch.sharePct.toFixed(0)}%)
                      </span>
                    </span>
                  </div>
                  <div className="h-1.5 w-full bg-panel-2">
                    <div
                      className={arch.wrPct !== null && arch.wrPct >= 50 ? "h-full bg-good/80" : "h-full bg-gold/80"}
                      style={{ width: `${arch.sharePct}%` }}
                    />
                  </div>
                </li>
              ))}
            </ul>

            {archetypeMatchups.length > 0 && (
              <div className="border-t border-line pt-2.5">
                <p className="mb-2 font-mono text-[11px] font-bold text-gold">{t("คอมพ์เราเจอคอมพ์คู่แข่ง (≥2 เกม)")}</p>
                <div
                  className={`grid grid-cols-1 gap-1.5 sm:grid-cols-2 ${matchupsExpanded ? "max-h-80 overflow-y-auto pr-1" : ""}`}
                >
                  {(matchupsExpanded ? archetypeMatchups : archetypeMatchups.slice(0, 6)).map((m) => (
                    <div
                      key={`${m.ourArchetype}-${m.enemyArchetype}`}
                      className="flex items-center justify-between gap-2 border border-line bg-bg px-2 py-1.5 text-[11px]"
                    >
                      <span className="min-w-0 truncate text-ink">
                        {t(COMP_ARCHETYPE_LABELS[m.ourArchetype])} <span className="text-dim">vs</span>{" "}
                        {t(COMP_ARCHETYPE_LABELS[m.enemyArchetype])}
                      </span>
                      <span className="shrink-0 font-mono tabular-nums">
                        <strong className={m.wrPct !== null && m.wrPct >= 50 ? "text-good" : "text-red"}>
                          {wrText(m.wins, m.decided)}
                        </strong>{" "}
                        <span className="text-dim">({m.wins}-{m.losses})</span>
                      </span>
                    </div>
                  ))}
                </div>
                <CardExpandButton
                  expanded={matchupsExpanded}
                  totalCount={archetypeMatchups.length}
                  previewLimit={6}
                  onToggle={() => setMatchupsExpanded((v) => !v)}
                />
              </div>
            )}
          </div>
        )
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border border-line bg-bg px-3 py-2">
            <div>
              <p className="font-mono text-[11px] text-muted">{t("ความหลากหลายในการเปิดดราฟต์ Phase 1")}</p>
              <p className="font-mono text-lg font-extrabold tabular-nums text-ink">
                {openingDiversityPct.toFixed(0)}%{" "}
                <span className="text-xs font-normal text-dim">
                  ({advanced.compSummary.uniqueOpeningCount} {t("ตัวที่เคยเปิด P1–P3")})
                </span>
              </p>
            </div>
            <span className={`border px-2 py-0.5 font-display text-xs font-bold ${diversityBadge.cls}`}>
              {diversityBadge.text}
            </span>
          </div>

          {topOpenings.length === 0 ? (
            <p className="text-xs text-dim">{t("ยังไม่มีคู่เปิดเกม (2 ตัวแรก) ที่ถูกใช้ซ้ำอย่างน้อย 2 เกม")}</p>
          ) : (
            <>
              <ul className={expanded ? "max-h-72 space-y-1.5 overflow-y-auto pr-1" : "space-y-1.5"}>
                {(expanded ? topOpenings : topOpenings.slice(0, 6)).map((op) => (
                  <li key={`${op.a}-${op.b}`} className="flex items-center justify-between gap-2 border border-line bg-bg px-2.5 py-1.5 text-xs">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <div className="size-5 shrink-0 overflow-hidden border border-line">
                        <HeroPortrait name={op.a} hero={heroMap.get(op.a)} />
                      </div>
                      <div className="size-5 shrink-0 overflow-hidden border border-line">
                        <HeroPortrait name={op.b} hero={heroMap.get(op.b)} />
                      </div>
                      <span className="truncate font-semibold text-ink">
                        {displayName(op.a)} + {displayName(op.b)}
                      </span>
                    </div>
                    <span className="shrink-0 font-mono tabular-nums">
                      <span className="text-muted">{op.games}g · </span>
                      <strong className={op.wrPct !== null && op.wrPct >= 50 ? "text-good" : "text-red"}>
                        {wrText(op.wins, op.decided)}
                      </strong>{" "}
                      <span className="text-[10px] text-dim">({op.wins}-{op.losses})</span>
                    </span>
                  </li>
                ))}
              </ul>
              <CardExpandButton
                expanded={expanded}
                totalCount={topOpenings.length}
                previewLimit={6}
                onToggle={() => setExpanded((v) => !v)}
              />
            </>
          )}
        </div>
      )}
    </CollapsibleCard>
  );
}

export function TrioSynergyCard({
  advanced,
  heroMap,
}: {
  advanced: ScrimAdvancedStats;
  heroMap: Map<string, Hero>;
}) {
  const { t } = useLanguage();
  const [tab, setTab] = useState<"core" | "all">("core");
  const [expanded, setExpanded] = useState(false);

  const list = tab === "core" ? advanced.trioSummary.coreAxisTrios : advanced.trioSummary.allTrios;
  const previewLimit = 6;
  const visible = expanded ? list : list.slice(0, previewLimit);

  return (
    <CollapsibleCard
      title={t("สามประสานคุมเกม")}
      icon={<Flame className="size-4 shrink-0 text-gold" />}
      badge={
        list.length > 0 ? <span className="font-mono text-[11px] text-dim">({list.length})</span> : undefined
      }
    >
      <div role="tablist" aria-label={t("สามประสานคุมเกม")} className="mb-3 grid grid-cols-2 gap-1.5 border border-line bg-bg p-1">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "core"}
          onClick={() => setTab("core")}
          className={`flex min-h-8 items-center justify-center gap-1.5 border px-2 py-1.5 font-display text-xs font-bold transition-colors ${
            tab === "core"
              ? "border-gold/60 bg-gold/15 text-gold"
              : "border-transparent text-muted hover:text-ink"
          }`}
        >
          <span>{t("ป่า + เมจ + โรม")}</span>
          <span className="font-mono text-[11px] tabular-nums opacity-85">({advanced.trioSummary.coreAxisTrios.length})</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "all"}
          onClick={() => setTab("all")}
          className={`flex min-h-8 items-center justify-center gap-1.5 border px-2 py-1.5 font-display text-xs font-bold transition-colors ${
            tab === "all"
              ? "border-good/60 bg-good/15 text-good"
              : "border-transparent text-muted hover:text-ink"
          }`}
        >
          <span>{t("คอมโบ 3 ตัวทั้งหมด")}</span>
          <span className="font-mono text-[11px] tabular-nums opacity-85">({advanced.trioSummary.allTrios.length})</span>
        </button>
      </div>

      {list.length === 0 ? (
        <p className="text-xs text-dim">
          {t(tab === "core" ? "ยังไม่มีชุดแกน JGL+MID+SUP ที่เล่นซ้ำอย่างน้อย 2 เกม" : "ยังไม่มีข้อมูลคอมโบ 3 ตัวเพียงพอ")}
        </p>
      ) : (
        <>
          <ul className={expanded ? "grid max-h-96 grid-cols-1 gap-2 overflow-y-auto pr-1 lg:grid-cols-2" : "grid grid-cols-1 gap-2 lg:grid-cols-2"}>
            {visible.map((trio) => (
              <li
                key={trio.heroes.join("-")}
                className="flex flex-wrap items-center justify-between gap-2 border border-line bg-bg px-2.5 py-2 text-xs"
              >
                <div className="flex min-w-0 items-center gap-1.5">
                  {trio.heroes.map((h) => (
                    <div key={h} className="size-6 shrink-0 overflow-hidden border border-line">
                      <HeroPortrait name={h} hero={heroMap.get(h)} />
                    </div>
                  ))}
                  <span className="truncate font-semibold text-ink">
                    {trio.heroes.map((h) => displayName(h)).join(" + ")}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-2 font-mono tabular-nums">
                  <span className={`font-bold ${trio.deltaVsTeamPct >= 0 ? "text-good" : "text-red"}`}>
                    {(trio.bayesianWr * 100).toFixed(1)}%
                  </span>
                  <span className="text-ink">{wrText(trio.wins, trio.decided)}</span>
                  <span className="text-[11px] text-dim">
                    ({trio.wins}W-{trio.losses}L)
                  </span>
                </div>
              </li>
            ))}
          </ul>
          <CardExpandButton
            expanded={expanded}
            totalCount={list.length}
            previewLimit={previewLimit}
            onToggle={() => setExpanded((v) => !v)}
          />
        </>
      )}
    </CollapsibleCard>
  );
}
