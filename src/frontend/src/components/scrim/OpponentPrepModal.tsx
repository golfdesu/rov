import { Check, Copy, Radio, ShieldAlert, Swords, Target, X } from "@keyline-icons/react/sharp";
import { useEffect, useId, useMemo, useState } from "react";
import { getHeroPools, type HeroPoolItem } from "../../api/heroPools";
import { useLanguage } from "../../i18n/language";
import type { Hero, LaneKey } from "../../types/draft";
import { displayName } from "../../utils/heroNames";
import { navigateTo } from "../../utils/navigation";
import {
  buildOpponentPrepPlan,
  formatOpponentPrepText,
  type MustBanReason,
} from "../../utils/opponentPrep";
import type { ScrimAdvancedStats } from "../../utils/scrimAdvancedTypes";
import type { ScrimAnalyticsSummary } from "../../utils/scrimStatsTypes";
import { HeroPortrait } from "../HeroPortrait";
import { LaneIcon } from "../LaneIcon";
import { Modal } from "../Modal";
import { Button } from "../ui/Button";

interface OpponentPrepModalProps {
  open: boolean;
  opponentName: string;
  opponentFilter?: string;
  stats: ScrimAnalyticsSummary;
  advanced: ScrimAdvancedStats;
  heroMap: Map<string, Hero>;
  isAuthenticated: boolean;
  defaultOurTeamName?: string;
  onStartPrepDraft?: (ourTeamName: string, opponentName: string) => void;
  onClose: () => void;
}

const REASON_LABELS: Record<MustBanReason, string> = {
  high_wr: "วินเรตสูง",
  high_pick: "หยิบบ่อย",
  phase1_staple: "เปิดเฟส 1",
  target_banned: "ถูกแบนประจำ",
};

const LANE_LABELS: Record<LaneKey, string> = {
  DS_Lane: "ออฟเลน",
  Jungle: "ป่า",
  Mid: "เมจ",
  Dragon_Lane: "แครี่",
  Roam: "โรม",
};

export function OpponentPrepModal({
  open,
  opponentName,
  opponentFilter,
  stats,
  advanced,
  heroMap,
  isAuthenticated,
  defaultOurTeamName,
  onStartPrepDraft,
  onClose,
}: OpponentPrepModalProps) {
  const { language, t } = useLanguage();
  const titleId = useId();
  const [pools, setPools] = useState<HeroPoolItem[]>([]);
  const [selectedPoolId, setSelectedPoolId] = useState<string>("");
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");

  useEffect(() => {
    if (!open || !isAuthenticated) return;
    const ctrl = new AbortController();
    getHeroPools(ctrl.signal)
      .then((overview) => {
        if (ctrl.signal.aborted) return;
        const all = [...overview.team, ...overview.personal];
        setPools(all);
        setSelectedPoolId((prev) => {
          if (prev && all.some((p) => String(p.id) === prev)) return prev;
          return all[0] ? String(all[0].id) : "";
        });
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setPools([]);
      });
    return () => ctrl.abort();
  }, [open, isAuthenticated]);

  useEffect(() => {
    if (copyState === "idle") return;
    const timer = window.setTimeout(() => setCopyState("idle"), 2000);
    return () => window.clearTimeout(timer);
  }, [copyState]);

  const selectedPool = useMemo(
    () => pools.find((p) => String(p.id) === selectedPoolId) ?? null,
    [pools, selectedPoolId],
  );

  const plan = useMemo(
    () => buildOpponentPrepPlan({ opponentName, stats, advanced, ourPool: selectedPool }),
    [opponentName, stats, advanced, selectedPool],
  );

  const rawOurTeam = (selectedPool?.team_name ?? defaultOurTeamName ?? "").trim();
  const oppNorm = opponentName.trim().toLowerCase();
  const ourTeamName =
    rawOurTeam && rawOurTeam.toLowerCase() !== oppNorm
      ? rawOurTeam
      : oppNorm === "team a"
        ? "TEAM B"
        : "TEAM A";
  const scopedOpponent = opponentFilter && opponentFilter !== "ALL" ? opponentFilter : null;

  if (!open) return null;

  async function handleCopy() {
    const text = formatOpponentPrepText(plan, language, ourTeamName);
    try {
      await navigator.clipboard.writeText(text);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  }

  return (
    <Modal labelledBy={titleId} className="clip-chamfer-sm max-w-3xl overflow-hidden" onClose={onClose}>
      {(requestClose) => (
        <>
          <header className="flex items-start justify-between gap-3 border-b border-line px-4 py-3 sm:px-5">
            <div className="flex min-w-0 items-center gap-2.5">
              <Target className="size-5 shrink-0 text-gold" aria-hidden="true" />
              <div className="min-w-0">
                <h2 id={titleId} className="truncate font-brand text-base font-bold tracking-wide text-ink">
                  {t("แผนรับมือคู่แข่ง")} · {opponentName}
                </h2>
                <p className="font-mono text-[11px] tabular-nums text-dim">
                  {t("วิเคราะห์จาก {0} เกม", plan.totalGames)}
                  {scopedOpponent ? ` · ${t("กำลังกรองเฉพาะเกมที่เจอ {0}", scopedOpponent)}` : ""}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => requestClose()}
              aria-label={t("ปิดหน้าต่าง")}
              className="clip-chamfer-sm grid size-8 shrink-0 place-items-center text-muted transition-colors hover:bg-panel-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-gold"
            >
              <X className="size-4" aria-hidden="true" />
            </button>
          </header>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 sm:p-5">
            {pools.length > 0 && (
              <label className="grid min-w-0 gap-1 sm:max-w-xs">
                <span className="font-display text-[11px] font-semibold text-muted">
                  {t("เทียบกับ Hero Pool ของทีมเรา")}
                </span>
                <select
                  value={selectedPoolId}
                  onChange={(e) => setSelectedPoolId(e.target.value)}
                  className="clip-chamfer-sm min-h-9 min-w-0 w-full border border-transparent bg-panel-2 px-2.5 font-display text-xs font-semibold text-ink focus-visible:outline-2 focus-visible:outline-gold"
                >
                  <option value="">{t("ไม่ใช้ Hero Pool")}</option>
                  {pools.map((pool) => (
                    <option key={pool.id} value={String(pool.id)}>
                      {pool.team_name} ({pool.scope === "team" ? t("ทีม") : t("ส่วนตัว")})
                    </option>
                  ))}
                </select>
              </label>
            )}

            {/* 1. Top 3 Must-Ban */}
            <section className="space-y-2">
              <h3 className="flex items-center gap-1.5 font-brand text-xs font-bold uppercase tracking-wider text-red">
                <ShieldAlert className="size-3.5 shrink-0" aria-hidden="true" />
                <span>{t("Top 3 ต้องแบน")}</span>
              </h3>
              {plan.mustBans.length === 0 ? (
                <p className="clip-chamfer-sm bg-panel-2 px-3 py-2.5 text-xs text-muted">{t("ข้อมูลเกมยังไม่พอสำหรับแนะนำการแบน")}</p>
              ) : (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  {plan.mustBans.map((item, idx) => (
                    <div key={item.hero} className="flex min-w-0 flex-col clip-chamfer surface-card border border-line/60 gap-2 bg-panel-2 p-3">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className="font-mono text-xs font-bold tabular-nums text-red">#{idx + 1}</span>
                        <div className="clip-chamfer-sm size-9 shrink-0 overflow-hidden bg-bg">
                          <HeroPortrait name={item.hero} hero={heroMap.get(item.hero)} />
                        </div>
                        <div className="min-w-0">
                          <p className="truncate font-brand text-sm font-bold text-ink">{displayName(item.hero)}</p>
                          <p className="font-mono text-[11px] tabular-nums text-muted">
                            {item.games}g · {item.winRatePct !== null ? `${item.winRatePct.toFixed(0)}%` : "—"}
                          </p>
                        </div>
                      </div>
                      {item.reasons.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {item.reasons.slice(0, 2).map((reason) => (
                            <span key={reason} className="clip-chamfer-sm border border-transparent bg-red/12 px-1.5 py-0.5 font-display text-[10px] font-semibold text-red">
                              {t(REASON_LABELS[reason])}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* 2. Phase 1 Comfort & Openings */}
            {plan.phase1Comfort.length > 0 && (
              <section className="space-y-2">
                <h3 className="font-brand text-xs font-bold uppercase tracking-wider text-gold">
                  {t("ตัวเปิดเฟส 1 ที่ต้องเตรียมรับมือ")}
                </h3>
                <div className="flex flex-wrap gap-2">
                  {plan.phase1Comfort.map((item) => (
                    <div key={item.hero} className="flex min-w-0 items-center clip-chamfer-sm gap-2 bg-panel-2 px-2.5 py-1.5">
                      <div className="clip-chamfer-sm size-7 shrink-0 overflow-hidden bg-bg">
                        <HeroPortrait name={item.hero} hero={heroMap.get(item.hero)} />
                      </div>
                      <div className="min-w-0">
                        <p className="font-brand truncate text-xs font-bold text-ink">{displayName(item.hero)}</p>
                        <p className="font-mono text-[10px] tabular-nums text-dim">
                          P1: {item.phase1Count} · {item.winRatePct !== null ? `${item.winRatePct.toFixed(0)}%` : "—"}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
                {plan.topOpenings.length > 0 && (
                  <p className="text-[11px] text-muted">
                    {t("คู่เปิดที่เจอบ่อย")}:{" "}
                    <span className="text-ink">
                      {plan.topOpenings
                        .map((o) => `${displayName(o.a)} + ${displayName(o.b)} (${o.games})`)
                        .join(" · ")}
                    </span>
                  </p>
                )}
              </section>
            )}

            {/* 3. Lane Squeeze & Pool Overlap */}
            {plan.laneSqueeze.length > 0 && (
              <section className="space-y-2">
                <h3 className="font-brand text-xs font-bold uppercase tracking-wider text-ink">
                  {t("เลนเสี่ยงโดนบีบและพูลทีมเรา")}
                </h3>
                <div className="grid gap-2">
                  {plan.laneSqueeze.map((item) => (
                    <div key={item.lane} className="grid clip-chamfer surface-card border border-line/60 min-w-0 gap-1.5 bg-panel-2 p-3 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 font-display font-bold text-ink">
                          <LaneIcon lane={item.lane} className="size-3.5 text-gold" />
                          <span>{t(LANE_LABELS[item.lane])}</span>
                        </span>
                        <span
                          className={`clip-chamfer-sm border border-transparent px-1.5 py-0.5 font-display text-[10px] font-semibold ${
                            item.squeezeRisk === "high" ? "bg-red/15 text-red" : "bg-gold/15 text-gold"
                          }`}
                        >
                          {item.squeezeRisk === "high" ? t("พูลแคบมาก") : t("พูลจำกัด")}
                        </span>
                      </div>
                      <p className="min-w-0 break-words text-muted">
                        {t("คู่แข่งใช้บ่อย")}:{" "}
                        <span className="text-ink">
                          {item.opponentTopHeroes.map((h) => `${displayName(h.hero)} (${h.games})`).join(", ")}
                        </span>
                      </p>
                      {item.contestedHeroes.length > 0 && (
                        <p className="min-w-0 break-words text-gold">
                          {t("ตัวชนกับพูลเรา (แย่งหยิบหรือแบน)")}:{" "}
                          <span className="font-brand font-semibold">{item.contestedHeroes.map(displayName).join(", ")}</span>
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* 4. Flex Watch */}
            {plan.flexWatch.length > 0 && (
              <section className="space-y-1.5">
                <h3 className="font-brand text-xs font-bold uppercase tracking-wider text-muted">
                  {t("ตัวสลับเลนที่ต้องจับตา")}
                </h3>
                <p className="clip-chamfer-sm bg-panel-2 px-3 py-2 text-xs text-ink">
                  {plan.flexWatch.map((h) => `${displayName(h.hero)} (${h.games})`).join(" · ")}
                </p>
              </section>
            )}
          </div>

          <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-bg/60 px-4 py-3 sm:px-5">
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" icon={copyState === "copied" ? Check : Copy} onClick={handleCopy}>
                {copyState === "copied"
                  ? t("คัดลอกแล้ว")
                  : copyState === "failed"
                    ? t("คัดลอกไม่สำเร็จ")
                    : t("คัดลอกแผน")}
              </Button>
              <Button
                size="sm"
                icon={Radio}
                onClick={() => {
                  requestClose();
                  navigateTo("/room");
                }}
              >
                {t("สร้างห้องดราฟต์สด")}
              </Button>
            </div>
            {onStartPrepDraft && (
              <Button
                size="sm"
                variant="primary"
                icon={Swords}
                bold
                onClick={() => {
                  requestClose();
                  onStartPrepDraft(ourTeamName, opponentName);
                }}
              >
                {t("เปิดกระดานดราฟต์")}
              </Button>
            )}
          </footer>
        </>
      )}
    </Modal>
  );
}
