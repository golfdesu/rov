import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { postJson } from "../api/client";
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

const HOVER_DEBOUNCE_MS = 120;
const BASE_RECONNECT_MS = 1000;
const MAX_RECONNECT_MS = 15000;
const FATAL_ERROR_CODES = new Set(["invalid_token", "room_expired", "room_closed"]);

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
}

export function useLiveRoom({ roomCode, token, displayName }: UseLiveRoomOptions): UseLiveRoomResult {
  const [status, setStatus] = useState<RoomConnectionStatus>(roomCode && token ? "connecting" : "idle");
  const [personalYou, setPersonalYou] = useState<RoomYou | null>(null);
  const [seats, setSeats] = useState<RoomSeatsPublic>({ team_a: null, team_b: null });
  const [globalBanActive, setGlobalBanActive] = useState(false);
  const [decider, setDecider] = useState(false);
  const [rulesChanged, setRulesChanged] = useState(false);
  const [sideSwapKey, setSideSwapKey] = useState(0);
  const [config, setConfig] = useState<LiveRoomConfig | null>(null);
  const [state, setState] = useState<LiveRoomState | null>(null);
  const [participants, setParticipants] = useState<ParticipantInfo[]>([]);
  const participant = participants.find((p) => p.id === personalYou?.participant_id);
  const you: RoomYou | null = participant ? {
    participant_id: participant.id, is_owner: participant.is_owner, seat: participant.seat,
  } : personalYou;
  const role = participant?.role ?? null;
  const [lastError, setLastError] = useState<RoomErrorEvent | null>(null);
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [nowTickMs, setNowTickMs] = useState(() => Date.now());
  const [aiPrediction, setAiPrediction] = useState<DraftPredictionResponse | null>(null);
  const [aiLoading, setAiLoading] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const stateRef = useRef<LiveRoomState | null>(null);
  const configRef = useRef<LiveRoomConfig | null>(null);
  const authenticatedRef = useRef(false);
  const fatalRef = useRef(false);
  const reconnectTimerRef = useRef<number | null>(null);
  const hoverTimerRef = useRef<number | null>(null);
  const displayNameRef = useRef(displayName ?? "");

  useEffect(() => {
    displayNameRef.current = displayName ?? "";
  }, [displayName]);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const sendRaw = useCallback((payload: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN && authenticatedRef.current) {
      ws.send(JSON.stringify(payload));
    }
  }, []);

  useEffect(() => {
    setPersonalYou(null);
    setSeats({ team_a: null, team_b: null });
    setGlobalBanActive(false);
    setDecider(false);
    setRulesChanged(false);
    setConfig(null);
    configRef.current = null;
    setState(null);
    stateRef.current = null;
    setParticipants([]);
    setLastError(null);
    if (!roomCode) {
      setStatus("idle");
      return;
    }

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
      setStatus(attempt === 0 ? "connecting" : "reconnecting");
      const ws = new WebSocket(buildRoomWsUrl(roomCode));
      wsRef.current = ws;

      ws.addEventListener("open", () => {
        if (disposed) {
          ws.close();
          return;
        }
        ws.send(JSON.stringify({
          type: "auth",
          token: token ?? "",
          display_name: displayNameRef.current.trim(),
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
          if (stateRef.current?.rev !== msg.state.rev && hoverTimerRef.current !== null) {
            window.clearTimeout(hoverTimerRef.current);
            hoverTimerRef.current = null;
          }
          attempt = 0;
          if (msg.you) authenticatedRef.current = true;
          const prev = stateRef.current;
          if (prev && prev.game_number === msg.state.game_number && prev.status === msg.state.status &&
              (prev.next_blue_side_team ?? prev.blue_side_team) !== (msg.state.next_blue_side_team ?? msg.state.blue_side_team)) {
            setSideSwapKey((key) => key + 1);
          }
          if (msg.state.status === "lobby" && configRef.current &&
              JSON.stringify(configRef.current) !== JSON.stringify(msg.config)) {
            setRulesChanged(true);
          }
          configRef.current = msg.config;
          setStatus("connected");
          if (msg.you) setPersonalYou(msg.you);
          setSeats(msg.seats);
          setGlobalBanActive(msg.global_ban_active);
          setDecider(msg.decider);
          setConfig(msg.config);
          stateRef.current = msg.state;
          setState(msg.state);
          setParticipants(msg.participants);
          setClockOffsetMs(msg.server_now_ms - Date.now());
          setNowTickMs(Date.now());
          setLastError((prev) => (prev?.code === "rev_conflict" ? prev : null));
        } else if (msg.type === "presence") {
          setParticipants(msg.participants);
          setClockOffsetMs(msg.server_now_ms - Date.now());
        } else if (msg.type === "hover") {
          setClockOffsetMs(msg.server_now_ms - Date.now());
          setState((prev) =>
            prev
              ? { ...prev, blue_hover: msg.blue_hover, red_hover: msg.red_hover }
              : prev,
          );
        } else if (msg.type === "pong") {
          setClockOffsetMs(msg.server_now_ms - Date.now());
        } else if (msg.type === "room_closed") {
          fatalRef.current = true;
          setStatus("closed");
          ws.close();
        } else if (msg.type === "error") {
          setLastError({ code: msg.code, message: roomErrorMessageFromCode(msg.code) });
          if (FATAL_ERROR_CODES.has(msg.code)) {
            fatalRef.current = true;
            setStatus(msg.code === "room_closed" ? "closed" : "error");
            ws.close();
          }
        }
      });

      ws.addEventListener("close", () => {
        if (wsRef.current === ws) {
          wsRef.current = null;
          authenticatedRef.current = false;
        }
        if (disposed || fatalRef.current) {
          if (!disposed && fatalRef.current) setStatus((prev) => (prev === "closed" ? prev : "error"));
          return;
        }
        clearTimers();
        setStatus("reconnecting");
        const delay = Math.min(MAX_RECONNECT_MS, BASE_RECONNECT_MS * 2 ** attempt);
        attempt += 1;
        reconnectTimerRef.current = window.setTimeout(connect, delay);
      });

      ws.addEventListener("error", () => {
        if (!disposed && !fatalRef.current) {
          setStatus("reconnecting");
        }
      });
    };

    connect();

    return () => {
      disposed = true;
      clearTimers();
      const ws = wsRef.current;
      wsRef.current = null;
      if (ws) ws.close();
    };
  }, [roomCode, token]);

  // Smooth local countdown synced to server_now_ms while drafting.
  useEffect(() => {
    if (state?.status !== "drafting" || (state.turn_deadline_ms === null && !state.countdown_until_ms)) return;
    const id = window.setInterval(() => setNowTickMs(Date.now()), 200);
    return () => window.clearInterval(id);
  }, [state?.status, state?.turn_deadline_ms, state?.countdown_until_ms]);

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
  // Private AI follows the team seat across side swaps.
  const aiActive = Boolean(
    config?.ai_mode === "private" &&
    mySide &&
    state?.status === "drafting" &&
    state.step_index < 18,
  );
  const aiStepKey = aiActive && state ? `${state.game_number}:${state.step_index}:${state.rev}:${mySide}` : "";

  useEffect(() => {
    if (!aiActive || !config || !state || !mySide) {
      setAiPrediction(null);
      setAiLoading(false);
      return;
    }
    const controller = new AbortController();
    setAiLoading(true);
    const blueTeamBans = state.blue_side_team === "A" ? state.global_bans.team_a_used : state.global_bans.team_b_used;
    const redTeamBans = state.blue_side_team === "A" ? state.global_bans.team_b_used : state.global_bans.team_a_used;
    const step = CANONICAL_DRAFT_STEPS[state.step_index];
    const allyPicks = mySide === "blue" ? state.blue_picks : state.red_picks;
    const enemyPicks = mySide === "blue" ? state.red_picks : state.blue_picks;
    const allyBans = mySide === "blue" ? state.blue_bans : state.red_bans;
    const enemyBans = mySide === "blue" ? state.red_bans : state.blue_bans;
    const globalBans = mySide === "blue" ? blueTeamBans : redTeamBans;
    const enemyGlobalBans = mySide === "blue" ? redTeamBans : blueTeamBans;

    void postJson<DraftPredictionResponse>("/predict", {
      ally_picks: allyPicks,
      enemy_picks: enemyPicks,
      ally_bans: allyBans,
      enemy_bans: enemyBans,
      mode: step.action,
      side: mySide,
      phase: step.phase,
      league: config.league,
      global_bans: globalBanActive ? globalBans : [],
      enemy_global_bans: globalBanActive ? enemyGlobalBans : [],
      universal_bans: globalBanActive ? state.global_bans.universal_bans : [],
      pick_lanes: state.pick_lanes,
      top_k: 5,
    }, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setAiPrediction(res);
          setAiLoading(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setAiPrediction(null);
          setAiLoading(false);
        }
      });

    return () => controller.abort();
  }, [aiActive, aiStepKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const clearError = useCallback(() => setLastError(null), []);
  const sendReady = useCallback((ready: boolean) => {
    if (ready) setRulesChanged(false);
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
  };
}
