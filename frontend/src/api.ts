import type {
  BacktestResponse,
  HkjcVaultResponse,
  LeagueTrendsResponse,
  MatchPredictResponse,
  MetaResponse,
  OverviewResponse,
  SavedBet,
  TeamProfileResponse,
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

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const token = getStoredToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...((options?.headers as Record<string, string>) || {}),
  };

  const res = await fetch(`${API_BASE}${path}`, {
    credentials: 'include',
    ...options,
    headers,
  });

  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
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
  return res.json();
}

export const api = {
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
  syncData: (leagues?: string[], seasons?: string[]) =>
    request<{
      total_rows_processed: number;
      files_ok: number;
      files_error: number;
      files_total: number;
      details: { league: string; season: string; status: string; rows: number; message: string }[];
    }>('/data/sync', {
      method: 'POST',
      body: JSON.stringify({ leagues, seasons }),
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
};
