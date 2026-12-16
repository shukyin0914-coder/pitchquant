import React, { useCallback, useEffect, useState } from 'react';
import {
  Archive,
  ChevronDown,
  ChevronUp,
  Compass,
  Database,
  FlaskConical,
  Grid3X3,
  LayoutDashboard,
  LogOut,
  RefreshCw,
  TrendingUp,
} from 'lucide-react';
import { api } from './api';
import { setTeamZhMap } from './teamZh';
import type { MetaResponse, OverviewResponse } from './types';
import { OverviewView } from './components/OverviewView';
import { SimulatorView } from './components/SimulatorView';
import { PatternMatrixView } from './components/PatternMatrixView';
import { HkjcVaultView } from './components/HkjcVaultView';
import { ExplorerView } from './components/ExplorerView';
import { DataLedgerView } from './components/DataLedgerView';
import { LoginView } from './components/LoginView';

type TabId = 'patterns' | 'simulator' | 'overview' | 'explorer' | 'hkjc' | 'data';

const PRIMARY_NAV: {
  id: TabId;
  label: string;
  sub: string;
  icon: React.ComponentType<{ className?: string }>;
}[] = [
  { id: 'patterns', label: '盤路問圖', sub: '0.00 黃金配對 & 截圖問盤', icon: Grid3X3 },
  { id: 'simulator', label: '模擬驗證', sub: '未來賽事鎖定與實證', icon: FlaskConical },
];

const EXTRA_NAV: {
  id: TabId;
  label: string;
  sub: string;
  icon: React.ComponentType<{ className?: string }>;
}[] = [
  { id: 'overview', label: '賽事總覽', sub: '30聯賽積分 & 走勢', icon: LayoutDashboard },
  { id: 'explorer', label: '球隊數據庫', sub: '球隊歷史戰力', icon: Compass },
  { id: 'hkjc', label: '水位快照庫', sub: '初盤 → 臨場記錄', icon: Archive },
  { id: 'data', label: '數據中心', sub: '30聯賽同步 & 匯入', icon: Database },
];

const ALL_NAV = [...PRIMARY_NAV, ...EXTRA_NAV];

export default function App() {
  const [activeTab, setActiveTab] = useState<TabId>('patterns');
  const [showExtraNav, setShowExtraNav] = useState(false);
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
    try {
      setBackendError(null);
      const [m, ov] = await Promise.all([api.getMeta(), api.getOverview()]);
      if (m.team_zh_map) {
        setTeamZhMap(m.team_zh_map);
      }
      setMeta(m);
      setOverview(ov);
    } catch (e: unknown) {
      const err = e as Error & { status?: number };
      if (err.status === 401) {
        setAuthenticated(false);
        return;
      }
      setBackendError(
        err instanceof Error ? err.message : '無法連接 FastAPI 後端，請確認後端服務運行中'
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
    try {
      // Sync current & latest seasons in fast 5-league chunks so Vercel never hits 60s 504 timeout
      const codes = (meta?.leagues || []).map((l) => l.code);
      const targetCodes = codes.length > 0 ? codes : ['E0', 'SP1', 'I1', 'D1', 'F1'];
      const chunkSize = 5;
      const totalChunks = Math.ceil(targetCodes.length / chunkSize);
      for (let i = 0; i < targetCodes.length; i += chunkSize) {
        const batchIdx = Math.floor(i / chunkSize) + 1;
        setSyncProgressText(`同步中 (${batchIdx}/${totalChunks})...`);
        await api.syncData(targetCodes.slice(i, i + chunkSize), ['2526', '2627']);
      }
      await refreshAll();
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

        <nav className="p-3 flex flex-col gap-1.5 flex-1 overflow-y-auto">
          {PRIMARY_NAV.map((item) => {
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

          <div className="pt-3 mt-2 border-t border-slate-800/70">
            <button
              type="button"
              onClick={() => setShowExtraNav((v) => !v)}
              className="w-full flex items-center justify-between px-3 py-1.5 text-[11px] text-slate-500 hover:text-slate-300 cursor-pointer"
            >
              <span>其他參考工具</span>
              {showExtraNav ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
            {showExtraNav && (
              <div className="mt-1 space-y-1">
                {EXTRA_NAV.map((item) => {
                  const Icon = item.icon;
                  const active = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      onClick={() => setActiveTab(item.id)}
                      className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-left transition cursor-pointer border ${
                        active
                          ? 'bg-slate-800 text-slate-100 border-slate-700'
                          : 'text-slate-500 hover:text-slate-200 hover:bg-slate-800/40 border-transparent'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5 shrink-0" />
                      <span className="text-xs font-medium">{item.label}</span>
                    </button>
                  );
                })}
                <button
                  onClick={handleQuickSync}
                  disabled={syncing}
                  className="w-full mt-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-[11px] text-slate-400 border border-slate-800 transition cursor-pointer"
                >
                  <RefreshCw className={`w-3 h-3 ${syncing ? 'animate-spin' : ''}`} />
                  {syncing ? syncProgressText || '同步中...' : '同步 30 聯賽參考庫'}
                </button>
              </div>
            )}
          </div>
        </nav>

        {authEnabled && (
          <div className="p-3 border-t border-slate-800/80">
            <button
              onClick={handleLogout}
              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-xs text-slate-400 hover:text-rose-300 border border-slate-800 transition cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" /> 登出 ({username})
            </button>
          </div>
        )}
      </aside>

      {/* Main Content */}
      <main className="flex-1 min-w-0 flex flex-col">
        <header className="safe-pt min-h-12 px-4 sm:px-6 border-b border-slate-800/80 bg-[#080d16]/95 backdrop-blur sticky top-0 z-20 flex items-center justify-between">
          <div className="flex items-center gap-2.5 py-2">
            <div className="lg:hidden w-7 h-7 rounded-lg bg-gradient-to-br from-emerald-400 to-sky-500 flex items-center justify-center text-slate-950 font-black">
              <TrendingUp className="w-4 h-4" />
            </div>
            <div>
              <h1 className="text-sm font-bold text-slate-100 leading-tight">
                {ALL_NAV.find((i) => i.id === activeTab)?.label}
              </h1>
              <span className="text-[10px] text-slate-500 hidden sm:inline">
                {ALL_NAV.find((i) => i.id === activeTab)?.sub}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs">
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
              <button
                type="button"
                onClick={() => setBackendError(null)}
                className="px-2 py-0.5 rounded bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 font-bold cursor-pointer"
              >
                關閉
              </button>
            </div>
          )}

          {activeTab === 'patterns' && <PatternMatrixView />}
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
        </div>
      </main>

      {/* Clean Mobile Bottom Tab Bar (2 Core Pure-HKJC Tabs!) */}
      <nav className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-[#0b1120]/95 backdrop-blur-lg border-t border-slate-800/90 safe-pb">
        <div className="grid grid-cols-2 px-4 pt-1.5 gap-2">
          {PRIMARY_NAV.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => {
                  setActiveTab(item.id);
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                className={`flex items-center justify-center gap-2 py-2.5 rounded-xl transition font-bold text-xs ${
                  active
                    ? 'text-emerald-300 bg-emerald-500/12'
                    : 'text-slate-500 active:text-slate-200'
                }`}
              >
                <Icon className="w-4 h-4" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
