import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { postJson } from "../api/client";
import { buildRoomWsUrl, roomErrorMessageFromCode } from "../api/rooms";
import { CANONICAL_DRAFT_STEPS, type DraftPredictionResponse, type LaneKey } from "../types/draft";
import type {
  LiveRoomConfig,
  LiveRoomState,
  ParticipantInfo,
  RoomConnectionStatus,
  RoomErrorEvent,
  RoomRole,
  RoomServerMessage,
} from "../types/rooms";

const HOVER_DEBOUNCE_MS = 120;
const BASE_RECONNECT_MS = 1000;
const MAX_RECONNECT_MS = 15000;
const FATAL_ERROR_CODES = new Set(["invalid_token", "room_expired"]);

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
  remainingMs: number | null;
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
  aiPrediction: DraftPredictionResponse | null;
  aiLoading: boolean;
}

export function useLiveRoom({ roomCode, token, displayName }: UseLiveRoomOptions): UseLiveRoomResult {
  const [status, setStatus] = useState<RoomConnectionStatus>(roomCode && token ? "connecting" : "idle");
  const [role, setRole] = useState<RoomRole | null>(null);
  const [config, setConfig] = useState<LiveRoomConfig | null>(null);
  const [state, setState] = useState<LiveRoomState | null>(null);
  const [participants, setParticipants] = useState<ParticipantInfo[]>([]);
  const [lastError, setLastError] = useState<RoomErrorEvent | null>(null);
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [nowTickMs, setNowTickMs] = useState(() => Date.now());
  const [aiPrediction, setAiPrediction] = useState<DraftPredictionResponse | null>(null);
  const [aiLoading, setAiLoading] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const stateRef = useRef<LiveRoomState | null>(null);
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
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }, []);

  useEffect(() => {
    setRole(null);
    setConfig(null);
    setState(null);
    stateRef.current = null;
    setParticipants([]);
    setLastError(null);
    if (!roomCode || !token) {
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
          token,
          display_name: displayNameRef.current.trim(),
        }));
      });

      ws.addEventListener("message", (event) => {
        if (disposed || typeof event.data !== "string") return;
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
          setStatus("connected");
          if (msg.role) setRole(msg.role);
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
        } else if (msg.type === "error") {
          setLastError({ code: msg.code, message: roomErrorMessageFromCode(msg.code) });
          if (FATAL_ERROR_CODES.has(msg.code)) {
            fatalRef.current = true;
            setStatus("error");
            ws.close();
          }
        }
      });

      ws.addEventListener("close", () => {
        if (wsRef.current === ws) {
          wsRef.current = null;
        }
        if (disposed || fatalRef.current) {
          if (!disposed && fatalRef.current) setStatus("error");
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
    if (state?.status !== "drafting" || state.turn_deadline_ms === null) return;
    const id = window.setInterval(() => setNowTickMs(Date.now()), 200);
    return () => window.clearInterval(id);
  }, [state?.status, state?.turn_deadline_ms]);

  const remainingMs = useMemo(() => {
    if (!state) return null;
    if (state.status === "paused") return state.paused_remaining_ms;
    if (state.status !== "drafting" || state.turn_deadline_ms === null) return null;
    return Math.max(0, state.turn_deadline_ms - (nowTickMs + clockOffsetMs));
  }, [state, nowTickMs, clockOffsetMs]);

  // Private AI assistant: runs only for non-spectator roles when host enabled ai_mode="private".
  const aiActive = Boolean(
    config?.ai_mode === "private" &&
    role &&
    role !== "spectator" &&
    state?.status === "drafting" &&
    state.step_index < 18,
  );
  const aiStepKey = aiActive && state ? `${state.game_number}:${state.step_index}:${state.rev}` : "";

  useEffect(() => {
    if (!aiActive || !config || !state) {
      setAiPrediction(null);
      setAiLoading(false);
      return;
    }
    const controller = new AbortController();
    setAiLoading(true);
    const blueTeamBans = state.blue_side_team === "A" ? state.global_bans.team_a_used : state.global_bans.team_b_used;
    const redTeamBans = state.blue_side_team === "A" ? state.global_bans.team_b_used : state.global_bans.team_a_used;
    const step = CANONICAL_DRAFT_STEPS[state.step_index];
    const mySide = role === "blue" ? "blue" : role === "red" ? "red" : step.side;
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
      global_bans: globalBans,
      enemy_global_bans: enemyGlobalBans,
      universal_bans: state.global_bans.universal_bans,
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
  const sendReady = useCallback((ready: boolean) => sendRaw({ type: "ready", ready }), [sendRaw]);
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

  return {
    status,
    role,
    config,
    state,
    participants,
    remainingMs,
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
    aiPrediction,
    aiLoading,
  };
}
