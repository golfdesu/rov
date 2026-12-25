import type { Message } from "../i18n/language";
import type { DraftPredictionResponse, LaneKey, LeagueCode, TeamId } from "./draft";

export type RoomRole = "host" | "blue" | "red" | "spectator";
export type RoomStatus = "lobby" | "drafting" | "paused" | "game_complete" | "series_complete";
export type AiMode = "off" | "private";
export type TimeoutMode = "hover_or_pause" | "tournament";
export type BestOfOption = 1 | 3 | 5 | 7;
export const BEST_OF_OPTIONS: readonly BestOfOption[] = [1, 3, 5, 7];
export const DEFAULT_ROOM_TIMER_SECONDS = 40;
export type RoomConnectionStatus = "idle" | "connecting" | "connected" | "reconnecting" | "closed" | "error";
export type SeatId = "team_a" | "team_b" | "spectator";
export type TeamSeat = Exclude<SeatId, "spectator">;

export interface PublicSeat {
  display_name: string;
  is_owner: boolean;
  connected: boolean;
}

export interface RoomSeatsPublic {
  team_a: PublicSeat | null;
  team_b: PublicSeat | null;
}

export interface SwapRequest {
  from_team: TeamId;
  requested_at_ms: number;
}

export interface RoomYou {
  participant_id: number;
  is_owner: boolean;
  seat: SeatId;
}

export interface LiveRoomConfig {
  best_of: BestOfOption;
  global_ban: boolean;
  timer_seconds: number | null;
  ai_mode: AiMode;
  timeout_mode: TimeoutMode;
  team_a_name: string;
  team_b_name: string;
  blue_side_team: TeamId;
  league: LeagueCode;
  /** Whether the other side and spectators see a side's hovered hero before it locks. */
  reveal_hover: boolean;
}

export interface GlobalBanPools {
  team_a_used: string[];
  team_b_used: string[];
  universal_bans: string[];
}

export interface RecordedRoomGame {
  game_number: number;
  blue_side_team: TeamId;
  blue_picks: string[];
  red_picks: string[];
  blue_bans: string[];
  red_bans: string[];
  pick_lanes: Record<string, LaneKey>;
  winner_side: "blue" | "red" | null;
  completed_at_ms: number;
  unmetered_game_plan?: boolean;
}

export interface LiveRoomState {
  status: RoomStatus;
  game_number: number;
  blue_side_team: TeamId;
  step_index: number;
  blue_picks: string[];
  red_picks: string[];
  blue_bans: string[];
  red_bans: string[];
  pick_lanes: Record<string, LaneKey>;
  blue_hover: string | null;
  red_hover: string | null;
  blue_ready: boolean;
  red_ready: boolean;
  global_bans: GlobalBanPools;
  games: RecordedRoomGame[];
  rev: number;
  turn_deadline_ms: number | null;
  paused_remaining_ms: number | null;
  pending_swap: SwapRequest | null;
  next_blue_side_team: TeamId | null;
  /** Server time when the start countdown ends; absent in rooms saved before it existed. */
  countdown_until_ms?: number | null;
}

export interface ParticipantInfo {
  id: number;
  role: RoomRole;
  display_name: string;
  is_owner: boolean;
  seat: SeatId;
}

export type RoomConfigUpdate = Partial<Omit<LiveRoomConfig, "blue_side_team">>;

export interface CreateLiveRoomPayload {
  best_of: BestOfOption;
  global_ban: boolean;
  timer_seconds: number | null;
  ai_mode: AiMode;
  timeout_mode: TimeoutMode;
  team_a_name: string;
  team_b_name: string;
  blue_side_team: TeamId;
  league: LeagueCode;
  /** Whether the other side and spectators see a side's hovered hero before it locks. */
  reveal_hover: boolean;
}

export interface CreateLiveRoomResponse {
  room_code: string;
  expires_at: number;
  host_token: string;
  blue_token: string;
  red_token: string;
  spectator_token: string;
  config: LiveRoomConfig;
}

export interface LiveRoomPublicInfo {
  room_code: string;
  status: RoomStatus;
  team_a_name: string;
  team_b_name: string;
  best_of: BestOfOption;
  global_ban: boolean;
  ai_mode: AiMode;
  expires_at: number;
  active_connections: number;
}

export interface StoredRoomTokens {
  roomCode: string;
  expiresAt: number;
  hostToken: string;
  blueToken: string;
  redToken: string;
  spectatorToken: string;
}

export interface RoomErrorEvent {
  code: string;
  message: Message;
}

export type RoomServerMessage =
  | {
      type: "snapshot";
      room_code: string;
      role?: RoomRole;
      config: LiveRoomConfig;
      state: LiveRoomState;
      seats: RoomSeatsPublic;
      you?: RoomYou;
      global_ban_active: boolean;
      decider: boolean;
      host_paid: boolean;
      both_coaches_online?: boolean;
      participants: ParticipantInfo[];
      server_now_ms: number;
    }
  | {
      type: "presence";
      participants: ParticipantInfo[];
      both_coaches_online?: boolean;
      server_now_ms: number;
    }
  | {
      /** Private AI for this socket only, built by the server from the room at that step. */
      type: "ai";
      game_number: number;
      step_index: number;
      rev: number;
      prediction: DraftPredictionResponse;
    }
  | {
      type: "game_plan";
      request_id?: string;
      game_number: number;
      perspective: "blue" | "red";
      lang: string;
      plan: unknown;
    }
  | {
      type: "hover";
      blue_hover: string | null;
      red_hover: string | null;
      server_now_ms: number;
    }
  | {
      type: "pong";
      server_now_ms: number;
    }
  | {
      type: "room_closed";
      room_code: string;
    }
  | {
      type: "error";
      request_id?: string;
      code: string;
      message: string;
    };
