import {
  Activity,
  ArrowLeft,
  ArrowUpDown,
  BarChart3,
  BookOpen,
  Cpu,
  Crown,
  Globe,
  MessageSquare,
  RefreshCw,
  Repeat,
  Search,
  ShieldCheck,
  Sigma,
  Sparkles,
  Users,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, deleteJson, getJson } from "../api/client";
import { useLanguage } from "../i18n/language";
import { INBOX_CATEGORY_LABEL, type SentInboxMessage } from "../types/inbox";
import { AdminInboxComposer, type InboxComposerPreset } from "./AdminInboxComposer";
import { AdminGrowthSection, FeatureUsageBars } from "./admin/AdminGrowthSection";
import type {
  AdminAnalyticsResponse,
  AdminFeedbackResponse,
  AdminGrowthResponse,
  AdminPromoExpiredUser,
  AdminStatsResponse,
  AdminUserActivityItem,
  AdminUsersResponse,
  GuardrailPowerSummary,
  KaplanMeierPoint,
} from "../types/auth";

interface AdminDashboardViewProps {
  onBack: () => void;
}

type UserFilterMode =
  | "all"
  | "paid"
  | "promo_free"
  | "team_member"
  | "returning"
  | "engaged"
  | "draft_saved"
  | "practice_played"
  | "willing"
  | "not_willing";
type PassSourceFilter = "all" | "paid" | "team_member" | "promo_free" | "admin_test";

function formatPassTierLabel(tier: string): string {
  if (tier === "pro") return "Pro";
  if (tier === "duo") return "Duo";
  if (tier === "team_pro") return "Business";
  return tier;
}
type SortColumn =
  | "active_days"
  | "saved_series_games"
  | "practice_games"
  | "rank_games"
  | "predict_calls"
  | "p_alive"
  | "last_activity"
  | "created_at";

const INITIAL_VISIBLE_USERS = 50;

type SignupRange = "all" | "today" | "3d" | "7d" | "30d" | "custom";
const SIGNUP_RANGE_DAYS: Record<"today" | "3d" | "7d" | "30d", number> = { today: 1, "3d": 3, "7d": 7, "30d": 30 };

// Bangkok calendar date (YYYY-MM-DD) `daysAgo` days before today; signups are stamped in UTC+7.
function bangkokDate(daysAgo = 0): string {
  return new Date(Date.now() + 7 * 3_600_000 - daysAgo * 86_400_000).toISOString().slice(0, 10);
}

const FEATURE_LABELS_TH: Record<string, string> = {
  active_days: "เข้าเว็บซ้ำ (2+ วัน)",
  predict_calls: "กดเรียก AI ช่วยคิด (5+ ครั้ง)",
  draft_games: "เซฟเกมดราฟต์ไว้ (1+ เกม)",
  practice_games: "เล่นโหมดซ้อม vs AI (1+ เกม)",
  oauth_linked: "ล็อกอิน Google / Discord",
  tenure_days: "สมัครมานานกว่า 1 วัน",
};

const MARKOV_STATE_LABELS_TH: Record<string, string> = {
  "New (D0)": "เข้าเว็บวันแรก",
  "Active (D1+)": "เคยกลับมาใช้แล้ว",
  Dormant: "เคยเงียบหายไป",
};

function lastActivityKey(u: AdminUserActivityItem): string {
  return (
    [u.last_draft_save_th ?? "", u.last_practice_save_th ?? "", u.last_visit ?? "", u.created_at_th ?? ""]
      .sort()
      .reverse()[0] ?? ""
  );
}

function PowerBadge({ summary }: { summary?: GuardrailPowerSummary }) {
  if (!summary) return null;
  let label = `ข้อมูลยังไม่พอสรุป (ต้องรอ ~${summary.required_n_per_arm_mde10} คน/กลุ่ม)`;
  let cls = "border-gold/40 bg-gold/10 text-gold";
  if (summary.status === "reliable_significant") {
    label = `มั่นใจได้ทางสถิติ (${summary.achieved_power_pct}%)`;
    cls = "border-good/50 bg-good/15 text-good";
  } else if (summary.status === "significant_moderate_power") {
    label = `ผลเริ่มชัด (p=${summary.p_value ?? "-"})`;
    cls = "border-blue/50 bg-blue/15 text-blue";
  } else if (summary.status === "no_material_effect") {
    label = "ข้อมูลพอแล้ว: แทบไม่ต่างกัน";
    cls = "border-line-strong bg-panel-2 text-muted";
  }
  return <span className={`border px-2 py-0.5 font-mono text-xs font-bold ${cls}`}>{label}</span>;
}

function ConfidenceIntervalBar({
  label,
  ratePct,
  ci,
  bayesPct,
  n,
  willing,
  accentClass = "bg-gold",
}: {
  label: string;
  ratePct: number;
  ci: [number, number];
  bayesPct?: number;
  n: number;
  willing: number;
  accentClass?: string;
}) {
  const lo = Math.max(0, Math.min(100, ci[0]));
  const hi = Math.max(lo, Math.min(100, ci[1]));
  const pt = Math.max(0, Math.min(100, ratePct));
  return (
    <div className="flex flex-col gap-1.5 border border-line bg-panel p-2.5 font-mono text-xs sm:text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-bold text-ink">{label}</span>
        <span className="text-muted">
          <strong className="text-ink">{ratePct}%</strong> ({willing}/{n} คน)
          {bayesPct !== undefined && <span className="text-xs text-dim"> · ปรับฐาน {bayesPct}%</span>}
        </span>
      </div>
      <div className="relative h-3 w-full bg-bg">
        <div
          className="absolute top-1/2 h-1.5 -translate-y-1/2 bg-line-strong"
          style={{ left: `${lo}%`, width: `${Math.max(1.5, hi - lo)}%` }}
        />
        <div
          className={`absolute top-1/2 h-3 w-2 -translate-x-1/2 -translate-y-1/2 ${accentClass}`}
          style={{ left: `${pt}%` }}
        />
      </div>
      <div className="flex justify-between text-xs text-dim">
        <span>0%</span>
        <span>
          ค่าจริงที่น่าจะเป็นไปได้: [{lo}% – {hi}%]
        </span>
        <span>100%</span>
      </div>
    </div>
  );
}

function KaplanMeierChart({ member, guest }: { member: KaplanMeierPoint[]; guest: KaplanMeierPoint[] }) {
  const maxDay = Math.max(1, member[member.length - 1]?.day ?? 0, guest[guest.length - 1]?.day ?? 0);
  const W = 460;
  const H = 175;
  const padL = 42;
  const padR = 16;
  const padT = 14;
  const padB = 28;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const toX = (day: number) => padL + (day / maxDay) * plotW;
  const toY = (pct: number) => padT + ((100 - Math.max(0, Math.min(100, pct))) / 100) * plotH;

  const buildPolyline = (pts: KaplanMeierPoint[]) =>
    pts.map((p) => `${toX(p.day).toFixed(1)},${toY(p.survival_pct).toFixed(1)}`).join(" ");

  const buildBand = (pts: KaplanMeierPoint[]) => {
    if (pts.length < 2) return "";
    const upper = pts.map((p) => `${toX(p.day).toFixed(1)},${toY(p.ci_high).toFixed(1)}`);
    const lower = [...pts].reverse().map((p) => `${toX(p.day).toFixed(1)},${toY(p.ci_low).toFixed(1)}`);
    return [...upper, ...lower].join(" ");
  };

  const dayTicks = Array.from({ length: maxDay + 1 }, (_, i) => i).filter(
    (d) => maxDay <= 7 || d === 0 || d === maxDay || d % Math.ceil(maxDay / 5) === 0,
  );

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="h-44 w-full select-none"
      role="img"
      aria-label="กราฟสัดส่วนคนที่ยังกลับมาใช้งานเทียบ สมาชิก vs Guest"
    >
      {[0, 25, 50, 75, 100].map((yVal) => {
        const y = toY(yVal);
        return (
          <g key={yVal}>
            <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="rgba(255,255,255,0.08)" strokeDasharray="2 3" />
            <text x={padL - 6} y={y + 4} textAnchor="end" fill="#a2aec0" fontSize="11" fontFamily="monospace">
              {yVal}%
            </text>
          </g>
        );
      })}
      {dayTicks.map((d) => {
        const x = toX(d);
        return (
          <text key={d} x={x} y={H - 7} textAnchor="middle" fill="#a2aec0" fontSize="11" fontFamily="monospace">
            วันที่ {d}
          </text>
        );
      })}

      {guest.length >= 2 && <polygon points={buildBand(guest)} fill="rgba(201,158,64,0.12)" />}
      {member.length >= 2 && <polygon points={buildBand(member)} fill="rgba(56,152,236,0.14)" />}

      {guest.length >= 2 && (
        <polyline fill="none" stroke="#c99e40" strokeWidth="2.2" strokeDasharray="4 2" points={buildPolyline(guest)} />
      )}
      {member.length >= 2 && <polyline fill="none" stroke="#3898ec" strokeWidth="2.5" points={buildPolyline(member)} />}

      {guest.map((p) => (
        <circle key={`g-${p.day}`} cx={toX(p.day)} cy={toY(p.survival_pct)} r="3.2" fill="#c99e40" />
      ))}
      {member.map((p) => (
        <circle key={`m-${p.day}`} cx={toX(p.day)} cy={toY(p.survival_pct)} r="3.4" fill="#3898ec" />
      ))}
    </svg>
  );
}

export function AdminDashboardView({ onBack }: AdminDashboardViewProps) {
  const { language, t } = useLanguage();
  const inboxDates = new Intl.DateTimeFormat(language === "th" ? "th-TH" : "en-GB", {
    dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Bangkok",
  });
  const [stats, setStats] = useState<AdminStatsResponse | null>(null);
  const [usersReport, setUsersReport] = useState<AdminUsersResponse | null>(null);
  const [analytics, setAnalytics] = useState<AdminAnalyticsResponse | null>(null);
  const [growth, setGrowth] = useState<AdminGrowthResponse | null>(null);
  const [composerPreset, setComposerPreset] = useState<{ key: number; preset: InboxComposerPreset } | null>(null);
  const composerRef = useRef<HTMLElement | null>(null);
  const [feedbackReport, setFeedbackReport] = useState<AdminFeedbackResponse | null>(null);
  const [sentMessages, setSentMessages] = useState<SentInboxMessage[]>([]);
  const [replyId, setReplyId] = useState<number | null>(null);
  const [feedbackQuery, setFeedbackQuery] = useState("");
  const [feedbackFilter, setFeedbackFilter] = useState<"all" | "member" | "guest">("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filterMode, setFilterMode] = useState<UserFilterMode>("all");
  const [passSourceFilter, setPassSourceFilter] = useState<PassSourceFilter>("all");
  const [sortBy, setSortBy] = useState<SortColumn>("active_days");
  const [sortDesc, setSortDesc] = useState(true);
  const [showAllUsers, setShowAllUsers] = useState(false);
  const [signupRange, setSignupRange] = useState<SignupRange>("all");
  const [signupFrom, setSignupFrom] = useState("");
  const [signupTo, setSignupTo] = useState("");
  const [refererRange, setRefererRange] = useState<"today" | "7d">("today");
  const [confirmDeleteInboxId, setConfirmDeleteInboxId] = useState<number | null>(null);
  const [deletingInboxId, setDeletingInboxId] = useState<number | null>(null);
  const [inboxDeleteError, setInboxDeleteError] = useState<string | null>(null);

  const fetchAll = useCallback(async (signal?: AbortSignal) => {
    const handleFailure = (err: unknown) => {
      if (signal?.aborted) return;
      if (err instanceof Error && err.name === "AbortError") return;
      if (err instanceof ApiError && (err.status === 401 || err.status === 404)) {
        setStats(null);
        setUsersReport(null);
        setAnalytics(null);
        setGrowth(null);
        setFeedbackReport(null);
        setSentMessages([]);
        setReplyId(null);
      }
      setError((prev) => prev ?? (err instanceof Error ? err.message : "ไม่สามารถโหลดข้อมูล Dashboard ได้"));
    };

    try {
      await Promise.allSettled([
        getJson<AdminStatsResponse>("/admin/stats", signal)
          .then((res) => {
            if (!signal?.aborted) setStats(res);
          })
          .catch(handleFailure),
        getJson<AdminUsersResponse>("/admin/users", signal)
          .then((res) => {
            if (!signal?.aborted) setUsersReport(res);
          })
          .catch(handleFailure),
        getJson<AdminAnalyticsResponse>("/admin/analytics", signal)
          .then((res) => {
            if (!signal?.aborted) setAnalytics(res);
          })
          .catch(handleFailure),
        getJson<AdminGrowthResponse>("/admin/growth", signal)
          .then((res) => {
            if (!signal?.aborted) setGrowth(res);
          })
          .catch(handleFailure),
        getJson<AdminFeedbackResponse>("/admin/feedback", signal)
          .then((res) => {
            if (!signal?.aborted) setFeedbackReport(res);
          })
          .catch(handleFailure),
        getJson<SentInboxMessage[]>("/admin/inbox/messages", signal)
          .then((res) => {
            if (!signal?.aborted) setSentMessages((prev) => [
              ...prev.filter((item) => item.id > (res[0]?.id ?? 0)),
              ...res,
            ].slice(0, 30));
          })
          .catch(handleFailure),
      ]);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  const handleRefresh = useCallback(() => {
    setLoading(true);
    setError(null);
    void fetchAll();
  }, [fetchAll]);

  const handleInboxSent = (sent: SentInboxMessage) => {
    setSentMessages((prev) => [sent, ...prev.filter((item) => item.id !== sent.id)].slice(0, 30));
    if (sent.reply_to_feedback_id === null) return;
    setReplyId(null);
    setFeedbackReport((prev) => prev && {
      ...prev,
      items: prev.items.map((item) => item.id === sent.reply_to_feedback_id ? {
        ...item,
        reply_count: item.reply_count + 1,
        last_replied_at: sent.created_at,
      } : item),
    });
  };

  const handleComposeWinback = (user: AdminPromoExpiredUser) => {
    setComposerPreset((prev) => ({
      key: (prev?.key ?? 0) + 1,
      preset: {
        username: user.username,
        category: "promo",
        title: t("Pro ฟรีหมดแล้ว ใช้ต่อได้ในราคาเริ่มต้น 19 บาท"),
        body: t("ขอบคุณที่ใช้ MiniDraft ช่วงโปรโมชัน หากต้องการใช้ฟีเจอร์ Pro ต่อ มีแพ็ก 7 วัน 19 บาท ดูได้ที่หน้าแพ็กเกจ"),
      },
    }));
    composerRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const handleDeleteInboxMessage = async (id: number) => {
    setDeletingInboxId(id);
    setInboxDeleteError(null);
    try {
      await deleteJson(`/admin/inbox/messages/${id}`);
      setSentMessages((prev) => prev.filter((item) => item.id !== id));
      setConfirmDeleteInboxId(null);
    } catch {
      setInboxDeleteError("ลบข้อความไม่สำเร็จ ลองอีกครั้ง");
    } finally {
      setDeletingInboxId(null);
    }
  };

  useEffect(() => {
    const ctrl = new AbortController();
    void fetchAll(ctrl.signal);
    return () => ctrl.abort();
  }, [fetchAll]);

  const filteredFeedbacks = useMemo(() => {
    const items = feedbackReport?.items ?? [];
    const fq = feedbackQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (feedbackFilter === "member" && item.is_guest) return false;
      if (feedbackFilter === "guest" && !item.is_guest) return false;
      if (fq) {
        const hay = `${item.message} ${item.username ?? ""} ${item.display_name ?? ""} ${item.email ?? ""} ${item.page_context ?? ""}`.toLowerCase();
        if (!hay.includes(fq)) return false;
      }
      return true;
    });
  }, [feedbackReport, feedbackFilter, feedbackQuery]);

  const toggleSort = (col: SortColumn) => {
    if (sortBy === col) {
      setSortDesc((d) => !d);
    } else {
      setSortBy(col);
      setSortDesc(true);
    }
  };

  const userScores = useMemo(() => analytics?.user_btyd_scores ?? {}, [analytics]);

  const filteredUsers = useMemo(() => {
    const list = usersReport?.users ?? [];
    const q = query.trim().toLowerCase();
    let signupStart = "";
    let signupEnd = "";
    if (signupRange === "custom") {
      signupStart = signupFrom;
      signupEnd = signupTo;
    } else if (signupRange !== "all") {
      signupStart = bangkokDate(SIGNUP_RANGE_DAYS[signupRange] - 1);
    }
    const matched = list.filter((u) => {
      const signupDay = u.created_at_th.slice(0, 10);
      if (signupStart && signupDay < signupStart) return false;
      if (signupEnd && signupDay > signupEnd) return false;
      if (filterMode === "paid" && u.pass_source !== "paid") return false;
      if (filterMode === "promo_free" && u.pass_source !== "promo_free") return false;
      if (filterMode === "team_member" && u.pass_source !== "team_member") return false;
      if (filterMode === "returning" && u.active_days < 2) return false;
      if (
        filterMode === "engaged" &&
        u.saved_series_games < 1 &&
        u.practice_games < 1 &&
        u.draft_step_index < 1 &&
        u.predict_calls < 2
      ) {
        return false;
      }
      if (filterMode === "draft_saved" && u.saved_series_games < 1) return false;
      if (filterMode === "practice_played" && u.practice_games < 1) return false;
      if (filterMode === "willing" && u.survey_choice !== "willing") return false;
      if (filterMode === "not_willing" && u.survey_choice !== "not_willing") return false;
      if (q) {
        const hay = `${u.username} ${u.display_name} ${u.email ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return [...matched].sort((a, b) => {
      let cmp = 0;
      if (sortBy === "active_days") {
        cmp =
          a.active_days - b.active_days ||
          a.saved_series_games + a.practice_games - (b.saved_series_games + b.practice_games);
      } else if (sortBy === "saved_series_games") {
        cmp = a.saved_series_games - b.saved_series_games || a.active_days - b.active_days;
      } else if (sortBy === "practice_games") {
        cmp = a.practice_games - b.practice_games || a.active_days - b.active_days;
      } else if (sortBy === "rank_games") {
        cmp = (a.rank_games ?? 0) - (b.rank_games ?? 0) || a.active_days - b.active_days;
      } else if (sortBy === "predict_calls") {
        cmp = a.predict_calls - b.predict_calls || a.saved_series_games - b.saved_series_games;
      } else if (sortBy === "p_alive") {
        const sa = userScores[String(a.id)]?.p_alive_pct ?? 0;
        const sb = userScores[String(b.id)]?.p_alive_pct ?? 0;
        cmp = sa - sb || (userScores[String(a.id)]?.behavior_score ?? 0) - (userScores[String(b.id)]?.behavior_score ?? 0);
      } else if (sortBy === "last_activity") {
        cmp = lastActivityKey(a).localeCompare(lastActivityKey(b));
      } else {
        cmp = a.created_at_th.localeCompare(b.created_at_th);
      }
      if (cmp === 0) cmp = a.id - b.id;
      return sortDesc ? -cmp : cmp;
    });
  }, [usersReport, query, filterMode, sortBy, sortDesc, userScores, signupRange, signupFrom, signupTo]);

  const chooseSignupRange = (range: SignupRange) => {
    setSignupRange(range);
    if (range !== "all") {
      // Looking at a signup window means looking for the newest accounts first.
      setSortBy("created_at");
      setSortDesc(true);
    }
  };

  const visibleUsers = showAllUsers ? filteredUsers : filteredUsers.slice(0, INITIAL_VISIBLE_USERS);
  const estimatedGuests =
    stats?.cloudflare && stats.cloudflare.total_uniques > stats.users.total
      ? stats.cloudflare.total_uniques - stats.users.total
      : null;

  const sortHeaderBtn = (col: SortColumn, label: string, alignRight = true) => (
    <button
      type="button"
      onClick={() => toggleSort(col)}
      className={`inline-flex items-center gap-1 font-display text-xs font-bold tracking-wide transition-colors hover:text-gold ${
        alignRight ? "justify-end" : "justify-start"
      } ${sortBy === col ? "text-gold" : "text-muted"}`}
    >
      <span>{label}</span>
      <ArrowUpDown className="h-3.5 w-3.5 shrink-0" />
    </button>
  );

  const btyd = analytics?.btyd_alive;
  const btydTotal = Math.max(1, btyd?.total_clients ?? 1);
  const kmMember = analytics?.kaplan_meier_survival?.member ?? [];
  const kmGuest = analytics?.kaplan_meier_survival?.guest ?? [];
  const aiTrustLiftVsRandom =
    analytics && analytics.ai_trust.random_top5_baseline_pct > 0
      ? (analytics.ai_trust.top5_pct / analytics.ai_trust.random_top5_baseline_pct).toFixed(1)
      : null;

  return (
    <main className="mx-auto flex w-full max-w-[1680px] flex-1 flex-col gap-5 overflow-y-auto px-3 py-4 sm:px-6">
      {/* Top Toolbar */}
      <header className="flex flex-wrap items-center justify-between gap-3 border border-line bg-panel px-4 py-3.5">
        <div className="flex min-w-0 items-center gap-3">
          <BarChart3 className="h-6 w-6 shrink-0 text-gold" />
          <div className="min-w-0">
            <h1 className="truncate font-display text-base font-extrabold tracking-wider text-ink sm:text-xl">
              แดชบอร์ดเจ้าของเว็บ · MINIDRAFT
            </h1>
            <p className="font-mono text-xs text-dim">
              {usersReport ? `อัปเดตล่าสุด: ${usersReport.generated_at_th} (เวลาไทย)` : t("กำลังโหลดข้อมูล...")}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={loading}
            onClick={() => void handleRefresh()}
            className="inline-flex h-9 items-center gap-1.5 border border-line-strong bg-panel-2 px-3.5 font-display text-xs font-semibold text-ink transition-colors hover:border-gold/60 hover:text-gold disabled:opacity-50 sm:text-sm"
          >
            <RefreshCw className={`h-4 w-4 text-gold ${loading ? "animate-spin" : ""}`} />
            <span>รีเฟรช</span>
          </button>
          <button
            type="button"
            onClick={onBack}
            className="inline-flex h-9 items-center gap-1.5 border border-gold/50 bg-gold/10 px-3.5 font-display text-xs font-bold text-gold transition-colors hover:bg-gold hover:text-bg sm:text-sm"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>กลับหน้า Draft</span>
          </button>
        </div>
      </header>

      {error && <div className="border border-red/40 bg-red/10 px-4 py-3 text-sm text-red">{t(error)}</div>}

      {/* Top KPI Cards */}
      {stats && (
        <section className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
          <div className="border border-line bg-panel p-4">
            <div className="flex items-center justify-between text-xs text-muted sm:text-sm">
              <span className="font-display font-bold">สมาชิกทั้งหมด</span>
              <Users className="h-4 w-4 text-blue" />
            </div>
            <div className="mt-1.5 font-mono text-2xl font-extrabold text-ink sm:text-3xl">
              {stats.users.total.toLocaleString()}
            </div>
            <div className="mt-1.5 font-mono text-xs text-dim">
              วันนี้ +{stats.users.new_today} · Google {stats.users.google} · Discord {stats.users.discord}
            </div>
          </div>

          <div className="border border-line bg-panel p-4">
            <div className="flex items-center justify-between text-xs text-muted sm:text-sm">
              <span className="font-display font-bold">กลับมาใช้ซ้ำ (7 วันล่าสุด)</span>
              <Repeat className="h-4 w-4 text-good" />
            </div>
            <div className="mt-1.5 font-mono text-2xl font-extrabold text-good sm:text-3xl">
              {stats.retention
                ? `${(stats.retention.active_returning_7d ?? stats.retention.returning_clients).toLocaleString()} เครื่อง`
                : "-"}
            </div>
            <div className="mt-1.5 font-mono text-xs text-dim">
              {stats.retention
                ? `ขาประจำ 3+ วัน: ${(stats.retention.active_repeat_3plus_7d ?? 0).toLocaleString()} · แวะ 2 วัน: ${(stats.retention.active_returned_once_7d ?? 0).toLocaleString()} · หาย >7 วัน ${(stats.retention.dormant_returning ?? 0).toLocaleString()}`
                : "ไม่มีข้อมูล"}
            </div>
            {stats.retention && (
              <div className="mt-1 font-mono text-[11px] text-dim/90">
                {`วันนี้ ${stats.retention.today_dau} (ซ้ำ ${stats.retention.today_returning}) · สะสมรวม ${stats.retention.returning_clients} เครื่อง`}
              </div>
            )}
          </div>

          <div className="border border-line bg-panel p-4">
            <div className="flex items-center justify-between text-xs text-muted sm:text-sm">
              <span className="font-display font-bold">คนเข้าเว็บทั้งหมด</span>
              <Globe className="h-4 w-4 text-gold" />
            </div>
            <div className="mt-1.5 font-mono text-2xl font-extrabold text-gold sm:text-3xl">
              {stats.cloudflare ? stats.cloudflare.total_uniques.toLocaleString() : "-"}
            </div>
            <div className="mt-1.5 font-mono text-xs text-dim">
              {stats.cloudflare
                ? `วันนี้ ${stats.cloudflare.today_uniques.toLocaleString()} คน · ไม่ล็อกอิน ~${estimatedGuests?.toLocaleString() ?? "-"}`
                : "Cloudflare token ไม่ได้ตั้งค่า"}
            </div>
          </div>

          <div className="border border-line bg-panel p-4">
            <div className="flex items-center justify-between text-xs text-muted sm:text-sm">
              <span className="font-display font-bold">Feedback จากผู้ใช้</span>
              <MessageSquare className="h-4 w-4 text-gold" />
            </div>
            <div className="mt-1.5 font-mono text-2xl font-extrabold text-ink sm:text-3xl">
              {(feedbackReport?.total ?? stats.feedback?.total ?? 0).toLocaleString()}{" "}
              <span className="text-sm font-normal text-muted">ข้อความ</span>
            </div>
            <div className="mt-1.5 font-mono text-xs text-dim">
              วันนี้ +{(feedbackReport?.today ?? stats.feedback?.today ?? 0).toLocaleString()} · สมาชิก{" "}
              {feedbackReport?.member_total ?? 0} · Guest {feedbackReport?.guest_total ?? 0}
            </div>
          </div>
        </section>
      )}

      {growth && <AdminGrowthSection growth={growth} onComposeWinback={handleComposeWinback} />}

      {/* Active Passes & Billing Summary */}
      {stats?.billing && (
        <section className="flex flex-col gap-3.5 border border-gold/35 bg-panel p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Crown className="h-5 w-5 text-gold" />
              <h2 className="font-display text-base font-bold tracking-wide text-ink sm:text-lg">
                แพ็กเกจ &amp; สิทธิ์ Pro ที่กำลังใช้งาน
              </h2>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ["all", `ทั้งหมด (${stats.billing.active_total.toLocaleString()})`],
                  ["paid", `เติมเงินจริง (${stats.billing.active_paid_users.toLocaleString()})`],
                  ["team_member", `สมาชิกทีม (${(stats.billing.active_team_members ?? 0).toLocaleString()})`],
                  ["promo_free", `รับ Pro ฟรี (${stats.billing.active_promo_users.toLocaleString()})`],
                  ...((stats.billing.active_admin_passes ?? 0) > 0
                    ? ([["admin_test", `แอดมิน / Owner (${(stats.billing.active_admin_passes ?? 0).toLocaleString()})`]] as const)
                    : []),
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setPassSourceFilter(key)}
                  className={`h-8 border px-3 font-display text-xs font-semibold transition-colors ${
                    passSourceFilter === key
                      ? "border-gold bg-gold font-bold text-bg"
                      : "border-line-strong bg-bg text-muted hover:text-ink"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="border border-line bg-bg/60 p-3.5">
              <div className="font-display text-xs font-bold text-muted">เติมเงินจริง (กำลังใช้งาน)</div>
              <div className="mt-1 font-mono text-2xl font-extrabold text-good">
                {stats.billing.active_paid_users.toLocaleString()}{" "}
                <span className="text-sm font-normal text-muted">คน</span>
              </div>
              <div className="mt-1 font-mono text-xs text-dim">
                {`Pro ${stats.billing.active_paid_by_tier.pro ?? 0} · Duo ${stats.billing.active_paid_by_tier.duo ?? 0} · Business ${stats.billing.active_paid_by_tier.team_pro ?? 0}`}
              </div>
              <div className="mt-0.5 font-mono text-[11px] text-dim/90">
                {`ยอดชำระรวม ${stats.billing.total_revenue_thb.toLocaleString()} บาท (${stats.billing.total_paid_orders.toLocaleString()} ออเดอร์)`}
              </div>
              {(stats.billing.admin_test_orders ?? 0) > 0 && (
                <div className="mt-0.5 font-mono text-[11px] text-dim">
                  {`ไม่รวมทดสอบแอดมิน ${stats.billing.admin_test_orders} รายการ (${(stats.billing.admin_test_revenue_thb ?? 0).toLocaleString()} บ.)`}
                </div>
              )}
            </div>

            <div className="border border-line bg-bg/60 p-3.5">
              <div className="font-display text-xs font-bold text-muted">รับ Pro ฟรี (กำลังใช้งาน)</div>
              <div className="mt-1 font-mono text-2xl font-extrabold text-gold">
                {stats.billing.active_promo_users.toLocaleString()}{" "}
                <span className="text-sm font-normal text-muted">คน</span>
              </div>
              <div className="mt-1 font-mono text-xs text-dim">
                {`กดรับโปรสะสมทั้งหมด ${stats.billing.total_promo_claims.toLocaleString()} บัญชี`}
              </div>
            </div>

            <div className="border border-line bg-bg/60 p-3.5">
              <div className="font-display text-xs font-bold text-muted">สิทธิ์ที่กำลังใช้งานรวม</div>
              <div className="mt-1 font-mono text-2xl font-extrabold text-ink">
                {stats.billing.active_total.toLocaleString()}{" "}
                <span className="text-sm font-normal text-muted">คน</span>
              </div>
              <div className="mt-1 font-mono text-xs text-dim">
                {`Pro ${stats.billing.active_by_tier.pro ?? 0} · Duo ${stats.billing.active_by_tier.duo ?? 0} · Business ${stats.billing.active_by_tier.team_pro ?? 0}`}
              </div>
              <div className="mt-0.5 font-mono text-[11px] text-dim/90">
                {`สมาชิกทีม (Duo/Business) ${(stats.billing.active_team_members ?? 0).toLocaleString()} คน`}
              </div>
            </div>
          </div>

          <div className="max-h-80 overflow-auto border border-line bg-bg/50">
            <table className="w-full min-w-[780px] border-collapse text-left font-mono text-xs sm:text-sm">
              <thead>
                <tr className="border-b border-line bg-panel-2/70 text-muted">
                  <th className="px-3 py-2 text-xs font-bold text-dim">#</th>
                  <th className="px-3 py-2 text-xs font-bold">บัญชี</th>
                  <th className="px-3 py-2 text-xs font-bold">แพ็ก</th>
                  <th className="px-3 py-2 text-xs font-bold">ประเภท</th>
                  <th className="px-3 py-2 text-right text-xs font-bold">ซื้อ / รับสิทธิ์ (เวลาไทย)</th>
                  <th className="px-3 py-2 text-right text-xs font-bold">หมดอายุ (เวลาไทย)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {(() => {
                  const list = (stats.billing?.active_passes ?? []).filter((item) => {
                    if (passSourceFilter === "admin_test") return Boolean(item.is_admin);
                    if (item.is_admin) return false;
                    if (passSourceFilter === "paid") return item.source === "paid";
                    if (passSourceFilter === "team_member") return item.source === "team_member";
                    if (passSourceFilter === "promo_free") return item.source === "promo_free";
                    return true;
                  });
                  if (list.length === 0) {
                    return (
                      <tr>
                        <td colSpan={6} className="px-4 py-6 text-center text-dim">
                          ยังไม่มีผู้ใช้ที่มีสิทธิ์กำลังใช้งาน
                        </td>
                      </tr>
                    );
                  }
                  return list.map((item, idx) => (
                    <tr key={`${item.user_id}-${item.tier}`} className="hover:bg-panel-2/40">
                      <td className="px-3 py-2 text-dim">{idx + 1}</td>
                      <td className="max-w-[260px] px-3 py-2">
                        <div className="truncate font-bold text-gold">@{item.username}</div>
                        <div className="truncate text-xs text-ink">{item.display_name}</div>
                        {item.email && <div className="truncate text-[11px] text-dim">{item.email}</div>}
                      </td>
                      <td className="px-3 py-2">
                        <span className="border border-line-strong bg-panel px-2 py-0.5 text-xs font-bold text-ink">
                          {formatPassTierLabel(item.tier)}
                        </span>
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex flex-col items-start gap-0.5">
                          {item.is_admin ? (
                            <span className="border border-blue/50 bg-blue/15 px-2 py-0.5 text-xs font-bold text-blue">
                              Owner / แอดมิน
                            </span>
                          ) : item.source === "paid" ? (
                            <span className="border border-good/40 bg-good/15 px-2 py-0.5 text-xs font-bold text-good">
                              {`เติมเงิน · ${item.paid_amount_thb.toLocaleString()} บ.`}
                            </span>
                          ) : item.source === "team_member" ? (
                            <span className="border border-blue/40 bg-blue/15 px-2 py-0.5 text-xs font-bold text-blue">
                              {`สมาชิกทีม (@${item.team_owner_username ?? "-"})`}
                            </span>
                          ) : item.source === "promo_free" ? (
                            <span className="border border-gold/40 bg-gold/15 px-2 py-0.5 text-xs font-bold text-gold">
                              Pro ฟรี
                            </span>
                          ) : (
                            <span className="border border-line-strong bg-panel-2 px-2 py-0.5 text-xs text-muted">
                              Manual
                            </span>
                          )}
                          {item.is_admin && item.paid_orders > 0 && (
                            <span className="text-[11px] text-dim">
                              {`ทดสอบ · ${item.paid_amount_thb.toLocaleString()} บ.`}
                            </span>
                          )}
                          {item.source !== "team_member" && item.team_owner_username && (
                            <span className="text-[11px] text-dim">
                              {`ทีม @${item.team_owner_username}`}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2 text-right">
                        <div className="font-bold text-ink">{item.acquired_at_th ?? item.claimed_at_th ?? "-"}</div>
                        <div className="text-[11px] text-dim">
                          {item.source === "paid"
                            ? "ชำระเงิน"
                            : item.source === "promo_free"
                              ? "กดรับฟรี"
                              : item.source === "team_member"
                                ? "สิทธิ์ทีม"
                                : "กำหนดเอง"}
                        </div>
                      </td>
                      <td className="px-3 py-2 text-right">
                        <div className="font-bold text-ink">{item.expires_at_th}</div>
                        <div className="text-[11px] text-dim">{`เหลือ ${item.days_left} วัน`}</div>
                      </td>
                    </tr>
                  ));
                })()}
              </tbody>
            </table>
          </div>

          {(stats.billing.recent_orders ?? []).length > 0 && (
            <details className="border border-line bg-bg/50 px-3.5 py-2.5 text-xs">
              <summary className="cursor-pointer font-display font-bold text-ink select-none hover:text-gold">
                {`ประวัติคำสั่งซื้อทั้งหมด (${(stats.billing.recent_orders ?? []).length.toLocaleString()} รายการล่าสุด)`}
              </summary>
              <div className="mt-2.5 max-h-64 overflow-auto border-t border-line pt-2.5">
                <table className="w-full min-w-[680px] border-collapse text-left font-mono text-xs">
                  <thead>
                    <tr className="border-b border-line bg-panel-2/70 text-muted">
                      <th className="px-2.5 py-1.5 font-bold">บัญชี</th>
                      <th className="px-2.5 py-1.5 font-bold">แพ็ก</th>
                      <th className="px-2.5 py-1.5 font-bold">ราคา</th>
                      <th className="px-2.5 py-1.5 font-bold">สถานะ</th>
                      <th className="px-2.5 py-1.5 text-right font-bold">สร้างเมื่อ (เวลาไทย)</th>
                      <th className="px-2.5 py-1.5 text-right font-bold">ชำระเมื่อ (เวลาไทย)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {(stats.billing.recent_orders ?? []).map((order) => (
                      <tr key={order.id} className="hover:bg-panel-2/40">
                        <td className="px-2.5 py-1.5">
                          <span className="font-bold text-gold">@{order.username}</span>
                          {order.is_admin && (
                            <span className="ml-1.5 border border-blue/40 bg-blue/10 px-1.5 py-0.5 text-xs text-blue">
                              แอดมิน
                            </span>
                          )}
                        </td>
                        <td className="px-2.5 py-1.5 text-ink">{`${formatPassTierLabel(order.tier)} · ${order.days} วัน`}</td>
                        <td className="px-2.5 py-1.5 tabular-nums text-ink">{`${order.amount_thb.toLocaleString()} บ.`}</td>
                        <td className="px-2.5 py-1.5">
                          <span
                            className={`border px-2 py-0.5 text-xs font-bold ${
                              order.status === "paid"
                                ? "border-good/40 bg-good/15 text-good"
                                : order.status === "pending"
                                  ? "border-gold/40 bg-gold/15 text-gold"
                                  : "border-line-strong bg-panel-2 text-dim"
                            }`}
                          >
                            {order.status === "paid" ? "จ่ายสำเร็จ" : order.status === "pending" ? "รอชำระ" : "ปิดรายการ"}
                          </span>
                        </td>
                        <td className="px-2.5 py-1.5 text-right text-dim">{order.created_at_th}</td>
                        <td className="px-2.5 py-1.5 text-right text-ink">{order.paid_at_th ?? "-"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          )}
        </section>
      )}

      <section ref={composerRef} className="grid min-w-0 scroll-mt-4 gap-3 border border-line bg-panel p-4 sm:p-5">
        <h2 className="font-display text-base font-bold text-ink">{t("ส่งประกาศหรือข้อความส่วนตัว")}</h2>
        <AdminInboxComposer
          key={composerPreset?.key ?? 0}
          preset={composerPreset?.preset}
          onSent={handleInboxSent}
        />
        <details className="min-w-0 border-t border-line pt-2">
          <summary className="min-h-8 cursor-pointer text-sm font-semibold text-ink">{t("ข้อความที่ส่งล่าสุด")}</summary>
          {inboxDeleteError && <p role="alert" className="py-1 text-xs text-red">{t(inboxDeleteError)}</p>}
          {sentMessages.length > 0 ? (
            <ol className="max-h-72 divide-y divide-line overflow-y-auto">
              {sentMessages.map((item) => (
                <li key={item.id} className="min-w-0 py-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span>{t(INBOX_CATEGORY_LABEL[item.category])}</span>
                      <span className="wrap-anywhere">{item.target_username ? `@${item.target_username}` : t("ทุกคน")}</span>
                      <time dateTime={item.created_at}>{inboxDates.format(new Date(item.created_at))}</time>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {confirmDeleteInboxId === item.id ? (
                        <>
                          <button
                            type="button"
                            disabled={deletingInboxId === item.id}
                            onClick={() => void handleDeleteInboxMessage(item.id)}
                            className="min-h-7 border border-red/60 bg-red/15 px-2 font-semibold text-red hover:bg-red hover:text-bg disabled:opacity-50"
                          >
                            {t("ยืนยันลบ")}
                          </button>
                          <button
                            type="button"
                            disabled={deletingInboxId === item.id}
                            onClick={() => setConfirmDeleteInboxId(null)}
                            className="min-h-7 border border-line-strong px-2 text-muted hover:text-ink disabled:opacity-50"
                          >
                            {t("ยกเลิก")}
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteInboxId(item.id)}
                          className="min-h-7 border border-line-strong px-2 text-muted hover:border-red/60 hover:text-red"
                        >
                          {t("ลบ")}
                        </button>
                      )}
                    </div>
                  </div>
                  <p className="text-sm font-bold text-ink wrap-anywhere">{item.title}</p>
                  <p className="text-sm whitespace-pre-wrap wrap-anywhere text-muted">{item.body}</p>
                </li>
              ))}
            </ol>
          ) : <p className="text-sm text-muted">{t("ยังไม่มีข้อความที่ส่ง")}</p>}
        </details>
      </section>

      {/* Written User Feedback Inbox */}
      {feedbackReport && (
      <section className="flex flex-col gap-3.5 border border-gold/35 bg-panel p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <MessageSquare className="h-5 w-5 text-gold" />
            <h2 className="font-display text-base font-bold tracking-wide text-ink sm:text-lg">
              {t("ความคิดเห็นจากผู้ใช้")} ({filteredFeedbacks.length.toLocaleString()} / {feedbackReport.total.toLocaleString()})
            </h2>
          </div>

          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            <div className="relative min-w-0 flex-1 sm:w-72 sm:flex-none">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-dim" />
              <input
                type="search"
                value={feedbackQuery}
                onChange={(e) => setFeedbackQuery(e.target.value)}
                placeholder={t("ค้นหาข้อความหรือชื่อผู้ใช้")}
                aria-label={t("ค้นหาข้อความหรือชื่อผู้ใช้")}
                className="h-9 w-full border border-line-strong bg-bg pr-3 pl-9 font-mono text-xs text-ink placeholder:text-dim focus:border-gold focus:outline-none sm:text-sm"
              />
            </div>
            {(
              [
                ["all", "ทั้งหมด"],
                ["member", "เฉพาะสมาชิก"],
                ["guest", "ผู้เล่นแบบ Guest"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFeedbackFilter(key)}
                className={`h-9 border px-3 font-display text-xs font-semibold transition-colors ${
                  feedbackFilter === key
                    ? "border-gold bg-gold font-bold text-bg"
                    : "border-line-strong bg-bg text-muted hover:text-ink"
                }`}
              >
                {t(label)}
              </button>
            ))}
          </div>
        </div>

        {filteredFeedbacks.length === 0 ? (
          <div className="border border-line bg-bg/50 px-4 py-8 text-center font-mono text-xs text-dim sm:text-sm">
            {t(loading ? "กำลังโหลดข้อความ…" : "ไม่มีข้อความตามตัวกรองนี้")}
          </div>
        ) : (
          <div className="max-h-96 divide-y divide-line overflow-y-auto border border-line bg-bg/50">
            {filteredFeedbacks.map((item) => (
              <div key={item.id} className="flex flex-col gap-1.5 px-4 py-3 hover:bg-panel-2/40">
                <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-xs">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="text-dim">#{item.id}</span>
                    {item.username ? (
                      <>
                        <span className="font-bold text-gold">@{item.username}</span>
                        {item.display_name && item.display_name !== item.username && (
                          <span className="text-ink wrap-anywhere">({item.display_name})</span>
                        )}
                        {item.email && <span className="text-dim wrap-anywhere">{item.email}</span>}
                      </>
                    ) : item.is_guest ? (
                      <span className="border border-line-strong bg-panel-2 px-1.5 py-0.5 text-[11px] text-muted">
                        {t("ผู้เล่นแบบ Guest")}
                      </span>
                    ) : (
                      <span className="border border-line-strong bg-panel-2 px-1.5 py-0.5 text-[11px] text-muted">
                        {t("สมาชิกที่ลบบัญชี")}
                      </span>
                    )}
                    {item.page_context && (
                      <span className="border border-line bg-panel px-1.5 py-0.5 text-[11px] text-dim">
                        {item.page_context}
                      </span>
                    )}
                  </div>
                  <span className="shrink-0 text-dim">{item.created_at_th} (UTC+7)</span>
                </div>
                <p className="text-sm leading-relaxed whitespace-pre-wrap break-words text-ink">
                  {item.message}
                </p>
                {item.user_id !== null && item.username && (
                  <>
                    <div className="flex flex-wrap items-center gap-2">
                      <button type="button" aria-expanded={replyId === item.id}
                        onClick={() => setReplyId((id) => id === item.id ? null : item.id)}
                        className="min-h-8 border border-line-strong px-2 text-xs font-bold text-ink hover:border-gold hover:text-gold">
                        {t("ตอบกลับทางข้อความ")}
                      </button>
                      {item.reply_count > 0 && item.last_replied_at && (
                        <span className="flex flex-wrap items-center gap-1 text-xs text-good">
                          {t("ตอบกลับแล้ว")}
                          <time dateTime={item.last_replied_at}>{inboxDates.format(new Date(item.last_replied_at))}</time>
                        </span>
                      )}
                    </div>
                    {replyId === item.id && (
                      <div className="min-w-0 border border-line bg-panel p-3">
                        <AdminInboxComposer
                          key={item.id}
                          reply={{ id: item.id, userId: item.user_id, username: item.username }}
                          onCancel={() => setReplyId(null)}
                          onSent={handleInboxSent}
                        />
                      </div>
                    )}
                  </>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
      )}

      {/* Plain-Thai Behavior & AI Summary Section */}
      {analytics && (
        <section className="flex flex-col gap-4 border border-gold/35 bg-panel p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sigma className="h-5 w-5 text-gold" />
              <h2 className="font-display text-base font-bold tracking-wide text-ink sm:text-lg">
                พฤติกรรมผู้ใช้ &amp; ประสิทธิภาพ AI
              </h2>
            </div>
          </div>

          {/* Row 3: Operational AI Usage, Trust & Devices */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <div className="border border-line bg-bg/60 p-4 font-mono text-xs sm:text-sm">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 font-display text-sm font-bold text-ink sm:text-base">
                <span className="flex items-center gap-1.5">
                  <Cpu className="h-4 w-4 text-gold" /> ยอดเรียก AI (สมาชิก vs Guest) &amp; ความเร็ว
                </span>
                <span
                  className={`flex items-center gap-1 border px-2 py-0.5 font-mono text-xs font-bold ${
                    analytics.experiment_guardrails?.latency_sla.status === "pass"
                      ? "border-good/50 bg-good/15 text-good"
                      : analytics.experiment_guardrails?.latency_sla.status === "warn"
                        ? "border-red/50 bg-red/15 text-red"
                        : "border-line bg-panel text-dim"
                  }`}
                >
                  <ShieldCheck className="h-3.5 w-3.5" />
                  {analytics.experiment_guardrails?.latency_sla.status === "pass"
                    ? `ตอบเร็วมาก (${analytics.latency.p95_ms} ms)`
                    : analytics.experiment_guardrails?.latency_sla.status === "warn"
                      ? "ช้าเกิน 500 ms"
                      : "รอเก็บข้อมูล"}
                </span>
              </div>
              <div className="flex items-center justify-between text-muted">
                <span>
                  สมาชิก: <strong className="text-blue">{analytics.guest_vs_member_predicts.member}</strong> (
                  {analytics.guest_vs_member_predicts.member_share_pct}%)
                </span>
                <span>
                  Guest: <strong className="text-gold">{analytics.guest_vs_member_predicts.guest}</strong> (
                  {analytics.guest_vs_member_predicts.guest_share_pct}%)
                </span>
              </div>
              <div className="mt-2 text-xs text-dim">
                รวม {analytics.latency.total_requests} ครั้ง · เฉลี่ย{" "}
                <strong className="text-ink">{analytics.latency.mean_ms} ms</strong> · ปกติ{" "}
                <strong className="text-good">{analytics.latency.p50_ms} ms</strong>
              </div>
            </div>

            <div className="border border-line bg-bg/60 p-4 font-mono text-xs sm:text-sm">
              <div className="mb-2 flex items-center justify-between font-display text-sm font-bold text-ink sm:text-base">
                <span className="flex items-center gap-1.5">
                  <Sparkles className="h-4 w-4 text-good" /> คนเชื่อคำแนะนำ AI แค่ไหน?
                </span>
                <span className="font-mono text-xs text-dim">{analytics.ai_trust.total_logged_picks} ตัวที่หยิบ</span>
              </div>
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted">
                <span>
                  หยิบตัวอันดับ #1: <strong className="text-good">{analytics.ai_trust.top1_pct}%</strong>
                </span>
                <span>
                  ติด Top 5: <strong className="text-gold">{analytics.ai_trust.top5_pct}%</strong>
                </span>
                <span>
                  ติด Top 10: <strong className="text-ink">{analytics.ai_trust.top10_pct}%</strong>
                </span>
              </div>
              <div className="mt-2 text-xs text-dim">
                {analytics.ai_trust.total_logged_picks > 0
                  ? `เลือกตาม Top-5 สูงกว่าเดาสุ่ม (3.85%) ถึง ${aiTrustLiftVsRandom ?? "-"} เท่า`
                  : "กำลังรอเก็บข้อมูลการกดหยิบฮีโร่หลัง Deploy"}
              </div>
            </div>

            <div className="border border-line bg-bg/60 p-4 font-mono text-xs sm:text-sm">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 font-display text-sm font-bold text-ink sm:text-base">
                <span className="flex items-center gap-1.5">
                  <Activity className="h-4 w-4 text-blue" /> เล่นจบเกม, อุปกรณ์ &amp; เครื่องมือ
                </span>
                <span className="font-mono text-xs text-dim">
                  เริ่ม/จบ 18 ตัว: ดราฟต์ {analytics.feature_usage.draft_started ?? "-"}/
                  {analytics.feature_usage.draft_completed_18} · ซ้อม {analytics.feature_usage.practice_started ?? "-"}/
                  {analytics.feature_usage.practice_completed_18}
                </span>
              </div>
              <FeatureUsageBars
                items={[
                  { label: t("แท็บซ้อมกับ AI"), value: analytics.feature_usage.tabs?.practice ?? 0 },
                  { label: t("แท็บวิเคราะห์"), value: analytics.feature_usage.tabs?.analytics ?? 0 },
                  { label: t("แท็บแพ็กเกจ"), value: analytics.feature_usage.tabs?.plans ?? 0 },
                  { label: t("แท็บโปรไฟล์"), value: analytics.feature_usage.tabs?.profile ?? 0 },
                  { label: t("สลับฮีโร่"), value: analytics.feature_usage.tools.replace_hero },
                  { label: t("เลือกเลน"), value: analytics.feature_usage.tools.pick_lane },
                  { label: "Global Ban", value: analytics.feature_usage.tools.global_ban ?? 0 },
                  { label: t("ปิดคำใบ้ตอนซ้อม"), value: analytics.feature_usage.tools.practice_hints_off ?? 0 },
                  { label: t("จับเวลา"), value: analytics.feature_usage.tools.timer_start },
                  { label: t("ฮีโร่พูล"), value: analytics.feature_usage.tools.hero_pools ?? 0 },
                  { label: t("รายงาน PDF"), value: analytics.feature_usage.tools.scouting_pdf ?? 0 },
                  { label: t("กดเข้าแบบ Guest"), value: analytics.feature_usage.funnel?.auth_skip_guest ?? 0 },
                ]}
              />
              <div className="mt-2 text-xs text-dim">
                มือถือ {analytics.feature_usage.devices.mobile} / คอม {analytics.feature_usage.devices.desktop} · ลีก:{" "}
                {Object.entries(analytics.feature_usage.leagues)
                  .map(([k, v]) => `${k}:${v}`)
                  .join(" · ")}
              </div>
            </div>
          </div>

          {/* Advanced statistics (collapsed by default) */}
          <details className="border border-line bg-bg/40 px-3.5 py-2.5">
            <summary className="flex min-h-8 cursor-pointer items-center gap-2 font-display text-xs font-bold text-ink select-none hover:text-gold sm:text-sm">
              <Sigma className="h-4 w-4 text-gold" />
              <span>{t("สถิติขั้นสูง: โอกาสกลับมา, กลุ่มผู้ใช้ และความเต็มใจจ่าย")}</span>
            </summary>
            <div className="mt-3 flex flex-col gap-4">
            {/* Row 1: 3 Core Plain-Thai Insight Cards */}
            <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
              {/* Card 1: Tomorrow Return Probability */}
              <div className="flex flex-col gap-3 border border-line bg-bg/60 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-display text-sm font-bold text-good sm:text-base">
                    1. โอกาสที่คนจะกลับมาใช้วันพรุ่งนี้
                  </span>
                  <span className="font-mono text-xs text-dim">
                    14 วันข้างหน้าใช้เฉลี่ย{" "}
                    {analytics.markov_retention.expected_active_days_14d ??
                      analytics.markov_retention.expected_active_streak_days}{" "}
                    วัน
                  </span>
                </div>

                {analytics.markov_retention.matrix_3x3 ? (
                  <div className="overflow-x-auto">
                  <table className="w-full min-w-[320px] border-collapse border border-line font-mono text-xs sm:text-sm">
                    <thead>
                      <tr className="border-b border-line bg-panel text-muted">
                        <th className="px-2.5 py-2 text-left">กลุ่มผู้ใช้เดิม</th>
                        <th className="px-2.5 py-2 text-right">วัดจาก</th>
                        <th className="px-2.5 py-2 text-right text-good">กลับมาวันถัดไป</th>
                        <th className="px-2.5 py-2 text-right text-dim">เงียบหายไป</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {analytics.markov_retention.matrix_3x3.map((row) => (
                        <tr key={row.from_state} className="bg-panel/40">
                          <td className="px-2.5 py-2 font-bold text-ink">
                            {MARKOV_STATE_LABELS_TH[row.from_state] ?? row.from_state}
                          </td>
                          <td className="px-2.5 py-2 text-right text-dim">{row.sample}</td>
                          <td
                            className="px-2.5 py-2 text-right font-bold text-good"
                            style={{ backgroundColor: `rgba(74, 222, 128, ${Math.min(0.28, row.to_active_pct / 220)})` }}
                          >
                            {row.to_active_pct}%
                          </td>
                          <td
                            className="px-2.5 py-2 text-right text-muted"
                            style={{ backgroundColor: `rgba(255, 255, 255, ${Math.min(0.08, row.to_dormant_pct / 900)})` }}
                          >
                            {row.to_dormant_pct}%
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  </div>
                ) : null}

                <div className="border-l-2 border-good/60 bg-panel/60 px-3 py-2 font-mono text-xs leading-relaxed text-ink sm:text-sm">
                  <strong className="text-good">สรุป:</strong> คนเข้าวันแรก 100 คน จะกลับมาพรุ่งนี้ ~
                  {Math.round(analytics.markov_retention.transitions.new_to_active_pct)} คน · แต่ถ้ากลับมาแล้ว โอกาสใช้ต่อจะเพิ่มเป็น{" "}
                  <strong className="text-good">{analytics.markov_retention.transitions.retained_to_active_pct}%</strong>{" "}
                  (ระยะยาวเหลือแอคทีฟ ~{analytics.markov_retention.steady_state_active_pct ?? 0}%)
                </div>
              </div>

              {/* Card 2: Do Heavy Users Actually Want to Pay More? */}
              <div className="flex flex-col gap-3 border border-line bg-bg/60 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-display text-sm font-bold text-gold sm:text-base">
                    2. คนที่ใช้เว็บจริง ยอมจ่ายมากกว่าขาจรไหม?
                  </span>
                  <PowerBadge summary={analytics.experiment_guardrails?.wtp_engaged_vs_casual} />
                </div>

                <ConfidenceIntervalBar
                  label="กลุ่มใช้จริง (เข้าซ้ำ 2+ วัน / เล่นเกม / เรียก AI 10+)"
                  ratePct={analytics.bayesian_wtp.engaged.empirical_pct}
                  ci={analytics.bayesian_wtp.engaged.wilson_ci_95}
                  bayesPct={analytics.bayesian_wtp.engaged.bayes_posterior_pct}
                  n={analytics.bayesian_wtp.engaged.n}
                  willing={analytics.bayesian_wtp.engaged.willing}
                  accentClass="bg-good"
                />
                <ConfidenceIntervalBar
                  label="กลุ่มขาจร (เพิ่งลองเข้าครั้งแรก)"
                  ratePct={analytics.bayesian_wtp.casual.empirical_pct}
                  ci={analytics.bayesian_wtp.casual.wilson_ci_95}
                  bayesPct={analytics.bayesian_wtp.casual.bayes_posterior_pct}
                  n={analytics.bayesian_wtp.casual.n}
                  willing={analytics.bayesian_wtp.casual.willing}
                  accentClass="bg-blue"
                />

                <div className="border-l-2 border-gold/60 bg-panel/60 px-3 py-2 font-mono text-xs leading-relaxed text-ink sm:text-sm">
                  <strong className="text-gold">สรุป:</strong>{" "}
                  {analytics.bayesian_wtp.engaged_vs_casual_test.significant_95
                    ? `กลุ่มใช้จริงพร้อมจ่ายสูงกว่าขาจรอย่างชัดเจน (+${analytics.bayesian_wtp.engaged_vs_casual_test.diff_pct}%)`
                    : `ผลต่างยังไม่ชัดเจนทางสถิติ (p=${analytics.bayesian_wtp.engaged_vs_casual_test.p_value}) · Guest พร้อมจ่าย ${analytics.bayesian_wtp.guests.empirical_pct}%`}
                </div>
              </div>

              {/* Card 3: Active Users Remaining + Member vs Guest Loyalty */}
              <div className="flex flex-col gap-3 border border-line bg-bg/60 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-display text-sm font-bold text-blue sm:text-base">
                    3. เหลือคนใช้งานอยู่จริงกี่เครื่อง &amp; สมาชิกติดเว็บแค่ไหน?
                  </span>
                  <PowerBadge summary={analytics.experiment_guardrails?.member_vs_guest_retention} />
                </div>

                {btyd && (
                  <div className="flex flex-col gap-2 border border-line bg-panel p-3 font-mono text-xs sm:text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <span className="font-bold text-ink">
                        คาดว่ายังไม่เลิกใช้: <strong className="text-good">{btyd.expected_alive_clients}</strong> /{" "}
                        {btyd.total_clients} เครื่อง
                      </span>
                      <span className="text-xs text-dim">7 วันหน้า ~{btyd.expected_7d_repeat_visits} ครั้ง</span>
                    </div>
                    <div className="flex h-3 w-full overflow-hidden bg-bg">
                      <div
                        className="bg-blue"
                        style={{ width: `${(btyd.segments.new_today / btydTotal) * 100}%` }}
                        title={`เข้าใหม่วันนี้: ${btyd.segments.new_today}`}
                      />
                      <div
                        className="bg-good"
                        style={{ width: `${(btyd.segments.active_core / btydTotal) * 100}%` }}
                        title={`ขาประจำ (>=70%): ${btyd.segments.active_core}`}
                      />
                      <div
                        className="bg-gold"
                        style={{ width: `${(btyd.segments.slipping / btydTotal) * 100}%` }}
                        title={`กำลังจะหาย (30-69%): ${btyd.segments.slipping}`}
                      />
                      <div
                        className="bg-line-strong"
                        style={{ width: `${(btyd.segments.dormant / btydTotal) * 100}%` }}
                        title={`หายไปแล้ว (<30%): ${btyd.segments.dormant}`}
                      />
                    </div>
                    <div className="flex flex-wrap justify-between gap-x-3 gap-y-1 text-xs text-dim">
                      <span className="text-blue">ใหม่วันนี้ {btyd.segments.new_today}</span>
                      <span className="text-good">ขาประจำ {btyd.segments.active_core}</span>
                      <span className="text-gold">ใกล้หาย {btyd.segments.slipping}</span>
                      <span>หายแล้ว {btyd.segments.dormant}</span>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 gap-2 font-mono text-xs sm:grid-cols-2 sm:text-sm">
                  <div className="border border-line bg-panel p-2.5">
                    <div className="text-xs text-dim">สมาชิก vs คนไม่ล็อกอิน</div>
                    <div className="mt-0.5 font-extrabold text-blue">
                      กลับมาบ่อยกว่า {analytics.member_vs_guest_retention.relative_risk} เท่า
                    </div>
                    <div className="mt-0.5 text-xs text-dim">
                      สมาชิก {analytics.member_vs_guest_retention.member.rate_pct}% vs Guest{" "}
                      {analytics.member_vs_guest_retention.guest.rate_pct}%
                    </div>
                  </div>
                  <div className="border border-line bg-panel p-2.5">
                    <div className="text-xs text-dim">ยอดใช้งานกระจุกตัวสูง</div>
                    <div className="mt-0.5 font-extrabold text-gold">
                      Top 10% สร้าง {analytics.usage_distribution.top_10pct_share_pct}% เกม
                    </div>
                    <div className="mt-0.5 text-xs text-dim">
                      พรุ่งนี้คาดว่าเข้า ~<strong className="text-good">{analytics.load_forecast.dau_next_day.expected_next_day}</strong> คน
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Row 2: Retention Survival Chart + What Behavior Drives WTP? */}
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {/* Card 4: Visual Survival Curve */}
              <div className="flex flex-col gap-3 border border-line bg-bg/60 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-display text-sm font-bold text-ink sm:text-base">
                    4. กราฟความอยู่รอด: ผ่านไปกี่วันคนถึงเลิกเข้าเว็บ?
                  </span>
                  <div className="flex items-center gap-3 font-mono text-xs">
                    <span className="flex items-center gap-1.5 text-blue">
                      <span className="inline-block h-2 w-3.5 bg-blue" /> สมาชิก ({kmMember[0]?.at_risk ?? 0})
                    </span>
                    <span className="flex items-center gap-1.5 text-gold">
                      <span className="inline-block h-2 w-3.5 bg-gold" /> ไม่ล็อกอิน ({kmGuest[0]?.at_risk ?? 0})
                    </span>
                  </div>
                </div>

                <div className="border border-line bg-panel/70 px-2 pt-2 pb-1">
                  <KaplanMeierChart member={kmMember} guest={kmGuest} />
                </div>

                <div className="font-mono text-xs leading-relaxed text-dim">
                  เส้นยิ่งอยู่สูง = คนยังอยู่เยอะ · อัตรากลับมาใช้ซ้ำจริง:{" "}
                  {analytics.markov_retention.survival_curve
                    .map((s) => `วันที่ ${s.day}: ${s.pct}% (${s.survived}/${s.eligible})`)
                    .join(" · ")}
                </div>
              </div>

              {/* Card 5: Which Behavior Makes People Willing to Pay? */}
              <div className="flex flex-col gap-3 border border-line bg-bg/60 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-display text-sm font-bold text-ink sm:text-base">
                    5. พฤติกรรมแบบไหน ทำให้คนอยากจ่ายเงินมากที่สุด?
                  </span>
                  <span className="font-mono text-xs text-dim">
                    {analytics.bayesian_wtp.spearman_engagement_vs_wtp.p_value < 0.05
                      ? "ภาพรวมการใช้งานสัมพันธ์กับการพร้อมจ่าย"
                      : "ภาพรวม: ความถี่ใช้งานยังไม่ค่อยตรงกับปุ่มพร้อมจ่าย"}
                  </span>
                </div>

                <div className="overflow-x-auto border border-line bg-panel/70">
                  <table className="w-full border-collapse font-mono text-xs sm:text-sm">
                    <thead>
                      <tr className="border-b border-line bg-panel text-muted">
                        <th className="px-2.5 py-2 text-left">พฤติกรรมการใช้งาน</th>
                        <th className="px-2.5 py-2 text-left">ความเชื่อมโยง</th>
                        <th className="px-2.5 py-2 text-right">กลุ่มทำบ่อย</th>
                        <th className="px-2.5 py-2 text-right">กลุ่มไม่ทำ</th>
                        <th className="px-2.5 py-2 text-right">ต่างกัน</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {(analytics.behavioral_signals ?? []).map((sig) => {
                        let statusText = "ยังไม่ชัด (คนตอบน้อย)";
                        let statusClass = "text-dim";
                        if (sig.p_value < 0.05) {
                          statusText = sig.rho >= 0 ? "ยิ่งทำยิ่งอยากจ่าย" : "ยิ่งทำยิ่งไม่อยากจ่าย";
                          statusClass = "font-bold text-good";
                        } else if (Math.abs(sig.rho) >= 0.1) {
                          statusText = sig.rho >= 0 ? "เริ่มมีแนวโน้ม +" : "เริ่มมีแนวโน้ม -";
                          statusClass = "text-gold";
                        }
                        return (
                          <tr key={sig.key} className="hover:bg-panel-2/40">
                            <td className="px-2.5 py-2 text-ink">{FEATURE_LABELS_TH[sig.key] ?? sig.label}</td>
                            <td className={`px-2.5 py-2 ${statusClass}`} title={`rho=${sig.rho}, p=${sig.p_value}`}>
                              {statusText}
                            </td>
                            <td className="px-2.5 py-2 text-right text-ink">
                              {sig.high_wtp_pct}% <span className="text-xs text-dim">({sig.high_n})</span>
                            </td>
                            <td className="px-2.5 py-2 text-right text-dim">
                              {sig.low_wtp_pct}% ({sig.low_n})
                            </td>
                            <td className="px-2.5 py-2 text-right font-bold text-gold">
                              {sig.lift > 0 ? `${sig.lift} เท่า` : "-"}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
            </div>
          </details>

          {/* Collapsible Deep Math / Citations Reference for Optional Reading */}
          <details className="border border-line bg-bg/40 px-3.5 py-2.5 font-mono text-xs leading-relaxed text-muted">
            <summary className="flex cursor-pointer items-center gap-2 font-display text-xs font-bold text-ink select-none hover:text-gold sm:text-sm">
              <BookOpen className="h-4 w-4 text-gold" />
              <span>วิธีคำนวณ &amp; ทฤษฎีอ้างอิง</span>
            </summary>
            <div className="mt-2.5 grid grid-cols-1 gap-3 border-t border-line pt-2.5 md:grid-cols-2">
              <div>
                <strong className="text-ink">1. BTYD P(Alive) &amp; Gamma-Poisson (Fader, Hardie &amp; Lee 2005, 2009):</strong>{" "}
                ใช้ความถี่การเข้า, วันที่ล่าสุด และอายุบัญชี คำนวณโอกาสที่ผู้ใช้ยังไม่เลิกใช้แบบ Non-contractual
              </div>
              <div>
                <strong className="text-ink">2. Markov Retention (Pfeifer &amp; Carraway 2000):</strong>{" "}
                ตาราง 3×3 คำนวณโอกาสย้ายสถานะรายวัน (เข้าใหม่ / แอคทีฟ / หายไป) และคาดการณ์จำนวนวันที่เข้าใน 14 วัน
              </div>
              <div>
                <strong className="text-ink">3. Kaplan–Meier Survival (Kaplan &amp; Meier 1958):</strong>{" "}
                เส้นอัตราอยู่รอดที่หักลบคนที่เพิ่งเข้ามาใหม่ไม่ให้ตัวหารเพี้ยน พร้อมช่วงความเชื่อมั่น 95% Greenwood
              </div>
              <div>
                <strong className="text-ink">4. Wilson (1927), Katz (1978), Kohavi (2020) &amp; Sifa (2015):</strong>{" "}
                ช่วงความเชื่อมั่นสำหรับ sample เล็ก, การคำนวณ Power กันด่วนสรุป และอันดับพฤติกรรมที่สัมพันธ์กับ WTP
              </div>
            </div>
          </details>
        </section>
      )}

      {/* Power Users & User Activity Table */}
      <section className="flex flex-col gap-3.5 border border-line bg-panel p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-gold" />
            <h2 className="font-display text-base font-bold tracking-wide text-ink sm:text-lg">
              อันดับการใช้งานรายบัญชี ({filteredUsers.length.toLocaleString()} / {usersReport?.total_users ?? 0})
            </h2>
          </div>

          <div className="relative w-full sm:w-80">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-dim" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="ค้นหา @username, ชื่อ, email..."
              className="h-9 w-full border border-line-strong bg-bg pr-3 pl-9 font-mono text-xs text-ink placeholder:text-dim focus:border-gold focus:outline-none sm:text-sm"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              ["all", "ทั้งหมด"],
              ["paid", "เติมเงินจริง"],
              ["team_member", "สมาชิกทีม"],
              ["promo_free", "รับ Pro ฟรี"],
              ["returning", "เข้าซ้ำ 2+ วัน"],
              ["engaged", "ใช้งานจริง"],
              ["draft_saved", "เซฟ Draft 1+ เกม"],
              ["practice_played", "เล่น vs AI"],
              ["willing", "พร้อมจ่าย"],
              ["not_willing", "ไม่พร้อม"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilterMode(key)}
              className={`h-8 border px-3 font-display text-xs font-semibold transition-colors ${
                filterMode === key
                  ? "border-gold bg-gold font-bold text-bg"
                  : "border-line-strong bg-bg text-muted hover:text-ink"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="font-display text-xs font-semibold text-dim">สมัครเมื่อ</span>
          {(
            [
              ["all", "ทั้งหมด"],
              ["today", "วันนี้"],
              ["3d", "3 วัน"],
              ["7d", "7 วัน"],
              ["30d", "30 วัน"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => {
                setSignupFrom("");
                setSignupTo("");
                chooseSignupRange(key);
              }}
              aria-pressed={signupRange === key}
              className={`h-8 border px-3 font-display text-xs font-semibold transition-colors ${
                signupRange === key
                  ? "border-gold bg-gold font-bold text-bg"
                  : "border-line-strong bg-bg text-muted hover:text-ink"
              }`}
            >
              {label}
            </button>
          ))}
          <label className="flex items-center gap-1.5 font-mono text-xs text-muted">
            <span>ตั้งแต่</span>
            <input
              type="date"
              value={signupFrom}
              max={signupTo || undefined}
              onChange={(e) => {
                setSignupFrom(e.target.value);
                chooseSignupRange(e.target.value || signupTo ? "custom" : "all");
              }}
              className={`h-8 border bg-bg px-2 font-mono text-xs text-ink focus:border-gold focus:outline-none ${
                signupRange === "custom" && signupFrom ? "border-gold" : "border-line-strong"
              }`}
            />
          </label>
          <label className="flex items-center gap-1.5 font-mono text-xs text-muted">
            <span>ถึง</span>
            <input
              type="date"
              value={signupTo}
              min={signupFrom || undefined}
              onChange={(e) => {
                setSignupTo(e.target.value);
                chooseSignupRange(e.target.value || signupFrom ? "custom" : "all");
              }}
              className={`h-8 border bg-bg px-2 font-mono text-xs text-ink focus:border-gold focus:outline-none ${
                signupRange === "custom" && signupTo ? "border-gold" : "border-line-strong"
              }`}
            />
          </label>
        </div>

        <div className="overflow-x-auto border border-line bg-bg/50">
          <table className="w-full min-w-[1040px] border-collapse text-left font-mono text-xs sm:text-sm">
            <thead>
              <tr className="border-b border-line bg-panel-2/70">
                <th className="px-3 py-2.5 text-xs font-bold text-dim">#</th>
                <th className="px-3 py-2.5 text-xs font-bold text-muted">บัญชี / ชื่อ / Email</th>
                <th className="px-3 py-2.5 text-right">{sortHeaderBtn("active_days", "วันใช้งาน")}</th>
                <th className="px-3 py-2.5 text-right">{sortHeaderBtn("saved_series_games", "Draft (เกม)")}</th>
                <th className="px-3 py-2.5 text-right">{sortHeaderBtn("practice_games", "vs AI (เกม)")}</th>
                <th className="px-3 py-2.5 text-right">{sortHeaderBtn("rank_games", "Ranked (เกม)")}</th>
                <th className="px-3 py-2.5 text-right">{sortHeaderBtn("predict_calls", "เรียก AI")}</th>
                <th className="px-3 py-2.5 text-right">{sortHeaderBtn("p_alive", "โอกาสกลับมาใช้")}</th>
                <th className="px-3 py-2.5 text-center text-xs font-bold text-muted">แพ็ก / หมดอายุ</th>
                <th className="px-3 py-2.5 text-center text-xs font-bold text-muted">แบบสอบถาม</th>
                <th className="px-3 py-2.5 text-right">{sortHeaderBtn("last_activity", "ใช้งานล่าสุด")}</th>
                <th className="px-3 py-2.5 text-right">{sortHeaderBtn("created_at", "สมัครเมื่อ")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {visibleUsers.length === 0 ? (
                <tr>
                  <td colSpan={12} className="px-4 py-8 text-center text-dim">
                    {loading ? "กำลังโหลดรายชื่อผู้ใช้..." : "ไม่พบบัญชีที่ตรงกับตัวกรอง"}
                  </td>
                </tr>
              ) : (
                visibleUsers.map((u, idx) => {
                  const bScore = userScores[String(u.id)];
                  let tierLabel = "-";
                  let tierBadge = "text-dim";
                  if (bScore) {
                    if (bScore.btyd_tier === "Core") {
                      tierLabel = `ขาประจำ (${bScore.p_alive_pct}%)`;
                      tierBadge = "text-good";
                    } else if (bScore.btyd_tier === "At-Risk") {
                      tierLabel = `กำลังจะหาย (${bScore.p_alive_pct}%)`;
                      tierBadge = "text-gold";
                    } else if (bScore.btyd_tier === "New") {
                      tierLabel = "เพิ่งเข้าใหม่";
                      tierBadge = "text-blue";
                    } else {
                      tierLabel = `หายไปนาน (${bScore.p_alive_pct}%)`;
                      tierBadge = "text-dim";
                    }
                  }
                  return (
                    <tr key={u.id} className="hover:bg-panel-2/40">
                      <td className="px-3 py-2.5 text-dim">{idx + 1}</td>
                      <td className="max-w-[300px] px-3 py-2.5">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate font-bold text-gold">@{u.username}</span>
                          <span className="shrink-0 border border-line bg-panel px-1.5 py-0.5 text-xs text-muted uppercase">
                            {u.auth_provider}
                          </span>
                        </div>
                        <div className="truncate text-xs text-ink sm:text-sm">{u.display_name}</div>
                        {u.email && <div className="truncate text-xs text-dim">{u.email}</div>}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <span className={u.active_days >= 2 ? "font-extrabold text-good" : "text-ink"}>
                          {u.active_days}
                        </span>
                        {u.last_visit && <div className="text-xs text-dim">{u.last_visit.slice(5)}</div>}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <span className={u.saved_series_games > 0 ? "font-bold text-blue" : "text-dim"}>
                          {u.saved_series_games}
                        </span>
                        {u.draft_step_index > 0 && (
                          <div className="text-xs text-dim">ถึงตัวที่ {u.draft_step_index}</div>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <span className={u.practice_games > 0 ? "font-bold text-gold" : "text-dim"}>
                          {u.practice_games}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <span className={(u.rank_games ?? 0) > 0 ? "font-bold text-gold" : "text-dim"}>
                          {u.rank_games ?? 0}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <span className={u.predict_calls > 0 ? "font-bold text-ink" : "text-dim"}>
                          {u.predict_calls.toLocaleString()}
                        </span>
                        {u.draft_save_calls > 0 && (
                          <div className="text-xs text-dim">เซฟ {u.draft_save_calls}</div>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        {bScore ? (
                          <>
                            <div className={`font-bold ${tierBadge}`}>{tierLabel}</div>
                            <div className="text-xs text-dim">คะแนน {bScore.behavior_score}/100</div>
                          </>
                        ) : (
                          <span className="text-dim">-</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-center">
                        {u.pass_tier ? (
                          <div className="inline-flex flex-col items-center gap-0.5">
                            <span
                              className={`border px-1.5 py-0.5 text-[11px] font-bold ${
                                u.pass_source === "paid"
                                  ? "border-good/40 bg-good/15 text-good"
                                  : u.pass_source === "team_member"
                                    ? "border-blue/40 bg-blue/15 text-blue"
                                    : u.pass_source === "promo_free"
                                      ? "border-gold/40 bg-gold/15 text-gold"
                                      : "border-line-strong bg-panel-2 text-ink"
                              }`}
                            >
                              {formatPassTierLabel(u.pass_tier)}{" "}
                              {u.pass_source === "paid"
                                ? "เติมเงิน"
                                : u.pass_source === "team_member"
                                  ? "สมาชิก"
                                  : u.pass_source === "promo_free"
                                    ? "ฟรี"
                                    : ""}
                            </span>
                            {u.pass_source === "team_member" && u.pass_team_owner && (
                              <span className="text-[11px] text-dim">{`@${u.pass_team_owner}`}</span>
                            )}
                            {u.pass_expires_at_th && (
                              <span className="text-[11px] text-dim">{u.pass_expires_at_th.slice(5)}</span>
                            )}
                          </div>
                        ) : (
                          <span className="text-dim">-</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-center">
                        {u.survey_choice === "willing" ? (
                          <span className="border border-good/40 bg-good/15 px-2 py-0.5 text-xs font-bold text-good">
                            พร้อมจ่าย
                          </span>
                        ) : u.survey_choice === "not_willing" ? (
                          <span className="border border-line-strong bg-panel-2 px-2 py-0.5 text-xs text-muted">
                            ไม่พร้อม
                          </span>
                        ) : (
                          <span className="text-dim">-</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right text-xs text-muted">
                        {lastActivityKey(u).slice(5, 16) || "-"}
                      </td>
                      <td className="px-3 py-2.5 text-right text-xs text-dim">{u.created_at_th.slice(5, 16)}</td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {filteredUsers.length > INITIAL_VISIBLE_USERS && (
          <div className="flex justify-center">
            <button
              type="button"
              onClick={() => setShowAllUsers((prev) => !prev)}
              className="border border-line-strong bg-panel-2 px-4 py-2 font-display text-xs font-semibold text-ink transition-colors hover:border-gold/60 hover:text-gold sm:text-sm"
            >
              {showAllUsers
                ? `ย่อแสดง ${INITIAL_VISIBLE_USERS} อันดับแรก`
                : `แสดงทั้งหมด (${filteredUsers.length.toLocaleString()} บัญชี)`}
            </button>
          </div>
        )}
      </section>

      {/* Bottom 2 Columns: Returning Unlinked Guests + Cloudflare Sources */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section className="flex flex-col gap-3 border border-line bg-panel p-4">
          <h2 className="font-display text-sm font-bold tracking-wide text-ink sm:text-base">
            เครื่อง Guest ที่ใช้งานบ่อย (ไม่ได้ล็อกอิน)
          </h2>
          <div className="max-h-72 overflow-y-auto border border-line bg-bg/50">
            <table className="w-full border-collapse text-left font-mono text-xs sm:text-sm">
              <thead>
                <tr className="border-b border-line bg-panel-2/70 text-xs text-muted">
                  <th className="px-3 py-2">รหัสเครื่อง</th>
                  <th className="px-3 py-2 text-center">อุปกรณ์</th>
                  <th className="px-3 py-2 text-right">วันใช้งาน</th>
                  <th className="px-3 py-2 text-right">เรียก AI</th>
                  <th className="px-3 py-2 text-right">ล่าสุด</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {(usersReport?.top_guest_clients ?? []).map((g) => (
                  <tr key={g.client_id} className="hover:bg-panel-2/40">
                    <td className="max-w-[200px] truncate px-3 py-2 text-ink">{g.client_id}</td>
                    <td className="px-3 py-2 text-center text-xs text-dim">{g.device_type ?? "-"}</td>
                    <td className="px-3 py-2 text-right font-bold text-good">{g.active_days}</td>
                    <td className="px-3 py-2 text-right font-bold text-gold">
                      {(g.predict_calls ?? 0).toLocaleString()}
                    </td>
                    <td className="px-3 py-2 text-right text-muted">{g.last_visit?.slice(5) ?? "-"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {stats?.cloudflare && (
          <section className="flex flex-col gap-3 border border-line bg-panel p-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-sm font-bold tracking-wide text-ink sm:text-base">
                ช่องทางเข้าเว็บ
              </h2>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setRefererRange("today")}
                  className={`border px-2.5 py-1 font-mono text-xs font-semibold ${
                    refererRange === "today"
                      ? "border-gold/60 bg-gold/15 text-gold"
                      : "border-line bg-bg text-muted hover:text-ink"
                  }`}
                >
                  วันนี้
                </button>
                <button
                  type="button"
                  onClick={() => setRefererRange("7d")}
                  className={`border px-2.5 py-1 font-mono text-xs font-semibold ${
                    refererRange === "7d"
                      ? "border-gold/60 bg-gold/15 text-gold"
                      : "border-line bg-bg text-muted hover:text-ink"
                  }`}
                >
                  7 วัน
                </button>
              </div>
            </div>
            {(() => {
              const items =
                refererRange === "today"
                  ? (stats.cloudflare.referers_today ?? [])
                  : (stats.cloudflare.referers_7d ?? []);
              const total = items.reduce((acc, item) => acc + item.visits, 0);
              return (
                <div className="flex flex-col gap-2 border border-line bg-bg/50 p-3.5">
                  {items.length === 0 ? (
                    <div className="py-4 text-center font-mono text-xs text-dim sm:text-sm">ยังไม่มีข้อมูลช่องทาง</div>
                  ) : (
                    items.map((item) => {
                      const pct = total > 0 ? Math.round((item.visits / total) * 100) : 0;
                      return (
                        <div key={item.source} className="flex items-center gap-2.5 font-mono text-xs sm:text-sm">
                          <span className="w-36 shrink-0 truncate text-ink">{item.source}</span>
                          <div className="h-2.5 flex-1 overflow-hidden bg-panel-2">
                            <div className="h-full bg-gold/80" style={{ width: `${Math.max(4, pct)}%` }} />
                          </div>
                          <span className="w-24 shrink-0 text-right text-muted">
                            {item.visits.toLocaleString()} ({pct}%)
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>
              );
            })()}
          </section>
        )}
      </div>
    </main>
  );
}
