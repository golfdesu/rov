import { Loader2, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { isAbortError } from "../api/client";
import { getHeroCounters, type DuelVerdict, type HeroCounters, type HeroItemTip, type HeroPairing } from "../api/heroCounters";
import { useLanguage } from "../i18n/language";
import type { Hero } from "../types/draft";
import { LANE_SHORT } from "../utils/draft";
import { displayName } from "../utils/heroNames";
import { Alert } from "./Alert";
import { HeroPortrait } from "./HeroPortrait";
import { Modal } from "./Modal";
import { StableButtonLabel } from "./StableButtonLabel";

interface HeroCounterModalProps {
  hero: string;
  heroMap: Map<string, Hero>;
  onSelectHero: (hero: string) => void;
  onClose: () => void;
}

type Outcome = { key: string; data?: HeroCounters };

const HEADING = "font-display text-sm font-bold text-ink";
const NOTE = "text-[11px] leading-snug text-muted";
const VERDICT: Record<DuelVerdict, { label: string; tone: string }> = {
  ahead: { label: "ได้เปรียบ", tone: "text-good" },
  even: { label: "สูสี", tone: "text-muted" },
  behind: { label: "เสียเปรียบ", tone: "text-red" },
};

/** Counters, good matchups, partners, duels and items of one hero: the facts of the public /counter page. */
export function HeroCounterModal({ hero, heroMap, onSelectHero, onClose }: HeroCounterModalProps) {
  const { language, t } = useLanguage();
  const titleId = useId();
  const topRef = useRef<HTMLElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const key = `${attempt}:${hero}`;

  useEffect(() => {
    const controller = new AbortController();
    getHeroCounters(hero, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setOutcome({ key, data });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted && !isAbortError(error)) setOutcome({ key });
      });
    return () => controller.abort();
  }, [hero, key]);

  useEffect(() => {
    topRef.current?.scrollIntoView({ block: "start" });
  }, [hero]);

  const current = outcome?.key === key ? outcome : null;
  const data = current?.data;
  const name = displayName(hero);
  const laneNames = (lanes: readonly string[]) => lanes.map((lane) => t(LANE_SHORT[lane]?.th ?? lane)).join(" / ");
  const tier = data?.tier ?? heroMap.get(hero)?.tier;

  const pairings = (title: string, note: string, rows: HeroPairing[]) => (
    <section className="min-w-0 space-y-1.5">
      <h3 className={HEADING}>{title}</h3>
      <p className={NOTE}>{note}</p>
      {rows.length === 0 ? (
        <p className="border border-line p-3 text-xs text-muted">{t("ข้อมูลยังไม่พอ")}</p>
      ) : (
        <ol className="divide-y divide-line border border-line bg-bg/40">
          {rows.map((row) => (
            <li key={row.hero}>
              <button type="button" onClick={() => onSelectHero(row.hero)}
                className="flex w-full min-w-0 items-center gap-2 p-1.5 text-left transition-colors hover:bg-panel-2 focus-visible:outline-2 focus-visible:outline-gold">
                <span className="size-9 shrink-0 overflow-hidden border border-line">
                  <HeroPortrait name={row.hero} hero={heroMap.get(row.hero)} alt="" />
                </span>
                <span className="min-w-0 flex-1 text-xs leading-tight font-semibold wrap-anywhere text-ink">{displayName(row.hero)}</span>
                <span className="shrink-0 text-right">
                  <span className="block font-mono text-sm leading-tight font-bold text-good tabular-nums">{((100 * row.wins) / row.games).toFixed(0)}%</span>
                  <span className="block text-[11px] leading-tight text-muted">{t("ชนะ {0}/{1} เกม", row.wins, row.games)}</span>
                </span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </section>
  );

  const items = (title: string, lead: "เหมาะกับ {0}" | "ใช้ตอนเจอ {0}", tips: HeroItemTip[]) => tips.length > 0 && (
    <div className="min-w-0 space-y-1">
      <h4 className="text-xs font-semibold text-ink">{title}</h4>
      <ul className="space-y-1">
        {tips.map((tip) => (
          <li key={`${tip.item}:${tip.reason}`} className="border border-line bg-bg/40 p-2 text-xs leading-snug wrap-anywhere">
            <b className="text-gold">{tip.item}</b>
            <span className="block text-ink">{t(tip.reason)}</span>
            <span className="block text-muted">{t(lead, tip.heroes.map(displayName).join(", "))}</span>
          </li>
        ))}
      </ul>
    </div>
  );

  return (
    <Modal labelledBy={titleId} className="max-w-4xl" onClose={onClose}>
      {(requestClose) => (
        <>
          <span ref={topRef} aria-hidden="true" />
          <header className="sticky top-0 z-10 flex shrink-0 items-center gap-2.5 border-b border-line bg-panel px-3 py-2 sm:px-4">
            <span className="size-10 shrink-0 overflow-hidden border border-line">
              <HeroPortrait name={hero} hero={heroMap.get(hero)} alt="" />
            </span>
            <div className="min-w-0 flex-1">
              <h2 id={titleId} className="font-display text-sm leading-tight font-bold wrap-anywhere text-ink sm:text-base">{name}</h2>
              <p className="text-xs text-muted">{[tier && `Tier ${tier}`, data && laneNames(data.lanes)].filter(Boolean).join(" · ")}</p>
            </div>
            <button type="button" onClick={() => requestClose()} aria-label={t("ปิด")}
              className="inline-flex size-8 shrink-0 items-center justify-center text-muted hover:bg-panel-2 hover:text-ink">
              <X size={18} aria-hidden="true" />
            </button>
          </header>

          {!data ? (
            <div className="min-h-96 p-3 sm:p-4">
              {current ? (
                <Alert className="flex flex-wrap items-center justify-between gap-2">
                  <span>{t("โหลดข้อมูลไม่สำเร็จ")}</span>
                  <button type="button" onClick={() => setAttempt((value) => value + 1)} className="min-h-8 border border-line-strong px-3 text-ink">
                    <StableButtonLabel message="ลองอีกครั้ง" />
                  </button>
                </Alert>
              ) : (
                <p role="status" className="flex min-h-40 items-center justify-center gap-2 text-sm text-muted">
                  <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                  {t("กำลังโหลด…")}
                </p>
              )}
            </div>
          ) : (
            <div data-hero-counters={data.hero} className="space-y-4 p-3 sm:p-4">
              <div className="space-y-1.5">
                <dl className="grid grid-cols-2 gap-px border border-line bg-line sm:grid-cols-4">
                  {([
                    ["Win Rate", data.win_pct === null ? "–" : `${data.win_pct.toFixed(1)}%`],
                    ["Pick", `${data.pick_pct.toFixed(1)}%`],
                    ["Ban", `${data.ban_pct.toFixed(1)}%`],
                    [t("เกมที่หยิบ"), data.picks.toLocaleString("en-US")],
                  ] as const).map(([label, value]) => (
                    <div key={label} className="min-w-0 bg-panel px-3 py-1.5">
                      <dt className="text-[11px] text-muted">{label}</dt>
                      <dd className="font-mono text-base font-bold text-ink tabular-nums">{value}</dd>
                    </div>
                  ))}
                </dl>
                <p className={NOTE}>
                  {t(
                    "จากเกมโปรลีก {0} เกม ถึง {1}",
                    data.games.toLocaleString("en-US"),
                    data.last_game
                      ? new Date(`${data.last_game}T00:00:00`).toLocaleDateString(language === "en" ? "en-GB" : "th-TH-u-ca-gregory", { day: "numeric", month: "short", year: "numeric" })
                      : data.last_year,
                  )}
                </p>
              </div>

              <div className="grid gap-4 md:grid-cols-3">
                {pairings(t("ตัวแก้ทาง {0}", name), t("อัตราชนะของฮีโร่เหล่านี้ตอนเจอ {0}", name), data.counters)}
                {pairings(t("{0} ชนะทางใคร", name), t("อัตราชนะของ {0} ตอนเจอฮีโร่เหล่านี้", name), data.strong_against)}
                {pairings(t("คู่หูของ {0}", name), t("อัตราชนะเมื่ออยู่ทีมเดียวกับ {0}", name), data.allies)}
              </div>

              {data.duels.length > 0 && (
                <section className="min-w-0 space-y-1.5">
                  <h3 className={HEADING}>{t("{0} ดวล 1v1 เลนเดียวกัน", name)}</h3>
                  <p className={NOTE}>{t("ผลจำลองจากสเตตัสและสกิล ไม่ใช่สถิติจากเกมจริง")}</p>
                  <table className="w-full table-fixed border border-line text-xs">
                    <thead className="bg-panel-2 text-muted">
                      <tr>
                        <th scope="col" className="w-[34%] px-2 py-1.5 text-left font-semibold">{t("เจอกับ")}</th>
                        {["Lv.4", "Lv.10", "Lv.15"].map((level) => <th key={level} scope="col" className="px-1 py-1.5 font-semibold">{level}</th>)}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {data.duels.map((duel) => (
                        <tr key={duel.opponent}>
                          <th scope="row" className="p-0 text-left font-semibold text-ink">
                            <button type="button" onClick={() => onSelectHero(duel.opponent)} className="min-h-8 w-full px-2 text-left wrap-anywhere hover:text-gold">
                              {displayName(duel.opponent)}
                            </button>
                          </th>
                          {duel.verdicts.map((verdict, index) => (
                            <td key={index} className={`px-1 text-center ${VERDICT[verdict].tone}`}>{t(VERDICT[verdict].label)}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </section>
              )}

              {(data.items_against.length > 0 || data.items_for.length > 0) && (
                <section className="min-w-0 space-y-1.5">
                  <h3 className={HEADING}>{t("ไอเทมแก้ทาง")}</h3>
                  <p className={NOTE}>{t("ไอเทมที่พลิกผลดวลจำลองที่ Lv.15 จากแพ้เป็นชนะ")}</p>
                  <div className="grid gap-3 md:grid-cols-2">
                    {items(t("ไอเทมที่ใช้แก้ {0}", name), "เหมาะกับ {0}", data.items_against)}
                    {items(t("ไอเทมที่ {0} ใช้แก้คู่ที่เสียเปรียบ", name), "ใช้ตอนเจอ {0}", data.items_for)}
                  </div>
                </section>
              )}
            </div>
          )}
        </>
      )}
    </Modal>
  );
}
