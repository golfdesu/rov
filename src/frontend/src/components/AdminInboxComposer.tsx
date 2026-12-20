import { type FormEvent, useState } from "react";
import { ApiError, postJson } from "../api/client";
import { useLanguage } from "../i18n/language";
import { INBOX_CATEGORY_LABEL, type InboxCategory, type SentInboxMessage } from "../types/inbox";
import { Button } from "./ui/Button";
import { Select } from "./ui/Select";
import { TextInput } from "./ui/TextInput";

interface ReplyTarget {
  id: number;
  userId: number;
  username: string;
}

export interface InboxComposerPreset {
  username: string;
  category: InboxCategory;
  title: string;
  body: string;
}

interface AdminInboxComposerProps {
  reply?: ReplyTarget;
  /** Prefills a personal message (remount with a new key to apply another preset). */
  preset?: InboxComposerPreset;
  onCancel?: () => void;
  onSent: (item: SentInboxMessage) => void;
}

const TEXTAREA_CLASS = "clip-chamfer-sm min-h-9 w-full min-w-0 border border-line-strong bg-bg px-2.5 py-1.5 text-base sm:text-sm text-ink transition-colors focus-visible:border-gold focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold disabled:opacity-50";
const GLOBAL_CATEGORIES: InboxCategory[] = ["update", "promo", "billing"];
const PERSONAL_CATEGORIES: InboxCategory[] = ["direct", ...GLOBAL_CATEGORIES];

export function AdminInboxComposer({ reply, preset, onCancel, onSent }: AdminInboxComposerProps) {
  const { t } = useLanguage();
  const [mode, setMode] = useState<"global" | "personal">(reply || preset ? "personal" : "global");
  const [username, setUsername] = useState(preset?.username ?? "");
  const [category, setCategory] = useState<InboxCategory>(preset?.category ?? (reply ? "direct" : "update"));
  const [title, setTitle] = useState(() => preset?.title ?? (reply ? t("ตอบกลับความคิดเห็น") : ""));
  const [body, setBody] = useState(preset?.body ?? "");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<"sent" | "failed" | "missing" | null>(null);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || !title.trim() || !body.trim() || (!reply && mode === "personal" && !username.trim())) return;
    setBusy(true);
    setNotice(null);
    try {
      const item = await postJson<SentInboxMessage>("/admin/inbox/messages", {
        target_user_id: reply?.userId,
        target_username: !reply && mode === "personal" ? username.trim() : undefined,
        reply_to_feedback_id: reply?.id,
        category,
        title: title.trim(),
        body: body.trim(),
      });
      onSent(item);
      setBody("");
      if (!reply) setTitle("");
      setNotice("sent");
    } catch (err) {
      setNotice(err instanceof ApiError && err.detail === "inbox_recipient_not_found" ? "missing" : "failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="grid min-w-0 gap-2.5">
      {reply ? (
        <p className="text-xs font-bold text-gold wrap-anywhere">{t("ตอบกลับถึง @{0}", reply.username)}</p>
      ) : (
        <div className="grid min-w-0 gap-2.5 sm:grid-cols-2">
          <label className="grid min-w-0 gap-1 text-xs font-semibold text-muted">
            {t("ผู้รับ")}
            <Select size="lg" className="w-full" value={mode} disabled={busy} onChange={(event) => {
              const next = event.target.value as typeof mode;
              setMode(next);
              setCategory(next === "global" ? "update" : "direct");
            }}>
              <option value="global">{t("ทุกคน รวมผู้เล่นแบบ Guest")}</option>
              <option value="personal">{t("สมาชิกหนึ่งคน")}</option>
            </Select>
          </label>
          <label className="grid min-w-0 gap-1 text-xs font-semibold text-muted">
            {t("ประเภทข้อความ")}
            <Select size="lg" className="w-full" value={category} disabled={busy} onChange={(event) => setCategory(event.target.value as InboxCategory)}>
              {(mode === "global" ? GLOBAL_CATEGORIES : PERSONAL_CATEGORIES).map((kind) => (
                <option key={kind} value={kind}>{t(INBOX_CATEGORY_LABEL[kind])}</option>
              ))}
            </Select>
          </label>
          {mode === "personal" && (
            <label className="grid min-w-0 gap-1 text-xs font-semibold text-muted sm:col-span-2">
              {t("ชื่อผู้ใช้ของผู้รับ")}
              <TextInput size="lg" className="w-full" required maxLength={33} value={username} disabled={busy} placeholder="@username"
                onChange={(event) => setUsername(event.target.value)} />
            </label>
          )}
        </div>
      )}
      <label className="grid min-w-0 gap-1 text-xs font-semibold text-muted">
        {t("หัวข้อข้อความ")}
        <TextInput size="lg" className="w-full" required maxLength={160} value={title} disabled={busy} onChange={(event) => setTitle(event.target.value)} />
      </label>
      <label className="grid min-w-0 gap-1 text-xs font-semibold text-muted">
        {t("ข้อความ")}
        <textarea required maxLength={2000} rows={3} value={body} disabled={busy} onChange={(event) => setBody(event.target.value)}
          className={`${TEXTAREA_CLASS} resize-y`} />
      </label>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {notice && (
          <p role="status" className={`mr-auto text-xs ${notice === "sent" ? "text-good" : "text-red"}`}>
            {t(notice === "sent" ? "ส่งข้อความแล้ว" : notice === "missing" ? "ไม่พบชื่อผู้ใช้นี้" : "ส่งข้อความไม่สำเร็จ ลองอีกครั้ง")}
          </p>
        )}
        {onCancel && (
          <Button type="button" onClick={onCancel} disabled={busy} size="sm" bold>
            {t("ยกเลิก")}
          </Button>
        )}
        <Button type="submit" disabled={busy || !title.trim() || !body.trim() || (!reply && mode === "personal" && !username.trim())}
          variant="primary" size="sm">
          {t(busy ? "กำลังส่งข้อความ…" : mode === "global" ? "ส่งประกาศถึงทุกคน" : "ส่งข้อความ")}
        </Button>
      </div>
    </form>
  );
}
