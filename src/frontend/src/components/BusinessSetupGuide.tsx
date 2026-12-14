import { Check, X } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { getJson } from "../api/client";
import { getHeroPools, getPoolHeroSet } from "../api/heroPools";
import { teamPath, type Team, type TeamGame } from "../api/team";
import { useLanguage } from "../i18n/language";
import { navigateTo } from "../utils/navigation";
import { browserStorage } from "../utils/storage";

type GuideState = "open" | "dismissed" | "done";

interface BusinessSetupGuideProps {
  /** The owner's Business team, as last loaded; a reload of the team rechecks the steps. */
  team: Team;
  onInvite: () => void;
  onOpenHeroPools: () => void;
}

const stepControl = "inline-flex min-h-9 w-full shrink-0 items-center justify-center border border-line-strong bg-panel px-3 text-xs font-semibold text-ink hover:border-gold/60 hover:text-gold focus-visible:outline-2 focus-visible:outline-gold sm:w-auto";

function readState(key: string): GuideState {
  try {
    const stored = browserStorage.getItem(key);
    return stored === "dismissed" || stored === "done" ? stored : "open";
  } catch {
    return "open";
  }
}

/** Three first steps for the owner of a Business team, ticked from what the server has. */
export function BusinessSetupGuide({ team, onInvite, onOpenHeroPools }: BusinessSetupGuideProps) {
  const { t } = useLanguage();
  const titleId = useId();
  const storageKey = `business_onboarding_dismissed:${team.owner_id}`;
  const [state, setState] = useState(() => readState(storageKey));
  const [shared, setShared] = useState<{ pool: boolean; game: boolean } | null>(null);
  const joined = team.members.length > 1;

  function remember(next: GuideState) {
    setState(next);
    try {
      browserStorage.setItem(storageKey, next);
    } catch {
      // The choice still holds until the page is left.
    }
  }

  useEffect(() => {
    if (state !== "open") return;
    const controller = new AbortController();
    Promise.all([
      getHeroPools(controller.signal),
      getJson<TeamGame[]>(`${teamPath}/history`, controller.signal),
    ])
      .then(([pools, games]) => {
        if (controller.signal.aborted) return;
        const next = { pool: pools.team.some((pool) => getPoolHeroSet(pool).size > 0), game: games.length > 0 };
        setShared(next);
        if (joined && next.pool && next.game) {
          setState("done");
          try {
            browserStorage.setItem(storageKey, "done");
          } catch {
            // Checked again on the next visit.
          }
        }
      })
      // Without an answer the guide keeps its last state; the next reload of the team asks again.
      .catch(() => {});
    return () => controller.abort();
  }, [team, joined, state, storageKey]);

  if (state === "done") return null;
  if (state === "dismissed") {
    return (
      <button
        type="button"
        onClick={() => remember("open")}
        className="inline-flex min-h-8 items-center text-xs text-blue underline underline-offset-4 hover:text-ink focus-visible:outline-2 focus-visible:outline-gold"
      >
        {t("ดูขั้นตอนเริ่มใช้ Business")}
      </button>
    );
  }
  if (!shared) return null;

  const steps = [
    {
      done: joined,
      title: "ชวนเพื่อนเข้าทีม",
      detail: "ให้เพื่อนเข้าสู่ระบบ 1 ครั้ง แล้วส่ง @username จากหน้าโปรไฟล์มาให้คุณ",
      action: "ใส่ชื่อที่จะเชิญ",
      onClick: team.members.length + team.sent.length < team.capacity ? onInvite : null,
    },
    {
      done: shared.pool,
      title: "ตั้ง Hero Pool ของทีม",
      detail: "เลือกแท็บ 'Pool ร่วมทีม' แล้วใส่ฮีโร่ของแต่ละเลน",
      action: "เปิด Hero Pools",
      onClick: onOpenHeroPools,
    },
    {
      done: shared.game,
      title: "เก็บเกมแรกเข้าประวัติทีม",
      detail: "เปิด 'ประวัติแมตช์' บนกระดานดราฟต์ แล้วบันทึกหรือคัดลอกเกมเข้าทีม",
      action: "ไปกระดานดราฟต์",
      onClick: () => navigateTo("/"),
    },
  ];

  return (
    <section data-business-guide aria-labelledby={titleId} className="border border-blue/40 bg-blue/10">
      <div className="flex items-center justify-between gap-2 py-1.5 pr-1.5 pl-3.5">
        <h3 id={titleId} className="min-w-0 font-display text-sm font-bold text-blue">{t("เริ่มใช้ Business")}</h3>
        <div className="flex shrink-0 items-center gap-1">
          <span className="font-mono text-xs tabular-nums text-muted">
            {t("เสร็จ {0}/{1}", steps.filter((step) => step.done).length, steps.length)}
          </span>
          <button
            type="button"
            onClick={() => remember("dismissed")}
            aria-label={t("ซ่อนขั้นตอนเริ่มใช้ Business")}
            className="grid size-9 place-items-center text-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-gold"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>
      </div>
      <ol className="divide-y divide-blue/20 border-t border-blue/20">
        {steps.map((step, index) => (
          <li key={step.title} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3.5 py-3 sm:flex-nowrap">
            <span
              aria-hidden="true"
              className={`grid size-6 shrink-0 place-items-center border font-mono text-xs font-bold ${step.done
                ? "border-good/50 bg-good/15 text-good"
                : "border-gold/50 text-gold"}`}
            >
              {step.done ? <Check className="size-4" /> : index + 1}
            </span>
            <div className="min-w-0 flex-1 basis-40">
              <p className={`text-sm font-semibold ${step.done ? "text-muted" : "text-ink"}`}>
                {t(step.title)}
                {step.done && <span className="sr-only"> · {t("เสร็จแล้ว")}</span>}
              </p>
              {!step.done && <p className="mt-0.5 text-xs text-muted">{t(step.detail)}</p>}
            </div>
            {!step.done && step.onClick && (
              <button type="button" onClick={step.onClick} className={stepControl}>{t(step.action)}</button>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
