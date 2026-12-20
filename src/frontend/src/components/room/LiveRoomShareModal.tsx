import { Check, Copy, X } from "@keyline-icons/react/sharp";
import { useId, useState } from "react";
import { buildRoomShareUrl, formatRoomCode } from "../../api/rooms";
import { useLanguage } from "../../i18n/language";
import type { StoredRoomTokens } from "../../types/rooms";
import { Modal } from "../Modal";
import { StableButtonLabel } from "../StableButtonLabel";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";

interface Props {
  roomCode: string;
  tokens: StoredRoomTokens | null;
  isOwner: boolean;
  currentToken: string | null;
  onClose: () => void;
}

function LinkRow({ label, token, roomCode }: { label: string; token: string; roomCode: string }) {
  const { t } = useLanguage();
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const url = buildRoomShareUrl(roomCode, token);
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopyState("copied");
      window.setTimeout(() => setCopyState((prev) => prev === "copied" ? "idle" : prev), 2000);
    } catch {
      setCopyState("failed");
    }
  }
  return (
    <div className="min-w-0 space-y-2 py-2">
      <div className="text-xs font-semibold text-muted">{t(label)}</div>
      <div className="flex min-w-0 items-center gap-2">
        <input
          type="text"
          readOnly
          value={url}
          onFocus={(e) => e.currentTarget.select()}
          onClick={(e) => e.currentTarget.select()}
          aria-label={t(label)}
          className="min-h-9 min-w-0 flex-1 clip-chamfer-sm bg-bg px-2.5 font-mono text-base text-ink sm:text-xs focus-visible:outline-2 focus-visible:outline-gold"
        />
        <Button size="sm" variant={copyState === "copied" ? "secondary" : "ghost"} icon={copyState === "copied" ? Check : Copy} onClick={() => void copy()}>
          <StableButtonLabel message={copyState === "copied" ? "คัดลอกแล้ว" : "คัดลอก"} alternatives={["คัดลอกแล้ว", "คัดลอก"]} />
        </Button>
      </div>
      {copyState === "failed" && <output className="block text-xs text-muted">{t("แตะลิงก์เพื่อเลือกข้อความและคัดลอกเอง")}</output>}
    </div>
  );
}

export function LiveRoomShareModal({ roomCode, tokens, isOwner, currentToken, onClose }: Props) {
  const { t } = useLanguage();
  const titleId = useId();
  const joinToken = tokens?.spectatorToken ?? (!isOwner ? currentToken : null);
  return (
    <Modal labelledBy={titleId} className="max-w-lg" onClose={onClose}>
      <div className="flex min-w-0 items-center justify-between gap-2 border-b border-line px-4 py-3">
        <h2 id={titleId} className="min-w-0 font-brand text-base font-bold text-ink">{t("ลิงก์ห้อง")} <span className="font-mono text-gold">{formatRoomCode(roomCode)}</span></h2>
        <IconButton onClick={onClose} aria-label={t("ปิด")}><X className="size-4" aria-hidden="true" /></IconButton>
      </div>
      <div className="min-w-0 space-y-2 px-4 py-3">
        {joinToken && (
          <>
            <p className="text-xs text-muted">{t("ส่งลิงก์นี้ให้ทุกคน แล้วเลือกที่นั่งในห้อง")}</p>
            <LinkRow label="ลิงก์เข้าร่วมห้อง" token={joinToken} roomCode={roomCode} />
          </>
        )}
      </div>
      <div className="flex justify-end border-t border-line px-4 py-3">
        <Button size="sm" onClick={onClose}>{t("ปิด")}</Button>
      </div>
    </Modal>
  );
}
