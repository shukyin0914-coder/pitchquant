import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, RefreshCw, Search, Sparkles, Trophy, Zap } from 'lucide-react';
import { api } from '../api';
import type { GoldenPairEntry, GoldenPairsResponse } from '../types';

type BoardSubTab = 'pairs' | 'polarity';
type PairPreset = 'golden' | 'high_sample' | 'all_multi' | 'all';
type PolarityPreset = 'strong_ab' | 'hot' | 'cold' | 'all';

interface GoldenPairsViewProps {
  refreshSignal?: number;
  onDataMutated?: () => void;
}

export const GoldenPairsView: React.FC<GoldenPairsViewProps> = ({
  refreshSignal = 0,
  onDataMutated,
}) => {
  const [data, setData] = useState<GoldenPairsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [subTab, setSubTab] = useState<BoardSubTab>('pairs');
  const [leagueFilter, setLeagueFilter] = useState('ALL');
  const [pairPreset, setPairPreset] = useState<PairPreset>('golden');
  const [polPreset, setPolPreset] = useState<PolarityPreset>('strong_ab');
  const [query, setQuery] = useState('');
  const [expandedPair, setExpandedPair] = useState<string | null>(null);

  const loadBoard = useCallback(() => {
    setLoading(true);
    api
      .getGoldenPairs(leagueFilter)
      .then(setData)
      .catch(console.error)
      .finally(() => setLoading(false));
  }, [leagueFilter]);

  useEffect(() => {
    loadBoard();
  }, [loadBoard, refreshSignal]);

  const handleFlipCode = async (
    matchId: number,
    result: 'HOME_WIN' | 'AWAY_WIN',
    currentCode: 'A' | 'B' | null
  ) => {
    const nextCode: 'A' | 'B' = currentCode === 'A' ? 'B' : 'A';
    try {
      await api.settlePatternRecord(matchId, result, nextCode);
      loadBoard();
      onDataMutated?.();
    } catch (err) {
      console.error(err);
    }
  };

  const filteredPairs = useMemo(() => {
    if (!data) return [];
    const kw = query.trim().toLowerCase();
    return data.pairs
      .filter((p) => {
        if (pairPreset === 'golden') return p.is_golden;
        if (pairPreset === 'high_sample') return p.total >= 4;
        if (pairPreset === 'all_multi') return p.total >= 2;
        return true;
      })
      .filter((p) => {
        if (!kw) return true;
        const text = `${p.win_line}@${p.win_odds_str} ${p.lose_line}@${p.lose_odds_str}`.toLowerCase();
        return text.includes(kw);
      });
  }, [data, pairPreset, query]);

  const filteredPolarity = useMemo(() => {
    if (!data) return [];
    const kw = query.trim().toLowerCase();
    const list = data.side_polarity
      .filter((s) => {
        if (polPreset === 'strong_ab') return s.ab_gap_pct >= 40 && s.a_total >= 2 && s.b_total >= 2;
        if (polPreset === 'hot') return s.total >= 6 && s.pass_pct >= 70;
        if (polPreset === 'cold') return s.total >= 6 && s.pass_pct <= 28;
        return true;
      })
      .filter((s) => {
        if (!kw) return true;
        return `${s.line}@${s.odds_str}`.toLowerCase().includes(kw);
      });
    if (polPreset === 'hot') {
      return [...list].sort((a, b) => b.pass_pct - a.pass_pct || b.total - a.total);
    }
    if (polPreset === 'cold') {
      return [...list].sort((a, b) => a.pass_pct - b.pass_pct || b.total - a.total);
    }
    return list;
  }, [data, polPreset, query]);

  const renderPairMatches = (p: GoldenPairEntry) => (
    <div className="mt-2.5 pt-2.5 border-t border-slate-800/80 space-y-1.5 text-[11px]">
      <div className="flex flex-wrap items-center justify-between gap-1 text-slate-400">
        <span>
          歷史明細（共 {p.total} 場 · 不分主客自動合併鏡像）
        </span>
        <div className="flex flex-wrap items-center gap-2 num text-[10px]">
          {p.a_pref && (
            <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/35">
              A 盤多過：{p.a_pref}
            </span>
          )}
          {p.b_pref && (
            <span className="px-1.5 py-0.5 rounded bg-violet-500/15 text-violet-300 border border-violet-500/35">
              B 盤多過：{p.b_pref}
            </span>
          )}
        </div>
      </div>

      <div className="space-y-1 max-h-60 overflow-y-auto">
        {p.matches.map((m) => (
          <div
            key={m.id}
            className="flex flex-wrap items-center justify-between gap-1.5 bg-[#121826] border border-slate-800/70 rounded-lg px-2.5 py-1.5"
          >
            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
              <span
                className={`px-1.5 py-0.5 rounded font-black text-[10px] ${
                  m.win_side_won
                    ? 'bg-emerald-500/20 text-emerald-300'
                    : 'bg-rose-500/20 text-rose-300'
                }`}
              >
                {m.win_side_won ? '✓中' : '✗爆'}
              </span>
              <span className="num text-[10px] text-slate-500">{m.date}</span>
              <span className="text-[10px] text-slate-400">{m.league}</span>
              <span className={m.result === 'HOME_WIN' ? 'text-emerald-300 font-bold' : 'text-slate-300'}>
                主 {m.home_team} [{m.home_line}]@{m.home_odds}
                {m.result === 'HOME_WIN' ? ' ✓' : ''}
              </span>
              <span className="text-slate-600">vs</span>
              <span className={m.result === 'AWAY_WIN' ? 'text-emerald-300 font-bold' : 'text-slate-300'}>
                客 {m.away_team} [{m.away_line}]@{m.away_odds}
                {m.result === 'AWAY_WIN' ? ' ✓' : ''}
              </span>
            </div>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                handleFlipCode(m.id, m.result, m.zheng_fan);
              }}
              title="一鍵修正代碼 A ↔ B"
              className={`px-1.5 py-0.5 rounded-md border font-black num text-[10px] cursor-pointer touch-manipulation shrink-0 ${
                m.zheng_fan === 'A'
                  ? 'bg-amber-500/20 text-amber-300 border-amber-500/45'
                  : m.zheng_fan === 'B'
                  ? 'bg-violet-500/20 text-violet-300 border-violet-500/45'
                  : 'bg-slate-800 text-slate-400 border-slate-700'
              }`}
            >
              {m.zheng_fan ? `${m.zheng_fan} ⇄` : '+標A'}
            </button>
          </div>
        ))}
      </div>
    </div>
  );

  return (
    <div className="space-y-4">
      {/* Top Banner & Live KPIs */}
      <div className="bg-gradient-to-br from-amber-500/12 via-[#121826] to-[#0d1320] border border-amber-500/35 rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-base font-black text-amber-300 inline-flex items-center gap-2">
              <Trophy className="w-5 h-5" /> 純馬會截圖庫 · 0.00 誤差精確配對 & 極性榜
            </h2>
            <p className="text-xs text-slate-300 mt-1 leading-relaxed">
              100% 只用你自己上傳嘅馬會截圖 Raw Data 實時統計（零外部模型干擾）。無論擺主邊定客邊自動鏡像合併，一路儲新圖一路自動更新！
            </p>
          </div>
          <button
            type="button"
            onClick={loadBoard}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 font-bold cursor-pointer touch-manipulation"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> 更新
          </button>
        </div>

        {data && (
          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="bg-[#0a0e17] border border-slate-800 rounded-xl p-2.5">
              <div className="text-[10px] text-slate-400">馬會截圖勝負總場數</div>
              <div className="num text-lg font-black text-slate-100 mt-0.5">
                {data.total_decided_matches.toLocaleString()}
              </div>
            </div>
            <div className="bg-[#0a0e17] border border-amber-500/35 rounded-xl p-2.5">
              <div className="text-[10px] text-amber-300">★ 黃金配對（≥3場·≥75%）</div>
              <div className="num text-lg font-black text-amber-300 mt-0.5">
                {data.golden_pairs_count}
              </div>
            </div>
            <div className="bg-[#0a0e17] border border-slate-800 rounded-xl p-2.5">
              <div className="text-[10px] text-slate-400">獨立 0.00 雙邊組合</div>
              <div className="num text-lg font-black text-emerald-400 mt-0.5">
                {data.total_unique_pairs}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Sub-tab Switcher: Mirrored Exact Pairs vs Single-Side A/B Polarity */}
      <div className="bg-[#121826] border border-slate-800 rounded-2xl p-3 sm:p-4 space-y-3.5">
        <div className="grid grid-cols-2 gap-1.5 bg-[#0a0e17] p-1 rounded-xl border border-slate-800">
          <button
            type="button"
            onClick={() => setSubTab('pairs')}
            className={`inline-flex items-center justify-center gap-1.5 py-2 px-2 rounded-lg text-xs font-black cursor-pointer touch-manipulation transition border ${
              subTab === 'pairs'
                ? 'bg-amber-500/20 text-amber-300 border-amber-500/50'
                : 'text-slate-400 border-transparent hover:text-slate-200'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" /> 0.00 雙邊配對榜
          </button>
          <button
            type="button"
            onClick={() => setSubTab('polarity')}
            className={`inline-flex items-center justify-center gap-1.5 py-2 px-2 rounded-lg text-xs font-black cursor-pointer touch-manipulation transition border ${
              subTab === 'polarity'
                ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50'
                : 'text-slate-400 border-transparent hover:text-slate-200'
            }`}
          >
            <Zap className="w-3.5 h-3.5" /> 單邊 A/B 極性表（不分主客）
          </button>
        </div>

        {/* Search + League Filter */}
        <div className="flex flex-col sm:flex-row gap-2">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜尋盤口或精確賠率（如 1.91、1.88、0/-0.5、-0.5/-1...）"
              className="w-full bg-[#0a0e17] border border-slate-700 rounded-xl pl-8 pr-3 py-2 text-xs num text-slate-100 placeholder:text-slate-500"
            />
          </div>
          <select
            value={leagueFilter}
            onChange={(e) => setLeagueFilter(e.target.value)}
            className="bg-[#0a0e17] border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-100 sm:w-52"
          >
            <option value="ALL">全部聯賽（合併統計）</option>
            {(data?.available_leagues || []).map((lg) => (
              <option key={lg} value={lg}>
                {lg}
              </option>
            ))}
          </select>
        </div>

        {/* ================= SUB-TAB 1: 0.00 EXACT MIRRORED PAIRS BOARD ================= */}
        {subTab === 'pairs' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1.5">
                {[
                  { id: 'golden', label: '★ 黃金配對 (≥3場 · ≥75%)' },
                  { id: 'high_sample', label: '大樣本 (≥4場)' },
                  { id: 'all_multi', label: '重複出現 (≥2場)' },
                  { id: 'all', label: '全部組合' },
                ].map((pr) => (
                  <button
                    key={pr.id}
                    type="button"
                    onClick={() => setPairPreset(pr.id as PairPreset)}
                    className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold border cursor-pointer touch-manipulation transition ${
                      pairPreset === pr.id
                        ? 'bg-amber-500/20 text-amber-300 border-amber-500/50'
                        : 'bg-[#0a0e17] text-slate-400 border-slate-800 hover:text-slate-200'
                    }`}
                  >
                    {pr.label}
                  </button>
                ))}
              </div>
              <span className="num text-[11px] text-slate-400">
                顯示 {filteredPairs.length} 組配對（點擊展開場次明細）
              </span>
            </div>

            {loading || !data ? (
              <div className="py-12 text-center text-xs text-slate-400">載入實時 0.00 精確配對榜中...</div>
            ) : filteredPairs.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-500 bg-[#0a0e17] border border-slate-800 rounded-xl">
                暫時搵唔到符合條件嘅配對，可試下切換「重複出現 (≥2場)」或「全部聯賽」。
              </div>
            ) : (
              <>
                {/* Desktop Clean Table (Matches User Screenshot Format!) */}
                <div className="hidden md:block overflow-x-auto bg-[#0a0e17] border border-slate-800 rounded-xl">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-[11px] text-slate-400 border-b border-slate-800 bg-[#151d2e]">
                        <th className="py-2.5 px-3 text-left">見到呢組精確原始盤（0.00 誤差）</th>
                        <th className="py-2.5 px-3 text-left">應該買邊邊</th>
                        <th className="py-2.5 px-3 text-center">你資料庫歷史紀錄</th>
                        <th className="py-2.5 px-3 text-left">擺主 vs 擺客分拆</th>
                        <th className="py-2.5 px-2 text-right">明細</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {filteredPairs.slice(0, 120).map((p) => {
                        const isOpen = expandedPair === p.pair_id;
                        return (
                          <React.Fragment key={p.pair_id}>
                            <tr
                              onClick={() => setExpandedPair(isOpen ? null : p.pair_id)}
                              className={`cursor-pointer transition hover:bg-slate-800/40 ${
                                p.is_golden ? 'bg-amber-500/[0.04]' : ''
                              }`}
                            >
                              <td className="py-2.5 px-3 num whitespace-nowrap">
                                <span className="px-1.5 py-0.5 rounded bg-slate-800/90 text-sky-300 font-bold">
                                  [{p.win_line}]@{p.win_odds_str}
                                </span>
                                <span className="text-slate-500 mx-1.5">vs</span>
                                <span className="px-1.5 py-0.5 rounded bg-slate-800/70 text-slate-300">
                                  [{p.lose_line}]@{p.lose_odds_str}
                                </span>
                              </td>
                              <td className="py-2.5 px-3 num whitespace-nowrap font-black text-emerald-400">
                                買 [{p.win_line}]@{p.win_odds_str}
                                {p.is_golden && (
                                  <span className="ml-1.5 px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[10px]">
                                    ★
                                  </span>
                                )}
                              </td>
                              <td className="py-2.5 px-3 text-center num whitespace-nowrap">
                                <span
                                  className={`font-black ${
                                    p.win_pct >= 80
                                      ? 'text-emerald-300'
                                      : p.win_pct >= 70
                                      ? 'text-sky-300'
                                      : 'text-slate-200'
                                  }`}
                                >
                                  {p.win_count} / {p.total} ({p.win_pct}%)
                                </span>
                              </td>
                              <td className="py-2.5 px-3 text-[11px] num">
                                <div className="flex flex-wrap gap-1">
                                  {(p.as_home_total ?? 0) > 0 && (
                                    <span
                                      className={`px-1.5 py-0.5 rounded border ${
                                        (p.as_home_wins ?? 0) >= 2 && p.as_home_wins === p.as_home_total
                                          ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/45 font-bold'
                                          : 'bg-slate-800/80 text-slate-300 border-slate-700'
                                      }`}
                                    >
                                      擺主 {p.as_home_wins}/{p.as_home_total} ({p.as_home_pct}%)
                                    </span>
                                  )}
                                  {(p.as_away_total ?? 0) > 0 && (
                                    <span
                                      className={`px-1.5 py-0.5 rounded border ${
                                        (p.as_away_wins ?? 0) >= 2 && p.as_away_wins === p.as_away_total
                                          ? 'bg-sky-500/20 text-sky-300 border-sky-500/45 font-bold'
                                          : 'bg-slate-800/80 text-slate-300 border-slate-700'
                                      }`}
                                    >
                                      擺客 {p.as_away_wins}/{p.as_away_total} ({p.as_away_pct}%)
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="py-2.5 px-2 text-right text-slate-400">
                                {isOpen ? (
                                  <ChevronUp className="w-4 h-4 inline" />
                                ) : (
                                  <ChevronDown className="w-4 h-4 inline" />
                                )}
                              </td>
                            </tr>
                            {isOpen && (
                              <tr>
                                <td colSpan={5} className="px-3 pb-3 bg-[#0a0e17]">
                                  {renderPairMatches(p)}
                                </td>
                              </tr>
                            )}
                          </React.Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Mobile Zero-Scroll Cards */}
                <div className="md:hidden space-y-2">
                  {filteredPairs.slice(0, 100).map((p) => {
                    const isOpen = expandedPair === p.pair_id;
                    return (
                      <div
                        key={`mob_${p.pair_id}`}
                        className={`rounded-xl border p-3 transition ${
                          p.is_golden
                            ? 'bg-amber-500/[0.06] border-amber-500/40'
                            : 'bg-[#0a0e17] border-slate-800'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setExpandedPair(isOpen ? null : p.pair_id)}
                          className="w-full text-left space-y-2 cursor-pointer touch-manipulation"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="num text-xs">
                              <span className="font-black text-emerald-400">
                                買 [{p.win_line}]@{p.win_odds_str}
                              </span>
                              <span className="text-slate-500 mx-1">vs</span>
                              <span className="text-slate-400">
                                [{p.lose_line}]@{p.lose_odds_str}
                              </span>
                            </div>
                            <span
                              className={`num text-xs font-black shrink-0 px-2 py-0.5 rounded-md ${
                                p.win_pct >= 80
                                  ? 'bg-emerald-500/20 text-emerald-300'
                                  : 'bg-sky-500/15 text-sky-300'
                              }`}
                            >
                              {p.win_count}/{p.total} ({p.win_pct}%)
                            </span>
                          </div>

                          <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
                            <div
                              className="h-full bg-[#00d084]"
                              style={{ width: `${p.win_pct}%` }}
                            />
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] num">
                            <div className="flex flex-wrap gap-1">
                              {(p.as_home_total ?? 0) > 0 && (
                                <span
                                  className={`px-1.5 py-0.5 rounded ${
                                    (p.as_home_wins ?? 0) >= 2 && p.as_home_wins === p.as_home_total
                                      ? 'bg-emerald-500/20 text-emerald-300 font-bold'
                                      : 'bg-slate-800 text-slate-300'
                                  }`}
                                >
                                  擺主 {p.as_home_wins}/{p.as_home_total} ({p.as_home_pct}%)
                                </span>
                              )}
                              {(p.as_away_total ?? 0) > 0 && (
                                <span
                                  className={`px-1.5 py-0.5 rounded ${
                                    (p.as_away_wins ?? 0) >= 2 && p.as_away_wins === p.as_away_total
                                      ? 'bg-sky-500/20 text-sky-300 font-bold'
                                      : 'bg-slate-800 text-slate-300'
                                  }`}
                                >
                                  擺客 {p.as_away_wins}/{p.as_away_total} ({p.as_away_pct}%)
                                </span>
                              )}
                            </div>
                            <span className="text-sky-400 font-bold">
                              {isOpen ? '收起 ▲' : '睇明細 ▾'}
                            </span>
                          </div>
                        </button>
                        {isOpen && renderPairMatches(p)}
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        )}

        {/* ================= SUB-TAB 2: SINGLE-SIDE A/B POLARITY TABLE (SIDE-INVARIANT) ================= */}
        {subTab === 'polarity' && (
          <div className="space-y-3">
            <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-xl px-3 py-2 text-[11px] text-emerald-200 leading-relaxed">
              核心原則：每一個精確「讓球盤口 @ 原始賠率」，<strong>無論擺主邊定客邊都合併計算</strong>，直接顯示佢過關時屬於 <strong>A 盤</strong> 定 <strong>B 盤</strong>，以及整體過關率！
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1.5">
                {[
                  { id: 'strong_ab', label: '⚡ 強 A/B 分化 (差≥40%)' },
                  { id: 'hot', label: '🔥 高勝率必跟 (≥70%)' },
                  { id: 'cold', label: '💀 狂死盤黑名單 (≤28%)' },
                  { id: 'all', label: '全部 (≥3場)' },
                ].map((pr) => (
                  <button
                    key={pr.id}
                    type="button"
                    onClick={() => setPolPreset(pr.id as PolarityPreset)}
                    className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold border cursor-pointer touch-manipulation transition ${
                      polPreset === pr.id
                        ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50'
                        : 'bg-[#0a0e17] text-slate-400 border-slate-800 hover:text-slate-200'
                    }`}
                  >
                    {pr.label}
                  </button>
                ))}
              </div>
              <span className="num text-[11px] text-slate-400">
                共 {filteredPolarity.length} 個精確盤口賠率
              </span>
            </div>

            <div className="overflow-x-auto bg-[#0a0e17] border border-slate-800 rounded-xl">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-[11px] text-slate-400 border-b border-slate-800 bg-[#151d2e]">
                    <th className="py-2.5 px-3 text-left">盤口 @ 原始賠率</th>
                    <th className="py-2.5 px-2 text-center">總過關率</th>
                    <th className="py-2.5 px-2 text-center">過關屬邊盤</th>
                    <th className="py-2.5 px-3 text-right text-amber-300">A 盤勝率</th>
                    <th className="py-2.5 px-3 text-right text-violet-300">B 盤勝率</th>
                    <th className="py-2.5 px-3 text-right">A/B 分化差</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {filteredPolarity.slice(0, 100).map((s) => (
                    <tr key={`${s.line}_${s.odds_str}`} className="hover:bg-slate-800/35">
                      <td className="py-2 px-3 num font-black text-slate-100 whitespace-nowrap">
                        [{s.line}] @{s.odds_str}
                      </td>
                      <td className="py-2 px-2 text-center num whitespace-nowrap">
                        <span
                          className={`font-bold ${
                            s.pass_pct >= 70
                              ? 'text-emerald-400'
                              : s.pass_pct <= 28
                              ? 'text-rose-400'
                              : 'text-slate-300'
                          }`}
                        >
                          {s.pass_count}/{s.total} ({s.pass_pct}%)
                        </span>
                      </td>
                      <td className="py-2 px-2 text-center whitespace-nowrap">
                        {s.pass_code ? (
                          <span
                            className={`px-2 py-0.5 rounded font-black text-[10px] border ${
                              s.pass_code === 'A'
                                ? 'bg-amber-500/20 text-amber-300 border-amber-500/45'
                                : 'bg-violet-500/20 text-violet-300 border-violet-500/45'
                            }`}
                          >
                            過關＝{s.pass_code} 盤
                          </span>
                        ) : (
                          <span className="text-slate-600 text-[10px]">中性</span>
                        )}
                      </td>
                      <td className="py-2 px-3 text-right num whitespace-nowrap">
                        {s.a_win_pct !== null ? (
                          <span className={s.a_win_pct >= 65 ? 'text-emerald-400 font-bold' : 'text-slate-300'}>
                            {s.a_win_pct}% ({s.a_pass}/{s.a_total})
                          </span>
                        ) : (
                          <span className="text-slate-600">—</span>
                        )}
                      </td>
                      <td className="py-2 px-3 text-right num whitespace-nowrap">
                        {s.b_win_pct !== null ? (
                          <span className={s.b_win_pct >= 65 ? 'text-emerald-400 font-bold' : 'text-slate-300'}>
                            {s.b_win_pct}% ({s.b_pass}/{s.b_total})
                          </span>
                        ) : (
                          <span className="text-slate-600">—</span>
                        )}
                      </td>
                      <td className="py-2 px-3 text-right num whitespace-nowrap">
                        {s.ab_gap_pct >= 40 ? (
                          <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 font-black">
                            ⚡ {s.ab_gap_pct}%
                          </span>
                        ) : s.ab_gap_pct > 0 ? (
                          <span className="text-slate-400">{s.ab_gap_pct}%</span>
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
      </div>
    </div>
  );
};
