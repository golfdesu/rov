import { Plus, X } from "lucide-react";
import { useState } from "react";
import { useLanguage } from "../i18n/language";
import { PRESET_DRAFT_TAGS, type GameNotesEdit } from "../types/draft";
import {
  MAX_GAME_NOTE_LENGTH,
  MAX_GAME_TAG_LENGTH,
  MAX_GAME_TAGS,
  normalizeGameNote,
  normalizeGameTags,
} from "../utils/gameNotes";
import { Button } from "./ui/Button";

interface DraftGameNotesEditorProps {
  notes: string;
  tags: string[];
  onChange?: (next: { notes: string; tags: string[] }) => void;
  onSave?: (edit: GameNotesEdit) => Promise<void> | void;
  onCancel?: () => void;
  saving?: boolean;
  error?: string | null;
  compact?: boolean;
}

export function DraftGameNotesEditor({
  notes: initialNotes,
  tags: initialTags,
  onChange,
  onSave,
  onCancel,
  saving = false,
  error = null,
  compact = false,
}: DraftGameNotesEditorProps) {
  const { t } = useLanguage();
  const isControlled = Boolean(onChange);
  const [localNotes, setLocalNotes] = useState(initialNotes);
  const [localTags, setLocalTags] = useState<string[]>(initialTags);
  const [tagDraft, setTagDraft] = useState("");

  const notes = isControlled ? initialNotes : localNotes;
  const tags = isControlled ? initialTags : localTags;

  function update(nextNotes: string, nextTags: string[]) {
    if (onChange) {
      onChange({ notes: nextNotes, tags: nextTags });
    } else {
      setLocalNotes(nextNotes);
      setLocalTags(nextTags);
    }
  }

  function hasTag(candidate: string): boolean {
    const key = candidate.trim().toLowerCase();
    return tags.some((item) => item.trim().toLowerCase() === key);
  }

  function toggleTag(tag: string) {
    const key = tag.toLowerCase();
    if (hasTag(tag)) {
      update(
        notes,
        tags.filter((item) => item.toLowerCase() !== key),
      );
      return;
    }
    if (tags.length >= MAX_GAME_TAGS) return;
    update(notes, normalizeGameTags([...tags, tag]));
  }

  function addCustomTag() {
    const cleaned = tagDraft.trim().slice(0, MAX_GAME_TAG_LENGTH);
    if (!cleaned || tags.length >= MAX_GAME_TAGS || hasTag(cleaned)) {
      setTagDraft("");
      return;
    }
    update(notes, normalizeGameTags([...tags, cleaned]));
    setTagDraft("");
  }

  const customTags = tags.filter(
    (tag) => !PRESET_DRAFT_TAGS.some((preset) => preset.toLowerCase() === tag.toLowerCase()),
  );

  return (
    <div className={compact ? "grid min-w-0 gap-2" : "grid min-w-0 gap-2.5 bg-panel-2 p-3"}>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        {PRESET_DRAFT_TAGS.map((preset) => {
          const active = hasTag(preset);
          return (
            <button
              key={preset}
              type="button"
              aria-pressed={active}
              onClick={() => toggleTag(preset)}
              className={`min-h-7 border border-transparent px-2.5 font-display text-[11px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-gold ${
                active ? "bg-gold/20 text-gold" : "bg-panel text-muted hover:text-ink"
              }`}
            >
              {preset}
            </button>
          );
        })}
        {customTags.map((tag) => (
          <button
            key={tag}
            type="button"
            onClick={() => toggleTag(tag)}
            aria-label={t("ลบแท็ก {0}", tag)}
            className="inline-flex min-h-7 items-center gap-1 border border-transparent bg-blue/15 px-2 font-display text-[11px] font-semibold text-blue hover:bg-blue/25"
          >
            <span className="max-w-[140px] truncate">{tag}</span>
            <X className="size-3 shrink-0" aria-hidden="true" />
          </button>
        ))}
      </div>

      <div className="flex min-w-0 items-center gap-1.5">
        <input
          type="text"
          value={tagDraft}
          maxLength={MAX_GAME_TAG_LENGTH}
          onChange={(e) => setTagDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              addCustomTag();
            }
          }}
          placeholder={tags.length >= MAX_GAME_TAGS ? t("ครบ {0} แท็กแล้ว", MAX_GAME_TAGS) : t("เพิ่มแท็กเอง")}
          disabled={tags.length >= MAX_GAME_TAGS}
          aria-label={t("เพิ่มแท็ก")}
          className="min-h-8 min-w-0 flex-1 border border-transparent bg-bg px-2.5 text-xs text-ink placeholder:text-dim focus-visible:outline-2 focus-visible:outline-gold disabled:opacity-50"
        />
        <Button
          size="sm"
          icon={Plus}
          disabled={!tagDraft.trim() || tags.length >= MAX_GAME_TAGS}
          onClick={addCustomTag}
        >
          {t("เพิ่ม")}
        </Button>
      </div>

      <div className="grid min-w-0 gap-1">
        <textarea
          value={notes}
          maxLength={MAX_GAME_NOTE_LENGTH}
          rows={compact ? 2 : 3}
          onChange={(e) => update(e.target.value, tags)}
          placeholder={t("จดโน้ตสั้นๆ เช่น แพ้เลนมังกรต้นเกม หรือคอมโบที่ได้ผล")}
          aria-label={t("โน้ตเกม")}
          className="min-w-0 w-full resize-y border border-transparent bg-bg px-2.5 py-2 text-xs leading-relaxed text-ink placeholder:text-dim focus-visible:outline-2 focus-visible:outline-gold"
        />
        <div className="flex items-center justify-between gap-2 text-[11px] text-dim">
          <span className="min-w-0 truncate">{error ? <span role="alert" className="text-red">{error}</span> : null}</span>
          <span className="shrink-0 font-mono tabular-nums">
            {notes.length}/{MAX_GAME_NOTE_LENGTH}
          </span>
        </div>
      </div>

      {onSave && (
        <div className="flex items-center justify-end gap-1.5">
          {onCancel && (
            <Button size="sm" onClick={onCancel} disabled={saving}>
              {t("ยกเลิก")}
            </Button>
          )}
          <Button
            size="sm"
            variant="secondary"
            disabled={saving}
            onClick={() => onSave({ notes: normalizeGameNote(notes), tags: normalizeGameTags(tags) })}
          >
            {saving ? t("กำลังบันทึก…") : t("บันทึกโน้ต")}
          </Button>
        </div>
      )}
    </div>
  );
}
