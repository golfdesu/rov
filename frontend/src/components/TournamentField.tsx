import { useId } from "react";
import { useLanguage } from "../i18n/language";
import type { TournamentRef } from "../types/draft";
import { createDraftGroupId, findDuplicateTournament } from "../utils/draft";
import { StableButtonLabel } from "./StableButtonLabel";

const NEW_TOURNAMENT = "+";
const fieldClass = "min-h-9 w-full min-w-0 border border-line-strong bg-bg px-2.5 text-base text-ink focus-visible:outline-2 focus-visible:outline-gold sm:text-sm";

export function TournamentField({
  options,
  value,
  onChange,
  requireTournament = false,
}: {
  options: readonly TournamentRef[];
  value: TournamentRef | null;
  onChange: (value: TournamentRef | null) => void;
  requireTournament?: boolean;
}) {
  const { t } = useLanguage();
  const duplicateId = useId();
  const creating = value !== null && !options.some((option) => option.id === value.id);
  const duplicate = findDuplicateTournament(value, options);
  const existingOptions = options.map((option) => <option key={option.id} value={option.id}>{option.name}</option>);
  return (
    <div className="grid min-w-0 gap-2">
      {(!requireTournament || options.length > 0) && (
        <label className="grid min-w-0 gap-1 text-xs text-muted">
          <span>{t("ทัวร์นาเมนต์")}</span>
          <select
            className={fieldClass}
            value={creating ? NEW_TOURNAMENT : value?.id ?? ""}
            onChange={(event) => {
              const id = event.target.value;
              onChange(id === NEW_TOURNAMENT ? { id: createDraftGroupId(), name: "" } : options.find((option) => option.id === id) ?? null);
            }}
          >
            {!requireTournament && (
              <>
                <option value="">{t("ไม่มีทัวร์นาเมนต์")}</option>
                {existingOptions}
              </>
            )}
            <option value={NEW_TOURNAMENT}>{t("สร้างทัวร์นาเมนต์ใหม่")}</option>
            {requireTournament && <optgroup label={t("เพิ่มเข้าทัวร์ที่มีอยู่")}>{existingOptions}</optgroup>}
          </select>
        </label>
      )}
      {creating && (
        <label className="grid min-w-0 gap-1 text-xs text-muted">
          <span>{t("ชื่อทัวร์นาเมนต์")}</span>
          <input
            className={fieldClass}
            type="text"
            value={value.name}
            onChange={(event) => onChange({ ...value, name: event.target.value })}
            maxLength={64}
            required
            aria-invalid={duplicate ? true : undefined}
            aria-describedby={duplicate ? duplicateId : undefined}
          />
        </label>
      )}
      {duplicate && (
        <div className="grid min-w-0 justify-items-start gap-1.5 border border-gold/40 bg-gold/10 px-2.5 py-2">
          <p id={duplicateId} className="min-w-0 wrap-anywhere text-xs text-gold">
            {t('มีทัวร์นาเมนต์ "{0}" อยู่แล้ว', duplicate.name)}
          </p>
          <button type="button" onClick={() => onChange(duplicate)}
            className="min-h-8 max-w-full border border-gold/40 bg-bg px-2 text-xs font-semibold text-gold hover:bg-gold/15 focus-visible:outline-2 focus-visible:outline-gold">
            <StableButtonLabel message={requireTournament ? "เพิ่มเข้าทัวร์นี้แทน" : "ใช้ทัวร์นี้แทน"} />
          </button>
        </div>
      )}
    </div>
  );
}
