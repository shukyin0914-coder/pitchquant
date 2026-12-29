import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  Trophy,
  XCircle,
} from 'lucide-react';
import { api } from '../api';
import type {
  PatternDuplicatesAuditResponse,
  PredictionLeagueRow,
  PredictionScoreboardResponse,
} from '../types';

type LeagueMetricTab = 'hits' | 'misses' | 'win_rate' | 'pnl';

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
  const [viewMode, setViewMode] = useState<'trifecta' | 'ai_hmm' | 'strict_dir' | 'legacy'>(() => {
    try {
      const saved =
        localStorage.getItem('pq_scoreboard_view_mode') ||
        localStorage.getItem('pq_odds_view_mode');
      if (saved === 'trifecta' || saved === 'ai_hmm' || saved === 'legacy' || saved === 'strict_dir') {
        return saved;
      }
      return 'strict_dir';
    } catch {
      return 'strict_dir';
    }
  });
  const handleChangeViewMode = (next: 'trifecta' | 'ai_hmm' | 'strict_dir' | 'legacy') => {
    setViewMode(next);
    setSource('ALL');
    try {
      localStorage.setItem('pq_scoreboard_view_mode', next);
      if (next !== 'trifecta') {
        localStorage.setItem('pq_odds_view_mode', next);
      }
    } catch {
      // ignore
    }
  };
  const [expandedDates, setExpandedDates] = useState<Record<string, boolean>>({});
  const [activeLeagueMetric, setActiveLeagueMetric] = useState<LeagueMetricTab | null>(null);
  const [minTwoSettled, setMinTwoSettled] = useState(false);
  const [pnlSortAsc, setPnlSortAsc] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [dupAudit, setDupAudit] = useState<PatternDuplicatesAuditResponse | null>(null);
  const [cleaningDups, setCleaningDups] = useState(false);
  const [confirmCleanup, setConfirmCleanup] = useState(false);
  const [cleanupNotice, setCleanupNotice] = useState<string | null>(null);
  const reqIdRef = useRef(0);

  const loadDupHealth = useCallback(() => {
    api
      .auditPatternDuplicates()
      .then((res) => setDupAudit(res))
      .catch(() => {
        // non-blocking background health check
      });
  }, []);

  const loadScoreboard = useCallback(() => {
    const reqId = ++reqIdRef.current;
    setLoading(true);
    api
      .getPredictionScoreboard({
        date_from: dateFrom,
        date_to: dateTo,
        league,
        source,
        view_mode: viewMode,
      })
      .then((res) => {
        if (reqId === reqIdRef.current) setData(res);
      })
      .catch(console.error)
      .finally(() => {
        if (reqId === reqIdRef.current) setLoading(false);
      });
    loadDupHealth();
  }, [dateFrom, dateTo, league, source, viewMode, loadDupHealth]);

  const handleOneClickCleanup = async () => {
    if (!confirmCleanup) {
      setConfirmCleanup(true);
      return;
    }
    setCleaningDups(true);
    setCleanupNotice(null);
    try {
      const res = await api.cleanupPatternDuplicates();
      setConfirmCleanup(false);
      setCleanupNotice(
        `✅ 雲端戰績同賽事庫已清理同步：合併 ${res.record_groups_merged} 組重複賽事（刪 ${res.records_removed} 筆）、移除 ${res.logs_removed} 筆重複戰績 ＋ ${res.orphan_logs_removed} 筆鬼影待補戰績${
          res.logs_synced_settled ? `、補齊 ${res.logs_synced_settled} 筆漏同步賽果` : ''
        }！`
      );
      loadScoreboard();
    } catch (e) {
      setCleanupNotice(`⚠️ 清理失敗：${e instanceof Error ? e.message : '未知錯誤'}`);
    } finally {
      setCleaningDups(false);
    }
  };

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
  const byLeague = data?.by_league || [];

  const toggleLeagueMetric = (metric: LeagueMetricTab) => {
    if (activeLeagueMetric === metric) {
      setActiveLeagueMetric(null);
    } else {
      setActiveLeagueMetric(metric);
      if (metric === 'pnl') setPnlSortAsc(false);
    }
  };

  // Top preview items for the 4 KPI cards
  const leaguePreviews = useMemo(() => {
    const settled = byLeague.filter((x) => x.settled > 0);
    const topHits = [...settled].filter((x) => x.hits > 0).sort((a, b) => b.hits - a.hits || b.pnl - a.pnl)[0] || null;
    const topMisses = [...settled].filter((x) => x.misses > 0).sort((a, b) => b.misses - a.misses || a.pnl - b.pnl)[0] || null;
    const ratePool = settled.filter((x) => x.settled >= 2).length > 0 ? settled.filter((x) => x.settled >= 2) : settled;
    const topWinRate =
      [...ratePool].sort(
        (a, b) => (b.hit_rate_pct ?? -1) - (a.hit_rate_pct ?? -1) || b.settled - a.settled || b.pnl - a.pnl
      )[0] || null;
    const topPnl = [...settled].sort((a, b) => b.pnl - a.pnl || b.hits - a.hits)[0] || null;
    const worstPnl = [...settled].sort((a, b) => a.pnl - b.pnl || b.misses - a.misses)[0] || null;
    const profitCount = settled.filter((x) => x.pnl > 0).length;
    const lossCount = settled.filter((x) => x.pnl < 0).length;
    return { settledCount: settled.length, topHits, topMisses, topWinRate, topPnl, worstPnl, profitCount, lossCount };
  }, [byLeague]);

  const rankedLeagues: PredictionLeagueRow[] = useMemo(() => {
    if (!activeLeagueMetric) return [];
    let list = byLeague.filter((x) => x.settled > 0);
    if (activeLeagueMetric === 'hits') {
      list = list.filter((x) => x.hits > 0).sort((a, b) => b.hits - a.hits || b.pnl - a.pnl || b.settled - a.settled);
    } else if (activeLeagueMetric === 'misses') {
      list = list.filter((x) => x.misses > 0).sort((a, b) => b.misses - a.misses || a.pnl - b.pnl || b.settled - a.settled);
    } else if (activeLeagueMetric === 'win_rate') {
      if (minTwoSettled) list = list.filter((x) => x.settled >= 2);
      list = [...list].sort(
        (a, b) => (b.hit_rate_pct ?? -1) - (a.hit_rate_pct ?? -1) || b.settled - a.settled || b.pnl - a.pnl
      );
    } else if (activeLeagueMetric === 'pnl') {
      if (minTwoSettled) list = list.filter((x) => x.settled >= 2);
      list = [...list].sort((a, b) =>
        pnlSortAsc
          ? a.pnl - b.pnl || (a.roi_pct ?? 0) - (b.roi_pct ?? 0)
          : b.pnl - a.pnl || (b.roi_pct ?? 0) - (a.roi_pct ?? 0)
      );
    }
    return list;
  }, [activeLeagueMetric, byLeague, minTwoSettled, pnlSortAsc]);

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
              {viewMode === 'trifecta'
                ? '🔥 三合一鐵膽模式：只計「新睇法 ＋ 舊睇法 ＋ AI自學習 HMM (≥60%)」三者完全同向一致場次，精準過濾陷阱盤。'
                : viewMode === 'ai_hmm'
                ? '🧠 AI自學習 HMM 模式：貝葉斯 2 狀態隱馬爾可夫連續估計聯賽 A/B 機率 ＋ 線上自學權重融合，零偷睇未來。'
                : viewMode === 'strict_dir'
                ? '🎯 新睇法模式：只統計「主客分家・零誤差 0.00」出飛場次，零偷睇未來，即時對比其餘三個引擎。'
                : '🔄 舊睇法模式：統計開波前原先鎖死之現行推薦（含主客鏡像），下方同步對照新睇法與 AI 成績。'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="inline-flex flex-wrap items-center gap-1 bg-[#0a0e17] p-0.5 rounded-xl border border-slate-800 text-[11px] font-black">
              <button
                type="button"
                onClick={() => handleChangeViewMode('trifecta')}
                className={`px-2 py-1 rounded-lg cursor-pointer touch-manipulation transition ${
                  viewMode === 'trifecta'
                    ? 'bg-orange-500/25 text-orange-200 border border-orange-400/65'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                🔥 三合一鐵膽
              </button>
              <button
                type="button"
                onClick={() => handleChangeViewMode('ai_hmm')}
                className={`px-2 py-1 rounded-lg cursor-pointer touch-manipulation transition ${
                  viewMode === 'ai_hmm'
                    ? 'bg-fuchsia-500/25 text-fuchsia-200 border border-fuchsia-400/60'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                🧠 AI自學習
              </button>
              <button
                type="button"
                onClick={() => handleChangeViewMode('strict_dir')}
                className={`px-2 py-1 rounded-lg cursor-pointer touch-manipulation transition ${
                  viewMode === 'strict_dir'
                    ? 'bg-emerald-500/25 text-emerald-200 border border-emerald-400/60'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                🎯 新睇法·分主客
              </button>
              <button
                type="button"
                onClick={() => handleChangeViewMode('legacy')}
                className={`px-2 py-1 rounded-lg cursor-pointer touch-manipulation transition ${
                  viewMode === 'legacy'
                    ? 'bg-amber-500/25 text-amber-200 border border-amber-400/55'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                🔄 舊睇法·鏡像
              </button>
            </div>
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

        {/* Live Cloud DB Health & 1-Click Ghost/Duplicate Cleanup Banner */}
        {cleanupNotice && (
          <div
            className={`px-3 py-2 rounded-xl text-xs font-bold flex items-center justify-between gap-2 ${
              cleanupNotice.startsWith('⚠️')
                ? 'bg-rose-500/15 border border-rose-500/45 text-rose-200'
                : 'bg-emerald-500/15 border border-emerald-500/40 text-emerald-200'
            }`}
          >
            <span>{cleanupNotice}</span>
            <button
              type="button"
              onClick={() => setCleanupNotice(null)}
              className="opacity-80 hover:opacity-100 text-xs font-black cursor-pointer px-1.5"
            >
              ✕
            </button>
          </div>
        )}
        {dupAudit && dupAudit.total_cleanable > 0 && (
          <div className="px-3 py-2.5 rounded-xl bg-amber-500/15 border border-amber-400/50 text-amber-100 text-xs flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-0.5">
              <div className="font-black text-amber-200">
                🧹 偵測到雲端資料庫有 {dupAudit.total_cleanable} 筆重複／OCR亂碼／鬼影待補紀錄（例：半截亂碼、同場錯字重複、已刪賽事殘留）
              </div>
              <div className="text-[11px] text-amber-100/85 num">
                異常／重複賽事 {dupAudit.extra_records} 筆 · 重複戰績 {Math.max(0, dupAudit.extra_logs - dupAudit.orphan_logs)} 筆 · 亂碼／鬼影戰績 {dupAudit.orphan_logs} 筆 · 漏同步賽果 {dupAudit.desync_settled_logs?.length ?? 0} 筆
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleOneClickCleanup}
                disabled={cleaningDups}
                className={`px-3 py-1.5 rounded-xl font-black text-xs cursor-pointer touch-manipulation transition ${
                  confirmCleanup
                    ? 'bg-rose-500 hover:bg-rose-400 text-slate-950'
                    : 'bg-amber-400 hover:bg-amber-300 text-slate-950'
                }`}
              >
                {cleaningDups
                  ? '清理中...'
                  : confirmCleanup
                  ? `再撳確認清理 (${dupAudit.total_cleanable}筆)`
                  : '一鍵清理同步'}
              </button>
              {confirmCleanup && (
                <button
                  type="button"
                  onClick={() => setConfirmCleanup(false)}
                  className="px-2 py-1.5 rounded-xl bg-slate-800 text-slate-300 text-xs font-bold cursor-pointer"
                >
                  取消
                </button>
              )}
            </div>
          </div>
        )}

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

            <button
              type="button"
              onClick={() => toggleLeagueMetric('hits')}
              title="點擊睇邊啲聯賽過關最多"
              className={`bg-[#0a0e17] rounded-xl p-2.5 text-center cursor-pointer touch-manipulation transition border ${
                activeLeagueMetric === 'hits'
                  ? 'border-emerald-400 ring-1 ring-emerald-400/50 bg-emerald-500/10'
                  : 'border-emerald-500/30 hover:border-emerald-400/65 hover:bg-emerald-500/5'
              }`}
            >
              <div className="text-[10px] text-emerald-400 flex items-center justify-center gap-1">
                <span>✅ 過關場數</span>
                {activeLeagueMetric === 'hits' ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3 opacity-70" />}
              </div>
              <div className="text-lg font-black text-emerald-300 mt-0.5">{s.hits}</div>
              <div className="text-[10px] text-slate-500">已結算 {s.settled_picked} 場</div>
              {leaguePreviews.topHits && (
                <div className="text-[10px] text-emerald-300/85 truncate mt-1 pt-1 border-t border-slate-800/80">
                  最多：{leaguePreviews.topHits.league} {leaguePreviews.topHits.hits}場
                </div>
              )}
            </button>

            <button
              type="button"
              onClick={() => toggleLeagueMetric('misses')}
              title="點擊睇邊啲聯賽輸咗最多"
              className={`bg-[#0a0e17] rounded-xl p-2.5 text-center cursor-pointer touch-manipulation transition border ${
                activeLeagueMetric === 'misses'
                  ? 'border-rose-400 ring-1 ring-rose-400/50 bg-rose-500/10'
                  : 'border-rose-500/30 hover:border-rose-400/65 hover:bg-rose-500/5'
              }`}
            >
              <div className="text-[10px] text-rose-400 flex items-center justify-center gap-1">
                <span>❌ 輸咗場數</span>
                {activeLeagueMetric === 'misses' ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3 opacity-70" />}
              </div>
              <div className="text-lg font-black text-rose-300 mt-0.5">{s.misses}</div>
              <div className="text-[10px] text-slate-500">
                {s.settled_picked > 0 ? `未中率 ${((s.misses / s.settled_picked) * 100).toFixed(1)}%` : '—'}
              </div>
              {leaguePreviews.topMisses && (
                <div className="text-[10px] text-rose-300/85 truncate mt-1 pt-1 border-t border-slate-800/80">
                  最多：{leaguePreviews.topMisses.league} {leaguePreviews.topMisses.misses}場
                </div>
              )}
            </button>

            <button
              type="button"
              onClick={() => toggleLeagueMetric('win_rate')}
              title="點擊睇各聯賽實戰勝率排行"
              className={`bg-[#0a0e17] rounded-xl p-2.5 text-center cursor-pointer touch-manipulation transition border ${
                activeLeagueMetric === 'win_rate'
                  ? 'border-sky-400 ring-1 ring-sky-400/50 bg-sky-500/10'
                  : 'border-sky-500/35 hover:border-sky-400/65 hover:bg-sky-500/5'
              }`}
            >
              <div className="text-[10px] text-sky-300 flex items-center justify-center gap-1">
                <span>實戰勝率</span>
                {activeLeagueMetric === 'win_rate' ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3 opacity-70" />}
              </div>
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
              {leaguePreviews.topWinRate && (
                <div className="text-[10px] text-sky-300/85 truncate mt-1 pt-1 border-t border-slate-800/80">
                  最準：{leaguePreviews.topWinRate.league} {leaguePreviews.topWinRate.hit_rate_pct}%
                </div>
              )}
            </button>

            <button
              type="button"
              onClick={() => toggleLeagueMetric('pnl')}
              title="點擊睇邊啲聯賽最賺／最蝕"
              className={`col-span-2 sm:col-span-1 bg-[#0a0e17] rounded-xl p-2.5 text-center cursor-pointer touch-manipulation transition border ${
                activeLeagueMetric === 'pnl'
                  ? 'border-amber-400 ring-1 ring-amber-400/50 bg-amber-500/10'
                  : 'border-amber-500/35 hover:border-amber-400/65 hover:bg-amber-500/5'
              }`}
            >
              <div className="text-[10px] text-amber-300 flex items-center justify-center gap-1">
                <span>實戰平注盈虧</span>
                {activeLeagueMetric === 'pnl' ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3 opacity-70" />}
              </div>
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
              {leaguePreviews.topPnl && (
                <div className="text-[10px] text-amber-300/85 truncate mt-1 pt-1 border-t border-slate-800/80">
                  最賺：{leaguePreviews.topPnl.league}{' '}
                  {leaguePreviews.topPnl.pnl > 0
                    ? `+${leaguePreviews.topPnl.pnl.toFixed(2)}u`
                    : `${leaguePreviews.topPnl.pnl.toFixed(2)}u`}
                </div>
              )}
            </button>
          </div>
        )}

        {/* Expandable Per-League Breakdown Drawer (Click any of the 4 KPI cards above!) */}
        {activeLeagueMetric && (
          <div className="bg-[#0a0e17] border border-slate-700/80 rounded-2xl p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center gap-1 text-xs font-black text-slate-100 mr-1">
                  <Trophy className="w-3.5 h-3.5 text-amber-400" /> 各聯賽實戰拆解
                </span>
                {(
                  [
                    { k: 'hits', label: '✅ 過關聯賽', activeCls: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50' },
                    { k: 'misses', label: '❌ 輸波聯賽', activeCls: 'bg-rose-500/20 text-rose-300 border-rose-500/50' },
                    { k: 'win_rate', label: '🎯 勝率排行', activeCls: 'bg-sky-500/20 text-sky-300 border-sky-500/50' },
                    { k: 'pnl', label: '💰 盈虧排行', activeCls: 'bg-amber-500/20 text-amber-300 border-amber-500/50' },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.k}
                    type="button"
                    onClick={() => setActiveLeagueMetric(t.k)}
                    className={`px-2 py-1 rounded-lg text-[11px] font-bold border cursor-pointer touch-manipulation transition ${
                      activeLeagueMetric === t.k
                        ? t.activeCls
                        : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1.5 text-[11px]">
                {(activeLeagueMetric === 'win_rate' || activeLeagueMetric === 'pnl') && (
                  <button
                    type="button"
                    onClick={() => setMinTwoSettled((v) => !v)}
                    className={`px-2 py-1 rounded-lg font-bold border cursor-pointer touch-manipulation ${
                      minTwoSettled
                        ? 'bg-sky-500/20 text-sky-300 border-sky-500/45'
                        : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-200'
                    }`}
                  >
                    {minTwoSettled ? '✓ 只睇 ≥2 場' : '只睇 ≥2 場'}
                  </button>
                )}
                {activeLeagueMetric === 'pnl' && (
                  <button
                    type="button"
                    onClick={() => setPnlSortAsc((v) => !v)}
                    className="px-2 py-1 rounded-lg font-bold border bg-slate-900 border-slate-700 text-slate-200 hover:bg-slate-800 cursor-pointer touch-manipulation"
                  >
                    {pnlSortAsc ? '最蝕排先 ↑' : '最賺排先 ↓'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setActiveLeagueMetric(null)}
                  className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold cursor-pointer touch-manipulation"
                >
                  收起 ▲
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-slate-400">
              <span>
                共 <strong className="text-slate-200">{leaguePreviews.settledCount}</strong> 個已結算聯賽（
                <span className="text-emerald-300 font-bold">賺錢 {leaguePreviews.profitCount}</span> ·{' '}
                <span className="text-rose-300 font-bold">蝕錢 {leaguePreviews.lossCount}</span>）· 點擊任何聯賽即可即時篩選下方場次
              </span>
              {league !== 'ALL' && (
                <button
                  type="button"
                  onClick={() => setLeague('ALL')}
                  className="text-amber-300 underline font-bold cursor-pointer"
                >
                  目前篩選：{league}（點此還原全部）
                </button>
              )}
            </div>

            {rankedLeagues.length === 0 ? (
              <div className="py-5 text-center text-xs text-slate-500">
                呢個篩選條件下暫時未有已結算聯賽紀錄。
              </div>
            ) : (
              <div className="max-h-72 overflow-y-auto space-y-1.5 pr-0.5">
                {rankedLeagues.map((row, idx) => {
                  const isSelected = league === row.league;
                  const winPct = row.hit_rate_pct ?? 0;
                  return (
                    <button
                      key={row.league}
                      type="button"
                      onClick={() => setLeague(isSelected ? 'ALL' : row.league)}
                      className={`block w-full text-left px-3 py-2.5 rounded-xl border transition cursor-pointer touch-manipulation ${
                        isSelected
                          ? 'bg-emerald-500/15 border-emerald-400/60'
                          : 'bg-[#121826] border-slate-800/90 hover:border-slate-600'
                      }`}
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                        <div className="flex items-start gap-2 min-w-0 sm:flex-1">
                          <span
                            className={`w-5 h-5 mt-0.5 rounded-md inline-flex items-center justify-center text-[10px] font-black num shrink-0 ${
                              idx < 3
                                ? activeLeagueMetric === 'misses' || (activeLeagueMetric === 'pnl' && pnlSortAsc)
                                  ? 'bg-rose-500/25 text-rose-300'
                                  : 'bg-amber-400/25 text-amber-300'
                                : 'bg-slate-800 text-slate-400'
                            }`}
                          >
                            {idx + 1}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-xs font-black text-slate-100 break-words">{row.league}</span>
                              {isSelected && (
                                <span className="px-1.5 py-0.5 rounded bg-emerald-500/25 text-emerald-300 text-[9px] font-black shrink-0">
                                  已篩選
                                </span>
                              )}
                              {row.dominant_code && row.dominant_pct != null && ((row.a_count || 0) + (row.b_count || 0)) >= 3 && (
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[9.5px] font-black num border shrink-0 ${
                                    ((row.a_count || 0) + (row.b_count || 0)) >= 6 && row.dominant_pct >= 75
                                      ? row.dominant_code === 'A'
                                        ? 'bg-amber-500/20 text-amber-200 border-amber-400/50'
                                        : 'bg-violet-500/20 text-violet-200 border-violet-400/50'
                                      : 'bg-slate-900 text-slate-400 border-slate-800'
                                  }`}
                                >
                                  {((row.a_count || 0) + (row.b_count || 0)) >= 6 && row.dominant_pct >= 75
                                    ? `📌 定死 ${row.dominant_code} ${Math.round(row.dominant_pct)}%`
                                    : row.dominant_pct >= 62
                                    ? `偏 ${row.dominant_code} ${Math.round(row.dominant_pct)}%`
                                    : '波段交替'}
                                </span>
                              )}
                              {row.stay_rate_pct != null && (
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[9.5px] font-bold num border shrink-0 ${
                                    row.stay_rate_pct >= 75
                                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                                      : row.stay_rate_pct <= 55
                                      ? 'bg-rose-500/15 text-rose-300 border-rose-500/35'
                                      : 'bg-slate-900 text-slate-400 border-slate-800'
                                  }`}
                                >
                                  連莊 {Math.round(row.stay_rate_pct)}%
                                </span>
                              )}
                            </div>
                            <div className="mt-1.5 flex flex-wrap items-center gap-2">
                              <div className="h-1.5 w-24 sm:w-36 rounded-full bg-slate-800 overflow-hidden flex shrink-0">
                                <div className="h-full bg-emerald-400" style={{ width: `${winPct}%` }} />
                                <div className="h-full bg-rose-400/80" style={{ width: `${100 - winPct}%` }} />
                              </div>
                              {row.trail_codes_chrono && row.trail_codes_chrono.length > 0 && (
                                <div className="inline-flex flex-wrap items-center gap-0.5 num">
                                  {row.trail_codes_chrono.slice(-10).map((c, ci, arr) => {
                                    const isLast = ci === arr.length - 1;
                                    return (
                                      <span
                                        key={ci}
                                        className={`inline-flex items-center justify-center w-[15px] h-[15px] rounded text-[9px] font-black border ${
                                          c === 'A'
                                            ? 'bg-amber-500/20 text-amber-300 border-amber-500/45'
                                            : 'bg-violet-500/20 text-violet-300 border-violet-500/45'
                                        } ${isLast ? 'ring-1 ring-white/75 brightness-125' : 'opacity-80'}`}
                                      >
                                        {c}
                                      </span>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] num pl-7 sm:pl-0 sm:shrink-0">
                          <span
                            className={`px-2 py-0.5 rounded-lg font-black ${
                              activeLeagueMetric === 'hits'
                                ? 'bg-emerald-500/25 text-emerald-200 border border-emerald-500/45'
                                : 'bg-slate-900 text-emerald-300'
                            }`}
                          >
                            ✅ {row.hits}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-lg font-black ${
                              activeLeagueMetric === 'misses'
                                ? 'bg-rose-500/25 text-rose-200 border border-rose-500/45'
                                : 'bg-slate-900 text-rose-300'
                            }`}
                          >
                            ❌ {row.misses}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-lg font-black ${
                              activeLeagueMetric === 'win_rate'
                                ? 'bg-sky-500/25 text-sky-200 border border-sky-500/45'
                                : 'bg-slate-900 text-sky-300'
                            }`}
                          >
                            {row.hit_rate_pct !== null ? `${row.hit_rate_pct}%` : '—'}
                            <span className="text-[10px] opacity-75 ml-0.5">({row.settled}場)</span>
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-lg font-black text-right ${
                              activeLeagueMetric === 'pnl'
                                ? row.pnl >= 0
                                  ? 'bg-emerald-500/25 text-emerald-200 border border-emerald-500/45'
                                  : 'bg-rose-500/25 text-rose-200 border border-rose-500/45'
                                : row.pnl >= 0
                                ? 'bg-slate-900 text-emerald-400'
                                : 'bg-slate-900 text-rose-400'
                            }`}
                          >
                            {row.pnl > 0 ? `+${row.pnl.toFixed(2)}u` : `${row.pnl.toFixed(2)}u`}
                            {row.roi_pct !== null && (
                              <span className="text-[9.5px] opacity-80 ml-1">
                                ({row.roi_pct > 0 ? '+' : ''}
                                {row.roi_pct}%)
                              </span>
                            )}
                          </span>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Parallel 4-Engine Benchmark Strip + Quick League Breakdown Button */}
        {s && (
          <div className="px-3 py-2 rounded-xl bg-[#0a0e17] border border-slate-800 text-[11px] text-slate-400 num flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-2">
            <div className="grid grid-cols-1 sm:flex sm:flex-wrap sm:items-center gap-1.5 w-full sm:w-auto">
              {(
                [
                  {
                    id: 'trifecta' as const,
                    label: '🔥 三合一',
                    hits: s.trifecta_hits ?? 0,
                    settled: s.trifecta_settled ?? 0,
                    rate: s.trifecta_hit_rate_pct,
                    pnl: s.trifecta_pnl ?? 0,
                    activeCls: 'bg-orange-500/20 border-orange-400/60 text-orange-100',
                    idleCls: 'bg-slate-900/90 border-slate-800 text-orange-200/85 hover:border-orange-400/45',
                  },
                  {
                    id: 'ai_hmm' as const,
                    label: '🧠 AI自學習',
                    hits: s.ai_hmm_hits ?? 0,
                    settled: s.ai_hmm_settled ?? 0,
                    rate: s.ai_hmm_hit_rate_pct,
                    pnl: s.ai_hmm_pnl ?? 0,
                    activeCls: 'bg-fuchsia-500/20 border-fuchsia-400/60 text-fuchsia-100',
                    idleCls: 'bg-slate-900/90 border-slate-800 text-fuchsia-200/85 hover:border-fuchsia-400/45',
                  },
                  {
                    id: 'strict_dir' as const,
                    label: '🎯 新睇法',
                    hits: s.strict_dir_hits ?? 0,
                    settled: s.strict_dir_settled ?? 0,
                    rate: s.strict_dir_hit_rate_pct,
                    pnl: s.strict_dir_pnl ?? 0,
                    activeCls: 'bg-emerald-500/20 border-emerald-400/60 text-emerald-100',
                    idleCls: 'bg-slate-900/90 border-slate-800 text-emerald-200/85 hover:border-emerald-400/45',
                  },
                  {
                    id: 'legacy' as const,
                    label: '🔄 舊睇法',
                    hits: s.legacy_hits ?? 0,
                    settled: s.legacy_settled ?? 0,
                    rate: s.legacy_hit_rate_pct,
                    pnl: s.legacy_pnl ?? 0,
                    activeCls: 'bg-amber-500/20 border-amber-400/60 text-amber-100',
                    idleCls: 'bg-slate-900/90 border-slate-800 text-amber-200/85 hover:border-amber-400/45',
                  },
                ] as const
              ).map((b) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => handleChangeViewMode(b.id)}
                  className={`w-full sm:w-auto px-2.5 py-1.5 sm:py-1 rounded-lg border text-[11px] sm:text-[10.5px] font-bold cursor-pointer touch-manipulation transition flex items-center justify-between sm:justify-start gap-2 sm:gap-1 ${
                    viewMode === b.id ? b.activeCls : b.idleCls
                  }`}
                >
                  <span>{b.label}</span>
                  <span className="inline-flex items-center gap-1.5">
                    <span>
                      {b.settled > 0 ? `${b.hits}/${b.settled} (${b.rate ?? '—'}%)` : '0場'}
                    </span>
                    {b.settled > 0 && (
                      <span className={b.pnl >= 0 ? 'text-emerald-300' : 'text-rose-300'}>
                        {b.pnl > 0 ? `+${b.pnl.toFixed(1)}u` : `${b.pnl.toFixed(1)}u`}
                      </span>
                    )}
                  </span>
                </button>
              ))}
              {s.ai_w_strict_pct !== undefined && (
                <span className="text-[10px] text-slate-500 pt-0.5 sm:pt-0 sm:ml-0.5">
                  自學權重 新{s.ai_w_strict_pct}%/舊{(100 - s.ai_w_strict_pct).toFixed(1)}%
                </span>
              )}
            </div>
            {leaguePreviews.settledCount > 0 && (
              <button
                type="button"
                onClick={() => setActiveLeagueMetric(activeLeagueMetric ? null : 'pnl')}
                className="inline-flex items-center gap-1 text-amber-300 hover:text-amber-200 font-bold cursor-pointer touch-manipulation"
              >
                <Trophy className="w-3 h-3" />
                {activeLeagueMetric ? '收起聯賽拆解 ▲' : `展開 ${leaguePreviews.settledCount} 個聯賽盈虧／勝率榜 ▾`}
              </button>
            )}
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
          {viewMode === 'strict_dir' ? (
            <>
              <option value="TRIFECTA">🔥 只睇三合一鐵膽</option>
              <option value="P1">🎯 只睇同向 ①優先</option>
              <option value="P2">🎯 只睇同向 ②次選反推</option>
            </>
          ) : viewMode === 'legacy' ? (
            <>
              <option value="TRIFECTA">🔥 只睇三合一鐵膽</option>
              <option value="STRICT_DIR">🎯 只睇新睇法同時有出飛</option>
              <option value="CYCLE">🔄 只睇聯賽循環推薦</option>
              <option value="CYCLE_P1">🔄 只睇循環 ①優先</option>
              <option value="CYCLE_P2">🔄 只睇循環 ②次選</option>
              <option value="GOLDEN">★ 只睇黃金配對</option>
            </>
          ) : (
            <option value="TRIFECTA">🔥 只睇三合一鐵膽</option>
          )}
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
                {/* Day Summary Header (iOS Safari safe: block button wrapping inner flex div) */}
                <button
                  type="button"
                  onClick={() =>
                    setExpandedDates((prev) => ({ ...prev, [day.date]: !isOpen }))
                  }
                  className="block w-full px-4 py-3 bg-[#151e30] hover:bg-[#19243a] text-left cursor-pointer touch-manipulation transition"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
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
                  </div>
                </button>

                {/* Match-by-Match Pre-Match Pick vs Actual Outcome */}
                {isOpen && (
                  <div className="divide-y divide-slate-800/75">
                    {day.items.map((it) => {
                      const isTrifectaMode = viewMode === 'trifecta';
                      const isAiMode = viewMode === 'ai_hmm';
                      const isStrictMode = viewMode === 'strict_dir';
                      const isTrifectaItem = it.trifecta_side === 'HOME' || it.trifecta_side === 'AWAY';
                      const activeSide = isTrifectaMode
                        ? it.trifecta_side || 'NEUTRAL'
                        : isAiMode
                        ? it.ai_hmm_side || 'NEUTRAL'
                        : isStrictMode
                        ? it.strict_dir_side || 'NEUTRAL'
                        : it.pred_side;
                      const activeHit = isTrifectaMode
                        ? it.trifecta_hit ?? null
                        : isAiMode
                        ? it.ai_hmm_hit ?? null
                        : isStrictMode
                        ? it.strict_dir_hit ?? null
                        : it.is_hit;
                      const activePnl = isTrifectaMode
                        ? it.trifecta_pnl ?? null
                        : isAiMode
                        ? it.ai_hmm_pnl ?? null
                        : isStrictMode
                        ? it.strict_dir_pnl ?? null
                        : it.pnl;
                      const activeLabel = isTrifectaMode
                        ? isTrifectaItem
                          ? `🔥 三合一鐵膽 (AI ${it.ai_hmm_prob ?? '—'}%)`
                          : '⏸️ 未達三合一'
                        : isAiMode
                        ? it.ai_hmm_side === 'HOME' || it.ai_hmm_side === 'AWAY'
                          ? `🧠 AI自學習 HMM (${it.ai_hmm_prob ?? '—'}%)`
                          : `⏸️ AI觀望 (${it.ai_hmm_prob ?? '—'}%)`
                        : isStrictMode
                        ? it.strict_dir_side === 'HOME' || it.strict_dir_side === 'AWAY'
                          ? `🎯 ${it.strict_dir_label || '主客分家 0.00'}`
                          : '⏸️ 分主客觀望'
                        : it.pred_label;
                      const activeTeam =
                        activeSide === 'HOME'
                          ? it.home_team
                          : activeSide === 'AWAY'
                          ? it.away_team
                          : null;
                      const isPicked = activeSide === 'HOME' || activeSide === 'AWAY';
                      const isHomeWin = it.actual_result === 'HOME_WIN';
                      const isAwayWin = it.actual_result === 'AWAY_WIN';
                      const isPending = it.actual_result === 'PENDING';
                      const pickedOdds =
                        activeSide === 'HOME'
                          ? Number(it.home_odds).toFixed(2)
                          : activeSide === 'AWAY'
                          ? Number(it.away_odds).toFixed(2)
                          : null;
                      const pickedLine =
                        activeSide === 'HOME'
                          ? it.home_line
                          : activeSide === 'AWAY'
                          ? it.away_line
                          : null;
                      const otherSide = isStrictMode ? it.pred_side : (it.strict_dir_side || 'NEUTRAL');

                      return (
                        <div
                          key={it.id}
                          className={`p-3 sm:px-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs hover:bg-slate-800/20 ${
                            isTrifectaItem ? 'bg-orange-500/[0.04]' : ''
                          }`}
                        >
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] text-slate-400">
                              <span className="font-bold text-slate-300">{it.league}</span>
                              {it.kickoff_time && <span className="num">· {it.kickoff_time}</span>}
                              {!isTrifectaMode && isTrifectaItem && (
                                <span className="px-1.5 py-0.5 rounded font-black text-[10px] border bg-orange-500/20 text-orange-200 border-orange-400/55">
                                  🔥 三合一鐵膽
                                </span>
                              )}
                              {activeLabel && (
                                <span
                                  className={`px-1.5 py-0.5 rounded font-bold text-[10px] border ${
                                    isPicked
                                      ? isTrifectaMode
                                        ? 'bg-orange-500/20 text-orange-200 border-orange-400/55'
                                        : isAiMode
                                        ? 'bg-fuchsia-500/20 text-fuchsia-200 border-fuchsia-400/55'
                                        : isStrictMode
                                        ? 'bg-emerald-500/15 text-emerald-200 border-emerald-500/35'
                                        : 'bg-sky-500/12 text-sky-200 border-sky-500/30'
                                      : 'bg-slate-800/80 text-slate-400 border-slate-700'
                                  }`}
                                >
                                  {activeLabel}
                                </span>
                              )}
                              {!isAiMode && !isTrifectaMode && it.ai_hmm_side && it.ai_hmm_side !== 'NEUTRAL' && (
                                <span className="px-1.5 py-0.5 rounded font-bold text-[10px] border bg-fuchsia-500/15 text-fuchsia-200 border-fuchsia-400/40 num">
                                  🧠 AI買{it.ai_hmm_side === 'HOME' ? '主' : '客'} {it.ai_hmm_prob ?? '—'}%
                                </span>
                              )}
                              {viewMode === 'legacy' && it.strict_dir_side && it.strict_dir_side !== 'NEUTRAL' && (
                                <span
                                  className={`px-1.5 py-0.5 rounded font-bold text-[10px] border ${
                                    it.strict_dir_side === it.pred_side
                                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                                      : 'bg-rose-500/15 text-rose-300 border-rose-500/35'
                                  }`}
                                >
                                  {it.strict_dir_side === it.pred_side
                                    ? '🎯 新睇法同向'
                                    : `⚡ 新睇法買${it.strict_dir_side === 'HOME' ? '主' : '客'}`}
                                </span>
                              )}
                              {isStrictMode && !isPicked && otherSide !== 'NEUTRAL' && (
                                <span className="px-1.5 py-0.5 rounded font-bold text-[10px] border bg-amber-500/12 text-amber-300 border-amber-500/35">
                                  🛡️ 避開舊睇法買{otherSide === 'HOME' ? '主' : '客'}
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
                              {isTrifectaMode
                                ? '🔥 三合一鐵膽（新＋舊＋AI）：'
                                : isAiMode
                                ? '🧠 AI自學習 HMM：'
                                : isStrictMode
                                ? '🎯 新睇法（主客分家 0.00）：'
                                : '🔄 開波前原先開：'}
                              {isPicked ? (
                                <span className="font-black text-amber-200 num ml-1">
                                  買{activeSide === 'HOME' ? '主' : '客'} {activeTeam} [{pickedLine}]@{pickedOdds}
                                  {isAiMode || isTrifectaMode
                                    ? ` (AI ${it.ai_hmm_prob ?? '—'}%)`
                                    : !isStrictMode
                                    ? ` (${it.pred_win_prob}%)`
                                    : ''}
                                </span>
                              ) : (
                                <span className="text-slate-500 ml-1">
                                  {isTrifectaMode
                                    ? '三者未完全一致（跳過）'
                                    : isAiMode
                                    ? 'HMM 綜合勝率未達 60%（觀望）'
                                    : isStrictMode
                                    ? '同主客方向樣本不足（觀望未出飛）'
                                    : '當時判觀望（未出飛）'}
                                </span>
                              )}
                            </div>
                          </div>

                          {/* Right: Auto-Graded Outcome Badge */}
                          <div className="flex items-center gap-2 shrink-0 self-start sm:self-center">
                            {isPending ? (
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500/15 border border-amber-500/35 text-amber-300 font-bold text-[11px]">
                                <Clock className="w-3.5 h-3.5" /> 待補錄賽果
                              </span>
                            ) : activeHit === 1 ? (
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/20 border border-emerald-500/50 text-emerald-300 font-black text-[11px] num">
                                <CheckCircle2 className="w-3.5 h-3.5" /> 過關{' '}
                                {activePnl !== null ? `(+${Number(activePnl).toFixed(2)}u)` : ''}
                              </span>
                            ) : activeHit === 0 ? (
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-500/20 border border-rose-500/50 text-rose-300 font-black text-[11px] num">
                                <XCircle className="w-3.5 h-3.5" /> 輸咗 (-1.00u)
                              </span>
                            ) : (
                              <span className="px-2.5 py-1 rounded-lg bg-slate-800 text-slate-400 font-bold text-[11px]">
                                觀望 · 實{isHomeWin ? '主勝' : '客勝'}
                              </span>
                            )}

                            {confirmDeleteId === it.id ? (
                              <div className="inline-flex items-center gap-1 bg-rose-500/15 border border-rose-500/55 rounded-lg px-2 py-0.5 text-[10.5px]">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setConfirmDeleteId(null);
                                    handleDeleteLog(it.id);
                                  }}
                                  className="px-1.5 py-0.5 rounded bg-rose-500 text-white font-black cursor-pointer touch-manipulation"
                                >
                                  確定刪
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(null)}
                                  className="px-1 py-0.5 text-slate-300 hover:text-white font-bold cursor-pointer touch-manipulation"
                                >
                                  取消
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(it.id)}
                                title="移除此筆戰績紀錄（不影響資料庫場次）"
                                className="p-2 rounded-lg bg-[#0a0e17] border border-slate-800 text-slate-500 hover:text-rose-400 hover:border-rose-500/40 cursor-pointer touch-manipulation"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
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
