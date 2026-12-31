export type RoleType = "Fighter" | "Assassin" | "Mage" | "Carry" | "Support" | "Tank";

export type LeagueCode = "GLOBAL" | "RPL" | "GCS" | "AOG" | "INTL";
export const LEAGUE_CODES: readonly LeagueCode[] = ["GLOBAL", "RPL", "GCS", "AOG", "INTL"];
export const HERO_TIERS: readonly Hero["tier"][] = ["S+", "S", "A", "B", "C"];

export type LaneKey = "DS_Lane" | "Jungle" | "Mid" | "Dragon_Lane" | "Roam";

export interface Hero {
  id: number;
  name: string;
  role: RoleType;
  lane: string;
  main_pro_lane?: string;
  /** In the main lane; other lanes are in lane_tiers. */
  tier: "S+" | "S" | "A" | "B" | "C";
  lane_tiers?: Partial<Record<LaneKey, Hero["tier"]>>;
  rank?: number;
  image_url?: string;
  presence_rate?: number;
  win_rate?: number;
  pick_rate?: number;
  ban_rate?: number;
  total_picks?: number;
  total_bans?: number;
}

export interface DraftStep {
  step: number;
  phase: number;
  action: "ban" | "pick";
  side: "blue" | "red";
  label?: string;
}

export interface MatchupExplanation {
  opponent: string;
  reasons: string[];
}

export interface HeroRecommendation {
  rank: number;
  hero_name: string;
  probability_pct: number;
  predicted_win_rate_pct: number;
  primary_lane: string;
  flex_lanes?: string[];
  primary_role: string;
  synergy_edge_pct: number;
  counter_edge_pct: number;
  capabilities: string[];
  triggered_by?: string[];
  trigger_reason?: "counter" | "combo" | "ban_unlock" | "protect" | null;
  matchup_explanations?: MatchupExplanation[];
}

export interface PredictQuota {
  used: number;
  limit: number;
  reset_at: number;
  scope: "week" | "day";
}

export interface DraftPredictionResponse {
  quota?: PredictQuota;
  architecture: string;
  mode: "pick" | "ban";
  side: "blue" | "red";
  phase: number;
  missing_ally_lanes: string[];
  blue_pick_lanes?: Record<string, LaneKey>;
  red_pick_lanes?: Record<string, LaneKey>;
  blue_pick_flex_lanes?: Record<string, LaneKey[]>;
  red_pick_flex_lanes?: Record<string, LaneKey[]>;
  recommendations: HeroRecommendation[];
  /** Blue's win chance for the board as it stands: 50 on an empty board, then the value of the last action */
  board_win_rate_pct: number;
  blue_next_picks?: HeroRecommendation[];
  red_next_picks?: HeroRecommendation[];
  blue_next_bans?: HeroRecommendation[];
  red_next_bans?: HeroRecommendation[];
  ban_unlocked_heroes?: HeroRecommendation[];
}

export interface DraftHistoryItem {
  stepIndex: number;
  bluePicks: string[];
  redPicks: string[];
  blueBans: string[];
  redBans: string[];
  pickLanes?: Record<string, LaneKey> | null;
}

export type TeamId = "A" | "B";

export interface TournamentRef {
  id: string;
  name: string;
}

export interface SeriesTeamNames {
  teamAName: string;
  teamBName: string;
}

export interface HistorySeriesEdit {
  seriesTitle?: string;
  gameName?: string | null;
  teams?: SeriesTeamNames;
  tournament?: TournamentRef | null;
}

export interface GlobalBanLists {
  teamAUsed: string[];
  teamBUsed: string[];
  universalBans: string[];
}

export type GlobalBanCategoryKey = "teamAUsed" | "teamBUsed" | "universalBans";

export interface GlobalBanState extends GlobalBanLists {
  seriesName?: string;
  seriesTitle?: string | null;
  seriesId?: string | null;
  tournament?: TournamentRef | null;
  teamAName: string;
  teamBName: string;
  blueSideTeam: TeamId;
  gameNumber: number;
}

export interface RecordedDraftGame {
  id: string;
  gameNumber: number;
  timestamp: string;
  seriesName?: string;
  seriesTitle?: string | null;
  gameName?: string | null;
  gameNameShared?: boolean;
  teamNamesShared?: boolean;
  seriesId?: string | null;
  tournament?: TournamentRef | null;
  blueTeamName: string;
  redTeamName: string;
  blueSideTeam: TeamId;
  blueBans: string[];
  redBans: string[];
  bluePicks: string[];
  redPicks: string[];
  /** Lanes set by hand. */
  pickLanes?: Record<string, LaneKey>;
  /** Lane of every pick as the board showed it when the game was saved. Older games do not have it. */
  shownLanes?: Record<string, LaneKey> | null;
  globalBans?: GlobalBanLists | null;
  blueWinRate: number;
  winHistory?: (number | null)[] | null;
  winner?: TeamId;
  locked?: boolean;
  notes?: string | null;
  tags?: string[];
}

export const PRESET_DRAFT_TAGS = ["Scrim", "Tournament", "Tryout"] as const;

export interface GameNotesEdit {
  notes?: string | null;
  tags?: string[];
}

export interface DraftSessionPayload {
  stepIndex: number;
  bluePicks: string[];
  redPicks: string[];
  blueBans: string[];
  redBans: string[];
  pickLanes?: Record<string, LaneKey>;
  history: DraftHistoryItem[];
  winHistory: (number | null)[];
  blueWinRate: number;
  engine?: "sota";
  league?: LeagueCode;
  globalBans: GlobalBanState;
  fromTeamHistory?: boolean;
  /** Lanes of the team history game on the board. */
  shownLanes?: Record<string, LaneKey> | null;
  seriesGames: RecordedDraftGame[];
  updatedAt: number;
}

export const CANONICAL_LANES = [
  { key: "DS_Lane", nameEn: "Dark Slayer Lane", nameTh: "ออฟเลน", icon: "⚔️" },
  { key: "Jungle", nameEn: "Jungle", nameTh: "ป่า", icon: "🌲" },
  { key: "Mid", nameEn: "Mid Lane", nameTh: "เลนกลาง", icon: "🔮" },
  { key: "Dragon_Lane", nameEn: "Abyssal Dragon", nameTh: "แครี่", icon: "🏹" },
  { key: "Roam", nameEn: "Support / Roam", nameTh: "โรมมิ่ง", icon: "🛡️" },
] as const;

export const CANONICAL_DRAFT_STEPS: DraftStep[] = [
  { step: 0, phase: 1, action: "ban", side: "blue", label: "Blue Ban 1" },
  { step: 1, phase: 1, action: "ban", side: "red", label: "Red Ban 1" },
  { step: 2, phase: 1, action: "ban", side: "blue", label: "Blue Ban 2" },
  { step: 3, phase: 1, action: "ban", side: "red", label: "Red Ban 2" },
  { step: 4, phase: 1, action: "pick", side: "blue", label: "Blue Pick 1" },
  { step: 5, phase: 1, action: "pick", side: "red", label: "Red Pick 1" },
  { step: 6, phase: 1, action: "pick", side: "red", label: "Red Pick 2" },
  { step: 7, phase: 1, action: "pick", side: "blue", label: "Blue Pick 2" },
  { step: 8, phase: 1, action: "pick", side: "blue", label: "Blue Pick 3" },
  { step: 9, phase: 1, action: "pick", side: "red", label: "Red Pick 3" },
  { step: 10, phase: 2, action: "ban", side: "red", label: "Red Ban 3" },
  { step: 11, phase: 2, action: "ban", side: "blue", label: "Blue Ban 3" },
  { step: 12, phase: 2, action: "ban", side: "red", label: "Red Ban 4" },
  { step: 13, phase: 2, action: "ban", side: "blue", label: "Blue Ban 4" },
  { step: 14, phase: 2, action: "pick", side: "red", label: "Red Pick 4" },
  { step: 15, phase: 2, action: "pick", side: "blue", label: "Blue Pick 4" },
  { step: 16, phase: 2, action: "pick", side: "blue", label: "Blue Pick 5" },
  { step: 17, phase: 2, action: "pick", side: "red", label: "Red Pick 5" },
];
