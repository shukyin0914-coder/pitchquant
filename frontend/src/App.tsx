import React, { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import {
  Archive,
  Compass,
  Database,
  FlaskConical,
  Grid3X3,
  LayoutDashboard,
  LogOut,
  Radio,
  RefreshCw,
  Table2,
  TrendingUp,
} from 'lucide-react';
import { api } from './api';
import { setTeamZhMap } from './teamZh';
import type { MetaResponse, OverviewResponse } from './types';
import { PatternMatrixView } from './components/PatternMatrixView';
import { LoginView } from './components/LoginView';

// Code-split all non-default tabs so initial mobile bundle excludes Recharts (~450KB+) & secondary views
const LiveBetTrackerView = lazy(() =>
  import('./components/LiveBetTrackerView').then((m) => ({ default: m.LiveBetTrackerView }))
);
const MatchDataManagerView = lazy(() =>
  import('./components/MatchDataManagerView').then((m) => ({ default: m.MatchDataManagerView }))
);
const SimulatorView = lazy(() =>
  import('./components/SimulatorView').then((m) => ({ default: m.SimulatorView }))
);
const OverviewView = lazy(() =>
  import('./components/OverviewView').then((m) => ({ default: m.OverviewView }))
);
const ExplorerView = lazy(() =>
  import('./components/ExplorerView').then((m) => ({ default: m.ExplorerView }))
);
const HkjcVaultView = lazy(() =>
  import('./components/HkjcVaultView').then((m) => ({ default: m.HkjcVaultView }))
);
const DataLedgerView = lazy(() =>
  import('./components/DataLedgerView').then((m) => ({ default: m.DataLedgerView }))
);

type TabId = 'patterns' | 'live' | 'records' | 'simulator' | 'overview' | 'explorer' | 'hkjc' | 'data';

const NAV_ITEMS: {
  id: TabId;
  label: string;
  mobileLabel: string;
  sub: string;
  mobileBottom?: boolean;
  icon: React.ComponentType<{ className?: string }>;
}[] = [
  { id: 'patterns', label: '盤路問圖', mobileLabel: '問圖', sub: 'A/B 判定 & 零誤差查盤', mobileBottom: true, icon: Grid3X3 },
  { id: 'live', label: '即場追飛', mobileLabel: '追飛', sub: '上傳飛單 · 實時讓球生死', mobileBottom: true, icon: Radio },
  { id: 'records', label: '賽事資料庫', mobileLabel: '賽事庫', sub: '篩選 · 改 A/B · 編輯與批量', mobileBottom: true, icon: Table2 },
  { id: 'simulator', label: '模擬驗證', mobileLabel: '模擬', sub: '未來一日關聯實證', mobileBottom: true, icon: FlaskConical },
  { id: 'overview', label: '賽事總覽', mobileLabel: '總覽', sub: '30聯賽積分 & 走勢', mobileBottom: true, icon: LayoutDashboard },
  { id: 'explorer', label: '球隊數據庫', mobileLabel: '球隊', sub: '上輪原始盤 & 戰力', mobileBottom: true, icon: Compass },
  { id: 'hkjc', label: '水位快照庫', mobileLabel: '快照', sub: '初盤 → 臨場記錄', mobileBottom: false, icon: Archive },
  { id: 'data', label: '數據中心', mobileLabel: '數據', sub: '30聯賽同步 & 匯入', mobileBottom: true, icon: Database },
];

export default function App() {
  const [activeTab, setActiveTabState] = useState<TabId>(() => {
    try {
      const saved = sessionStorage.getItem('pq_active_tab') as TabId | null;
      const valid: TabId[] = ['patterns', 'live', 'records', 'simulator', 'overview', 'explorer', 'hkjc', 'data'];
      return saved && valid.includes(saved) ? saved : 'patterns';
    } catch {
      return 'patterns';
    }
  });
  const setActiveTab = useCallback((next: TabId) => {
    setActiveTabState(next);
    try {
      sessionStorage.setItem('pq_active_tab', next);
    } catch {
      // ignore
    }
  }, []);
  const [navLeague, setNavLeague] = useState<string | undefined>(undefined);
  const [navTeam, setNavTeam] = useState<string | undefined>(undefined);

  const [authChecked, setAuthChecked] = useState(false);
  const [authEnabled, setAuthEnabled] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [username, setUsername] = useState<string | null>(null);

  const [meta, setMeta] = useState<MetaResponse | null>(null);
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncProgressText, setSyncProgressText] = useState<string>('');
  const [backendError, setBackendError] = useState<string | null>(null);

  const refreshAll = useCallback(async () => {
    setBackendError(null);
    const [metaRes, ovRes] = await Promise.allSettled([api.getMeta(), api.getOverview()]);

    if (metaRes.status === 'fulfilled') {
      if (metaRes.value.team_zh_map) {
        setTeamZhMap(metaRes.value.team_zh_map);
      }
      setMeta(metaRes.value);
    }
    if (ovRes.status === 'fulfilled') {
      setOverview(ovRes.value);
      if (metaRes.status === 'fulfilled') {
        return;
      }
    }

    const firstErr = (
      metaRes.status === 'rejected'
        ? metaRes.reason
        : ovRes.status === 'rejected'
        ? ovRes.reason
        : null
    ) as (Error & { status?: number }) | null;
    if (firstErr?.status === 401) {
      setAuthenticated(false);
      return;
    }
    if (firstErr) {
      setBackendError(
        firstErr.status === 504
          ? '雲端資料庫剛喚醒稍慢（HTTP 504），請按右側「重試」即可正常連線'
          : firstErr.message || '無法連接 FastAPI 後端，請確認後端服務運行中'
      );
    }
  }, []);

  useEffect(() => {
    api
      .authStatus()
      .then((st) => {
        setAuthEnabled(st.auth_enabled);
        setAuthenticated(st.authenticated);
        setUsername(st.username);
      })
      .catch(() => {
        setAuthenticated(true);
      })
      .finally(() => setAuthChecked(true));
  }, []);

  useEffect(() => {
    if (authChecked && authenticated) {
      refreshAll();
    }
  }, [authChecked, authenticated, refreshAll]);

  const handleQuickSync = async () => {
    setSyncing(true);
    setBackendError(null);
    let failedChunks = 0;
    try {
      // Sync current & latest seasons in fast 3-league chunks with 180-day window for world CSVs
      // so Vercel serverless NEVER hits HTTP 504 timeout!
      const codes = (meta?.leagues || []).map((l) => l.code);
      const targetCodes = codes.length > 0 ? codes : ['E0', 'SP1', 'I1', 'D1', 'F1'];
      const chunkSize = 3;
      const totalChunks = Math.ceil(targetCodes.length / chunkSize);
      for (let i = 0; i < targetCodes.length; i += chunkSize) {
        const batchIdx = Math.floor(i / chunkSize) + 1;
        setSyncProgressText(`同步中 (${batchIdx}/${totalChunks})...`);
        try {
          await api.syncData(targetCodes.slice(i, i + chunkSize), ['2526', '2627'], 180);
        } catch {
          failedChunks += 1;
        }
      }
      await refreshAll();
      if (failedChunks > 0) {
        setBackendError(`已完成大部分聯賽同步（有 ${failedChunks} 組較慢已自動略過，不影響正常使用）`);
      }
    } catch (e: unknown) {
      setBackendError(e instanceof Error ? e.message : '同步失敗');
    } finally {
      setSyncing(false);
      setSyncProgressText('');
    }
  };

  const handleLogout = async () => {
    await api.logout().catch(() => {});
    setAuthenticated(false);
    setUsername(null);
  };

  const handleNavigate = (tab: string, league?: string, team?: string) => {
    setNavLeague(league);
    setNavTeam(team);
    setActiveTab(tab as TabId);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  if (!authChecked) {
    return (
      <div className="min-h-screen bg-[#080d16] flex items-center justify-center text-slate-400 text-sm">
        載入 PitchQuant 中...
      </div>
    );
  }

  if (authEnabled && !authenticated) {
    return (
      <LoginView
        onSuccess={(u) => {
          setUsername(u);
          setAuthenticated(true);
        }}
      />
    );
  }

  return (
    <div className="min-h-screen flex flex-col lg:flex-row bg-[#080d16] text-slate-100">
      {/* Desktop Left Sidebar */}
      <aside className="hidden lg:flex lg:w-64 shrink-0 bg-[#0b1120] border-r border-slate-800/90 flex-col sticky top-0 h-screen">
        <div className="p-5 border-b border-slate-800/80 flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-emerald-400 to-sky-500 flex items-center justify-center text-slate-950 font-black shadow-lg shadow-emerald-500/20">
            <TrendingUp className="w-5 h-5" />
          </div>
          <div>
            <div className="font-black text-base tracking-tight text-slate-100">PitchQuant</div>
            <div className="text-[11px] text-slate-400">足球盤路 & 歷史數據庫</div>
          </div>
        </div>

        <nav className="p-3 flex flex-col gap-1 flex-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setActiveTab(item.id)}
                className={`flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-left transition cursor-pointer border ${
                  active
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                    : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/50 border-transparent'
                }`}
              >
                <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-emerald-400' : 'text-slate-500'}`} />
                <div>
                  <div className="text-xs font-bold leading-tight">{item.label}</div>
                  <div className="text-[10px] text-slate-500">{item.sub}</div>
                </div>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-800/80 space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="text-slate-400">全球聯賽場數</span>
            <span className="num font-bold text-emerald-400">
              {overview ? overview.total_matches.toLocaleString() : '—'}
            </span>
          </div>
          <button
            onClick={handleQuickSync}
            disabled={syncing}
            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-xs font-semibold text-slate-200 border border-slate-700 transition cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
            {syncing ? syncProgressText || '正在同步...' : '更新最新球季數據'}
          </button>
          {authEnabled && (
            <button
              onClick={handleLogout}
              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-xs text-slate-400 hover:text-rose-300 border border-slate-800 transition cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" /> 登出 ({username})
            </button>
          )}
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 min-w-0 flex flex-col">
        <header className="safe-pt min-h-14 px-4 sm:px-6 border-b border-slate-800/80 bg-[#080d16]/95 backdrop-blur sticky top-0 z-20 flex items-center justify-between">
          <div className="flex items-center gap-2.5 py-2.5">
            <div className="lg:hidden w-7 h-7 rounded-lg bg-gradient-to-br from-emerald-400 to-sky-500 flex items-center justify-center text-slate-950 font-black">
              <TrendingUp className="w-4 h-4" />
            </div>
            <div>
              <h1 className="text-sm font-bold text-slate-100 leading-tight">
                {NAV_ITEMS.find((i) => i.id === activeTab)?.label}
              </h1>
              <span className="text-[10px] text-slate-500 hidden sm:inline">
                {NAV_ITEMS.find((i) => i.id === activeTab)?.sub}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs">
            <span className="lg:hidden num text-[11px] px-2 py-0.5 rounded-full bg-slate-900 border border-slate-800 text-emerald-400 font-semibold">
              {overview ? `${overview.total_matches.toLocaleString()}場` : '—'}
            </span>
            <button
              onClick={handleQuickSync}
              disabled={syncing}
              className="lg:hidden p-2 rounded-lg bg-slate-900 border border-slate-800 text-slate-300 active:bg-slate-800"
              title="更新數據"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
            </button>
            {authEnabled && (
              <button
                onClick={handleLogout}
                className="lg:hidden p-2 rounded-lg bg-slate-900 border border-slate-800 text-slate-400 active:text-rose-300"
                title="登出"
              >
                <LogOut className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </header>

        <div className="p-3 sm:p-6 pb-24 lg:pb-8 max-w-[1440px] w-full mx-auto flex-1">
          {backendError && (
            <div className="mb-4 p-3.5 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-200 text-xs flex items-center justify-between gap-2">
              <span>連線提示：{backendError}</span>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => refreshAll()}
                  className="px-2.5 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/45 text-emerald-200 font-bold cursor-pointer"
                >
                  重試
                </button>
                <button
                  type="button"
                  onClick={() => setBackendError(null)}
                  className="px-2 py-0.5 rounded bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 font-bold cursor-pointer"
                >
                  關閉
                </button>
              </div>
            </div>
          )}

          {activeTab === 'patterns' && <PatternMatrixView />}
          <Suspense
            fallback={
              <div className="py-16 text-center text-xs text-slate-400">載入分頁模組中...</div>
            }
          >
            {activeTab === 'live' && <LiveBetTrackerView />}
            {activeTab === 'records' && <MatchDataManagerView />}
            {activeTab === 'simulator' && <SimulatorView />}
            {activeTab === 'overview' && (
              <OverviewView
                overview={overview}
                onSync={handleQuickSync}
                syncing={syncing}
                onNavigate={handleNavigate}
              />
            )}
            {activeTab === 'explorer' && (
              <ExplorerView
                overview={overview}
                initialLeague={navLeague}
                initialTeam={navTeam}
                onSync={handleQuickSync}
                syncing={syncing}
              />
            )}
            {activeTab === 'hkjc' && (
              <HkjcVaultView
                meta={meta}
                overview={overview}
                onRefreshOverview={refreshAll}
              />
            )}
            {activeTab === 'data' && (
              <DataLedgerView
                meta={meta}
                overview={overview}
                onRefreshOverview={refreshAll}
              />
            )}
          </Suspense>
        </div>
      </main>

      {/* Mobile Bottom Tab Bar */}
      <nav className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-[#0b1120]/95 backdrop-blur-lg border-t border-slate-800/90 safe-pb">
        <div className="grid grid-cols-7 px-0.5 pt-1.5">
          {NAV_ITEMS.filter((i) => i.mobileBottom).map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => {
                  setActiveTab(item.id);
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                className={`flex flex-col items-center justify-center py-1.5 rounded-xl transition ${
                  active ? 'text-emerald-400' : 'text-slate-500 active:text-slate-200'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span className="text-[10px] font-semibold mt-0.5">{item.mobileLabel}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
