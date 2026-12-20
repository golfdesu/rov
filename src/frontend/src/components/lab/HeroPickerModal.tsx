import { ToggleChip } from "../ui/ToggleChip";
import { SearchField } from "../ui/SearchField";
import { IconButton } from "../ui/IconButton";
import { StableButtonLabel } from "../StableButtonLabel";
import { useLanguage } from "../../i18n/language";
import { X } from "lucide-react";
import { useId, useMemo, useRef, useState } from "react";
import type { Hero, RoleType } from "../../types/draft";
import { ROLES } from "../../utils/draft";
import { displayName, matchesHeroQuery } from "../../utils/heroNames";
import { HeroTile } from "../ui/HeroTile";
import { Modal } from "../Modal";

interface HeroPickerModalProps {
  heroes: { name: string; role: string | null }[];
  currentHero: string;
  heroMap: Map<string, Hero>;
  title?: string;
  unavailableHeroes?: ReadonlySet<string>;
  onSelect: (name: string) => void | boolean;
  onClose: () => void;
}

const HERO_COLLATOR = new Intl.Collator(undefined, { sensitivity: "base" });

const ROLE_LABELS: Record<RoleType, string> = {
  Tank: "แทงค์",
  Fighter: "ไฟต์เตอร์",
  Assassin: "แอสซาซิน",
  Mage: "เมจ",
  Carry: "แครี่",
  Support: "ซัพพอร์ต",
};

export function HeroPickerModal({
  heroes,
  currentHero,
  heroMap,
  title,
  unavailableHeroes,
  onSelect,
  onClose,
}: HeroPickerModalProps) {
  const { t } = useLanguage();
  const [query, setQuery] = useState("");
  const [role, setRole] = useState<RoleType | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const titleId = useId();

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return heroes
      .filter((h) => (!q || matchesHeroQuery(h.name, q)) && (!role || h.role === role))
      .sort((a, b) => HERO_COLLATOR.compare(displayName(a.name), displayName(b.name)));
  }, [heroes, query, role]);

  return (
    <Modal
      labelledBy={titleId}
      className="max-w-3xl"
      initialFocusRef={window.matchMedia("(any-pointer: coarse)").matches ? undefined : searchInputRef}
      onClose={onClose}
    >
      {/* Header */}
      <div className="flex items-center justify-between border-b border-line px-4 py-3">
        <div className="flex items-center gap-2">
          <span id={titleId} className="font-display text-sm font-bold tracking-wider text-ink">{title ?? t("เลือกฮีโร่")}</span>
          <span className="font-mono text-xs text-dim">({filtered.length} / {heroes.length})</span>
        </div>
        <IconButton
          type="button"
          onClick={onClose}
          aria-label={t("ปิด")}
        >
          <X size={18} aria-hidden="true" />
        </IconButton>
      </div>

      {/* Search & Filters */}
      <div className="flex flex-col gap-2.5 border-b border-line bg-panel-2/40 p-3">
        <SearchField
          ref={searchInputRef}
          size="sm"
          value={query}
          onChange={setQuery}
          placeholder={t("ค้นหาชื่อฮีโร่ (เช่น Valhein, มอร์ตอส, มูราด...)")}
          ariaLabel={t("ค้นหาฮีโร่")}
          clearLabel={t("ล้างคำค้นหา")}
          inputClassName="font-medium"
        />

        <div className="flex flex-wrap items-center gap-1.5">
          <ToggleChip active={role === null} inactiveTone="line" onClick={() => setRole(null)}>
            <StableButtonLabel message="ทั้งหมด" />
          </ToggleChip>
          {ROLES.map((r) => (
            <ToggleChip
              key={r}
              active={role === r}
              inactiveTone="line"
              onClick={() => setRole(role === r ? null : r)}
            >
              <StableButtonLabel message={ROLE_LABELS[r]} />
            </ToggleChip>
          ))}
        </div>
      </div>

      {/* Hero Grid */}
      <div className="flex-1 overflow-y-auto p-3">
        {filtered.length === 0 ? (
          <div className="flex h-48 flex-col items-center justify-center text-center text-dim">
            <p className="text-sm">{t("ไม่พบฮีโร่ที่ตรงกับการค้นหา")}</p>
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setRole(null);
              }}
              className="mt-2 min-h-6 text-xs text-gold underline underline-offset-2"
            >
              <StableButtonLabel message="ล้างคำค้นหา" />
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-4 gap-2 sm:grid-cols-6 md:grid-cols-8">
            {filtered.map((h) => {
              const isSelected = h.name === currentHero;
              const isUnavailable = unavailableHeroes?.has(h.name);
              const dName = displayName(h.name);
              return (
                <HeroTile
                  key={h.name}
                  hero={h.name}
                  heroData={heroMap.get(h.name)}
                  label={dName}
                  variant="stacked"
                  hoverTone="gold"
                  selected={isSelected}
                  disabled={isUnavailable}
                  title={isUnavailable ? t("ฮีโร่ตัวนี้ใช้ในช่องนี้ไม่ได้") : undefined}
                  onClick={() => {
                    if (onSelect(h.name) !== false) onClose();
                  }}
                  className="p-1.5 disabled:opacity-55"
                  stateClassName={
                    isSelected
                      ? "border-gold bg-gold/15"
                      : "border-transparent bg-bg/40 hover:bg-panel-2"
                  }
                  labelClassName={`mt-1.5 w-full truncate text-center text-[11px] leading-tight ${
                    isSelected ? "font-bold text-gold" : "text-ink group-hover:text-gold"
                  }`}
                >
                  {h.role && (
                    <span className="text-[9px] text-dim">
                      {t(ROLE_LABELS[h.role as RoleType] || h.role)}
                    </span>
                  )}
                </HeroTile>
              );
            })}
          </div>
        )}
      </div>
    </Modal>
  );
}
