import type {
  AbDeepBreakdownResponse,
  BacktestResponse,
  GoldenPairsResponse,
  HistoricalValidationResponse,
  HkjcVaultResponse,
  LeagueTrendsResponse,
  MatchPredictResponse,
  MetaResponse,
  OverviewResponse,
  PatternLookupResponse,
  Parlay5Response,
  PatternDuplicatesAuditResponse,
  PatternDuplicatesCleanupResponse,
  PatternMatrixResponse,
  PatternRawRecord,
  PatternRecordCompareResponse,
  PatternRecordsListResponse,
  PredictionScoreboardResponse,
  SavedBet,
  SimulatorOverviewResponse,
  TeamProfileResponse,
  UpcomingAnalysisResponse,
} from './types';

const API_BASE = '/api';
const TOKEN_KEY = 'pq_auth_token';

export function getStoredToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    // ignore storage errors
  }
}

async function request<T>(
  path: string,
  options?: RequestInit,
  extra?: { retryOnGatewayTimeout?: boolean }
): Promise<T> {
  const token = getStoredToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...((options?.headers as Record<string, string>) || {}),
  };

  const method = (options?.method || 'GET').toUpperCase();
  const canRetry = method === 'GET' || Boolean(extra?.retryOnGatewayTimeout);
  const maxAttempts = canRetry ? 2 : 1;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let res: Response;
    try {
      res = await fetch(`${API_BASE}${path}`, {
        credentials: 'include',
        ...options,
        headers,
      });
    } catch (netErr) {
      if (attempt < maxAttempts) {
        await new Promise((r) => window.setTimeout(r, 1500));
        continue;
      }
      throw netErr;
    }

    if (res.ok) {
      return res.json();
    }

    // Auto-retry idempotent requests once on transient Vercel/Neon cold-start 502/503/504
    if (attempt < maxAttempts && (res.status === 502 || res.status === 503 || res.status === 504)) {
      await new Promise((r) => window.setTimeout(r, 1500));
      continue;
    }

    let msg =
      res.status === 504
        ? '雲端資料庫喚醒逾時（HTTP 504），請再按一次即可正常連線'
        : `HTTP ${res.status}`;
    try {
      const err = await res.json();
      msg = err.detail || msg;
    } catch {
      // ignore
    }
    const errObj = new Error(msg) as Error & { status?: number };
    errObj.status = res.status;
    throw errObj;
  }

  throw new Error('連線逾時，請稍後再試');
}

export const api = {
  getHealth: () =>
    request<{
      status: string;
      service: string;
      auth_enabled: boolean;
      db_engine: string;
      has_gemini_key: boolean;
      has_local_ocr: boolean;
    }>('/health'),
  authStatus: () =>
    request<{ auth_enabled: boolean; authenticated: boolean; username: string | null }>(
      '/auth/status'
    ),
  login: async (username: string, password: string) => {
    const res = await request<{ authenticated: boolean; username: string; token: string }>(
      '/auth/login',
      {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      }
    );
    if (res.token) setStoredToken(res.token);
    return res;
  },
  logout: async () => {
    setStoredToken(null);
    return request<{ ok: boolean }>('/auth/logout', { method: 'POST' });
  },
  getMeta: () => request<MetaResponse>('/meta'),
  getOverview: () => request<OverviewResponse>('/overview'),
  syncData: (leagues?: string[], seasons?: string[], recentDays?: number) =>
    request<{
      total_rows_processed: number;
      files_ok: number;
      files_error: number;
      files_total: number;
      details: { league: string; season: string; status: string; rows: number; message: string }[];
    }>('/data/sync', {
      method: 'POST',
      body: JSON.stringify({
        leagues,
        seasons,
        recent_days: recentDays ?? null,
      }),
    }),
  uploadCsv: async (file: File, leagueCode: string, season: string) => {
    const fd = new FormData();
    fd.append('file', file);
    fd.append('league_code', leagueCode);
    fd.append('season', season);
    const token = getStoredToken();
    const res = await fetch(`${API_BASE}/data/upload-csv`, {
      method: 'POST',
      credentials: 'include',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      body: fd,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || `HTTP ${res.status}`);
    }
    return res.json() as Promise<{ league: string; season: string; rows_imported: number }>;
  },
  getLeagueTeams: (leagueCode: string) =>
    request<{
      league_code: string;
      latest_season: string | null;
      latest_season_label: string | null;
      active_teams: string[];
      all_teams: string[];
    }>(`/leagues/${leagueCode}/teams`),
  getLeagueTrends: (leagueCode: string) =>
    request<LeagueTrendsResponse>(`/leagues/${leagueCode}/trends`),
  getLeagueRecentMatches: (leagueCode: string, limit = 25) =>
    request<{
      league_code: string;
      matches: {
        match_date: string;
        season_label: string;
        home_team: string;
        away_team: string;
        fthg: number;
        ftag: number;
        ftr: string;
        avgh: number | null;
        avgd: number | null;
        avga: number | null;
        avg_over25: number | null;
        avg_under25: number | null;
        ah_line: number | null;
        avg_ahh: number | null;
        avg_aha: number | null;
      }[];
    }>(`/leagues/${leagueCode}/recent-matches?limit=${limit}`),
  getTeamProfile: (leagueCode: string, teamName: string) =>
    request<TeamProfileResponse>(
      `/teams/${leagueCode}/${encodeURIComponent(teamName)}/profile`
    ),
  predictMatch: (payload: Record<string, unknown>) =>
    request<MatchPredictResponse>('/predict/match', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  runBacktest: (payload: Record<string, unknown>) =>
    request<BacktestResponse>('/backtest/run', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getBets: () =>
    request<{
      bets: SavedBet[];
      summary: {
        total_bets: number;
        pending: number;
        settled: number;
        win_rate_pct: number;
        total_staked: number;
        net_pnl: number;
        roi_pct: number;
      };
    }>('/bets'),
  createBet: (payload: Record<string, unknown>) =>
    request<SavedBet>('/bets', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateBetStatus: (id: number, status: string) =>
    request<SavedBet>(`/bets/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }),
  deleteBet: (id: number) =>
    request<{ deleted: number }>(`/bets/${id}`, {
      method: 'DELETE',
    }),
  getHkjcVault: (status = 'ALL', leagueCode = 'ALL') =>
    request<HkjcVaultResponse>(`/hkjc/vault?status=${status}&league_code=${leagueCode}`),
  addHkjcSnapshot: (payload: Record<string, unknown>) =>
    request<{ fixture_id: number; snapshot_id: number; stage: string }>('/hkjc/snapshots', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  settleHkjcFixture: (fixtureId: number, fthg: number, ftag: number, syncToMatches = true) =>
    request<{ fixture_id: number; status: string; score: string; synced_to_matches: boolean }>(
      `/hkjc/fixtures/${fixtureId}/settle`,
      {
        method: 'PATCH',
        body: JSON.stringify({ fthg, ftag, sync_to_matches: syncToMatches }),
      }
    ),
  deleteHkjcFixture: (fixtureId: number) =>
    request<{ deleted: number }>(`/hkjc/fixtures/${fixtureId}`, {
      method: 'DELETE',
    }),
  getPatternMatrix: (params: {
    league?: string;
    zheng_fan?: string;
    line?: string;
    side?: string;
    min_count?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params.league && params.league !== 'ALL') qs.set('league', params.league);
    if (params.zheng_fan && params.zheng_fan !== 'ALL') qs.set('zheng_fan', params.zheng_fan);
    if (params.line && params.line !== 'ALL') qs.set('line', params.line);
    if (params.side && params.side !== 'ALL') qs.set('side', params.side);
    if (params.min_count && params.min_count > 1) qs.set('min_count', String(params.min_count));
    return request<PatternMatrixResponse>(`/patterns/matrix?${qs.toString()}`);
  },
  getAbBreakdown: () => request<AbDeepBreakdownResponse>('/patterns/ab-breakdown'),
  getGoldenPairs: (league?: string) => {
    const qs = new URLSearchParams();
    if (league && league !== 'ALL') qs.set('league', league);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<GoldenPairsResponse>(`/patterns/golden-pairs${suffix}`);
  },
  lookupPattern: (
    line: string,
    odds: number,
    opts?: { league?: string; side?: string; code?: string; oppOdds?: number | null }
  ) => {
    const qs = new URLSearchParams({ line, odds: String(odds) });
    if (opts?.league && opts.league !== 'ALL') qs.set('league', opts.league);
    if (opts?.side && opts.side !== 'ALL') qs.set('side', opts.side);
    if (opts?.code && opts.code !== 'ALL') qs.set('code', opts.code);
    if (opts?.oppOdds && opts.oppOdds > 1.0) qs.set('opp_odds', String(opts.oppOdds));
    return request<PatternLookupResponse>(`/patterns/lookup?${qs.toString()}`);
  },
  uploadPatternScreenshot: async (file: File, geminiApiKey?: string) => {
    const fd = new FormData();
    fd.append('file', file);
    if (geminiApiKey && geminiApiKey.trim()) {
      fd.append('gemini_api_key', geminiApiKey.trim());
    }
    const token = getStoredToken();
    const res = await fetch(`${API_BASE}/patterns/upload-screenshot`, {
      method: 'POST',
      credentials: 'include',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      body: fd,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || `HTTP ${res.status}`);
    }
    return res.json() as Promise<{
      filename: string;
      matches_extracted: number;
      inserted: number;
      updated: number;
      skipped: number;
    }>;
  },
  seedSamplePatterns: () =>
    request<{ inserted: number; updated: number; skipped: number }>('/patterns/seed-sample', {
      method: 'POST',
    }),
  cleanChinesePatterns: () =>
    request<{ fixed: number; deleted: number; merged: number }>('/patterns/clean-chinese', {
      method: 'POST',
    }),
  deletePatternRecord: (recordId: number) =>
    request<{ deleted: number }>(`/patterns/records/${recordId}`, {
      method: 'DELETE',
    }),
  listPatternRecords: (params: {
    search?: string;
    league?: string;
    code?: string;
    result_filter?: string;
    line?: string;
    odds?: string;
    date_from?: string;
    date_to?: string;
    sort_by?: string;
    page?: number;
    page_size?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params.search && params.search.trim()) qs.set('search', params.search.trim());
    if (params.league && params.league !== 'ALL') qs.set('league', params.league);
    if (params.code && params.code !== 'ALL') qs.set('code', params.code);
    if (params.result_filter && params.result_filter !== 'ALL') qs.set('result_filter', params.result_filter);
    if (params.line && params.line !== 'ALL') qs.set('line', params.line);
    if (params.odds && params.odds.trim()) qs.set('odds', params.odds.trim());
    if (params.date_from) qs.set('date_from', params.date_from);
    if (params.date_to) qs.set('date_to', params.date_to);
    if (params.sort_by) qs.set('sort_by', params.sort_by);
    if (params.page) qs.set('page', String(params.page));
    if (params.page_size) qs.set('page_size', String(params.page_size));
    return request<PatternRecordsListResponse>(`/patterns/records?${qs.toString()}`);
  },
  createPatternRecord: (payload: {
    match_date: string;
    kickoff_time?: string | null;
    league: string;
    home_team: string;
    away_team: string;
    home_line: string;
    home_odds: number;
    away_line: string;
    away_odds: number;
    result: string;
    zheng_fan?: string | null;
  }) =>
    request<PatternRawRecord>('/patterns/records', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updatePatternRecord: (
    recordId: number,
    payload: Partial<{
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
    }>
  ) =>
    request<PatternRawRecord>(`/patterns/records/${recordId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  batchPatternRecords: (ids: number[], action: 'SET_A' | 'SET_B' | 'CLEAR_CODE' | 'DELETE') =>
    request<{ action: string; affected: number }>('/patterns/records/batch', {
      method: 'POST',
      body: JSON.stringify({ ids, action }),
    }),
  auditPatternDuplicates: () => request<PatternDuplicatesAuditResponse>('/patterns/duplicates'),
  cleanupPatternDuplicates: () =>
    request<PatternDuplicatesCleanupResponse>(
      '/patterns/duplicates/cleanup',
      { method: 'POST' },
      { retryOnGatewayTimeout: true }
    ),
  getParlay5: () => request<Parlay5Response>('/patterns/parlay5'),
  comparePatternRecord: (recordId: number, beforeOnly = false) =>
    request<PatternRecordCompareResponse>(
      `/patterns/records/${recordId}/compare?before_only=${beforeOnly ? 'true' : 'false'}`
    ),
  downloadFullBackup: async () => {
    const token = getStoredToken();
    const res = await fetch(`${API_BASE}/patterns/backup`, {
      method: 'GET',
      credentials: 'include',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || `HTTP ${res.status}`);
    }
    const blob = await res.blob();
    const cd = res.headers.get('Content-Disposition') || '';
    const match = cd.match(/filename=([^;]+)/i);
    const filename = match
      ? match[1].replace(/["']/g, '').trim()
      : `pitchquant_backup_${new Date().toISOString().slice(0, 10)}.json`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    return { filename, sizeKb: Math.round(blob.size / 1024) };
  },
  restoreFullBackup: (backup: Record<string, unknown>, mode: 'merge' | 'replace' = 'merge') =>
    request<{
      mode: string;
      total_in_backup: number;
      inserted: number;
      updated: number;
      skipped: number;
    }>('/patterns/restore', {
      method: 'POST',
      body: JSON.stringify({ backup, mode }),
    }),
  getPredictionScoreboard: (params?: {
    date_from?: string;
    date_to?: string;
    league?: string;
    source?: string;
    view_mode?: import('./types').ScoreboardViewMode;
    exclude_away_fav?: boolean;
  }) => {
    const qs = new URLSearchParams();
    if (params?.date_from) qs.set('date_from', params.date_from);
    if (params?.date_to) qs.set('date_to', params.date_to);
    if (params?.league && params.league !== 'ALL') qs.set('league', params.league);
    if (params?.source && params.source !== 'ALL') qs.set('source', params.source);
    if (params?.view_mode) qs.set('view_mode', params.view_mode);
    if (params?.exclude_away_fav) qs.set('exclude_away_fav', 'true');
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<PredictionScoreboardResponse>(`/patterns/scoreboard${suffix}`);
  },
  deletePredictionLog: (logId: number) =>
    request<{ deleted: number }>(`/patterns/scoreboard/${logId}`, {
      method: 'DELETE',
    }),
  getAutoHealthCheck: (autoFix = true) =>
    request<import('./types').AutoHealthCheckResponse>(
      `/patterns/health-check?auto_fix=${autoFix ? 'true' : 'false'}`
    ),
  runAutoHealthCheckNow: () =>
    request<import('./types').AutoHealthCheckResponse>('/patterns/health-check/run', {
      method: 'POST',
    }),
  applyZhTeamFix: (wrongName: string, correctName: string) =>
    request<{
      ok: boolean;
      wrong_name: string;
      correct_name: string;
      cleanup: import('./types').PatternDuplicatesCleanupResponse;
      health: import('./types').AutoHealthCheckResponse;
    }>('/patterns/zh-fix', {
      method: 'POST',
      body: JSON.stringify({ wrong_name: wrongName, correct_name: correctName }),
    }),
  ignoreZhSuspectTeam: (teamName: string) =>
    request<{
      ok: boolean;
      ignored: string;
      health: import('./types').AutoHealthCheckResponse;
    }>('/patterns/zh-ignore', {
      method: 'POST',
      body: JSON.stringify({ team_name: teamName }),
    }),
  getLiveBets: (owner?: 'Leo' | 'Hints' | 'ALL') => {
    const suffix = owner && owner !== 'ALL' ? `?owner=${encodeURIComponent(owner)}` : '';
    return request<import('./types').LiveBetsResponse>(`/live-bets${suffix}`);
  },
  uploadLiveBetSlipOcr: (payload: { filename: string; lines: string[]; title?: string; owner: 'Leo' | 'Hints' }) =>
    request<import('./types').LiveBetsResponse>('/live-bets/from-ocr', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateLiveBetOwner: (ticketId: number, owner: 'Leo' | 'Hints') =>
    request<{ id: number; owner: 'Leo' | 'Hints' }>(`/live-bets/${ticketId}/owner`, {
      method: 'PATCH',
      body: JSON.stringify({ owner }),
    }),
  clearLiveBetsByOwner: (owner: 'Leo' | 'Hints') =>
    request<{ owner: string; deleted_tickets: number }>(
      `/live-bets?owner=${encodeURIComponent(owner)}`,
      { method: 'DELETE' }
    ),
  deleteLiveBetTicket: (ticketId: number) =>
    request<{ deleted: number }>(`/live-bets/${ticketId}`, { method: 'DELETE' }),
  deleteLiveBetLeg: (legId: number) =>
    request<{ deleted: number }>(`/live-bets/legs/${legId}`, { method: 'DELETE' }),
  settlePatternRecord: (recordId: number, result: string, zhengFan?: string | null) =>
    request<Record<string, unknown>>(`/patterns/records/${recordId}/settle`, {
      method: 'PATCH',
      body: JSON.stringify({ result, zheng_fan: zhengFan || null }),
    }),
  analyzeUpcomingScreenshot: async (file: File, geminiApiKey?: string, saveAsPending = true) => {
    const buildFormData = () => {
      const fd = new FormData();
      fd.append('file', file);
      if (geminiApiKey && geminiApiKey.trim()) {
        fd.append('gemini_api_key', geminiApiKey.trim());
      }
      fd.append('save_as_pending', String(saveAsPending));
      return fd;
    };
    const token = getStoredToken();
    for (let attempt = 1; attempt <= 2; attempt++) {
      const res = await fetch(`${API_BASE}/patterns/analyze-screenshot`, {
        method: 'POST',
        credentials: 'include',
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        body: buildFormData(),
      });
      if (res.ok) {
        return res.json() as Promise<UpcomingAnalysisResponse>;
      }
      if (attempt < 2 && (res.status === 502 || res.status === 503 || res.status === 504)) {
        await new Promise((r) => window.setTimeout(r, 1500));
        continue;
      }
      const err = await res.json().catch(() => ({}));
      throw new Error(
        err.detail ||
          (res.status === 504
            ? '雲端資料庫喚醒逾時（HTTP 504），請再按一次即可正常連線'
            : `HTTP ${res.status}`)
      );
    }
    throw new Error('連線逾時，請稍後再試');
  },
  analyzeOcrPayload: (payload: Record<string, unknown>) =>
    request<UpcomingAnalysisResponse>(
      '/patterns/analyze-ocr-payload',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      { retryOnGatewayTimeout: true }
    ),
  analyzeOcrBatch: (payloads: Record<string, unknown>[], saveAsPending = true) =>
    request<UpcomingAnalysisResponse>(
      '/patterns/analyze-ocr-batch',
      {
        method: 'POST',
        body: JSON.stringify({ payloads, save_as_pending: saveAsPending }),
      },
      { retryOnGatewayTimeout: true }
    ),
  analyzeFixtures: (
    fixtures: Array<{
      match_date: string;
      kickoff_time?: string | null;
      league: string;
      home_team: string;
      away_team: string;
      home_line: string;
      home_odds: number;
      away_line: string;
      away_odds: number;
    }>,
    saveAsPending = false
  ) =>
    request<UpcomingAnalysisResponse>(
      '/patterns/analyze-fixtures',
      {
        method: 'POST',
        body: JSON.stringify({ fixtures, save_as_pending: saveAsPending }),
      },
      { retryOnGatewayTimeout: true }
    ),
  uploadOcrPayload: (payload: Record<string, unknown>) =>
    request<{
      filename: string;
      matches_extracted: number;
      inserted: number;
      updated: number;
      skipped: number;
    }>(
      '/patterns/upload-ocr-payload',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      { retryOnGatewayTimeout: true }
    ),
  // Future-Day Correlation Simulator
  getSimulatorOverview: () => request<SimulatorOverviewResponse>('/simulator/overview'),
  createSimFromOcr: (payload: Record<string, unknown>) =>
    request<{ batch_id: number; title: string; target_date: string; picks_created: number }>(
      '/simulator/create-from-ocr',
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  createSimFromScreenshot: async (
    file: File,
    title?: string,
    targetDate?: string,
    geminiApiKey?: string
  ) => {
    const fd = new FormData();
    fd.append('file', file);
    if (title) fd.append('title', title);
    if (targetDate) fd.append('target_date', targetDate);
    if (geminiApiKey && geminiApiKey.trim()) fd.append('gemini_api_key', geminiApiKey.trim());
    const token = getStoredToken();
    const res = await fetch(`${API_BASE}/simulator/create-from-screenshot`, {
      method: 'POST',
      credentials: 'include',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      body: fd,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || `HTTP ${res.status}`);
    }
    return res.json() as Promise<{ batch_id: number; title: string; target_date: string; picks_created: number }>;
  },
  createSimManual: (payload: Record<string, unknown>) =>
    request<{ batch_id: number; title: string; target_date: string; picks_created: number }>(
      '/simulator/create-manual',
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  verifySimPick: (
    pickId: number,
    actualResult: 'HOME_WIN' | 'AWAY_WIN' | 'PENDING',
    actualCode?: 'A' | 'B' | null,
    syncToPatterns = true
  ) =>
    request<Record<string, unknown>>(`/simulator/picks/${pickId}/verify`, {
      method: 'PATCH',
      body: JSON.stringify({
        actual_result: actualResult,
        actual_code: actualCode || null,
        sync_to_patterns: syncToPatterns,
      }),
    }),
  deleteSimBatch: (batchId: number) =>
    request<{ deleted: number }>(`/simulator/batches/${batchId}`, { method: 'DELETE' }),
  deleteSimPick: (pickId: number) =>
    request<{ deleted: number }>(`/simulator/picks/${pickId}`, { method: 'DELETE' }),
  runHistoricalValidation: () =>
    request<HistoricalValidationResponse>('/simulator/historical-validation', { method: 'POST' }),
};
