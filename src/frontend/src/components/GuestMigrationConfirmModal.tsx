import { X } from "lucide-react";
import { useId } from "react";
import { type Message, translateMessage, useLanguage } from "../i18n/language";
import type { AuthUser } from "../types/auth";
import type { PendingGuestDraft } from "../utils/appStorage";
import { accountLabel } from "../utils/auth";
import { Modal } from "./Modal";
import { StableButtonLabel } from "./StableButtonLabel";

interface GuestMigrationConfirmModalProps {
  pendingMigration: { user: AuthUser; draft: PendingGuestDraft };
  migrationBusy: boolean;
  migrationError: Message | null;
  onIgnore: () => void;
  onConfirm: () => Promise<void>;
}

export function GuestMigrationConfirmModal({
  pendingMigration,
  migrationBusy,
  migrationError,
  onIgnore,
  onConfirm,
}: GuestMigrationConfirmModalProps) {
  const { t } = useLanguage();
  const migrationTitleId = useId();

  return (
    <Modal
      labelledBy={migrationTitleId}
      className="max-w-md border-gold/40"
      dismissDisabled={migrationBusy}
      onClose={migrationBusy ? () => {} : onIgnore}
    >
      <div className="flex items-center justify-between gap-2 border-b border-line px-5 py-3.5">
        <h2 id={migrationTitleId} className="font-display text-sm font-bold tracking-wide text-ink sm:text-base">
          {t("พบข้อมูลดราฟต์จากโหมด Guest")}
        </h2>
        {!migrationBusy && (
          <button
            type="button"
            onClick={onIgnore}
            aria-label={t("ปิด")}
            className="inline-flex h-8 w-8 items-center justify-center text-dim transition-colors hover:bg-panel-2 hover:text-ink"
          >
            <X size={18} />
          </button>
        )}
      </div>
      <div className="space-y-3 px-5 py-4 text-xs leading-relaxed text-muted sm:text-sm">
        <p className="text-ink">
          {t(
            "พบดราฟต์ในโหมด Guest ({0}) ย้ายเข้าบัญชี {1} ไหม?",
            [
              pendingMigration.draft.actionsCount > 0 ? t("เลือก/แบน {0} ตัว", pendingMigration.draft.actionsCount) : null,
              pendingMigration.draft.seriesCount > 0 ? t("บันทึก {0} เกม", pendingMigration.draft.seriesCount) : null,
              pendingMigration.draft.globalBanCount > 0
                ? t("Global Ban {0} ตัว", pendingMigration.draft.globalBanCount)
                : null,
            ]
              .filter(Boolean)
              .join(" · "),
            accountLabel(pendingMigration.user),
          )}
        </p>
        <p className="text-[11px] text-dim sm:text-xs">
          {t("รวมเข้ากับประวัติเดิมในบัญชีโดยไม่ลบของเก่า")}
        </p>
        {migrationError && (
          <div className="border border-red/40 bg-red/10 px-3 py-2 text-[11px] text-red sm:text-xs">
            {translateMessage(t, migrationError)}
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line bg-panel-2/40 px-5 py-3">
        <button
          type="button"
          disabled={migrationBusy}
          onClick={onIgnore}
          className="min-h-9 border border-line-strong bg-panel px-4 py-1.5 font-display text-xs font-semibold text-muted transition-colors hover:border-ink/40 hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
        >
          <StableButtonLabel message="ข้าม" />
        </button>
        <button
          type="button"
          disabled={migrationBusy}
          onClick={() => void onConfirm()}
          className="min-h-9 border border-gold bg-gold px-4 py-1.5 font-display text-xs font-bold text-bg transition-colors hover:bg-gold/90 disabled:cursor-not-allowed disabled:opacity-60"
        >
          <StableButtonLabel message={migrationBusy ? "กำลังรวมข้อมูล..." : "รวมเข้าบัญชี"} alternatives={["กำลังรวมข้อมูล...", "รวมเข้าบัญชี"]} />
        </button>
      </div>
    </Modal>
  );
}
