import React, { useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AlertCircle,
  Download,
  Play,
  Search,
  Sliders,
  Sparkles,
  TrendingUp,
} from 'lucide-react';
import { api } from '../api';
import type { BacktestGroupRow, BacktestResponse, MetaResponse, OverviewResponse } from '../types';
import { EmptyDataBanner, KpiCard, OutcomeBadge } from './FormBadges';

interface Props {
  meta: MetaResponse | null;
  overview: OverviewResponse | null;
  onSync: () => void;
  syncing: boolean;
}

type BreakdownTab = 'league' | 'season' | 'market' | 'bands' | 'ledger';

export const BacktestView: React.FC<Props> = ({ meta, overview, onSync, syncing }) => {
  const availableLeagues = overview?.leagues.map((l) => l.league_code) || [];
  const availableSeasons = overview?.seasons_available || [];

  const [selectedLeagues, setSelectedLeagues] = useState<string[]>(['E0', 'SP1', 'I1', 'D1', 'F1']);
  const [selectedSeasons, setSelectedSeasons] = useState<string[]>([]);
  const [selectedMarkets, setSelectedMarkets] = useState<string[]>(['1X2', 'OU25', 'AH']);
  const [oddsSource, setOddsSource] = useState<string>('avg');
  const [minEvPct, setMinEvPct] = useState<number>(3.5);
  const [maxEvPct, setMaxEvPct] = useState<number>(18.0);
  const [minOdds, setMinOdds] = useState<number>(1.55);
  const [maxOdds, setMaxOdds] = useState<number>(4.5);
  const [stakingMode, setStakingMode] = useState<string>('quarter_kelly');
  const [initialBankroll, setInitialBankroll] = useState<number>(10000);
  const [flatStake, setFlatStake] = useState<number>(100);
  const [maxStakePct, setMaxStakePct] = useState<number>(2.5);
  const [dcWeight, setDcWeight] = useState<number>(0.72);
  const [oneBetPerMatch, setOneBetPerMatch] = useState<boolean>(true);

  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<BacktestResponse | null>(null);
  const [activeTab, setActiveTab] = useState<BreakdownTab>('league');
  const [ledgerQuery, setLedgerQuery] = useState('');

  const seasonLabelMap = useMemo(() => {
    const m: Record<string, string> = {};
    meta?.seasons.forEach((s) => {
      m[s.code] = s.label;
    });
    return m;
  }, [meta]);

  if (!overview || overview.total_matches === 0) {
    return <EmptyDataBanner onSync={onSync} syncing={syncing} />;
  }

  const toggleItem = (list: string[], item: string, setter: (v: string[]) => void) => {
    if (list.includes(item)) {
      setter(list.filter((x) => x !== item));
    } else {
      setter([...list, item]);
    }
  };

  const applyPreset = (preset: 'balanced' | 'ah_sharp' | 'underdog_1x2' | 'ou_flat') => {
    const activeLgs = availableLeagues.filter((c) => ['E0', 'SP1', 'I1', 'D1', 'F1'].includes(c));
    setSelectedLeagues(activeLgs.length ? activeLgs : availableLeagues);
    setSelectedSeasons([]); // all test seasons after warmup
    if (preset === 'balanced') {
      setSelectedMarkets(['1X2', 'OU25', 'AH']);
      setOddsSource('avg');
      setMinEvPct(3.5);
      setMaxEvPct(18.0);
      setMinOdds(1.55);
      setMaxOdds(4.5);
      setStakingMode('quarter_kelly');
      setMaxStakePct(2.5);
      setOneBetPerMatch(true);
    } else if (preset === 'ah_sharp') {
      setSelectedMarkets(['AH']);
      setOddsSource('pinnacle');
      setMinEvPct(3.0);
      setMaxEvPct(15.0);
      setMinOdds(1.7);
      setMaxOdds(2.35);
      setStakingMode('quarter_kelly');
      setMaxStakePct(2.5);
      setOneBetPerMatch(true);
    } else if (preset === 'underdog_1x2') {
      setSelectedMarkets(['1X2']);
      setOddsSource('max');
      setMinEvPct(5.0);
      setMaxEvPct(20.0);
      setMinOdds(2.0);
      setMaxOdds(5.5);
      setStakingMode('quarter_kelly');
      setMaxStakePct(2.0);
      setOneBetPerMatch(true);
    } else if (preset === 'ou_flat') {
      setSelectedMarkets(['OU25']);
      setOddsSource('avg');
      setMinEvPct(3.5);
      setMaxEvPct(16.0);
      setMinOdds(1.6);
      setMaxOdds(2.6);
      setStakingMode('flat');
      setFlatStake(100);
      setOneBetPerMatch(true);
    }
  };

  const handleRun = async () => {
    setError(null);
    const activeLgs = selectedLeagues.filter((c) => availableLeagues.includes(c));
    if (activeLgs.length === 0) {
      setError('請最少選擇一個已有數據嘅聯賽');
      return;
    }
    if (selectedMarkets.length === 0) {
      setError('請最少選擇一個盤口');
      return;
    }
    setRunning(true);
    try {
      const res = await api.runBacktest({
        leagues: activeLgs,
        seasons: selectedSeasons.length > 0 ? selectedSeasons : null,
        markets: selectedMarkets,
        odds_source: oddsSource,
        min_ev_pct: minEvPct,
        max_ev_pct: maxEvPct,
        min_odds: minOdds,
        max_odds: maxOdds,
        staking_mode: stakingMode,
        initial_bankroll: initialBankroll,
        flat_stake: flatStake,
        max_stake_pct: maxStakePct,
        dc_weight: dcWeight,
        one_bet_per_match: oneBetPerMatch,
      });
      setResult(res);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : '回測失敗');
    } finally {
      setRunning(false);
    }
  };

  const exportLedgerCsv = () => {
    if (!result) return;
    const headers = [
      'Bet#',
      'Date',
      'League',
      'Season',
      'Home',
      'Away',
      'Score',
      'Market',
      'Selection',
      'ModelProb',
      'FairOdds',
      'Odds',
      'EV%',
      'Stake',
      'Outcome',
      'PnL',
      'BankrollAfter',
    ];
    const rows = result.bet_ledger.map((b) =>
      [
        b.bet_num,
        b.match_date,
        b.league_code,
        b.season_label,
        `"${b.home_team}"`,
        `"${b.away_team}"`,
        b.score,
        b.market,
        `"${b.selection_label}"`,
        b.model_prob,
        b.fair_odds,
        b.odds,
        b.ev_pct,
        b.stake,
        b.outcome,
        b.pnl,
        b.bankroll_after,
      ].join(',')
    );
    const blob = new Blob(['\ufeff' + [headers.join(','), ...rows].join('\n')], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `pitchquant_backtest_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const filteredLedger = (result?.bet_ledger || []).filter((b) => {
    if (!ledgerQuery.trim()) return true;
    const q = ledgerQuery.toLowerCase();
    return (
      b.home_team.toLowerCase().includes(q) ||
      b.away_team.toLowerCase().includes(q) ||
      b.league_name.toLowerCase().includes(q) ||
      b.selection_label.toLowerCase().includes(q) ||
      b.season_label.toLowerCase().includes(q)
    );
  });

  const renderGroupTable = (
    rows: (BacktestGroupRow & { keyLabel: string })[],
    colTitle: string
  ) => (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <thead>
          <tr className="text-slate-400 border-b border-slate-800">
            <th className="py-2.5 text-left">{colTitle}</th>
            <th className="py-2.5 text-right">注數</th>
            <th className="py-2.5 text-right">勝/半勝/走/輸</th>
            <th className="py-2.5 text-right">勝率</th>
            <th className="py-2.5 text-right">平均賠率</th>
            <th className="py-2.5 text-right">平均EV</th>
            <th className="py-2.5 text-right">總投注額</th>
            <th className="py-2.5 text-right">淨盈虧</th>
            <th className="py-2.5 text-right">ROI / Yield</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-800/60">
          {rows.map((r) => (
            <tr key={r.keyLabel} className="hover:bg-slate-800/35">
              <td className="py-2.5 font-semibold text-slate-100">{r.keyLabel}</td>
              <td className="py-2.5 text-right num text-slate-300">{r.bets}</td>
              <td className="py-2.5 text-right num text-slate-400">
                {r.wins}/{r.half_wins}/{r.pushes}/{r.losses + r.half_losses}
              </td>
              <td className="py-2.5 text-right num text-slate-200">{r.win_rate_pct.toFixed(1)}%</td>
              <td className="py-2.5 text-right num text-slate-300">{r.avg_odds.toFixed(2)}</td>
              <td className="py-2.5 text-right num text-sky-300">+{r.avg_ev_pct.toFixed(1)}%</td>
              <td className="py-2.5 text-right num text-slate-300">${r.total_staked.toLocaleString()}</td>
              <td
                className={`py-2.5 text-right num font-semibold ${
                  r.net_profit >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {r.net_profit >= 0 ? '+' : ''}${r.net_profit.toLocaleString()}
              </td>
              <td
                className={`py-2.5 text-right num font-bold ${
                  r.roi_pct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {r.roi_pct >= 0 ? '+' : ''}
                {r.roi_pct.toFixed(2)}%
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  return (
    <div className="space-y-6">
      {/* Strategy Configuration Card */}
      <div className="bg-[#0f172a] border border-slate-800 rounded-2xl p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-slate-100 inline-flex items-center gap-2">
              <Sliders className="w-5 h-5 text-emerald-400" />
              多年歷史 Walk-Forward 回測設定
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              嚴格時序樣本外回測：每一輪賽前只用過去歷史數據重新訓練 Dixon-Coles 及 Elo，杜絕未來數據洩漏
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => applyPreset('balanced')}
              className="px-2.5 py-1.5 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-xs text-slate-200 border border-slate-700 cursor-pointer inline-flex items-center gap-1"
            >
              <Sparkles className="w-3.5 h-3.5 text-emerald-400" /> 全盤口綜合
            </button>
            <button
              onClick={() => applyPreset('ah_sharp')}
              className="px-2.5 py-1.5 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-xs text-slate-200 border border-slate-700 cursor-pointer"
            >
              亞盤尖莊策略
            </button>
            <button
              onClick={() => applyPreset('underdog_1x2')}
              className="px-2.5 py-1.5 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-xs text-slate-200 border border-slate-700 cursor-pointer"
            >
              1X2 高水冷門 EV+
            </button>
            <button
              onClick={() => applyPreset('ou_flat')}
              className="px-2.5 py-1.5 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-xs text-slate-200 border border-slate-700 cursor-pointer"
            >
              大小球定額注碼
            </button>
          </div>
        </div>

        {/* Leagues & Markets & Seasons Row */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {/* Leagues */}
          <div className="bg-[#0b1120] border border-slate-800/80 rounded-xl p-3.5">
            <div className="text-xs font-semibold text-slate-300 mb-2">目標聯賽 (Leagues)</div>
            <div className="flex flex-wrap gap-1.5">
              {overview.leagues.map((lg) => {
                const active = selectedLeagues.includes(lg.league_code);
                return (
                  <button
                    key={lg.league_code}
                    onClick={() => toggleItem(selectedLeagues, lg.league_code, setSelectedLeagues)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition cursor-pointer ${
                      active
                        ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50'
                        : 'bg-slate-900 text-slate-400 border-slate-800 hover:border-slate-700'
                    }`}
                  >
                    {lg.flag} {lg.short_zh}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Markets */}
          <div className="bg-[#0b1120] border border-slate-800/80 rounded-xl p-3.5">
            <div className="text-xs font-semibold text-slate-300 mb-2">回測盤口 (Markets)</div>
            <div className="flex flex-wrap gap-1.5">
              {[
                { id: '1X2', label: '主客和 1X2' },
                { id: 'AH', label: '讓球盤 / 亞盤' },
                { id: 'OU25', label: '入球大細 2.5' },
                { id: 'BTTS', label: '雙方入球 (需自訂賠率)' },
              ].map((m) => {
                const active = selectedMarkets.includes(m.id);
                return (
                  <button
                    key={m.id}
                    onClick={() => toggleItem(selectedMarkets, m.id, setSelectedMarkets)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition cursor-pointer ${
                      active
                        ? 'bg-sky-500/20 text-sky-300 border-sky-500/50'
                        : 'bg-slate-900 text-slate-400 border-slate-800 hover:border-slate-700'
                    }`}
                  >
                    {m.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Seasons */}
          <div className="bg-[#0b1120] border border-slate-800/80 rounded-xl p-3.5">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-semibold text-slate-300">測試球季 (空選=全部可測球季)</span>
              {selectedSeasons.length > 0 && (
                <button
                  onClick={() => setSelectedSeasons([])}
                  className="text-[11px] text-sky-400 hover:underline cursor-pointer"
                >
                  清除全選
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {availableSeasons.map((sn) => {
                const active = selectedSeasons.includes(sn);
                return (
                  <button
                    key={sn}
                    onClick={() => toggleItem(selectedSeasons, sn, setSelectedSeasons)}
                    className={`px-2 py-1 rounded-md text-[11px] num font-medium border transition cursor-pointer ${
                      active
                        ? 'bg-amber-500/20 text-amber-300 border-amber-500/50'
                        : 'bg-slate-900 text-slate-400 border-slate-800 hover:border-slate-700'
                    }`}
                  >
                    {seasonLabelMap[sn] || sn}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Numeric Parameters Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">莊家賠率基準</label>
            <select
              value={oddsSource}
              onChange={(e) => setOddsSource(e.target.value)}
              className="w-full bg-[#0b1120] border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-slate-100"
            >
              <option value="avg">市場平均 (Avg)</option>
              <option value="hkjc_sim">馬會模擬水位 (HKJC 抽水換算)</option>
              <option value="b365">Bet365</option>
              <option value="pinnacle">Pinnacle (尖莊)</option>
              <option value="max">市場最高 (Best Odds)</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">EV 下限 / 上限 (%)</label>
            <div className="flex items-center gap-1">
              <input
                type="number"
                step="0.5"
                value={minEvPct}
                onChange={(e) => setMinEvPct(parseFloat(e.target.value) || 0)}
                className="w-1/2 bg-[#0b1120] border border-slate-700 rounded-lg px-2 py-2 text-xs num text-slate-100"
              />
              <input
                type="number"
                step="1"
                value={maxEvPct}
                onChange={(e) => setMaxEvPct(parseFloat(e.target.value) || 20)}
                className="w-1/2 bg-[#0b1120] border border-slate-700 rounded-lg px-2 py-2 text-xs num text-slate-100"
              />
            </div>
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">賠率下限 / 上限</label>
            <div className="flex items-center gap-1">
              <input
                type="number"
                step="0.05"
                value={minOdds}
                onChange={(e) => setMinOdds(parseFloat(e.target.value) || 1.1)}
                className="w-1/2 bg-[#0b1120] border border-slate-700 rounded-lg px-2 py-2 text-xs num text-slate-100"
              />
              <input
                type="number"
                step="0.1"
                value={maxOdds}
                onChange={(e) => setMaxOdds(parseFloat(e.target.value) || 10)}
                className="w-1/2 bg-[#0b1120] border border-slate-700 rounded-lg px-2 py-2 text-xs num text-slate-100"
              />
            </div>
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">注碼管理 (Staking)</label>
            <select
              value={stakingMode}
              onChange={(e) => setStakingMode(e.target.value)}
              className="w-full bg-[#0b1120] border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-slate-100"
            >
              <option value="quarter_kelly">1/4 凱利 (穩健推薦)</option>
              <option value="half_kelly">1/2 凱利 (進取)</option>
              <option value="flat">Flat 定額注碼</option>
              <option value="percentage">固定本金比例</option>
              <option value="full_kelly">Full Kelly (高波動)</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">
              {stakingMode === 'flat' ? '初始本金 / 每注定額' : '初始本金 / 單注上限%'}
            </label>
            <div className="flex items-center gap-1">
              <input
                type="number"
                step="1000"
                value={initialBankroll}
                onChange={(e) => setInitialBankroll(parseFloat(e.target.value) || 10000)}
                className="w-3/5 bg-[#0b1120] border border-slate-700 rounded-lg px-2 py-2 text-xs num text-slate-100"
              />
              {stakingMode === 'flat' ? (
                <input
                  type="number"
                  step="50"
                  value={flatStake}
                  onChange={(e) => setFlatStake(parseFloat(e.target.value) || 100)}
                  className="w-2/5 bg-[#0b1120] border border-slate-700 rounded-lg px-2 py-2 text-xs num text-slate-100"
                />
              ) : (
                <input
                  type="number"
                  step="0.5"
                  value={maxStakePct}
                  onChange={(e) => setMaxStakePct(parseFloat(e.target.value) || 4)}
                  className="w-2/5 bg-[#0b1120] border border-slate-700 rounded-lg px-2 py-2 text-xs num text-slate-100"
                />
              )}
            </div>
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">
              模型權重 (DC {Math.round(dcWeight * 100)}% / Elo {Math.round((1 - dcWeight) * 100)}%)
            </label>
            <input
              type="range"
              min="0"
              max="1"
              step="0.05"
              value={dcWeight}
              onChange={(e) => setDcWeight(parseFloat(e.target.value))}
              className="w-full accent-emerald-400 mt-2"
            />
          </div>
        </div>

        {/* Run Button Row */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-800/80">
          <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={oneBetPerMatch}
              onChange={(e) => setOneBetPerMatch(e.target.checked)}
              className="rounded accent-emerald-500"
            />
            每場賽事只揀 EV 最高嘅 1 個盤口（降低同場相關風險）
          </label>

          <button
            onClick={handleRun}
            disabled={running}
            className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-bold text-sm transition cursor-pointer shadow-lg shadow-emerald-500/20"
          >
            <Play className={`w-4 h-4 ${running ? 'animate-pulse' : ''}`} />
            {running ? '正在執行多年 Walk-Forward 回測...' : '開始多年歷史回測'}
          </button>
        </div>

        {error && (
          <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-300 text-xs flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            {error}
          </div>
        )}
      </div>

      {/* Backtest Results */}
      {result && (
        <div className="space-y-6">
          {result.notes.length > 0 && (
            <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs space-y-1">
              {result.notes.map((n, i) => (
                <div key={i}>{n}</div>
              ))}
            </div>
          )}

          {/* 8 KPI Cards */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5">
            <KpiCard
              label="最終資金 (Final Bankroll)"
              value={`$${result.summary.final_bankroll.toLocaleString()}`}
              sub={`本金回報 ${result.summary.bankroll_return_pct >= 0 ? '+' : ''}${result.summary.bankroll_return_pct}% (初始 $${result.summary.initial_bankroll.toLocaleString()})`}
              tone={result.summary.net_profit >= 0 ? 'positive' : 'negative'}
            />
            <KpiCard
              label="淨盈虧 (Net Profit)"
              value={`${result.summary.net_profit >= 0 ? '+' : ''}$${result.summary.net_profit.toLocaleString()}`}
              sub={`總流水 $${result.summary.total_staked.toLocaleString()} · 耗時 ${result.summary.elapsed_seconds}s`}
              tone={result.summary.net_profit >= 0 ? 'positive' : 'negative'}
            />
            <KpiCard
              label="投資回報率 (ROI / Yield)"
              value={`${result.summary.roi_pct >= 0 ? '+' : ''}${result.summary.roi_pct.toFixed(2)}%`}
              sub={`平均期望 EV +${result.summary.avg_ev_pct.toFixed(1)}% · 平均賠率 ${result.summary.avg_odds.toFixed(2)}`}
              tone={result.summary.roi_pct >= 0 ? 'positive' : 'negative'}
            />
            <KpiCard
              label="最大回撤 (Max Drawdown)"
              value={`-${result.summary.max_drawdown_pct.toFixed(1)}%`}
              sub={`最大資金回撤 -$${result.summary.max_drawdown_amount.toLocaleString()}`}
              tone={result.summary.max_drawdown_pct > 30 ? 'negative' : 'neutral'}
            />
            <KpiCard
              label="總模擬注數 / 勝率"
              value={`${result.summary.bets.toLocaleString()} 注 · ${result.summary.win_rate_pct.toFixed(1)}%`}
              sub={`評估 ${result.summary.matches_evaluated.toLocaleString()} 場 · 贏${result.summary.wins}/半贏${result.summary.half_wins}/走${result.summary.pushes}/輸${result.summary.losses + result.summary.half_losses}`}
              tone="accent"
            />
            <KpiCard
              label="夏普比率 / 盈虧比"
              value={`${result.summary.sharpe_ratio.toFixed(2)} / ${result.summary.profit_factor.toFixed(2)}`}
              sub={`最長連勝 ${result.summary.longest_win_streak} · 最長連輸 ${result.summary.longest_loss_streak}`}
            />
            <KpiCard
              label="模型校準 Brier Score"
              value={result.summary.model_brier ? result.summary.model_brier.toFixed(4) : '—'}
              sub={`莊家基準 ${result.summary.bookie_brier ? result.summary.bookie_brier.toFixed(4) : '—'} (越低越準)`}
              tone={
                result.summary.model_brier &&
                result.summary.bookie_brier &&
                result.summary.model_brier <= result.summary.bookie_brier + 0.01
                  ? 'positive'
                  : 'neutral'
              }
            />
            <KpiCard
              label="Log-Loss 對數損失"
              value={result.summary.model_logloss ? result.summary.model_logloss.toFixed(4) : '—'}
              sub={`莊家基準 ${result.summary.bookie_logloss ? result.summary.bookie_logloss.toFixed(4) : '—'} (越低越準)`}
            />
          </div>

          {/* Equity Curve & Drawdown Chart */}
          <div className="bg-[#0f172a] border border-slate-800 rounded-2xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-100 inline-flex items-center gap-2">
                <TrendingUp className="w-4 h-4 text-emerald-400" />
                資金曲線 (Equity Curve) & 回撤走勢 (Drawdown)
              </h3>
              <span className="text-xs text-slate-400">
                全聯賽按真實比賽日期合併模擬
              </span>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              <div className="lg:col-span-8 h-72 bg-[#0b1120] border border-slate-800/80 rounded-xl p-3">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={result.equity_curve}>
                    <defs>
                      <linearGradient id="eqGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop
                          offset="5%"
                          stopColor={result.summary.net_profit >= 0 ? '#10b981' : '#f43f5e'}
                          stopOpacity={0.35}
                        />
                        <stop
                          offset="95%"
                          stopColor={result.summary.net_profit >= 0 ? '#10b981' : '#f43f5e'}
                          stopOpacity={0.02}
                        />
                      </linearGradient>
                    </defs>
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
                      formatter={(val: number, name: string) => [
                        `$${Number(val).toLocaleString()}`,
                        name === 'bankroll' ? '帳戶資金' : '累計盈虧',
                      ]}
                    />
                    <ReferenceLine y={result.summary.initial_bankroll} stroke="#475569" strokeDasharray="4 4" />
                    <Area
                      type="monotone"
                      dataKey="bankroll"
                      stroke={result.summary.net_profit >= 0 ? '#10b981' : '#f43f5e'}
                      strokeWidth={2}
                      fill="url(#eqGrad)"
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>

              <div className="lg:col-span-4 h-72 bg-[#0b1120] border border-slate-800/80 rounded-xl p-3">
                <div className="text-[11px] text-slate-400 mb-1">回撤幅度 (Drawdown %)</div>
                <ResponsiveContainer width="100%" height="92%">
                  <AreaChart data={result.equity_curve}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                    <XAxis dataKey="date" stroke="#64748b" fontSize={10} minTickGap={50} />
                    <YAxis stroke="#64748b" fontSize={11} unit="%" domain={['dataMin', 0]} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#0f172a',
                        borderColor: '#334155',
                        borderRadius: '10px',
                        fontSize: '12px',
                      }}
                      formatter={(val: number) => [`${val}%`, '回撤']}
                    />
                    <Area type="monotone" dataKey="drawdown_pct" stroke="#f43f5e" fill="#f43f5e" fillOpacity={0.22} />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>

          {/* Multi-Dimensional Breakdown Tabs */}
          <div className="bg-[#0f172a] border border-slate-800 rounded-2xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
              <div className="flex flex-wrap gap-1.5">
                {[
                  { id: 'league', label: '分聯賽表現' },
                  { id: 'season', label: '分球季表現' },
                  { id: 'market', label: '分盤口表現' },
                  { id: 'bands', label: '賠率 & EV 區間' },
                  { id: 'ledger', label: `模擬注單明細 (${result.total_ledger_count})` },
                ].map((t) => (
                  <button
                    key={t.id}
                    onClick={() => setActiveTab(t.id as BreakdownTab)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                      activeTab === t.id
                        ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                        : 'text-slate-400 hover:text-slate-200 bg-slate-900/60 border border-transparent'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              {activeTab === 'ledger' && (
                <button
                  onClick={exportLedgerCsv}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 border border-slate-700 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" /> 匯出 CSV
                </button>
              )}
            </div>

            {activeTab === 'league' && (
              <div className="space-y-5">
                <div className="h-56 bg-[#0b1120] border border-slate-800/80 rounded-xl p-3">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={result.by_league}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                      <XAxis dataKey="league_name" stroke="#94a3b8" fontSize={12} />
                      <YAxis stroke="#64748b" fontSize={11} unit="%" />
                      <Tooltip
                        contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: '10px', fontSize: '12px' }}
                        formatter={(v: number) => [`${v}%`, 'ROI']}
                      />
                      <ReferenceLine y={0} stroke="#475569" />
                      <Bar dataKey="roi_pct" radius={[6, 6, 0, 0]} maxBarSize={48}>
                        {result.by_league.map((entry, idx) => (
                          <Cell key={idx} fill={entry.roi_pct >= 0 ? '#10b981' : '#f43f5e'} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                {renderGroupTable(
                  result.by_league.map((r) => ({ ...r, keyLabel: `${r.flag} ${r.league_name} (${r.league_code})` })),
                  '聯賽'
                )}
              </div>
            )}

            {activeTab === 'season' && (
              <div className="space-y-5">
                <div className="h-56 bg-[#0b1120] border border-slate-800/80 rounded-xl p-3">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={result.by_season}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                      <XAxis dataKey="label" stroke="#94a3b8" fontSize={12} />
                      <YAxis stroke="#64748b" fontSize={11} unit="%" />
                      <Tooltip
                        contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: '10px', fontSize: '12px' }}
                        formatter={(v: number) => [`${v}%`, 'ROI']}
                      />
                      <ReferenceLine y={0} stroke="#475569" />
                      <Bar dataKey="roi_pct" radius={[6, 6, 0, 0]} maxBarSize={44}>
                        {result.by_season.map((entry, idx) => (
                          <Cell key={idx} fill={entry.roi_pct >= 0 ? '#10b981' : '#f43f5e'} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                {renderGroupTable(
                  result.by_season.map((r) => ({ ...r, keyLabel: r.label })),
                  '球季'
                )}
              </div>
            )}

            {activeTab === 'market' && (
              <div className="space-y-6">
                <div>
                  <h4 className="text-xs font-semibold text-slate-400 uppercase mb-2">大盤口分類</h4>
                  {renderGroupTable(
                    result.by_market.map((r) => ({ ...r, keyLabel: r.label })),
                    '盤口類型'
                  )}
                </div>
                <div>
                  <h4 className="text-xs font-semibold text-slate-400 uppercase mb-2">細分方向表現 (主/和/客/大/細/讓球)</h4>
                  {renderGroupTable(
                    result.by_submarket.map((r) => ({ ...r, keyLabel: r.label })),
                    '細分方向'
                  )}
                </div>
              </div>
            )}

            {activeTab === 'bands' && (
              <div className="space-y-6">
                <div>
                  <h4 className="text-xs font-semibold text-slate-400 uppercase mb-2">按賠率區間分布</h4>
                  {renderGroupTable(
                    result.by_odds_band.map((r) => ({ ...r, keyLabel: r.band })),
                    '賠率區間'
                  )}
                </div>
                <div>
                  <h4 className="text-xs font-semibold text-slate-400 uppercase mb-2">按模型 EV% 區間分布</h4>
                  {renderGroupTable(
                    result.by_ev_band.map((r) => ({ ...r, keyLabel: r.band })),
                    'EV 區間'
                  )}
                </div>
              </div>
            )}

            {activeTab === 'ledger' && (
              <div className="space-y-3">
                <div className="relative max-w-sm">
                  <Search className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
                  <input
                    type="text"
                    value={ledgerQuery}
                    onChange={(e) => setLedgerQuery(e.target.value)}
                    placeholder="搜尋球隊、聯賽、盤口或球季..."
                    className="w-full bg-[#0b1120] border border-slate-700 rounded-lg pl-9 pr-3 py-2 text-xs text-slate-100"
                  />
                </div>
                <div className="overflow-x-auto max-h-[460px] overflow-y-auto">
                  <table className="w-full text-xs">
                    <thead className="sticky top-0 bg-[#0f172a] z-10">
                      <tr className="text-slate-400 border-b border-slate-800">
                        <th className="py-2 text-left">日期</th>
                        <th className="py-2 text-left">聯賽</th>
                        <th className="py-2 text-left">對賽</th>
                        <th className="py-2 text-center">賽果</th>
                        <th className="py-2 text-left">推介盤口</th>
                        <th className="py-2 text-right">模型勝率</th>
                        <th className="py-2 text-right">賠率</th>
                        <th className="py-2 text-right">EV%</th>
                        <th className="py-2 text-right">注碼</th>
                        <th className="py-2 text-center">結算</th>
                        <th className="py-2 text-right">盈虧</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/50">
                      {filteredLedger.slice(0, 200).map((b) => (
                        <tr key={b.bet_num} className="hover:bg-slate-800/35">
                          <td className="py-2 num text-slate-400 whitespace-nowrap">{b.match_date}</td>
                          <td className="py-2 text-slate-300 whitespace-nowrap">{b.league_name}</td>
                          <td className="py-2 text-slate-100 font-medium whitespace-nowrap">
                            {b.home_team} <span className="text-slate-500">vs</span> {b.away_team}
                          </td>
                          <td className="py-2 text-center num font-bold text-slate-200">{b.score}</td>
                          <td className="py-2 text-sky-300 whitespace-nowrap">{b.selection_label}</td>
                          <td className="py-2 text-right num text-slate-300">{(b.model_prob * 100).toFixed(1)}%</td>
                          <td className="py-2 text-right num text-slate-100">{b.odds.toFixed(2)}</td>
                          <td className="py-2 text-right num text-emerald-400">+{b.ev_pct.toFixed(1)}%</td>
                          <td className="py-2 text-right num text-slate-300">${b.stake.toFixed(0)}</td>
                          <td className="py-2 text-center">
                            <OutcomeBadge outcome={b.outcome} />
                          </td>
                          <td
                            className={`py-2 text-right num font-semibold ${
                              b.pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {b.pnl >= 0 ? '+' : ''}${b.pnl.toFixed(1)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {result.total_ledger_count > 500 && (
                  <p className="text-[11px] text-slate-500">
                    列表顯示最近 500 筆（表格預覽前 200 筆），可按「匯出 CSV」下載分析。
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
