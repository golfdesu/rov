import { Lock } from "@keyline-icons/react/sharp";
import { useLanguage } from "../../i18n/language";
import { LEAGUE_CODES, type LeagueCode } from "../../types/draft";
import { BEST_OF_OPTIONS, DEFAULT_ROOM_TIMER_SECONDS, type LiveRoomConfig, type RoomConfigUpdate, type TimeoutMode } from "../../types/rooms";
import { usePlanCatalog } from "../../utils/planCatalog";
import { TEAM_NAME_MAX_LENGTH } from "../../utils/draft";
import { handleSpaLinkClick } from "../../utils/navigation";
import { ButtonLink } from "../ui/Button";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Select } from "../ui/Select";

const LEAGUES = LEAGUE_CODES;

interface Props {
  config: LiveRoomConfig;
  editable: boolean;
  isPaid: boolean;
  onUpdate: (patch: RoomConfigUpdate) => void;
}

export function LiveRoomRulesPanel({ config, editable, isPaid, onUpdate }: Props) {
  const { t } = useLanguage();
  const freeBestOf = usePlanCatalog().limits.free_room_best_of;
  const timeoutLabel = config.timeout_mode === "tournament" ? "ข้ามแบน / สุ่มตัว" : "ล็อกตัวเล็ง / พักเวลา";
  const labelClass = "block text-xs font-semibold text-muted";
  const chipClass = "rounded-sm bg-panel-2 px-2.5 py-1.5 text-xs text-ink";

  return (
    <section aria-label={t("กติกาห้อง")} className="min-w-0 space-y-3 clip-chamfer border border-line bg-panel p-4">
      <h2 className="font-brand text-sm font-bold text-ink">{t("กติกาห้อง")}</h2>
      {!editable ? (
        <>
          <div className="flex min-w-0 flex-wrap gap-2">
            <span className={chipClass}>Bo{config.best_of}</span>
            <span className={chipClass}>{config.global_ban ? t("Global Ban") : t("ดราฟต์ปกติ")}</span>
            <span className={chipClass}>{config.timer_seconds === null ? t("ปิดจับเวลา") : t("แบน 40 วิ · หยิบ 60 วิ")}</span>
            <span className={chipClass}>{t(timeoutLabel)}</span>
            <span className={chipClass}>{config.league}</span>
            <span className={chipClass}>{config.reveal_hover ? t("ทั้งสองฝั่งเห็นตัวที่เล็ง") : t("ซ่อนตัวที่เล็ง")}</span>
            {config.ai_mode === "private" && <span className={chipClass}>{t("AI ส่วนตัว")}</span>}
          </div>
          <p className="text-xs text-muted">{t("เฉพาะเจ้าของห้องที่แก้กติกาได้")}</p>
        </>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            {(["team_a_name", "team_b_name"] as const).map((key) => (
              <label key={`${key}:${config[key]}`} className="min-w-0 space-y-1">
                <span className={labelClass}>{key === "team_a_name" ? t("ชื่อทีม A") : t("ชื่อทีม B")}</span>
                <input
                  defaultValue={config[key]}
                  maxLength={TEAM_NAME_MAX_LENGTH}
                  onBlur={(event) => {
                    const name = event.currentTarget.value.trim();
                    event.currentTarget.value = name || config[key];
                    if (name && name !== config[key]) onUpdate({ [key]: name });
                  }}
                  onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }}
                  className="min-h-10 w-full min-w-0 clip-chamfer-sm border border-line bg-panel-2 px-3 text-base text-ink sm:text-xs"
                />
              </label>
            ))}
          </div>
          <div className="min-w-0 space-y-1">
            <span className={labelClass}>{t("รูปแบบซีรีส์")}</span>
            <SegmentedControl
              ariaLabel={t("รูปแบบซีรีส์")}
              fullWidth
              options={BEST_OF_OPTIONS.map((value) => ({ value, label: `Bo${value}`, disabled: !isPaid && value > freeBestOf,
                icon: !isPaid && value > freeBestOf ? <Lock className="size-3" aria-hidden="true" /> : undefined }))}
              value={config.best_of}
              onChange={(best_of) => onUpdate({ best_of })}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="min-w-0 space-y-1">
              <span className={labelClass}>{t("จับเวลา")}</span>
              <SegmentedControl
                ariaLabel={t("จับเวลา")}
                fullWidth
                value={config.timer_seconds !== null}
                options={[{ value: true, label: t("เปิดจับเวลา") }, { value: false, label: t("ปิดจับเวลา") }]}
                onChange={(enabled) => onUpdate({ timer_seconds: enabled ? DEFAULT_ROOM_TIMER_SECONDS : null })}
              />
              <p className="text-xs text-muted">{t("แบน 40 วิ · หยิบ 60 วิ")}</p>
            </div>
            <div className="min-w-0 space-y-1">
              <span className={labelClass}>{t("Global Ban")}</span>
              <SegmentedControl
                ariaLabel={t("Global Ban")}
                fullWidth
                value={config.global_ban}
                options={[{ value: true, label: t("Global Ban") }, { value: false, label: t("ดราฟต์ปกติ") }]}
                onChange={(global_ban) => onUpdate({ global_ban })}
              />
            </div>
            <label className="min-w-0 space-y-1">
              <span className={labelClass}>{t("เมื่อหมดเวลา")}</span>
              <Select className="w-full whitespace-normal" value={config.timeout_mode} onChange={(e) => onUpdate({ timeout_mode: e.target.value as TimeoutMode })}>
                <option value="hover_or_pause">{t("ล็อกตัวเล็ง / พักเวลา")}</option>
                <option value="tournament">{t("ข้ามแบน / สุ่มตัว")}</option>
              </Select>
            </label>
            <label className="min-w-0 space-y-1">
              <span className={labelClass}>{t("ลีก")}</span>
              <Select className="w-full whitespace-normal" value={config.league} onChange={(e) => onUpdate({ league: e.target.value as LeagueCode })}>
                {LEAGUES.map((league) => <option key={league} value={league}>{league}</option>)}
              </Select>
            </label>
          </div>
          <div className="min-w-0 space-y-1">
            <span className={labelClass}>{t("ตัวที่กำลังเล็ง")}</span>
            <SegmentedControl
              ariaLabel={t("ตัวที่กำลังเล็ง")}
              fullWidth
              value={config.reveal_hover}
              options={[{ value: false, label: t("เห็นแค่ฝั่งตัวเอง") }, { value: true, label: t("ให้ทั้งสองฝั่งเห็น") }]}
              onChange={(reveal_hover) => onUpdate({ reveal_hover })}
            />
            {!config.reveal_hover && <p className="text-xs text-muted">{t("อีกฝั่งและผู้ชมจะเห็นตอนกดยืนยันแล้ว")}</p>}
          </div>
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <SegmentedControl
              ariaLabel={t("AI ส่วนตัว")}
              value={config.ai_mode === "private"}
              options={[{ value: false, label: t("ปิด AI") }, { value: true, label: t("AI ส่วนตัว"), disabled: !isPaid,
                icon: !isPaid ? <Lock className="size-3" aria-hidden="true" /> : undefined }]}
              onChange={(enabled) => onUpdate({ ai_mode: enabled ? "private" : "off" })}
            />
            {!isPaid && <ButtonLink href="/plans" size="sm" onClick={(event) => handleSpaLinkClick(event, "/plans")}>{t("ดูแพ็กเกจ")}</ButtonLink>}
          </div>
        </>
      )}
    </section>
  );
}
