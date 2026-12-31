import { ArrowLeft } from "lucide-react";
import { Spinner } from "./ui/Spinner";
import { Fragment, useEffect, useState, type ReactNode } from "react";
import { isAbortError } from "../api/client";
import { getHeroCounters, type DuelVerdict, type HeroCounters, type HeroItemTip, type HeroPairing } from "../api/heroCounters";
import { useLanguage } from "../i18n/language";
import type { Hero } from "../types/draft";
import { LANE_SHORT } from "../utils/draft";
import { displayName } from "../utils/heroNames";
import { heroPath } from "../utils/heroPages";
import { formatMatchupReasons } from "../utils/matchupReasons";
import { handleSpaLinkClick } from "../utils/navigation";
import { useDropPrerender, usePageMeta } from "../utils/pageMeta";
import { Alert } from "./Alert";
import { HeroPortrait } from "./HeroPortrait";
import { StableButtonLabel } from "./StableButtonLabel";
import { Button, buttonClassName } from "./ui/Button";

interface HeroCounterPageProps {
  hero: string;
  heroMap: Map<string, Hero>;
}

type Outcome = { key: string; data?: HeroCounters };

const HEADING = "font-display text-[15px] font-bold text-ink";
const NOTE = "text-[11px] leading-snug text-muted";
const VERDICT: Record<DuelVerdict, { label: string; tone: string }> = {
  ahead: { label: "ได้เปรียบ", tone: "text-good" },
  even: { label: "สูสี", tone: "text-muted" },
  behind: { label: "เสียเปรียบ", tone: "text-red" },
};

export function HeroLink({ hero, className, children }: { hero: string; className: string; children: ReactNode }) {
  const path = heroPath(hero);
  return (
    <a href={path} onClick={(event) => handleSpaLinkClick(event, path)} data-hero-link={hero} className={className}>
      {children}
    </a>
  );
}

/** Counters, good matchups, partners, duels and items of one hero, at /counter/{slug}. */
export function HeroCounterPage({ hero, heroMap }: HeroCounterPageProps) {
  const { language, t } = useLanguage();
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

  const current = outcome?.key === key ? outcome : null;
  const data = current?.data;
  const name = displayName(hero);
  usePageMeta(t("{0} แพ้ทางใคร? ตัวแก้ทาง RoV จากเกมโปรลีก | MiniDraft", name), heroPath(hero));
  useDropPrerender(current !== null);
  const laneTiers = Object.entries(data?.lane_tiers ?? heroMap.get(hero)?.lane_tiers ?? {});

  const pairings = (title: string, note: string, rows: HeroPairing[], kind: "counters" | "strong" | "allies") => (
    <section className="min-w-0 space-y-1.5">
      <h2 className={HEADING}>{title}</h2>
      <p className={NOTE}>{note}</p>
      {rows.length === 0 ? (
        <p className="border-t border-line/60 py-3 text-xs text-muted">{t("ข้อมูลยังไม่พอ")}</p>
      ) : (
        <ol className="divide-y divide-line/50 border-y border-line/50">
          {rows.map((row) => {
            const isBanCounter = row.ban_lift != null && (row.games < 10 || row.wins * 2 <= row.games);
            const banTip =
              kind === "counters"
                ? t("ทีมโปรที่หยิบ {0} มักแบน {1} ทิ้งก่อน", name, displayName(row.hero))
                : kind === "strong"
                  ? t("ทีมโปรที่หยิบ {0} มักแบน {1} ทิ้งก่อน", displayName(row.hero), name)
                  : undefined;
            const visibleReasons = isBanCounter
              ? (row.reasons ?? []).filter((code) => code !== "pro_ban_counter")
              : row.reasons;
            const reasonText = kind === "allies" ? "" : formatMatchupReasons(visibleReasons, t);
            return (
              <li key={row.hero}>
                <HeroLink hero={row.hero}
                  className="group flex w-full min-w-0 items-center gap-2.5 py-1.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-gold">
                  <span className="size-9 shrink-0 overflow-hidden">
                    <HeroPortrait name={row.hero} hero={heroMap.get(row.hero)} alt="" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] leading-tight font-semibold wrap-anywhere text-ink group-hover:text-gold">{displayName(row.hero)}</span>
                    {reasonText && (
                      <span className="mt-0.5 block text-[11px] leading-snug wrap-anywhere text-muted">{reasonText}</span>
                    )}
                  </span>
                  {isBanCounter ? (
                    <span className="shrink-0 text-right" title={banTip}>
                      <span className="block font-display text-xs leading-tight font-bold text-gold">{t("โปรแบนหนี")}</span>
                      <span className="block text-[11px] leading-tight text-muted">{t("เจอกัน {0} เกม", row.games)}</span>
                    </span>
                  ) : (
                    <span className="shrink-0 text-right">
                      <span className="block font-mono text-sm leading-tight font-bold text-good tabular-nums">
                        {row.games > 0 ? `${((100 * row.wins) / row.games).toFixed(0)}%` : "0%"}
                      </span>
                      <span className="block text-[11px] leading-tight text-muted">{t("ชนะ {0}/{1} เกม", row.wins, row.games)}</span>
                    </span>
                  )}
                </HeroLink>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );

  const items = (title: string, lead: "เหมาะกับ {0}" | "ใช้ตอนเจอ {0}", tips: HeroItemTip[]) => tips.length > 0 && (
    <div className="min-w-0 space-y-1">
      <h3 className="text-xs font-semibold text-ink">{title}</h3>
      <ul className="divide-y divide-line/50 border-y border-line/50">
        {tips.map((tip) => (
          <li key={`${tip.item}:${tip.reason}`} className="py-2 text-xs leading-snug wrap-anywhere">
            <b className="text-gold">{tip.item}</b>
            <span className="block text-ink">{t(tip.reason)}</span>
            <span className="block text-muted">{t(lead, tip.heroes.map(displayName).join(", "))}</span>
          </li>
        ))}
      </ul>
    </div>
  );

  return (
    <main className="min-h-0 flex-1 overflow-y-auto px-2.5 pt-4 pb-20 sm:px-4 sm:pt-5 lg:pb-24">
      <div className="mx-auto max-w-6xl space-y-4">
        <nav aria-label={t("ตำแหน่งหน้า")} className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted">
          <a href="/tier" onClick={(event) => handleSpaLinkClick(event, "/tier")}
            className={buttonClassName({ size: "sm" })}>
            <ArrowLeft className="size-3.5 shrink-0" aria-hidden="true" />
            <span>{t("กลับ Tier List")}</span>
          </a>
          <span aria-hidden="true">/</span>
          <span aria-current="page" className="min-w-0 truncate">{name}</span>
        </nav>
        <header className="flex items-center gap-3">
          <span className="size-14 shrink-0 overflow-hidden sm:size-16">
            <HeroPortrait name={hero} hero={heroMap.get(hero)} alt="" />
          </span>
          <div className="min-w-0 flex-1">
            <h1 className="font-display text-lg leading-tight font-bold wrap-anywhere text-ink sm:text-xl">{t("{0} แพ้ทางใคร", name)}</h1>
            <p className="text-xs text-muted sm:text-sm">{laneTiers.map(([lane, tier]) => `${t(LANE_SHORT[lane]?.th ?? lane)} Tier ${tier}`).join(" · ")}</p>
          </div>
        </header>

      {!data ? (
        <div className="min-h-96">
          {current ? (
            <Alert className="flex flex-wrap items-center justify-between gap-2">
              <span>{t("โหลดข้อมูลไม่สำเร็จ")}</span>
              <Button size="sm" onClick={() => setAttempt((value) => value + 1)}>
                <StableButtonLabel message="ลองอีกครั้ง" />
              </Button>
            </Alert>
          ) : (
            <p role="status" className="flex min-h-40 items-center justify-center gap-2 text-sm text-muted">
              <Spinner size="md" />
              {t("กำลังโหลด…")}
            </p>
          )}
        </div>
      ) : (
        <div data-hero-counters={data.hero} className="space-y-4">
          <div className="space-y-1.5">
            {/* Lead with the number: the win rate is large, the other figures sit beside it (DESIGN.md). */}
            <dl className="flex flex-wrap items-end gap-x-6 gap-y-3 border-b border-line pb-3 sm:gap-x-8">
              <div className="min-w-0">
                <dt className="text-xs font-semibold text-muted">Win Rate</dt>
                <dd className={`font-display text-5xl leading-none font-extrabold tabular-nums ${
                  data.win_pct === null ? "text-ink" : data.win_pct >= 50 ? "text-good" : "text-red"
                }`}>
                  {data.win_pct === null ? "–" : `${data.win_pct.toFixed(1)}%`}
                </dd>
              </div>
              {([
                ["Pick", `${data.pick_pct.toFixed(1)}%`],
                ["Ban", `${data.ban_pct.toFixed(1)}%`],
                [t("เกมที่หยิบ"), data.picks.toLocaleString("en-US")],
              ] as const).map(([label, value]) => (
                <div key={label} className="min-w-0">
                  <dt className="text-xs font-semibold text-muted">{label}</dt>
                  <dd className="font-mono text-xl font-bold text-ink tabular-nums">{value}</dd>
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
            {pairings(t("ตัวแก้ทาง {0}", name), t("อัตราชนะของฮีโร่เหล่านี้ตอนเจอ {0}", name), data.counters, "counters")}
            {pairings(t("{0} ชนะทางใคร", name), t("อัตราชนะของ {0} ตอนเจอฮีโร่เหล่านี้", name), data.strong_against, "strong")}
            {pairings(t("คู่หูของ {0}", name), t("อัตราชนะเมื่ออยู่ทีมเดียวกับ {0}", name), data.allies, "allies")}
          </div>

          {data.duels.length > 0 && (
            <section className="min-w-0 space-y-1.5">
              <h2 className={HEADING}>{t("{0} ดวล 1v1 เลนเดียวกัน", name)}</h2>
              <p className={NOTE}>{t("ผลจำลองจากสเตตัสและสกิล ไม่ใช่สถิติจากเกมจริง")}</p>
              <table className="w-full table-fixed text-xs">
                <thead className="border-b border-line text-muted">
                  <tr>
                    <th scope="col" className="w-[34%] px-2 py-1.5 text-left font-semibold">{t("เจอกับ")}</th>
                    {["Lv.4", "Lv.10", "Lv.15"].map((level) => <th key={level} scope="col" className="px-1 py-1.5 font-semibold">{level}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {data.duels.map((duel, rowIndex) => {
                    const reasonText = formatMatchupReasons(duel.reasons, t);
                    return (
                      <Fragment key={duel.opponent}>
                        <tr className={rowIndex > 0 ? "border-t border-line/50" : undefined}>
                          <th scope="row" className="p-0 text-left font-semibold text-ink">
                            <HeroLink hero={duel.opponent} className="flex min-h-8 items-center px-2 wrap-anywhere hover:text-gold focus-visible:outline-2 focus-visible:outline-gold">
                              {displayName(duel.opponent)}
                            </HeroLink>
                          </th>
                          {duel.verdicts.map((verdict, index) => (
                            <td key={index} className={`px-1 text-center ${VERDICT[verdict].tone}`}>{t(VERDICT[verdict].label)}</td>
                          ))}
                        </tr>
                        {reasonText && (
                          <tr>
                            <td colSpan={4} className="px-2 pt-0 pb-2 text-[11px] leading-snug wrap-anywhere text-muted">
                              {reasonText}
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </section>
          )}

          {(data.items_against.length > 0 || data.items_for.length > 0) && (
            <section className="min-w-0 space-y-1.5">
              <h2 className={HEADING}>{t("ไอเทมแก้ทาง")}</h2>
              <p className={NOTE}>{t("ไอเทมที่พลิกผลดวลจำลองที่ Lv.15 จากแพ้เป็นชนะ")}</p>
              <div className="grid gap-3 md:grid-cols-2">
                {items(t("ไอเทมที่ใช้แก้ {0}", name), "เหมาะกับ {0}", data.items_against)}
                {items(t("ไอเทมที่ {0} ใช้แก้คู่ที่เสียเปรียบ", name), "ใช้ตอนเจอ {0}", data.items_for)}
              </div>
            </section>
          )}
        </div>
      )}
      </div>
    </main>
  );
}
