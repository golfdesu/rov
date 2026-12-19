import { Check, Copy, X } from "@keyline-icons/react/sharp";
import { useId, useState } from "react";
import { buildRoomShareUrl } from "../../api/rooms";
import { useLanguage } from "../../i18n/language";
import type { RoomRole, StoredRoomTokens } from "../../types/rooms";
import { Modal } from "../Modal";
import { StableButtonLabel } from "../StableButtonLabel";
import { Button } from "../ui/Button";

interface LiveRoomShareModalProps {
  roomCode: string;
  tokens: StoredRoomTokens | null;
  currentRole: RoomRole | null;
  currentToken: string | null;
  onClose: () => void;
}

interface RoleRow {
  role: RoomRole;
  label: string;
  desc: string;
  tone: string;
  token: string;
}

export function LiveRoomShareModal({
  roomCode,
  tokens,
  currentRole,
  currentToken,
  onClose,
}: LiveRoomShareModalProps) {
  const { t } = useLanguage();
  const titleId = useId();
  const [copiedRole, setCopiedRole] = useState<RoomRole | null>(null);
  const [copyFailedRole, setCopyFailedRole] = useState<RoomRole | null>(null);

  const rows: RoleRow[] = tokens
    ? [
        { role: "blue", label: "ฝั่ง Blue", desc: "เล็งและล็อกฮีโร่ได้เฉพาะตาฝั่ง Blue", tone: "text-blue", token: tokens.blueToken },
        { role: "red", label: "ฝั่ง Red", desc: "เล็งและล็อกฮีโร่ได้เฉพาะตาฝั่ง Red", tone: "text-red", token: tokens.redToken },
        { role: "spectator", label: "ผู้ชม", desc: "ดูดราฟต์สดแบบอ่านอย่างเดียว", tone: "text-muted", token: tokens.spectatorToken },
        { role: "host", label: "ผู้สร้างห้อง", desc: "คุมเวลา ย้อนกลับ บันทึกผล และเริ่มเกมถัดไปได้", tone: "text-gold", token: tokens.hostToken },
      ]
    : currentRole && currentToken
      ? [
          {
            role: currentRole,
            label: currentRole === "blue" ? "ฝั่ง Blue" : currentRole === "red" ? "ฝั่ง Red" : currentRole === "host" ? "ผู้สร้างห้อง" : "ผู้ชม",
            desc: "ลิงก์สำหรับบทบาทปัจจุบันของคุณ",
            tone: currentRole === "blue" ? "text-blue" : currentRole === "red" ? "text-red" : currentRole === "host" ? "text-gold" : "text-muted",
            token: currentToken,
          },
        ]
      : [];

  async function copyLink(role: RoomRole, token: string) {
    const url = buildRoomShareUrl(roomCode, token);
    try {
      await navigator.clipboard.writeText(url);
      setCopyFailedRole(null);
      setCopiedRole(role);
      window.setTimeout(() => setCopiedRole((prev) => (prev === role ? null : prev)), 2000);
    } catch {
      setCopiedRole(null);
      setCopyFailedRole(role);
    }
  }

  return (
    <Modal labelledBy={titleId} className="max-w-lg clip-chamfer-sm" onClose={onClose}>
      <div className="flex items-center justify-between gap-2 border-b border-line px-5 py-3.5">
        <div className="min-w-0">
          <h2 id={titleId} className="font-brand text-sm font-bold tracking-wide text-ink sm:text-base">
            {t("ลิงก์เข้าร่วมห้อง")} <span className="font-mono tabular-nums text-gold">{roomCode}</span>
          </h2>
          <p className="text-xs text-muted">{t("ส่งเฉพาะลิงก์ของฝั่งที่เกี่ยวข้อง เก็บลิงก์ผู้สร้างห้องไว้เป็นความลับ")}</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={t("ปิด")}
          className="inline-flex size-8 shrink-0 items-center justify-center clip-chamfer-sm text-muted hover:bg-panel-2 hover:text-ink"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      </div>
      <div className="divide-y divide-line/60 px-5 py-2">
        {rows.map((row) => {
          const url = buildRoomShareUrl(roomCode, row.token);
          const copied = copiedRole === row.role;
          return (
            <div key={row.role} className="space-y-2 py-3">
              <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
                <span className={`font-display text-xs font-bold ${row.tone}`}>{t(row.label)}</span>
                <span className="text-[11px] text-dim">{t(row.desc)}</span>
              </div>
              <div className="flex min-w-0 items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={url}
                  onFocus={(e) => e.currentTarget.select()}
                  onClick={(e) => e.currentTarget.select()}
                  aria-label={t(row.label)}
                  className="min-h-9 min-w-0 flex-1 clip-chamfer-sm bg-bg px-2.5 font-mono text-[11px] text-ink focus-visible:outline-2 focus-visible:outline-gold"
                />
                <Button
                  size="sm"
                  variant={copied ? "secondary" : "ghost"}
                  icon={copied ? Check : Copy}
                  onClick={() => void copyLink(row.role, row.token)}
                >
                  <StableButtonLabel message={copied ? "คัดลอกแล้ว" : "คัดลอก"} alternatives={["คัดลอกแล้ว", "คัดลอก"]} />
                </Button>
              </div>
              {copyFailedRole === row.role && (
                <output className="block text-xs text-muted">{t("แตะลิงก์เพื่อเลือกข้อความและคัดลอกเอง")}</output>
              )}
            </div>
          );
        })}
      </div>
      <div className="flex justify-end border-t border-line px-5 py-3">
        <Button size="sm" onClick={onClose}>
          <StableButtonLabel message="ปิด" />
        </Button>
      </div>
    </Modal>
  );
}
