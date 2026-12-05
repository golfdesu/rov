import { StableButtonLabel } from "./StableButtonLabel";
import { useLanguage } from "../i18n/language";
import { LanguageSwitch } from "../i18n/LanguageProvider";
import {
  ArrowRight,
  ArrowUpRight,
  BarChart3,
  Eye,
  EyeOff,
  FlaskConical,
  Gamepad2,
  Lock,
  LogIn,
  Menu,
  Search,
  Sparkles,
  Swords,
  User,
  UserCheck,
  UserPlus,
  X,
} from "lucide-react";
import { type FormEvent, type RefObject, useRef, useState } from "react";
import { postJson } from "../api/client";
import type { AuthStatusResponse, AuthUser } from "../types/auth";
import { Alert } from "./Alert";
import { Modal } from "./Modal";
import { MiniDraftLogo } from "./MiniDraftLogo";
import { ThemeToggle } from "./ThemeToggle";

interface AuthFormProps {
  mode: "login" | "register";
  onModeChange: (next: "login" | "register") => void;
  onSuccess: (
    user: AuthUser,
    surveyAnswered?: boolean,
    surveyChoice?: "willing" | "not_willing" | null,
    isAdmin?: boolean,
  ) => void;
  usernameRef?: RefObject<HTMLInputElement | null>;
  secondaryLabel: string;
  secondaryHint?: string;
  onSecondaryAction: () => void;
  googleLoginEnabled?: boolean;
  discordLoginEnabled?: boolean;
  initialError?: string | null;
  showPrivacyLink?: boolean;
  hideGuestOnDesktop?: boolean;
}

function DiscordIcon() {
  return (
    <svg className="h-4 w-4 shrink-0 fill-current" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994.021-.041.001-.09-.041-.106a13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.061 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.028zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z" />
    </svg>
  );
}

function GoogleIcon() {
  return (
    <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
      />
      <path
        fill="#34A853"
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.230 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
      />
      <path
        fill="#FBBC05"
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
      />
      <path
        fill="#EA4335"
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
      />
    </svg>
  );
}

function formatAuthError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes("403") || raw.toLowerCase().includes("reserved")) {
    return "ชื่อผู้ใช้นี้สงวนไว้สำหรับผู้ดูแลระบบ กรุณาใช้ชื่ออื่น";
  }
  if (raw.includes("409") || raw.toLowerCase().includes("already taken")) {
    return "ชื่อผู้ใช้นี้มีคนใช้แล้ว กรุณาเลือกชื่ออื่น";
  }
  if (raw.includes("401") || raw.toLowerCase().includes("invalid username")) {
    return "ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง";
  }
  if (raw.includes("429")) {
    return "ลองบ่อยเกินไป กรุณารอสัก 1 นาทีแล้วลองใหม่";
  }
  if (raw.includes("422")) {
    return "ชื่อผู้ใช้ต้องเป็น a-z, 0-9, _, -, . (3–32 ตัว) และรหัสผ่านอย่างน้อย 6 ตัว";
  }
  return raw;
}

const INPUT_CLASS =
  "h-10 w-full rounded-md border border-line bg-bg pl-9 text-sm text-ink placeholder:text-dim transition-colors hover:border-line-strong focus:border-gold/80 focus:outline-none";

function AuthForm({
  mode,
  onModeChange,
  onSuccess,
  usernameRef,
  secondaryLabel,
  secondaryHint,
  onSecondaryAction,
  googleLoginEnabled = false,
  discordLoginEnabled = false,
  initialError = null,
  showPrivacyLink = true,
  hideGuestOnDesktop = false,
}: AuthFormProps) {
  const { t } = useLanguage();
  const hasOAuth = googleLoginEnabled || discordLoginEnabled;
  const [showCredentials, setShowCredentials] = useState(!hasOAuth);
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [prevInitialError, setPrevInitialError] = useState<string | null>(initialError);
  const [error, setError] = useState<string | null>(initialError);

  if (prevInitialError !== initialError) {
    setPrevInitialError(initialError);
    setError(initialError);
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const trimmedUser = username.trim();
    if (!trimmedUser || !password) {
      setError("กรุณากรอกชื่อผู้ใช้และรหัสผ่าน");
      return;
    }

    setSubmitting(true);
    try {
      const endpoint = mode === "register" ? "/auth/register" : "/auth/login";
      const body =
        mode === "register"
          ? { username: trimmedUser, password, display_name: displayName.trim() || undefined }
          : { username: trimmedUser, password };
      const res = await postJson<AuthStatusResponse>(endpoint, body);
      if (res.authenticated && res.user) {
        onSuccess(
          res.user,
          Boolean(res.pricing_survey_answered),
          res.pricing_survey_choice ?? null,
          Boolean(res.is_admin),
        );
      } else {
        setError("เข้าสู่ระบบไม่สำเร็จ กรุณาลองใหม่");
      }
    } catch (err) {
      setError(formatAuthError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const tabClass = (active: boolean) =>
    `-mb-px border-b-2 py-3 font-display text-sm font-semibold transition-colors lg:text-[15px] ${
      active ? "border-gold text-ink" : "border-transparent text-muted hover:text-ink"
    }`;

  return (
    <div className="flex flex-col gap-4 px-6 py-5">
      {error && <Alert>{t(error)}</Alert>}

      {hasOAuth && (
        <div className="flex flex-col gap-2">
          {googleLoginEnabled && (
            <button
              type="button"
              onClick={() => window.location.assign("/auth/google/login")}
              className="flex min-h-10 w-full items-center justify-center gap-2.5 rounded-md border-2 border-ink bg-panel px-4 py-2 text-sm font-semibold text-ink transition-colors hover:bg-panel-2 lg:min-h-11 lg:text-[15px]"
            >
              <GoogleIcon />
              <span><StableButtonLabel message="ดำเนินการต่อด้วย Google" /></span>
            </button>
          )}
          {discordLoginEnabled && (
            <button
              type="button"
              onClick={() => window.location.assign("/auth/discord/login")}
              className="flex min-h-10 w-full items-center justify-center gap-2.5 rounded-md border border-[#5865F2] bg-[#5865F2] px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#4752C4] lg:min-h-11 lg:text-[15px]"
            >
              <DiscordIcon />
              <span><StableButtonLabel message="ดำเนินการต่อด้วย Discord" /></span>
            </button>
          )}
          {!showCredentials && (
            <button
              type="button"
              onClick={() => {
                setShowCredentials(true);
                requestAnimationFrame(() => usernameRef?.current?.focus());
              }}
              className="flex min-h-10 w-full items-center justify-center gap-2.5 rounded-md border border-line-strong bg-bg px-4 py-2 text-sm font-semibold text-ink transition-colors hover:border-gold/70 hover:bg-panel-2 lg:min-h-11 lg:text-[15px]"
            >
              <User className="h-4 w-4 shrink-0 text-gold" />
              <span><StableButtonLabel message="ใช้ Username / Password" /></span>
            </button>
          )}
        </div>
      )}

      {showCredentials && (
        <form onSubmit={handleSubmit} className="flex flex-col gap-3.5 rounded-md border border-line bg-bg/50 p-3.5 pt-2">
          <div role="tablist" className="grid grid-cols-2 border-b border-line">
            <button
              type="button"
              role="tab"
              aria-selected={mode === "login"}
              onClick={() => {
                onModeChange("login");
                setError(null);
              }}
              className={tabClass(mode === "login")}
            >
              <StableButtonLabel message="เข้าสู่ระบบ" />
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "register"}
              onClick={() => {
                onModeChange("register");
                setError(null);
              }}
              className={tabClass(mode === "register")}
            >
              <StableButtonLabel message="สมัครสมาชิก" />
            </button>
          </div>
          {hasOAuth && (
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-gold lg:text-[13px]">
                <User className="h-3.5 w-3.5" />
                <span>{mode === "login" ? t("เข้าสู่ระบบด้วย Username") : t("สมัครด้วย Username")}</span>
              </span>
              <button
                type="button"
                onClick={() => {
                  setShowCredentials(false);
                  setError(null);
                }}
                className="inline-flex min-h-6 min-w-6 items-center justify-center px-1.5 text-xs text-dim underline underline-offset-2 hover:text-ink lg:text-[13px]"
              >
                <StableButtonLabel message="ซ่อน" />
              </button>
            </div>
          )}

          <label className="flex flex-col gap-1.5">
            <span className="flex items-center justify-between text-xs font-medium text-ink/90 sm:text-sm">
              <span>{t("ชื่อผู้ใช้")}</span>
              <span className="font-mono text-[11px] text-dim sm:text-xs">a-z 0-9 _ - .</span>
            </span>
            <div className="relative flex items-center">
              <User className="pointer-events-none absolute left-3 h-4 w-4 text-dim" />
              <input
                ref={usernameRef}
                type="text"
                autoComplete="username"
                required
                minLength={3}
                maxLength={32}
                pattern="^[a-zA-Z0-9_.\-]+$"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder={t("เช่น coach_pro")}
                className={`${INPUT_CLASS} pr-3 font-mono`}
              />
            </div>
          </label>

          {mode === "register" && (
            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-ink/90 sm:text-sm">
                {t("ชื่อที่แสดง")} <span className="font-normal text-dim">{t("(ไม่บังคับ)")}</span>
              </span>
              <div className="relative flex items-center">
                <Sparkles className="pointer-events-none absolute left-3 h-4 w-4 text-dim" />
                <input
                  type="text"
                  maxLength={40}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder={t("เช่น Coach A")}
                  className={`${INPUT_CLASS} pr-3`}
                />
              </div>
            </label>
          )}

          <label className="flex flex-col gap-1.5">
            <span className="flex items-center justify-between text-xs font-medium text-ink/90 sm:text-sm">
              <span>{t("รหัสผ่าน")}</span>
              {mode === "register" && <span className="font-mono text-[11px] text-dim sm:text-xs">{t("อย่างน้อย 6 ตัวอักษร")}</span>}
            </span>
            <div className="relative flex items-center">
              <Lock className="pointer-events-none absolute left-3 h-4 w-4 text-dim" />
              <input
                type={showPassword ? "text" : "password"}
                autoComplete={mode === "register" ? "new-password" : "current-password"}
                required
                minLength={mode === "register" ? 6 : 1}
                maxLength={128}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className={`${INPUT_CLASS} pr-10 font-mono`}
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? t("ซ่อนรหัสผ่าน") : t("แสดงรหัสผ่าน")}
                className="absolute right-2 p-1.5 text-dim transition-colors hover:text-ink"
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </label>

          <button
            type="submit"
            disabled={submitting}
            className="mt-0.5 flex h-11 w-full items-center justify-center gap-2 rounded-md bg-gold px-4 font-display text-sm font-bold text-bg transition-colors hover:bg-[#f8d27a] active:bg-[#e9b73f] disabled:opacity-50"
          >
            {mode === "login" ? <LogIn className="h-4 w-4" /> : <UserPlus className="h-4 w-4" />}
            <span><StableButtonLabel message={submitting ? "กำลังดำเนินการ…" : mode === "login" ? "เข้าสู่ระบบ" : "สร้างบัญชี"} alternatives={["กำลังดำเนินการ…", "เข้าสู่ระบบ", "สร้างบัญชี"]} /></span>
          </button>
        </form>
      )}

      <div className={hideGuestOnDesktop ? "lg:hidden" : ""}>
        <div className="mb-3 flex items-center gap-3">
          <div className="h-px flex-1 bg-line" />
          <span className="text-xs text-dim lg:text-[13px]">{t("หรือ")}</span>
          <div className="h-px flex-1 bg-line" />
        </div>

        <button
          type="button"
          onClick={onSecondaryAction}
          className="group flex w-full items-center justify-between gap-3 rounded-md border border-line-strong bg-panel-2 px-3.5 py-2.5 text-left transition-colors hover:border-gold/60 hover:bg-panel"
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center border border-line bg-bg text-ink">
              <UserCheck className="h-4 w-4 text-gold" />
            </div>
            <div className="min-w-0">
              <div className="font-display text-sm font-semibold text-ink lg:text-[15px]"><StableButtonLabel message={secondaryLabel} className="inline-grid text-left" /></div>
              {secondaryHint && <div className="text-xs text-muted lg:text-[13px]">{t(secondaryHint)}</div>}
            </div>
          </div>
          <ArrowRight className="h-4 w-4 shrink-0 text-muted transition-all group-hover:translate-x-0.5 group-hover:text-gold" />
        </button>
      </div>

      {showPrivacyLink && (
        <div className="text-center text-xs text-dim lg:text-[13px]">
          <a
            href="/privacy"
            className="inline-flex min-h-6 items-center underline decoration-line-strong underline-offset-2 hover:text-muted"
          >
            {t("นโยบายความเป็นส่วนตัว")}
          </a>
        </div>
      )}
    </div>
  );
}

type LandingTone = "sky" | "lavender" | "mint" | "pink";
type LandingCategory = "all" | "draft" | "practice" | "lab" | "meta";

const TONE_CLASS: Record<LandingTone, string> = {
  sky: "bg-sky",
  lavender: "bg-lavender",
  mint: "bg-mint",
  pink: "bg-pink",
};

interface AuthLandingProps {
  googleLoginEnabled?: boolean;
  discordLoginEnabled?: boolean;
  initialError?: string | null;
  onSuccess: (
    user: AuthUser,
    surveyAnswered?: boolean,
    surveyChoice?: "willing" | "not_willing" | null,
    isAdmin?: boolean,
  ) => void;
  onContinueGuest: () => void;
}

/** Warm neo-brutalist landing portal with login/register and instant Guest access. */
export function AuthLanding({
  googleLoginEnabled = false,
  discordLoginEnabled = false,
  initialError = null,
  onSuccess,
  onContinueGuest,
}: AuthLandingProps) {
  const { t } = useLanguage();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<LandingCategory>("all");
  const usernameRef = useRef<HTMLInputElement>(null);
  const loginCardRef = useRef<HTMLElement>(null);

  const stats = [
    { value: "130", label: t("ฮีโร่ครบแพตช์ล่าสุด") },
    { value: "Bo1–Bo7", label: t("รูปแบบซีรีส์แข่ง") },
    __DRAFT_ONLY__
      ? { value: "Global Ban", label: t("กติกาแข่งจริง") }
      : { value: "4,352", label: t("เกมแข่งโปรลีก") },
  ];

  const features: {
    key: Exclude<LandingCategory, "all">;
    title: string;
    desc: string;
    icon: typeof Swords;
    tone: LandingTone;
  }[] = [
    {
      key: "draft",
      title: t("ดราฟต์โปร"),
      desc: t("จำลอง Ban/Pick ตามกติกา Global Ban พร้อม AI แนะนำ"),
      icon: Swords,
      tone: "sky",
    },
    {
      key: "practice",
      title: t("ฝึกดราฟต์ vs AI"),
      desc: t("ซ้อมดราฟต์กับบอทและเก็บประวัติซีรีส์"),
      icon: Gamepad2,
      tone: "lavender",
    },
    {
      key: "lab",
      title: t("แล็บคำนวณ"),
      desc: t("เทียบดาเมจ ไอเทม และสเตตัสฮีโร่"),
      icon: FlaskConical,
      tone: "mint",
    },
    {
      key: "meta",
      title: t("สถิติและ Tier"),
      desc: t("อันดับฮีโร่จากเกมแข่งโปรลีก"),
      icon: BarChart3,
      tone: "pink",
    },
  ];

  const categories: { key: LandingCategory; label: string }[] = [
    { key: "all", label: t("ทั้งหมด") },
    { key: "draft", label: t("ดราฟต์") },
    { key: "practice", label: t("ฝึกซ้อม") },
    { key: "lab", label: t("แล็บ") },
    { key: "meta", label: t("วิเคราะห์") },
  ];

  const normalizedQuery = query.trim().toLowerCase();
  const filtered = features.filter((feature) => {
    const inCategory = category === "all" || feature.key === category;
    const inSearch =
      normalizedQuery.length === 0 ||
      `${feature.title} ${feature.desc}`.toLowerCase().includes(normalizedQuery);
    return inCategory && inSearch;
  });

  const scrollToLogin = () => {
    loginCardRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    setMobileNavOpen(false);
  };

  const renderFilters = () => (
    <div className="flex flex-col gap-4">
      <label className="relative block">
        <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-dim" />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("ค้นหาโหมด")}
          aria-label={t("ค้นหาโหมด")}
          className="neo-input h-10 w-full pr-3 pl-9 text-sm"
        />
      </label>
      <nav className="flex flex-col gap-1.5" aria-label={t("หมวดหมู่")}>
        {categories.map((item) => {
          const active = category === item.key;
          const count =
            item.key === "all" ? features.length : features.filter((feature) => feature.key === item.key).length;
          return (
            <button
              key={item.key}
              type="button"
              aria-pressed={active}
              onClick={() => {
                setCategory(item.key);
                setMobileNavOpen(false);
              }}
              className={`flex items-center justify-between gap-2 rounded-lg border-2 px-3 py-2 text-left text-sm font-bold transition-colors ${
                active
                  ? "border-ink bg-butter text-on-butter"
                  : "border-transparent text-muted hover:border-ink/30 hover:bg-panel-2 hover:text-ink"
              }`}
            >
              <span>{item.label}</span>
              <span className="font-mono text-[11px] font-bold text-dim">{count}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );

  return (
    <div className="min-h-dvh bg-bg text-ink">
      {/* Mobile top bar */}
      <header className="sticky top-0 z-40 flex items-center justify-between gap-3 border-b-2 border-ink bg-panel px-4 py-3 lg:hidden">
        <button
          type="button"
          onClick={() => setMobileNavOpen(true)}
          aria-label={t("เปิดเมนู")}
          className="neo-btn neo-btn-card h-10 w-10 p-0"
        >
          <Menu className="h-5 w-5" />
        </button>
        <span className="flex items-center gap-2">
          <MiniDraftLogo className="h-7 w-7 shrink-0" />
          <span className="font-display text-sm font-black tracking-widest">
            MINI<span className="text-gold">DRAFT</span>
          </span>
        </span>
        <div className="flex items-center gap-1.5">
          <ThemeToggle />
          <LanguageSwitch />
        </div>
      </header>

      {/* Mobile drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <button
            type="button"
            aria-label={t("ปิดเมนู")}
            onClick={() => setMobileNavOpen(false)}
            className="absolute inset-0 bg-ink/40"
          />
          <div className="absolute inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col gap-5 overflow-y-auto border-r-2 border-ink bg-panel px-4 py-5">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2">
                <MiniDraftLogo className="h-7 w-7 shrink-0" />
                <span className="font-display text-sm font-black tracking-widest">
                  MINI<span className="text-gold">DRAFT</span>
                </span>
              </span>
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                aria-label={t("ปิดเมนู")}
                className="grid h-9 w-9 place-items-center rounded-lg border-2 border-ink bg-bg text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {renderFilters()}
          </div>
        </div>
      )}

      <div className="mx-auto flex w-full max-w-[1440px]">
        {/* Desktop sidebar */}
        <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col gap-6 border-r-2 border-ink bg-panel px-4 py-6 lg:flex">
          <div className="flex items-center gap-2.5">
            <MiniDraftLogo className="h-8 w-8 shrink-0" />
            <span className="font-display text-sm font-black tracking-widest">
              MINI<span className="text-gold">DRAFT</span>
            </span>
          </div>
          {renderFilters()}
          <div className="mt-auto flex flex-col gap-3 border-t-2 border-ink/15 pt-4">
            <div className="flex items-center gap-1.5">
              <ThemeToggle />
              <LanguageSwitch />
            </div>
            <a
              href="/privacy"
              className="inline-flex min-h-6 items-center py-1 text-xs text-muted underline decoration-line-strong underline-offset-2 hover:text-ink"
            >
              {t("นโยบายความเป็นส่วนตัว")}
            </a>
            <span className="font-mono text-[10px] tracking-wider text-dim">MINIDRAFT · 2026</span>
          </div>
        </aside>

        {/* Main content */}
        <main className="min-w-0 flex-1 px-4 py-6 sm:px-6 lg:px-10 lg:py-10">
          {/* Hero */}
          <section className="grid items-stretch gap-5 lg:grid-cols-12">
            <div className="flex flex-col justify-center lg:col-span-7">
              <div className="flex items-center gap-3">
                <span className="h-0.5 w-8 bg-ink" />
                <span className="font-mono text-[11px] font-bold uppercase tracking-[0.22em] text-gold">
                  RoV Pro Draft Intelligence
                </span>
              </div>
              <h1 className="mt-4 font-display text-[34px] font-black leading-[1.08] tracking-tight text-ink sm:text-[52px]">
                {t("จำลองดราฟต์ RoV")}{" "}
                <span className="inline-block whitespace-nowrap rounded-md bg-butter px-2 text-on-butter">Ban / Pick</span>
                <span className="mt-1 block text-ink/85">{t("กติกาแข่งจริง พร้อม AI แนะนำ")}</span>
              </h1>
              <p className="mt-4 max-w-xl text-sm leading-relaxed text-muted sm:text-base">
                {t("เช็กตัวแก้ทาง คอมโบทีม และโอกาสชนะตามกติกา Global Ban แบบเรียลไทม์")}
              </p>

              <dl className="mt-6 grid max-w-xl grid-cols-3 gap-3">
                {stats.map((s) => (
                  <div key={s.label} className="neo-card px-3 py-3">
                    <dd className="font-mono text-lg font-bold text-ink tabular-nums">{s.value}</dd>
                    <dt className="mt-0.5 text-[11px] leading-snug text-muted">{s.label}</dt>
                  </div>
                ))}
              </dl>
            </div>

            {/* Primary action panel */}
            <div className="lg:col-span-5">
              <div className="neo-panel h-full bg-butter p-5 text-on-butter shadow-[4px_4px_0_var(--color-shadow)]">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[11px] font-bold uppercase tracking-[0.18em] text-on-butter/70">
                    Quick Start
                  </span>
                  <Sparkles className="h-5 w-5 text-on-butter" aria-hidden="true" />
                </div>
                <h2 className="mt-3 font-display text-2xl font-black tracking-tight">{t("เริ่มดราฟต์เลย")}</h2>
                <p className="mt-1 text-sm font-medium text-on-butter/70">{t("ไม่ต้องสมัคร เริ่มได้ทันที")}</p>

                <button
                  type="button"
                  onClick={onContinueGuest}
                  className="neo-btn neo-btn-ink mt-4 w-full px-4 py-3 text-sm"
                >
                  <UserCheck className="h-4 w-4 shrink-0" />
                  <span><StableButtonLabel message="เข้าใช้งานแบบ Guest ทันที" /></span>
                  <ArrowRight className="h-4 w-4 shrink-0" />
                </button>
                <button
                  type="button"
                  onClick={scrollToLogin}
                  className="neo-btn neo-btn-card mt-2.5 w-full px-4 py-2.5 text-sm"
                >
                  <LogIn className="h-4 w-4 shrink-0" />
                  <span><StableButtonLabel message="เข้าสู่ระบบ" /></span>
                </button>

                <div className="mt-4 flex items-center gap-2 border-t-2 border-on-butter/20 pt-3 font-mono text-[10px] font-bold uppercase tracking-wider text-on-butter/60">
                  <span aria-hidden="true" className="inline-block h-2 w-2 rounded-full bg-good" />
                  {t("พร้อมใช้งาน")} · 130 HEROES
                </div>
              </div>
            </div>
          </section>

          {/* Feature grid */}
          <section className="mt-10">
            <div className="mb-3 flex items-end justify-between gap-3">
              <h2 className="font-display text-xl font-black tracking-tight sm:text-2xl">{t("โหมดการทำงาน")}</h2>
              <span className="font-mono text-[11px] text-dim">
                {filtered.length} / {features.length}
              </span>
            </div>
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {filtered.map((feature) => {
                const Icon = feature.icon;
                return (
                  <button
                    key={feature.key}
                    type="button"
                    onClick={onContinueGuest}
                    aria-label={`${feature.title} · ${t("เปิดโหมด")}`}
                    className="neo-card neo-card-hover group flex min-h-[150px] flex-col items-start gap-3 p-4 text-left"
                  >
                    <div className="flex w-full items-start justify-between gap-3">
                      <span
                        className={`grid h-11 w-11 place-items-center rounded-lg border-2 border-ink text-on-butter ${TONE_CLASS[feature.tone]}`}
                      >
                        <Icon className="h-5 w-5" aria-hidden="true" />
                      </span>
                      <span
                        aria-hidden="true"
                        className={`grid h-8 w-8 place-items-center rounded-md border-2 border-ink text-on-butter ${TONE_CLASS[feature.tone]} transition-transform group-hover:-translate-y-0.5`}
                      >
                        <ArrowUpRight className="h-4 w-4" />
                      </span>
                    </div>
                    <div className="min-w-0">
                      <h3 className="font-display text-base font-extrabold text-ink">{feature.title}</h3>
                      <p className="mt-0.5 text-[13px] leading-snug text-muted">{feature.desc}</p>
                    </div>
                  </button>
                );
              })}
            </div>
            {filtered.length === 0 && (
              <div className="neo-card mt-4 px-4 py-10 text-center">
                <p className="font-display text-sm font-bold text-ink">{t("ไม่พบโหมดที่ค้นหา")}</p>
                <p className="mt-1 text-xs text-muted">{t("ลองเปลี่ยนคำค้นหรือหมวดหมู่อื่น")}</p>
              </div>
            )}
          </section>

          {/* Account / sign-in */}
          <section ref={loginCardRef} className="mt-12 scroll-mt-6">
            <div className="grid gap-5 lg:grid-cols-12 lg:items-start">
              <div className="lg:col-span-5">
                <span className="font-mono text-[11px] font-bold uppercase tracking-[0.22em] text-gold">Account</span>
                <h2 className="mt-2 font-display text-2xl font-black tracking-tight">{t("บัญชีผู้ใช้")}</h2>
                <p className="mt-1.5 text-sm leading-relaxed text-muted">{t("ซิงก์ประวัติดราฟต์ข้ามอุปกรณ์")}</p>
              </div>
              <div className="lg:col-span-7">
                <div className="neo-card overflow-hidden p-0">
                  <div className="flex items-center gap-3 border-b-2 border-ink bg-panel-2 px-5 py-4">
                    <MiniDraftLogo className="h-9 w-9 shrink-0" />
                    <div className="min-w-0">
                      <h3 className="font-display text-base font-bold text-ink">
                        {mode === "login" ? t("เข้าสู่ระบบ MiniDraft") : t("สมัครสมาชิกใหม่")}
                      </h3>
                      <p className="mt-0.5 text-xs leading-relaxed text-muted">
                        {t("ซิงก์ประวัติดราฟต์ข้ามอุปกรณ์")}
                      </p>
                    </div>
                  </div>

                  <AuthForm
                    mode={mode}
                    onModeChange={setMode}
                    onSuccess={onSuccess}
                    usernameRef={usernameRef}
                    secondaryLabel="เข้าใช้งานแบบ Guest"
                    secondaryHint="บันทึกในเบราว์เซอร์นี้"
                    onSecondaryAction={onContinueGuest}
                    googleLoginEnabled={googleLoginEnabled}
                    discordLoginEnabled={discordLoginEnabled}
                    initialError={initialError}
                    showPrivacyLink={false}
                    hideGuestOnDesktop
                  />
                </div>
              </div>
            </div>
          </section>

          <footer className="mt-10 border-t-2 border-ink/20 pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-dim">
              <span>{t("© 2026 MiniDraft · อ้างอิงข้อมูลแข่งโปรลีก")}</span>
              <span className="font-mono tracking-wider">MINIDRAFT.APP</span>
            </div>
          </footer>
        </main>
      </div>
    </div>
  );
}

interface AuthModalProps {
  initialMode?: "login" | "register";
  googleLoginEnabled?: boolean;
  discordLoginEnabled?: boolean;
  initialError?: string | null;
  onSuccess: (
    user: AuthUser,
    surveyAnswered?: boolean,
    surveyChoice?: "willing" | "not_willing" | null,
    isAdmin?: boolean,
  ) => void;
  onClose: () => void;
}

export function AuthModal({
  initialMode = "login",
  googleLoginEnabled = false,
  discordLoginEnabled = false,
  initialError = null,
  onSuccess,
  onClose,
}: AuthModalProps) {
  const { t } = useLanguage();
  const [mode, setMode] = useState<"login" | "register">(initialMode);
  const usernameRef = useRef<HTMLInputElement>(null);

  return (
    <Modal
      labelledBy="auth-modal-title"
      initialFocusRef={usernameRef}
      onClose={onClose}
      className="max-w-md overflow-hidden [clip-path:none] lg:max-w-lg"
    >
      {(requestClose) => (
        <>
      <div className="h-0.5 w-full shrink-0 bg-gold" />
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-line px-6 py-4">
        <div className="flex min-w-0 items-center gap-3">
          <MiniDraftLogo className="h-8 w-8 shrink-0" />
          <div className="min-w-0">
            <h2 id="auth-modal-title" className="font-display text-sm font-bold text-ink sm:text-base">
              {mode === "login" ? t("เข้าสู่ระบบ MiniDraft") : t("สมัครสมาชิกใหม่")}
            </h2>
            <p className="truncate text-xs text-muted sm:text-[13px]">{t("ซิงก์ประวัติดราฟต์ข้ามอุปกรณ์")}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => requestClose()}
          aria-label={t("ปิดหน้าต่างบัญชีผู้ใช้")}
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center text-dim transition-colors hover:bg-panel-2 hover:text-ink"
        >
          <X className="h-4.5 w-4.5" />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <AuthForm
          mode={mode}
          onModeChange={setMode}
          onSuccess={onSuccess}
          usernameRef={usernameRef}
          secondaryLabel="ใช้งานต่อแบบ Guest"
          secondaryHint="บันทึกในเบราว์เซอร์นี้"
          onSecondaryAction={() => requestClose()}
          googleLoginEnabled={googleLoginEnabled}
          discordLoginEnabled={discordLoginEnabled}
          initialError={initialError}
        />
      </div>
        </>
      )}
    </Modal>
  );
}
