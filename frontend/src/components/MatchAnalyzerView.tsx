import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  BookmarkPlus,
  CheckCircle2,
  Flame,
  History,
  Sparkles,
  Target,
} from 'lucide-react';
import { api } from '../api';
import type { MarketEvaluation, MatchPredictResponse, OverviewResponse } from '../types';
import { EmptyDataBanner, FormStrip, GradeBadge } from './FormBadges';

interface Props {
  overview: OverviewResponse | null;
  initialLeague?: string;
  onSync: () => void;
  syncing: boolean;
}

const AH_LINES = [
  -2.0, -1.75, -1.5, -1.25, -1.0, -0.75, -0.5, -0.25, 0.0, 0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0,
];

export const MatchAnalyzerView: React.FC<Props> = ({
  overview,
  initialLeague,
  onSync,
  syncing,
}) => {
  const [league, setLeague] = useState(initialLeague || 'E0');
  const [teams, setTeams] = useState<string[]>([]);
  const [homeTeam, setHomeTeam] = useState('');
  const [awayTeam, setAwayTeam] = useState('');

  // Odds inputs for all 4 markets
  const [oddsH, setOddsH] = useState('');
  const [oddsD, setOddsD] = useState('');
  const [oddsA, setOddsA] = useState('');
  const [oddsOver, setOddsOver] = useState('');
  const [oddsUnder, setOddsUnder] = useState('');
  const [ahLine, setAhLine] = useState<string>('');
  const [oddsAhH, setOddsAhH] = useState('');
  const [oddsAhA, setOddsAhA] = useState('');
  const [oddsBttsY, setOddsBttsY] = useState('');
  const [oddsBttsN, setOddsBttsN] = useState('');

  const [bankroll, setBankroll] = useState(10000);
  const [kellyFrac, setKellyFrac] = useState(0.25);

  const [recentFixtures, setRecentFixtures] = useState<
    {
      match_date: string;
      home_team: string;
      away_team: string;
      fthg: number;
      ftag: number;
      avgh: number | null;
      avgd: number | null;
      avga: number | null;
      avg_over25: number | null;
      avg_under25: number | null;
      ah_line: number | null;
      avg_ahh: number | null;
      avg_aha: number | null;
    }[]
  >([]);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<MatchPredictResponse | null>(null);
  const [savedKeys, setSavedKeys] = useState<Record<string, boolean>>({});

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
      const list = res.active_teams.length >= 2 ? res.active_teams : res.all_teams;
      setTeams(list);
      if (list.length >= 2) {
        setHomeTeam(list[0]);
        setAwayTeam(list[1]);
      }
    });
    api.getLeagueRecentMatches(target, 12).then((res) => setRecentFixtures(res.matches));
  }, [overview, league]);

  if (!overview || overview.total_matches === 0) {
    return <EmptyDataBanner onSync={onSync} syncing={syncing} />;
  }

  const numOrNull = (s: string) => {
    const v = parseFloat(s);
    return Number.isFinite(v) && v > 1.0 ? v : null;
  };

  const runAnalysis = async (override?: {
    home?: string;
    away?: string;
    oh?: string;
    od?: string;
    oa?: string;
    oo?: string;
    ou?: string;
    ahl?: string;
    ahh?: string;
    aha?: string;
    by?: string;
    bn?: string;
  }) => {
    const hT = override?.home ?? homeTeam;
    const aT = override?.away ?? awayTeam;
    if (!hT || !aT || hT === aT) {
      setError('請選擇兩隊不同嘅主客隊');
      return;
    }
    setError(null);
    setLoading(true);
    setSavedKeys({});
    try {
      const ahlVal = override?.ahl !== undefined ? override.ahl : ahLine;
      const parsedAhLine = ahlVal !== '' && Number.isFinite(parseFloat(ahlVal)) ? parseFloat(ahlVal) : null;
      const res = await api.predictMatch({
        league_code: league,
        home_team: hT,
        away_team: aT,
        odds_1x2: {
          home: numOrNull(override?.oh ?? oddsH),
          draw: numOrNull(override?.od ?? oddsD),
          away: numOrNull(override?.oa ?? oddsA),
        },
        odds_ou25: {
          over: numOrNull(override?.oo ?? oddsOver),
          under: numOrNull(override?.ou ?? oddsUnder),
        },
        ah_line: parsedAhLine,
        odds_ah: {
          home: numOrNull(override?.ahh ?? oddsAhH),
          away: numOrNull(override?.aha ?? oddsAhA),
        },
        odds_btts: {
          yes: numOrNull(override?.by ?? oddsBttsY),
          no: numOrNull(override?.bn ?? oddsBttsN),
        },
        bankroll,
        kelly_fraction: kellyFrac,
      });
      setResult(res);
      if (parsedAhLine === null) {
        setAhLine(String(res.selected_ah_line));
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : '分析失敗');
    } finally {
      setLoading(false);
    }
  };

  const loadSampleFixture = (idxStr: string) => {
    const idx = parseInt(idxStr, 10);
    if (Number.isNaN(idx) || !recentFixtures[idx]) return;
    const fx = recentFixtures[idx];
    const oh = fx.avgh ? fx.avgh.toFixed(2) : '';
    const od = fx.avgd ? fx.avgd.toFixed(2) : '';
    const oa = fx.avga ? fx.avga.toFixed(2) : '';
    const oo = fx.avg_over25 ? fx.avg_over25.toFixed(2) : '';
    const ou = fx.avg_under25 ? fx.avg_under25.toFixed(2) : '';
    const ahl = fx.ah_line !== null ? String(fx.ah_line) : '';
    const ahh = fx.avg_ahh ? fx.avg_ahh.toFixed(2) : '';
    const aha = fx.avg_aha ? fx.avg_aha.toFixed(2) : '';
    setHomeTeam(fx.home_team);
    setAwayTeam(fx.away_team);
    setOddsH(oh);
    setOddsD(od);
    setOddsA(oa);
    setOddsOver(oo);
    setOddsUnder(ou);
    setAhLine(ahl);
    setOddsAhH(ahh);
    setOddsAhA(aha);
    setOddsBttsY('1.82');
    setOddsBttsN('1.95');
    runAnalysis({
      home: fx.home_team,
      away: fx.away_team,
      oh,
      od,
      oa,
      oo,
      ou,
      ahl,
      ahh,
      aha,
      by: '1.82',
      bn: '1.95',
    });
  };

  const handleTrackBet = async (ev: MarketEvaluation) => {
    if (!result || !ev.bookie_odds) return;
    const key = `${ev.market}_${ev.selection}`;
    try {
      await api.createBet({
        match_date: new Date().toISOString().slice(0, 10),
        league_code: league,
        home_team: result.home_team,
        away_team: result.away_team,
        market: ev.market,
        selection: ev.selection_label,
        line: ev.line,
        odds: ev.bookie_odds,
        model_prob: ev.model_prob,
        ev_pct: ev.ev_pct,
        stake: ev.recommended_stake > 0 ? ev.recommended_stake : 100,
        notes: `Grade ${ev.grade} | Fair ${ev.fair_odds}`,
      });
      setSavedKeys((prev) => ({ ...prev, [key]: true }));
    } catch (e) {
      console.error(e);
    }
  };

  return (
    <div className="space-y-6">
      {/* Match Selector & Odds Input Panel */}
      <div className="bg-[#0f172a] border border-slate-800 rounded-2xl p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-slate-100 inline-flex items-center gap-2">
              <Target className="w-5 h-5 text-sky-400" />
              賽事全盤口量化分析 & Value Bet 推介
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              輸入足智彩或外圍莊家賠率（可只填部分盤口），系統自動計算模型公平賠率、EV% 同建議注碼
            </p>
          </div>
          {recentFixtures.length > 0 && (
            <select
              defaultValue=""
              onChange={(e) => loadSampleFixture(e.target.value)}
              className="bg-[#0b1120] border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-sky-300 cursor-pointer"
            >
              <option value="">⚡ 快速載入近期真實賽事及賠率作測試...</option>
              {recentFixtures.map((fx, i) => (
                <option key={i} value={i}>
                  {fx.match_date} · {fx.home_team} vs {fx.away_team} (參考賠率 {fx.avgh?.toFixed(2) || '-'})
                </option>
              ))}
            </select>
          )}
        </div>

        {/* League & Teams Selection */}
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">聯賽</label>
            <select
              value={league}
              onChange={(e) => setLeague(e.target.value)}
              className="w-full bg-[#0b1120] border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100"
            >
              {overview.leagues.map((lg) => (
                <option key={lg.league_code} value={lg.league_code}>
                  {lg.flag} {lg.zh_name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">主隊 (Home Team)</label>
            <select
              value={homeTeam}
              onChange={(e) => setHomeTeam(e.target.value)}
              className="w-full bg-[#0b1120] border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100"
            >
              {teams.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">客隊 (Away Team)</label>
            <select
              value={awayTeam}
              onChange={(e) => setAwayTeam(e.target.value)}
              className="w-full bg-[#0b1120] border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100"
            >
              {teams.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">本金 ($) / 凱利倍數</label>
            <div className="flex gap-1.5">
              <input
                type="number"
                value={bankroll}
                onChange={(e) => setBankroll(parseFloat(e.target.value) || 10000)}
                className="w-3/5 bg-[#0b1120] border border-slate-700 rounded-lg px-2.5 py-2 text-xs num text-slate-100"
              />
              <select
                value={kellyFrac}
                onChange={(e) => setKellyFrac(parseFloat(e.target.value))}
                className="w-2/5 bg-[#0b1120] border border-slate-700 rounded-lg px-2 py-2 text-xs text-slate-100"
              >
                <option value={0.25}>1/4 Kelly</option>
                <option value={0.5}>1/2 Kelly</option>
                <option value={0.125}>1/8 Kelly</option>
                <option value={1.0}>Full</option>
              </select>
            </div>
          </div>
        </div>

        {/* 4 Markets Bookmaker Odds Inputs */}
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
          {/* 1X2 */}
          <div className="bg-[#0b1120] border border-slate-800 rounded-xl p-3">
            <div className="text-xs font-semibold text-slate-300 mb-2">主客和 (1X2 賠率)</div>
            <div className="grid grid-cols-3 gap-1.5">
              <input
                placeholder="主勝"
                value={oddsH}
                onChange={(e) => setOddsH(e.target.value)}
                className="bg-slate-900 border border-slate-700 rounded px-2 py-1.5 text-xs num text-slate-100"
              />
              <input
                placeholder="和局"
                value={oddsD}
                onChange={(e) => setOddsD(e.target.value)}
                className="bg-slate-900 border border-slate-700 rounded px-2 py-1.5 text-xs num text-slate-100"
              />
              <input
                placeholder="客勝"
                value={oddsA}
                onChange={(e) => setOddsA(e.target.value)}
                className="bg-slate-900 border border-slate-700 rounded px-2 py-1.5 text-xs num text-slate-100"
              />
            </div>
          </div>

          {/* O/U 2.5 */}
          <div className="bg-[#0b1120] border border-slate-800 rounded-xl p-3">
            <div className="text-xs font-semibold text-slate-300 mb-2">入球大細 (O/U 2.5)</div>
            <div className="grid grid-cols-2 gap-1.5">
              <input
                placeholder="大球 Over 2.5"
                value={oddsOver}
                onChange={(e) => setOddsOver(e.target.value)}
                className="bg-slate-900 border border-slate-700 rounded px-2 py-1.5 text-xs num text-slate-100"
              />
              <input
                placeholder="細球 Under 2.5"
                value={oddsUnder}
                onChange={(e) => setOddsUnder(e.target.value)}
                className="bg-slate-900 border border-slate-700 rounded px-2 py-1.5 text-xs num text-slate-100"
              />
            </div>
          </div>

          {/* Asian Handicap */}
          <div className="bg-[#0b1120] border border-slate-800 rounded-xl p-3">
            <div className="text-xs font-semibold text-slate-300 mb-2">讓球盤 / 亞盤 (主隊盤口)</div>
            <div className="grid grid-cols-3 gap-1.5">
              <select
                value={ahLine}
                onChange={(e) => setAhLine(e.target.value)}
                className="bg-slate-900 border border-slate-700 rounded px-1.5 py-1.5 text-xs num text-slate-100"
              >
                <option value="">自動線</option>
                {AH_LINES.map((l) => (
                  <option key={l} value={l}>
                    {l > 0 ? `+${l}` : l}
                  </option>
                ))}
              </select>
              <input
                placeholder="主盤賠"
                value={oddsAhH}
                onChange={(e) => setOddsAhH(e.target.value)}
                className="bg-slate-900 border border-slate-700 rounded px-2 py-1.5 text-xs num text-slate-100"
              />
              <input
                placeholder="客盤賠"
                value={oddsAhA}
                onChange={(e) => setOddsAhA(e.target.value)}
                className="bg-slate-900 border border-slate-700 rounded px-2 py-1.5 text-xs num text-slate-100"
              />
            </div>
          </div>

          {/* BTTS */}
          <div className="bg-[#0b1120] border border-slate-800 rounded-xl p-3">
            <div className="text-xs font-semibold text-slate-300 mb-2">雙方入球 (BTTS)</div>
            <div className="grid grid-cols-2 gap-1.5">
              <input
                placeholder="是 Yes"
                value={oddsBttsY}
                onChange={(e) => setOddsBttsY(e.target.value)}
                className="bg-slate-900 border border-slate-700 rounded px-2 py-1.5 text-xs num text-slate-100"
              />
              <input
                placeholder="否 No"
                value={oddsBttsN}
                onChange={(e) => setOddsBttsN(e.target.value)}
                className="bg-slate-900 border border-slate-700 rounded px-2 py-1.5 text-xs num text-slate-100"
              />
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between pt-2 border-t border-slate-800/80">
          <span className="text-xs text-slate-500">
            提示：唔填賠率都可以按「開始分析」，系統會直接輸出所有盤口嘅模型公平賠率（Fair Odds）同波膽分布。
          </span>
          <button
            onClick={() => runAnalysis()}
            disabled={loading}
            className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 font-bold text-sm transition cursor-pointer"
          >
            <Sparkles className="w-4 h-4" />
            {loading ? '模型運算中...' : '開始全盤口量化分析'}
          </button>
        </div>

        {error && (
          <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-300 text-xs flex items-center gap-2">
            <AlertCircle className="w-4 h-4" /> {error}
          </div>
        )}
      </div>

      {/* Analysis Results */}
      {result && (
        <div className="space-y-6">
          {/* Recommendations Banner */}
          <div className="bg-[#0f172a] border border-slate-800 rounded-2xl p-5">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
              <h3 className="text-base font-bold text-slate-100 inline-flex items-center gap-2">
                <Flame className="w-5 h-5 text-emerald-400" />
                模型價值投注推介 (EV+ Value Bets)
              </h3>
              <span className="text-xs text-slate-400">
                預期入球 xG：<span className="num text-sky-300 font-bold">{result.home_team} {result.expected_goals.home.toFixed(2)}</span>
                {' '}—{' '}
                <span className="num text-amber-300 font-bold">{result.expected_goals.away.toFixed(2)} {result.away_team}</span>
                {' '}（總入球 {result.expected_goals.total.toFixed(2)}）
              </span>
            </div>

            {result.recommendations.length === 0 ? (
              <div className="p-4 rounded-xl bg-[#0b1120] border border-slate-800 text-xs text-slate-400">
                未發現正期望值 (EV+) 盤口（或未輸入莊家賠率）。請參閱下方模型公平賠率表對比市場水位。
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
                {result.recommendations.map((rec) => {
                  const k = `${rec.market}_${rec.selection}`;
                  const isSaved = savedKeys[k];
                  return (
                    <div
                      key={k}
                      className="bg-gradient-to-br from-emerald-500/10 to-[#0b1120] border border-emerald-500/35 rounded-xl p-4 flex flex-col justify-between gap-3"
                    >
                      <div>
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-semibold uppercase text-slate-400">
                            {rec.market}
                          </span>
                          <GradeBadge grade={rec.grade} />
                        </div>
                        <div className="text-base font-bold text-slate-100 mt-1">
                          {rec.selection_label}
                        </div>
                        <div className="grid grid-cols-3 gap-2 mt-3 text-xs">
                          <div>
                            <div className="text-[10px] text-slate-400">莊家賠率</div>
                            <div className="num font-bold text-slate-100">{rec.bookie_odds?.toFixed(2)}</div>
                          </div>
                          <div>
                            <div className="text-[10px] text-slate-400">模型公平賠率</div>
                            <div className="num font-semibold text-sky-300">{rec.fair_odds.toFixed(2)}</div>
                          </div>
                          <div>
                            <div className="text-[10px] text-slate-400">期望值 EV</div>
                            <div className="num font-bold text-emerald-400">+{rec.ev_pct?.toFixed(2)}%</div>
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center justify-between pt-2.5 border-t border-slate-800/80">
                        <div className="text-xs">
                          <span className="text-slate-400">建議注碼：</span>
                          <span className="num font-bold text-emerald-300">
                            ${rec.recommended_stake.toLocaleString()}
                          </span>
                          <span className="text-[11px] text-slate-500 ml-1">({rec.kelly_pct}%)</span>
                        </div>
                        <button
                          onClick={() => handleTrackBet(rec)}
                          disabled={isSaved}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:bg-emerald-500/20 disabled:text-emerald-300 text-xs text-slate-200 cursor-pointer transition"
                        >
                          {isSaved ? (
                            <>
                              <CheckCircle2 className="w-3.5 h-3.5" /> 已記帳
                            </>
                          ) : (
                            <>
                              <BookmarkPlus className="w-3.5 h-3.5" /> 記錄注單
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* 1X2 Probability Split Bar + All 4 Markets Table */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
            <div className="xl:col-span-7 bg-[#0f172a] border border-slate-800 rounded-2xl p-5 space-y-4">
              <h3 className="text-sm font-bold text-slate-100">全四個盤口公平賠率 & EV 評估總表</h3>

              {/* 1X2 Visual Bar */}
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs">
                  <span className="text-emerald-300 font-semibold">
                    主勝 {(result.blended_1x2.home * 100).toFixed(1)}% (公平 {result.blended_1x2.fair_home.toFixed(2)})
                  </span>
                  <span className="text-amber-300 font-semibold">
                    和局 {(result.blended_1x2.draw * 100).toFixed(1)}% (公平 {result.blended_1x2.fair_draw.toFixed(2)})
                  </span>
                  <span className="text-sky-300 font-semibold">
                    客勝 {(result.blended_1x2.away * 100).toFixed(1)}% (公平 {result.blended_1x2.fair_away.toFixed(2)})
                  </span>
                </div>
                <div className="h-3 rounded-full overflow-hidden flex bg-slate-800">
                  <div
                    style={{ width: `${result.blended_1x2.home * 100}%` }}
                    className="bg-emerald-500 transition-all"
                  />
                  <div
                    style={{ width: `${result.blended_1x2.draw * 100}%` }}
                    className="bg-amber-400 transition-all"
                  />
                  <div
                    style={{ width: `${result.blended_1x2.away * 100}%` }}
                    className="bg-sky-500 transition-all"
                  />
                </div>
                <div className="text-[11px] text-slate-500 flex justify-between">
                  <span>
                    Dixon-Coles: {(result.dc_1x2.home * 100).toFixed(1)}% / {(result.dc_1x2.draw * 100).toFixed(1)}% / {(result.dc_1x2.away * 100).toFixed(1)}%
                  </span>
                  <span>
                    Elo: {(result.elo_1x2.home * 100).toFixed(1)}% / {(result.elo_1x2.draw * 100).toFixed(1)}% / {(result.elo_1x2.away * 100).toFixed(1)}%
                  </span>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-slate-400 border-b border-slate-800">
                      <th className="py-2 text-left">盤口 / 選項</th>
                      <th className="py-2 text-right">模型機率</th>
                      <th className="py-2 text-right">公平賠率</th>
                      <th className="py-2 text-right">莊家賠率</th>
                      <th className="py-2 text-right">EV%</th>
                      <th className="py-2 text-right">建議注碼</th>
                      <th className="py-2 text-right">評級</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {result.market_evaluations.map((ev, i) => (
                      <tr key={i} className="hover:bg-slate-800/35">
                        <td className="py-2 font-medium text-slate-100">
                          <span className="text-[10px] text-slate-500 mr-1.5">[{ev.market}]</span>
                          {ev.selection_label}
                        </td>
                        <td className="py-2 text-right num text-slate-300">{(ev.model_prob * 100).toFixed(1)}%</td>
                        <td className="py-2 text-right num text-sky-300 font-semibold">{ev.fair_odds.toFixed(2)}</td>
                        <td className="py-2 text-right num text-slate-200">
                          {ev.bookie_odds ? ev.bookie_odds.toFixed(2) : '—'}
                        </td>
                        <td
                          className={`py-2 text-right num font-bold ${
                            ev.ev_pct === null
                              ? 'text-slate-500'
                              : ev.ev_pct > 0
                              ? 'text-emerald-400'
                              : 'text-rose-400'
                          }`}
                        >
                          {ev.ev_pct !== null ? `${ev.ev_pct >= 0 ? '+' : ''}${ev.ev_pct.toFixed(1)}%` : '—'}
                        </td>
                        <td className="py-2 text-right num text-slate-200">
                          {ev.recommended_stake > 0 ? `$${ev.recommended_stake.toFixed(0)}` : '—'}
                        </td>
                        <td className="py-2 text-right">
                          <GradeBadge grade={ev.grade} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Scoreline 6x6 Heatmap + Top Scorelines */}
            <div className="xl:col-span-5 bg-[#0f172a] border border-slate-800 rounded-2xl p-5 space-y-4">
              <h3 className="text-sm font-bold text-slate-100">
                波膽機率熱力圖 (Dixon-Coles 6×6)
              </h3>
              <div className="overflow-x-auto">
                <table className="w-full text-[11px] text-center border-collapse">
                  <thead>
                    <tr>
                      <th className="p-1 text-slate-500 text-left">主 \ 客</th>
                      {[0, 1, 2, 3, 4, 5].map((a) => (
                        <th key={a} className="p-1 text-slate-400 num">
                          {a}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {result.scoreline_heatmap.map((row, h) => (
                      <tr key={h}>
                        <td className="p-1 text-slate-400 font-bold num text-left">{h}</td>
                        {row.map((prob, a) => {
                          const intensity = Math.min(1, prob / 0.14);
                          const bg =
                            h > a
                              ? `rgba(16, 185, 129, ${0.06 + intensity * 0.65})`
                              : h === a
                              ? `rgba(245, 158, 11, ${0.06 + intensity * 0.65})`
                              : `rgba(56, 189, 248, ${0.06 + intensity * 0.65})`;
                          return (
                            <td
                              key={a}
                              style={{ backgroundColor: bg }}
                              className="p-2 border border-slate-900 rounded num text-slate-100 font-medium"
                            >
                              {(prob * 100).toFixed(1)}%
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div>
                <div className="text-xs text-slate-400 mb-2">最熱門 6 個波膽</div>
                <div className="grid grid-cols-3 gap-2">
                  {result.top_scorelines.slice(0, 6).map((sc) => (
                    <div
                      key={sc.score}
                      className="bg-[#0b1120] border border-slate-800 rounded-lg px-2.5 py-2 flex items-center justify-between text-xs"
                    >
                      <span className="num font-bold text-slate-100">{sc.score}</span>
                      <span className="num text-sky-300">{(sc.prob * 100).toFixed(1)}%</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Asian Handicap Matrix + Team Splits & H2H */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
            {/* AH Matrix */}
            <div className="xl:col-span-6 bg-[#0f172a] border border-slate-800 rounded-2xl p-5">
              <h3 className="text-sm font-bold text-slate-100 mb-3">
                讓球盤 / 亞盤全盤口線精準公平賠率表（含半贏/走盤/半輸）
              </h3>
              <div className="overflow-x-auto max-h-80 overflow-y-auto">
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-[#0f172a]">
                    <tr className="text-slate-400 border-b border-slate-800">
                      <th className="py-2 text-left">主隊盤口</th>
                      <th className="py-2 text-right">主全贏/半贏</th>
                      <th className="py-2 text-right">走盤</th>
                      <th className="py-2 text-right">主公平賠率</th>
                      <th className="py-2 text-right">客公平賠率</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {Object.entries(result.asian_handicap_table).map(([lineK, row]) => {
                      const isSel = Math.abs(parseFloat(lineK) - result.selected_ah_line) < 0.01;
                      return (
                        <tr
                          key={lineK}
                          className={isSel ? 'bg-sky-500/10' : 'hover:bg-slate-800/35'}
                        >
                          <td className="py-1.5 num font-bold text-slate-100">
                            {lineK} {isSel && <span className="text-[10px] text-sky-400 ml-1">★</span>}
                          </td>
                          <td className="py-1.5 text-right num text-emerald-300">
                            {(row.home.p_win * 100).toFixed(1)}% / {(row.home.p_half_win * 100).toFixed(1)}%
                          </td>
                          <td className="py-1.5 text-right num text-slate-400">
                            {(row.home.p_push * 100).toFixed(1)}%
                          </td>
                          <td className="py-1.5 text-right num font-semibold text-sky-300">
                            {row.home.fair_odds.toFixed(2)}
                          </td>
                          <td className="py-1.5 text-right num font-semibold text-amber-300">
                            {row.away.fair_odds.toFixed(2)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Team Splits & H2H */}
            <div className="xl:col-span-6 bg-[#0f172a] border border-slate-800 rounded-2xl p-5 space-y-4">
              <h3 className="text-sm font-bold text-slate-100 inline-flex items-center gap-2">
                <History className="w-4 h-4 text-amber-400" />
                近況主客對比 & 多年對賽往績 (H2H)
              </h3>

              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="bg-[#0b1120] border border-slate-800 rounded-xl p-3 space-y-1.5">
                  <div className="font-bold text-emerald-300">{result.home_team} (主)</div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Elo / 進攻 / 防守</span>
                    <span className="num text-slate-100">
                      {result.team_comparison.home.elo.toFixed(0)} / {result.team_comparison.home.strength.attack_index} / {result.team_comparison.home.strength.defense_index}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">主場場均入/失球</span>
                    <span className="num text-slate-100">
                      {result.team_comparison.home.home_split.gf_pg} / {result.team_comparison.home.home_split.ga_pg}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">主場大2.5% / BTTS%</span>
                    <span className="num text-slate-100">
                      {result.team_comparison.home.home_split.over25_pct}% / {result.team_comparison.home.home_split.btts_pct}%
                    </span>
                  </div>
                  <div className="pt-1">
                    <FormStrip form={result.team_comparison.home.recent_10.form} max={6} />
                  </div>
                </div>

                <div className="bg-[#0b1120] border border-slate-800 rounded-xl p-3 space-y-1.5">
                  <div className="font-bold text-sky-300">{result.away_team} (客)</div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Elo / 進攻 / 防守</span>
                    <span className="num text-slate-100">
                      {result.team_comparison.away.elo.toFixed(0)} / {result.team_comparison.away.strength.attack_index} / {result.team_comparison.away.strength.defense_index}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">客場場均入/失球</span>
                    <span className="num text-slate-100">
                      {result.team_comparison.away.away_split.gf_pg} / {result.team_comparison.away.away_split.ga_pg}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">客場大2.5% / BTTS%</span>
                    <span className="num text-slate-100">
                      {result.team_comparison.away.away_split.over25_pct}% / {result.team_comparison.away.away_split.btts_pct}%
                    </span>
                  </div>
                  <div className="pt-1">
                    <FormStrip form={result.team_comparison.away.recent_10.form} max={6} />
                  </div>
                </div>
              </div>

              {/* H2H Summary */}
              <div className="bg-[#0b1120] border border-slate-800 rounded-xl p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between text-xs">
                  <span className="font-semibold text-slate-200">
                    歷史交手 {result.h2h.total_meetings} 場：{result.home_team} {result.h2h.home_team_wins}勝 · {result.h2h.draws}和 · {result.away_team} {result.h2h.away_team_wins}勝
                  </span>
                  <span className="num text-slate-400">
                    場均 {result.h2h.avg_goals} 球 · 大2.5 {result.h2h.over25_pct}%
                  </span>
                </div>
                {result.h2h.recent_matches.length > 0 && (
                  <div className="divide-y divide-slate-800/70 text-xs max-h-36 overflow-y-auto">
                    {result.h2h.recent_matches.slice(0, 6).map((hm, i) => (
                      <div key={i} className="py-1.5 flex items-center justify-between">
                        <span className="num text-slate-500">{hm.date}</span>
                        <span className="text-slate-200">
                          {hm.home_team} <span className="num font-bold text-amber-300 mx-1">{hm.score}</span> {hm.away_team}
                        </span>
                        <span className="text-[11px] text-slate-500">{hm.season}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
