import type { components } from "../api/generated";
import type { AppTheme } from "../utils/theme";

export interface AuthUser {
  id: number;
  username: string;
  display_name: string;
  email?: string | null;
  auth_provider?: "password" | "google" | "discord";
  display_name_is_custom?: boolean;
  display_label?: string;
  display_name_changes_remaining?: number;
  display_name_next_change_at?: number | null;
  username_next_change_at?: number | null;
  theme?: AppTheme;
  name_frame_color?: string | null;
  stripe_sandbox_enabled?: boolean;
  stripe_livemode?: boolean;
  draft_history_limit?: number | null;
  practice_history_limit?: number | null;
  practice_weekly_used?: number | null;
  practice_weekly_limit?: number | null;
  practice_weekly_reset_at?: number | null;
  predict_weekly_used?: number | null;
  predict_weekly_limit?: number | null;
  predict_weekly_reset_at?: number | null;
  is_paid?: boolean;
  pass_tier?: "pro" | "duo" | "business" | null;
  pass_source?: "paid" | "promo_free" | "gift" | "team_member" | "manual" | null;
  pass_expires_at?: number | null;
}

export interface AuthStatusResponse {
  authenticated: boolean;
  user: AuthUser | null;
  google_login_enabled?: boolean;
  discord_login_enabled?: boolean;
  pricing_survey_answered?: boolean;
  pricing_survey_choice?: PricingSurveyChoice | null;
  is_admin?: boolean;
  stripe_sandbox_enabled?: boolean;
  stripe_livemode?: boolean;
  free_promo_until?: number | null;
  plan_catalog?: components["schemas"]["PlanCatalog"] | null;
}

export type PricingSurveyChoice = "willing" | "not_willing";

export interface FeedbackSubmitResponse {
  recorded: boolean;
  id: number;
  created_at_th: string;
}

export interface AdminFeedbackItem {
  id: number;
  user_id: number | null;
  reply_count: number;
  last_replied_at: string | null;
  message: string;
  is_guest: boolean;
  username: string | null;
  display_name?: string | null;
  email?: string | null;
  client_id?: string | null;
  page_context?: string | null;
  created_at_th: string;
}

export interface AdminFeedbackResponse {
  generated_at_th: string;
  total: number;
  today: number;
  member_total: number;
  guest_total: number;
  items: AdminFeedbackItem[];
}

export interface AdminActivePassItem {
  user_id: number;
  username: string;
  display_name: string;
  email?: string | null;
  tier: string;
  source: "paid" | "promo_free" | "gift" | "team_member" | "manual";
  is_admin?: boolean;
  paid_orders: number;
  paid_amount_thb: number;
  paid_amount_usd?: number;
  expires_at: number;
  expires_at_th: string;
  days_left: number;
  paid_days_left?: number | null;
  bonus_days?: number;
  bonus_source?: "gift" | "promo_free" | "manual" | null;
  acquired_at?: number | null;
  acquired_at_th?: string | null;
  claimed_at_th?: string | null;
  team_owner_username?: string | null;
  team_tier?: string | null;
}

export interface AdminBillingOrderItem {
  id: string;
  username: string;
  display_name: string;
  tier: string;
  days: number;
  amount?: number;
  currency?: "thb" | "usd";
  payment_method?: "promptpay" | "card";
  amount_thb: number;
  amount_usd?: number;
  status: "pending" | "paid" | "closed";
  is_admin?: boolean;
  created_at_th: string;
  paid_at_th?: string | null;
}

export interface AdminBillingSummary {
  active_total: number;
  active_paid_users: number;
  active_promo_users: number;
  active_team_members?: number;
  active_manual_users: number;
  active_gift_users?: number;
  active_paid_by_tier: Record<string, number>;
  active_by_tier: Record<string, number>;
  total_promo_claims: number;
  total_gift_claims?: number;
  total_paid_orders: number;
  total_revenue_thb: number;
  total_revenue_usd?: number;
  active_admin_passes?: number;
  admin_test_orders?: number;
  admin_test_revenue_thb?: number;
  admin_test_revenue_usd?: number;
  active_passes: AdminActivePassItem[];
  recent_orders?: AdminBillingOrderItem[];
}

export interface AdminStatsResponse {
  generated_at_th: string;
  users: {
    total: number;
    new_today: number;
    google: number;
    discord: number;
    password_only: number;
    saved_draft_states: number;
    active_sessions: number;
    active_session_users: number;
    signups_by_day: { date: string; count: number }[];
  };
  survey: {
    total: number;
    willing_total: number;
    willing_member: number;
    willing_guest: number;
    not_willing_total: number;
    not_willing_member: number;
    not_willing_guest: number;
    willing_pct: number;
    recent: {
      id: number;
      choice: PricingSurveyChoice;
      is_guest: boolean;
      username: string | null;
      display_name?: string | null;
      email?: string | null;
      updated_at_th: string;
    }[];
  };
  feedback?: {
    total: number;
    today: number;
  } | null;
  billing?: AdminBillingSummary | null;
  cloudflare?: {
    today_uniques: number;
    today_page_views: number;
    today_requests: number;
    today_rum_visits: number;
    today_rum_pageloads: number;
    total_uniques: number;
    total_page_views: number;
    total_requests: number;
    total_rum_visits: number;
    total_rum_pageloads: number;
    referers_today?: { source: string; visits: number }[];
    referers_7d?: { source: string; visits: number }[];
  } | null;
  retention?: {
    today_dau: number;
    today_guest_clients?: number;
    today_new: number;
    today_returning: number;
    total_tracked_clients: number;
    returning_clients: number;
    returning_pct: number;
    active_returning_7d?: number;
    active_returning_7d_pct?: number;
    active_repeat_3plus_7d?: number;
    active_returned_once_7d?: number;
    dormant_returning?: number;
    d1_eligible: number;
    d1_retained: number;
    d1_pct: number;
    daily_breakdown: { date: string; new: number; returning: number; total: number }[];
  } | null;
}

export interface AdminUserActivityItem {
  id: number;
  username: string;
  display_name: string;
  email?: string | null;
  auth_provider: string;
  created_at_th: string;
  active_days: number;
  first_visit?: string | null;
  last_visit?: string | null;
  saved_series_games: number;
  draft_step_index: number;
  last_draft_save_th?: string | null;
  practice_games: number;
  practice_weekly_used?: number;
  game_plan_weekly_used?: number;
  predict_weekly_used?: number;
  rank_games?: number;
  last_practice_save_th?: string | null;
  predict_calls: number;
  draft_save_calls: number;
  active_sessions: number;
  survey_choice?: PricingSurveyChoice | null;
  pass_tier?: string | null;
  pass_source?: "paid" | "promo_free" | "gift" | "team_member" | "manual" | null;
  pass_expires_at_th?: string | null;
  pass_days_left?: number | null;
  pass_team_owner?: string | null;
}

export interface AdminGuestClientItem {
  client_id: string;
  active_days: number;
  first_visit?: string | null;
  last_visit?: string | null;
  predict_calls: number;
  device_type?: string | null;
}

export interface AdminUsersResponse {
  generated_at_th: string;
  total_users: number;
  users: AdminUserActivityItem[];
  top_guest_clients: AdminGuestClientItem[];
}

export interface AdminWtpSegment {
  n: number;
  willing: number;
  empirical_pct: number;
  wilson_ci_95: [number, number];
  bayes_posterior_pct: number;
  bayes_sd_pct: number;
}

export interface AdminZTestResult {
  diff_pct: number;
  z_stat: number;
  p_value: number;
  significant_95: boolean;
}

export interface KaplanMeierPoint {
  day: number;
  at_risk: number;
  events: number;
  survival_pct: number;
  ci_low: number;
  ci_high: number;
}

export interface MarkovMatrixRow {
  from_state: string;
  sample: number;
  to_new_pct: number;
  to_active_pct: number;
  to_dormant_pct: number;
}

export interface BehavioralSignalItem {
  key: string;
  label: string;
  rho: number;
  p_value: number;
  high_n: number;
  high_wtp_pct: number;
  low_n: number;
  low_wtp_pct: number;
  lift: number;
}

export interface GuardrailPowerSummary {
  achieved_power_pct: number;
  required_n_per_arm_mde10: number;
  min_arm_n: number;
  p_value?: number;
  status: string;
}

export interface UserBtydScore {
  p_alive_pct: number;
  btyd_tier: string;
  behavior_score: number;
}

export interface AdminGrowthDay {
  date: string;
  dau: number;
  new_clients: number;
  returning_clients: number;
  signups: number;
  sessions_started: number;
  games_completed: number;
  plans_views: number;
  rank_opens: number;
  rank_games?: number;
  orders_created: number;
  orders_paid: number;
  revenue_thb: number;
  revenue_usd?: number;
}

export interface AdminPromoExpiredUser {
  user_id: number;
  username: string;
  display_name: string;
  claimed_at_th: string;
  expired_at_th: string;
  last_active_date: string | null;
  days_since_active: number | null;
  returned_after_expiry: boolean;
  paid: boolean;
  has_active_pass: boolean;
  /** Promo messages the owner sent by hand (automatic reminders excluded). */
  promo_messages: number;
  last_promo_message_th: string | null;
}

export interface AdminGrowthResponse {
  generated_at_th: string;
  trend: AdminGrowthDay[];
  funnel: {
    window_days: number;
    visitor_clients: number;
    active_members: number;
    checkout_users: number;
    paid_users: number;
    revenue_thb: number;
    revenue_usd?: number;
    plans_views: number;
    games_completed: number;
  };
  promo_expired: {
    total: number;
    returned_after_expiry: number;
    active_7d: number;
    converted_paid: number;
    win_back_targets: number;
    win_back_not_messaged: number;
    users: AdminPromoExpiredUser[];
  };
  ranked: {
    pool_users: number;
    pool_users_updated_7d: number;
    opens_7d: number;
    opens_window: number;
    hide_hero_7d: number;
    games_7d?: number;
  };
  pages_7d?: {
    tracked_since: string | null;
    pages: { page: string; clients: number; members: number }[];
  };
}

export interface AdminAnalyticsResponse {
  generated_at_th: string;
  markov_retention: {
    transitions: {
      new_to_active_pct: number;
      new_sample: number;
      retained_to_active_pct: number;
      retained_sample: number;
      dormant_to_resurrect_pct: number;
      dormant_sample: number;
    };
    matrix_3x3?: MarkovMatrixRow[];
    steady_state_active_pct?: number;
    steady_state_dormant_pct?: number;
    expected_active_days_14d?: number;
    expected_active_streak_days: number;
    retention_half_life_days: number | null;
    survival_curve: { day: number; eligible: number; survived: number; pct: number }[];
  };
  kaplan_meier_survival?: {
    overall: KaplanMeierPoint[];
    member: KaplanMeierPoint[];
    guest: KaplanMeierPoint[];
  };
  btyd_alive?: {
    total_clients: number;
    expected_alive_clients: number;
    expected_7d_repeat_visits: number;
    member_avg_p_alive_pct: number;
    guest_avg_p_alive_pct: number;
    segments: {
      new_today: number;
      active_core: number;
      slipping: number;
      dormant: number;
    };
    params: Record<string, number>;
  };
  bayesian_wtp: {
    prior: string;
    engaged: AdminWtpSegment;
    casual: AdminWtpSegment;
    all_members: AdminWtpSegment;
    guests: AdminWtpSegment;
    engaged_vs_casual_test: AdminZTestResult;
    willing_vs_not_willing_engaged_rate: AdminZTestResult & {
      willing_engaged_pct: number;
      not_willing_engaged_pct: number;
    };
    spearman_engagement_vs_wtp: { n: number; rho: number; p_value: number };
  };
  member_vs_guest_retention: {
    member: { n: number; returning: number; rate_pct: number; ci_95: [number, number] };
    guest: { n: number; returning: number; rate_pct: number; ci_95: [number, number] };
    relative_risk: number;
    rr_ci_95: [number, number];
    p_value: number;
    significant_95: boolean;
  };
  usage_distribution: {
    total_users: number;
    users_with_saved_games: number;
    mean_games_per_user: number;
    variance_games: number;
    dispersion_index: number;
    process_regime: string;
    gini_coefficient: number;
    top_10pct_share_pct: number;
    top_20pct_share_pct: number;
  };
  load_forecast: {
    dau_next_day: { observed_days: number; expected_next_day: number; ci_low: number; ci_high: number };
    predicts_next_day: { observed_days: number; expected_next_day: number; ci_low: number; ci_high: number } | null;
  };
  ai_trust: {
    total_logged_picks: number;
    top1_count: number;
    top2_5_count: number;
    top6_10_count: number;
    offmeta_count: number;
    top1_pct: number;
    top5_pct: number;
    top5_wilson_ci_95: [number, number];
    top5_bayes_posterior_pct: number;
    top10_pct: number;
    random_top5_baseline_pct: number;
    binomial_z_vs_random: number;
    p_value: number;
  };
  latency: {
    total_requests: number;
    mean_ms: number;
    p50_ms: number;
    p95_ms: number;
    buckets: { lt_25ms: number; ms_25_100: number; ms_100_500: number; gt_500ms: number };
  };
  guest_vs_member_predicts: {
    member: number;
    guest: number;
    total: number;
    member_share_pct: number;
    guest_share_pct: number;
  };
  feature_usage: {
    draft_started?: number;
    draft_completed_18: number;
    practice_started?: number;
    practice_completed_18: number;
    devices: { mobile: number; desktop: number };
    tabs?: {
      practice: number;
      rank?: number;
      room?: number;
      tier?: number;
      analytics: number;
      plans: number;
      profile: number;
    };
    funnel?: { auth_skip_guest: number };
    leagues: Record<string, number>;
    practice_modes: Record<string, number>;
    tools: {
      timer_start: number;
      pick_lane: number;
      replace_hero: number;
      practice_hints_off: number;
      scouting_pdf?: number;
      scouting_report?: number;
      opponent_prep?: number;
      hero_pools?: number;
      global_ban?: number;
      practice_history?: number;
      practice_review?: number;
      game_plan?: number;
      replay_open?: number;
      replay_review_ai?: number;
      room_created?: number;
      room_game_completed?: number;
      room_ai_predict?: number;
      predict_ranked?: number;
      tier_custom?: number;
      meta_explorer?: number;
      tier_list_save?: number;
      history_export?: number;
      history_import?: number;
      appearance_save?: number;
      game_plan_vote_up?: number;
      game_plan_vote_down?: number;
      draft_save_limit_blocked?: number;
      plans_cta_shown?: number;
      plans_cta_clicked?: number;
      rank_upgrade_toast_shown?: number;
      rank_upgrade_cta_clicked?: number;
      rank_engaged?: number;
      rank_inspect_opened?: number;
      rank_results_failed?: number;
      feat_share_card?: number;
      feat_share_scrim_card?: number;
      ui_error_boundary?: number;
      client_runtime_error?: number;
    };
  };
  behavioral_signals?: BehavioralSignalItem[];
  experiment_guardrails?: {
    member_vs_guest_retention: GuardrailPowerSummary;
    wtp_engaged_vs_casual: GuardrailPowerSummary;
    latency_sla: { target_p95_ms: number; observed_p95_ms: number; status: string };
  };
  user_btyd_scores?: Record<string, UserBtydScore>;
}
