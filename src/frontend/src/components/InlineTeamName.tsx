import { Pen as Pencil } from "@keyline-icons/react/sharp";
import { useEffect, useRef, useState } from "react";
import { useLanguage } from "../i18n/language";
import { TEAM_NAME_MAX_LENGTH } from "../utils/draft";

export function InlineTeamName({ name, side, locked, onRename }: {
  name: string;
  side: "blue" | "red";
  locked: boolean;
  onRename: (name: string) => void;
}) {
  const { t } = useLanguage();
  const [draftName, setDraftName] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef(false);
  const editing = draftName !== null && !locked;
  const sideLabel = side === "blue" ? t("ฝั่งน้ำเงิน") : t("ฝั่งแดง");

  useEffect(() => {
    if (!editing) return;
    inputRef.current?.focus({ preventScroll: true });
    inputRef.current?.select();
  }, [editing]);

  return editing ? (
    <input
      ref={inputRef}
      type="text"
      aria-label={t("ชื่อทีม {0}", sideLabel)}
      value={draftName}
      onChange={(event) => setDraftName(event.target.value)}
      onBlur={(event) => {
        if (!cancelRef.current) onRename(event.target.value);
        setDraftName(null);
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
        event.preventDefault();
        event.stopPropagation();
        cancelRef.current = event.key === "Escape";
        event.currentTarget.blur();
        window.requestAnimationFrame(() => buttonRef.current?.focus({ preventScroll: true }));
      }}
      maxLength={TEAM_NAME_MAX_LENGTH}
      className={`h-7 w-full min-w-0 border border-current bg-bg px-1 font-display text-base font-bold focus-visible:outline-1 focus-visible:outline-current sm:text-sm ${side === "red" ? "text-right" : ""}`}
    />
  ) : (
    <button
      ref={buttonRef}
      type="button"
      disabled={locked}
      aria-label={t("แก้ชื่อทีม {0}: {1}", sideLabel, name)}
      title={locked ? name : t("แตะเพื่อแก้ชื่อทีม")}
      onClick={() => { cancelRef.current = false; setDraftName(name); }}
      className={`group flex min-h-6 min-w-6 max-w-full items-center gap-1 font-display text-xs font-bold focus-visible:outline-2 focus-visible:outline-current sm:text-sm ${side === "red" ? "flex-row-reverse" : ""}`}
    >
      <span className="min-w-0 truncate">{name}</span>
      {!locked && <Pencil className="size-3 shrink-0 opacity-50 group-hover:opacity-100 group-focus-visible:opacity-100" aria-hidden="true" />}
    </button>
  );
}
