import { useId, useState } from "react";
import { useLanguage } from "../i18n/language";
import type { TournamentRef } from "../types/draft";
import { createDraftGroupId, findDuplicateTournament, HISTORY_NAME_MAX_LENGTH } from "../utils/draft";
import { StableButtonLabel } from "./StableButtonLabel";

const fieldClass = "clip-chamfer-sm w-full min-w-0 border border-line-strong bg-bg px-2.5 text-base text-ink focus-visible:border-gold focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold sm:text-sm";

export function TournamentField({
  options,
  value,
  onChange,
  requireTournament = false,
  inlineOptions = false,
}: {
  options: readonly TournamentRef[];
  value: TournamentRef | null;
  onChange: (value: TournamentRef | null) => void;
  requireTournament?: boolean;
  inlineOptions?: boolean;
}) {
  const { t } = useLanguage();
  const inputId = useId();
  const listId = useId();
  const duplicateId = useId();
  const [expanded, setExpanded] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const existing = options.some((option) => option.id === value?.id);
  const name = value?.name ?? "";
  const query = existing ? "" : name.trim().toLowerCase();
  const duplicate = findDuplicateTournament(value, options);
  const matches = options.filter((option) => option.name.toLowerCase().includes(query));
  const open = expanded && !duplicate && matches.length > 0;
  const active = open ? matches[activeIndex] : undefined;

  const select = (option: TournamentRef) => {
    setExpanded(false);
    setActiveIndex(-1);
    onChange(option);
  };

  return (
    <div className="grid min-w-0 gap-2">
      <label id={`${inputId}-label`} htmlFor={inputId} className="text-xs text-muted">{t("ชื่อทัวร์นาเมนต์")}</label>
      <div className="relative min-w-0">
        <input
          id={inputId}
          className={`${fieldClass} ${inlineOptions ? "min-h-10" : "min-h-9"}`}
          type="text"
          autoComplete="off"
          value={name}
          placeholder={t("พิมพ์ชื่อหรือเลือกทัวร์นาเมนต์")}
          onChange={(event) => {
            const nextName = event.target.value;
            setExpanded(true);
            setActiveIndex(-1);
            onChange(nextName ? { id: value && !existing ? value.id : createDraftGroupId(), name: nextName } : null);
          }}
          onFocus={() => setExpanded(true)}
          onBlur={(event) => {
            const next = event.relatedTarget;
            // Keep inline options in place while the user clicks a form action.
            if (inlineOptions && (next === null || (next instanceof HTMLButtonElement && next.form === event.currentTarget.form))) {
              setActiveIndex(-1);
              return;
            }
            setExpanded(false);
            setActiveIndex(-1);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Escape" && open) {
              event.preventDefault();
              event.stopPropagation();
              setExpanded(false);
              setActiveIndex(-1);
            } else if (event.key === "Enter" && active) {
              event.preventDefault();
              select(active);
            } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && matches.length && !duplicate) {
              event.preventDefault();
              setExpanded(true);
              const next = event.key === "ArrowDown" ? (activeIndex + 1) % matches.length
                : activeIndex <= 0 ? matches.length - 1 : activeIndex - 1;
              setActiveIndex(next);
              document.getElementById(`${listId}-${matches[next].id}`)?.scrollIntoView({ block: "nearest" });
            }
          }}
          maxLength={HISTORY_NAME_MAX_LENGTH}
          required={requireTournament}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-activedescendant={active ? `${listId}-${active.id}` : undefined}
          aria-invalid={duplicate ? true : undefined}
          aria-describedby={duplicate ? duplicateId : undefined}
        />
        {open && (
          <ul id={listId} role="listbox" aria-labelledby={`${inputId}-label`}
            className={`mt-1 max-h-40 overflow-y-auto overscroll-contain border border-line-strong bg-panel ${inlineOptions ? "" : "absolute inset-x-0 top-full z-10 surface-overlay"}`}
          >
            {matches.map((option) => (
              <li
                key={option.id}
                id={`${listId}-${option.id}`}
                role="option"
                aria-selected={option.id === (active?.id ?? value?.id)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => select(option)}
                className="flex min-h-9 cursor-pointer items-center px-2.5 py-1.5 text-sm wrap-anywhere text-ink hover:bg-panel-2 aria-selected:bg-gold/15 aria-selected:text-gold"
              >
                {option.name}
              </li>
            ))}
          </ul>
        )}
      </div>
      {duplicate && (
        <div className="grid min-w-0 justify-items-start gap-1.5 border border-gold/40 bg-gold/10 px-2.5 py-2">
          <p id={duplicateId} className="min-w-0 wrap-anywhere text-xs text-gold">
            {t('มีทัวร์นาเมนต์ "{0}" อยู่แล้ว', duplicate.name)}
          </p>
          <button type="button" onClick={() => select(duplicate)}
            className="min-h-8 max-w-full border border-gold/40 bg-bg px-2 text-xs font-semibold text-gold hover:bg-gold/15 focus-visible:outline-2 focus-visible:outline-gold">
            <StableButtonLabel message={requireTournament ? "เพิ่มเข้าทัวร์นี้แทน" : "ใช้ทัวร์นี้แทน"} />
          </button>
        </div>
      )}
    </div>
  );
}
