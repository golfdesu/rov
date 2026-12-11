import { browserStorage } from "../utils/storage";
import { EyeOff, Lock, Plus, RotateCcw, Users, X } from "lucide-react";
import { createPortal } from "react-dom";
import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ApiError } from "../api/client";
import { getRankedPool, predictRanked, type RankedPoolMode, type RankedPoolPayload, type RankedPrediction, type RankedReason, type RankedRecommendation, saveRankedPool } from "../api/ranked";
import { useLanguage } from "../i18n/language";
import type { Hero, LaneKey } from "../types/draft";
import { captureAnalyticsEvent } from "../utils/analytics";
import { LANE_CYCLE, LANE_SHORT } from "../utils/draft";
import { displayName } from "../utils/heroNames";
import { navigateTo } from "../utils/navigation";
import { loadHeroCardPaths } from "../utils/shareCardBase";
import { trackTelemetryEvent } from "../utils/telemetry";
import { HeroPortrait } from "./HeroPortrait";
import { LaneIcon } from "./LaneIcon";
import { RankComfortPoolModal, type RankComfortLanes, RANK_POOL_LANE_LIMIT } from "./RankComfortPoolModal";
import { RankedHeroPickerPanel, RankedHeroPickerSheet, type RankedPickerSide } from "./RankedHeroPickerSheet";
import { RankedCardInspect, type RankInspection } from "./RankedCardInspect";
import { REASONS } from "./rankedReasons";

const MAX_HIDDEN = 40;
// Mirrors FREE_RANK_HIDE_ALLOWANCE in src/api.py: free hides that still promote the next pick.
const POOL_LOAD_TIMEOUT_MS = 8000;

function staleRankedPool(error: unknown): RankedPoolPayload | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  const detail = error.detail as { code?: string; current?: RankedPoolPayload } | null;
  return detail?.code === "stale_ranked_pool" && detail.current ? detail.current : null;
}

const FREE_HIDE_ALLOWANCE = 2;
const MAX_RANK_PREDICT_CACHE = 64;
const rankPredictCache = new Map<string, RankedPrediction>();
const RANK_VISIT_IDLE_MS = 30 * 60 * 1000;
let rankVisit: { scope: string; lastInteraction: number } | undefined;

type RankPredictionAction = "position" | "enemy_pick" | "ally_pick" | "pool" | "hide_hero" | "unhide" | "reset" | "retry";
type RankAction = { id: number; action: RankPredictionAction; previousRequest: string };
type RankOutcome = { action: RankAction; cacheHit: boolean; latencyMs: number };

function trackRankEngagement(scope: string, action: RankPredictionAction | "inspect") {
  const now = Date.now();
  const firstInteraction = rankVisit?.scope !== scope || now - rankVisit.lastInteraction >= RANK_VISIT_IDLE_MS;
  rankVisit = { scope, lastInteraction: now };
  if (firstInteraction) captureAnalyticsEvent("rank_engaged", { action });
}

const RANK_DESKTOP_QUERY = "(min-width: 1024px)";
const DEFAULT_RANK_POSITION: LaneKey = "DS_Lane";
const NO_HEROES: readonly string[] = [];
const PLAYMAT_CARD_SIZE = "aspect-[3/5] h-[min(100cqh,calc((100cqw_-_1.5rem)/3))] min-h-0 min-w-0 max-w-full lg:h-[min(100cqh,calc((100cqw_-_2rem)/3))]";
const HAND_CARD_SIZE = "aspect-[3/5] h-[min(100cqh,calc((100cqw_-_2.5rem)*5/9))] shrink-0";
const POSITION_LABELS: Record<LaneKey, string> = {
  DS_Lane: "ออฟ", Jungle: "ป่า", Mid: "กลาง", Dragon_Lane: "แครี่", Roam: "โรม",
};
// Same LOW / HIGH / OFF wording as the draft board POOL toggle.
const POOL_MODE_NOTES: Record<RankedPoolMode, string> = {
  boost: "ทุกฮีโร่ · เน้นฮีโร่ถนัด",
  only: "เฉพาะฮีโร่ถนัด",
  off: "ไม่ใช้ฮีโร่ถนัด",
};
const POOL_MODE_CODES: Record<RankedPoolMode, { full: string; short: string }> = {
  boost: { full: "LOW", short: "P:LO" },
  only: { full: "HIGH", short: "P:HI" },
  off: { full: "OFF", short: "P:OFF" },
};
const CARD_MATCHUP_REASONS: Partial<Record<RankedReason, string>> = {
  safe_first: "พิกต้นได้ · ชนะ {0}",
  comfort_pool: "ฮีโร่ถนัด · ชนะ {0}",
  fits_position: "เข้าตำแหน่ง · ชนะ {0}",
  comp_magic: "ดาเมจเวท · ชนะ {0}",
  comp_physical: "ดาเมจกายภาพ · ชนะ {0}",
  comp_frontline: "เปิดไฟต์ · ชนะ {0}",
  anti_threat: "กันล้วง · ชนะ {0}",
};
const CARD_CROSS_LANE_REASONS: Partial<Record<RankedReason, string>> = {
  safe_first: "พิกต้นได้ · รับมือ {0} ดี",
  comfort_pool: "ฮีโร่ถนัด · รับมือ {0} ดี",
  fits_position: "เข้าตำแหน่ง · รับมือ {0} ดี",
  comp_magic: "ดาเมจเวท · รับมือ {0} ดี",
  comp_physical: "ดาเมจกายภาพ · รับมือ {0} ดี",
  comp_frontline: "เปิดไฟต์ · รับมือ {0} ดี",
  anti_threat: "กันล้วง · รับมือ {0} ดี",
};

function cardDetailLines(
  hero: RankedRecommendation,
  t: (key: string, ...args: (string | number)[]) => string,
): { text: string; tone: string }[] {
  const used = new Set(hero.reason_heroes);
  const laneStrong = new Set(hero.lane_strong_against ?? []);
  const strongOnBoard = Boolean(hero.strong_against_on_board);
  // Forward-looking (not yet picked) counters never headline the card as if they were on the board.
  const firstStrong = strongOnBoard ? hero.strong_against?.[0] : undefined;
  let primary: string;
  if (hero.reason_heroes.length > 0) {
    primary = t(REASONS[hero.reason_code], displayName(hero.reason_heroes[0]));
  } else if (firstStrong && (laneStrong.has(firstStrong) ? CARD_MATCHUP_REASONS[hero.reason_code] : CARD_CROSS_LANE_REASONS[hero.reason_code])) {
    used.add(firstStrong);
    const tpl = laneStrong.has(firstStrong)
      ? CARD_MATCHUP_REASONS[hero.reason_code]!
      : CARD_CROSS_LANE_REASONS[hero.reason_code]!;
    primary = t(tpl, displayName(firstStrong));
  } else {
    primary = t(REASONS[hero.reason_code]);
  }
  const lines: { text: string; tone: string }[] = [{ text: primary, tone: "text-ink" }];
  const extraCounter = (hero.strong_against ?? []).find((name) => !used.has(name));
  if (extraCounter) {
    used.add(extraCounter);
    const counterTpl = !strongOnBoard ? "ถ้าเจอ {0} ได้เปรียบ" : laneStrong.has(extraCounter) ? "ชนะทาง {0}" : "รับมือ {0} ได้ดี";
    lines.push({ text: t(counterTpl, displayName(extraCounter)), tone: "text-good" });
  }
  const extraSynergy = (hero.synergizes_with ?? []).find((name) => !used.has(name));
  if (extraSynergy && lines.length < 3) {
    used.add(extraSynergy);
    lines.push({
      text: t(hero.synergizes_with_on_board ? "เข้าขา {0}" : "หยิบคู่ {0} ได้ดี", displayName(extraSynergy)),
      tone: "text-blue",
    });
  }
  const extraWatch = (hero.watch_out ?? []).find((name) => !used.has(name));
  if (extraWatch && lines.length < 3) {
    lines.push({
      text: t(hero.watch_out_on_board ? "แพ้ทาง {0}" : "ระวังถ้าเจอ {0}", displayName(extraWatch)),
      tone: "text-red/90",
    });
  }
  return lines;
}

const REASON_DIVIDERS: Partial<Record<RankedReason, string>> = {
  safe_first: "border-gold/45",
  comfort_pool: "border-gold/45",
  counter_enemy: "border-good/45",
  survives_lane: "border-good/45",
  anti_phys_burst: "border-good/45",
  anti_cc: "border-good/45",
  combo_ally: "border-blue/50",
};

interface RankPreferences {
  position: LaneKey;
  mode: RankedPoolMode;
  localPools: Partial<Record<LaneKey, string[]>>;
}

type DraftSide = "enemy" | "ally";
type LaneSlots = Partial<Record<LaneKey, string>>;
type RankedPicker = { side: DraftSide; lane: LaneKey };

function subscribeRankDesktop(onChange: () => void) {
  const media = window.matchMedia(RANK_DESKTOP_QUERY);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

function getRankDesktop() {
  return window.matchMedia(RANK_DESKTOP_QUERY).matches;
}

function laneEntries(slots: LaneSlots) {
  return LANE_CYCLE.flatMap((lane) => {
    const hero = slots[lane];
    return hero ? [[hero, lane] as const] : [];
  });
}

function nextEmptyLane(slots: LaneSlots, reserved: LaneKey | null, after?: LaneKey) {
  const start = after ? LANE_CYCLE.indexOf(after) + 1 : 0;
  return [...LANE_CYCLE.slice(start), ...LANE_CYCLE.slice(0, start)].find((lane) => lane !== reserved && !slots[lane]);
}

type RankBoard = { draft: Record<DraftSide, LaneSlots>; hidden: string[] };
const EMPTY_RANK_BOARD: RankBoard = { draft: { enemy: {}, ally: {} }, hidden: [] };
const rankBoardKey = (scope: string) => `minidraft_rank_board_v1:${scope}`;
const isHeroName = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 64;

// The live board lives in sessionStorage so a reload (for example the service worker refreshing a tab
// left open across a deploy) keeps the picks of a game in progress. It stays per tab and per account.
function loadRankBoard(scope: string): RankBoard {
  try {
    const raw = JSON.parse(sessionStorage.getItem(rankBoardKey(scope)) ?? "null");
    if (!raw || typeof raw !== "object") return EMPTY_RANK_BOARD;
    const slots = (value: unknown): LaneSlots =>
      Object.fromEntries(LANE_CYCLE.flatMap((lane) => {
        const hero: unknown = (value as Record<string, unknown> | null)?.[lane];
        return isHeroName(hero) ? [[lane, hero]] : [];
      }));
    const hidden: unknown = raw.hidden;
    return {
      draft: { enemy: slots(raw.draft?.enemy), ally: slots(raw.draft?.ally) },
      hidden: Array.isArray(hidden) ? [...new Set(hidden.filter(isHeroName))].slice(0, MAX_HIDDEN) : [],
    };
  } catch {
    return EMPTY_RANK_BOARD;
  }
}

function saveRankBoard(scope: string, board: RankBoard) {
  try {
    const empty =
      board.hidden.length === 0 && !Object.values(board.draft.enemy).some(Boolean) && !Object.values(board.draft.ally).some(Boolean);
    if (empty) sessionStorage.removeItem(rankBoardKey(scope));
    else sessionStorage.setItem(rankBoardKey(scope), JSON.stringify(board));
  } catch {
    // Storage may be full or blocked; the board still works in memory.
  }
}

function loadPreferences(scope: string): RankPreferences {
  const defaults: RankPreferences = { position: DEFAULT_RANK_POSITION, mode: "boost", localPools: {} };
  try {
    const raw = JSON.parse(browserStorage.getItem(`minidraft_rank_state_v1:${scope}`) ?? "null");
    if (!raw) return defaults;
    const localPools = Object.fromEntries(LANE_CYCLE.flatMap((lane) => {
      const values: unknown = raw.localPools?.[lane];
      return Array.isArray(values)
        ? [[lane, [...new Set(values.filter((value): value is string => typeof value === "string" && value.length > 0 && value.length <= 64))].slice(0, RANK_POOL_LANE_LIMIT)]]
        : [];
    }));
    return {
      position: LANE_CYCLE.includes(raw.position) ? raw.position : DEFAULT_RANK_POSITION,
      mode: raw.mode === "only" || raw.mode === "off" ? raw.mode : "boost",
      localPools,
    };
  } catch {
    return defaults;
  }
}

interface RankAssistantViewProps {
  scope: string;
  signedIn: boolean;
  isPaid?: boolean;
  /** Comfort picks per lane this account may use (free 5, Pro 10). */
  comfortPoolLimit?: number;
  onOpenAuthModal?: () => void;
  heroes: Hero[];
  heroMap: Map<string, Hero>;
}

export function RankAssistantView({ scope, signedIn, isPaid = false, comfortPoolLimit = RANK_POOL_LANE_LIMIT, onOpenAuthModal, heroes, heroMap }: RankAssistantViewProps) {
  const { language, t } = useLanguage();
  const isDesktop = useSyncExternalStore(subscribeRankDesktop, getRankDesktop, () => false);
  const [preferences, setPreferences] = useState(() => loadPreferences(scope));
  const { position, mode, localPools } = preferences;
  const [initialBoard] = useState(() => loadRankBoard(scope));
  const [draft, setDraft] = useState<Record<DraftSide, LaneSlots>>(initialBoard.draft);
  const [hidden, setHidden] = useState<string[]>(initialBoard.hidden);
  const boardHeroCount =
    Object.values(draft.enemy).filter(Boolean).length + Object.values(draft.ally).filter(Boolean).length;
  // One Ranked game = the board going from empty to its first hero; resets when the board is empty again.
  // A board restored after a reload was already counted.
  const rankGameCountedRef = useRef(boardHeroCount > 0);
  useEffect(() => saveRankBoard(scope, { draft, hidden }), [scope, draft, hidden]);
  useEffect(() => {
    if (boardHeroCount === 0) {
      rankGameCountedRef.current = false;
    } else if (!rankGameCountedRef.current) {
      rankGameCountedRef.current = true;
      trackTelemetryEvent("rank_game_started");
    }
  }, [boardHeroCount]);
  const [picker, setPicker] = useState<RankedPicker | null>(null);
  const [poolEditorOpen, setPoolEditorOpen] = useState(false);
  const poolModeHintId = useId();
  // Brief explanation after each POOL tap: hover titles never show on touch screens.
  const [poolNoteVisible, setPoolNoteVisible] = useState(false);
  const poolNoteTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(poolNoteTimer.current), []);
  const showPoolNote = () => {
    setPoolNoteVisible(true);
    window.clearTimeout(poolNoteTimer.current);
    poolNoteTimer.current = window.setTimeout(() => setPoolNoteVisible(false), 2400);
  };
  const [desktopTarget, setDesktopTarget] = useState<RankedPicker>({ side: "enemy", lane: DEFAULT_RANK_POSITION });
  const [inspected, setInspected] = useState<RankInspection | null>(null);
  const [upgradeToastKey, setUpgradeToastKey] = useState(0);
  const [showUpgradeToast, setShowUpgradeToast] = useState(false);
  const pickerOpenedAt = useRef<number | null>(null);
  const [serverReady, setServerReady] = useState(false);
  const dirtyRef = useRef(false);
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const remoteVersionRef = useRef(0);
  const poolLoading = signedIn && !serverReady;
  const [cardPaths, setCardPaths] = useState<Readonly<Record<string, string>>>({});
  const [attempt, setAttempt] = useState(0);
  const nextActionId = useRef(0);
  const reportedActionId = useRef(0);
  const [rankAction, setRankAction] = useState<RankAction | null>(null);
  const [result, setResult] = useState<{ context: string; request: string; prediction: RankedPrediction; outcome?: RankOutcome } | null>(null);
  const [failure, setFailure] = useState<{ request: string; outcome?: RankOutcome } | null>(null);
  const selectedPool = localPools[position] ?? NO_HEROES;
  const pool = useMemo(() => [...new Set(selectedPool.filter((name) => heroes.length === 0 || heroMap.has(name)))].slice(0, comfortPoolLimit), [selectedPool, heroes.length, heroMap, comfortPoolLimit]);
  const enemyEntries = useMemo(() => laneEntries(draft.enemy), [draft.enemy]);
  const allyEntries = useMemo(() => laneEntries(draft.ally), [draft.ally]);
  const context = JSON.stringify([position, enemyEntries, allyEntries, mode, pool, isPaid]);
  const request = JSON.stringify([context, hidden, attempt]);
  const activePicker = isDesktop ? desktopTarget : picker;

  const updateUserPreferences = useCallback((updater: (previous: RankPreferences) => RankPreferences) => {
    dirtyRef.current = true;
    setPreferences(updater);
  }, []);

  useEffect(() => {
    if (!isDesktop) return;
    pickerOpenedAt.current = null;
    if (picker !== null) {
      setDesktopTarget(picker);
      setPicker(null);
    }
  }, [isDesktop, picker]);

  useEffect(() => {
    try {
      browserStorage.setItem(`minidraft_rank_state_v1:${scope}`, JSON.stringify(preferences));
    } catch {
      // The live picker still works when storage is unavailable.
    }
  }, [preferences, scope]);

  // Applies a pool loaded from the account (initial load, tab refocus, or a rejected stale save).
  const applyRemotePoolRef = useRef<(remote: RankedPoolPayload) => void>(() => undefined);
  useEffect(() => {
    applyRemotePoolRef.current = (remote) => {
      remoteVersionRef.current = remote.updated_at ?? 0;
      if ((remote.updated_at ?? 0) <= 0) return;
      const cleanRemotePools = Object.fromEntries(LANE_CYCLE.flatMap((lane) => {
        const values = remote.lanes?.[lane];
        return Array.isArray(values) && values.length > 0 ? [[lane, [...new Set(values)].slice(0, RANK_POOL_LANE_LIMIT)]] : [];
      }));
      const nextPos = LANE_CYCLE.includes(remote.position) ? remote.position : DEFAULT_RANK_POSITION;
      const nextMode = remote.mode === "only" || remote.mode === "off" ? remote.mode : "boost";
      const samePools = JSON.stringify(cleanRemotePools) === JSON.stringify(localPools);
      if (nextPos === position && nextMode === mode && samePools) return;
      // A changed pool loaded from the account starts an automatic prediction.
      if (nextPos !== position || nextMode !== mode ||
        JSON.stringify(cleanRemotePools[nextPos] ?? NO_HEROES) !== JSON.stringify(selectedPool)) {
        setRankAction(null);
      }
      if (nextPos !== position) {
        setDraft((previous) => previous.ally[nextPos]
          ? { ...previous, ally: { ...previous.ally, [position]: previous.ally[nextPos], [nextPos]: undefined } }
          : previous);
        setDesktopTarget((target) => target.side === "ally" && target.lane === nextPos ? { side: "ally", lane: position } : target);
      }
      setPreferences({ position: nextPos, mode: nextMode, localPools: cleanRemotePools });
    };
  });

  useEffect(() => {
    if (!signedIn) {
      setServerReady(false);
      dirtyRef.current = false;
      remoteVersionRef.current = 0;
      return;
    }
    const controller = new AbortController();
    let timedOut = false;
    // A hanging request must not keep the comfort-pick editor disabled.
    const timeout = window.setTimeout(() => { timedOut = true; controller.abort(); }, POOL_LOAD_TIMEOUT_MS);
    setServerReady(false);
    void getRankedPool(controller.signal).then((remote) => {
      if (controller.signal.aborted) return;
      if (!dirtyRef.current && (remote.updated_at ?? 0) > 0) {
        applyRemotePoolRef.current(remote);
      } else {
        remoteVersionRef.current = remote.updated_at ?? 0;
        if ((remote.updated_at ?? 0) === 0 && Object.values(preferences.localPools).some((arr) => (arr?.length ?? 0) > 0)) {
          dirtyRef.current = true;
        }
      }
      setServerReady(true);
    }).catch(() => {
      if (!controller.signal.aborted || timedOut) setServerReady(true);
    }).finally(() => window.clearTimeout(timeout));
    return () => { window.clearTimeout(timeout); controller.abort(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- hydrate once per signed-in session mount
  }, [signedIn]);

  useEffect(() => {
    if (!signedIn || !serverReady) return;
    // Another tab or device may have changed the pool while this one was hidden.
    let controller: AbortController | null = null;
    const refresh = () => {
      if (document.visibilityState !== "visible" || dirtyRef.current) return;
      controller?.abort();
      const current = new AbortController();
      controller = current;
      void getRankedPool(current.signal).then((remote) => {
        if (current.signal.aborted || dirtyRef.current) return;
        if ((remote.updated_at ?? 0) > remoteVersionRef.current) applyRemotePoolRef.current(remote);
      }).catch(() => undefined);
    };
    document.addEventListener("visibilitychange", refresh);
    return () => { document.removeEventListener("visibilitychange", refresh); controller?.abort(); };
  }, [signedIn, serverReady]);

  useEffect(() => {
    if (!signedIn || !serverReady || !dirtyRef.current) return;
    const timer = window.setTimeout(() => {
      dirtyRef.current = false;
      const payload = {
        position: preferences.position,
        mode: preferences.mode,
        lanes: preferences.localPools,
      };
      saveQueueRef.current = saveQueueRef.current
        .then(() => saveRankedPool({ ...payload, base_updated_at: remoteVersionRef.current || undefined }))
        .then((saved) => { remoteVersionRef.current = saved.updated_at ?? remoteVersionRef.current; })
        .catch((error: unknown) => {
          // A newer pool was saved elsewhere: adopt it instead of overwriting it.
          const current = staleRankedPool(error);
          if (!current) return;
          if (!dirtyRef.current) {
            applyRemotePoolRef.current(current);
          } else {
            // The user kept editing while this save was in flight: their newer edit is queued, so base it on
            // the server's current version instead of the stale one, or it would also be rejected and then
            // replaced by the server copy.
            remoteVersionRef.current = current.updated_at ?? remoteVersionRef.current;
          }
          // Otherwise keep the local comfort pool working offline or on transient errors.
        });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [signedIn, serverReady, preferences]);

  useEffect(() => {
    if (!showUpgradeToast || upgradeToastKey === 0) return;
    const timer = window.setTimeout(() => setShowUpgradeToast(false), 4000);
    return () => window.clearTimeout(timer);
  }, [showUpgradeToast, upgradeToastKey]);

  function handleLockedCardTap(rank: number) {
    if (!showUpgradeToast) captureAnalyticsEvent("rank_upgrade_toast_shown", { rank });
    setShowUpgradeToast(true);
    setUpgradeToastKey((prev) => prev + 1);
  }

  function handleUpgradeAction(source: "toast" | "inspect" | "comfort_pool") {
    captureAnalyticsEvent("rank_upgrade_cta_clicked", { signed_in: signedIn, source });
    setShowUpgradeToast(false);
    if (signedIn || !onOpenAuthModal) {
      navigateTo("/plans");
      return;
    }
    onOpenAuthModal();
  }

  useEffect(() => {
    let current = true;
    void loadHeroCardPaths().then((paths) => { if (current) setCardPaths(paths); });
    return () => { current = false; };
  }, []);

  useEffect(() => {
    const action = rankAction?.previousRequest !== request ? rankAction : null;
    const cached = rankPredictCache.get(request);
    if (cached) {
      rankPredictCache.delete(request);
      rankPredictCache.set(request, cached);
      setResult({
        context, request, prediction: cached,
        outcome: action ? { action, cacheHit: true, latencyMs: 0 } : undefined,
      });
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const started = performance.now();
      void predictRanked({
        position, enemy_picks: enemyEntries.map(([hero]) => hero), enemy_pick_lanes: Object.fromEntries(enemyEntries),
        ally_picks: allyEntries.map(([hero]) => hero), ally_pick_lanes: Object.fromEntries(allyEntries),
        excluded_heroes: hidden, pool_heroes: pool, pool_mode: mode, top_k: 8,
      }, controller.signal).then((prediction) => {
        if (controller.signal.aborted) return;
        if (import.meta.env.DEV) {
          performance.measure("rank-predict-rtt", { start: started, end: performance.now() });
        }
        rankPredictCache.delete(request);
        rankPredictCache.set(request, prediction);
        while (rankPredictCache.size > MAX_RANK_PREDICT_CACHE) {
          const oldestKey = rankPredictCache.keys().next().value;
          if (oldestKey === undefined) break;
          rankPredictCache.delete(oldestKey);
        }
        setResult({
          context, request, prediction,
          outcome: action ? { action, cacheHit: false, latencyMs: Math.round(performance.now() - started) } : undefined,
        });
      }).catch(() => {
        if (controller.signal.aborted) return;
        setFailure({
          request,
          outcome: action ? { action, cacheHit: false, latencyMs: Math.round(performance.now() - started) } : undefined,
        });
      });
    }, enemyEntries.length || allyEntries.length || hidden.length ? 90 : 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [position, enemyEntries, allyEntries, hidden, pool, mode, context, request, rankAction]);

  const prediction = result?.context === context ? result.prediction : null;
  const visible = (prediction?.recommendations ?? []).filter((hero) => !hidden.includes(hero.hero_name)).slice(0, 5);
  const failed = failure?.request === request && result?.request !== request;
  const pending = result?.request !== request && !failed;

  useEffect(() => {
    if (import.meta.env.DEV && result?.request === request && visible.length) performance.mark("rank-recommendations-rendered");
  }, [request, result, visible.length]);

  useEffect(() => {
    const shown = result?.request === request && visible.length > 0 ? result.outcome : undefined;
    const outcome = shown ?? (failed ? failure?.outcome : undefined);
    if (!outcome || outcome.action.id !== rankAction?.id || outcome.action.id <= reportedActionId.current) return;
    reportedActionId.current = outcome.action.id;
    captureAnalyticsEvent(shown ? "rank_results_shown" : "rank_results_failed", {
      action: outcome.action.action,
      latency_ms: outcome.latencyMs,
      cache_hit: outcome.cacheHit,
      enemy_count: enemyEntries.length,
      ally_count: allyEntries.length,
      hidden_count: hidden.length,
      position,
      pool_mode: mode,
      visible_count: shown ? visible.length : 0,
    });
  }, [request, result, rankAction, failed, failure, visible.length, enemyEntries.length, allyEntries.length, hidden.length, position, mode]);

  function recordRankAction(action: RankPredictionAction) {
    trackRankEngagement(scope, action);
    nextActionId.current += 1;
    setRankAction({ id: nextActionId.current, action, previousRequest: request });
  }

  function hideHero(name: string) {
    if (hidden.includes(name) || hidden.length >= MAX_HIDDEN) return;
    recordRankAction("hide_hero");
    trackTelemetryEvent("rank_hide_hero");
    setHidden([...hidden, name]);
  }

  function selectPosition(lane: LaneKey) {
    if (position === lane) return;
    recordRankAction("position");
    if (draft.ally[lane]) {
      setDraft((previous) => ({ ...previous, ally: { ...previous.ally, [position]: previous.ally[lane], [lane]: undefined } }));
    }
    setDesktopTarget((target) => target.side === "ally" && target.lane === lane ? { side: "ally", lane: position } : target);
    updateUserPreferences((previous) => ({ ...previous, position: lane }));
  }

  function setPickerTarget(target: RankedPicker) {
    if (isDesktop) setDesktopTarget(target);
    else setPicker(target);
  }

  function openPicker(target: RankedPicker) {
    if (import.meta.env.DEV && !isDesktop) pickerOpenedAt.current = performance.now();
    setPickerTarget(target);
  }

  function switchPickerSide(side: RankedPickerSide) {
    if (side === activePicker?.side) return;
    const reserved = side === "ally" ? position : null;
    const lane = nextEmptyLane(draft[side], reserved) ?? LANE_CYCLE.find((key) => key !== reserved);
    if (lane) setPickerTarget({ side, lane });
  }

  function closePicker() {
    if (import.meta.env.DEV && pickerOpenedAt.current !== null) {
      performance.measure("rank-picker-open-to-done", { start: pickerOpenedAt.current, end: performance.now() });
      pickerOpenedAt.current = null;
    }
    setPicker(null);
  }

  function togglePickerHero(name: string) {
    if (!activePicker) return;
    const { side, lane } = activePicker;
    if (side === "ally" && lane === position) return;
    if (pickerUnavailable.has(name)) return;
    recordRankAction(side === "enemy" ? "enemy_pick" : "ally_pick");
    const adding = draft[side][lane] !== name;
    const slots = { ...draft[side], [lane]: adding ? name : undefined };
    setDraft((previous) => ({ ...previous, [side]: slots }));
    if (adding) {
      setHidden((previous) => previous.includes(name) ? previous.filter((hero) => hero !== name) : previous);
      if (!draft[side][lane]) {
        const next = nextEmptyLane(slots, side === "ally" ? position : null, lane);
        if (next) setPickerTarget({ side, lane: next });
      }
    }
  }

  function movePickerLane(toLane: LaneKey) {
    if (!activePicker) return;
    const { side, lane: fromLane } = activePicker;
    if (toLane === fromLane || (side === "ally" && toLane === position)) return;
    if (draft[side][fromLane] !== draft[side][toLane]) {
      recordRankAction(side === "enemy" ? "enemy_pick" : "ally_pick");
    }
    setDraft((previous) => ({
      ...previous,
      [side]: {
        ...previous[side],
        [fromLane]: previous[side][toLane],
        [toLane]: previous[side][fromLane],
      },
    }));
    setPickerTarget({ side, lane: toLane });
  }

  function removePickedHero(side: DraftSide, lane: LaneKey) {
    recordRankAction(side === "enemy" ? "enemy_pick" : "ally_pick");
    setDraft((previous) => ({ ...previous, [side]: { ...previous[side], [lane]: undefined } }));
  }

  function inspectHero(hero: RankedRecommendation, rank: number) {
    const hasEnemies = enemyEntries.length > 0;
    const hasAllies = allyEntries.length > 0;
    trackRankEngagement(scope, "inspect");
    captureAnalyticsEvent("rank_inspect_opened", {
      hero_name: hero.hero_name,
      rank,
      reason_code: hero.reason_code,
      has_enemies: hasEnemies,
      has_allies: hasAllies,
    });
    setInspected({ hero, rank, hasEnemies, hasAllies });
  }

  function cyclePoolMode() {
    recordRankAction("pool");
    showPoolNote();
    updateUserPreferences((previous) => ({
      ...previous,
      mode: previous.mode === "boost" ? "only" : previous.mode === "only" ? "off" : "boost",
    }));
  }

  function retryPrediction() {
    recordRankAction("retry");
    setAttempt((value) => value + 1);
  }

  const slotHero = activePicker ? draft[activePicker.side][activePicker.lane] : undefined;
  const pickerUnavailable = new Set([
    ...enemyEntries.map(([hero]) => hero), ...allyEntries.map(([hero]) => hero),
  ].filter((hero) => hero !== slotHero));
  const opponentCount = enemyEntries.length;
  const openCount = prediction?.open_enemy_lanes?.length ?? 0;
  const openLaneCue = opponentCount > 0 && opponentCount < LANE_CYCLE.length && openCount > 0
    ? (openCount === 1 ? t("เปิดเลนว่าง 1") : t("เปิดเลนว่าง {0}", openCount))
    : null;
  const boardCue = prediction?.needs_magic_damage ? t("ทีมขาดดาเมจเวท")
    : prediction?.needs_physical_damage ? t("ทีมขาดดาเมจกายภาพ")
      : prediction?.needs_frontline ? t("ทีมขาดตัวเปิด") : openLaneCue;
  const handStatus = opponentCount === 0 ? t("พิกต้น · 0 ตัวศัตรู") : t("เทียบฝั่งตรงข้าม {0} ตัว", opponentCount);
  const poolFallback = mode === "only" && pool.length > 0
    && visible.some((hero) => !hero.in_pool && !hero.hero_name.startsWith("__PRO_LOCKED_"));
  function cardArtwork(name: string) {
    const hero = heroMap.get(name);
    const path = cardPaths[name];
    if (hero && typeof path === "string" && path.startsWith("/cards/")) {
      // Share Card drawCover uses horizontal center and top alignment for card art.
      return { hero: { ...hero, image_url: path }, position: "50% 0%" };
    }
    return { hero, position: "50% 20%" };
  }
  const inspectedArt = inspected ? cardArtwork(inspected.hero.hero_name) : null;
  const pickerProps = activePicker && {
    heroes, side: activePicker.side, activeLane: activePicker.lane,
    sideSlots: draft[activePicker.side],
    reservedLane: position, selected: slotHero ? [slotHero] : [],
    unavailable: pickerUnavailable, enemyCount: enemyEntries.length, allyCount: allyEntries.length,
    onSwitchSide: switchPickerSide,
    onSelectLane: (lane: LaneKey) => setPickerTarget({ side: activePicker.side, lane }),
    onMoveLane: movePickerLane,
    onToggle: togglePickerHero,
  };

  return (
    <main className="mx-auto flex min-h-0 w-full max-w-[1920px] flex-1 flex-col gap-2 overflow-hidden px-2.5 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] [container-type:inline-size] sm:gap-3 sm:px-4 lg:px-5 lg:pt-3" aria-label={t("ตัวช่วยลงแร้งก์")}>
      <h1 className="sr-only">{t("ตัวช่วยลงแร้งก์")}</h1>
      <div className="shrink-0 lg:grid lg:grid-cols-[minmax(0,1.25fr)_minmax(380px,0.95fr)] lg:gap-4 xl:grid-cols-[minmax(0,1.35fr)_minmax(420px,1fr)]">
        <div data-rank-controls className="flex min-w-0 shrink-0 flex-col gap-2 sm:gap-3 xl:flex-row-reverse xl:items-center xl:justify-between xl:gap-3">
        <div className="flex min-w-0 shrink-0 items-center gap-1.5">
          <span className="mr-auto hidden min-w-0 items-center gap-1.5 border border-gold/45 bg-gold/12 px-2.5 py-1 font-display text-xs font-bold tracking-wide text-gold clip-chamfer-sm sm:inline-flex xl:hidden">
            <span className="truncate">{t("เลือกตำแหน่ง")}</span>
          </span>
          {/* Wait for the account pool to load so saving cannot overwrite it with a stale local copy. */}
          <button type="button" disabled={heroes.length === 0 || poolLoading} onClick={() => setPoolEditorOpen(true)}
            aria-busy={poolLoading || undefined} title={poolLoading ? t("กำลังโหลดฮีโร่ถนัด…") : undefined}
            className="inline-flex min-h-8 min-w-0 items-center gap-1.5 border border-line-strong bg-panel-2 px-2.5 font-display text-xs font-semibold text-ink transition-colors hover:border-gold/60 hover:text-gold disabled:opacity-45">
            <Users className="size-3.5 shrink-0 text-gold" aria-hidden="true" />
            <span className="truncate">{t("ฮีโร่ถนัด")}</span>
            <span className="shrink-0 font-mono">{poolLoading ? "…" : `${pool.length}/${comfortPoolLimit}`}</span>
            {poolLoading && <span className="sr-only">{t("กำลังโหลดฮีโร่ถนัด…")}</span>}
          </button>
          <span className="relative shrink-0">
          <button type="button" disabled={pool.length === 0} onClick={cyclePoolMode}
            aria-label={`${POOL_MODE_CODES[mode].short} · POOL: ${POOL_MODE_CODES[mode].full} · ${t("โหมดฮีโร่ถนัด")}`}
            aria-describedby={pool.length === 0 ? poolModeHintId : undefined}
            aria-pressed={pool.length > 0 && mode !== "off"}
            title={pool.length === 0
              ? t("เลนนี้ยังไม่มีฮีโร่ถนัด")
              : mode === "only" ? (poolFallback ? t("ชุดฮีโร่ถนัดไม่ครบ จึงแสดงตัวสำรองเพิ่ม") : t("เฉพาะฮีโร่ถนัด"))
                : mode === "boost" ? t("ทุกฮีโร่ · เน้นฮีโร่ถนัด") : t("ไม่ใช้ฮีโร่ถนัด")}
            className={`inline-flex h-8 min-w-8 shrink-0 items-center justify-center gap-1 border px-1.5 font-display text-xs font-semibold whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-45 sm:px-2.5 ${
              pool.length > 0 && mode === "only"
                ? "border-gold/55 bg-panel-2 text-gold shadow-sm"
                : pool.length > 0 && mode === "boost"
                  ? "border-blue/70 bg-blue/15 text-blue shadow-sm"
                  : "border-line-strong bg-panel text-muted hover:border-gold/50 hover:text-ink"
            }`}>
            <Users className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="font-mono text-[10px] font-bold sm:hidden">{POOL_MODE_CODES[mode].short}</span>
            <span className="hidden sm:inline">{`POOL: ${POOL_MODE_CODES[mode].full}`}</span>
          </button>
          {pool.length === 0 && <span id={poolModeHintId} className="sr-only">{t("เลนนี้ยังไม่มีฮีโร่ถนัด")}</span>}
          <span role="status" className={`absolute top-full left-0 z-30 mt-1 w-max max-w-[min(16rem,calc(100vw-10.5rem))] whitespace-normal border border-gold/50 bg-panel-2 px-2 py-1 text-[11px] font-semibold text-ink shadow-lg ${poolNoteVisible ? "" : "sr-only"}`}>
            {poolNoteVisible && `${POOL_MODE_CODES[mode].full} · ${t(POOL_MODE_NOTES[mode])}`}
          </span>
          </span>
          {hidden.length > 0 && <button type="button" onClick={() => { recordRankAction("unhide"); setHidden([]); }} className="min-h-8 shrink-0 border border-line bg-panel px-2 text-xs text-muted hover:text-ink">{t("เลิกซ่อน ({0})", hidden.length)}</button>}
          <button type="button" onClick={() => { recordRankAction("reset"); setDraft({ enemy: {}, ally: {} }); setHidden([]); }}
            disabled={enemyEntries.length + allyEntries.length + hidden.length === 0}
            className="inline-flex min-h-8 shrink-0 items-center gap-1.5 border border-line bg-panel px-2 text-xs font-semibold text-muted hover:text-ink disabled:opacity-45">
            <RotateCcw className="size-3.5" aria-hidden="true" />{t("เริ่มเกมใหม่")}
          </button>
        </div>

        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="hidden shrink-0 items-center gap-1.5 border border-gold/45 bg-gold/12 px-2.5 py-1 font-display text-xs font-bold tracking-wide text-gold clip-chamfer-sm xl:inline-flex">{t("เลือกตำแหน่ง")}</span>
          <div className="grid min-w-0 flex-1 grid-cols-5 gap-1.5 xl:max-w-[520px]" role="group" aria-label={t("ตำแหน่งของคุณ")}>
          {LANE_CYCLE.map((lane) => (
            <button key={lane} type="button" aria-pressed={position === lane} onClick={() => selectPosition(lane)}
              aria-label={t(LANE_SHORT[lane].th)}
              className={`flex min-h-11 min-w-0 items-center justify-center gap-1 border px-0.5 font-display text-xs font-bold clip-chamfer-sm focus-visible:outline-2 focus-visible:outline-gold ${position === lane ? "border-gold/80 bg-gold/15 text-gold" : "border-line bg-panel text-muted hover:text-ink"}`}>
              <span aria-hidden="true"><LaneIcon lane={lane} className="size-3.5" /></span>
              <span>{language === "en" ? LANE_SHORT[lane].en : t(POSITION_LABELS[lane])}</span>
            </button>
          ))}
          </div>
        </div>
        </div>
      </div>

      <div data-rank-arena className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 lg:grid lg:grid-cols-[minmax(0,1.25fr)_minmax(380px,0.95fr)] lg:grid-rows-[minmax(0,1fr)] lg:gap-4 xl:grid-cols-[minmax(0,1.35fr)_minmax(420px,1fr)]">
        <div data-rank-table className="grid min-h-0 min-w-0 flex-1 grid-rows-[minmax(0,1fr)_min(calc((100cqw_-_0.75rem)*5/9_+_1.875rem),46dvh)] gap-2 lg:grid-rows-[minmax(0,1.15fr)_minmax(0,1fr)] lg:gap-3">
          <div data-rank-playmat className="relative flex min-h-0 min-w-0 flex-col border border-line-strong bg-panel bg-[radial-gradient(ellipse_at_center,color-mix(in_srgb,var(--color-gold)_11%,transparent),transparent_72%)] shadow-[inset_0_1px_0_rgba(255,255,255,0.06),inset_0_0_32px_rgba(0,0,0,0.55)] clip-chamfer">
            <div aria-hidden="true" className="pointer-events-none absolute inset-x-2 inset-y-0 grid grid-cols-5 gap-1.5 sm:inset-x-3 lg:inset-x-4 lg:gap-2">
              {LANE_CYCLE.map((lane) => <span key={lane} className="border-r border-white/6 last:border-r-0" />)}
            </div>
            {(["enemy", "ally"] as const).map((group) => {
          const max = group === "enemy" ? 5 : 4;
          const isEnemy = group === "enemy";
          const title = isEnemy ? t("ฝั่งตรงข้าม") : t("ทีมเรา");
          const count = isEnemy ? enemyEntries.length : allyEntries.length;
          const tone = isEnemy ? "border-red/55" : "border-blue/55";
          return (
            <Fragment key={group}>
              {!isEnemy && <div className="relative flex h-6 min-w-0 shrink-0 items-center justify-center gap-1.5 px-2 text-[10px] text-muted lg:h-8">
                <span aria-hidden="true" className="absolute inset-x-0 top-1/2 h-px bg-linear-to-r from-red/40 via-gold/50 to-blue/40" />
                <span className="relative shrink-0 border border-gold/50 bg-bg px-2.5 py-0.5 font-mono font-bold text-gold clip-chamfer-sm">VS</span>
                {boardCue && <span className="relative min-w-0 truncate border border-line-strong bg-bg px-1.5 py-0.5 text-ink">{boardCue}</span>}
              </div>}
              <section aria-label={title} className={`relative flex min-h-0 min-w-0 flex-1 flex-col gap-1 px-2 py-1.5 sm:px-3 lg:px-4 lg:py-3 ${isEnemy ? "bg-linear-to-b from-red-deep/30 to-red-deep/5" : "bg-linear-to-t from-blue-deep/30 to-blue-deep/5"}`}>
                <div className="flex min-w-0 shrink-0 items-center gap-2">
                  <span aria-hidden="true" className={`h-3.5 w-0.5 shrink-0 ${isEnemy ? "bg-red" : "bg-blue"}`} />
                  <h2 className="font-display text-xs font-bold text-ink">{title}</h2>
                  <span aria-hidden="true" className="flex shrink-0 gap-0.5">
                    {LANE_CYCLE.map((lane) => {
                      const pip = !isEnemy && lane === position ? "border-gold bg-gold"
                        : draft[group][lane] ? isEnemy ? "border-red bg-red" : "border-blue bg-blue"
                          : isEnemy ? "border-red/35 bg-bg" : "border-blue/35 bg-bg";
                      return <span key={lane} className={`size-1.5 rotate-45 border ${pip}`} />;
                    })}
                  </span>
                  <span className="font-mono text-[10px] text-muted">{count}/{max}</span>
                </div>
                <div className="grid min-h-0 min-w-0 flex-1 grid-cols-5 grid-rows-[minmax(0,1fr)] place-items-center gap-1.5 [container-type:size] lg:gap-2">
                  {LANE_CYCLE.map((lane) => {
                    const name = draft[group][lane];
                    const label = t(LANE_SHORT[lane].th);
                    const isTarget = isDesktop && desktopTarget.side === group && desktopTarget.lane === lane;
                    const slotTone = isTarget ? "border-gold ring-2 ring-inset ring-gold/80" : tone;
                    if (!isEnemy && lane === position) return (
                      <div key={lane} data-lane={lane} className={`relative grid content-center justify-items-center gap-1 overflow-hidden border border-gold/85 bg-linear-to-b from-gold/20 via-gold/8 to-bg/90 text-gold clip-chamfer-sm motion-safe:animate-slot-pulse ${PLAYMAT_CARD_SIZE}`}>
                        {visible[0] && <span aria-hidden="true" className="pointer-events-none absolute inset-0 opacity-20">
                          <HeroPortrait name={visible[0].hero_name} {...cardArtwork(visible[0].hero_name)} alt="" />
                        </span>}
                        <span aria-hidden="true" className="pointer-events-none absolute inset-1 border border-gold/30 clip-chamfer-sm" />
                        <span className="relative"><LaneIcon lane={lane} className="size-5 lg:size-8" /></span>
                        <span className="relative bg-bg/90 px-1 text-xs font-bold">{t("คุณ")}</span>
                      </div>
                    );
                    return name ? (
                      <div key={lane} data-lane={lane} data-rank-target={isTarget || undefined} className={`relative overflow-hidden border bg-bg clip-chamfer-sm ${slotTone} ${PLAYMAT_CARD_SIZE}`}>
                        <button key={name} type="button" onClick={() => openPicker({ side: group, lane })}
                          aria-label={t("แก้ {0} ในตำแหน่ง {1}", displayName(name), label)}
                          aria-pressed={isDesktop ? isTarget : undefined}
                          className="block h-full w-full motion-safe:animate-lock-in focus-visible:outline-2 focus-visible:outline-gold">
                          <HeroPortrait name={name} {...cardArtwork(name)} alt="" />
                        </button>
                        {isTarget && <span aria-hidden="true" className="pointer-events-none absolute inset-0 z-10 ring-2 ring-inset ring-gold/80 clip-chamfer-sm" />}
                        <span aria-hidden="true" className="pointer-events-none absolute left-0.5 top-0.5 border border-line-strong bg-bg/90 p-0.5 text-ink clip-chamfer-sm"><LaneIcon lane={lane} className="size-3" /></span>
                        <span className="pointer-events-none absolute inset-x-0 bottom-0 truncate bg-linear-to-t from-bg via-bg/85 to-transparent px-0.5 pb-0.5 pt-3 text-center text-[10px] font-semibold text-ink sm:text-xs">{displayName(name)}</span>
                        <button type="button" onClick={() => removePickedHero(group, lane)}
                          aria-label={t("เอา {0} ออก", displayName(name))} title={t("เอา {0} ออก", displayName(name))}
                          className="absolute right-0.5 top-0.5 grid size-6 place-items-center bg-bg/90 text-ink focus-visible:outline-2 focus-visible:outline-gold">
                          <X className="size-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    ) : (
                      <button key={lane} data-lane={lane} data-rank-target={isTarget || undefined} type="button" disabled={heroes.length === 0} onClick={() => openPicker({ side: group, lane })}
                        aria-label={isEnemy ? t("เพิ่มตัวฝั่งตรงข้ามตำแหน่ง {0}", label) : t("เพิ่มตัวทีมเราตำแหน่ง {0}", label)}
                        aria-pressed={isDesktop ? isTarget : undefined}
                        className={`relative grid grid-rows-[minmax(0,1fr)_auto] justify-items-center overflow-hidden border bg-bg/70 pb-2 text-muted shadow-[inset_0_2px_10px_rgba(0,0,0,0.65)] clip-chamfer-sm transition-colors hover:border-gold/70 hover:bg-panel-2/80 hover:text-gold focus-visible:outline-2 focus-visible:outline-gold disabled:opacity-60 ${slotTone} ${PLAYMAT_CARD_SIZE}`}>
                        <span aria-hidden="true" className="pointer-events-none absolute inset-1 border border-dashed border-white/10 clip-chamfer-sm" />
                        <span className="relative grid min-h-0 place-items-center"><LaneIcon lane={lane} className="size-6 opacity-65 lg:size-9" /></span>
                        <span className="relative text-[10px] leading-tight font-semibold lg:text-xs">{language === "en" ? LANE_SHORT[lane].en : t(POSITION_LABELS[lane])}</span>
                        <Plus className="absolute right-1.5 top-1.5 size-3 opacity-65" aria-hidden="true" />
                      </button>
                    );
                  })}
                </div>
              </section>
            </Fragment>
          );
            })}
          </div>

          <section className="flex min-h-0 min-w-0 flex-col lg:border lg:border-line-strong lg:bg-[radial-gradient(ellipse_at_center,var(--color-panel-2),var(--color-bg)_76%)] lg:p-2.5 lg:clip-chamfer" aria-label={t("ฮีโร่แนะนำ")} aria-busy={pending}>
            <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-1.5">
              <header className="flex min-h-6 min-w-0 shrink-0 items-center justify-between gap-1.5 border-b border-line-strong bg-panel/70 px-1.5">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="grid size-5 shrink-0 place-items-center border border-gold/45 bg-gold/10 text-gold clip-chamfer-sm"><LaneIcon lane={position} className="size-3" /></span>
                  <h2 className="font-display text-xs font-bold leading-tight text-ink lg:text-sm">{t("แนะนำหยิบตอนนี้")}</h2>
                </div>
                <span className="shrink-0 border border-line bg-bg px-1.5 text-[10px] leading-tight text-muted">{handStatus}</span>
              </header>
              {visible.length === 0 && !pending ? (
                <div className="flex flex-1 items-center justify-center gap-2 border border-line bg-panel px-3 py-2 text-sm text-muted" role="status">
                  <span>{failed ? t("โหลดฮีโร่แนะนำไม่สำเร็จ") : t("ไม่มีฮีโร่ให้แนะนำ")}</span>
                  {failed && <button type="button" onClick={retryPrediction} className="min-h-9 border border-line px-2 text-xs text-ink">{t("ลองอีกครั้ง")}</button>}
                </div>
              ) : (
              <div className="min-h-0 min-w-0 flex-1 [container-type:size]">
              <div className="flex h-full w-full items-end gap-1.5 overflow-x-auto overflow-y-hidden overscroll-x-contain snap-x snap-mandatory lg:items-center lg:gap-3 [scrollbar-width:thin]">
              {visible.length === 0 && pending && (
                <>
                  <span role="status" className="sr-only">{t("กำลังเลือกฮีโร่…")}</span>
                  {Array.from({ length: 3 }, (_, card) => (
                    <div key={card} aria-hidden="true" className={`${HAND_CARD_SIZE} snap-start`}>
                      <div className="relative grid h-full w-full place-items-center border border-gold/40 bg-linear-to-br from-panel-2 to-bg text-gold/55 clip-chamfer-sm">
                        <span className="pointer-events-none absolute inset-1 border border-gold/20 clip-chamfer-sm" />
                        <LaneIcon lane={position} className="size-8 motion-safe:animate-pulse" />
                      </div>
                    </div>
                  ))}
                </>
              )}
              {visible.map((hero, index) => {
                // The server already redacts Pro-only picks (admins and billing-off get them all).
                const locked = hero.hero_name.startsWith("__PRO_LOCKED_");
                const name = displayName(hero.hero_name);
                const featured = index === 0;
                const comfortPick = hero.in_pool && mode !== "off";
                const signal = comfortPick ? t("ตัวถนัด") : hero.is_flex_pick ? t("โยกเลนได้")
                  : opponentCount === 0 ? t("เซฟ {0}%", Math.round(hero.early_safety_pct)) : null;
                const detailLines = cardDetailLines(hero, t);
                return (
                  <div key={index} className={`${HAND_CARD_SIZE} snap-start ${featured ? "drop-shadow-[0_5px_7px_rgba(245,196,81,0.26)]" : "motion-safe:transition-transform motion-safe:duration-150 motion-safe:lg:hover:-translate-y-0.5"}`}>
                  <article className={`relative flex h-full w-full flex-col justify-between overflow-hidden border bg-panel clip-chamfer-sm ${featured ? "border-gold/90" : locked ? "border-gold/45" : "border-line-strong"}`}>
                    {locked ? (
                      <div aria-hidden="true" className="absolute inset-0 bg-linear-to-b from-panel-2 via-panel to-bg">
                        <div className="absolute inset-0 bg-[radial-gradient(circle_at_50%_38%,rgba(245,196,81,0.16),transparent_65%)]" />
                        <div className="absolute inset-0 opacity-20 [background-image:linear-gradient(to_right,rgba(148,163,196,0.14)_1px,transparent_1px),linear-gradient(to_bottom,rgba(148,163,196,0.14)_1px,transparent_1px)] [background-size:18px_18px]" />
                      </div>
                    ) : (
                      <>
                        <div key={hero.hero_name} className="absolute inset-0 motion-safe:animate-lock-in">
                          <HeroPortrait name={hero.hero_name} {...cardArtwork(hero.hero_name)} alt="" />
                        </div>
                        <span aria-hidden="true" className={`pointer-events-none absolute inset-0 z-10 ring-1 ring-inset ${featured ? "bg-linear-to-b from-gold/20 via-transparent to-transparent ring-gold/40" : "ring-white/10"}`} />
                        <div aria-hidden="true" className="absolute inset-x-0 bottom-0 h-[68%] bg-linear-to-t from-bg via-bg/90 to-transparent" />
                      </>
                    )}
                    <button type="button" aria-label={locked ? t("อันดับ #{0} สำหรับแพ็ก Pro", index + 1) : t("ดูรายละเอียด {0}", name)}
                      onClick={() => (locked ? handleLockedCardTap(index + 1) : inspectHero(hero, index + 1))}
                      className="absolute inset-0 z-10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold" />
                    <div className="pointer-events-none relative z-20 flex min-w-0 items-start justify-between gap-0.5 p-1.5">
                      <div className="flex min-w-0 flex-wrap items-center gap-0.5">
                        <span className={`shrink-0 border px-1 py-0.5 font-mono text-[10px] font-extrabold leading-none ${featured ? "border-gold bg-gold text-bg" : "border-line-strong bg-bg/90 text-ink"}`}>#{index + 1}</span>
                        {locked ? (
                          <span className="inline-flex items-center gap-0.5 whitespace-nowrap border border-gold/55 bg-bg/95 px-1 py-0.5 text-[9px] font-bold leading-none text-gold">
                            <Lock className="size-2.5" aria-hidden="true" />Pro
                          </span>
                        ) : (
                          signal && <span className={`whitespace-nowrap border bg-bg/95 px-0.5 text-[9px] font-bold leading-tight ${hero.is_flex_pick && !comfortPick ? "border-blue/60 text-blue" : "border-gold/45 text-gold"}`}>{signal}</span>
                        )}
                      </div>
                      {!locked && (
                        <button type="button" disabled={hidden.length >= MAX_HIDDEN} onClick={() => hideHero(hero.hero_name)}
                          aria-label={t("ซ่อน {0} ในเกมนี้", name)} title={t("ซ่อน {0} ในเกมนี้", name)}
                          className="pointer-events-auto grid size-8 shrink-0 place-items-center border border-line-strong bg-bg/85 text-ink hover:text-gold focus-visible:outline-2 focus-visible:outline-gold disabled:opacity-45">
                          <EyeOff className="size-4" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                    {locked ? (
                      <div className="pointer-events-none relative z-10 flex flex-1 flex-col items-center justify-center gap-1.5 px-2 pb-3 text-center">
                        <span className="grid size-8 place-items-center border border-gold/55 bg-bg/90 text-gold shadow-[0_0_16px_rgba(245,196,81,0.18)] clip-chamfer-sm">
                          <Lock className="size-4" aria-hidden="true" />
                        </span>
                        <span className="font-display text-xs font-bold text-gold sm:text-sm">{t("สำหรับ Pro")}</span>
                        <div aria-hidden="true" className="mt-0.5 flex w-4/5 flex-col gap-1 opacity-35">
                          <span className="h-1.5 w-full rounded-full bg-muted/50" />
                          <span className="mx-auto h-1.5 w-2/3 rounded-full bg-muted/40" />
                        </div>
                      </div>
                    ) : (
                      <div className="pointer-events-none relative z-10 min-w-0 bg-linear-to-t from-bg via-bg/95 to-transparent px-1.5 pb-1.5 pt-4 sm:px-2 lg:px-3 lg:pb-2.5">
                        <h2 title={name} className="truncate font-display text-sm font-bold leading-tight text-ink sm:text-base lg:text-lg">{name}</h2>
                        <p className={`mt-0.5 grid min-h-7 gap-0.5 wrap-break-word border-t pb-0.5 pt-1 text-[10px] leading-snug lg:min-h-8 lg:text-xs ${REASON_DIVIDERS[hero.reason_code] ?? "border-line-strong"}`}>
                          {detailLines.map((line, lineIndex) => (
                            <span key={lineIndex} className={line.tone}>{line.text}</span>
                          ))}
                        </p>
                      </div>
                    )}
                  </article>
                  </div>
                );
              })}
              </div>
              </div>
              )}
              {!isPaid && hidden.length > FREE_HIDE_ALLOWANCE && visible.some((hero) => hero.hero_name.startsWith("__PRO_LOCKED_")) && (
                <p className="text-[11px] leading-snug text-muted">
                  {t("บัญชีฟรีซ่อนแล้วเลื่อนอันดับขึ้นมาแทนได้ {0} ครั้งต่อเกม กด เลิกซ่อน เพื่อเริ่มนับใหม่", FREE_HIDE_ALLOWANCE)}
                </p>
              )}
              {failed && visible.length > 0 && <button type="button" onClick={retryPrediction} className="min-h-8 shrink-0 self-start px-2 text-xs text-gold">{t("โหลดฮีโร่แนะนำไม่สำเร็จ ลองอีกครั้ง")}</button>}
            </div>
          </section>
        </div>
        {isDesktop && pickerProps && <RankedHeroPickerPanel {...pickerProps} />}
      </div>

      {inspected && inspectedArt && <RankedCardInspect inspection={inspected} heroData={inspectedArt.hero} artPosition={inspectedArt.position}
        poolMode={mode} isPaid={isPaid} canHide={hidden.length < MAX_HIDDEN} onHide={hideHero} onUpgrade={() => handleUpgradeAction("inspect")} onClose={() => setInspected(null)} />}

      {!isDesktop && pickerProps && <RankedHeroPickerSheet {...pickerProps} onClose={closePicker} />}

      {poolEditorOpen && (
        <RankComfortPoolModal heroes={heroes} heroMap={heroMap} initialLanes={localPools} initialLane={position}
          limit={comfortPoolLimit}
          onSave={(lanes: RankComfortLanes) => {
            recordRankAction("pool");
            updateUserPreferences((previous) => ({ ...previous, localPools: lanes }));
          }}
          onUpgrade={(lanes: RankComfortLanes) => {
            recordRankAction("pool");
            updateUserPreferences((previous) => ({ ...previous, localPools: lanes }));
            setPoolEditorOpen(false);
            handleUpgradeAction("comfort_pool");
          }}
          onClose={() => setPoolEditorOpen(false)} />
      )}

      {showUpgradeToast && createPortal(
        <div className="pointer-events-none fixed inset-x-3 top-[max(4rem,calc(env(safe-area-inset-top)+3.75rem))] z-50 flex justify-center">
          <div
            key={upgradeToastKey}
            role="status"
            aria-live="polite"
            className="pointer-events-auto flex max-w-md items-center gap-2 border border-gold/60 bg-panel/95 px-3 py-2 text-xs text-ink shadow-[0_12px_32px_rgba(0,0,0,0.65)] backdrop-blur-sm clip-chamfer-sm motion-safe:animate-warning-shake"
          >
            <Lock className="size-3.5 shrink-0 text-gold" aria-hidden="true" />
            <span className="min-w-0 flex-1 font-medium">
              {t("อันดับ #4–#5 สำหรับแพ็ก Pro (เริ่ม 19 บ./7 วัน)")}
            </span>
            <button
              type="button"
              onClick={() => handleUpgradeAction("toast")}
              className="min-h-8 shrink-0 border border-gold bg-gold px-2.5 text-xs font-bold text-bg hover:bg-gold/90 focus-visible:outline-2 focus-visible:outline-gold"
            >
              {t("อัปเกรด")}
            </button>
            <button
              type="button"
              onClick={() => setShowUpgradeToast(false)}
              aria-label={t("ปิดการแจ้งเตือน")}
              className="grid size-8 shrink-0 place-items-center text-dim hover:text-ink focus-visible:outline-2 focus-visible:outline-gold"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>,
        document.body,
      )}
    </main>
  );
}
