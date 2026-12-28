import { Ban, Check, Download, Shield, Users } from "@keyline-icons/react/sharp";
import { useMemo, useState } from "react";
import { ApiError } from "../../api/client";
import {
  findMatchingHeroPool,
  getHeroPools,
  heroPoolErrorMessage,
  POOL_LANES,
  saveHeroPool,
  type HeroPoolItem,
  type HeroPoolOverview,
  type HeroPoolScope,
} from "../../api/heroPools";
import type { ProPoolsLeague, ProPoolsResponse } from "../../api/proPools";
import { translateMessage, useLanguage } from "../../i18n/language";
import type { AuthUser } from "../../types/auth";
import type { Hero } from "../../types/draft";
import { LANE_SHORT } from "../../utils/draft";
import { displayName } from "../../utils/heroNames";
import { heroSlug } from "../../utils/heroPages";
import { handleSpaLinkClick } from "../../utils/navigation";
import {
  buildTeamLanePools,
  filterProTeamsByQuery,
  matchesProPlayerQuery,
  toDraftHeroPoolLanes,
  type AggregatedTeamPool,
  type DraftImportPreview,
} from "../../utils/proPools";
import { Alert } from "../Alert";
import { ConfirmDialog } from "../ConfirmDialog";
import { HeroPortrait } from "../HeroPortrait";
import { LaneIcon } from "../LaneIcon";
import { wrToneClass } from "../ProTierTable";
import { Button } from "../ui/Button";

interface ProTeamRosterViewProps {
  data: ProPoolsResponse;
  heroMap: Map<string, Hero>;
  league: ProPoolsLeague;
  tournamentId: string;
  selectedTeam: string;
  playerQuery?: string;
  onSelectTeam: (teamCode: string) => void;
  authUser: AuthUser | null;
  billingEnabled: boolean;
  onOpenAuthModal?: () => void;
}

interface PendingImport {
  teamPool: AggregatedTeamPool;
  preview: DraftImportPreview;
  overview: HeroPoolOverview;
  targetScope: HeroPoolScope;
  existing: HeroPoolItem | null;
  shadowedByTeamPool: boolean;
}

const MAX_IMPORT_PER_LANE = 10;

export function ProTeamRosterView({
  data,
  heroMap,
  league,
  tournamentId,
  selectedTeam,
  playerQuery = "",
  onSelectTeam,
  authUser,
  billingEnabled,
  onOpenAuthModal,
}: ProTeamRosterViewProps) {
  const { language, t } = useLanguage();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingImport | null>(null);

  const hasPlayerQuery = playerQuery.trim().length > 0;

  const availableTeams = useMemo(
    () => filterProTeamsByQuery(data, { league, tournamentId, playerQuery }),
    [data, league, tournamentId, playerQuery],
  );

  const effectiveTeamCode = useMemo(() => {
    if (selectedTeam !== "ALL" && availableTeams.some((tm) => tm.code === selectedTeam)) {
      return selectedTeam;
    }
    return availableTeams[0]?.code ?? "";
  }, [availableTeams, selectedTeam]);

  const teamPool = useMemo(
    () => (effectiveTeamCode ? buildTeamLanePools(data, effectiveTeamCode, { league, tournamentId }) : null),
    [data, effectiveTeamCode, league, tournamentId],
  );

  const importPreview = useMemo(
    () => (teamPool ? toDraftHeroPoolLanes(teamPool, MAX_IMPORT_PER_LANE) : null),
    [teamPool],
  );

  const startImport = async () => {
    if (!teamPool || !importPreview || busy) return;
    setError(null);
    setNotice(null);

    if (!authUser) {
      onOpenAuthModal?.();
      return;
    }

    setBusy(true);
    try {
      const overview = await getHeroPools();
      const targetName = teamPool.team.code;
      const existing = findMatchingHeroPool(targetName, overview);
      const personalMatch = overview.personal.find(
        (p) => p.team_name.trim().toLowerCase() === targetName.toLowerCase(),
      );
      const teamMatch = overview.team.find(
        (p) => p.team_name.trim().toLowerCase() === targetName.toLowerCase(),
      );

      if (existing) {
        setPending({
          teamPool,
          preview: importPreview,
          overview,
          targetScope: existing.scope,
          existing,
          shadowedByTeamPool: Boolean(teamMatch && personalMatch && existing.scope === "team"),
        });
        return;
      }

      // Pick an available slot: personal first, then shared team if personal is full and team scope is eligible.
      const personalFree = overview.personal.length < overview.personal_limit;
      const teamFree = Boolean(overview.team_tier) && overview.team.length < overview.team_limit;
      if (!personalFree && !teamFree) {
        setError(
          overview.team_tier
            ? t(
                "Hero Pool เต็มแล้ว (ส่วนตัว {0}/{1} · ทีม {2}/{3}) กรุณาลบทีมเดิมก่อนบันทึก",
                overview.personal.length,
                overview.personal_limit,
                overview.team.length,
                overview.team_limit,
              )
            : t(
                "Hero Pool เต็มแล้ว ({0}/{1}) กรุณาลบทีมเดิมก่อนบันทึก",
                overview.personal.length,
                overview.personal_limit,
              ),
        );
        return;
      }

      setPending({
        teamPool,
        preview: importPreview,
        overview,
        targetScope: personalFree ? "personal" : "team",
        existing: null,
        shadowedByTeamPool: false,
      });
    } catch (err: unknown) {
      setError(translateMessage(t, heroPoolErrorMessage(err)));
    } finally {
      setBusy(false);
    }
  };

  const commitImport = async (mode: "create" | "merge" | "replace") => {
    if (!pending || busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const { teamPool: pool, preview, targetScope, existing } = pending;
      if (mode === "create") {
        await saveHeroPool({
          scope: targetScope,
          team_name: pool.team.code,
          lanes: preview.lanes,
          create_only: true,
        });
      } else if (existing) {
        const mergedLanes =
          mode === "merge"
            ? {
                DS_Lane: Array.from(new Set([...existing.lanes.DS_Lane, ...preview.lanes.DS_Lane])),
                Jungle: Array.from(new Set([...existing.lanes.Jungle, ...preview.lanes.Jungle])),
                Mid: Array.from(new Set([...existing.lanes.Mid, ...preview.lanes.Mid])),
                Dragon_Lane: Array.from(new Set([...existing.lanes.Dragon_Lane, ...preview.lanes.Dragon_Lane])),
                Roam: Array.from(new Set([...existing.lanes.Roam, ...preview.lanes.Roam])),
              }
            : preview.lanes;
        await saveHeroPool({
          scope: existing.scope,
          team_name: existing.team_name,
          lanes: mergedLanes,
          pool_id: existing.id,
          base_updated_at: existing.updated_at,
        });
      }
      window.dispatchEvent(new Event("billingchange"));
      setPending(null);
      setNotice(t("บันทึก Hero Pool ของทีม {0} เข้า Draft Board แล้ว", pool.team.code));
    } catch (err: unknown) {
      if (err instanceof ApiError && err.status === 429) {
        setError(t("ส่งคำขอถี่เกินไป กรุณารอสักครู่แล้วลองใหม่"));
      } else if (err instanceof ApiError && err.message.includes("stale_hero_pool")) {
        setError(t("Hero Pool นี้เพิ่งถูกแก้ไขจากอุปกรณ์อื่น กรุณากดบันทึกใหม่อีกครั้ง"));
        setPending(null);
      } else {
        setError(translateMessage(t, heroPoolErrorMessage(err)));
        setPending(null);
      }
    } finally {
      setBusy(false);
    }
  };

  if (availableTeams.length === 0 || !teamPool) {
    return (
      <div className="clip-chamfer surface-card border border-line/60 bg-panel p-6 text-center text-xs text-muted">
        {t("ไม่พบข้อมูลทีมในตัวกรองที่เลือก")}
      </div>
    );
  }

  const truncatedEntries = Object.entries(importPreview?.truncatedByLane ?? {});
  const incompleteBans = teamPool.banSlotsRecorded < teamPool.banSlotsExpected;

  return (
    <div className="min-w-0 space-y-3">
      {/* Team selector pills */}
      <div className="flex min-w-0 items-center gap-1.5 overflow-x-auto pb-1">
        {availableTeams.map((tm) => {
          const active = tm.code === effectiveTeamCode;
          return (
            <button
              key={tm.code}
              type="button"
              data-pro-team-btn={tm.code}
              aria-pressed={active}
              onClick={() => {
                onSelectTeam(tm.code);
                setNotice(null);
                setError(null);
              }}
              className={`inline-flex min-h-8 shrink-0 items-center gap-1.5 clip-chamfer-sm border px-2.5 py-1 font-mono text-xs font-bold transition-colors ${
                active
                  ? "border-gold bg-gold text-bg"
                  : "border-line bg-panel text-muted hover:border-line-strong hover:text-ink"
              }`}
            >
              <span>{tm.code}</span>
              <span className={`text-[10px] ${active ? "text-bg/75" : "text-dim"}`}>{tm.league}</span>
            </button>
          );
        })}
      </div>

      {/* Team summary header + import CTA */}
      <section className="clip-chamfer surface-card border border-line/60 bg-panel p-3.5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-brand text-base font-bold text-ink sm:text-lg">
                {teamPool.team.code} · {teamPool.team.name}
              </h2>
              <span className="clip-chamfer-sm bg-panel-2 px-2 py-0.5 font-mono text-[11px] font-bold text-gold">
                {teamPool.team.league}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs tabular-nums text-muted">
              <span>{t("{0} เกม", teamPool.games)}</span>
              <span>
                {teamPool.wins}W–{teamPool.games - teamPool.wins}L
              </span>
              <span className={`font-bold ${wrToneClass(teamPool.winRatePct)}`}>
                {teamPool.winRatePct !== null ? `${teamPool.winRatePct.toFixed(1)}% WR` : "—"}
              </span>
            </div>
          </div>

          {billingEnabled && (
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={busy}
              onClick={startImport}
              data-import-pro-pool={teamPool.team.code}
            >
              <Download className="size-3.5 shrink-0" aria-hidden="true" />
              {authUser ? t("บันทึกเข้า Hero Pool") : t("เข้าสู่ระบบเพื่อบันทึก Pool")}
            </Button>
          )}
        </div>

        {notice && (
          <div className="mt-3 flex items-center gap-2 clip-chamfer-sm border border-good/40 bg-good/10 px-3 py-2 text-xs text-good">
            <Check className="size-4 shrink-0" aria-hidden="true" />
            <span>{notice}</span>
          </div>
        )}
        {error && (
          <div className="mt-3">
            <Alert tone="error">{error}</Alert>
          </div>
        )}

        {/* Opponent Bans section */}
        {teamPool.opponentBans.length > 0 && (
          <div className="mt-3 border-t border-line/60 pt-3">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-display text-xs font-semibold text-ink">
                <Ban className="size-3.5 text-red" aria-hidden="true" />
                <span>{t("แบนที่คู่แข่งนิยมแบนใส่")}</span>
              </div>
              {incompleteBans && (
                <span className="font-mono text-[10px] tabular-nums text-dim">
                  {t("บันทึกแบนครบ {0}/{1} ช่อง", teamPool.banSlotsRecorded, teamPool.banSlotsExpected)}
                </span>
              )}
            </div>
            <div className="flex min-w-0 items-center gap-1.5 overflow-x-auto pb-1">
              {teamPool.opponentBans.slice(0, 10).map((b) => (
                <div
                  key={b.hero}
                  className="flex shrink-0 items-center gap-1.5 clip-chamfer-sm border border-red/25 bg-red/8 px-2 py-1"
                >
                  <div className="size-6 shrink-0 overflow-hidden clip-chamfer-sm bg-bg">
                    <HeroPortrait name={b.hero} hero={heroMap.get(b.hero)} />
                  </div>
                  <div className="font-mono text-[11px] tabular-nums">
                    <span className="font-display font-semibold text-ink">{displayName(b.hero)}</span>{" "}
                    <span className="text-red font-bold">{b.bans}</span>{" "}
                    <span className="text-dim">({b.banRatePct.toFixed(1)}%)</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* 5-Lane Roster Grid */}
      <div className="grid min-w-0 grid-cols-1 gap-2.5 md:grid-cols-2 xl:grid-cols-5">
        {teamPool.lanes.map((laneSummary) => (
          <section
            key={laneSummary.lane}
            data-team-lane={laneSummary.lane}
            className="flex min-w-0 flex-col gap-2 clip-chamfer surface-card border border-line/60 bg-panel p-3"
          >
            <div className="flex items-center justify-between gap-2 border-b border-line/60 pb-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <LaneIcon lane={laneSummary.lane} className="size-3.5 shrink-0 text-gold" />
                <span className="font-display text-xs font-bold text-ink">{LANE_SHORT[laneSummary.lane]?.[language] ?? laneSummary.lane}</span>
              </div>
              <span className="font-mono text-[10px] tabular-nums text-muted">
                {t("{0} ตัว", laneSummary.heroes.length)}
              </span>
            </div>

            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-1">
                {laneSummary.players.length > 0 ? (
                  laneSummary.players.map((p) => {
                    const matched = hasPlayerQuery && matchesProPlayerQuery(p, playerQuery);
                    return (
                      <span
                        key={p.id}
                        data-pro-roster-player={p.id}
                        data-matched={matched ? "true" : undefined}
                        className={`clip-chamfer-sm px-1.5 py-0.5 font-brand text-[11px] font-bold ${
                          matched
                            ? "border border-gold/60 bg-gold/15 text-gold"
                            : "bg-panel-2 text-ink"
                        }`}
                      >
                        {p.name}
                      </span>
                    );
                  })
                ) : (
                  <span className="text-[11px] text-dim">{t("ไม่ระบุชื่อผู้เล่น")}</span>
                )}
              </div>
              {(laneSummary.players.length > 1 || laneSummary.attribution === "shared_lane") && (
                <div className="flex items-center gap-1 text-[10px] text-amber-300">
                  <Users className="size-3 shrink-0" aria-hidden="true" />
                  <span>{t("มีผู้เล่นสลับลงในเลนนี้")}</span>
                </div>
              )}
            </div>

            <div className="space-y-1">
              {laneSummary.heroes.slice(0, 8).map((h) => {
                const slug = heroSlug(h.hero);
                const known = heroMap.has(h.hero);
                const row = (
                  <>
                    <div className="size-6 shrink-0 overflow-hidden clip-chamfer-sm bg-bg">
                      <HeroPortrait name={h.hero} hero={heroMap.get(h.hero)} />
                    </div>
                    <span className="min-w-0 flex-1 truncate font-display text-xs font-medium text-ink">
                      {displayName(h.hero)}
                    </span>
                    <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted">{h.games}G</span>
                    <span className={`shrink-0 font-mono text-[10px] font-bold tabular-nums ${wrToneClass(h.winRatePct)}`}>
                      {h.winRatePct !== null ? `${h.winRatePct.toFixed(0)}%` : "—"}
                    </span>
                  </>
                );
                const cls =
                  "flex min-w-0 items-center gap-1.5 clip-chamfer-sm border border-line/50 bg-panel-2/60 px-2 py-1 transition-colors hover:border-line-strong hover:bg-panel-2";
                return known ? (
                  <a
                    key={h.hero}
                    href={`/counter/${slug}`}
                    onClick={(event) => handleSpaLinkClick(event, `/counter/${slug}`)}
                    className={cls}
                  >
                    {row}
                  </a>
                ) : (
                  <div key={h.hero} className={cls}>
                    {row}
                  </div>
                );
              })}
            </div>
          </section>
        ))}
      </div>

      {/* Safe import confirmation dialog (Create or Merge/Replace/Cancel) */}
      {pending && (
        <ConfirmDialog
          title={
            pending.existing
              ? t("มี Hero Pool ชื่อ {0} อยู่แล้ว", pending.existing.team_name)
              : t("บันทึก Hero Pool ทีม {0}", pending.teamPool.team.code)
          }
          message={[
            pending.existing
              ? pending.shadowedByTeamPool
                ? t("พบ Pool ของทีมแชร์ชื่อเดียวกัน ระบบ Draft Board จะใช้ Pool ของทีมก่อน เลือกว่าจะรวมฮีโร่เพิ่มหรือแทนที่ทั้งหมด")
                : t("พบ Pool เดิมชื่อ {0} เลือกว่าจะรวมฮีโร่เพิ่มเข้าของเดิม หรือแทนที่ทั้งหมดด้วยชุดปี 2026", pending.existing.team_name)
              : t(
                  "นำเข้า {0} ฮีโร่ (สูงสุดเลนละ {1} ตัวที่เล่นบ่อยสุด) ไปยัง {2}",
                  pending.preview.totalHeroes,
                  MAX_IMPORT_PER_LANE,
                  pending.targetScope === "team" ? t("Pool ทีม") : t("Pool ส่วนตัว"),
                ),
            truncatedEntries.length > 0
              ? t(
                  "หมายเหตุ: ตัดเฉพาะ {0} อันดับแรกต่อเลน ({1})",
                  MAX_IMPORT_PER_LANE,
                  POOL_LANES.filter((l) => pending.preview.truncatedByLane[l])
                    .map((l) => `${LANE_SHORT[l]?.[language] ?? l} +${pending.preview.truncatedByLane[l]}`)
                    .join(", "),
                )
              : "",
          ]
            .filter(Boolean)
            .join("\n\n")}
          confirmLabel={pending.existing ? "รวมเข้าของเดิม" : "บันทึกเข้า Draft Board"}
          cancelLabel="ยกเลิก"
          discardAction={
            pending.existing
              ? {
                  label: "แทนที่ทั้งหมด",
                  onClick: () => void commitImport("replace"),
                }
              : undefined
          }
          onConfirm={() => void commitImport(pending.existing ? "merge" : "create")}
          onCancel={() => {
            if (!busy) setPending(null);
          }}
        />
      )}

      {/* Subtle grounding footer */}
      <p className="flex items-center gap-1.5 text-[11px] text-dim">
        <Shield className="size-3.5 shrink-0" aria-hidden="true" />
        <span>{t("ข้อมูลแยก 5 ตำแหน่งจากแมตช์โปรปี 2026 จับคู่ Roster ประจำทัวร์นาเมนต์")}</span>
      </p>
    </div>
  );
}
