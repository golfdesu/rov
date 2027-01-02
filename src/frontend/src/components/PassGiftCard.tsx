import { Gift } from "@keyline-icons/react/sharp";
import type { components } from "../api/generated";
import { useLanguage } from "../i18n/language";
import { Button } from "./ui/Button";

interface PassGiftCardProps {
  gift: components["schemas"]["PassGift"];
  tierName: string;
  activeTier?: string | null;
  dateFormat: Intl.DateTimeFormat;
  busy: boolean;
  processing: string | null;
  view: "profile" | "plans";
  onClaim: (giftId: number) => void;
  onRefresh: () => void;
}

export function PassGiftCard({
  gift,
  tierName,
  activeTier = null,
  dateFormat,
  busy,
  processing,
  view,
  onClaim,
  onRefresh,
}: PassGiftCardProps) {
  const { t } = useLanguage();
  const blocked = gift.blocked_reason != null;
  const isExtension = !blocked && activeTier === gift.tier;
  const deadline = dateFormat.format(gift.claim_by * 1000);
  const layout = view === "plans"
    ? "mx-auto flex max-w-2xl flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
    : "space-y-2.5 p-3.5";
  const tone = blocked ? "text-muted" : "text-gold";
  let description: string;
  if (gift.blocked_reason === "group_member") {
    description = t("ใช้สิทธิ์ทีมอยู่ · รับได้ภายใน {0} หลังออกจากทีม", deadline);
  } else if (gift.blocked_reason === "higher_tier_active") {
    if (gift.blocked_until == null) {
      description = t("มีแพ็กสูงกว่าอยู่ · หมดเขตรับ {0}", deadline);
    } else if (gift.blocked_until < gift.claim_by) {
      description = t("รับได้หลัง {0} ภายใน {1}", dateFormat.format(gift.blocked_until * 1000), deadline);
    } else {
      description = t("หมดเขตรับ {0} (ก่อนแพ็กปัจจุบันหมด)", deadline);
    }
  } else if (gift.blocked_reason === "duo_transition") {
    description = gift.blocked_until != null && gift.blocked_until < gift.claim_by
      ? t("เปลี่ยนจาก Duo ไม่ได้ · รับได้หลัง {0} ภายใน {1}", dateFormat.format(gift.blocked_until * 1000), deadline)
      : t("หมดเขตรับ {0} (ก่อน Duo หมด)", deadline);
  } else if (gift.blocked_reason === "paid_pass_active") {
    description = gift.blocked_until != null && gift.blocked_until < gift.claim_by
      ? t("คนละแพ็กกับที่ซื้อไว้ · รับได้หลัง {0} ภายใน {1}", dateFormat.format(gift.blocked_until * 1000), deadline)
      : t("หมดเขตรับ {0} (ก่อนแพ็กที่ซื้อหมด)", deadline);
  } else if (isExtension) {
    description = t("ของขวัญจากทีมงาน · รับภายใน {0} (ต่ออายุแพ็กเดิมอีก {1} วัน)", deadline, gift.days);
  } else {
    description = t("ของขวัญจากทีมงาน · รับภายใน {0} (เริ่มนับทันที)", deadline);
  }

  return (
    <div role={blocked ? "note" : undefined} className={`${layout} border border-transparent ${blocked ? "bg-panel-2/60" : "bg-gold/10"}`}>
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <Gift className={`mt-0.5 size-4 shrink-0 ${tone}`} aria-hidden="true" />
        <div className="min-w-0 flex-1 space-y-1">
          <p className={`font-display text-sm font-bold ${tone}`}>
            {blocked
              ? t("มีของขวัญ {0} ฟรี {1} วันรออยู่", tierName, gift.days)
              : isExtension
                ? t("ต่ออายุ {0} ฟรี {1} วัน", tierName, gift.days)
                : t("รับ {0} ฟรี {1} วัน", tierName, gift.days)}
          </p>
          <p className={`text-xs leading-relaxed ${blocked ? "text-muted" : "text-ink"}`}>{description}</p>
        </div>
      </div>
      {blocked ? (
        <Button type="button" className="w-full shrink-0 sm:w-auto" onClick={onRefresh}>
          {t("ตรวจสอบอีกครั้ง")}
        </Button>
      ) : (
        <Button type="button" disabled={busy} variant="primary" className="w-full shrink-0 sm:w-auto" onClick={() => onClaim(gift.id)}>
          <span>{processing === "gift" ? t("กำลังรับสิทธิ์…") : t("รับสิทธิ์")}</span>
        </Button>
      )}
    </div>
  );
}
