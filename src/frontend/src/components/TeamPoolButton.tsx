import { Check, Plus, Users } from "@keyline-icons/react/sharp";
import { useLanguage } from "../i18n/language";

export function TeamPoolButton({ name, side, hasPool, onOpen }: {
  name: string;
  side: "blue" | "red";
  hasPool: boolean;
  onOpen: () => void;
}) {
  const { t } = useLanguage();
  const label = hasPool ? t("เปิด Hero Pool ของ {0}", name) : t("ตั้ง Hero Pool ให้ {0}", name);
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={label}
      title={label}
      className={`inline-flex min-h-6 min-w-6 shrink-0 items-center justify-center gap-0.5 border px-1 font-mono text-[10px] font-bold transition-colors focus-visible:outline-2 focus-visible:outline-gold sm:px-1.5 ${side === "red" ? "flex-row-reverse" : ""} ${hasPool
        ? "border-transparent bg-gold/10 text-gold hover:bg-gold/20"
        : "border-transparent bg-line text-muted hover:bg-line-strong hover:text-gold"}`}
    >
      <span className="relative shrink-0">
        <Users className="size-3.5" aria-hidden="true" />
        {/* Shape cue for the icon-only mobile button: check = pool ready, plus = create one. */}
        <span aria-hidden="true" className="absolute -right-1 -bottom-1 grid size-2.5 place-items-center bg-panel-2 sm:hidden">
          {hasPool ? <Check className="size-2.5" strokeWidth={3} /> : <Plus className="size-2.5" strokeWidth={3} />}
        </span>
      </span>
      <span className="hidden sm:inline">{hasPool ? t("Pool ✓") : t("+ Pool")}</span>
    </button>
  );
}
