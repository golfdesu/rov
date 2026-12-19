import type { LaneKey, LeagueCode, TeamId } from "./draft";

export type RoomRole = "host" | "blue" | "red" | "spectator";
export type RoomStatus = "lobby" | "drafting" | "paused" | "game_complete" | "series_complete";
export type AiMode = "off" | "private";
export type TimeoutMode = "hover_or_pause" | "tournament";
export type BestOfOption = 1 | 3 | 5 | 7;
export type RoomConnectionStatus = "idle" | "connecting" | "connected" | "reconnecting" | "closed" | "error";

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
}

export interface ParticipantInfo {
  id: number;
  role: RoomRole;
  display_name: string;
}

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
  message: string;
}

export type RoomServerMessage =
  | {
      type: "snapshot";
      room_code: string;
      role?: RoomRole;
      config: LiveRoomConfig;
      state: LiveRoomState;
      participants: ParticipantInfo[];
      server_now_ms: number;
    }
  | {
      type: "presence";
      participants: ParticipantInfo[];
      server_now_ms: number;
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
      type: "error";
      code: string;
      message: string;
    };
