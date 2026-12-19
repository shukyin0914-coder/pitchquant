import React, { useCallback, useEffect, useState } from 'react';
import {
  BarChart3,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  RefreshCw,
  RotateCcw,
  Trash2,
  XCircle,
} from 'lucide-react';
import { api } from '../api';
import type { PredictionScoreboardResponse } from '../types';

interface Props {
  refreshSignal?: number;
  onGoToPending?: () => void;
  onGoToAsk?: () => void;
}

export const PredictionScoreboardView: React.FC<Props> = ({
  refreshSignal = 0,
  onGoToPending,
  onGoToAsk,
}) => {
  const [data, setData] = useState<PredictionScoreboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [league, setLeague] = useState('ALL');
  const [source, setSource] = useState('ALL');
  const [expandedDates, setExpandedDates] = useState<Record<string, boolean>>({});

  const loadScoreboard = useCallback(() => {
    setLoading(true);
    api
      .getPredictionScoreboard({
        date_from: dateFrom,
        date_to: dateTo,
        league,
        source,
      })
      .then(setData)
      .catch(console.error)
      .finally(() => setLoading(false));
  }, [dateFrom, dateTo, league, source]);

  useEffect(() => {
    loadScoreboard();
  }, [loadScoreboard, refreshSignal]);

  const handleDeleteLog = async (id: number) => {
    try {
      await api.deletePredictionLog(id);
      loadScoreboard();
    } catch (err) {
      console.error(err);
    }
  };

  const resetFilters = () => {
    setDateFrom('');
    setDateTo('');
    setLeague('ALL');
    setSource('ALL');
  };

  const hasFilter = Boolean(dateFrom || dateTo || league !== 'ALL' || source !== 'ALL');
  const s = data?.summary;

  return (
    <div className="space-y-4">
      {/* Top Hero Card & Overall Live Track Record */}
      <div className="bg-gradient-to-br from-[#142235] via-[#121826] to-[#0d1320] border border-emerald-500/35 rounded-2xl p-4 space-y-3.5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-base font-black text-emerald-300 inline-flex items-center gap-2">
              <BarChart3 className="w-5 h-5" /> 實戰戰績帳本（每日對數表）
            </h2>
            <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">
              問圖分析時自動鎖死開波前原先推薦買邊隊；完場去「待補錄」或「賽事資料庫」補交賽果後，即自動核對過關／輸波次數與盈虧。
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            {onGoToPending && (
              <button
                type="button"
                onClick={onGoToPending}
                className="px-2.5 py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-300 text-xs font-bold cursor-pointer touch-manipulation"
              >
                去待補錄記果 →
              </button>
            )}
            <button
              type="button"
              onClick={loadScoreboard}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-bold cursor-pointer touch-manipulation"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> 更新
            </button>
          </div>
        </div>

        {/* Overall KPIs */}
        {s && (
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-center num">
            <div className="bg-[#0a0e17] border border-slate-800 rounded-xl p-2.5">
              <div className="text-[10px] text-slate-400">共入系統 / 有出飛</div>
              <div className="text-base font-black text-slate-100 mt-0.5">
                {s.total_submitted}
                <span className="text-slate-500 text-xs"> / 出飛 {s.total_picked}</span>
              </div>
              <div className="text-[10px] text-slate-500 mt-0.5">
                觀望 {s.total_neutral} · 待完場 {s.pending_count}
              </div>
            </div>

            <div className="bg-[#0a0e17] border border-emerald-500/30 rounded-xl p-2.5">
              <div className="text-[10px] text-emerald-400">✅ 過關場數</div>
              <div className="text-lg font-black text-emerald-300 mt-0.5">{s.hits}</div>
              <div className="text-[10px] text-slate-500">已結算 {s.settled_picked} 場</div>
            </div>

            <div className="bg-[#0a0e17] border border-rose-500/30 rounded-xl p-2.5">
              <div className="text-[10px] text-rose-400">❌ 輸咗場數</div>
              <div className="text-lg font-black text-rose-300 mt-0.5">{s.misses}</div>
              <div className="text-[10px] text-slate-500">
                {s.settled_picked > 0 ? `未中率 ${((s.misses / s.settled_picked) * 100).toFixed(1)}%` : '—'}
              </div>
            </div>

            <div className="bg-[#0a0e17] border border-sky-500/35 rounded-xl p-2.5">
              <div className="text-[10px] text-sky-300">實戰勝率</div>
              <div
                className={`text-lg font-black mt-0.5 ${
                  s.hit_rate_pct === null
                    ? 'text-slate-400'
                    : s.hit_rate_pct >= 55
                    ? 'text-emerald-300'
                    : s.hit_rate_pct >= 50
                    ? 'text-sky-300'
                    : 'text-rose-300'
                }`}
              >
                {s.hit_rate_pct !== null ? `${s.hit_rate_pct}%` : '—'}
              </div>
              <div className="text-[10px] text-slate-500">
                {s.hits}/{s.settled_picked} 場
              </div>
            </div>

            <div className="col-span-2 sm:col-span-1 bg-[#0a0e17] border border-amber-500/35 rounded-xl p-2.5">
              <div className="text-[10px] text-amber-300">實戰平注盈虧</div>
              <div
                className={`text-lg font-black mt-0.5 ${
                  s.total_pnl > 0
                    ? 'text-emerald-300'
                    : s.total_pnl < 0
                    ? 'text-rose-300'
                    : 'text-slate-300'
                }`}
              >
                {s.total_pnl > 0 ? `+${s.total_pnl.toFixed(2)}u` : `${s.total_pnl.toFixed(2)}u`}
              </div>
              <div className="text-[10px] text-slate-400">
                {s.roi_pct !== null ? `ROI ${s.roi_pct > 0 ? '+' : ''}${s.roi_pct}%` : '未有結算'}
              </div>
            </div>
          </div>
        )}

        {/* Parallel Direct-Odds Benchmark Note */}
        {s && s.direct_settled > 0 && (
          <div className="px-3 py-1.5 rounded-xl bg-[#0a0e17] border border-slate-800 text-[11px] text-slate-400 num flex flex-wrap items-center justify-between gap-2">
            <span>
              對照參考（同一批比賽如果只跟純直球盤口）：命中{' '}
              <strong className="text-slate-200">
                {s.direct_hits}/{s.direct_settled} ({s.direct_hit_rate_pct}%)
              </strong>{' '}
              · 盈虧{' '}
              <strong className={s.direct_pnl >= 0 ? 'text-emerald-300' : 'text-rose-300'}>
                {s.direct_pnl > 0 ? `+${s.direct_pnl.toFixed(2)}u` : `${s.direct_pnl.toFixed(2)}u`}
              </strong>
            </span>
          </div>
        )}

        {/* By-Source Breakdown Pills */}
        {data && data.by_source.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {data.by_source.map((src) => (
              <div
                key={src.source}
                className="px-2.5 py-1.5 rounded-xl bg-[#0a0e17] border border-slate-800 text-[11px] num inline-flex items-center gap-2"
              >
                <span className="font-bold text-slate-200">{src.label}</span>
                <span className="text-emerald-300 font-black">
                  {src.hits}/{src.settled}
                  {src.hit_rate_pct !== null ? ` (${src.hit_rate_pct}%)` : ''}
                </span>
                {src.settled > 0 && (
                  <span
                    className={`font-black ${
                      src.pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {src.pnl > 0 ? `+${src.pnl.toFixed(2)}u` : `${src.pnl.toFixed(2)}u`}
                  </span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Filter Bar */}
      <div className="bg-[#121826] border border-slate-800 rounded-2xl p-3 flex flex-wrap items-center gap-2 text-xs">
        <input
          type="date"
          value={dateFrom}
          onChange={(e) => setDateFrom(e.target.value)}
          title="開始日期"
          className="bg-[#0a0e17] border border-slate-700 rounded-xl px-2.5 py-1.5 text-slate-200 num"
        />
        <span className="text-slate-500">～</span>
        <input
          type="date"
          value={dateTo}
          onChange={(e) => setDateTo(e.target.value)}
          title="結束日期"
          className="bg-[#0a0e17] border border-slate-700 rounded-xl px-2.5 py-1.5 text-slate-200 num"
        />
        <select
          value={league}
          onChange={(e) => setLeague(e.target.value)}
          className="bg-[#0a0e17] border border-slate-700 rounded-xl px-2.5 py-1.5 text-slate-100"
        >
          <option value="ALL">全部聯賽</option>
          {(data?.available_leagues || []).map((lg) => (
            <option key={lg} value={lg}>
              {lg}
            </option>
          ))}
        </select>
        <select
          value={source}
          onChange={(e) => setSource(e.target.value)}
          className="bg-[#0a0e17] border border-slate-700 rounded-xl px-2.5 py-1.5 text-slate-100"
        >
          <option value="ALL">全部紀錄（含觀望）</option>
          <option value="PICKED">只睇有出飛場次</option>
          <option value="CYCLE">🔄 只睇聯賽循環推薦</option>
          <option value="CYCLE_P1">🔄 只睇循環 ①優先</option>
          <option value="CYCLE_P2">🔄 只睇循環 ②次選</option>
          <option value="GOLDEN">★ 只睇黃金配對</option>
        </select>
        {hasFilter && (
          <button
            type="button"
            onClick={resetFilters}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" /> 重設
          </button>
        )}
      </div>

      {/* Daily Breakdown Cards */}
      {loading && !data ? (
        <div className="py-12 text-center text-xs text-slate-400">載入實戰戰績中...</div>
      ) : !data || data.daily_rows.length === 0 ? (
        <div className="bg-[#121826] border border-slate-800 rounded-2xl p-8 text-center space-y-3">
          <div className="text-sm font-black text-slate-200">暫時未有鎖定嘅開波前實戰對數紀錄</div>
          <div className="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
            由依家開始，只要你喺「問圖分析」上傳未開波截圖（或者去「待補錄」補交現有待補場次賽果），系統就會自動鎖死開波前原先推薦買邊隊，並喺呢度逐日幫你計過關數、輸波數同勝率！
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            {onGoToAsk && (
              <button
                type="button"
                onClick={onGoToAsk}
                className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs cursor-pointer"
              >
                去「問圖分析」上傳今日賽事 →
              </button>
            )}
            {onGoToPending && (
              <button
                type="button"
                onClick={onGoToPending}
                className="px-4 py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/45 text-amber-200 font-bold text-xs cursor-pointer"
              >
                去「待補錄」補交賽果 →
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {data.daily_rows.map((day, dIdx) => {
            const isOpen =
              expandedDates[day.date] !== undefined ? expandedDates[day.date] : dIdx < 2;
            return (
              <div
                key={day.date}
                className="bg-[#121826] border border-slate-800 rounded-2xl overflow-hidden"
              >
                {/* Day Summary Header */}
                <button
                  type="button"
                  onClick={() =>
                    setExpandedDates((prev) => ({ ...prev, [day.date]: !isOpen }))
                  }
                  className="w-full px-4 py-3 bg-[#151e30] hover:bg-[#19243a] flex flex-wrap items-center justify-between gap-2 text-left cursor-pointer touch-manipulation transition"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 text-sm font-black text-slate-100 num">
                      <CalendarDays className="w-4 h-4 text-sky-400" /> {day.date}
                    </span>
                    <span className="px-2 py-0.5 rounded-md bg-slate-800 text-slate-300 text-[11px] font-bold num">
                      入 {day.submitted} 場 · 出飛 {day.picked} 場
                    </span>
                    {day.pending > 0 && (
                      <span className="px-2 py-0.5 rounded-md bg-amber-500/20 text-amber-300 text-[10.5px] font-black num">
                        ⏳ 待完場 {day.pending}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2 num text-xs">
                    {day.settled_picked > 0 ? (
                      <>
                        <span className="px-2 py-0.5 rounded-md bg-emerald-500/20 text-emerald-300 font-black">
                          ✅ 過 {day.hits}
                        </span>
                        <span className="px-2 py-0.5 rounded-md bg-rose-500/20 text-rose-300 font-black">
                          ❌ 輸 {day.misses}
                        </span>
                        <span className="font-black text-sky-300">
                          {day.hit_rate_pct}%
                        </span>
                        <span
                          className={`font-black ${
                            day.pnl > 0
                              ? 'text-emerald-400'
                              : day.pnl < 0
                              ? 'text-rose-400'
                              : 'text-slate-400'
                          }`}
                        >
                          {day.pnl > 0 ? `+${day.pnl.toFixed(2)}u` : `${day.pnl.toFixed(2)}u`}
                        </span>
                      </>
                    ) : (
                      <span className="text-slate-500 text-[11px]">暫未結算出飛場次</span>
                    )}
                    {isOpen ? (
                      <ChevronUp className="w-4 h-4 text-slate-400" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-slate-400" />
                    )}
                  </div>
                </button>

                {/* Match-by-Match Pre-Match Pick vs Actual Outcome */}
                {isOpen && (
                  <div className="divide-y divide-slate-800/75">
                    {day.items.map((it) => {
                      const isPicked = it.pred_side === 'HOME' || it.pred_side === 'AWAY';
                      const isHomeWin = it.actual_result === 'HOME_WIN';
                      const isAwayWin = it.actual_result === 'AWAY_WIN';
                      const isPending = it.actual_result === 'PENDING';
                      const pickedOdds =
                        it.pred_side === 'HOME'
                          ? Number(it.home_odds).toFixed(2)
                          : it.pred_side === 'AWAY'
                          ? Number(it.away_odds).toFixed(2)
                          : null;
                      const pickedLine =
                        it.pred_side === 'HOME'
                          ? it.home_line
                          : it.pred_side === 'AWAY'
                          ? it.away_line
                          : null;

                      return (
                        <div
                          key={it.id}
                          className="p-3 sm:px-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs hover:bg-slate-800/20"
                        >
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] text-slate-400">
                              <span className="font-bold text-slate-300">{it.league}</span>
                              {it.kickoff_time && <span className="num">· {it.kickoff_time}</span>}
                              {it.pred_label && (
                                <span
                                  className={`px-1.5 py-0.5 rounded font-bold text-[10px] border ${
                                    isPicked
                                      ? 'bg-sky-500/12 text-sky-200 border-sky-500/30'
                                      : 'bg-slate-800/80 text-slate-400 border-slate-700'
                                  }`}
                                >
                                  {it.pred_label}
                                </span>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                              <span
                                className={
                                  isHomeWin
                                    ? 'text-emerald-300 font-black'
                                    : 'text-slate-300 font-semibold'
                                }
                              >
                                主 {it.home_team}{' '}
                                <span className="num">
                                  [{it.home_line}]@{Number(it.home_odds).toFixed(2)}
                                </span>
                                {isHomeWin ? ' ✓' : ''}
                              </span>
                              <span className="text-slate-600">vs</span>
                              <span
                                className={
                                  isAwayWin
                                    ? 'text-sky-300 font-black'
                                    : 'text-slate-300 font-semibold'
                                }
                              >
                                客 {it.away_team}{' '}
                                <span className="num">
                                  [{it.away_line}]@{Number(it.away_odds).toFixed(2)}
                                </span>
                                {isAwayWin ? ' ✓' : ''}
                              </span>
                            </div>

                            {/* Frozen Pre-Match Pick Line */}
                            <div className="text-[11px] text-slate-400">
                              開波前原先開：
                              {isPicked ? (
                                <span className="font-black text-amber-200 num ml-1">
                                  買{it.pred_side === 'HOME' ? '主' : '客'} {it.pred_team} [{pickedLine}]@{pickedOdds} ({it.pred_win_prob}%)
                                </span>
                              ) : (
                                <span className="text-slate-500 ml-1">當時判觀望（未出飛）</span>
                              )}
                            </div>
                          </div>

                          {/* Right: Auto-Graded Outcome Badge */}
                          <div className="flex items-center gap-2 shrink-0 self-start sm:self-center">
                            {isPending ? (
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500/15 border border-amber-500/35 text-amber-300 font-bold text-[11px]">
                                <Clock className="w-3.5 h-3.5" /> 待補錄賽果
                              </span>
                            ) : it.is_hit === 1 ? (
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/20 border border-emerald-500/50 text-emerald-300 font-black text-[11px] num">
                                <CheckCircle2 className="w-3.5 h-3.5" /> 過關{' '}
                                {it.pnl !== null ? `(+${Number(it.pnl).toFixed(2)}u)` : ''}
                              </span>
                            ) : it.is_hit === 0 ? (
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-500/20 border border-rose-500/50 text-rose-300 font-black text-[11px] num">
                                <XCircle className="w-3.5 h-3.5" /> 輸咗 (-1.00u)
                              </span>
                            ) : (
                              <span className="px-2.5 py-1 rounded-lg bg-slate-800 text-slate-400 font-bold text-[11px]">
                                觀望 · 實{isHomeWin ? '主勝' : '客勝'}
                              </span>
                            )}

                            <button
                              type="button"
                              onClick={() => handleDeleteLog(it.id)}
                              title="移除此筆戰績紀錄（不影響資料庫場次）"
                              className="p-1.5 rounded-lg bg-[#0a0e17] border border-slate-800 text-slate-500 hover:text-rose-400 hover:border-rose-500/40 cursor-pointer touch-manipulation"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
