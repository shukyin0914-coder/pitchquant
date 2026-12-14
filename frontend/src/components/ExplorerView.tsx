import React, { useEffect, useState } from 'react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Activity, Shield } from 'lucide-react';
import { api } from '../api';
import { zhTeam } from '../teamZh';
import type { OverviewResponse, TeamProfileResponse } from '../types';
import { EmptyDataBanner, FormStrip, KpiCard, OutcomeBadge } from './FormBadges';

interface Props {
  overview: OverviewResponse | null;
  initialLeague?: string;
  initialTeam?: string;
  onSync: () => void;
  syncing: boolean;
}

export const ExplorerView: React.FC<Props> = ({
  overview,
  initialLeague,
  initialTeam,
  onSync,
  syncing,
}) => {
  const [league, setLeague] = useState(initialLeague || 'E0');
  const [teams, setTeams] = useState<string[]>([]);
  const [team, setTeam] = useState(initialTeam || '');
  const [profile, setProfile] = useState<TeamProfileResponse | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!overview || overview.total_matches === 0) return;
    const valid = overview.leagues.map((l) => l.league_code);
    const target = valid.includes(league) ? league : valid[0];
    if (!target) return;
    if (target !== league) {
      setLeague(target);
      return;
    }
    api.getLeagueTeams(target).then((res) => {
      const list = res.active_teams.length ? res.active_teams : res.all_teams;
      setTeams(res.all_teams);
      if (initialTeam && res.all_teams.includes(initialTeam)) {
        setTeam(initialTeam);
      } else if (!res.all_teams.includes(team) && list.length > 0) {
        setTeam(list[0]);
      }
    });
  }, [overview, league, initialTeam]);

  useEffect(() => {
    if (!league || !team) return;
    setLoading(true);
    api
      .getTeamProfile(league, team)
      .then(setProfile)
      .catch(console.error)
      .finally(() => setLoading(false));
  }, [league, team]);

  if (!overview || overview.total_matches === 0) {
    return <EmptyDataBanner onSync={onSync} syncing={syncing} />;
  }

  return (
    <div className="space-y-6">
      {/* Selector Bar */}
      <div className="bg-[#0f172a] border border-slate-800 rounded-2xl p-4 flex flex-wrap items-center gap-4">
        <div className="flex items-center gap-2">
          <Shield className="w-5 h-5 text-sky-400" />
          <span className="font-bold text-sm text-slate-100">球隊深度數據庫</span>
        </div>
        <select
          value={league}
          onChange={(e) => setLeague(e.target.value)}
          className="bg-[#0b1120] border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-100"
        >
          {overview.leagues.map((lg) => (
            <option key={lg.league_code} value={lg.league_code}>
              {lg.flag} {lg.zh_name}
            </option>
          ))}
        </select>
        <select
          value={team}
          onChange={(e) => setTeam(e.target.value)}
          className="bg-[#0b1120] border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-100 min-w-44"
        >
          {teams.map((t) => (
            <option key={t} value={t}>
              {zhTeam(t)}
            </option>
          ))}
        </select>
        {profile && (
          <div className="ml-auto flex items-center gap-3 text-xs">
            <span className="text-slate-400">近期 10 場走勢：</span>
            <FormStrip form={profile.last_10.form} max={10} />
          </div>
        )}
      </div>

      {loading || !profile ? (
        <div className="py-16 text-center text-slate-400 text-sm">載入球隊多年歷史數據中...</div>
      ) : (
        <>
          {/* KPIs */}
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3.5">
            <KpiCard
              label="最新 Elo 評分"
              value={profile.current_elo.toFixed(1)}
              sub={`進攻 ${profile.strength.attack_index || '-'} · 防守 ${profile.strength.defense_index || '-'}`}
              tone="accent"
            />
            <KpiCard
              label="歷季場均得分 (PPG)"
              value={profile.overall.ppg.toFixed(2)}
              sub={`主場 ${profile.home.ppg.toFixed(2)} · 客場 ${profile.away.ppg.toFixed(2)}`}
              tone="positive"
            />
            <KpiCard
              label="大球 Over 2.5 比例"
              value={`${profile.overall.over25_pct.toFixed(1)}%`}
              sub={`主場 ${profile.home.over25_pct}% · 客場 ${profile.away.over25_pct}%`}
            />
            <KpiCard
              label="雙方入球 BTTS 比例"
              value={`${profile.overall.btts_pct.toFixed(1)}%`}
              sub={`零封率 ${profile.overall.clean_sheet_pct}%`}
            />
            <KpiCard
              label="讓球盤贏盤率 (AH Cover)"
              value={profile.overall.ah_cover_pct !== null ? `${profile.overall.ah_cover_pct.toFixed(1)}%` : '—'}
              sub={`主場 ${profile.home.ah_cover_pct ?? '-'}% · 客場 ${profile.away.ah_cover_pct ?? '-'}%`}
              tone={(profile.overall.ah_cover_pct || 50) >= 50 ? 'positive' : 'negative'}
            />
          </div>

          {/* HKJC Opening Odds & A/B History Card (AiScore Style) */}
          {profile.hkjc_history && profile.hkjc_history.length > 0 && (
            <div className="bg-[#121826] border border-amber-500/30 rounded-2xl p-4 sm:p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-black text-amber-300">
                    {zhTeam(profile.team)} 馬會歷史原始盤 & A/B 代碼紀錄 ({profile.hkjc_history.length} 場)
                  </h3>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    檢視呢隊波過去每一次開出嘅原始讓球盤、賠率、A/B 代碼及最終有冇勝出（剔 ✓）
                  </p>
                </div>
                <div className="flex items-center gap-1">
                  <span className="text-[11px] text-slate-400 mr-1">近期 A/B：</span>
                  {profile.hkjc_history
                    .filter((h) => h.code)
                    .slice(0, 6)
                    .map((h, i) => (
                      <span
                        key={i}
                        className={`px-2 py-0.5 rounded-md text-[11px] font-black border ${
                          h.code === 'A'
                            ? 'bg-amber-500/20 text-amber-300 border-amber-500/45'
                            : 'bg-violet-500/20 text-violet-300 border-violet-500/45'
                        }`}
                      >
                        {h.code}
                      </span>
                    ))}
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {profile.hkjc_history.slice(0, 10).map((h, idx) => (
                  <div
                    key={idx}
                    className={`p-2.5 rounded-xl border text-xs flex items-center justify-between gap-2 ${
                      h.won
                        ? 'bg-emerald-500/10 border-emerald-500/35'
                        : 'bg-[#0a0e17] border-slate-800'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-[10px] text-slate-400 num">
                        {h.date} · {h.league} · {h.side}
                      </div>
                      <div className="font-bold text-slate-100 mt-0.5 truncate">
                        [{h.line}]@{h.odds.toFixed(2)}{' '}
                        <span className="text-slate-500 font-normal">
                          vs {h.opponent} ([{h.opp_line}]@{h.opp_odds.toFixed(2)})
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {h.code && (
                        <span
                          className={`px-1.5 py-0.5 rounded font-black text-[11px] border ${
                            h.code === 'A'
                              ? 'bg-amber-500/20 text-amber-300 border-amber-500/45'
                              : 'bg-violet-500/20 text-violet-300 border-violet-500/45'
                          }`}
                        >
                          {h.code}
                        </span>
                      )}
                      <span
                        className={`px-2 py-0.5 rounded font-black text-[11px] ${
                          h.won
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'bg-rose-500/15 text-rose-300'
                        }`}
                      >
                        {h.won ? '✓勝出' : '✗未過'}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Multi-year Elo Curve */}
          <div className="bg-[#0f172a] border border-slate-800 rounded-2xl p-5">
            <h3 className="text-sm font-bold text-slate-100 inline-flex items-center gap-2 mb-3">
              <Activity className="w-4 h-4 text-sky-400" />
              {zhTeam(profile.team)} 多年 Elo 實力走勢圖 ({profile.overall.played} 場)
            </h3>
            <div className="h-64 bg-[#0b1120] border border-slate-800/80 rounded-xl p-3">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={profile.elo_history}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                  <XAxis dataKey="date" stroke="#64748b" fontSize={10} minTickGap={40} />
                  <YAxis stroke="#64748b" fontSize={11} domain={['auto', 'auto']} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0f172a',
                      borderColor: '#334155',
                      borderRadius: '10px',
                      fontSize: '12px',
                    }}
                    formatter={(v: number) => [v.toFixed(1), 'Elo 評分']}
                  />
                  <Line type="monotone" dataKey="rating" stroke="#38bdf8" strokeWidth={2} dot={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Season Breakdown & Recent 20 Matches */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
            <div className="xl:col-span-6 bg-[#0f172a] border border-slate-800 rounded-2xl p-5">
              <h3 className="text-sm font-bold text-slate-100 mb-3">歷季分季表現</h3>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-slate-400 border-b border-slate-800">
                      <th className="py-2 text-left">球季</th>
                      <th className="py-2 text-right">勝-和-負</th>
                      <th className="py-2 text-right">場均分</th>
                      <th className="py-2 text-right">入/失</th>
                      <th className="py-2 text-right">大2.5%</th>
                      <th className="py-2 text-right">BTTS%</th>
                      <th className="py-2 text-right">亞盤贏盤%</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {profile.season_breakdown.map((sn) => (
                      <tr key={sn.season} className="hover:bg-slate-800/35">
                        <td className="py-2 num font-semibold text-slate-100">{sn.label}</td>
                        <td className="py-2 text-right num text-slate-300">
                          {sn.wins}-{sn.draws}-{sn.losses}
                        </td>
                        <td className="py-2 text-right num font-bold text-sky-300">{sn.ppg.toFixed(2)}</td>
                        <td className="py-2 text-right num text-slate-300">
                          {sn.gf_pg.toFixed(2)}/{sn.ga_pg.toFixed(2)}
                        </td>
                        <td className="py-2 text-right num text-amber-300">{sn.over25_pct}%</td>
                        <td className="py-2 text-right num text-slate-300">{sn.btts_pct}%</td>
                        <td
                          className={`py-2 text-right num font-semibold ${
                            (sn.ah_cover_pct || 50) >= 50 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {sn.ah_cover_pct !== null ? `${sn.ah_cover_pct}%` : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="xl:col-span-6 bg-[#0f172a] border border-slate-800 rounded-2xl p-5">
              <h3 className="text-sm font-bold text-slate-100 mb-3">最近 20 場賽果及盤路</h3>
              <div className="overflow-x-auto max-h-80 overflow-y-auto">
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-[#0f172a]">
                    <tr className="text-slate-400 border-b border-slate-800">
                      <th className="py-2 text-left">日期</th>
                      <th className="py-2 text-center">主/客</th>
                      <th className="py-2 text-left">對手</th>
                      <th className="py-2 text-center">比數</th>
                      <th className="py-2 text-right">盤口</th>
                      <th className="py-2 text-right">亞盤結果</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/50">
                    {profile.recent_matches.map((rm, i) => (
                      <tr key={i} className="hover:bg-slate-800/35">
                        <td className="py-1.5 num text-slate-400">{rm.date}</td>
                        <td className="py-1.5 text-center text-slate-300">{rm.venue}</td>
                        <td className="py-1.5 text-slate-100 font-medium">{zhTeam(rm.opponent)}</td>
                        <td className="py-1.5 text-center num font-bold text-slate-100">{rm.score}</td>
                        <td className="py-1.5 text-right num text-slate-400">
                          {rm.ah_line !== null ? (rm.ah_line > 0 ? `+${rm.ah_line}` : rm.ah_line) : '—'}
                        </td>
                        <td className="py-1.5 text-right">
                          {rm.ah_result ? <OutcomeBadge outcome={rm.ah_result} /> : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
