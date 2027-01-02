export interface LeagueInfo {
  code: string;
  name: string;
  zh_name: string;
  short_zh: string;
  country?: string;
  flag: string;
  tier?: string;
}

export interface SeasonInfo {
  code: string;
  label: string;
}

export interface MetaResponse {
  leagues: LeagueInfo[];
  seasons: SeasonInfo[];
  default_leagues: string[];
  default_seasons: string[];
  team_zh_map?: Record<string, string>;
}

export interface LeagueCoverage extends LeagueInfo {
  league_code: string;
  matches: number;
  seasons: number;
  first_date: string;
  last_date: string;
  has_1x2: number;
  has_ou25: number;
  has_ah: number;
  has_btts: number;
}

export interface OverviewResponse {
  total_matches: number;
  leagues: LeagueCoverage[];
  seasons_available: string[];
  coverage_matrix: Record<string, Record<string, number>>;
  recent_syncs: {
    synced_at: string;
    league_code: string;
    season: string;
    rows_imported: number;
    status: string;
    message: string;
  }[];
}

export interface MarketEvaluation {
  market: string;
  selection: string;
  selection_label: string;
  line: number | null;
  model_prob: number;
  fair_odds: number;
  bookie_odds: number | null;
  implied_prob: number | null;
  market_fair_prob: number | null;
  edge_pct: number | null;
  ev_pct: number | null;
  kelly_pct: number;
  recommended_stake: number;
  grade: string;
  ah_breakdown?: {
    line: number;
    p_win: number;
    p_half_win: number;
    p_push: number;
    p_half_loss: number;
    p_loss: number;
    effective_prob: number;
    fair_odds: number;
  };
}

export interface TeamSplitStats {
  played: number;
  wins: number;
  draws: number;
  losses: number;
  gf: number;
  ga: number;
  ppg: number;
  gf_pg: number;
  ga_pg: number;
  over25_pct: number;
  btts_pct: number;
  clean_sheet_pct: number;
  ah_cover_pct: number | null;
  shots_pg: number | null;
  sot_pg: number | null;
  form: string;
}

export interface MatchPredictResponse {
  league: LeagueInfo;
  home_team: string;
  away_team: string;
  model_meta: {
    matches_trained: number;
    latest_match_date: string;
    dc_weight: number;
    elo_weight: number;
    rho: number;
    home_advantage_gamma: number;
  };
  expected_goals: { home: number; away: number; total: number };
  blended_1x2: {
    home: number;
    draw: number;
    away: number;
    fair_home: number;
    fair_draw: number;
    fair_away: number;
  };
  dc_1x2: { home: number; draw: number; away: number };
  elo_1x2: { home: number; draw: number; away: number };
  over_under_all: Record<
    string,
    { over: number; under: number; fair_over: number; fair_under: number }
  >;
  btts: { yes: number; no: number; fair_yes: number; fair_no: number };
  selected_ah_line: number;
  asian_handicap_table: Record<
    string,
    {
      home: {
        line: number;
        p_win: number;
        p_half_win: number;
        p_push: number;
        p_half_loss: number;
        p_loss: number;
        effective_prob: number;
        fair_odds: number;
      };
      away: {
        line: number;
        p_win: number;
        p_half_win: number;
        p_push: number;
        p_half_loss: number;
        p_loss: number;
        effective_prob: number;
        fair_odds: number;
      };
    }
  >;
  overrounds: {
    '1x2': number | null;
    ou25: number | null;
    ah: number | null;
    btts: number | null;
  };
  market_evaluations: MarketEvaluation[];
  recommendations: MarketEvaluation[];
  top_scorelines: { home: number; away: number; score: string; prob: number }[];
  scoreline_heatmap: number[][];
  team_comparison: {
    home: {
      team: string;
      elo: number;
      strength: { attack_index: number; defense_index: number; net_strength: number };
      recent_10: TeamSplitStats;
      home_split: TeamSplitStats;
    };
    away: {
      team: string;
      elo: number;
      strength: { attack_index: number; defense_index: number; net_strength: number };
      recent_10: TeamSplitStats;
      away_split: TeamSplitStats;
    };
    elo_diff_with_home_adv: number;
  };
  h2h: {
    total_meetings: number;
    home_team_wins: number;
    draws: number;
    away_team_wins: number;
    avg_goals: number;
    over25_pct: number;
    btts_pct: number;
    recent_matches: {
      date: string;
      season: string;
      home_team: string;
      away_team: string;
      score: string;
      ftr: string;
    }[];
  };
}

export interface BacktestGroupRow {
  bets: number;
  wins: number;
  half_wins: number;
  pushes: number;
  half_losses: number;
  losses: number;
  win_rate_pct: number;
  total_staked: number;
  net_profit: number;
  roi_pct: number;
  avg_odds: number;
  avg_ev_pct: number;
}

export interface BacktestResponse {
  config: Record<string, unknown>;
  summary: BacktestGroupRow & {
    initial_bankroll: number;
    final_bankroll: number;
    bankroll_return_pct: number;
    max_drawdown_pct: number;
    max_drawdown_amount: number;
    sharpe_ratio: number;
    profit_factor: number;
    longest_win_streak: number;
    longest_loss_streak: number;
    matches_evaluated: number;
    model_brier: number | null;
    bookie_brier: number | null;
    model_logloss: number | null;
    bookie_logloss: number | null;
    elapsed_seconds: number;
  };
  notes: string[];
  equity_curve: {
    bet_num: number;
    date: string;
    bankroll: number;
    cum_profit: number;
    drawdown_pct: number;
  }[];
  by_league: (BacktestGroupRow & { league_code: string; league_name: string; flag: string })[];
  by_season: (BacktestGroupRow & { season: string; label: string })[];
  by_market: (BacktestGroupRow & { market: string; label: string })[];
  by_submarket: (BacktestGroupRow & { submarket: string; label: string })[];
  by_odds_band: (BacktestGroupRow & { band: string })[];
  by_ev_band: (BacktestGroupRow & { band: string })[];
  bet_ledger: {
    bet_num: number;
    match_date: string;
    league_code: string;
    league_name: string;
    season_label: string;
    home_team: string;
    away_team: string;
    score: string;
    market: string;
    selection_label: string;
    model_prob: number;
    fair_odds: number;
    odds: number;
    ev_pct: number;
    stake: number;
    outcome: string;
    pnl: number;
    bankroll_after: number;
  }[];
  total_ledger_count: number;
}

export interface LeagueStandingRow {
  pos: number;
  team: string;
  played: number;
  wins: number;
  losses: number;
  gf: number;
  ga: number;
  gd: number;
  pts: number;
  home_win_pct: number;
  away_win_pct: number;
  ah_cover_pct: number | null;
  attack_index: number;
  defense_index: number;
  elo: number;
  recent_form: string;
}

export interface LeagueTrendsResponse {
  league: LeagueInfo;
  latest_season_label?: string;
  total_matches: number;
  date_range?: { start: string; end: string };
  seasons: {
    season: string;
    label: string;
    matches: number;
    home_win_pct: number;
    draw_pct: number;
    away_win_pct: number;
    avg_goals: number;
    over25_pct: number;
    btts_pct: number;
    fav_win_pct: number | null;
    avg_overround_pct: number | null;
  }[];
  standings?: LeagueStandingRow[];
  elo_rankings: {
    rank: number;
    team: string;
    rating: number;
    matches: number;
    recent_delta_5: number;
    attack_index: number;
    defense_index: number;
    recent_form: string;
  }[];
}

export interface TeamProfileResponse {
  league: LeagueInfo;
  team: string;
  current_elo: number;
  strength: { attack_index: number; defense_index: number; net_strength: number };
  overall: TeamSplitStats;
  home: TeamSplitStats;
  away: TeamSplitStats;
  last_10: TeamSplitStats;
  season_breakdown: (TeamSplitStats & { season: string; label: string })[];
  elo_history: {
    date: string;
    season: string;
    rating: number;
    delta: number;
    opponent: string;
    venue: string;
    score: string;
  }[];
  recent_matches: {
    date: string;
    season: string;
    venue: string;
    opponent: string;
    score: string;
    result: string;
    over25: boolean;
    btts: boolean;
    ah_line: number | null;
    ah_result: string | null;
  }[];
  hkjc_history?: {
    date: string;
    league: string;
    side: string;
    opponent: string;
    line: string;
    odds: number;
    opp_line: string;
    opp_odds: number;
    won: boolean;
    code: string | null;
  }[];
}

export interface SavedBet {
  id: number;
  created_at: string;
  match_date: string;
  league_code: string;
  home_team: string;
  away_team: string;
  market: string;
  selection: string;
  line: number | null;
  odds: number;
  model_prob: number | null;
  ev_pct: number | null;
  stake: number;
  status: string;
  pnl: number;
  notes: string | null;
}

export interface HkjcSnapshot {
  id: number;
  fixture_id: number;
  captured_at: string;
  stage: string;
  had_h: number | null;
  had_d: number | null;
  had_a: number | null;
  hdc_line: number | null;
  hdc_h: number | null;
  hdc_a: number | null;
  hil_line: number | null;
  hil_over: number | null;
  hil_under: number | null;
  btts_y: number | null;
  btts_n: number | null;
  note: string | null;
}

export interface HkjcVaultFixture {
  id: number;
  match_code: string | null;
  league_code: string;
  league_name: string;
  flag: string;
  season: string;
  match_date: string;
  kickoff_time: string | null;
  home_team: string;
  away_team: string;
  status: string;
  fthg: number | null;
  ftag: number | null;
  synced_to_matches: number;
  snapshot_count: number;
  opening: HkjcSnapshot | null;
  latest: HkjcSnapshot | null;
  hdc_line_delta: number | null;
  hdc_h_delta: number | null;
  hdc_a_delta: number | null;
  hdc_overround_pct: number | null;
  had_overround_pct: number | null;
  steam_signal: string | null;
  model_hdc_best: {
    side: string;
    label: string;
    odds: number;
    fair_odds: number;
    ev_pct: number;
  } | null;
  snapshots: HkjcSnapshot[];
}

export interface HkjcVaultResponse {
  summary: {
    total_fixtures: number;
    total_snapshots: number;
    upcoming: number;
    finished: number;
    synced_to_backtest_db: number;
  };
  fixtures: HkjcVaultFixture[];
}

export interface PatternMatchRef {
  id?: number;
  result?: 'HOME_WIN' | 'AWAY_WIN';
  date: string;
  league: string;
  side: string;
  team: string;
  opponent: string;
  opp_odds?: string;
  zheng_fan: string | null;
}

export interface PatternOddsEntry {
  line: string;
  odds: number;
  odds_str: string;
  pass_count: number;
  fail_count: number;
  push_count: number;
  total_count: number;
  pass_rate_pct: number;
  roi_pct: number;
  p_value: number | null;
  significant: boolean;
  pass_leagues: { league: string; count: number }[];
  fail_leagues: { league: string; count: number }[];
  push_leagues: { league: string; count: number }[];
  pass_matches: PatternMatchRef[];
  fail_matches: PatternMatchRef[];
  push_matches: PatternMatchRef[];
  zheng_pass: number;
  zheng_fail: number;
  fan_pass: number;
  fan_fail: number;
}

export interface PatternLineGroup {
  line: string;
  pass_total: number;
  fail_total: number;
  push_total: number;
  pass_rate_pct: number;
  odds_count: number;
  entries: PatternOddsEntry[];
}

export interface LeaguePolaritySignal {
  triggered: boolean;
  side: 'HOME' | 'AWAY' | null;
  side_label: string | null;
  league: string;
  league_code: 'A' | 'B';
  league_code_pct: number;
  league_samples: number;
  polarity_gap_pct: number;
  cond_win_prob_pct: number | null;
  is_dual_core: boolean;
  summary: string | null;
}

export interface AbConditionalBranch {
  exact_pair_home: number;
  exact_pair_away: number;
  exact_home_wins: number;
  exact_away_wins: number;
  same_league_home: number;
  same_league_away: number;
  unique_matches?: number;
  used_opposite_flip?: boolean;
  flip_note?: string | null;
  single_side_conflict?: boolean;
  has_pair_support?: boolean;
  ab_guard_note?: string | null;
  home_prob_pct: number;
  away_prob_pct: number;
  recommendation: 'HOME' | 'AWAY' | 'NEUTRAL';
  rec_label: string;
}

export interface Side4ColStats {
  a_pass: number;
  a_fail: number;
  a_total: number;
  a_win_pct: number | null;
  a_fail_pct: number | null;
  b_pass: number;
  b_fail: number;
  b_total: number;
  b_win_pct: number | null;
  b_fail_pct: number | null;
  ab_class: 'A_BELONG' | 'B_BELONG' | 'UNIVERSAL' | 'COLD' | 'MIXED';
  ab_class_label: string;
}

export interface LoopTierBranch {
  code: 'A' | 'B';
  tier: 'P1' | 'P2' | 'UNIVERSAL' | 'NONE';
  tier_label: string;
  side: 'HOME' | 'AWAY' | null;
  side_label: string | null;
  target_odds_tag: string | null;
  reason: string | null;
  home_4col: Side4ColStats;
  away_4col: Side4ColStats;
}

export interface LeagueCycleLastMatch {
  date: string;
  home_team: string;
  away_team: string;
  win_team: string;
  win_side: string;
  win_line: string;
  win_odds: string;
  code: 'A' | 'B';
  source: string;
  switched?: boolean;
}

export interface LeagueCycleState {
  league: string;
  current_code: 'A' | 'B';
  prev_code: 'A' | 'B' | null;
  just_switched: boolean;
  streak: number;
  total_matches: number;
  a_count: number;
  b_count: number;
  dominant_code: 'A' | 'B';
  dominant_pct: number;
  latest_date: string;
  last_match?: LeagueCycleLastMatch | null;
  recent_codes: ('A' | 'B')[];
  trail_codes_chrono?: ('A' | 'B')[];
  recent_3_code?: 'A' | 'B';
  recent_3_summary?: string;
  stay_rate_pct?: number | null;
  league_regime_tag?: string;
  is_single_glitch?: boolean;
}

export interface CycleFeedback {
  inferred_code: 'A' | 'B' | null;
  auto_save_to_db?: boolean;
  method: string;
  cycle_status: 'STAY' | 'SWITCHED' | 'INIT' | 'UNCLASSIFIED' | 'PENDING';
  league: string;
  prev_league_code: 'A' | 'B' | null;
  new_league_code: 'A' | 'B' | null;
  reason?: string | null;
  message: string;
}

export interface StrictDirView {
  home_prob_pct: number;
  away_prob_pct: number;
  win_prob_pct: number;
  recommendation: 'HOME' | 'AWAY' | 'NEUTRAL';
  rec_label: string;
  is_golden_pair: boolean;
  unique_match_count: number;
  is_sparse_sample: boolean;
  pair_ab_nature?: 'UNIVERSAL' | 'FLIP' | 'ONE_SIDE' | 'NEUTRAL';
  loop_tiers?: Record<'A' | 'B', LoopTierBranch>;
  ab_conditional?: Record<'A' | 'B', AbConditionalBranch>;
  raw_evidence?: RawEvidenceData | null;
}

export interface AiHmmView {
  home_prob_pct: number;
  away_prob_pct: number;
  win_prob_pct: number;
  recommendation: 'HOME' | 'AWAY' | 'NEUTRAL';
  rec_label: string;
  hmm_prob_a_pct: number;
  hmm_prob_b_pct: number;
  league_ab_samples: number;
  w_strict_pct: number;
  w_legacy_pct: number;
  trained_matches: number;
  is_trifecta: boolean;
  trifecta_side: 'HOME' | 'AWAY' | null;
  ai_blocked_pair: boolean;
}

export interface PendingRecordSuggestion {
  home_prob_pct: number;
  away_prob_pct: number;
  win_prob_pct: number;
  recommendation: 'HOME' | 'AWAY' | 'NEUTRAL';
  rec_label: string;
  confidence_tier: string;
  is_golden_pair: boolean;
  is_same_dir_golden?: boolean;
  is_super_golden?: boolean;
  unique_match_count: number;
  is_sparse_sample: boolean;
  pair_ab_nature?: 'UNIVERSAL' | 'FLIP' | 'ONE_SIDE' | 'NEUTRAL';
  pair_ab_nature_label?: string | null;
  loop_tiers?: Record<'A' | 'B', LoopTierBranch>;
  league_cycle_state?: LeagueCycleState | null;
  ab_conditional?: Record<'A' | 'B', AbConditionalBranch>;
  league_polarity_signal?: LeaguePolaritySignal | null;
  raw_evidence?: RawEvidenceData | null;
  strict_dir_view?: StrictDirView | null;
  ai_hmm_view?: AiHmmView | null;
}

export interface PatternRawRecord {
  id: number;
  source_image: string | null;
  match_date: string;
  kickoff_time: string | null;
  league: string;
  home_team: string;
  away_team: string;
  home_line: string;
  home_odds: number;
  away_line: string;
  away_odds: number;
  result: string;
  zheng_fan: string | null;
  same_pair_count?: number;
  suggestion?: PendingRecordSuggestion | null;
}

export interface PatternRecordCompareResponse {
  record: PatternRawRecord;
  before_only: boolean;
  compared_pool_size: number;
  home_prob_pct: number;
  away_prob_pct: number;
  recommendation: 'HOME' | 'AWAY' | 'NEUTRAL';
  rec_label: string;
  pair_ab_nature?: 'UNIVERSAL' | 'FLIP' | 'ONE_SIDE' | 'NEUTRAL';
  pair_ab_nature_label?: string | null;
  ab_conditional?: Record<'A' | 'B', AbConditionalBranch>;
  loop_tiers?: Record<'A' | 'B', LoopTierBranch>;
  league_cycle_state?: LeagueCycleState | null;
  raw_evidence?: RawEvidenceData | null;
  strict_dir_view?: StrictDirView | null;
  ai_hmm_view?: AiHmmView | null;
}

export interface PatternRecordsListResponse {
  total: number;
  filtered_total: number;
  page: number;
  page_size: number;
  total_pages: number;
  summary: {
    home_win: number;
    away_win: number;
    pending: number;
    code_a: number;
    code_b: number;
    unlabeled: number;
  };
  available_leagues: string[];
  available_league_counts: Record<string, number>;
  available_lines: string[];
  records: PatternRawRecord[];
}

export interface PredictionLogItem {
  id: number;
  created_at: string;
  record_id: number | null;
  match_date: string;
  kickoff_time: string | null;
  league: string;
  home_team: string;
  away_team: string;
  home_line: string;
  home_odds: number;
  away_line: string;
  away_odds: number;
  pred_side: 'HOME' | 'AWAY' | 'NEUTRAL';
  pred_team: string | null;
  pred_source: string;
  pred_label: string | null;
  pred_win_prob: number;
  cycle_code: 'A' | 'B' | null;
  direct_side: 'HOME' | 'AWAY' | 'NEUTRAL';
  direct_win_prob: number;
  is_golden_pair: number;
  actual_result: 'PENDING' | 'HOME_WIN' | 'AWAY_WIN';
  actual_code: 'A' | 'B' | null;
  is_hit: number | null;
  pnl: number | null;
  settled_at: string | null;
  strict_dir_side?: 'HOME' | 'AWAY' | 'NEUTRAL';
  strict_dir_tier?: string;
  strict_dir_label?: string;
  strict_dir_hit?: number | null;
  strict_dir_pnl?: number | null;
  ai_hmm_side?: 'HOME' | 'AWAY' | 'NEUTRAL';
  ai_hmm_prob?: number;
  ai_hmm_hit?: number | null;
  ai_hmm_pnl?: number | null;
  trifecta_side?: 'HOME' | 'AWAY' | 'NEUTRAL';
  trifecta_hit?: number | null;
  trifecta_pnl?: number | null;
  unified_tier?: 'S' | 'A' | 'PASS';
  unified_raw_tier?: 'S' | 'A' | 'PASS';
  unified_side?: 'HOME' | 'AWAY' | 'NEUTRAL';
  unified_hit?: number | null;
  unified_pnl?: number | null;
  unified_high_odds_filtered?: boolean;
  unified_away_fav_warn?: boolean;
}

export interface PredictionDailyRow {
  date: string;
  submitted: number;
  picked: number;
  neutral: number;
  pending: number;
  hits: number;
  misses: number;
  settled_picked: number;
  hit_rate_pct: number | null;
  pnl: number;
  roi_pct: number | null;
  items: PredictionLogItem[];
}

export interface PredictionLeagueRow {
  league: string;
  submitted: number;
  picked: number;
  pending: number;
  settled: number;
  hits: number;
  misses: number;
  hit_rate_pct: number | null;
  miss_rate_pct: number | null;
  pnl: number;
  roi_pct: number | null;
  dominant_code?: 'A' | 'B' | null;
  dominant_pct?: number | null;
  stay_rate_pct?: number | null;
  league_regime_tag?: string | null;
  a_count?: number;
  b_count?: number;
  trail_codes_chrono?: ('A' | 'B')[];
  recent_3_code?: 'A' | 'B' | null;
  recent_3_summary?: string | null;
}

export type ScoreboardViewMode =
  | 'unified'
  | 'unified_s'
  | 'unified_a'
  | 'trifecta'
  | 'ai_hmm'
  | 'strict_dir'
  | 'legacy';

export interface PredictionScoreboardResponse {
  view_mode?: ScoreboardViewMode;
  summary: {
    total_submitted: number;
    total_picked: number;
    total_neutral: number;
    pending_count: number;
    settled_picked: number;
    hits: number;
    misses: number;
    hit_rate_pct: number | null;
    total_pnl: number;
    roi_pct: number | null;
    direct_settled: number;
    direct_hits: number;
    direct_hit_rate_pct: number | null;
    direct_pnl: number;
    strict_dir_picked?: number;
    strict_dir_settled?: number;
    strict_dir_hits?: number;
    strict_dir_hit_rate_pct?: number | null;
    strict_dir_pnl?: number;
    strict_dir_roi_pct?: number | null;
    legacy_picked?: number;
    legacy_settled?: number;
    legacy_hits?: number;
    legacy_hit_rate_pct?: number | null;
    legacy_pnl?: number;
    legacy_roi_pct?: number | null;
    ai_hmm_picked?: number;
    ai_hmm_settled?: number;
    ai_hmm_hits?: number;
    ai_hmm_hit_rate_pct?: number | null;
    ai_hmm_pnl?: number;
    ai_hmm_roi_pct?: number | null;
    trifecta_picked?: number;
    trifecta_settled?: number;
    trifecta_hits?: number;
    trifecta_hit_rate_pct?: number | null;
    trifecta_pnl?: number;
    trifecta_roi_pct?: number | null;
    unified_s_picked?: number;
    unified_s_settled?: number;
    unified_s_hits?: number;
    unified_s_hit_rate_pct?: number | null;
    unified_s_pnl?: number;
    unified_s_roi_pct?: number | null;
    unified_a_picked?: number;
    unified_a_settled?: number;
    unified_a_hits?: number;
    unified_a_hit_rate_pct?: number | null;
    unified_a_pnl?: number;
    unified_a_roi_pct?: number | null;
    unified_all_picked?: number;
    unified_all_settled?: number;
    unified_all_hits?: number;
    unified_all_hit_rate_pct?: number | null;
    unified_all_pnl?: number;
    unified_all_roi_pct?: number | null;
    unified_weighted_pnl?: number;
    unified_weighted_roi_pct?: number | null;
    exclude_away_fav?: boolean;
    ai_w_strict_pct?: number;
  };
  by_source: {
    source: string;
    label: string;
    picked: number;
    settled: number;
    hits: number;
    misses: number;
    hit_rate_pct: number | null;
    pnl: number;
    roi_pct: number | null;
  }[];
  by_league: PredictionLeagueRow[];
  daily_rows: PredictionDailyRow[];
  available_leagues: string[];
}

export interface LeagueOddsEntry {
  odds: number;
  odds_str: string;
  pass_count: number;
  fail_count: number;
  push_count: number;
  total_count: number;
  pass_rate_pct: number;
  zheng_pass: number;
  zheng_fail: number;
  fan_pass: number;
  fan_fail: number;
  pass_matches: PatternMatchRef[];
  fail_matches: PatternMatchRef[];
  push_matches: PatternMatchRef[];
}

export interface LeagueSideLineGroup {
  line: string;
  pass_total: number;
  fail_total: number;
  push_total: number;
  pass_rate_pct: number;
  entries: LeagueOddsEntry[];
}

export interface LeagueBreakdown {
  league: string;
  matches: number;
  home_win: number;
  away_win: number;
  push: number;
  zheng: number;
  fan: number;
  home_lines: LeagueSideLineGroup[];
  away_lines: LeagueSideLineGroup[];
}

export interface PatternMatrixResponse {
  summary: {
    total_matches: number;
    filtered_matches: number;
    pending_count: number;
    unlabeled_count?: number;
    total_images: number;
    leagues_count: number;
    unique_line_odds: number;
  };
  available_leagues: string[];
  available_league_counts?: Record<string, number>;
  available_lines: string[];
  zheng_fan_summary: { label: string; matches: number; home_win: number; away_win: number; push: number }[];
  league_summary: { league: string; matches: number; zheng: number; fan: number; home_win: number; away_win: number; push: number }[];
  league_breakdowns: LeagueBreakdown[];
  line_groups: PatternLineGroup[];
  pending_records: PatternRawRecord[];
  unlabeled_records?: PatternRawRecord[];
  raw_records: PatternRawRecord[];
}

export interface TeamPrevOpeningMatch {
  team: string;
  prev_date: string;
  prev_league: string;
  prev_side: string;
  prev_opponent: string;
  prev_line: string;
  prev_odds: number;
  prev_opp_line: string;
  prev_opp_odds: number;
  prev_won: boolean;
  prev_code: 'A' | 'B' | null;
  line_shift: string;
  odds_diff: number;
  odds_diff_label: string;
  recent_codes: ('A' | 'B')[];
  total_prev_matches: number;
  prev_win_rate_pct: number;
  recent_history: {
    date: string;
    league: string;
    side: string;
    opponent: string;
    team_line: string;
    team_odds: number;
    won: boolean;
    code: 'A' | 'B' | null;
  }[];
}

export interface UpcomingAnalysisMatch {
  record_id: number | null;
  rank_in_batch?: number;
  match_date: string;
  kickoff_time: string | null;
  league: string;
  home_team: string;
  away_team: string;
  home_line: string;
  home_odds: number;
  away_line: string;
  away_odds: number;
  home_prob_pct: number;
  away_prob_pct: number;
  win_prob_pct: number;
  recommendation: 'HOME' | 'AWAY' | 'NEUTRAL';
  rec_label: string;
  confidence_tier: string;
  sample_strength: string;
  reasons: string[];
  direct_odds_summary?: {
    exact_pair_home: number;
    exact_pair_away: number;
    exact_pair_total: number;
    exact_pair_home_pct: number | null;
    home_exact_pass: number;
    home_exact_fail: number;
    away_exact_pass: number;
    away_exact_fail: number;
    unique_match_count?: number;
    is_sparse_sample?: boolean;
    is_golden_pair: boolean;
    is_same_dir_golden?: boolean;
    is_super_golden?: boolean;
    model_disagree: boolean;
  };
  odds_polarity?: {
    home: {
      line: string;
      odds_str: string;
      a_win: number;
      a_total: number;
      a_win_pct: number | null;
      b_win: number;
      b_total: number;
      b_win_pct: number | null;
      dominant_code: 'A' | 'B' | null;
      dominant_win_pct: number | null;
      gap_pct: number;
      label: string | null;
    };
    away: {
      line: string;
      odds_str: string;
      a_win: number;
      a_total: number;
      a_win_pct: number | null;
      b_win: number;
      b_total: number;
      b_win_pct: number | null;
      dominant_code: 'A' | 'B' | null;
      dominant_win_pct: number | null;
      gap_pct: number;
      label: string | null;
    };
    max_gap_pct: number;
    is_strong: boolean;
    summary: string | null;
  };
  ab_prediction: {
    predicted_code: 'A' | 'B';
    prob_a_pct: number;
    prob_b_pct: number;
    confidence_pct: number;
    confidence_tier: string;
    signals: string[];
    markov_stay_rate_pct: number;
  };
  ab_conditional: Record<'A' | 'B', AbConditionalBranch>;
  ab_flip_alert?: boolean;
  pair_ab_nature?: 'UNIVERSAL' | 'FLIP' | 'ONE_SIDE' | 'NEUTRAL';
  pair_ab_nature_label?: string | null;
  loop_tiers?: Record<'A' | 'B', LoopTierBranch>;
  league_cycle_state?: LeagueCycleState | null;
  home_prev_match?: TeamPrevOpeningMatch | null;
  away_prev_match?: TeamPrevOpeningMatch | null;
  league_polarity_signal?: LeaguePolaritySignal | null;
  raw_evidence?: RawEvidenceData | null;
  strict_dir_view?: StrictDirView | null;
  ai_hmm_view?: AiHmmView | null;
  pair_matches: {
    date: string;
    league: string;
    home_team: string;
    away_team: string;
    home_line: string;
    home_odds: number;
    away_line: string;
    away_odds: number;
    match_type: string;
    mapped_side_won: string;
    code?: string | null;
  }[];
  model_ref: {
    home_prob_pct: number;
    away_prob_pct: number;
    expected_goals: { home: number; away: number };
    home_elo: number;
    away_elo: number;
  } | null;
  hist_line_ref: {
    league: string;
    ah_line: string;
    total_matches: number;
    home_cover: number;
    away_cover: number;
    home_cover_pct: number;
    away_cover_pct: number;
  } | null;
}

export interface UpcomingAnalysisResponse {
  db_settled_matches: number;
  markov_stay_rate_pct?: number;
  fixtures_analyzed: number;
  saved_pending: number;
  images_processed?: number;
  results: UpcomingAnalysisMatch[];
}

export interface PatternLookupResponse {
  query: {
    line: string;
    odds: number;
    odds_str: string;
    opp_odds_str: string | null;
    league: string;
    side: string;
    code: string;
    tolerance: number;
  };
  exact: {
    line: string;
    odds: number;
    odds_str: string;
    opp_odds_str: string | null;
    pass_count: number;
    fail_count: number;
    total_count: number;
    pass_rate_pct: number;
    zheng_pass: number;
    zheng_fail: number;
    fan_pass: number;
    fan_fail: number;
    code_a_rate_pct: number | null;
    code_b_rate_pct: number | null;
    pass_leagues: { league: string; count: number }[];
    fail_leagues: { league: string; count: number }[];
    pass_matches: (PatternMatchRef & { opp_odds?: string })[];
    fail_matches: (PatternMatchRef & { opp_odds?: string })[];
  } | null;
}

export interface RawEvidencePairMatch {
  id?: number;
  date: string;
  league: string;
  home_team: string;
  away_team: string;
  home_line: string;
  home_odds: number;
  away_line: string;
  away_odds: number;
  result: 'HOME_WIN' | 'AWAY_WIN' | string;
  code?: 'A' | 'B' | string | null;
  match_type: string;
  mapped_side_won: '主' | '客' | string;
}

export interface RawEvidenceExtraMatch {
  id?: number;
  date: string;
  league: string;
  home_team: string;
  away_team: string;
  home_line: string;
  home_odds: number;
  away_line: string;
  away_odds: number;
  result: 'HOME_WIN' | 'AWAY_WIN' | string;
  code?: 'A' | 'B' | string | null;
  matched_as: '主' | '客' | string;
  matched_side_won: boolean;
}

export interface RawEvidenceData {
  unique_match_count: number;
  is_sparse_sample: boolean;
  pair_total: number;
  pair_home_wins: number;
  pair_away_wins: number;
  extra_home_total: number;
  extra_home_pass: number;
  extra_home_fail: number;
  extra_away_total: number;
  extra_away_pass: number;
  extra_away_fail: number;
  same_league_count: number;
  eff_home_weight: number;
  eff_away_weight: number;
  prior_weight: number;
  formula_summary: string;
  pair_matches: RawEvidencePairMatch[];
  extra_home_matches: RawEvidenceExtraMatch[];
  extra_away_matches: RawEvidenceExtraMatch[];
}

export interface SimPickLiveRecalc {
  home_prob_pct: number;
  away_prob_pct: number;
  win_prob_pct: number;
  recommendation: 'HOME' | 'AWAY' | 'NEUTRAL';
  rec_label: string;
  confidence_tier: string;
  is_golden_pair: boolean;
  is_same_dir_golden?: boolean;
  is_super_golden?: boolean;
  league_polarity_signal?: LeaguePolaritySignal | null;
  unique_match_count: number;
  is_sparse_sample: boolean;
}

export interface SimPick {
  id: number;
  batch_id: number;
  match_date: string;
  kickoff_time: string | null;
  league: string;
  home_team: string;
  away_team: string;
  home_line: string;
  home_odds: number;
  away_line: string;
  away_odds: number;
  predicted_code: 'A' | 'B';
  prob_a_pct: number;
  prob_b_pct: number;
  predicted_side: 'HOME' | 'AWAY' | 'NEUTRAL';
  predicted_win_prob: number;
  confidence_tier: string;
  prev_home_summary: string | null;
  prev_away_summary: string | null;
  evidence_summary: string | null;
  actual_result: 'PENDING' | 'HOME_WIN' | 'AWAY_WIN';
  actual_code: 'A' | 'B' | null;
  is_winner_hit: number | null;
  is_code_hit: number | null;
  synced_to_patterns: number;
  raw_evidence?: RawEvidenceData | null;
  live_recalc?: SimPickLiveRecalc | null;
}

export interface SimBatch {
  id: number;
  created_at: string;
  title: string;
  target_date: string;
  source_image: string | null;
  notes: string | null;
  total_picks: number;
  pending_count: number;
  verified_count: number;
  win_hits: number;
  win_hit_rate_pct: number | null;
  code_verified: number;
  code_hits: number;
  code_hit_rate_pct: number | null;
  picks: SimPick[];
}

export interface SimulatorOverviewResponse {
  summary: {
    total_batches: number;
    total_picks: number;
    pending_picks: number;
    verified_picks: number;
    win_hits: number;
    win_hit_rate_pct: number | null;
    code_verified: number;
    code_hits: number;
    code_accuracy_pct: number | null;
  };
  confidence_tiers: { tier: string; verified: number; hits: number; hit_rate_pct: number }[];
  ab_performance: Record<'A' | 'B', { verified: number; hits: number; hit_rate_pct: number }>;
  batches: SimBatch[];
}

export interface AbLeagueRow {
  name: string;
  category: string;
  total: number;
  a_count: number;
  b_count: number;
  a_share_pct: number;
  b_share_pct: number;
  dominant_code: 'A' | 'B';
  a_home_win: number;
  a_away_win: number;
  a_home_pct: number | null;
  b_home_win: number;
  b_away_win: number;
  b_home_pct: number | null;
}

export interface AbOddsBandRow {
  band: string;
  a_win: number;
  a_loss: number;
  a_total: number;
  a_win_pct: number;
  b_win: number;
  b_loss: number;
  b_total: number;
  b_win_pct: number;
}

export interface AbExactOddsRow {
  line: string;
  odds_str: string;
  total: number;
  a_win: number;
  a_loss: number;
  a_total: number;
  a_win_pct: number | null;
  b_win: number;
  b_loss: number;
  b_total: number;
  b_win_pct: number | null;
  dominant_code: 'A' | 'B';
  ab_gap_pct: number;
}

export interface AbTeamRow {
  team: string;
  league: string;
  category: string;
  total: number;
  a_count: number;
  b_count: number;
  a_share_pct: number;
  b_share_pct: number;
  dominant_code: 'A' | 'B';
  dominant_share_pct: number;
  a_win: number;
  a_loss: number;
  a_win_pct: number | null;
  b_win: number;
  b_loss: number;
  b_win_pct: number | null;
  recent_codes: ('A' | 'B')[];
}

export interface AbDeepBreakdownResponse {
  total_labeled_matches: number;
  by_category: AbLeagueRow[];
  by_league: AbLeagueRow[];
  by_odds_band: AbOddsBandRow[];
  by_exact_odds: AbExactOddsRow[];
  by_team: AbTeamRow[];
}

export interface GoldenPairMatchRow {
  id: number;
  date: string;
  league: string;
  home_team: string;
  away_team: string;
  home_line: string;
  home_odds: string;
  away_line: string;
  away_odds: string;
  result: 'HOME_WIN' | 'AWAY_WIN';
  zheng_fan: 'A' | 'B' | null;
  win_side_won: boolean;
}

export interface GoldenPairEntry {
  pair_id: string;
  win_line: string;
  win_odds_str: string;
  lose_line: string;
  lose_odds_str: string;
  win_count: number;
  lose_count: number;
  total: number;
  win_pct: number;
  is_golden: boolean;
  ab_nature?: 'UNIVERSAL' | 'FLIP' | 'ONE_SIDE' | 'NEUTRAL';
  as_home_wins?: number;
  as_home_total?: number;
  as_home_pct?: number | null;
  as_away_wins?: number;
  as_away_total?: number;
  as_away_pct?: number | null;
  win_side_a_wins: number;
  win_side_b_wins: number;
  lose_side_a_wins: number;
  lose_side_b_wins: number;
  win_side_code: 'A' | 'B' | null;
  lose_side_code: 'A' | 'B' | null;
  a_pref: string | null;
  b_pref: string | null;
  a_total: number;
  b_total: number;
  top_leagues: { league: string; count: number }[];
  matches: GoldenPairMatchRow[];
}

export interface SidePolarityEntry {
  line: string;
  odds_str: string;
  pass_count: number;
  fail_count: number;
  total: number;
  pass_pct: number;
  a_pass: number;
  a_total: number;
  a_win_pct: number | null;
  b_pass: number;
  b_total: number;
  b_win_pct: number | null;
  ab_gap_pct: number;
  pass_code: 'A' | 'B' | null;
}

export interface AbPassDictMatchRow {
  id: number;
  date: string;
  league: string;
  home_team: string;
  away_team: string;
  home_line: string;
  home_odds: string;
  away_line: string;
  away_odds: string;
  result: 'HOME_WIN' | 'AWAY_WIN';
  zheng_fan: 'A' | 'B';
}

export interface AbPassDictEntry {
  key: string;
  line: string;
  odds_str: string;
  a_pass: number;
  a_fail?: number;
  b_pass: number;
  b_fail?: number;
  ab_pass_total: number;
  ab_total?: number;
  a_pass_share_pct: number;
  b_pass_share_pct: number;
  a_total: number;
  a_win_pct: number | null;
  a_fail_pct?: number | null;
  b_total: number;
  b_win_pct: number | null;
  b_fail_pct?: number | null;
  ab_gap_pct: number;
  ab_class?: 'A_BELONG' | 'B_BELONG' | 'UNIVERSAL' | 'COLD' | 'MIXED';
  ab_class_label?: string;
  dict_side: 'A' | 'B' | 'MIXED';
  is_strong: boolean;
  is_universal_side?: boolean;
  self_action?: string | null;
  opp_action?: string | null;
  win_matches: AbPassDictMatchRow[];
}

export interface AbFlipPairRow {
  pair_id: string;
  side1: string;
  side2: string;
  total: number;
  a_buy: string;
  a_stat: string;
  a_pct: number;
  b_buy: string;
  b_stat: string;
  b_pct: number;
  matches: GoldenPairMatchRow[];
}

export interface LeagueRegimeRow {
  league: string;
  a_count: number;
  b_count: number;
  total: number;
  dominant_code: 'A' | 'B';
  dominant_pct: number;
  latest_code: 'A' | 'B';
  prev_code?: 'A' | 'B' | null;
  just_switched?: boolean;
  streak?: number;
  latest_date: string;
  last_match?: LeagueCycleLastMatch | null;
  recent_codes: ('A' | 'B')[];
  trail_codes_chrono?: ('A' | 'B')[];
  recent_3_code?: 'A' | 'B';
  recent_3_summary?: string;
  stay_rate_pct?: number | null;
  league_regime_tag?: string;
  is_single_glitch?: boolean;
}

export interface GoldenPairsResponse {
  total_decided_matches: number;
  total_ab_labeled?: number;
  total_unique_pairs: number;
  golden_pairs_count: number;
  strong_a_dict_count?: number;
  strong_b_dict_count?: number;
  available_leagues: string[];
  pairs: GoldenPairEntry[];
  ab_flip_pairs?: AbFlipPairRow[];
  side_polarity: SidePolarityEntry[];
  ab_pass_dictionary?: AbPassDictEntry[];
  league_recent_regime?: LeagueRegimeRow[];
}

export interface HistoricalValidationResponse {
  error?: string;
  total_db_matches: number;
  warmup_matches: number;
  total_evaluated: number;
  overall_win_hit_rate_pct: number;
  overall_win_hits: number;
  high_conf_matches: number;
  high_conf_hits: number;
  high_conf_hit_rate_pct: number;
  exact_pair_matches: number;
  exact_pair_hits: number;
  exact_pair_hit_rate_pct: number;
  ab_evaluated: number;
  ab_hits: number;
  ab_accuracy_pct: number;
  ab_high_conf_matches: number;
  ab_high_conf_hits: number;
  ab_high_conf_accuracy_pct: number;
  pred_a_matches: number;
  pred_a_hit_rate_pct: number;
  pred_b_matches: number;
  pred_b_hit_rate_pct: number;
  markov_stay_rate_pct: number;
  markov_aa_pct: number;
  markov_bb_pct: number;
  markov_samples: number;
}

export interface LiveBetAhStatus {
  code: 'WIN' | 'HALF_WIN' | 'PUSH' | 'HALF_LOSS' | 'LOSS' | 'PRE' | 'UNMATCHED';
  color: 'green' | 'yellow' | 'red' | 'slate';
  label: string;
  detail: string;
}

export interface LiveBetViewRate {
  home_prob_pct: number;
  away_prob_pct: number;
  bet_prob_pct: number;
  rec_side: 'HOME' | 'AWAY' | 'NEUTRAL';
  rec_prob_pct: number;
  aligned: boolean | null;
  tier: string;
  hmm_prob_a_pct?: number;
  hmm_prob_b_pct?: number;
  w_strict_pct?: number;
}

export interface LiveBetSystemRates {
  cycle_code: 'A' | 'B' | null;
  current_league_code?: 'A' | 'B' | null;
  league_switched?: boolean;
  frozen?: boolean;
  odds_source: 'db_exact' | 'betslip_single';
  is_trifecta?: boolean;
  trifecta_aligned?: boolean;
  strict_dir: LiveBetViewRate;
  legacy: LiveBetViewRate;
  ai_hmm?: LiveBetViewRate | null;
}

export interface LiveBetLeg {
  id: number;
  ticket_id: number;
  match_code: string | null;
  league: string;
  home_team: string;
  away_team: string;
  bet_side: 'HOME' | 'AWAY';
  bet_line: string;
  bet_odds: number;
  kickoff_hk?: string | null;
  sort_order: number;
  system_rates?: LiveBetSystemRates | null;
  live: {
    matched: boolean;
    state: 'LIVE' | 'FT' | 'PRE' | 'UNMATCHED';
    clock: string | null;
    kickoff_hk: string | null;
    kickoff_sort_key?: string | null;
    home_goals: number | null;
    away_goals: number | null;
    espn_home: string | null;
    espn_away: string | null;
    ah_status: LiveBetAhStatus;
  };
}

export type LiveBetOwner = 'Leo' | 'Hints';

export interface LiveBetTicket {
  id: number;
  created_at: string;
  owner: LiveBetOwner;
  title: string;
  bet_type: string | null;
  source_image: string | null;
  earliest_kickoff_sort_key?: string | null;
  legs: LiveBetLeg[];
  summary: {
    total: number;
    win: number;
    half_or_push: number;
    loss: number;
    pre: number;
    unmatched: number;
    live_in_play: number;
    finished: number;
  };
}

export interface LiveBetsResponse {
  fetched_at: string;
  owner_counts?: {
    Leo: number;
    Hints: number;
    ALL: number;
  };
  tickets: LiveBetTicket[];
}

export interface PatternDuplicateRecordItem {
  id: number;
  match_date: string;
  kickoff_time: string | null;
  league: string;
  home_team: string;
  away_team: string;
  home_line: string;
  home_odds: number;
  away_line: string;
  away_odds: number;
  result: string;
  zheng_fan: string | null;
  source_image: string | null;
}

export interface PatternDuplicateGroup {
  reasons: string[];
  reason_labels: string[];
  keep: PatternDuplicateRecordItem;
  merged_preview: {
    match_date: string;
    kickoff_time: string | null;
    league: string;
    home_team: string;
    away_team: string;
    zheng_fan: string | null;
    source_image: string | null;
  };
  drops: PatternDuplicateRecordItem[];
}

export interface PatternDuplicatesAuditResponse {
  total_records: number;
  total_logs: number;
  record_duplicate_groups: number;
  extra_records: number;
  pending_extra_records: number;
  log_duplicate_groups: number;
  orphan_logs: number;
  extra_logs: number;
  ghost_pending_logs?: Array<{
    id: number;
    match_date: string;
    kickoff_time: string | null;
    league: string;
    home_team: string;
    away_team: string;
    home_line: string;
    reason: string;
  }>;
  desync_settled_logs?: Array<{
    id: number;
    record_id: number;
    match_date: string;
    home_team: string;
    away_team: string;
    actual_result: string;
  }>;
  stale_record_id_logs?: number;
  total_cleanable: number;
  record_groups: PatternDuplicateGroup[];
  log_groups: Array<{
    reasons: string[];
    reason_labels: string[];
    keep_id: number;
    drop_ids: number[];
    match_date: string;
    home_team: string;
    away_team: string;
  }>;
}

export interface PatternDuplicatesCleanupResponse {
  record_groups_merged: number;
  records_removed: number;
  logs_relinked: number;
  logs_removed: number;
  orphan_logs_removed: number;
  logs_synced_settled?: number;
  total_removed: number;
}

export interface Parlay5Candidate {
  id: number;
  match_date: string;
  kickoff_time: string | null;
  has_kickoff_time: boolean;
  kickoff_sort_key: string;
  kickoff_epoch_ms: number | null;
  minutes_to_kickoff: number | null;
  league: string;
  home_team: string;
  away_team: string;
  home_line: string;
  home_odds: number;
  away_line: string;
  away_odds: number;
  pick_side: 'HOME' | 'AWAY' | 'NEUTRAL';
  pick_team: string | null;
  pick_line: string;
  pick_odds: number;
  is_quarter_ball: boolean;
  is_away_fav?: boolean;
  unified_tier?: 'S' | 'A' | 'PASS';
  tier_code: 'TRIFECTA' | 'AI_STRONG' | 'BOTH_AGREE' | 'DISAGREE' | 'WEAK';
  tier_label: string;
  reject_reason: string | null;
  is_trifecta: boolean;
  both_agree: boolean;
  disagree: boolean;
  cycle_code: 'A' | 'B' | null;
  league_streak: number;
  league_stay_rate_pct: number;
  just_switched: boolean;
  hmm_conf_pct: number;
  new_rec: string;
  new_prob_pct: number;
  new_pair_samples: number;
  old_rec: string;
  old_prob_pct: number;
  ai_rec: string;
  ai_prob_pct: number;
  calibrated_win_prob_pct: number;
  implied_fair_prob_pct: number;
  quality_score: number;
}

export interface Parlay5Response {
  generated_at_hk: string;
  total_pending_in_db: number;
  started_excluded_count: number;
  upcoming_total: number;
  trifecta_count: number;
  ai_eligible_count: number;
  agree_eligible_count: number;
  disagree_count: number;
  candidates: Parlay5Candidate[];
}

export interface SuspectedZhTypoItem {
  kind: 'TEAM' | 'LEAGUE';
  team_name: string;
  count: number;
  suggested_fix: string | null;
  confidence: 'HIGH' | 'MEDIUM';
  reasons: string[];
  sample_match: {
    match_date?: string;
    league?: string;
    home_team?: string;
    away_team?: string;
    result?: string;
  };
}

export interface AutoHealthCheckResponse {
  ok: boolean;
  ran_now: boolean;
  auto_cleaned_now: boolean;
  auto_fixed_count: number;
  cleanup_summary: PatternDuplicatesCleanupResponse | null;
  remaining_cleanable: number;
  total_records: number;
  total_logs: number;
  suspected_zh_typos: SuspectedZhTypoItem[];
  suspected_zh_count: number;
  learned_aliases_count: number;
  last_run_hk: string;
  last_trigger: string;
  schedule_note: string;
}
