import React, { useEffect, useState } from 'react';
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ArrowRight, BarChart3, Grid3X3, Trophy } from 'lucide-react';
import { api } from '../api';
import { zhTeam } from '../teamZh';
import type { LeagueTrendsResponse, OverviewResponse } from '../types';
import { EmptyDataBanner, FormStrip, KpiCard } from './FormBadges';

interface Props {
  overview: OverviewResponse | null;
  onSync: () => void;
  syncing: boolean;
  onNavigate: (tab: string, league?: string, team?: string) => void;
}

export const OverviewView: React.FC<Props> = ({
  overview,
  onSync,
  syncing,
  onNavigate,
}) => {
  const [selectedLeague, setSelectedLeague] = useState<string>('E0');
  const [trends, setTrends] = useState<LeagueTrendsResponse | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!overview || overview.total_matches === 0) return;
    const validCodes = overview.leagues.map((l) => l.league_code);
    const target = validCodes.includes(selectedLeague) ? selectedLeague : validCodes[0];
    if (!target) return;
    if (target !== selectedLeague) {
      setSelectedLeague(target);
      return;
    }
    setLoading(true);
    api
      .getLeagueTrends(target)
      .then(setTrends)
      .catch(console.error)
      .finally(() => setLoading(false));
  }, [overview, selectedLeague]);

  if (!overview || overview.total_matches === 0) {
    return <EmptyDataBanner onSync={onSync} syncing={syncing} />;
  }

  const total1x2 = overview.leagues.reduce((s, l) => s + l.has_1x2, 0);
  const totalAH = overview.leagues.reduce((s, l) => s + l.has_ah, 0);
  const totalOU = overview.leagues.reduce((s, l) => s + l.has_ou25, 0);

  return (
    <div className="space-y-6">
      {/* Top KPI Row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard
          label="歷史總場數 (Total Matches)"
          value={overview.total_matches.toLocaleString()}
          sub={`覆蓋 ${overview.leagues.length} 個聯賽 · ${overview.seasons_available.length} 個球季`}
          tone="accent"
        />
        <KpiCard
          label="主客和 1X2 賠率覆蓋"
          value={`${((total1x2 / Math.max(overview.total_matches, 1)) * 100).toFixed(1)}%`}
          sub={`${total1x2.toLocaleString()} 場具真實莊家賠率`}
          tone="positive"
        />
        <KpiCard
          label="讓球盤 AH 賠率覆蓋"
          value={`${((totalAH / Math.max(overview.total_matches, 1)) * 100).toFixed(1)}%`}
          sub={`${totalAH.toLocaleString()} 場具盤口線及水位`}
          tone="positive"
        />
        <KpiCard
          label="大小球 O/U 2.5 賠率覆蓋"
          value={`${((totalOU / Math.max(overview.total_matches, 1)) * 100).toFixed(1)}%`}
          sub={`${totalOU.toLocaleString()} 場具真實大細賠率`}
          tone="positive"
        />
      </div>

      {/* Quick Action Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <button
          onClick={() => onNavigate('backtest')}
          className="group text-left bg-gradient-to-br from-emerald-500/15 via-[#0f172a] to-[#0f172a] border border-emerald-500/30 hover:border-emerald-400/60 rounded-2xl p-5 transition cursor-pointer"
        >
          <div className="flex items-center justify-between">
            <div className="inline-flex items-center gap-2 text-emerald-400 text-xs font-semibold uppercase tracking-wider">
              <BarChart3 className="w-4 h-4" /> Walk-Forward Multi-Year Backtest
            </div>
            <ArrowRight className="w-4 h-4 text-emerald-400 group-hover:translate-x-1 transition" />
          </div>
          <h3 className="text-lg font-bold text-slate-100 mt-2">進入多年歷史回測實驗室</h3>
          <p className="text-xs text-slate-400 mt-1 leading-relaxed">
            嚴格按時間滾動預測（防未來數據洩漏），用真實歷史賠率驗證 1X2、亞盤、大小球策略嘅 ROI、資金曲線同最大回撤。
          </p>
        </button>

        <button
          onClick={() => onNavigate('patterns')}
          className="group text-left bg-gradient-to-br from-sky-500/15 via-[#0f172a] to-[#0f172a] border border-sky-500/30 hover:border-sky-400/60 rounded-2xl p-5 transition cursor-pointer"
        >
          <div className="flex items-center justify-between">
            <div className="inline-flex items-center gap-2 text-sky-400 text-xs font-semibold uppercase tracking-wider">
              <Grid3X3 className="w-4 h-4" /> HKJC Pattern Matrix & Ask Image
            </div>
            <ArrowRight className="w-4 h-4 text-sky-400 group-hover:translate-x-1 transition" />
          </div>
          <h3 className="text-lg font-bold text-slate-100 mt-2">馬會盤路問圖 & 截圖資料庫</h3>
          <p className="text-xs text-slate-400 mt-1 leading-relaxed">
            上傳未開波馬會讓球截圖即時分析買主定客機率，完場後一鍵補錄賽果寫返入資料庫，越儲越準。
          </p>
        </button>
      </div>

      {/* League Tabs */}
      <div className="bg-[#0f172a] border border-slate-800 rounded-2xl p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-100">聯賽宏觀趨勢 & 動態 Elo 戰力榜</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              基於過去數季完整賽果訓練嘅 Dixon-Coles 攻守指數及 Elo 評分
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {overview.leagues.map((lg) => (
              <button
                key={lg.league_code}
                onClick={() => setSelectedLeague(lg.league_code)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer border ${
                  selectedLeague === lg.league_code
                    ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50'
                    : 'bg-slate-900/80 text-slate-400 border-slate-800 hover:text-slate-200'
                }`}
              >
                {lg.flag} {lg.short_zh}
              </button>
            ))}
          </div>
        </div>

        {loading || !trends ? (
          <div className="py-16 text-center text-slate-400 text-sm">載入聯賽模型數據中...</div>
        ) : (
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
            {/* Multi-season Trend Chart */}
            <div className="xl:col-span-6 bg-[#0b1120] border border-slate-800/80 rounded-xl p-4">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-sm font-semibold text-slate-200">
                  歷季盤口走勢（主勝% / 大球2.5% / 雙方入球% / 場均入球）
                </h3>
              </div>
              <div className="h-72">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={trends.seasons}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                    <XAxis dataKey="label" stroke="#64748b" fontSize={11} />
                    <YAxis yAxisId="pct" stroke="#64748b" fontSize={11} domain={[0, 80]} unit="%" />
                    <YAxis yAxisId="goals" orientation="right" stroke="#38bdf8" fontSize={11} domain={[1.5, 4.0]} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#0f172a',
                        borderColor: '#334155',
                        borderRadius: '10px',
                        fontSize: '12px',
                      }}
                    />
                    <Legend wrapperStyle={{ fontSize: '11px' }} />
                    <Bar yAxisId="pct" dataKey="home_win_pct" name="主勝%" fill="#10b981" radius={[4, 4, 0, 0]} maxBarSize={24} />
                    <Bar yAxisId="pct" dataKey="over25_pct" name="大球2.5%" fill="#f59e0b" radius={[4, 4, 0, 0]} maxBarSize={24} />
                    <Bar yAxisId="pct" dataKey="btts_pct" name="雙方入球%" fill="#8b5cf6" radius={[4, 4, 0, 0]} maxBarSize={24} />
                    <Line yAxisId="goals" type="monotone" dataKey="avg_goals" name="場均入球" stroke="#38bdf8" strokeWidth={2.5} dot={{ r: 3 }} />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </div>

            {/* Elo Power Rankings */}
            <div className="xl:col-span-6 bg-[#0b1120] border border-slate-800/80 rounded-xl p-4 overflow-hidden">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-sm font-semibold text-slate-200 inline-flex items-center gap-1.5">
                  <Trophy className="w-4 h-4 text-amber-400" />
                  最新球季 Elo 戰力及攻守指數 Top 10
                </h3>
                <button
                  onClick={() => onNavigate('explorer', selectedLeague)}
                  className="text-xs text-sky-400 hover:text-sky-300 cursor-pointer"
                >
                  查看全部球隊 →
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-slate-400 border-b border-slate-800">
                      <th className="py-2 text-left w-8">#</th>
                      <th className="py-2 text-left">球隊</th>
                      <th className="py-2 text-right">Elo</th>
                      <th className="py-2 text-right">近5場</th>
                      <th className="py-2 text-right">進攻</th>
                      <th className="py-2 text-right">防守</th>
                      <th className="py-2 text-right">走勢</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {trends.elo_rankings.slice(0, 10).map((row) => (
                      <tr
                        key={row.team}
                        onClick={() => onNavigate('explorer', selectedLeague, row.team)}
                        className="hover:bg-slate-800/40 cursor-pointer transition"
                      >
                        <td className="py-2 num text-slate-500">{row.rank}</td>
                        <td className="py-2 font-semibold text-slate-100">{zhTeam(row.team)}</td>
                        <td className="py-2 text-right num font-bold text-sky-300">{row.rating.toFixed(0)}</td>
                        <td
                          className={`py-2 text-right num ${
                            row.recent_delta_5 >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {row.recent_delta_5 >= 0 ? '+' : ''}
                          {row.recent_delta_5.toFixed(1)}
                        </td>
                        <td className="py-2 text-right num text-slate-300">{row.attack_index.toFixed(0)}</td>
                        <td className="py-2 text-right num text-slate-300">{row.defense_index.toFixed(0)}</td>
                        <td className="py-2 text-right">
                          <FormStrip form={row.recent_form} max={5} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
