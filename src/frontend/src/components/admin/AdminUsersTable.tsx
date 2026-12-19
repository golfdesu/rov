import { ArrowUpDown, Search } from "@keyline-icons/react/sharp";
import type { AdminUserActivityItem, AdminUsersResponse, UserBtydScore } from "../../types/auth";
import { FREE_WEEKLY_GAME_PLAN_LIMIT, FREE_WEEKLY_PREDICT_LIMIT } from "../../utils/gamePlanQuota";
import { FREE_WEEKLY_PRACTICE_LIMIT } from "../../utils/practiceHistory";
import {
  formatPassTierLabel,
  INITIAL_VISIBLE_USERS,
  lastActivityKey,
  type SignupRange,
  type SortColumn,
  type UserFilterMode,
} from "./adminFormat";

interface AdminUsersTableProps {
  usersReport: AdminUsersResponse | null;
  filteredUsers: AdminUserActivityItem[];
  visibleUsers: AdminUserActivityItem[];
  userScores: Record<string, UserBtydScore>;
  query: string;
  onQueryChange: (value: string) => void;
  filterMode: UserFilterMode;
  onFilterModeChange: (value: UserFilterMode) => void;
  signupRange: SignupRange;
  signupFrom: string;
  signupTo: string;
  onSignupFromChange: (value: string) => void;
  onSignupToChange: (value: string) => void;
  onSignupRangeSelect: (range: SignupRange) => void;
  sortBy: SortColumn;
  onToggleSort: (column: SortColumn) => void;
  showAllUsers: boolean;
  onToggleShowAll: () => void;
  loading: boolean;
}

export function AdminUsersTable({
  usersReport,
  filteredUsers,
  visibleUsers,
  userScores,
  query,
  onQueryChange,
  filterMode,
  onFilterModeChange,
  signupRange,
  signupFrom,
  signupTo,
  onSignupFromChange,
  onSignupToChange,
  onSignupRangeSelect,
  sortBy,
  onToggleSort,
  showAllUsers,
  onToggleShowAll,
  loading,
}: AdminUsersTableProps) {
  const sortHeaderBtn = (col: SortColumn, label: string, alignRight = true) => (
    <button
      type="button"
      onClick={() => onToggleSort(col)}
      className={`inline-flex min-h-6 items-center gap-1 clip-chamfer-sm px-1 font-display text-xs font-bold tracking-wide transition-colors hover:text-gold ${
        alignRight ? "justify-end" : "justify-start"
      } ${sortBy === col ? "text-gold" : "text-muted"}`}
    >
      <span>{label}</span>
      <ArrowUpDown className="h-3.5 w-3.5 shrink-0" />
    </button>
  );

  return (
    <section className="flex min-w-0 flex-col gap-3.5 clip-chamfer surface-card border border-line/60 bg-panel p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <h2 className="font-brand tracking-wide text-[15px] font-bold text-ink">
            อันดับการใช้งานรายบัญชี ({filteredUsers.length.toLocaleString()} / {usersReport?.total_users ?? 0})
          </h2>
        </div>

        <div className="relative w-full sm:w-80">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-dim" />
          <input
            type="search"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder="ค้นหา @username, ชื่อ, email..."
            className="clip-chamfer-sm h-9 w-full border border-transparent bg-line pr-3 pl-9 font-display text-xs text-ink placeholder:text-dim focus:border-gold focus:outline-none sm:text-sm"
          />
        </div>
      </div>

      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <label className="flex min-w-0 max-w-full items-center gap-1.5 font-display text-xs text-muted">
          <span>กลุ่มผู้ใช้</span>
          <select
            value={filterMode}
            onChange={(e) => onFilterModeChange(e.currentTarget.value as UserFilterMode)}
            className={`clip-chamfer-sm h-9 min-w-0 border bg-panel-2 px-2.5 font-display text-xs font-semibold focus:border-gold focus:outline-none ${
              filterMode !== "all" ? "border-gold/70 text-gold" : "border-line/60 text-ink"
            }`}
          >
            <option value="all">ทั้งหมด</option>
            <option value="paid">เติมเงินจริง</option>
            <option value="team_member">สมาชิกทีม</option>
            <option value="promo_free">รับ Pro ฟรี</option>
            <option value="returning">เข้าซ้ำ 2+ วัน</option>
            <option value="engaged">ใช้งานจริง</option>
            <option value="draft_saved">เซฟ Draft 1+ เกม</option>
            <option value="practice_played">เล่น vs AI</option>
            <option value="willing">พร้อมจ่าย</option>
            <option value="not_willing">ไม่พร้อม</option>
          </select>
        </label>
        <label className="flex min-w-0 max-w-full items-center gap-1.5 font-display text-xs text-muted">
          <span>สมัครเมื่อ</span>
          <select
            value={signupRange}
            onChange={(e) => {
              const range = e.currentTarget.value as SignupRange;
              if (range !== "custom") onSignupRangeSelect(range);
            }}
            className={`clip-chamfer-sm h-9 min-w-0 border bg-panel-2 px-2.5 font-display text-xs font-semibold focus:border-gold focus:outline-none ${
              signupRange !== "all" ? "border-gold/70 text-gold" : "border-line/60 text-ink"
            }`}
          >
            <option value="all">ทั้งหมด</option>
            <option value="today">วันนี้</option>
            <option value="3d">3 วัน</option>
            <option value="7d">7 วัน</option>
            <option value="30d">30 วัน</option>
            <option value="custom" disabled>กำหนดเอง</option>
          </select>
        </label>
        <label className="flex min-w-0 max-w-full items-center gap-1.5 font-display text-xs text-muted">
          <span>ตั้งแต่</span>
          <input
            type="date"
            value={signupFrom}
            max={signupTo || undefined}
            onChange={(e) => onSignupFromChange(e.target.value)}
            className={`clip-chamfer-sm h-9 min-w-0 border bg-bg px-2 font-mono tabular-nums text-xs text-ink focus:border-gold focus:outline-none ${
              signupRange === "custom" && signupFrom ? "border-gold" : "border-transparent"
            }`}
          />
        </label>
        <label className="flex min-w-0 max-w-full items-center gap-1.5 font-display text-xs text-muted">
          <span>ถึง</span>
          <input
            type="date"
            value={signupTo}
            min={signupFrom || undefined}
            onChange={(e) => onSignupToChange(e.target.value)}
            className={`clip-chamfer-sm h-9 min-w-0 border bg-bg px-2 font-mono tabular-nums text-xs text-ink focus:border-gold focus:outline-none ${
              signupRange === "custom" && signupTo ? "border-gold" : "border-transparent"
            }`}
          />
        </label>
      </div>

      <div className="min-w-0 overflow-x-auto">
        <table className="w-full min-w-[1040px] border-collapse text-left font-mono tabular-nums text-xs sm:text-sm">
          <thead>
            <tr className="font-display border-b border-line bg-panel-2/70">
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
          <tbody className="divide-y divide-line/50">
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
                        <span className="inline-block clip-chamfer-sm shrink-0 border border-transparent bg-line px-1.5 py-0.5 font-display text-xs text-muted uppercase">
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
                      {(u.game_plan_weekly_used ?? 0) > 0 && (
                        <div
                          title="Game Plan สัปดาห์นี้ (บัญชีฟรีนับเฉพาะดราฟต์ที่ไม่ซ้ำ)"
                          className={`text-xs tabular-nums ${
                            !(u.pass_source || u.pass_tier) && (u.game_plan_weekly_used ?? 0) >= FREE_WEEKLY_GAME_PLAN_LIMIT
                              ? "font-bold text-red"
                              : "text-muted"
                          }`}
                        >
                          {u.pass_source || u.pass_tier
                            ? `Plan ${u.game_plan_weekly_used}`
                            : `Plan ${u.game_plan_weekly_used}/${FREE_WEEKLY_GAME_PLAN_LIMIT}`}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-right whitespace-nowrap">
                      <span className={u.practice_games > 0 ? "font-bold text-gold" : "text-dim"}>
                        {u.practice_games}
                      </span>
                      {(u.practice_weekly_used ?? 0) > 0 && (() => {
                        const used = u.practice_weekly_used ?? 0;
                        const hasPass = Boolean(u.pass_source || u.pass_tier);
                        const tone = hasPass
                          ? "text-muted"
                          : used >= FREE_WEEKLY_PRACTICE_LIMIT
                            ? "font-bold text-red"
                            : used >= FREE_WEEKLY_PRACTICE_LIMIT - 5
                              ? "font-semibold text-gold"
                              : "text-muted";
                        return (
                          <span
                            title={hasPass ? "โควต้าซ้อมสัปดาห์นี้ (ไม่จำกัด)" : "โควต้าซ้อมสัปดาห์นี้"}
                            className={`ml-1 text-xs tabular-nums ${tone}`}
                          >
                            {hasPass ? `(${used})` : `(${used}/${FREE_WEEKLY_PRACTICE_LIMIT})`}
                          </span>
                        );
                      })()}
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
                      <div className={`text-xs tabular-nums ${!(u.pass_source || u.pass_tier) && (u.predict_weekly_used ?? 0) >= FREE_WEEKLY_PREDICT_LIMIT ? "font-bold text-red" : "text-muted"}`}>
                        AI {u.predict_weekly_used ?? 0}{u.pass_source || u.pass_tier ? "" : `/${FREE_WEEKLY_PREDICT_LIMIT}`}
                      </div>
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
                            className={`inline-block clip-chamfer-sm border px-1.5 py-0.5 font-display text-[11px] font-bold ${
                              u.pass_source === "paid"
                                ? "border-transparent bg-good/15 text-good"
                                : u.pass_source === "team_member"
                                  ? "border-transparent bg-blue/15 text-blue"
                                  : u.pass_source === "promo_free"
                                    ? "border-transparent bg-gold/15 text-gold"
                                    : "border-transparent bg-line text-ink"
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
                        <span className="inline-block clip-chamfer-sm border border-transparent bg-good/15 px-2 py-0.5 font-display text-xs font-bold text-good">
                          พร้อมจ่าย
                        </span>
                      ) : u.survey_choice === "not_willing" ? (
                        <span className="inline-block clip-chamfer-sm border border-transparent bg-line px-2 py-0.5 font-display text-xs text-muted">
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
            onClick={onToggleShowAll}
            className="clip-chamfer-sm border border-transparent bg-line px-4 py-2 font-display text-xs font-semibold text-ink transition-colors hover:bg-line-strong hover:text-gold sm:text-sm"
          >
            {showAllUsers
              ? `ย่อแสดง ${INITIAL_VISIBLE_USERS} อันดับแรก`
              : `แสดงทั้งหมด (${filteredUsers.length.toLocaleString()} บัญชี)`}
          </button>
        </div>
      )}
    </section>
  );
}
