import { ArrowLeft, Check, Copy, Pen, User } from "@keyline-icons/react/sharp";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { ApiError } from "../api/client";
import { useLanguage } from "../i18n/language";
import type { AuthUser } from "../types/auth";
import { accountLabel } from "../utils/auth";
import { handleSpaLinkClick } from "../utils/navigation";
import { type AppTheme, getStoredTheme, setTheme, THEME_OPTIONS } from "../utils/theme";
import { Alert } from "./Alert";
import { BillingSandbox } from "./BillingSandbox";
import { TeamSandbox } from "./TeamSandbox";
import { StableButtonLabel } from "./StableButtonLabel";

interface ProfileViewProps {
  user: AuthUser;
  isAdmin?: boolean;
  onSaveDisplayName: (displayName: string) => Promise<void>;
  onSaveUsername: (username: string) => Promise<void>;
  onOpenHeroPools: () => void;
}

const DISPLAY_NAME_HINT = "ใส่ชื่อที่แสดง 1–40 ตัวอักษร";
const USERNAME_HINT = "ใส่ชื่อผู้ใช้ 3–32 ตัวอักษร (a-z, 0-9, _, ., -)";
const USERNAME_PATTERN = /^[a-zA-Z0-9_.-]+$/;
const BUTTON_CLASS = "inline-flex min-h-9 items-center justify-center gap-2 border px-3 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-gold";

function displayNameError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return "เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่";
    if (error.status === 409) return "ข้อมูลบัญชีเปลี่ยนไป กรุณาโหลดหน้าใหม่";
    if (error.status === 422) return DISPLAY_NAME_HINT;
    if (error.status === 429) return "ยังไม่ถึงเวลาเปลี่ยนชื่อครั้งถัดไป";
  }
  return "บันทึกชื่อที่แสดงไม่สำเร็จ กรุณาลองใหม่";
}

function usernameError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return "เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่";
    if (error.status === 403) return "บัญชีผู้ดูแลระบบไม่สามารถเปลี่ยนชื่อผู้ใช้ได้";
    if (error.status === 409) {
      const detail = typeof error.detail === "string" ? error.detail : error.message;
      return detail.toLowerCase().includes("already taken")
        ? "ชื่อผู้ใช้นี้มีคนใช้แล้ว"
        : "ข้อมูลบัญชีเปลี่ยนไป กรุณาโหลดหน้าใหม่";
    }
    if (error.status === 422) return USERNAME_HINT;
    if (error.status === 429) return "ยังไม่ถึงเวลาเปลี่ยนชื่อผู้ใช้ครั้งถัดไป";
  }
  return "บันทึกชื่อผู้ใช้ไม่สำเร็จ กรุณาลองใหม่";
}

export function ProfileView({ user, isAdmin = false, onSaveDisplayName, onSaveUsername, onOpenHeroPools }: ProfileViewProps) {
  const { language, t } = useLanguage();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const editRef = useRef<HTMLButtonElement>(null);
  const quotaRef = useRef<HTMLParagraphElement>(null);
  const returnToEditRef = useRef(false);
  const copyTimerRef = useRef<number | null>(null);
  const [editing, setEditing] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [copiedUsername, setCopiedUsername] = useState(false);
  const [now, setNow] = useState(Date.now);
  const [retryAt, setRetryAt] = useState<number | null>(null);
  const [editingUsername, setEditingUsername] = useState(false);
  const [usernameInput, setUsernameInput] = useState("");
  const [savingUsername, setSavingUsername] = useState(false);
  const [usernameErr, setUsernameErr] = useState<string | null>(null);
  const [savedUsername, setSavedUsername] = useState(false);
  const [usernameRetryAt, setUsernameRetryAt] = useState<number | null>(null);
  const usernameInputRef = useRef<HTMLInputElement>(null);
  const usernameEditRef = useRef<HTMLButtonElement>(null);
  const usernameQuotaRef = useRef<HTMLParagraphElement>(null);
  const returnToUsernameEditRef = useRef(false);
  const [activeTheme, setActiveTheme] = useState<AppTheme>(getStoredTheme);
  const accountName = accountLabel(user);
  const freeChanges = retryAt === null ? user.display_name_changes_remaining ?? 3 : 0;
  const unlockAt = Math.max(user.display_name_next_change_at ?? 0, retryAt ?? 0) * 1000;
  const coolingDown = unlockAt > now;
  const usernameUnlockAt = Math.max(user.username_next_change_at ?? 0, usernameRetryAt ?? 0) * 1000;
  const usernameCoolingDown = usernameUnlockAt > now;
  const usernameQuotaMessage = isAdmin
    ? t("บัญชีผู้ดูแลระบบไม่สามารถเปลี่ยนชื่อผู้ใช้ได้")
    : usernameCoolingDown
      ? t("เปลี่ยนได้อีกครั้ง {0}", new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" }).format(usernameUnlockAt))
      : t("เปลี่ยนชื่อผู้ใช้ได้ (หลังบันทึกต้องรอ 30 วัน)");
  const quotaMessage = coolingDown
    ? t("เปลี่ยนได้อีกครั้ง {0}", new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" }).format(unlockAt))
    : freeChanges > 0
      ? t("เปลี่ยนชื่อได้อีก {0} ครั้ง", freeChanges)
      : t("เปลี่ยนชื่อได้ (หลังบันทึกต้องรอ 14 วัน)");

  useEffect(() => titleRef.current?.focus(), []);
  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    },
    [],
  );
  useEffect(() => {
    const nextUnlock = Math.min(
      coolingDown ? unlockAt : Number.POSITIVE_INFINITY,
      usernameCoolingDown ? usernameUnlockAt : Number.POSITIVE_INFINITY,
    );
    if (!Number.isFinite(nextUnlock)) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(Math.max(0, nextUnlock - Date.now()), 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [coolingDown, now, unlockAt, usernameCoolingDown, usernameUnlockAt]);

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
    } else if (returnToEditRef.current) {
      if (editRef.current?.disabled) quotaRef.current?.focus();
      else editRef.current?.focus();
      returnToEditRef.current = false;
    }
  }, [editing]);

  useEffect(() => {
    if (editingUsername) {
      usernameInputRef.current?.focus();
    } else if (returnToUsernameEditRef.current) {
      if (usernameEditRef.current?.disabled) usernameQuotaRef.current?.focus();
      else usernameEditRef.current?.focus();
      returnToUsernameEditRef.current = false;
    }
  }, [editingUsername]);

  function closeUsernameEditor() {
    returnToUsernameEditRef.current = true;
    setEditingUsername(false);
    setUsernameErr(null);
  }

  async function saveUsername(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (savingUsername || usernameCoolingDown || isAdmin) return;
    const nextUsername = usernameInput.trim().replace(/^@/, "").toLowerCase();
    if (nextUsername.length < 3 || nextUsername.length > 32 || !USERNAME_PATTERN.test(nextUsername)) {
      setUsernameErr(USERNAME_HINT);
      usernameInputRef.current?.focus();
      return;
    }
    if (nextUsername === user.username) {
      closeUsernameEditor();
      return;
    }
    setSavingUsername(true);
    setUsernameErr(null);
    try {
      await onSaveUsername(nextUsername);
      closeUsernameEditor();
      setSavedUsername(true);
    } catch (error) {
      if (error instanceof ApiError && error.status === 429) {
        const detail = error.detail;
        if (detail && typeof detail === "object" && "available_at" in detail && typeof detail.available_at === "number") {
          setUsernameRetryAt(detail.available_at);
        }
      }
      setUsernameErr(usernameError(error));
    } finally {
      setSavingUsername(false);
    }
  }

  function closeEditor() {
    returnToEditRef.current = true;
    setEditing(false);
    setError(null);
  }

  async function saveDisplayName(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || coolingDown) return;
    const nextDisplayName = displayName.trim();
    if (!nextDisplayName || nextDisplayName.length > 40) {
      setError(DISPLAY_NAME_HINT);
      inputRef.current?.focus();
      return;
    }
    if (nextDisplayName === accountName) {
      closeEditor();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSaveDisplayName(nextDisplayName);
      closeEditor();
      setSaved(true);
    } catch (error) {
      if (error instanceof ApiError && error.status === 429) {
        const detail = error.detail;
        if (detail && typeof detail === "object" && "available_at" in detail && typeof detail.available_at === "number") {
          setRetryAt(detail.available_at);
        }
      }
      setError(displayNameError(error));
    } finally {
      setSaving(false);
    }
  }

  function copyUsername() {
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) return;
    void navigator.clipboard
      .writeText(`@${user.username}`)
      .then(() => {
        setCopiedUsername(true);
        if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = window.setTimeout(() => {
          copyTimerRef.current = null;
          setCopiedUsername(false);
        }, 2000);
      })
      .catch(() => {});
  }

  return (
    <main className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:py-8 lg:pb-24">
      <div className={`mx-auto space-y-5 ${user.stripe_sandbox_enabled ? "max-w-5xl" : "max-w-2xl"}`}>
        <a
          href="/"
          onClick={(e) => handleSpaLinkClick(e, "/")}
          className="inline-flex min-h-9 items-center gap-2 clip-chamfer-sm px-2 text-sm text-muted transition-colors hover:bg-panel-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-gold"
        >
          <ArrowLeft className="size-4 shrink-0" aria-hidden="true" />
          {t("กลับไปหน้าดราฟต์")}
        </a>

        {/* Command-Center Identity Banner */}
        <header className="clip-chamfer surface-card flex flex-wrap items-center justify-between gap-4 border border-line/70 bg-panel bg-linear-to-r from-gold/[0.10] via-transparent to-transparent p-4 sm:p-6">
          <div className="flex min-w-0 items-center gap-3.5 sm:gap-4">
            <div className="clip-chamfer-sm grid size-12 shrink-0 place-items-center border border-gold/25 bg-gold/12 text-gold sm:size-14">
              <User className="size-6 sm:size-7" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h1 ref={titleRef} tabIndex={-1} className="truncate font-brand text-xl font-bold tracking-wide text-ink outline-none sm:text-2xl">
                {accountName}
              </h1>
              <p className="truncate font-mono text-xs text-muted sm:text-sm">@{user.username}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={copyUsername}
            aria-label={t("คัดลอกชื่อผู้ใช้ @{0}", user.username)}
            className="inline-flex min-h-9 shrink-0 items-center gap-1.5 clip-chamfer-sm border border-transparent bg-panel-2 px-3 font-mono text-xs font-semibold text-ink transition-colors hover:bg-line-strong hover:text-gold focus-visible:outline-2 focus-visible:outline-gold"
          >
            {copiedUsername ? <Check className="size-3.5 text-good" aria-hidden="true" /> : <Copy className="size-3.5 text-muted" aria-hidden="true" />}
            <span>{copiedUsername ? t("คัดลอกแล้ว") : t("คัดลอก")}</span>
          </button>
        </header>

        <div className={user.stripe_sandbox_enabled ? "grid grid-cols-1 items-start gap-5 lg:grid-cols-12" : "grid grid-cols-1 gap-5 md:grid-cols-2"}>
        <div className={user.stripe_sandbox_enabled ? "space-y-4 lg:sticky lg:top-5 lg:col-span-4" : "contents"}>
        <section className="clip-chamfer surface-card border border-line/60 bg-panel p-4 sm:p-5">
          <div className="mb-3 space-y-0.5">
            <h2 className="font-brand text-sm font-bold tracking-wide text-ink">{t("ชื่อที่แสดง")}</h2>
          </div>
          <div className="space-y-3">
            {editing ? (
              <form className="space-y-3" onSubmit={saveDisplayName} aria-busy={saving} noValidate>
                <label className="block space-y-1.5 text-sm font-semibold text-ink">
                  <span className="flex items-center justify-between gap-2">
                    <span className="text-xs font-normal text-muted">{t("ชื่อที่แสดง")}</span>
                    <span className="font-mono text-xs font-normal tabular-nums text-dim">{displayName.trim().length}/40</span>
                  </span>
                  <input
                    ref={inputRef}
                    type="text"
                    required
                    autoComplete="nickname"
                    maxLength={40}
                    value={displayName}
                    readOnly={saving}
                    aria-invalid={error ? true : undefined}
                    aria-describedby={error ? "profile-display-name-error" : undefined}
                    onChange={(event) => { setDisplayName(event.target.value); setError(null); }}
                    className="min-h-10 w-full clip-chamfer-sm border border-transparent bg-panel-2 px-3 text-base text-ink focus:border-gold/60 focus-visible:outline-2 focus-visible:outline-gold"
                  />
                </label>
                {error && <div id="profile-display-name-error"><Alert>{t(error)}</Alert></div>}
                <div className="flex justify-end gap-2">
                  <button type="button" disabled={saving} onClick={closeEditor} className={`${BUTTON_CLASS} clip-chamfer-sm border-transparent bg-line text-ink hover:bg-line-strong disabled:opacity-50`}>
                    <StableButtonLabel message="ยกเลิก" />
                  </button>
                  <button type="submit" disabled={saving || coolingDown} className={`${BUTTON_CLASS} clip-chamfer-sm border-gold bg-gold text-bg hover:bg-gold/90 disabled:opacity-50`}>
                    <StableButtonLabel message={saving ? "กำลังบันทึก…" : "บันทึก"} alternatives={["บันทึก", "กำลังบันทึก…"]} />
                  </button>
                </div>
              </form>
            ) : (
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="break-words text-sm font-semibold text-ink">{accountName}</p>
                </div>
                <button
                  ref={editRef}
                  type="button"
                  aria-label={t("แก้ไขชื่อที่แสดง")}
                  aria-describedby="profile-display-name-quota"
                  disabled={coolingDown}
                  onClick={() => {
                    setDisplayName(user.display_name_is_custom || accountName !== `@${user.username}` ? accountName : "");
                    setSaved(false);
                    setEditing(true);
                  }}
                  className={`${BUTTON_CLASS} shrink-0 clip-chamfer-sm border-transparent bg-line text-ink enabled:hover:bg-line-strong disabled:opacity-50`}
                >
                  <Pen className="size-3.5 shrink-0" aria-hidden="true" />
                  <StableButtonLabel message="แก้ไข" />
                </button>
              </div>
            )}
            <p id="profile-display-name-quota" ref={quotaRef} role="status" tabIndex={-1} className="text-xs text-muted">
              {quotaMessage}
            </p>
            {saved && <p role="status" className="text-sm text-good">{t("บันทึกชื่อที่แสดงแล้ว")}</p>}
          </div>
          <div className="mt-4 space-y-3 border-t border-line/60 pt-4">
            <h2 className="font-brand text-sm font-bold tracking-wide text-ink">{t("ชื่อผู้ใช้ (@username)")}</h2>
            {editingUsername ? (
              <form className="space-y-3" onSubmit={saveUsername} aria-busy={savingUsername} noValidate>
                <label className="block space-y-1.5 text-sm font-semibold text-ink">
                  <span className="flex items-center justify-between gap-2">
                    <span className="text-xs font-normal text-muted">{t("ชื่อผู้ใช้ (@username)")}</span>
                    <span className="font-mono text-xs font-normal tabular-nums text-dim">{usernameInput.trim().replace(/^@/, "").length}/32</span>
                  </span>
                  <div className="flex min-w-0 items-center clip-chamfer-sm border border-transparent bg-panel-2 focus-within:border-gold/60">
                    <span className="pl-3 font-mono text-sm text-dim" aria-hidden="true">@</span>
                    <input
                      ref={usernameInputRef}
                      type="text"
                      required
                      autoCapitalize="none"
                      autoComplete="username"
                      spellCheck={false}
                      maxLength={33}
                      value={usernameInput}
                      readOnly={savingUsername}
                      aria-invalid={usernameErr ? true : undefined}
                      aria-describedby={usernameErr ? "profile-username-error" : undefined}
                      onChange={(event) => { setUsernameInput(event.target.value); setUsernameErr(null); }}
                      className="min-h-10 w-full min-w-0 bg-transparent px-2 font-mono text-base text-ink focus:outline-none"
                    />
                  </div>
                </label>
                {usernameErr && <div id="profile-username-error"><Alert>{t(usernameErr)}</Alert></div>}
                <div className="flex justify-end gap-2">
                  <button type="button" disabled={savingUsername} onClick={closeUsernameEditor} className={`${BUTTON_CLASS} clip-chamfer-sm border-transparent bg-line text-ink hover:bg-line-strong disabled:opacity-50`}>
                    <StableButtonLabel message="ยกเลิก" />
                  </button>
                  <button type="submit" disabled={savingUsername || usernameCoolingDown || isAdmin} className={`${BUTTON_CLASS} clip-chamfer-sm border-gold bg-gold text-bg hover:bg-gold/90 disabled:opacity-50`}>
                    <StableButtonLabel message={savingUsername ? "กำลังบันทึก…" : "บันทึก"} alternatives={["บันทึก", "กำลังบันทึก…"]} />
                  </button>
                </div>
              </form>
            ) : (
              <div className="flex items-center justify-between gap-3">
                <p className="min-w-0 break-all font-mono text-sm font-semibold text-ink">@{user.username}</p>
                <button
                  ref={usernameEditRef}
                  type="button"
                  aria-label={t("แก้ไขชื่อผู้ใช้")}
                  aria-describedby="profile-username-quota"
                  disabled={usernameCoolingDown || isAdmin}
                  onClick={() => {
                    setUsernameInput(user.username);
                    setSavedUsername(false);
                    setEditingUsername(true);
                  }}
                  className={`${BUTTON_CLASS} shrink-0 clip-chamfer-sm border-transparent bg-line text-ink enabled:hover:bg-line-strong disabled:opacity-50`}
                >
                  <Pen className="size-3.5 shrink-0" aria-hidden="true" />
                  <StableButtonLabel message="แก้ไข" />
                </button>
              </div>
            )}
            <p id="profile-username-quota" ref={usernameQuotaRef} role="status" tabIndex={-1} className="text-xs text-muted">
              {usernameQuotaMessage}
            </p>
            {savedUsername && <p role="status" className="text-sm text-good">{t("บันทึกชื่อผู้ใช้แล้ว")}</p>}
          </div>
        </section>
        <section className="clip-chamfer surface-card border border-line/60 bg-panel p-4 sm:p-5">
          <div className="mb-3 space-y-0.5">
            <h2 className="font-brand text-sm font-bold tracking-wide text-ink">{t("ธีมสี")}</h2>
            <p className="text-xs text-muted">{t("เลือกสีพื้นหลังและการ์ดที่เหมาะกับสายตา")}</p>
          </div>
          <div
            role="radiogroup"
            aria-label={t("ธีมสี")}
            className="grid grid-cols-1 gap-2"
          >
            {THEME_OPTIONS.map((option) => {
              const selected = activeTheme === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => setActiveTheme(setTheme(option.id))}
                  className={`flex min-h-11 min-w-0 items-center justify-between gap-2 clip-chamfer-sm border px-2.5 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-gold ${
                    selected
                      ? "border-gold/70 bg-gold/10 text-ink"
                      : "border-transparent bg-panel-2 text-muted hover:bg-line-strong hover:text-ink"
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span
                      aria-hidden="true"
                      className="flex h-5 w-7 shrink-0 overflow-hidden clip-chamfer-sm border border-white/15"
                    >
                      <span className="flex-1" style={{ backgroundColor: option.swatchBg }} />
                      <span className="flex-1" style={{ backgroundColor: option.swatchPanel }} />
                      <span className="flex-1" style={{ backgroundColor: option.swatchPanel2 }} />
                    </span>
                    <span className="truncate font-display text-xs font-semibold">{t(option.label)}</span>
                  </span>
                  <Check
                    className={`size-3.5 shrink-0 text-gold ${selected ? "opacity-100" : "opacity-0"}`}
                    aria-hidden="true"
                  />
                </button>
              );
            })}
          </div>
        </section>
        </div>
        {user.stripe_sandbox_enabled && (
          <div className="space-y-5 lg:col-span-8">
            <BillingSandbox key={`billing-${user.id}`} username={user.username} livemode={Boolean(user.stripe_livemode)} />
            <TeamSandbox key={`team-${user.id}`} currentUsername={user.username} onOpenHeroPools={onOpenHeroPools} />
          </div>
        )}
        </div>
      </div>
    </main>
  );
}
