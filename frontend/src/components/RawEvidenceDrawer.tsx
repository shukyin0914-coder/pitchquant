import React, { useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronUp, Database } from 'lucide-react';
import { api } from '../api';
import type { RawEvidenceData, SimPickLiveRecalc } from '../types';

interface Props {
  evidence?: RawEvidenceData | null;
  homeLine: string;
  homeOdds: number;
  awayLine: string;
  awayOdds: number;
  lockedProb?: number;
  lockedSide?: 'HOME' | 'AWAY' | 'NEUTRAL';
  liveRecalc?: SimPickLiveRecalc | null;
  defaultOpen?: boolean;
  onCodeUpdated?: () => void;
}

const EditableCodeToggle: React.FC<{
  id?: number;
  result?: string;
  code?: string | null;
  busy?: boolean;
  onSetCode?: (id: number, result: string, nextCode: 'A' | 'B' | 'CLEAR') => void;
}> = ({ id, result, code, busy = false, onSetCode }) => {
  const canEdit = Boolean(id && (result === 'HOME_WIN' || result === 'AWAY_WIN') && onSetCode);
  if (!canEdit) {
    if (code !== 'A' && code !== 'B') {
      return (
        <span className="px-1.5 py-0.5 rounded bg-slate-800/90 text-slate-500 text-[10px] font-bold">
          未標
        </span>
      );
    }
    return (
      <span
        className={`px-1.5 py-0.5 rounded text-[10px] font-black border ${
          code === 'A'
            ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
            : 'bg-violet-500/20 text-violet-300 border-violet-500/40'
        }`}
      >
        {code}
      </span>
    );
  }

  return (
    <span
      className="inline-flex items-center gap-0.5 bg-[#0a0e17] p-0.5 rounded-md border border-slate-800"
      onClick={(e) => e.stopPropagation()}
    >
      {(['A', 'B'] as const).map((tag) => {
        const active = code === tag;
        return (
          <button
            key={tag}
            type="button"
            disabled={busy}
            onClick={() => onSetCode!(id!, result!, active ? 'CLEAR' : tag)}
            title={active ? `目前係 ${tag} 盤（再撳清除；撳另一邊即改盤）` : `改為 ${tag} 盤`}
            className={`px-1.5 py-0.5 rounded text-[10px] font-black transition cursor-pointer touch-manipulation ${
              active
                ? tag === 'A'
                  ? 'bg-amber-500/30 text-amber-200 border border-amber-400/60'
                  : 'bg-violet-500/30 text-violet-200 border border-violet-400/60'
                : 'text-slate-500 hover:text-slate-200 border border-transparent'
            }`}
          >
            {tag}
          </button>
        );
      })}
    </span>
  );
};

export const RawEvidenceDrawer: React.FC<Props> = ({
  evidence,
  homeLine,
  homeOdds,
  awayLine,
  awayOdds,
  lockedProb,
  lockedSide,
  liveRecalc,
  defaultOpen = false,
  onCodeUpdated,
}) => {
  const [open, setOpen] = useState(defaultOpen);
  const [codeOverrides, setCodeOverrides] = useState<Record<number, 'A' | 'B' | null>>({});
  const [busyId, setBusyId] = useState<number | null>(null);

  const handleSetCode = async (id: number, result: string, nextCode: 'A' | 'B' | 'CLEAR') => {
    const optimisticVal = nextCode === 'CLEAR' ? null : nextCode;
    setCodeOverrides((prev) => ({ ...prev, [id]: optimisticVal }));
    setBusyId(id);
    try {
      await api.settlePatternRecord(id, result, nextCode);
      onCodeUpdated?.();
    } catch (err) {
      console.error(err);
    } finally {
      setBusyId((curr) => (curr === id ? null : curr));
    }
  };

  const getEffCode = (id?: number, orig?: string | null) =>
    id !== undefined && id in codeOverrides ? codeOverrides[id] : orig;

  if (!evidence) return null;

  const extraTotal = evidence.extra_home_total + evidence.extra_away_total;
  const hasRecalcShift =
    liveRecalc != null &&
    lockedProb != null &&
    (Math.abs(lockedProb - liveRecalc.win_prob_pct) >= 2.0 ||
      (lockedSide != null && lockedSide !== liveRecalc.recommendation));

  return (
    <div className="bg-[#0a0e17] border border-slate-800/90 rounded-xl overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left text-[11px] hover:bg-slate-800/35 cursor-pointer touch-manipulation transition"
      >
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          <Database className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          <span className="font-bold text-slate-300 num">
            Raw Data · {evidence.unique_match_count} 場
          </span>
          <span className="text-slate-500 num text-[10.5px]">
            (0.00配對 主{evidence.pair_home_wins}:客{evidence.pair_away_wins}
            {extraTotal > 0 ? ` · 單邊${extraTotal}` : ''})
          </span>
          {evidence.is_sparse_sample && evidence.unique_match_count > 0 && (
            <span className="inline-flex items-center gap-0.5 text-amber-400 text-[10px] font-bold">
              <AlertTriangle className="w-3 h-3" /> 樣本少
            </span>
          )}
        </div>

        <span className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-sky-400 shrink-0">
          {open ? (
            <>
              收起 <ChevronUp className="w-3.5 h-3.5" />
            </>
          ) : (
            <>
              明細 <ChevronDown className="w-3.5 h-3.5" />
            </>
          )}
        </span>
      </button>

      {open && (
        <div className="px-3 pb-3 pt-2 border-t border-slate-800/80 space-y-2.5 text-[11px]">
          {/* Exact Formula Breakdown */}
          <div className="p-2 rounded-lg bg-[#121826] border border-slate-800/90 text-slate-300 num leading-relaxed text-[10.5px]">
            {evidence.formula_summary}
          </div>

          {/* Deduplication Fix Notice for legacy pre-fix simulation picks */}
          {hasRecalcShift && liveRecalc && (
            <div className="p-2 rounded-lg bg-amber-500/10 border border-amber-500/35 text-amber-200 leading-relaxed text-[10.5px]">
              🔧 <span className="font-bold">最新去重重算：</span>
              主 <span className="num font-black">{liveRecalc.home_prob_pct}%</span> vs 客{' '}
              <span className="num font-black">{liveRecalc.away_prob_pct}%</span>（{liveRecalc.rec_label}）。
              舊版鎖定數值 ({lockedProb}%) 為早期未去重前或舊庫版本紀錄；現已修正為每場原場紀錄最多只計 1 次。
            </div>
          )}

          {evidence.unique_match_count === 0 ? (
            <div className="text-center py-3 text-slate-500 text-[11px]">
              資料庫暫時未有完全相同（0.00 誤差）嘅歷史原始盤紀錄。
            </div>
          ) : (
            <>
              {/* 1. Exact 0.00 Mirrored Pair Matches */}
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-1 text-[10.5px]">
                  <span className="font-black text-emerald-300">
                    ① 0.00 精確雙邊配對（共 {evidence.pair_total} 場 · 主邊勝 {evidence.pair_home_wins} vs 客邊勝{' '}
                    {evidence.pair_away_wins}）
                  </span>
                  <span className="text-slate-500 text-[10px]">撳 A / B 可即時改盤重算</span>
                </div>

                {evidence.pair_matches.length === 0 ? (
                  <div className="text-[10.5px] text-slate-500 pl-2">暫未有完全雙邊配對紀錄</div>
                ) : (
                  <div className="space-y-1 max-h-60 overflow-y-auto pr-0.5">
                    {evidence.pair_matches.map((m, i) => {
                      const homeWonRaw = m.result === 'HOME_WIN';
                      const supportsHome = m.mapped_side_won === '主';
                      return (
                        <div
                          key={`pm_${m.id ?? i}`}
                          className="p-2 rounded-lg bg-[#121826]/90 border border-slate-800/80 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400">
                              <span className="num">{m.date}</span>
                              <span className="text-slate-300 font-semibold">{m.league}</span>
                              <span
                                className={`px-1 py-0.2 rounded text-[9.5px] font-bold ${
                                  m.match_type === '鏡像對調'
                                    ? 'bg-amber-500/15 text-amber-300'
                                    : 'bg-slate-800 text-slate-300'
                                }`}
                              >
                                {m.match_type}
                              </span>
                              <EditableCodeToggle id={m.id} result={m.result} code={getEffCode(m.id, m.code)} busy={busyId === m.id} onSetCode={handleSetCode} />
                            </div>
                            <div className="text-[11px] text-slate-200 leading-snug">
                              <span className={homeWonRaw ? 'font-black text-emerald-300' : 'text-slate-300'}>
                                {m.home_team}{' '}
                                <span className="num">
                                  [{m.home_line}]@{Number(m.home_odds).toFixed(2)}
                                </span>
                                {homeWonRaw ? ' ✓' : ''}
                              </span>
                              <span className="text-slate-500 mx-1">vs</span>
                              <span className={!homeWonRaw ? 'font-black text-sky-300' : 'text-slate-300'}>
                                {m.away_team}{' '}
                                <span className="num">
                                  [{m.away_line}]@{Number(m.away_odds).toFixed(2)}
                                </span>
                                {!homeWonRaw ? ' ✓' : ''}
                              </span>
                            </div>
                          </div>

                          <span
                            className={`px-2 py-0.5 rounded-md text-[10px] font-black shrink-0 self-start sm:self-center border ${
                              supportsHome
                                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                                : 'bg-sky-500/15 text-sky-300 border-sky-500/40'
                            }`}
                          >
                            撐今場{m.mapped_side_won}邊
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* 2. Additional Non-Pair Single-Side Exact Matches (Strictly Deduplicated) */}
              {(evidence.extra_home_matches.length > 0 || evidence.extra_away_matches.length > 0) && (
                <div className="space-y-2 pt-1.5 border-t border-slate-800/70">
                  <div className="flex flex-wrap items-center justify-between gap-1 text-[10.5px]">
                    <span className="font-black text-sky-300">
                      ② 額外單邊精確盤口紀錄（共 {extraTotal} 場 · 已扣配對絕不重複）
                    </span>
                  </div>

                  {evidence.extra_home_matches.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-[10px] text-slate-400 num font-bold">
                        主盤 [{homeLine}]@{homeOdds.toFixed(2)} 額外紀錄（{evidence.extra_home_total} 場 · ✓過關{' '}
                        {evidence.extra_home_pass} / ✗未過 {evidence.extra_home_fail}）
                      </div>
                      <div className="space-y-1 max-h-48 overflow-y-auto pr-0.5">
                        {evidence.extra_home_matches.map((m, i) => {
                          const homeWonRaw = m.result === 'HOME_WIN';
                          return (
                            <div
                              key={`eh_${m.id ?? i}`}
                              className="p-1.5 px-2 rounded-lg bg-[#121826]/70 border border-slate-800/70 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1"
                            >
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400">
                                  <span className="num">{m.date}</span>
                                  <span className="text-slate-300">{m.league}</span>
                                  <EditableCodeToggle id={m.id} result={m.result} code={getEffCode(m.id, m.code)} busy={busyId === m.id} onSetCode={handleSetCode} />
                                </div>
                                <div className="text-[10.5px] text-slate-300 leading-snug">
                                  <span className={homeWonRaw ? 'font-bold text-emerald-300' : ''}>
                                    {m.home_team} [{m.home_line}]@{Number(m.home_odds).toFixed(2)}
                                    {homeWonRaw ? ' ✓' : ''}
                                  </span>
                                  <span className="text-slate-500 mx-1">vs</span>
                                  <span className={!homeWonRaw ? 'font-bold text-sky-300' : ''}>
                                    {m.away_team} [{m.away_line}]@{Number(m.away_odds).toFixed(2)}
                                    {!homeWonRaw ? ' ✓' : ''}
                                  </span>
                                </div>
                              </div>
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0 self-start sm:self-center ${
                                  m.matched_side_won
                                    ? 'bg-emerald-500/15 text-emerald-300'
                                    : 'bg-sky-500/15 text-sky-300'
                                }`}
                              >
                                {m.matched_side_won ? '✓過 → 撐主' : '✗未過 → 撐客'}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {evidence.extra_away_matches.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-[10px] text-slate-400 num font-bold">
                        客盤 [{awayLine}]@{awayOdds.toFixed(2)} 額外紀錄（{evidence.extra_away_total} 場 · ✓過關{' '}
                        {evidence.extra_away_pass} / ✗未過 {evidence.extra_away_fail}）
                      </div>
                      <div className="space-y-1 max-h-48 overflow-y-auto pr-0.5">
                        {evidence.extra_away_matches.map((m, i) => {
                          const homeWonRaw = m.result === 'HOME_WIN';
                          return (
                            <div
                              key={`ea_${m.id ?? i}`}
                              className="p-1.5 px-2 rounded-lg bg-[#121826]/70 border border-slate-800/70 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1"
                            >
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400">
                                  <span className="num">{m.date}</span>
                                  <span className="text-slate-300">{m.league}</span>
                                  <EditableCodeToggle id={m.id} result={m.result} code={getEffCode(m.id, m.code)} busy={busyId === m.id} onSetCode={handleSetCode} />
                                </div>
                                <div className="text-[10.5px] text-slate-300 leading-snug">
                                  <span className={homeWonRaw ? 'font-bold text-emerald-300' : ''}>
                                    {m.home_team} [{m.home_line}]@{Number(m.home_odds).toFixed(2)}
                                    {homeWonRaw ? ' ✓' : ''}
                                  </span>
                                  <span className="text-slate-500 mx-1">vs</span>
                                  <span className={!homeWonRaw ? 'font-bold text-sky-300' : ''}>
                                    {m.away_team} [{m.away_line}]@{Number(m.away_odds).toFixed(2)}
                                    {!homeWonRaw ? ' ✓' : ''}
                                  </span>
                                </div>
                              </div>
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0 self-start sm:self-center ${
                                  m.matched_side_won
                                    ? 'bg-sky-500/15 text-sky-300'
                                    : 'bg-emerald-500/15 text-emerald-300'
                                }`}
                              >
                                {m.matched_side_won ? '✓過 → 撐客' : '✗未過 → 撐主'}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
};
