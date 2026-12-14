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
import { ArrowRight, FlaskConical, Globe, Grid3X3, Trophy } from 'lucide-react';
import { api } from '../api';
import { zhTeam } from '../teamZh';
import type {
  LeagueTrendsResponse,
  OverviewResponse,
  PatternMatrixResponse,
  SimulatorOverviewResponse,
} from '../types';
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
  const [regionFilter, setRegionFilter] = useState<'ALL' | 'top5' | 'euro' | 'world'>('ALL');
  const [trendsCache, setTrendsCache] = useState<Record<string, LeagueTrendsResponse>>({});
  const [loading, setLoading] = useState(false);
  const [trendsError, setTrendsError] = useState<string | null>(null);
  const [patternSummary, setPatternSummary] = useState<PatternMatrixResponse | null>(null);
  const [simSummary, setSimSummary] = useState<SimulatorOverviewResponse | null>(null);

  const trends = trendsCache[selectedLeague] || null;

  useEffect(() => {
    api.getPatternMatrix({}).then(setPatternSummary).catch(() => {});
    api.getSimulatorOverview().then(setSimSummary).catch(() => {});
  }, []);

  useEffect(() => {
    if (!overview || overview.total_matches === 0) return;
    const validCodes = overview.leagues.map((l) => l.league_code);
    const target = validCodes.includes(selectedLeague) ? selectedLeague : validCodes[0];
    if (!target) return;
    if (target !== selectedLeague) {
      setSelectedLeague(target);
      return;
    }
    if (trendsCache[target]) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setTrendsError(null);
    api
      .getLeagueTrends(target)
      .then((res) => setTrendsCache((prev) => ({ ...prev, [target]: res })))
      .catch((err) => setTrendsError(err instanceof Error ? err.message : '載入失敗'))
      .finally(() => setLoading(false));
  }, [overview, selectedLeague, trendsCache]);

  if (!overview || overview.total_matches === 0) {
    return <EmptyDataBanner onSync={onSync} syncing={syncing} />;
  }

  const aCnt = patternSummary?.zheng_fan_summary.find((x) => x.label === 'A')?.matches ?? 0;
  const bCnt = patternSummary?.zheng_fan_summary.find((x) => x.label === 'B')?.matches ?? 0;
  const simSum = simSummary?.summary;

  const filteredLeagues = overview.leagues.filter((lg) => {
    if (regionFilter === 'ALL') return true;
    return lg.tier === regionFilter;
  });

  return (
    <div className="space-y-5">
      {/* AiScore-Inspired Executive KPI Row (NO 1X2/AH/OU Coverage!) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <KpiCard
          label="全球聯賽資料庫"
          value={overview.total_matches.toLocaleString()}
          sub={`覆蓋 ${overview.leagues.length} 個聯賽 · ${overview.seasons_available.length} 個球季`}
          tone="accent"
        />
        <KpiCard
          label="馬會原始盤樣本庫"
          value={(patternSummary?.summary.total_matches ?? 0).toLocaleString()}
          sub={`${patternSummary?.summary.leagues_count ?? 0} 個聯賽 · 已剔除打和數據`}
          tone="positive"
        />
        <KpiCard
          label="代碼 A / B 分佈"
          value={`A:${aCnt} / B:${bCnt}`}
          sub={`共 ${aCnt + bCnt} 場已標記原始盤代碼`}
        />
        <KpiCard
          label="模擬驗證命中率"
          value={
            simSum?.win_hit_rate_pct !== null && simSum?.win_hit_rate_pct !== undefined
              ? `${simSum.win_hit_rate_pct}%`
              : `${simSum?.pending_picks ?? 0} 待驗`
          }
          sub={
            simSum && simSum.verified_picks > 0
              ? `命中 ${simSum.win_hits}/${simSum.verified_picks} · A/B準度 ${simSum.code_accuracy_pct ?? '—'}%`
              : '上傳未來一日賽事開始實證'
          }
          tone="positive"
        />
      </div>

      {/* Quick Action Cards (Ask Image + Correlation Simulator — NO Walk-Forward Backtest!) */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
        <button
          onClick={() => onNavigate('patterns')}
          className="group text-left bg-gradient-to-br from-[#00d084]/15 via-[#121826] to-[#121826] border border-emerald-500/35 hover:border-emerald-400/70 rounded-2xl p-4 sm:p-5 transition cursor-pointer"
        >
          <div className="flex items-center justify-between">
            <div className="inline-flex items-center gap-2 text-emerald-400 text-xs font-bold uppercase tracking-wider">
              <Grid3X3 className="w-4 h-4" /> AI 盤路問圖 & A/B 判定
            </div>
            <ArrowRight className="w-4 h-4 text-emerald-400 group-hover:translate-x-1 transition" />
          </div>
          <h3 className="text-base sm:text-lg font-black text-slate-100 mt-1.5">
            上傳截圖 → 判定 A/B 代碼、上輪原始盤對比 & 勝率排行
          </h3>
          <p className="text-xs text-slate-400 mt-1 leading-relaxed">
            一次過分析圖中 6 場賽事，自動拉出主客隊上一場原始盤與 A/B 代碼，排出最高勝出機率賽事＋零誤差精確查盤。
          </p>
        </button>

        <button
          onClick={() => onNavigate('simulator')}
          className="group text-left bg-gradient-to-br from-amber-500/15 via-[#121826] to-[#121826] border border-amber-500/35 hover:border-amber-400/70 rounded-2xl p-4 sm:p-5 transition cursor-pointer"
        >
          <div className="flex items-center justify-between">
            <div className="inline-flex items-center gap-2 text-amber-400 text-xs font-bold uppercase tracking-wider">
              <FlaskConical className="w-4 h-4" /> Correlation Simulator
            </div>
            <ArrowRight className="w-4 h-4 text-amber-400 group-hover:translate-x-1 transition" />
          </div>
          <h3 className="text-base sm:text-lg font-black text-slate-100 mt-1.5">
            未來一日原始盤關聯模擬驗證器
          </h3>
          <p className="text-xs text-slate-400 mt-1 leading-relaxed">
            上傳未來一日賽事截圖鎖定盤前 A/B 判定與勝率，完場後一鍵核對真實賽果，實證原始盤關聯是否穩定有效。
          </p>
        </button>
      </div>

      {/* AiScore-Style Global League Browser & Standings Hub */}
      <div className="bg-[#121826] border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-black text-slate-100 inline-flex items-center gap-2">
              <Globe className="w-4 h-4 text-emerald-400" /> AiScore 風格聯賽積分榜 & 盤路戰力中心
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              點擊任何聯賽即時切換積分榜、主客勝率、讓球贏盤率（AH%）與近期 5 場走勢
            </p>
          </div>

          {/* Region Pills */}
          <div className="inline-flex bg-[#0a0e17] p-1 rounded-xl border border-slate-800 text-[11px] font-bold">
            {[
              { id: 'ALL', label: `全部 (${overview.leagues.length})` },
              { id: 'top5', label: '五大聯賽' },
              { id: 'euro', label: '歐洲各級' },
              { id: 'world', label: '日美南美' },
            ].map((rg) => (
              <button
                key={rg.id}
                type="button"
                onClick={() => setRegionFilter(rg.id as 'ALL' | 'top5' | 'euro' | 'world')}
                className={`px-2.5 py-1 rounded-lg cursor-pointer transition ${
                  regionFilter === rg.id
                    ? 'bg-emerald-500/20 text-emerald-300'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {rg.label}
              </button>
            ))}
          </div>
        </div>

        {/* Scrollable League Pills (like AiScore top league ribbon) */}
        <div className="flex flex-wrap gap-1.5">
          {filteredLeagues.map((lg) => (
            <button
              key={lg.league_code}
              onClick={() => setSelectedLeague(lg.league_code)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer border touch-manipulation ${
                selectedLeague === lg.league_code
                  ? 'bg-[#00d084]/20 text-emerald-300 border-emerald-500/55 shadow-sm shadow-emerald-500/15'
                  : 'bg-[#0a0e17] text-slate-400 border-slate-800 hover:text-slate-200'
              }`}
            >
              {lg.flag} {lg.short_zh}{' '}
              <span className="num text-[10px] opacity-70">({lg.matches})</span>
            </button>
          ))}
        </div>

        {trendsError ? (
          <div className="py-12 text-center text-rose-300 text-xs">
            載入聯賽數據出錯：{trendsError}
          </div>
        ) : loading || !trends ? (
          <div className="py-16 text-center text-slate-400 text-xs">載入聯賽積分榜及走勢數據中...</div>
        ) : (
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
            {/* AiScore-Style Standings & AH Win% Table */}
            <div className="xl:col-span-7 bg-[#0a0e17] border border-slate-800/90 rounded-xl p-3.5 sm:p-4 overflow-hidden">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-sm font-black text-slate-100 inline-flex items-center gap-1.5">
                  <Trophy className="w-4 h-4 text-amber-400" />
                  {trends.league.flag} {trends.league.short_zh} {trends.latest_season_label || ''} 戰力積分 & 讓球贏盤榜
                </h3>
                <button
                  onClick={() => onNavigate('explorer', selectedLeague)}
                  className="text-xs text-emerald-400 hover:text-emerald-300 font-bold cursor-pointer"
                >
                  深入球隊 →
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-[11px] text-slate-400 border-b border-slate-800">
                      <th className="py-2 text-left w-7">#</th>
                      <th className="py-2 text-left">球隊</th>
                      <th className="py-2 text-right">場</th>
                      <th className="py-2 text-right">得/失</th>
                      <th className="py-2 text-right">主勝%</th>
                      <th className="py-2 text-right">客勝%</th>
                      <th className="py-2 text-right">AH贏盤</th>
                      <th className="py-2 text-right">近5場</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {(trends.standings || []).slice(0, 14).map((row) => (
                      <tr
                        key={row.team}
                        onClick={() => onNavigate('explorer', selectedLeague, row.team)}
                        className="hover:bg-slate-800/45 cursor-pointer transition"
                      >
                        <td className="py-2 num">
                          <span
                            className={`inline-flex items-center justify-center w-5 h-5 rounded-md text-[10px] font-black ${
                              row.pos <= 4
                                ? 'bg-emerald-500/20 text-emerald-300'
                                : row.pos <= 6
                                ? 'bg-sky-500/20 text-sky-300'
                                : 'text-slate-500'
                            }`}
                          >
                            {row.pos}
                          </span>
                        </td>
                        <td className="py-2 font-bold text-slate-100 whitespace-nowrap">
                          {zhTeam(row.team)}
                          <span className="ml-1.5 num text-[10px] text-slate-500">Elo {row.elo}</span>
                        </td>
                        <td className="py-2 text-right num text-slate-400">{row.played}</td>
                        <td className="py-2 text-right num text-slate-300">
                          {row.gf}/{row.ga}
                        </td>
                        <td className="py-2 text-right num text-emerald-300 font-semibold">
                          {row.home_win_pct}%
                        </td>
                        <td className="py-2 text-right num text-sky-300 font-semibold">
                          {row.away_win_pct}%
                        </td>
                        <td className="py-2 text-right num">
                          {row.ah_cover_pct !== null ? (
                            <span
                              className={`px-1.5 py-0.5 rounded font-bold ${
                                row.ah_cover_pct >= 55
                                  ? 'bg-emerald-500/15 text-emerald-300'
                                  : row.ah_cover_pct <= 45
                                  ? 'bg-rose-500/15 text-rose-300'
                                  : 'text-slate-300'
                              }`}
                            >
                              {row.ah_cover_pct}%
                            </span>
                          ) : (
                            <span className="text-slate-600">—</span>
                          )}
                        </td>
                        <td className="py-2 text-right">
                          <FormStrip form={row.recent_form} max={5} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Multi-Season Trend Chart (AiScore Analytics Style) */}
            <div className="xl:col-span-5 bg-[#0a0e17] border border-slate-800/90 rounded-xl p-3.5 sm:p-4 flex flex-col">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-sm font-black text-slate-100">
                  歷季主勝% / 大球2.5% / 場均入球走勢
                </h3>
              </div>
              <div className="h-72 flex-1">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={trends.seasons}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                    <XAxis dataKey="label" stroke="#64748b" fontSize={10} />
                    <YAxis yAxisId="pct" stroke="#64748b" fontSize={10} domain={[0, 80]} unit="%" />
                    <YAxis yAxisId="goals" orientation="right" stroke="#38bdf8" fontSize={10} domain={[1.5, 4.0]} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#121826',
                        borderColor: '#334155',
                        borderRadius: '10px',
                        fontSize: '12px',
                      }}
                    />
                    <Legend wrapperStyle={{ fontSize: '11px' }} />
                    <Bar yAxisId="pct" dataKey="home_win_pct" name="主勝%" fill="#00d084" radius={[4, 4, 0, 0]} maxBarSize={20} />
                    <Bar yAxisId="pct" dataKey="away_win_pct" name="客勝%" fill="#38bdf8" radius={[4, 4, 0, 0]} maxBarSize={20} />
                    <Bar yAxisId="pct" dataKey="over25_pct" name="大球2.5%" fill="#f59e0b" radius={[4, 4, 0, 0]} maxBarSize={20} />
                    <Line yAxisId="goals" type="monotone" dataKey="avg_goals" name="場均入球" stroke="#a855f7" strokeWidth={2.5} dot={{ r: 3 }} />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
