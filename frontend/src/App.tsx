import React, { useCallback, useEffect, useState } from 'react';
import {
  Archive,
  BarChart3,
  Compass,
  Database,
  Grid3X3,
  LayoutDashboard,
  LogOut,
  RefreshCw,
  Target,
  TrendingUp,
} from 'lucide-react';
import { api } from './api';
import type { MetaResponse, OverviewResponse } from './types';
import { OverviewView } from './components/OverviewView';
import { BacktestView } from './components/BacktestView';
import { MatchAnalyzerView } from './components/MatchAnalyzerView';
import { PatternMatrixView } from './components/PatternMatrixView';
import { HkjcVaultView } from './components/HkjcVaultView';
import { ExplorerView } from './components/ExplorerView';
import { DataLedgerView } from './components/DataLedgerView';
import { LoginView } from './components/LoginView';

type TabId = 'overview' | 'backtest' | 'analyzer' | 'patterns' | 'hkjc' | 'explorer' | 'data';

const NAV_ITEMS: {
  id: TabId;
  label: string;
  mobileLabel: string;
  sub: string;
  mobileBottom?: boolean;
  icon: React.ComponentType<{ className?: string }>;
}[] = [
  { id: 'overview', label: '數據總覽', mobileLabel: '總覽', sub: 'Overview & Elo', mobileBottom: true, icon: LayoutDashboard },
  { id: 'backtest', label: '多年歷史回測', mobileLabel: '回測', sub: 'Walk-Forward Lab', mobileBottom: true, icon: BarChart3 },
  { id: 'analyzer', label: '賽事分析推介', mobileLabel: '分析', sub: 'Value Bet Finder', mobileBottom: true, icon: Target },
  { id: 'patterns', label: '截圖盤路表', mobileLabel: '盤路表', sub: 'HKJC Odds Matrix', mobileBottom: true, icon: Grid3X3 },
  { id: 'hkjc', label: '馬會即時儲盤', mobileLabel: '儲盤', sub: 'HKJC Odds Vault', mobileBottom: false, icon: Archive },
  { id: 'explorer', label: '球隊數據庫', mobileLabel: '球隊', sub: 'Team & League', mobileBottom: false, icon: Compass },
  { id: 'data', label: '數據 & 注單', mobileLabel: '數據', sub: 'Sync & Ledger', mobileBottom: true, icon: Database },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<TabId>('overview');
  const [navLeague, setNavLeague] = useState<string | undefined>(undefined);
  const [navTeam, setNavTeam] = useState<string | undefined>(undefined);

  const [authChecked, setAuthChecked] = useState(false);
  const [authEnabled, setAuthEnabled] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [username, setUsername] = useState<string | null>(null);

  const [meta, setMeta] = useState<MetaResponse | null>(null);
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [backendError, setBackendError] = useState<string | null>(null);

  const refreshAll = useCallback(async () => {
    try {
      setBackendError(null);
      const [m, ov] = await Promise.all([api.getMeta(), api.getOverview()]);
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
    try {
      await api.syncData();
      await refreshAll();
    } catch (e: unknown) {
      setBackendError(e instanceof Error ? e.message : '同步失敗');
    } finally {
      setSyncing(false);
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
            <div className="text-[11px] text-slate-400">足球量化分析 & 回測平台</div>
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
            <span className="text-slate-400">本地歷史場數</span>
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
            {syncing ? '正在同步...' : '更新五大聯賽數據'}
          </button>
          {authEnabled && (
            <button
              onClick={handleLogout}
              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-xs text-slate-400 hover:text-rose-300 border border-slate-800 transition cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" /> 登出 ({username})
            </button>
          )}
          <p className="text-[10px] text-slate-500 leading-relaxed">
            數據僅供統計研究參考，請嚴格執行注碼管理，量力而為。
          </p>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 min-w-0 flex flex-col">
        {/* Top Header (Responsive Mobile + Desktop) */}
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
            <span className="hidden lg:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-900 border border-slate-800 text-slate-300">
              <span className="w-2 h-2 rounded-full bg-emerald-400" />
              Dixon-Coles + Elo Ready
            </span>
          </div>
        </header>

        <div className="p-3.5 sm:p-6 pb-24 lg:pb-8 max-w-[1440px] w-full mx-auto flex-1">
          {backendError && (
            <div className="mb-4 p-3.5 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-200 text-xs">
              連線提示：{backendError}
            </div>
          )}

          {activeTab === 'overview' && (
            <OverviewView
              overview={overview}
              onSync={handleQuickSync}
              syncing={syncing}
              onNavigate={handleNavigate}
            />
          )}
          {activeTab === 'backtest' && (
            <BacktestView
              meta={meta}
              overview={overview}
              onSync={handleQuickSync}
              syncing={syncing}
            />
          )}
          {activeTab === 'analyzer' && (
            <MatchAnalyzerView
              overview={overview}
              initialLeague={navLeague}
              onSync={handleQuickSync}
              syncing={syncing}
            />
          )}
          {activeTab === 'patterns' && (
            <PatternMatrixView onSwitchToVault={() => setActiveTab('hkjc')} />
          )}
          {activeTab === 'hkjc' && (
            <HkjcVaultView
              meta={meta}
              overview={overview}
              onRefreshOverview={refreshAll}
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
          {activeTab === 'data' && (
            <DataLedgerView
              meta={meta}
              overview={overview}
              onRefreshOverview={refreshAll}
            />
          )}
        </div>
      </main>

      {/* Mobile Bottom Tab Bar (iOS / Android Native App Feel) */}
      <nav className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-[#0b1120]/95 backdrop-blur-lg border-t border-slate-800/90 safe-pb">
        <div className="grid grid-cols-5 px-1 pt-1.5">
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
