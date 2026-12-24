import { type Dispatch, type FormEvent, type SetStateAction, useState } from "react";
import { deleteJson, postJson, putJson } from "../../api/client";
import { useLanguage } from "../../i18n/language";
import {
  ANNOUNCEMENT_AUDIENCE_LABEL,
  ANNOUNCEMENT_TONE_LABEL,
  classifyAnnouncementCtaUrl,
  type AnnouncementAudience,
  type AnnouncementTone,
  type AnnouncementWritePayload,
  type SiteAnnouncement,
} from "../../types/announcements";
import { bangkokInputToEpoch, epochToBangkokInput } from "../../utils/bangkokTime";
import { Button } from "../ui/Button";
import { Select } from "../ui/Select";
import { TextInput } from "../ui/TextInput";

interface AdminAnnouncementsPanelProps {
  announcements: SiteAnnouncement[];
  onChange: Dispatch<SetStateAction<SiteAnnouncement[]>>;
  dateFormat: Intl.DateTimeFormat;
}

const TEXTAREA_CLASS =
  "clip-chamfer-sm min-h-9 w-full min-w-0 border border-line-strong bg-bg px-2.5 py-1.5 text-base sm:text-sm text-ink transition-colors focus-visible:border-gold focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold disabled:opacity-50";

const TONES: AnnouncementTone[] = ["update", "promo", "warn", "critical"];
const AUDIENCES: AnnouncementAudience[] = ["all", "guest", "free", "paid"];

function announcementStatus(item: SiteAnnouncement, nowEpoch: number): "active" | "scheduled" | "expired" | "inactive" {
  if (!item.is_active) return "inactive";
  if (item.starts_at && item.starts_at > nowEpoch) return "scheduled";
  if (item.ends_at && item.ends_at <= nowEpoch) return "expired";
  return "active";
}

export function AdminAnnouncementsPanel({ announcements, onChange, dateFormat }: AdminAnnouncementsPanelProps) {
  const { t } = useLanguage();
  const [editingId, setEditingId] = useState<number | null>(null);
  const [tone, setTone] = useState<AnnouncementTone>("update");
  const [audience, setAudience] = useState<AnnouncementAudience>("all");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [ctaLabel, setCtaLabel] = useState("");
  const [ctaUrl, setCtaUrl] = useState("");
  const [startsAt, setStartsAt] = useState("");
  const [endsAt, setEndsAt] = useState("");
  const [editingStartsAtEpoch, setEditingStartsAtEpoch] = useState<number | null>(null);
  const [editingEndsAtEpoch, setEditingEndsAtEpoch] = useState<number | null>(null);
  const [isActive, setIsActive] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [busyRowId, setBusyRowId] = useState<number | null>(null);

  const resetForm = () => {
    setEditingId(null);
    setTone("update");
    setAudience("all");
    setTitle("");
    setBody("");
    setCtaLabel("");
    setCtaUrl("");
    setStartsAt("");
    setEndsAt("");
    setEditingStartsAtEpoch(null);
    setEditingEndsAtEpoch(null);
    setIsActive(true);
  };

  const startEdit = (item: SiteAnnouncement) => {
    setEditingId(item.id);
    setTone(item.tone);
    setAudience(item.audience);
    setTitle(item.title);
    setBody(item.body);
    setCtaLabel(item.cta_label ?? "");
    setCtaUrl(item.cta_url ?? "");
    setStartsAt(epochToBangkokInput(item.starts_at));
    setEndsAt(epochToBangkokInput(item.ends_at));
    setEditingStartsAtEpoch(item.starts_at ?? null);
    setEditingEndsAtEpoch(item.ends_at ?? null);
    setIsActive(item.is_active);
    setNotice(null);
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || busyRowId !== null || !title.trim() || !body.trim()) return;
    const trimmedLabel = ctaLabel.trim();
    const trimmedUrl = ctaUrl.trim();
    if (Boolean(trimmedLabel) !== Boolean(trimmedUrl)) {
      setNotice({ ok: false, text: "กรุณากรอกทั้งข้อความปุ่มและลิงก์ปลายทางให้ครบคู่" });
      return;
    }
    if (trimmedUrl && !classifyAnnouncementCtaUrl(trimmedUrl)) {
      setNotice({ ok: false, text: "ลิงก์ปลายทางต้องเป็น /path หรือ https:// ที่ถูกต้อง" });
      return;
    }
    const parsedStart = bangkokInputToEpoch(startsAt, editingId !== null ? editingStartsAtEpoch : null);
    const parsedEnd = bangkokInputToEpoch(endsAt, editingId !== null ? editingEndsAtEpoch : null);
    if (!parsedStart.ok || !parsedEnd.ok) {
      setNotice({ ok: false, text: "รูปแบบวันเวลาไม่ถูกต้อง (ใช้เวลาไทย UTC+7)" });
      return;
    }
    if (parsedStart.epoch !== null && parsedEnd.epoch !== null && parsedEnd.epoch <= parsedStart.epoch) {
      setNotice({ ok: false, text: "เวลาสิ้นสุดต้องอยู่หลังเวลาเริ่มแสดง" });
      return;
    }
    const payload: AnnouncementWritePayload = {
      tone,
      audience,
      title: title.trim(),
      body: body.trim(),
      cta_label: trimmedLabel || null,
      cta_url: trimmedUrl || null,
      is_active: isActive,
      starts_at: parsedStart.epoch,
      ends_at: parsedEnd.epoch,
    };
    setBusy(true);
    setNotice(null);
    try {
      if (editingId !== null) {
        const updated = await putJson<SiteAnnouncement>(`/admin/announcements/${editingId}`, payload);
        onChange((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
        resetForm();
        setNotice({ ok: true, text: "อัปเดตประกาศแล้ว" });
      } else {
        const created = await postJson<SiteAnnouncement>("/admin/announcements", payload);
        onChange((prev) => [created, ...prev.filter((a) => a.id !== created.id)]);
        resetForm();
        setNotice({ ok: true, text: "สร้างประกาศแล้ว" });
      }
    } catch {
      setNotice({ ok: false, text: "บันทึกประกาศไม่สำเร็จ ตรวจสอบลิงก์หรือช่วงเวลาอีกครั้ง" });
    } finally {
      setBusy(false);
    }
  };

  const toggleActive = async (item: SiteAnnouncement) => {
    if (busy || busyRowId !== null) return;
    setBusyRowId(item.id);
    setNotice(null);
    try {
      const updated = await putJson<SiteAnnouncement>(`/admin/announcements/${item.id}`, {
        tone: item.tone,
        audience: item.audience,
        title: item.title,
        body: item.body,
        cta_label: item.cta_label ?? null,
        cta_url: item.cta_url ?? null,
        is_active: !item.is_active,
        starts_at: item.starts_at ?? null,
        ends_at: item.ends_at ?? null,
      });
      onChange((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
      if (editingId === updated.id) {
        setIsActive(updated.is_active);
      }
    } catch {
      setNotice({ ok: false, text: "สลับสถานะประกาศไม่สำเร็จ" });
    } finally {
      setBusyRowId(null);
    }
  };

  const remove = async (id: number) => {
    if (busy || busyRowId !== null) return;
    setBusyRowId(id);
    setNotice(null);
    try {
      await deleteJson(`/admin/announcements/${id}`);
      onChange((prev) => prev.filter((a) => a.id !== id));
      if (editingId === id) resetForm();
      setConfirmDeleteId(null);
    } catch {
      setNotice({ ok: false, text: "ลบประกาศไม่สำเร็จ" });
    } finally {
      setBusyRowId(null);
    }
  };

  const nowEpoch = Math.floor(Date.now() / 1000);

  return (
    <section className="flex min-w-0 flex-col gap-4 clip-chamfer surface-card border border-line/60 bg-panel p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-brand tracking-wide text-[15px] font-bold text-ink">
          {t("ป้ายประกาศหน้าเว็บ")} ({announcements.length})
        </h2>
        <span className="font-mono text-xs text-dim">{t("เด้ง Popup อัตโนมัติ 1 ครั้งต่อประกาศ")}</span>
      </div>

      <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
        <form onSubmit={(e) => void submit(e)} className="grid min-w-0 gap-2.5">
          <div className="grid min-w-0 gap-2.5 sm:grid-cols-2">
            <label className="grid min-w-0 gap-1 text-xs font-semibold text-muted">
              {t("โทนประกาศ")}
              <Select
                size="lg"
                className="w-full"
                value={tone}
                disabled={busy}
                onChange={(e) => setTone(e.target.value as AnnouncementTone)}
              >
                {TONES.map((k) => (
                  <option key={k} value={k}>
                    {t(ANNOUNCEMENT_TONE_LABEL[k])}
                  </option>
                ))}
              </Select>
            </label>
            <label className="grid min-w-0 gap-1 text-xs font-semibold text-muted">
              {t("กลุ่มเป้าหมาย")}
              <Select
                size="lg"
                className="w-full"
                value={audience}
                disabled={busy}
                onChange={(e) => setAudience(e.target.value as AnnouncementAudience)}
              >
                {AUDIENCES.map((k) => (
                  <option key={k} value={k}>
                    {t(ANNOUNCEMENT_AUDIENCE_LABEL[k])}
                  </option>
                ))}
              </Select>
            </label>
          </div>

          <label className="grid min-w-0 gap-1 text-xs font-semibold text-muted">
            {t("หัวข้อประกาศ")}
            <TextInput
              size="lg"
              className="w-full"
              required
              maxLength={160}
              value={title}
              disabled={busy}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>

          <label className="grid min-w-0 gap-1 text-xs font-semibold text-muted">
            {t("เนื้อหาประกาศ")}
            <textarea
              required
              maxLength={2000}
              rows={3}
              value={body}
              disabled={busy}
              onChange={(e) => setBody(e.target.value)}
              className={`${TEXTAREA_CLASS} resize-y`}
            />
          </label>

          <div className="grid min-w-0 gap-2.5 sm:grid-cols-2">
            <label className="grid min-w-0 gap-1 text-xs font-semibold text-muted">
              {t("ข้อความปุ่มลิงก์ (ไม่บังคับ)")}
              <TextInput
                size="lg"
                className="w-full"
                maxLength={60}
                placeholder={t("เช่น ดูแพ็กเกจ")}
                value={ctaLabel}
                disabled={busy}
                onChange={(e) => setCtaLabel(e.target.value)}
              />
            </label>
            <label className="grid min-w-0 gap-1 text-xs font-semibold text-muted">
              {t("ลิงก์ปลายทาง (ไม่บังคับ)")}
              <TextInput
                size="lg"
                className="w-full"
                maxLength={300}
                placeholder="/plans หรือ https://..."
                value={ctaUrl}
                disabled={busy}
                onChange={(e) => setCtaUrl(e.target.value)}
              />
            </label>
          </div>

          <div className="grid min-w-0 gap-2.5 sm:grid-cols-2">
            <label className="grid min-w-0 gap-1 text-xs font-semibold text-muted">
              {t("เริ่มแสดง (เวลาไทย UTC+7)")}
              <TextInput
                type="datetime-local"
                size="lg"
                className="w-full"
                value={startsAt}
                disabled={busy}
                onChange={(e) => setStartsAt(e.target.value)}
              />
            </label>
            <label className="grid min-w-0 gap-1 text-xs font-semibold text-muted">
              {t("สิ้นสุด (เวลาไทย UTC+7)")}
              <TextInput
                type="datetime-local"
                size="lg"
                className="w-full"
                value={endsAt}
                disabled={busy}
                onChange={(e) => setEndsAt(e.target.value)}
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-ink">
              <input
                type="checkbox"
                checked={isActive}
                disabled={busy}
                onChange={(e) => setIsActive(e.target.checked)}
                className="size-4 accent-gold"
              />
              {t("เปิดแสดงประกาศ")}
            </label>
            <div className="flex flex-wrap items-center gap-2">
              {editingId !== null && (
                <Button type="button" size="sm" disabled={busy} onClick={resetForm}>
                  {t("ยกเลิก")}
                </Button>
              )}
              <Button
                type="submit"
                variant="primary"
                size="sm"
                bold
                disabled={busy || busyRowId !== null || !title.trim() || !body.trim()}
              >
                {t(editingId !== null ? "บันทึกการแก้ไข" : "สร้างประกาศ")}
              </Button>
            </div>
          </div>

          {notice && (
            <p role="status" className={`text-xs ${notice.ok ? "text-good" : "text-red"}`}>
              {t(notice.text)}
            </p>
          )}
        </form>

        <div className="flex min-w-0 flex-col gap-2 border-t border-line/60 pt-3 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-4">
          <h3 className="font-display text-xs font-bold text-muted">{t("รายการประกาศทั้งหมด")}</h3>
          {announcements.length === 0 ? (
            <p className="py-6 text-center text-xs text-dim">{t("ยังไม่มีประกาศ")}</p>
          ) : (
            <ol className="max-h-88 divide-y divide-line/50 overflow-y-auto">
              {announcements.map((item) => {
                const status = announcementStatus(item, nowEpoch);
                const statusBadge =
                  status === "active"
                    ? "bg-good/15 text-good"
                    : status === "scheduled"
                      ? "bg-blue/15 text-blue"
                      : status === "expired"
                        ? "bg-line text-dim"
                        : "bg-line text-muted";
                const statusLabel =
                  status === "active"
                    ? "กำลังแสดง"
                    : status === "scheduled"
                      ? "รอเริ่มแสดง"
                      : status === "expired"
                        ? "หมดอายุ"
                        : "ปิดอยู่";
                return (
                  <li key={item.id} className="flex flex-col gap-1.5 py-2.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <span className={`clip-chamfer-sm px-1.5 py-0.5 font-display font-bold ${statusBadge}`}>
                          {t(statusLabel)}
                        </span>
                        <span className="font-semibold text-gold">{t(ANNOUNCEMENT_TONE_LABEL[item.tone])}</span>
                        <span className="text-muted">· {t(ANNOUNCEMENT_AUDIENCE_LABEL[item.audience])}</span>
                        <time className="text-dim" dateTime={item.created_at}>
                          {dateFormat.format(new Date(item.created_at))}
                        </time>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          disabled={busy || busyRowId !== null}
                          onClick={() => void toggleActive(item)}
                          className="clip-chamfer-sm min-h-7 bg-line px-2 font-display text-ink hover:bg-line-strong disabled:opacity-50"
                        >
                          {t(item.is_active ? "ปิด" : "เปิด")}
                        </button>
                        <button
                          type="button"
                          disabled={busy || busyRowId !== null}
                          onClick={() => startEdit(item)}
                          className="clip-chamfer-sm min-h-7 bg-line px-2 font-display text-muted hover:bg-line-strong hover:text-ink disabled:opacity-50"
                        >
                          {t("แก้ไข")}
                        </button>
                        {confirmDeleteId === item.id ? (
                          <>
                            <button
                              type="button"
                              disabled={busy || busyRowId !== null}
                              onClick={() => void remove(item.id)}
                              className="clip-chamfer-sm min-h-7 bg-red/15 px-2 font-display font-semibold text-red hover:bg-red/25 disabled:opacity-50"
                            >
                              {t("ยืนยันลบ")}
                            </button>
                            <button
                              type="button"
                              disabled={busy || busyRowId !== null}
                              onClick={() => setConfirmDeleteId(null)}
                              className="clip-chamfer-sm min-h-7 bg-line px-2 font-display text-muted hover:text-ink disabled:opacity-50"
                            >
                              {t("ยกเลิก")}
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            disabled={busy || busyRowId !== null}
                            onClick={() => setConfirmDeleteId(item.id)}
                            className="clip-chamfer-sm min-h-7 bg-line px-2 font-display text-muted hover:bg-line-strong hover:text-red disabled:opacity-50"
                          >
                            {t("ลบ")}
                          </button>
                        )}
                      </div>
                    </div>
                    <p className="font-display font-bold text-ink wrap-anywhere">{item.title}</p>
                    <p className="line-clamp-2 whitespace-pre-wrap text-muted wrap-anywhere">{item.body}</p>
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      </div>
    </section>
  );
}
