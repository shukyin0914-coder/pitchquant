import React, { useEffect, useState } from 'react';
import { Layers, Search, Shield, TrendingUp } from 'lucide-react';
import { api } from '../api';
import type { AbDeepBreakdownResponse } from '../types';

type SubTab = 'league' | 'odds' | 'team';

export const AbBreakdownPanel: React.FC = () => {
  const [data, setData] = useState<AbDeepBreakdownResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [subTab, setSubTab] = useState<SubTab>('league');

  // Search / filters
  const [lgQuery, setLgQuery] = useState('');
  const [catFilter, setCatFilter] = useState('ALL');
  const [teamQuery, setTeamQuery] = useState('');
  const [teamBias, setTeamBias] = useState<'ALL' | 'A' | 'B'>('ALL');
  const [oddsLineQuery, setOddsLineQuery] = useState('');

  useEffect(() => {
    setLoading(true);
    api
      .getAbBreakdown()
      .then(setData)
      .catch(console.error)
      .finally(() => setLoading(false));
  }, []);

  if (loading || !data) {
    return <div className="py-12 text-center text-xs text-slate-400">載入 A 盤 / B 盤三維深度細分數據中...</div>;
  }

  return (
    <div className="space-y-4">
      {/* Sub-tab Switcher: League Type / Odds / Team */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="grid grid-cols-3 gap-1.5 bg-[#0a0e17] p-1 rounded-xl border border-slate-800 flex-1 max-w-xl">
          {[
            { id: 'league', label: '聯賽種類', icon: Layers },
            { id: 'odds', label: '賠率 / 水位', icon: TrendingUp },
            { id: 'team', label: '隊伍檔案', icon: Shield },
          ].map((t) => {
            const Icon = t.icon;
            const active = subTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setSubTab(t.id as SubTab)}
                className={`inline-flex items-center justify-center gap-1.5 py-2 px-2 rounded-lg text-xs font-bold cursor-pointer touch-manipulation transition border ${
                  active
                    ? 'bg-amber-500/20 text-amber-300 border-amber-500/45'
                    : 'text-slate-400 border-transparent hover:text-slate-200'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>
        <span className="text-[11px] text-slate-400 num">
          共分析 {data.total_labeled_matches} 場已標記 A/B 決出勝負賽事
        </span>
      </div>

      {/* ================= SUB-TAB 1: BY LEAGUE CATEGORY & LEAGUE ================= */}
      {subTab === 'league' && (
        <div className="space-y-4">
          {/* League Category Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {data.by_category.map((cat) => (
              <button
                key={cat.name}
                type="button"
                onClick={() => setCatFilter(catFilter === cat.name ? 'ALL' : cat.name)}
                className={`text-left p-3 rounded-xl border transition cursor-pointer touch-manipulation ${
                  catFilter === cat.name
                    ? 'bg-amber-500/12 border-amber-400/60'
                    : 'bg-[#0a0e17] border-slate-800 hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-black text-slate-100">{cat.name}</span>
                  <span className="num text-[11px] text-slate-400">{cat.total} 場</span>
                </div>
                <div className="mt-2 h-2 rounded-full bg-slate-800 overflow-hidden flex">
                  <div className="h-full bg-amber-400" style={{ width: `${cat.a_share_pct}%` }} />
                  <div className="h-full bg-violet-400" style={{ width: `${cat.b_share_pct}%` }} />
                </div>
                <div className="mt-1.5 flex items-center justify-between text-[11px] num">
                  <span className="text-amber-300 font-bold">
                    A {cat.a_share_pct}% ({cat.a_count})
                  </span>
                  <span className="text-violet-300 font-bold">
                    B {cat.b_share_pct}% ({cat.b_count})
                  </span>
                </div>
                <div className="mt-1 flex items-center justify-between text-[10px] num text-slate-400">
                  <span>A盤主勝 {cat.a_home_pct !== null ? `${cat.a_home_pct}%` : '—'}</span>
                  <span>B盤主勝 {cat.b_home_pct !== null ? `${cat.b_home_pct}%` : '—'}</span>
                </div>
              </button>
            ))}
          </div>

          {/* Search Specific League */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={lgQuery}
                onChange={(e) => setLgQuery(e.target.value)}
                placeholder="搜尋聯賽（如 英超、日本、美職、德國、墨西哥...）"
                className="w-full bg-[#0a0e17] border border-slate-700 rounded-xl pl-8 pr-3 py-2 text-xs text-slate-100 placeholder:text-slate-500"
              />
            </div>
            {catFilter !== 'ALL' && (
              <button
                type="button"
                onClick={() => setCatFilter('ALL')}
                className="px-3 py-2 rounded-xl bg-slate-800 text-amber-300 text-xs font-bold cursor-pointer"
              >
                顯示全部種類 ({catFilter} ×)
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {data.by_league
              .filter((x) => (catFilter === 'ALL' ? true : x.category === catFilter))
              .filter((x) =>
                lgQuery.trim() ? x.name.toLowerCase().includes(lgQuery.trim().toLowerCase()) : true
              )
              .slice(0, 40)
              .map((lg) => (
                <div
                  key={lg.name}
                  className="bg-[#0a0e17] border border-slate-800 rounded-xl p-3 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="text-xs font-black text-slate-100">{lg.name}</span>
                      <span className="ml-1.5 text-[10px] text-slate-500">{lg.category}</span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span
                        className={`px-2 py-0.5 rounded-md text-[10px] font-black num border ${
                          lg.dominant_code === 'A'
                            ? 'bg-amber-500/20 text-amber-300 border-amber-500/45'
                            : 'bg-violet-500/20 text-violet-300 border-violet-500/45'
                        }`}
                      >
                        偏向 {lg.dominant_code} ({Math.max(lg.a_share_pct, lg.b_share_pct)}%)
                      </span>
                      <span className="num text-[11px] text-slate-400">{lg.total}場</span>
                    </div>
                  </div>
                  <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden flex">
                    <div className="h-full bg-amber-400" style={{ width: `${lg.a_share_pct}%` }} />
                    <div className="h-full bg-violet-400" style={{ width: `${lg.b_share_pct}%` }} />
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-[11px] num">
                    <div className="bg-[#121826] rounded-lg px-2.5 py-1.5 border border-amber-500/20">
                      <span className="text-amber-300 font-bold">A 盤 ({lg.a_count}場)</span>
                      <div className="text-slate-300 mt-0.5">
                        主勝 {lg.a_home_win} · 客勝 {lg.a_away_win}
                        {lg.a_home_pct !== null && (
                          <span className="ml-1 text-emerald-400 font-bold">
                            (主{lg.a_home_pct}%)
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="bg-[#121826] rounded-lg px-2.5 py-1.5 border border-violet-500/20">
                      <span className="text-violet-300 font-bold">B 盤 ({lg.b_count}場)</span>
                      <div className="text-slate-300 mt-0.5">
                        主勝 {lg.b_home_win} · 客勝 {lg.b_away_win}
                        {lg.b_home_pct !== null && (
                          <span className="ml-1 text-sky-400 font-bold">
                            (主{lg.b_home_pct}%)
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              ))}
          </div>
        </div>
      )}

      {/* ================= SUB-TAB 2: BY ODDS BAND & EXACT ODDS ================= */}
      {subTab === 'odds' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
            {data.by_odds_band.map((ob) => {
              const aBetter = ob.a_win_pct >= ob.b_win_pct;
              return (
                <div
                  key={ob.band}
                  className="bg-[#0a0e17] border border-slate-800 rounded-xl p-3 space-y-2"
                >
                  <div className="text-xs font-black text-slate-100">{ob.band}</div>
                  <div className="space-y-1.5 text-xs num">
                    <div className="flex items-center justify-between">
                      <span className="text-amber-300 font-bold">A 盤</span>
                      <span className={aBetter ? 'text-emerald-400 font-black' : 'text-slate-300'}>
                        {ob.a_win_pct}% ({ob.a_win}/{ob.a_total})
                      </span>
                    </div>
                    <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
                      <div className="h-full bg-amber-400" style={{ width: `${ob.a_win_pct}%` }} />
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-violet-300 font-bold">B 盤</span>
                      <span className={!aBetter ? 'text-emerald-400 font-black' : 'text-slate-300'}>
                        {ob.b_win_pct}% ({ob.b_win}/{ob.b_total})
                      </span>
                    </div>
                    <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
                      <div className="h-full bg-violet-400" style={{ width: `${ob.b_win_pct}%` }} />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={oddsLineQuery}
              onChange={(e) => setOddsLineQuery(e.target.value)}
              placeholder="篩選精確盤口或賠率（如 -0.5/-1、1.91、0/+0.5...）"
              className="w-full bg-[#0a0e17] border border-slate-700 rounded-xl pl-8 pr-3 py-2 text-xs num text-slate-100 placeholder:text-slate-500"
            />
          </div>

          <div className="overflow-x-auto bg-[#0a0e17] border border-slate-800 rounded-xl">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-[11px] text-slate-400 border-b border-slate-800 bg-[#151d2e]">
                  <th className="py-2.5 px-3 text-left">盤口 @ 精確賠率</th>
                  <th className="py-2.5 px-2 text-center">樣本</th>
                  <th className="py-2.5 px-2 text-center">主導</th>
                  <th className="py-2.5 px-3 text-right text-amber-300">A 盤勝率</th>
                  <th className="py-2.5 px-3 text-right text-violet-300">B 盤勝率</th>
                  <th className="py-2.5 px-3 text-right">A/B 分化差</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {data.by_exact_odds
                  .filter((r) => {
                    const q = oddsLineQuery.trim();
                    if (!q) return true;
                    return `${r.line}@${r.odds_str}`.includes(q);
                  })
                  .slice(0, 60)
                  .map((r) => (
                    <tr key={`${r.line}_${r.odds_str}`} className="hover:bg-slate-800/35">
                      <td className="py-2 px-3 num font-black text-slate-100 whitespace-nowrap">
                        [{r.line}] @{r.odds_str}
                      </td>
                      <td className="py-2 px-2 text-center num text-slate-400">{r.total}</td>
                      <td className="py-2 px-2 text-center">
                        <span
                          className={`px-1.5 py-0.5 rounded font-black text-[10px] border ${
                            r.dominant_code === 'A'
                              ? 'bg-amber-500/20 text-amber-300 border-amber-500/45'
                              : 'bg-violet-500/20 text-violet-300 border-violet-500/45'
                          }`}
                        >
                          {r.dominant_code}
                        </span>
                      </td>
                      <td className="py-2 px-3 text-right num whitespace-nowrap">
                        {r.a_win_pct !== null ? (
                          <span className={r.a_win_pct >= 60 ? 'text-emerald-400 font-bold' : 'text-slate-300'}>
                            {r.a_win_pct}% ({r.a_win}/{r.a_total})
                          </span>
                        ) : (
                          <span className="text-slate-600">—</span>
                        )}
                      </td>
                      <td className="py-2 px-3 text-right num whitespace-nowrap">
                        {r.b_win_pct !== null ? (
                          <span className={r.b_win_pct >= 60 ? 'text-emerald-400 font-bold' : 'text-slate-300'}>
                            {r.b_win_pct}% ({r.b_win}/{r.b_total})
                          </span>
                        ) : (
                          <span className="text-slate-600">—</span>
                        )}
                      </td>
                      <td className="py-2 px-3 text-right num">
                        {r.ab_gap_pct >= 20 ? (
                          <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 font-black">
                            ⚡ {r.ab_gap_pct}%
                          </span>
                        ) : r.ab_gap_pct > 0 ? (
                          <span className="text-slate-400">{r.ab_gap_pct}%</span>
                        ) : (
                          <span className="text-slate-600">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ================= SUB-TAB 3: BY TEAM A/B PROFILE ================= */}
      {subTab === 'team' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={teamQuery}
                onChange={(e) => setTeamQuery(e.target.value)}
                placeholder="搜尋隊伍（如 車路士、曼城、貝迪斯、大阪櫻花、利物浦...）"
                className="w-full bg-[#0a0e17] border border-slate-700 rounded-xl pl-8 pr-3 py-2 text-xs text-slate-100 placeholder:text-slate-500"
              />
            </div>
            <div className="inline-flex bg-[#0a0e17] p-1 rounded-xl border border-slate-800 text-xs font-bold">
              {[
                { id: 'ALL', label: '全部' },
                { id: 'A', label: '偏向 A 盤' },
                { id: 'B', label: '偏向 B 盤' },
              ].map((b) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => setTeamBias(b.id as 'ALL' | 'A' | 'B')}
                  className={`px-2.5 py-1 rounded-lg cursor-pointer ${
                    teamBias === b.id ? 'bg-amber-500/20 text-amber-300' : 'text-slate-400'
                  }`}
                >
                  {b.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {data.by_team
              .filter((t) => (teamBias === 'ALL' ? true : t.dominant_code === teamBias))
              .filter((t) =>
                teamQuery.trim()
                  ? t.team.toLowerCase().includes(teamQuery.trim().toLowerCase()) ||
                    t.league.toLowerCase().includes(teamQuery.trim().toLowerCase())
                  : true
              )
              .slice(0, 60)
              .map((t) => (
                <div
                  key={t.team}
                  className="bg-[#0a0e17] border border-slate-800 rounded-xl p-3 space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-black text-slate-100 truncate">{t.team}</div>
                      <div className="text-[10px] text-slate-400 truncate">
                        {t.league} · {t.total} 場
                      </div>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-md text-[11px] font-black num border shrink-0 ${
                        t.dominant_code === 'A'
                          ? 'bg-amber-500/20 text-amber-300 border-amber-500/45'
                          : 'bg-violet-500/20 text-violet-300 border-violet-500/45'
                      }`}
                    >
                      {t.dominant_code} {t.dominant_share_pct}%
                    </span>
                  </div>

                  <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden flex">
                    <div className="h-full bg-amber-400" style={{ width: `${t.a_share_pct}%` }} />
                    <div className="h-full bg-violet-400" style={{ width: `${t.b_share_pct}%` }} />
                  </div>

                  <div className="flex items-center justify-between text-[11px] num text-slate-300">
                    <span>
                      <span className="text-amber-300 font-bold">A</span> 勝 {t.a_win}/{t.a_count}
                      {t.a_win_pct !== null ? ` (${t.a_win_pct}%)` : ''}
                    </span>
                    <span>
                      <span className="text-violet-300 font-bold">B</span> 勝 {t.b_win}/{t.b_count}
                      {t.b_win_pct !== null ? ` (${t.b_win_pct}%)` : ''}
                    </span>
                  </div>

                  <div className="flex items-center gap-1 text-[10px] text-slate-400 pt-1 border-t border-slate-800/70">
                    <span>近期：</span>
                    {t.recent_codes.map((c, idx) => (
                      <span
                        key={idx}
                        className={`px-1.5 py-0.5 rounded font-black border ${
                          c === 'A'
                            ? 'bg-amber-500/20 text-amber-300 border-amber-500/45'
                            : 'bg-violet-500/20 text-violet-300 border-violet-500/45'
                        }`}
                      >
                        {c}
                      </span>
                    ))}
                  </div>
                </div>
              ))}
          </div>
        </div>
      )}
    </div>
  );
};
