import { Check, ChevronDown, Copy, Lock, LogOut, Pen, User } from "@keyline-icons/react/sharp";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "../api/client";
import { usePopover } from "../hooks/usePopover";
import { useLanguage } from "../i18n/language";
import type { AuthUser } from "../types/auth";
import { accountLabel } from "../utils/auth";
import { type AppTheme, DEFAULT_THEME, getDefaultNameFrameColor, getNameAccentStyle, getNameBannerStyle, getNameFrameStyle, isAppTheme, NAME_FRAME_PRESETS, normalizeFrameColor, resolveNameFrameColor, THEME_OPTIONS } from "../utils/theme";
import { Alert } from "./Alert";
import { BillingSandbox } from "./BillingSandbox";
import { ProfileUsageCard } from "./ProfileUsageCard";
import { TeamSandbox } from "./TeamSandbox";
import { StableButtonLabel } from "./StableButtonLabel";
import { Button } from "./ui/Button";

interface ProfileViewProps {
  user: AuthUser;
  isAdmin?: boolean;
  onSaveDisplayName: (displayName: string) => Promise<void>;
  onSaveUsername: (username: string) => Promise<void>;
  onSaveAppearance: (patch: { theme?: AppTheme; name_frame_color?: string | null }) => Promise<void>;
  onOpenHeroPools: () => void;
  onOpenPlans?: () => void;
  onLogout?: () => void;
  /** Whether billing is on; defaults to the flag on `user`. */
  billingEnabled?: boolean;
}

const DISPLAY_NAME_HINT = "ใส่ชื่อที่แสดง 1–40 ตัวอักษร";
const USERNAME_HINT = "a-z, 0-9, _, ., - (3–32 ตัว)";
const USERNAME_PATTERN = /^[a-zA-Z0-9_.-]+$/;

function displayNameError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return "เซสชันหมดอายุ กรุณาล็อกอินใหม่";
    if (error.status === 409) return "ข้อมูลเปลี่ยนแล้ว โหลดหน้าใหม่";
    if (error.status === 422) return DISPLAY_NAME_HINT;
    if (error.status === 429) return "ยังไม่ครบกำหนดเปลี่ยนชื่อ";
  }
  return "บันทึกไม่สำเร็จ ลองใหม่อีกครั้ง";
}

function usernameError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return "เซสชันหมดอายุ กรุณาล็อกอินใหม่";
    if (error.status === 403) return "บัญชีแอดมินเปลี่ยนไม่ได้";
    if (error.status === 409) {
      const detail = typeof error.detail === "string" ? error.detail : error.message;
      return detail.toLowerCase().includes("already taken")
        ? "ชื่อผู้ใช้นี้มีคนใช้แล้ว"
        : "ข้อมูลเปลี่ยนแล้ว โหลดหน้าใหม่";
    }
    if (error.status === 422) return USERNAME_HINT;
    if (error.status === 429) return "ยังไม่ครบกำหนดเปลี่ยนชื่อผู้ใช้";
  }
  return "บันทึกไม่สำเร็จ ลองใหม่อีกครั้ง";
}

export function ProfileView({ user, isAdmin = false, onSaveDisplayName, onSaveUsername, onSaveAppearance, onOpenHeroPools, onOpenPlans, onLogout, billingEnabled = Boolean(user.stripe_sandbox_enabled) }: ProfileViewProps) {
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
  const canChangeTheme = Boolean(user.is_paid);
  const serverTheme: AppTheme = isAppTheme(user.theme) ? user.theme : DEFAULT_THEME;
  const defaultFrameColor = getDefaultNameFrameColor(user, isAdmin);
  const displayedFrameColor = resolveNameFrameColor(user, isAdmin);
  const [savingAppearance, setSavingAppearance] = useState(false);
  const [appearanceError, setAppearanceError] = useState<string | null>(null);
  const [appearanceSaved, setAppearanceSaved] = useState(false);
  const [customFrameDraft, setCustomFrameDraft] = useState<string>(displayedFrameColor ?? "#f5c451");
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const effectiveThemeMenuOpen = themeMenuOpen && canChangeTheme;
  const themeMenuRef = useRef<HTMLDivElement>(null);
  const themeButtonRef = useRef<HTMLButtonElement>(null);
  const closeThemeMenu = useCallback(() => setThemeMenuOpen(false), []);
  usePopover({ open: effectiveThemeMenuOpen, ref: themeMenuRef, onClose: closeThemeMenu, returnFocusRef: themeButtonRef });
  const displayedTheme = canChangeTheme ? serverTheme : DEFAULT_THEME;
  const activeThemeOption = THEME_OPTIONS.find((item) => item.id === displayedTheme) ?? THEME_OPTIONS[0];
  const previewFrameColor = canChangeTheme ? (normalizeFrameColor(customFrameDraft) ?? displayedFrameColor) : null;
  const customFrameDirty =
    canChangeTheme && normalizeFrameColor(customFrameDraft) !== displayedFrameColor;
  const canResetFrame =
    canChangeTheme &&
    displayedFrameColor !== null &&
    defaultFrameColor !== null &&
    displayedFrameColor !== defaultFrameColor;
  const accountName = accountLabel(user);
  const freeChanges = retryAt === null ? user.display_name_changes_remaining ?? 3 : 0;
  const unlockAt = Math.max(user.display_name_next_change_at ?? 0, retryAt ?? 0) * 1000;
  const coolingDown = unlockAt > now;
  const usernameUnlockAt = Math.max(user.username_next_change_at ?? 0, usernameRetryAt ?? 0) * 1000;
  const usernameCoolingDown = usernameUnlockAt > now;
  const usernameQuotaMessage = isAdmin
    ? t("บัญชีแอดมินเปลี่ยนไม่ได้")
    : usernameCoolingDown
      ? t("เปลี่ยนได้อีกครั้ง {0}", new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" }).format(usernameUnlockAt))
      : t("เปลี่ยนได้ทุก 30 วัน");
  const quotaMessage = coolingDown
    ? t("เปลี่ยนได้อีกครั้ง {0}", new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" }).format(unlockAt))
    : freeChanges > 0
      ? t("เปลี่ยนชื่อได้อีก {0} ครั้ง", freeChanges)
      : t("เปลี่ยนได้ทุก 14 วัน");

  useEffect(() => titleRef.current?.focus(), []);
  useEffect(() => {
    setCustomFrameDraft(displayedFrameColor ?? "#f5c451");
    setAppearanceError(null);
  }, [user.id, displayedFrameColor]);

  async function saveAppearance(patch: { theme?: AppTheme; name_frame_color?: string | null }) {
    if (!canChangeTheme || savingAppearance) return;
    setSavingAppearance(true);
    setAppearanceError(null);
    setAppearanceSaved(false);
    try {
      await onSaveAppearance(patch);
      setAppearanceSaved(true);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setAppearanceError("เซสชันหมดอายุ กรุณาล็อกอินใหม่");
      } else {
        setAppearanceError("บันทึกไม่สำเร็จ ลองใหม่อีกครั้ง");
      }
    } finally {
      setSavingAppearance(false);
    }
  }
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
    <main className="min-h-0 flex-1 overflow-y-auto px-4 pt-5 pb-20 sm:pt-8 lg:pb-24">
      <div className={`mx-auto space-y-5 ${billingEnabled ? "max-w-5xl" : "max-w-2xl"}`}>
        {/* Command-Center Identity Banner */}
        <header
          style={getNameBannerStyle(displayedFrameColor)}
          className="clip-chamfer surface-card flex flex-wrap items-center justify-between gap-4 border border-line/70 bg-panel bg-linear-to-r from-gold/[0.10] via-transparent to-transparent p-4 sm:p-6"
        >
          <div className="flex min-w-0 items-center gap-3.5 sm:gap-4">
            <div
              style={getNameAccentStyle(displayedFrameColor)}
              className="clip-chamfer-sm grid size-12 shrink-0 place-items-center border border-gold/25 bg-gold/12 text-gold sm:size-14"
            >
              <User className="size-6 sm:size-7" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h1 ref={titleRef} tabIndex={-1} className="truncate font-brand text-xl font-bold tracking-wide text-ink outline-none sm:text-2xl">
                {accountName}
              </h1>
              <p className="truncate font-mono text-xs text-muted sm:text-sm">@{user.username}</p>
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={copyUsername}
              aria-label={t("คัดลอกชื่อผู้ใช้ @{0}", user.username)}
              className="inline-flex min-h-9 shrink-0 items-center gap-1.5 clip-chamfer-sm border border-transparent bg-panel-2 px-3 font-mono text-xs font-semibold text-ink transition-colors hover:bg-line-strong hover:text-gold focus-visible:outline-2 focus-visible:outline-gold"
            >
              {copiedUsername ? <Check className="size-3.5 text-good" aria-hidden="true" /> : <Copy className="size-3.5 text-muted" aria-hidden="true" />}
              <span>{copiedUsername ? t("คัดลอกแล้ว") : t("คัดลอก")}</span>
            </button>
            {onLogout && (
              <button
                type="button"
                onClick={onLogout}
                className="inline-flex min-h-9 shrink-0 items-center gap-1.5 clip-chamfer-sm border border-transparent bg-red/12 px-3 font-display text-xs font-semibold text-red transition-colors hover:bg-red/20 focus-visible:outline-2 focus-visible:outline-gold"
              >
                <LogOut className="size-3.5 shrink-0" aria-hidden="true" />
                <span>{t("ออกจากระบบ")}</span>
              </button>
            )}
          </div>
        </header>

        <ProfileUsageCard user={user} />

        <div className={billingEnabled ? "grid grid-cols-1 items-start gap-5 lg:grid-cols-12" : "grid grid-cols-1 gap-5 md:grid-cols-2"}>
        <div className={billingEnabled ? "space-y-4 lg:sticky lg:top-5 lg:col-span-4" : "contents"}>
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
                  <Button type="button" disabled={saving} onClick={closeEditor} size="sm">
                    <StableButtonLabel message="ยกเลิก" />
                  </Button>
                  <Button type="submit" disabled={saving || coolingDown} variant="primary" size="sm">
                    <StableButtonLabel message={saving ? "กำลังบันทึก…" : "บันทึก"} alternatives={["บันทึก", "กำลังบันทึก…"]} />
                  </Button>
                </div>
              </form>
            ) : (
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="break-words text-sm font-semibold text-ink">{accountName}</p>
                </div>
                <Button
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
                  size="sm" className="shrink-0"
                >
                  <Pen className="size-3.5 shrink-0" aria-hidden="true" />
                  <StableButtonLabel message="แก้ไข" />
                </Button>
              </div>
            )}
            <p id="profile-display-name-quota" ref={quotaRef} role="status" tabIndex={-1} className="text-xs text-muted">
              {quotaMessage}
            </p>
            {saved && <p role="status" className="text-sm text-good">{t("บันทึกแล้ว")}</p>}
          </div>
          <div className="mt-4 space-y-3 border-t border-line/60 pt-4">
            <h2 className="font-brand text-sm font-bold tracking-wide text-ink">{t("ชื่อผู้ใช้")}</h2>
            {editingUsername ? (
              <form className="space-y-3" onSubmit={saveUsername} aria-busy={savingUsername} noValidate>
                <label className="block space-y-1.5 text-sm font-semibold text-ink">
                  <span className="flex items-center justify-between gap-2">
                    <span className="text-xs font-normal text-muted">{t("ชื่อผู้ใช้")}</span>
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
                  <Button type="button" disabled={savingUsername} onClick={closeUsernameEditor} size="sm">
                    <StableButtonLabel message="ยกเลิก" />
                  </Button>
                  <Button type="submit" disabled={savingUsername || usernameCoolingDown || isAdmin} variant="primary" size="sm">
                    <StableButtonLabel message={savingUsername ? "กำลังบันทึก…" : "บันทึก"} alternatives={["บันทึก", "กำลังบันทึก…"]} />
                  </Button>
                </div>
              </form>
            ) : (
              <div className="flex items-center justify-between gap-3">
                <p className="min-w-0 break-all font-mono text-sm font-semibold text-ink">@{user.username}</p>
                <Button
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
                  size="sm" className="shrink-0"
                >
                  <Pen className="size-3.5 shrink-0" aria-hidden="true" />
                  <StableButtonLabel message="แก้ไข" />
                </Button>
              </div>
            )}
            <p id="profile-username-quota" ref={usernameQuotaRef} role="status" tabIndex={-1} className="text-xs text-muted">
              {usernameQuotaMessage}
            </p>
            {savedUsername && <p role="status" className="text-sm text-good">{t("บันทึกแล้ว")}</p>}
          </div>
        </section>
        <section className="clip-chamfer surface-card border border-line/60 bg-panel p-4 sm:p-5">
          <div className="mb-3 space-y-0.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-brand text-sm font-bold tracking-wide text-ink">{t("ธีม")}</h2>
              {!canChangeTheme && (
                <span className="inline-flex shrink-0 items-center gap-1 clip-chamfer-sm border border-gold/30 bg-gold/12 px-2 py-0.5 font-display text-[11px] font-bold text-gold">
                  <Lock className="size-3 shrink-0" aria-hidden="true" />
                  <span>Pro</span>
                </span>
              )}
            </div>
          </div>
          <div ref={themeMenuRef} className="min-w-0">
            <button
              ref={themeButtonRef}
              type="button"
              aria-label={t("ธีม")}
              aria-haspopup="listbox"
              aria-expanded={effectiveThemeMenuOpen}
              disabled={savingAppearance || !canChangeTheme}
              onClick={() => setThemeMenuOpen((prev) => !prev)}
              className="clip-chamfer-sm flex min-h-11 w-full items-center justify-between gap-3 border border-line/70 bg-panel-2 px-3 py-2 text-left font-display text-xs font-semibold text-ink transition-colors hover:border-line-strong focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <span aria-hidden="true" className="flex h-5 w-11 shrink-0 overflow-hidden clip-chamfer-sm border border-white/15">
                  <span className="flex-1" style={{ backgroundColor: activeThemeOption.swatchBg }} />
                  <span className="flex-1" style={{ backgroundColor: activeThemeOption.swatchPanel }} />
                  <span className="flex-1" style={{ backgroundColor: activeThemeOption.swatchPanel2 }} />
                </span>
                <span className="truncate">{activeThemeOption.label}</span>
              </span>
              <ChevronDown
                className={`size-4 shrink-0 text-muted transition-transform ${effectiveThemeMenuOpen ? "rotate-180" : ""}`}
                aria-hidden="true"
              />
            </button>
            {effectiveThemeMenuOpen && (
              <div
                role="listbox"
                aria-label={t("ธีม")}
                className="mt-1.5 grid grid-cols-1 gap-1 clip-chamfer-sm border border-line/70 bg-bg/90 p-1.5 whitespace-normal sm:grid-cols-2"
              >
                {THEME_OPTIONS.map((option) => {
                  const selected = option.id === displayedTheme;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      disabled={savingAppearance}
                      onClick={() => {
                        setThemeMenuOpen(false);
                        if (option.id === displayedTheme) return;
                        void saveAppearance({ theme: option.id });
                      }}
                      className={`clip-chamfer-sm flex min-h-10 w-full items-center justify-between gap-2 border px-2.5 py-1.5 text-left font-display text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold ${
                        selected
                          ? "border-gold/45 bg-gold/15 text-gold"
                          : "border-transparent bg-panel-2/60 text-ink hover:border-line-strong hover:bg-panel-2"
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <span aria-hidden="true" className="flex h-4 w-9 shrink-0 overflow-hidden clip-chamfer-sm border border-white/15">
                          <span className="flex-1" style={{ backgroundColor: option.swatchBg }} />
                          <span className="flex-1" style={{ backgroundColor: option.swatchPanel }} />
                          <span className="flex-1" style={{ backgroundColor: option.swatchPanel2 }} />
                        </span>
                        <span className="truncate">{option.label}</span>
                      </span>
                      {selected && <Check className="size-3.5 shrink-0 text-gold" aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="mt-4 space-y-3 border-t border-line/60 pt-4">
            <div className="space-y-0.5">
              <h3 className="font-brand text-sm font-bold tracking-wide text-ink">{t("กรอบชื่อ")}</h3>
              <p className="text-xs text-muted">{t("ซิงก์ตามบัญชี")}</p>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm bg-panel-2/60 px-3 py-2.5">
              <span className="text-xs text-muted">{t("ตัวอย่าง")}</span>
              <span
                data-testid="name-frame-preview"
                style={getNameFrameStyle(previewFrameColor)}
                className="inline-flex h-9 items-center gap-1.5 border border-line-strong bg-panel clip-chamfer-sm px-2.5 font-mono text-[11px] font-bold text-ink"
              >
                <User
                  className="size-3.5 shrink-0"
                  style={previewFrameColor ? { color: previewFrameColor } : undefined}
                  aria-hidden="true"
                />
                <span className="max-w-[140px] truncate text-ink">{accountName}</span>
              </span>
            </div>
            <div role="radiogroup" aria-label={t("กรอบชื่อ")} className="flex flex-wrap items-center gap-2">
              {NAME_FRAME_PRESETS.map((preset) => {
                const selected = canChangeTheme && displayedFrameColor === preset.color;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    aria-label={t(preset.label)}
                    title={t(preset.label)}
                    disabled={savingAppearance || !canChangeTheme}
                    onClick={() => {
                      if (!canChangeTheme) return;
                      setCustomFrameDraft(preset.color);
                      void saveAppearance({ name_frame_color: preset.color });
                    }}
                    className={`inline-flex min-h-9 items-center gap-1.5 clip-chamfer-sm border px-2.5 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-gold disabled:cursor-not-allowed disabled:opacity-45 ${
                      selected
                        ? "border-gold bg-gold/15 text-ink"
                        : "border-line-strong/80 bg-panel-2 text-muted hover:text-ink"
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className="size-3.5 shrink-0 rounded-xs border border-white/25"
                      style={{ backgroundColor: preset.color }}
                    />
                    <span>{t(preset.label)}</span>
                  </button>
                );
              })}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex min-h-10 cursor-pointer items-center gap-2 clip-chamfer-sm border border-line-strong/80 bg-panel-2 px-2.5 text-xs font-semibold text-ink">
                <span className="text-muted">{t("สีอื่น")}</span>
                <input
                  type="color"
                  aria-label={t("สีอื่น")}
                  value={normalizeFrameColor(customFrameDraft) ?? "#f5c451"}
                  disabled={!canChangeTheme || savingAppearance}
                  onChange={(event) => {
                    setCustomFrameDraft(event.target.value.toLowerCase());
                    setAppearanceSaved(false);
                  }}
                  className="size-7 cursor-pointer border-0 bg-transparent p-0 disabled:cursor-not-allowed disabled:opacity-45"
                />
                <span className="font-mono text-xs tabular-nums text-dim">
                  {(normalizeFrameColor(customFrameDraft) ?? "#f5c451").toUpperCase()}
                </span>
              </label>
              <Button
                type="button"
                variant="primary"
                size="sm"
                disabled={!canChangeTheme || savingAppearance || !customFrameDirty}
                onClick={() => void saveAppearance({ name_frame_color: normalizeFrameColor(customFrameDraft) })}
              >
                <StableButtonLabel message={savingAppearance ? "กำลังบันทึก…" : "ใช้สีนี้"} alternatives={["ใช้สีนี้", "กำลังบันทึก…"]} />
              </Button>
              {canResetFrame && (
                <Button
                  type="button"
                  size="sm"
                  disabled={savingAppearance}
                  onClick={() => void saveAppearance({ name_frame_color: null })}
                >
                  <StableButtonLabel message="รีเซ็ต" />
                </Button>
              )}
            </div>
          </div>

          {appearanceError && (
            <div className="mt-3">
              <Alert>{t(appearanceError)}</Alert>
            </div>
          )}
          {appearanceSaved && (
            <p role="status" className="mt-3 text-sm text-good">{t("บันทึกแล้ว")}</p>
          )}
          {!canChangeTheme && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line/60 pt-3">
              <p className="text-xs text-muted">{t("เฉพาะแพ็กเกจ Pro ขึ้นไป")}</p>
              {onOpenPlans && (
                <Button type="button" variant="primary" size="sm" onClick={onOpenPlans} className="shrink-0">
                  {t("ดูแพ็กเกจ")}
                </Button>
              )}
            </div>
          )}
        </section>
        </div>
        {billingEnabled && (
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
