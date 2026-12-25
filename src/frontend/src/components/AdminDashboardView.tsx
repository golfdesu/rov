import { RefreshCw } from "@keyline-icons/react/sharp";
import { Bell } from "lucide-react";
import { findActiveReportSection, scrollToReportSection, SectionJumpNav } from "./ui/SectionJumpNav";
import { proStarterBaht, proStarterPackage } from "../utils/planCatalog";
import { BANGKOK_TIME_ZONE, bangkokDate, currentBangkokWeekKey } from "../utils/bangkokTime";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, deleteJson, getJson } from "../api/client";
import { useLanguage } from "../i18n/language";
import { INBOX_CATEGORY_LABEL, type SentInboxMessage } from "../types/inbox";
import type { SiteAnnouncement } from "../types/announcements";
import { AdminInboxComposer, type InboxComposerPreset } from "./AdminInboxComposer";
import { AdminAnnouncementsPanel } from "./admin/AdminAnnouncementsPanel";
import { AdminGrowthSection, PromoWinbackPanel } from "./admin/AdminGrowthSection";
import { AdminKpiCards } from "./admin/AdminKpiCards";
import { AdminBillingPanel } from "./admin/AdminBillingPanel";
import { AdminFeedbackInbox } from "./admin/AdminFeedbackInbox";
import { AdminUsersTable } from "./admin/AdminUsersTable";
import { AdminAnalyticsPanel } from "./admin/AdminAnalyticsPanel";
import { AdminFooterPanels } from "./admin/AdminFooterPanels";
import { AdminHistoryLog } from "./admin/AdminHistoryLog";
import {
  INITIAL_VISIBLE_USERS,
  lastActivityKey,
  type PassSourceFilter,
  type SortColumn,
  type UsageRange,
  type UserFilterMode,
} from "./admin/adminFormat";
import type { AdminNotificationSection } from "../types/adminNotifications";
import type {
  AdminAnalyticsResponse,
  AdminFeedbackResponse,
  AdminGrowthResponse,
  AdminPromoExpiredUser,
  AdminStatsResponse,
  AdminUsersResponse,
} from "../types/auth";

function buildAdminUsersUrl(range: UsageRange, from: string, to: string): string {
  const params = new URLSearchParams();
  if (range === "today") {
    const today = bangkokDate(0);
    params.set("from", today);
    params.set("to", today);
  } else if (range === "week") {
    params.set("from", currentBangkokWeekKey());
    params.set("to", bangkokDate(0));
  } else if (range === "month") {
    const today = bangkokDate(0);
    params.set("from", `${today.slice(0, 8)}01`);
    params.set("to", today);
  } else if (range === "custom") {
    if (from) params.set("from", from);
    if (to) params.set("to", to);
  }
  const qs = params.toString();
  return qs ? `/admin/users?${qs}` : "/admin/users";
}

export interface AdminDashboardViewProps {
  unreadNotifications?: number;
  onOpenNotifications?: () => void;
  sectionJumpRequest?: { id: AdminNotificationSection; key: number } | null;
}

export function AdminDashboardView({
  unreadNotifications = 0,
  onOpenNotifications,
  sectionJumpRequest = null,
}: AdminDashboardViewProps = {}) {
  const { language, t } = useLanguage();
  const inboxDates = new Intl.DateTimeFormat(language === "th" ? "th-TH" : "en-GB", {
    dateStyle: "medium", timeStyle: "short", timeZone: BANGKOK_TIME_ZONE,
  });
  const [stats, setStats] = useState<AdminStatsResponse | null>(null);
  const [usersReport, setUsersReport] = useState<AdminUsersResponse | null>(null);
  const [analytics, setAnalytics] = useState<AdminAnalyticsResponse | null>(null);
  const [growth, setGrowth] = useState<AdminGrowthResponse | null>(null);
  const [composerPreset, setComposerPreset] = useState<{ key: number; preset: InboxComposerPreset } | null>(null);
  const scrollRoot = useRef<HTMLElement>(null);
  const [activeSection, setActiveSection] = useState("overview");
  const sections = [
    { id: "overview", title: t("ภาพรวม") },
    { id: "features", title: t("การใช้ฟีเจอร์"), available: !!analytics },
    { id: "revenue", title: t("รายได้และแพ็กเกจ"), available: !!stats?.billing || !!growth },
    { id: "members", title: t("สมาชิก") },
    { id: "announcements", title: t("ป้ายประกาศ") },
    { id: "messages", title: t("ข้อความและฟีดแบ็ก") },
    { id: "history", title: t("ประวัติการแก้เกม") },
    { id: "traffic", title: t("ช่องทางเข้าเว็บ") },
  ].filter(section => section.available !== false);
  const currentSection = sections.some((section) => section.id === activeSection) ? activeSection : "overview";

  const jumpTo = useCallback((id: string) => {
    scrollToReportSection(scrollRoot.current, id);
    setActiveSection(id);
  }, []);

  const composerRef = useRef<HTMLElement | null>(null);
  const refreshCtrlRef = useRef<AbortController | null>(null);
  const [feedbackReport, setFeedbackReport] = useState<AdminFeedbackResponse | null>(null);
  const [announcements, setAnnouncements] = useState<SiteAnnouncement[]>([]);
  const [sentMessages, setSentMessages] = useState<SentInboxMessage[]>([]);
  const [replyId, setReplyId] = useState<number | null>(null);
  const [feedbackQuery, setFeedbackQuery] = useState("");
  const [feedbackFilter, setFeedbackFilter] = useState<"all" | "member" | "guest">("all");
  const [loading, setLoading] = useState(true);
  const appliedJumpKeyRef = useRef<number>(0);
  useEffect(() => {
    if (!sectionJumpRequest || loading) return;
    if (appliedJumpKeyRef.current === sectionJumpRequest.key) return;
    appliedJumpKeyRef.current = sectionJumpRequest.key;
    jumpTo(sectionJumpRequest.id);
  }, [jumpTo, loading, sectionJumpRequest]);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filterMode, setFilterMode] = useState<UserFilterMode>("all");
  const [passSourceFilter, setPassSourceFilter] = useState<PassSourceFilter>("all");
  const [sortBy, setSortBy] = useState<SortColumn>("active_days");
  const [sortDesc, setSortDesc] = useState(true);
  const [showAllUsers, setShowAllUsers] = useState(false);
  const [usageRange, setUsageRange] = useState<UsageRange>("all");
  const [usageFrom, setUsageFrom] = useState("");
  const [usageTo, setUsageTo] = useState("");
  const [usersLoading, setUsersLoading] = useState(false);
  const usersUrlRef = useRef("/admin/users");
  const fetchGenRef = useRef(0);
  const announcementsGenRef = useRef(0);
  const usersGenRef = useRef(0);
  const usersUrl = buildAdminUsersUrl(usageRange, usageFrom, usageTo);
  useEffect(() => {
    usersUrlRef.current = usersUrl;
  }, [usersUrl]);
  const [refererRange, setRefererRange] = useState<"today" | "7d">("today");
  const [confirmDeleteInboxId, setConfirmDeleteInboxId] = useState<number | null>(null);
  const [deletingInboxId, setDeletingInboxId] = useState<number | null>(null);
  const [inboxDeleteError, setInboxDeleteError] = useState<string | null>(null);

  const handleAnnouncementsChange = useCallback(
    (updater: SiteAnnouncement[] | ((prev: SiteAnnouncement[]) => SiteAnnouncement[])) => {
      announcementsGenRef.current += 1;
      setAnnouncements(updater);
    },
    [],
  );

  const fetchAll = useCallback(async (signal?: AbortSignal) => {
    const gen = ++fetchGenRef.current;
    const annGen = ++announcementsGenRef.current;
    const uGen = ++usersGenRef.current;
    const isStale = () => Boolean(signal?.aborted) || fetchGenRef.current !== gen;
    const handleFailure = (err: unknown) => {
      if (isStale()) return;
      if (err instanceof Error && err.name === "AbortError") return;
      if (err instanceof ApiError && (err.status === 401 || err.status === 404)) {
        fetchGenRef.current += 1;
        announcementsGenRef.current += 1;
        usersGenRef.current += 1;
        setStats(null);
        setUsersReport(null);
        setAnalytics(null);
        setGrowth(null);
        setFeedbackReport(null);
        setSentMessages([]);
        setAnnouncements([]);
        setReplyId(null);
      }
      setError((prev) => prev ?? (err instanceof Error ? err.message : "ไม่สามารถโหลดข้อมูล Dashboard ได้"));
    };

    try {
      await Promise.allSettled([
        getJson<AdminStatsResponse>("/admin/stats", signal)
          .then((res) => {
            if (!isStale()) setStats(res);
          })
          .catch(handleFailure),
        getJson<AdminUsersResponse>(usersUrlRef.current, signal)
          .then((res) => {
            if (!isStale() && usersGenRef.current === uGen) setUsersReport(res);
          })
          .catch(handleFailure),
        getJson<AdminAnalyticsResponse>("/admin/analytics", signal)
          .then((res) => {
            if (!isStale()) setAnalytics(res);
          })
          .catch(handleFailure),
        getJson<AdminGrowthResponse>("/admin/growth", signal)
          .then((res) => {
            if (!isStale()) setGrowth(res);
          })
          .catch(handleFailure),
        getJson<AdminFeedbackResponse>("/admin/feedback", signal)
          .then((res) => {
            if (!isStale()) setFeedbackReport(res);
          })
          .catch(handleFailure),
        getJson<SentInboxMessage[]>("/admin/inbox/messages", signal)
          .then((res) => {
            if (!isStale()) {
              setSentMessages((prev) => [
                ...prev.filter((item) => item.id > (res[0]?.id ?? 0)),
                ...res,
              ].slice(0, 30));
            }
          })
          .catch(handleFailure),
        getJson<SiteAnnouncement[]>("/admin/announcements", signal)
          .then((res) => {
            if (!isStale() && announcementsGenRef.current === annGen) setAnnouncements(res);
          })
          .catch(handleFailure),
      ]);
    } finally {
      if (!signal?.aborted && fetchGenRef.current === gen) setLoading(false);
    }
  }, []);

  const handleRefresh = useCallback(() => {
    refreshCtrlRef.current?.abort();
    const ctrl = new AbortController();
    refreshCtrlRef.current = ctrl;
    setLoading(true);
    setError(null);
    void fetchAll(ctrl.signal);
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
        title: t("Pro ฟรีหมดแล้ว ใช้ต่อได้ในราคาเริ่มต้น {0} บาท", proStarterBaht()),
        body: t("ขอบคุณที่ใช้ MiniDraft ช่วงโปรโมชัน หากต้องการใช้ฟีเจอร์ Pro ต่อ มีแพ็ก {0} วัน {1} บาท ดูได้ที่หน้าแพ็กเกจ", proStarterPackage().days, proStarterBaht()),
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
    refreshCtrlRef.current?.abort();
    const ctrl = new AbortController();
    refreshCtrlRef.current = ctrl;
    void fetchAll(ctrl.signal);
    return () => {
      ctrl.abort();
      if (refreshCtrlRef.current === ctrl) refreshCtrlRef.current = null;
    };
  }, [fetchAll]);

  const filteredFeedbacks = useMemo(() => {
    const items = feedbackReport?.items ?? [];
    const fq = feedbackQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (feedbackFilter === "member" && item.is_guest) return false;
      if (feedbackFilter === "guest" && !item.is_guest) return false;
      if (fq) {
        const hay = `${item.message} ${item.username ?? ""} ${item.display_name ?? ""} ${item.page_context ?? ""}`.toLowerCase();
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

  const didMountUsersRef = useRef(false);
  useEffect(() => {
    if (!didMountUsersRef.current) {
      didMountUsersRef.current = true;
      return;
    }
    const ctrl = new AbortController();
    const uGen = ++usersGenRef.current;
    setUsersLoading(true);
    void getJson<AdminUsersResponse>(usersUrl, ctrl.signal)
      .then((res) => {
        if (!ctrl.signal.aborted && usersGenRef.current === uGen) setUsersReport(res);
      })
      .catch((err: unknown) => {
        if (ctrl.signal.aborted || usersGenRef.current !== uGen) return;
        if (err instanceof Error && err.name === "AbortError") return;
        if (err instanceof ApiError && (err.status === 401 || err.status === 404)) {
          fetchGenRef.current += 1;
          announcementsGenRef.current += 1;
          usersGenRef.current += 1;
          setStats(null);
          setUsersReport(null);
          setAnalytics(null);
          setGrowth(null);
          setFeedbackReport(null);
          setSentMessages([]);
          setAnnouncements([]);
          setReplyId(null);
        }
        setError((prev) => prev ?? (err instanceof Error ? err.message : "ไม่สามารถโหลดข้อมูล Dashboard ได้"));
      })
      .finally(() => {
        if (!ctrl.signal.aborted && usersGenRef.current === uGen) setUsersLoading(false);
      });
    return () => ctrl.abort();
  }, [usersUrl]);

  const filteredUsers = useMemo(() => {
    const list = usersReport?.users ?? [];
    const q = query.trim().toLowerCase();
    const matched = list.filter((u) => {
      if (filterMode === "paid" && u.pass_source !== "paid") return false;
      if (filterMode === "promo_free" && u.pass_source !== "promo_free") return false;
      if (filterMode === "team_member" && u.pass_source !== "team_member") return false;
      if (filterMode === "gift" && u.pass_source !== "gift") return false;
      if (filterMode === "manual" && u.pass_source !== "manual") return false;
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
        const hay = `${u.username} ${u.display_name}`.toLowerCase();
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
  }, [usersReport, query, filterMode, sortBy, sortDesc, userScores]);

  const visibleUsers = showAllUsers ? filteredUsers : filteredUsers.slice(0, INITIAL_VISIBLE_USERS);

  const handleUsageRangeSelect = (range: UsageRange) => {
    setUsageFrom("");
    setUsageTo("");
    setUsageRange(range);
  };

  const handleUsageFromChange = (value: string) => {
    setUsageFrom(value);
    setUsageRange(value || usageTo ? "custom" : "all");
  };

  const handleUsageToChange = (value: string) => {
    setUsageTo(value);
    setUsageRange(value || usageFrom ? "custom" : "all");
  };

  return (
    <main
      ref={scrollRoot}
      onScroll={event => setActiveSection(findActiveReportSection(event.currentTarget, "overview"))}
      className="mx-auto flex w-full min-w-0 max-w-[1680px] flex-1 flex-col gap-5 overflow-y-auto px-3 pt-4 pb-20 sm:px-6 lg:pb-24">
      {/* Top Toolbar */}
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <div className="min-w-0">
            <h1 className="truncate font-brand tracking-wide text-xl font-bold text-ink sm:text-2xl">
              {t("แดชบอร์ดเจ้าของเว็บ")}
            </h1>
            <p className="text-xs text-muted">
              {usersReport ? t("อัปเดตล่าสุด {0} ตามเวลาไทย", usersReport.generated_at_th) : t("กำลังโหลดข้อมูล...")}
            </p>
          </div>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {onOpenNotifications && (
            <button
              type="button"
              onClick={onOpenNotifications}
              aria-label={
                unreadNotifications > 0
                  ? t("แจ้งเตือนแอดมิน · ใหม่ {0}", unreadNotifications)
                  : t("แจ้งเตือนแอดมิน")
              }
              className="clip-chamfer-sm relative inline-flex h-9 items-center gap-1.5 border border-transparent bg-line px-3.5 font-display text-xs font-semibold text-ink transition-colors hover:bg-line-strong hover:text-gold sm:text-sm"
            >
              <Bell className="h-4 w-4 text-gold" aria-hidden="true" />
              <span>{t("แจ้งเตือน")}</span>
              {unreadNotifications > 0 && (
                <span className="min-w-5 rounded-full bg-red px-1.5 text-center font-mono text-[11px] leading-5 font-bold text-bg">
                  {unreadNotifications > 99 ? "99+" : unreadNotifications}
                </span>
              )}
            </button>
          )}
          <button
            type="button"
            disabled={loading}
            onClick={() => void handleRefresh()}
            className="clip-chamfer-sm inline-flex h-9 items-center gap-1.5 border border-transparent bg-line px-3.5 font-display text-xs font-semibold text-ink transition-colors hover:bg-line-strong hover:text-gold disabled:opacity-50 sm:text-sm"
          >
            <RefreshCw className={`h-4 w-4 text-gold ${loading ? "animate-spin" : ""}`} aria-hidden="true" />
            <span>{t("รีเฟรช")}</span>
          </button>
        </div>
      </header>

      {error && <div className="clip-chamfer-sm border border-transparent bg-red/10 px-4 py-3 text-sm text-red">{t(error)}</div>}

      <div className="grid min-w-0 items-start gap-4 xl:grid-cols-[11rem_minmax(0,1fr)]">
        <SectionJumpNav
          sections={sections}
          activeId={currentSection}
          onSelect={jumpTo}
          navLabel={t("หมวดรายงาน")}
          selectLabel={t("เลือกหมวดรายงาน")}
        />
        <div className="grid min-w-0 gap-5">
          <div data-report="overview" tabIndex={-1} className="grid min-w-0 scroll-mt-14 gap-4 outline-none xl:scroll-mt-2">
            {stats && (
              <AdminKpiCards
                stats={stats}
                feedbackReport={feedbackReport}
              />
            )}
            {growth && <AdminGrowthSection growth={growth} />}
          </div>
          {analytics && (
            <div data-report="features" tabIndex={-1} className="grid min-w-0 scroll-mt-14 gap-4 outline-none xl:scroll-mt-2">
              <AdminAnalyticsPanel analytics={analytics} />
            </div>
          )}
          {(stats?.billing || growth) && (
            <div data-report="revenue" tabIndex={-1} className="grid min-w-0 scroll-mt-14 gap-4 outline-none xl:scroll-mt-2">
              {stats?.billing && (
                <AdminBillingPanel
                  billing={stats.billing}
                  passSourceFilter={passSourceFilter}
                  onPassSourceFilterChange={setPassSourceFilter}
                />
              )}

              {growth && <PromoWinbackPanel promo={growth.promo_expired} onCompose={handleComposeWinback} />}
            </div>
          )}
          <div data-report="members" tabIndex={-1} className="grid min-w-0 scroll-mt-14 gap-4 outline-none xl:scroll-mt-2">
            <AdminUsersTable
              usersReport={usersReport}
              filteredUsers={filteredUsers}
              visibleUsers={visibleUsers}
              userScores={userScores}
              query={query}
              onQueryChange={setQuery}
              filterMode={filterMode}
              onFilterModeChange={setFilterMode}
              usageRange={usageRange}
              usageFrom={usageFrom}
              usageTo={usageTo}
              onUsageFromChange={handleUsageFromChange}
              onUsageToChange={handleUsageToChange}
              onUsageRangeSelect={handleUsageRangeSelect}
              sortBy={sortBy}
              onToggleSort={toggleSort}
              showAllUsers={showAllUsers}
              onToggleShowAll={() => setShowAllUsers((prev) => !prev)}
              loading={loading || usersLoading}
            />
          </div>
          <div data-report="announcements" tabIndex={-1} className="grid min-w-0 scroll-mt-14 gap-4 outline-none xl:scroll-mt-2">
            <AdminAnnouncementsPanel
              announcements={announcements}
              onChange={handleAnnouncementsChange}
              dateFormat={inboxDates}
            />
          </div>
          <div data-report="messages" tabIndex={-1} className="grid min-w-0 scroll-mt-14 gap-4 outline-none xl:scroll-mt-2">
            <section ref={composerRef} className="grid min-w-0 scroll-mt-14 grid-cols-1 gap-3 clip-chamfer surface-card border border-line/60 bg-panel p-4 sm:p-5">
              <h2 className="font-brand tracking-wide text-base font-bold text-ink">{t("ส่งข้อความส่วนตัว")}</h2>
              <AdminInboxComposer
                key={composerPreset?.key ?? 0}
                preset={composerPreset?.preset}
                onSent={handleInboxSent}
              />
              <details className="min-w-0 border-t border-line pt-2">
                <summary className="min-h-8 cursor-pointer font-display text-sm font-semibold text-ink">{t("ข้อความที่ส่งล่าสุด")}</summary>
                {inboxDeleteError && <p role="alert" className="py-1 text-xs text-red">{t(inboxDeleteError)}</p>}
                {sentMessages.length > 0 ? (
                  <ol className="max-h-72 divide-y divide-line/50 overflow-y-auto">
                    {sentMessages.map((item) => (
                      <li key={item.id} className="min-w-0 py-2">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
                          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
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
                                  className="clip-chamfer-sm min-h-7 border border-transparent bg-red/15 px-2 font-display font-semibold text-red hover:bg-red/25 disabled:opacity-50"
                                >
                                  {t("ยืนยันลบ")}
                                </button>
                                <button
                                  type="button"
                                  disabled={deletingInboxId === item.id}
                                  onClick={() => setConfirmDeleteInboxId(null)}
                                  className="clip-chamfer-sm min-h-7 border border-transparent bg-line px-2 font-display text-muted hover:text-ink disabled:opacity-50"
                                >
                                  {t("ยกเลิก")}
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteInboxId(item.id)}
                                className="clip-chamfer-sm min-h-7 border border-transparent bg-line px-2 font-display text-muted hover:bg-line-strong hover:text-red"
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

            {feedbackReport && (
              <AdminFeedbackInbox
                feedbackReport={feedbackReport}
                filteredFeedbacks={filteredFeedbacks}
                feedbackQuery={feedbackQuery}
                onFeedbackQueryChange={setFeedbackQuery}
                feedbackFilter={feedbackFilter}
                onFeedbackFilterChange={setFeedbackFilter}
                loading={loading}
                replyId={replyId}
                setReplyId={setReplyId}
                onInboxSent={handleInboxSent}
                inboxDates={inboxDates}
              />
            )}
          </div>
          <div data-report="history" tabIndex={-1} className="grid min-w-0 scroll-mt-14 gap-4 outline-none xl:scroll-mt-2">
            <AdminHistoryLog />
          </div>
          <div data-report="traffic" tabIndex={-1} className="grid min-w-0 scroll-mt-14 gap-4 outline-none xl:scroll-mt-2">
            <AdminFooterPanels
              usersReport={usersReport}
              stats={stats}
              refererRange={refererRange}
              onRefererRangeChange={setRefererRange}
            />
          </div>
        </div>
      </div>
    </main>
  );
}
