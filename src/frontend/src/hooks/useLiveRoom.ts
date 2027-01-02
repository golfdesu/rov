import { useCallback, useEffect, useEffectEvent, useMemo, useReducer, useRef, useState } from "react";
import { buildRoomWsUrl, getOrCreateRoomClientId, roomErrorMessageFromCode } from "../api/rooms";
import { CANONICAL_DRAFT_STEPS, type DraftPredictionResponse, type LaneKey } from "../types/draft";
import type {
  LiveRoomConfig,
  LiveRoomState,
  ParticipantInfo,
  RoomConnectionStatus,
  RoomConfigUpdate,
  RoomErrorEvent,
  RoomRole,
  RoomSeatsPublic,
  RoomServerMessage,
  RoomYou,
  SeatId,
  TeamSeat,
} from "../types/rooms";
import { controlsSide, sideOfSeat } from "../utils/liveRoomPermissions";
import { registerAutoUpdateGuard } from "../utils/pwa";

const HOVER_DEBOUNCE_MS = 120;
const BASE_RECONNECT_MS = 1000;
const MAX_RECONNECT_MS = 15000;
const GAME_PLAN_TIMEOUT_MS = 15000;
const FATAL_ERROR_CODES = new Set(["invalid_token", "room_expired", "room_closed"]);

interface PendingGamePlanEntry {
  slotKey: string;
  resolve: (plan: unknown) => void;
  reject: (err: Error) => void;
}

export interface UseLiveRoomOptions {
  roomCode: string | null;
  token: string | null;
  displayName?: string;
}

export interface UseLiveRoomResult {
  status: RoomConnectionStatus;
  role: RoomRole | null;
  config: LiveRoomConfig | null;
  state: LiveRoomState | null;
  participants: ParticipantInfo[];
  you: RoomYou | null;
  seats: RoomSeatsPublic;
  globalBanActive: boolean;
  decider: boolean;
  hostPaid: boolean;
  bothCoachesOnline: boolean;
  rulesChanged: boolean;
  remainingMs: number | null;
  /** Milliseconds left in the start countdown, or null when no countdown is running. */
  countdownMs: number | null;
  /** Increments whenever the upcoming Blue/Red sides change, so the view can announce it. */
  sideSwapKey: number;
  lastError: RoomErrorEvent | null;
  clearError: () => void;
  sendReady: (ready: boolean) => void;
  sendStart: () => void;
  sendHover: (hero: string | null) => void;
  sendLock: (hero: string) => void;
  sendAssignLane: (hero: string, lane: LaneKey) => void;
  sendPause: () => void;
  sendResume: () => void;
  sendUndo: () => void;
  sendFinishGame: (winnerSide: "blue" | "red") => void;
  sendNextGame: (swapSides: boolean) => void;
  sendClaimSeat: (seat: SeatId) => void;
  sendClearSeat: (seat: TeamSeat) => void;
  sendUpdateConfig: (config: RoomConfigUpdate) => void;
  sendRequestSwap: () => void;
  sendRespondSwap: (accept: boolean) => void;
  sendSetWinner: (side: "blue" | "red" | null) => void;
  sendForceStart: () => void;
  sendForceNextGame: () => void;
  sendRestartSeries: () => void;
  aiPrediction: DraftPredictionResponse | null;
  aiLoading: boolean;
  requestGamePlan: (gameNumber: number, perspective: "blue" | "red", lang: string, signal?: AbortSignal) => Promise<unknown>;
}

interface RoomViewState {
  status: RoomConnectionStatus;
  personalYou: RoomYou | null;
  seats: RoomSeatsPublic;
  globalBanActive: boolean;
  decider: boolean;
  hostPaid: boolean;
  bothCoachesOnline: boolean;
  rulesChanged: boolean;
  sideSwapKey: number;
  config: LiveRoomConfig | null;
  state: LiveRoomState | null;
  participants: ParticipantInfo[];
  lastError: RoomErrorEvent | null;
  clockOffsetMs: number;
  aiPrediction: DraftPredictionResponse | null;
  aiLoading: boolean;
}

type RoomViewAction =
  | { type: "reset"; status: RoomConnectionStatus }
  | { type: "status"; status: RoomConnectionStatus }
  | { type: "snapshot"; msg: Extract<RoomServerMessage, { type: "snapshot" }>; receivedAt: number }
  | { type: "presence"; msg: Extract<RoomServerMessage, { type: "presence" }>; receivedAt: number }
  | { type: "hover"; blueHover: string | null; redHover: string | null; clockOffsetMs: number }
  | { type: "clock_offset"; clockOffsetMs: number }
  | { type: "ai_prediction"; prediction: DraftPredictionResponse | null }
  | { type: "ai_loading"; loading: boolean }
  | { type: "error"; error: RoomErrorEvent | null; status?: RoomConnectionStatus }
  | { type: "clear_rules_changed" }
  | { type: "socket_closed"; fatal: boolean };

function initialRoomViewState(status: RoomConnectionStatus): RoomViewState {
  return {
    status,
    personalYou: null,
    seats: { team_a: null, team_b: null },
    globalBanActive: false,
    decider: false,
    hostPaid: false,
    bothCoachesOnline: false,
    rulesChanged: false,
    sideSwapKey: 0,
    config: null,
    state: null,
    participants: [],
    lastError: null,
    clockOffsetMs: 0,
    aiPrediction: null,
    aiLoading: false,
  };
}

function roomViewReducer(prev: RoomViewState, action: RoomViewAction): RoomViewState {
  switch (action.type) {
    case "reset":
      return { ...initialRoomViewState(action.status), sideSwapKey: prev.sideSwapKey };
    case "status":
      return prev.status === action.status ? prev : { ...prev, status: action.status };
    case "snapshot": {
      const { msg, receivedAt } = action;
      const sideSwapped =
        prev.state !== null &&
        prev.state.game_number === msg.state.game_number &&
        prev.state.status === msg.state.status &&
        (prev.state.next_blue_side_team ?? prev.state.blue_side_team) !==
          (msg.state.next_blue_side_team ?? msg.state.blue_side_team);
      const rulesChanged =
        prev.rulesChanged ||
        (msg.state.status === "lobby" &&
          prev.config !== null &&
          JSON.stringify(prev.config) !== JSON.stringify(msg.config));
      return {
        ...prev,
        status: "connected",
        personalYou: msg.you ?? prev.personalYou,
        seats: msg.seats,
        globalBanActive: msg.global_ban_active,
        decider: msg.decider,
        hostPaid: msg.host_paid,
        bothCoachesOnline: Boolean(msg.both_coaches_online),
        rulesChanged,
        sideSwapKey: sideSwapped ? prev.sideSwapKey + 1 : prev.sideSwapKey,
        config: msg.config,
        state: msg.state,
        participants: msg.participants,
        clockOffsetMs: msg.server_now_ms - receivedAt,
        lastError: prev.lastError?.code === "rev_conflict" ? prev.lastError : null,
      };
    }
    case "presence":
      return {
        ...prev,
        participants: action.msg.participants,
        bothCoachesOnline:
          typeof action.msg.both_coaches_online === "boolean"
            ? action.msg.both_coaches_online
            : prev.bothCoachesOnline,
        clockOffsetMs: action.msg.server_now_ms - action.receivedAt,
      };
    case "hover":
      return {
        ...prev,
        clockOffsetMs: action.clockOffsetMs,
        state: prev.state ? { ...prev.state, blue_hover: action.blueHover, red_hover: action.redHover } : prev.state,
      };
    case "clock_offset":
      return { ...prev, clockOffsetMs: action.clockOffsetMs };
    case "ai_prediction":
      return { ...prev, aiPrediction: action.prediction, aiLoading: false };
    case "ai_loading":
      return prev.aiLoading === action.loading ? prev : { ...prev, aiLoading: action.loading };
    case "error":
      return {
        ...prev,
        lastError: action.error,
        status: action.status ?? prev.status,
      };
    case "clear_rules_changed":
      return prev.rulesChanged ? { ...prev, rulesChanged: false } : prev;
    case "socket_closed":
      return {
        ...prev,
        aiLoading: false,
        status: action.fatal ? (prev.status === "closed" ? prev.status : "error") : "reconnecting",
      };
  }
}

export function useLiveRoom({ roomCode, token, displayName }: UseLiveRoomOptions): UseLiveRoomResult {
  const [room, dispatch] = useReducer(
    roomViewReducer,
    roomCode && token ? "connecting" : "idle",
    initialRoomViewState,
  );
  const {
    status, personalYou, seats, globalBanActive, decider, hostPaid, bothCoachesOnline,
    rulesChanged, sideSwapKey, config, state, participants, lastError, clockOffsetMs, aiPrediction, aiLoading,
  } = room;
  const participant = participants.find((p) => p.id === personalYou?.participant_id);
  const you: RoomYou | null = participant ? {
    participant_id: participant.id, is_owner: participant.is_owner, seat: participant.seat,
  } : personalYou;
  const role = participant?.role ?? null;
  const [nowTickMs, setNowTickMs] = useState(() => Date.now());

  const wsRef = useRef<WebSocket | null>(null);
  const stateRef = useRef<LiveRoomState | null>(null);
  const authenticatedRef = useRef(false);
  const fatalRef = useRef(false);
  const reconnectTimerRef = useRef<number | null>(null);
  const hoverTimerRef = useRef<number | null>(null);
  const nextPlanReqIdRef = useRef(1);
  const pendingPlansRef = useRef(new Map<string, PendingGamePlanEntry>());
  const bothCoachesRef = useRef(false);
  const getDisplayName = useEffectEvent(() => displayName ?? "");

  const rejectAllPendingPlans = useCallback((code: string) => {
    const entries = Array.from(pendingPlansRef.current.values());
    pendingPlansRef.current.clear();
    for (const entry of entries) {
      entry.reject(new Error(code));
    }
  }, []);

  const sendRaw = useCallback((payload: Record<string, unknown>): boolean => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN || !authenticatedRef.current) {
      return false;
    }
    try {
      ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }, []);

  useEffect(() => {
    if (!roomCode) return;
    return registerAutoUpdateGuard(() => false);
  }, [roomCode]);

  useEffect(() => {
    bothCoachesRef.current = false;
    stateRef.current = null;
    dispatch({ type: "reset", status: roomCode ? "connecting" : "idle" });
    if (!roomCode) return;

    let disposed = false;
    let attempt = 0;
    fatalRef.current = false;

    const clearTimers = () => {
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      if (hoverTimerRef.current !== null) {
        window.clearTimeout(hoverTimerRef.current);
        hoverTimerRef.current = null;
      }
    };

    const connect = () => {
      if (disposed || fatalRef.current) return;
      authenticatedRef.current = false;
      dispatch({ type: "status", status: attempt === 0 ? "connecting" : "reconnecting" });
      const ws = new WebSocket(buildRoomWsUrl(roomCode));
      wsRef.current = ws;
      let socketHasSnapshot = false;

      ws.addEventListener("open", () => {
        if (disposed) {
          ws.close();
          return;
        }
        ws.send(JSON.stringify({
          type: "auth",
          token: token ?? "",
          display_name: getDisplayName().trim(),
          client_id: getOrCreateRoomClientId(),
        }));
      });

      ws.addEventListener("message", (event) => {
        if (disposed || wsRef.current !== ws || typeof event.data !== "string") return;
        let msg: RoomServerMessage;
        try {
          msg = JSON.parse(event.data) as RoomServerMessage;
        } catch {
          return;
        }
        if (msg.type === "snapshot") {
          // Reject out-of-order stale snapshots (e.g. lag recovery overlap) while keeping equal-rev updates.
          if (socketHasSnapshot && stateRef.current && msg.state.rev < stateRef.current.rev) {
            return;
          }
          socketHasSnapshot = true;
          if (stateRef.current?.rev !== msg.state.rev && hoverTimerRef.current !== null) {
            window.clearTimeout(hoverTimerRef.current);
            hoverTimerRef.current = null;
          }
          attempt = 0;
          if (msg.you) authenticatedRef.current = true;
          bothCoachesRef.current = Boolean(msg.both_coaches_online);
          stateRef.current = msg.state;
          const now = Date.now();
          dispatch({ type: "snapshot", msg, receivedAt: now });
          setNowTickMs(now);
        } else if (msg.type === "presence") {
          if (typeof msg.both_coaches_online === "boolean") {
            bothCoachesRef.current = msg.both_coaches_online;
          }
          dispatch({ type: "presence", msg, receivedAt: Date.now() });
        } else if (msg.type === "ai") {
          const current = stateRef.current;
          if (
            bothCoachesRef.current &&
            current &&
            current.game_number === msg.game_number &&
            current.step_index === msg.step_index &&
            current.rev === msg.rev
          ) {
            dispatch({ type: "ai_prediction", prediction: msg.prediction });
          }
        } else if (msg.type === "game_plan") {
          if (msg.request_id) {
            pendingPlansRef.current.get(msg.request_id)?.resolve(msg.plan);
          } else {
            const slotKey = `${msg.game_number}:${msg.perspective}:${msg.lang}`;
            for (const pending of Array.from(pendingPlansRef.current.values()).reverse()) {
              if (pending.slotKey === slotKey) {
                pending.resolve(msg.plan);
                break;
              }
            }
          }
        } else if (msg.type === "hover") {
          dispatch({
            type: "hover",
            blueHover: msg.blue_hover,
            redHover: msg.red_hover,
            clockOffsetMs: msg.server_now_ms - Date.now(),
          });
        } else if (msg.type === "pong") {
          dispatch({ type: "clock_offset", clockOffsetMs: msg.server_now_ms - Date.now() });
        } else if (msg.type === "room_closed") {
          fatalRef.current = true;
          dispatch({ type: "status", status: "closed" });
          rejectAllPendingPlans("room_closed");
          ws.close();
        } else if (msg.type === "error" && msg.request_id) {
          pendingPlansRef.current.get(msg.request_id)?.reject(new Error(msg.code));
          if (FATAL_ERROR_CODES.has(msg.code)) {
            fatalRef.current = true;
            dispatch({
              type: "error",
              error: { code: msg.code, message: roomErrorMessageFromCode(msg.code) },
              status: msg.code === "room_closed" ? "closed" : "error",
            });
            rejectAllPendingPlans(msg.code);
            ws.close();
          }
        } else if (
          msg.type === "error" &&
          (msg.code === "ai_unavailable" || msg.code === "ai_requires_two_coaches" || msg.code === "ai_rate_limited" || msg.code === "ai_busy")
        ) {
          dispatch({ type: "ai_loading", loading: false });
        } else if (
          msg.type === "error" &&
          (msg.code === "game_plan_requires_two_coaches" || msg.code === "game_plan_unavailable")
        ) {
          rejectAllPendingPlans(msg.code);
        } else if (msg.type === "error") {
          const fatal = FATAL_ERROR_CODES.has(msg.code);
          dispatch({
            type: "error",
            error: { code: msg.code, message: roomErrorMessageFromCode(msg.code) },
            status: fatal ? (msg.code === "room_closed" ? "closed" : "error") : undefined,
          });
          if (fatal) {
            fatalRef.current = true;
            rejectAllPendingPlans(msg.code);
            ws.close();
          }
        }
      });

      ws.addEventListener("close", () => {
        if (wsRef.current !== ws) return;
        wsRef.current = null;
        authenticatedRef.current = false;
        rejectAllPendingPlans("room_disconnected");
        if (disposed || fatalRef.current) {
          if (!disposed && fatalRef.current) dispatch({ type: "socket_closed", fatal: true });
          else dispatch({ type: "ai_loading", loading: false });
          return;
        }
        clearTimers();
        dispatch({ type: "socket_closed", fatal: false });
        const delay = Math.min(MAX_RECONNECT_MS, BASE_RECONNECT_MS * 2 ** attempt);
        attempt += 1;
        reconnectTimerRef.current = window.setTimeout(connect, delay);
      });

      ws.addEventListener("error", () => {
        if (!disposed && !fatalRef.current && wsRef.current === ws) {
          dispatch({ type: "status", status: "reconnecting" });
        }
      });
    };

    connect();

    return () => {
      disposed = true;
      clearTimers();
      authenticatedRef.current = false;
      rejectAllPendingPlans("room_disconnected");
      const ws = wsRef.current;
      wsRef.current = null;
      if (ws) ws.close();
    };
  }, [roomCode, token, rejectAllPendingPlans]);

  // Local countdown synced to server_now_ms while drafting; ticks only when a displayed second changes.
  useEffect(() => {
    if (state?.status !== "drafting") return;
    const deadlineMs = state.turn_deadline_ms;
    const countdownUntilMs = state.countdown_until_ms;
    if (deadlineMs === null && !countdownUntilMs) return;

    const bucketFor = (nowMs: number): { active: boolean; key: string } => {
      const serverNow = nowMs + clockOffsetMs;
      const cdLeft = countdownUntilMs ? Math.max(0, countdownUntilMs - serverNow) : 0;
      if (deadlineMs === null) {
        return { active: cdLeft > 0, key: `c:${Math.ceil(cdLeft / 1000)}` };
      }
      const startsAt = Math.max(serverNow, countdownUntilMs ?? 0);
      const remLeft = Math.max(0, deadlineMs - startsAt);
      return {
        active: cdLeft > 0 || remLeft > 0,
        key: `c:${Math.ceil(cdLeft / 1000)}|r:${Math.ceil(remLeft / 1000)}`,
      };
    };

    const initialNow = Date.now();
    const initial = bucketFor(initialNow);
    let lastKey = initial.key;
    // Sync displayed countdown/timer immediately when clockOffsetMs or deadlines shift (including expiry).
    const syncTimer = window.setTimeout(() => setNowTickMs(initialNow), 0);
    if (!initial.active) {
      return () => window.clearTimeout(syncTimer);
    }

    const id = window.setInterval(() => {
      const now = Date.now();
      const next = bucketFor(now);
      if (next.key !== lastKey) {
        lastKey = next.key;
        setNowTickMs(now);
      }
      if (!next.active) {
        window.clearInterval(id);
      }
    }, 200);
    return () => {
      window.clearTimeout(syncTimer);
      window.clearInterval(id);
    };
  }, [state?.status, state?.turn_deadline_ms, state?.countdown_until_ms, clockOffsetMs]);

  const countdownMs = useMemo(() => {
    if (state?.status !== "drafting" || !state.countdown_until_ms) return null;
    const left = state.countdown_until_ms - (nowTickMs + clockOffsetMs);
    return left > 0 ? left : null;
  }, [state, nowTickMs, clockOffsetMs]);

  const remainingMs = useMemo(() => {
    if (!state) return null;
    if (state.status === "paused") return state.paused_remaining_ms;
    if (state.status !== "drafting" || state.turn_deadline_ms === null) return null;
    // During the start countdown the clock holds at the full turn time.
    const startsAt = Math.max(nowTickMs + clockOffsetMs, state.countdown_until_ms ?? 0);
    return Math.max(0, state.turn_deadline_ms - startsAt);
  }, [state, nowTickMs, clockOffsetMs]);

  const step = state ? CANONICAL_DRAFT_STEPS[state.step_index] : undefined;
  const mySide = you && state && step
    ? sideOfSeat(you.seat, state) ?? (controlsSide(you, state, seats, step.side) ? step.side : null)
    : null;
  // Private AI follows the team seat across side swaps, and activates when both distinct coaches are online.
  const aiStepEligible = Boolean(
    config?.ai_mode === "private" &&
    mySide &&
    state?.status === "drafting" &&
    state.step_index < 18,
  );
  const aiStepKey = aiStepEligible && state ? `${state.game_number}:${state.step_index}:${state.rev}:${mySide}` : "";

  // Clear stale prediction only when the draft step/side changes (not on brief opponent disconnect).
  useEffect(() => {
    dispatch({ type: "ai_prediction", prediction: null });
  }, [aiStepKey]);

  // The server builds the request from the room and answers this socket only (unmetered across tiers,
  // gated on both coaches online). Reconnecting or the second coach joining asks again automatically.
  useEffect(() => {
    if (!aiStepEligible || !bothCoachesOnline || status !== "connected") {
      dispatch({ type: "ai_loading", loading: false });
      return;
    }
    dispatch({ type: "ai_loading", loading: true });
    if (!sendRaw({ type: "ai_request" })) {
      dispatch({ type: "ai_loading", loading: false });
    }
  }, [aiStepEligible, aiStepKey, bothCoachesOnline, status, sendRaw]);

  const requestGamePlan = useCallback(
    (gameNumber: number, perspective: "blue" | "red", lang: string, signal?: AbortSignal): Promise<unknown> => {
      return new Promise<unknown>((resolve, reject) => {
        if (signal?.aborted) {
          reject(new Error("aborted"));
          return;
        }
        const slotKey = `${gameNumber}:${perspective}:${lang}`;
        for (const existing of Array.from(pendingPlansRef.current.values())) {
          if (existing.slotKey === slotKey) {
            existing.reject(new Error("superseded"));
          }
        }
        const requestId = String(nextPlanReqIdRef.current++);
        let settled = false;
        let timerId: number | null = null;
        const onAbort = () => entry.reject(new Error("aborted"));
        const cleanupEntry = () => {
          if (settled) return false;
          settled = true;
          signal?.removeEventListener("abort", onAbort);
          if (timerId !== null) {
            window.clearTimeout(timerId);
            timerId = null;
          }
          if (pendingPlansRef.current.get(requestId) === entry) {
            pendingPlansRef.current.delete(requestId);
          }
          return true;
        };
        const entry: PendingGamePlanEntry = {
          slotKey,
          resolve: (plan) => {
            if (cleanupEntry()) resolve(plan);
          },
          reject: (err) => {
            if (cleanupEntry()) reject(err);
          },
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        timerId = window.setTimeout(() => entry.reject(new Error("game_plan_timeout")), GAME_PLAN_TIMEOUT_MS);
        pendingPlansRef.current.set(requestId, entry);
        if (!sendRaw({ type: "game_plan_request", request_id: requestId, game_number: gameNumber, perspective, lang })) {
          entry.reject(new Error("room_disconnected"));
        }
      });
    },
    [sendRaw],
  );

  const clearError = useCallback(() => dispatch({ type: "error", error: null }), []);
  const sendReady = useCallback((ready: boolean) => {
    if (ready) dispatch({ type: "clear_rules_changed" });
    sendRaw({ type: "ready", ready });
  }, [sendRaw]);
  const sendStart = useCallback(() => sendRaw({ type: "start" }), [sendRaw]);
  const sendHover = useCallback((hero: string | null) => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
    }
    hoverTimerRef.current = window.setTimeout(() => {
      hoverTimerRef.current = null;
      sendRaw({ type: "hover", hero });
    }, HOVER_DEBOUNCE_MS);
  }, [sendRaw]);
  const sendLock = useCallback((hero: string) => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    const rev = stateRef.current?.rev ?? 0;
    sendRaw({ type: "lock", hero, rev });
  }, [sendRaw]);
  const sendAssignLane = useCallback((hero: string, lane: LaneKey) => {
    sendRaw({ type: "assign_lane", hero, lane });
  }, [sendRaw]);
  const sendPause = useCallback(() => sendRaw({ type: "pause" }), [sendRaw]);
  const sendResume = useCallback(() => sendRaw({ type: "resume" }), [sendRaw]);
  const sendUndo = useCallback(() => sendRaw({ type: "undo" }), [sendRaw]);
  const sendFinishGame = useCallback((winnerSide: "blue" | "red") => {
    sendRaw({ type: "finish_game", winner_side: winnerSide });
  }, [sendRaw]);
  const sendNextGame = useCallback((swapSides: boolean) => {
    sendRaw({ type: "next_game", swap_sides: swapSides });
  }, [sendRaw]);
  const sendClaimSeat = useCallback((seat: SeatId) => sendRaw({ type: "claim_seat", seat }), [sendRaw]);
  const sendClearSeat = useCallback((seat: TeamSeat) => sendRaw({ type: "clear_seat", seat }), [sendRaw]);
  const sendUpdateConfig = useCallback((patch: RoomConfigUpdate) => sendRaw({ type: "update_config", ...patch }), [sendRaw]);
  const sendRequestSwap = useCallback(() => sendRaw({ type: "request_swap" }), [sendRaw]);
  const sendRespondSwap = useCallback((accept: boolean) => sendRaw({ type: "respond_swap", accept }), [sendRaw]);
  const sendSetWinner = useCallback((side: "blue" | "red" | null) => sendRaw({ type: "set_winner", winner_side: side }), [sendRaw]);
  const sendForceStart = useCallback(() => sendRaw({ type: "force_start" }), [sendRaw]);
  const sendForceNextGame = useCallback(() => sendRaw({ type: "force_next_game" }), [sendRaw]);
  const sendRestartSeries = useCallback(() => sendRaw({ type: "restart_series" }), [sendRaw]);

  return {
    status,
    role,
    config,
    state,
    participants,
    you,
    seats,
    globalBanActive,
    decider,
    hostPaid,
    bothCoachesOnline,
    rulesChanged,
    remainingMs,
    countdownMs,
    sideSwapKey,
    lastError,
    clearError,
    sendReady,
    sendStart,
    sendHover,
    sendLock,
    sendAssignLane,
    sendPause,
    sendResume,
    sendUndo,
    sendFinishGame,
    sendNextGame,
    sendClaimSeat,
    sendClearSeat,
    sendUpdateConfig,
    sendRequestSwap,
    sendRespondSwap,
    sendSetWinner,
    sendForceStart,
    sendForceNextGame,
    sendRestartSeries,
    aiPrediction,
    aiLoading,
    requestGamePlan,
  };
}
