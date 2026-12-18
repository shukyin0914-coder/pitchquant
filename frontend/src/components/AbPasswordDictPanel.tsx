import React, { useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  ArrowRight,
  BookOpen,
  ChevronDown,
  ChevronUp,
  Compass,
  Lock,
  Search,
  Unlock,
} from 'lucide-react';
import { api } from '../api';
import type { AbFlipPairRow, AbPassDictEntry, LeagueRegimeRow } from '../types';

interface Props {
  dictionary: AbPassDictEntry[];
  flipPairs?: AbFlipPairRow[];
  leagueRegimes: LeagueRegimeRow[];
  availableLeagues: string[];
  leagueCodeLocks: Record<string, 'A' | 'B'>;
  onLockLeagueCode: (league: string, code: 'A' | 'B' | null) => void;
  onGoToAsk?: () => void;
  onCodeUpdated?: () => void;
}

const SCOUT_LINES = [
  '0/-0.5',
  '0/+0.5',
  '-0.5/-1',
  '+0.5/+1',
  '-1/-1.5',
  '+1/+1.5',
  '0',
  '-0.5',
  '+0.5',
  '-1',
  '+1',
  '-1.5/-2',
  '+1.5/+2',
  '-2',
  '+2',
];

const QUICK_ODDS = ['1.88', '1.90', '1.80', '2.02', '1.75', '1.91', '1.98', '1.86'];

const LINE_FILTER_TABS = [
  { id: 'ALL', label: '全部盤口' },
  { id: '0/-0.5', label: '0/-0.5' },
  { id: '0/+0.5', label: '0/+0.5' },
  { id: '-0.5/-1', label: '-0.5/-1' },
  { id: '+0.5/+1', label: '+0.5/+1' },
  { id: '-1/-1.5', label: '-1/-1.5' },
  { id: '+1/+1.5', label: '+1/+1.5' },
  { id: '0', label: '0' },
  { id: 'OTHER', label: '其他深盤' },
];

const CORE_LINE_SET = new Set(['0/-0.5', '0/+0.5', '-0.5/-1', '+0.5/+1', '-1/-1.5', '+1/+1.5', '0']);

type DictPreset = 'strong' | 'multi' | 'all';
type MobileSideFilter = 'BOTH' | 'A' | 'B';

export const AbPasswordDictPanel: React.FC<Props> = ({
  dictionary,
  flipPairs = [],
  leagueRegimes,
  availableLeagues,
  leagueCodeLocks,
  onLockLeagueCode,
  onGoToAsk,
  onCodeUpdated,
}) => {
  const [dictCodeOverrides, setDictCodeOverrides] = useState<Record<number, 'A' | 'B' | null>>({});

  const handleSetDictMatchCode = async (
    id: number,
    result: 'HOME_WIN' | 'AWAY_WIN',
    nextCode: 'A' | 'B' | 'CLEAR'
  ) => {
    setDictCodeOverrides((prev) => ({ ...prev, [id]: nextCode === 'CLEAR' ? null : nextCode }));
    try {
      await api.settlePatternRecord(id, result, nextCode);
      onCodeUpdated?.();
    } catch (err) {
      console.error(err);
    }
  };
  // Early-Match Scout State
  const [scoutLine, setScoutLine] = useState('0/-0.5');
  const [scoutOdds, setScoutOdds] = useState('1.88');
  const [scoutLeague, setScoutLeague] = useState('英格蘭超級聯賽');

  // Password Dictionary Filter State
  const [preset, setPreset] = useState<DictPreset>('strong');
  const [lineTab, setLineTab] = useState('ALL');
  const [searchOdds, setSearchOdds] = useState('');
  const [mobileSide, setMobileSide] = useState<MobileSideFilter>('BOTH');
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [showFlipTable, setShowFlipTable] = useState(true);
  const [showLeagueRegime, setShowLeagueRegime] = useState(true);
  const [leagueSearch, setLeagueSearch] = useState('');

  // Normalize user odds input (e.g. "1.9" -> "1.90")
  const normScoutOdds = useMemo(() => {
    const val = parseFloat(scoutOdds.trim());
    if (Number.isNaN(val) || val < 1.01 || val > 9.99) return '';
    return val.toFixed(2);
  }, [scoutOdds]);

  const scoutHit = useMemo(() => {
    if (!normScoutOdds) return null;
    const key = `${scoutLine}@${normScoutOdds}`;
    return dictionary.find((d) => d.key === key) || null;
  }, [dictionary, scoutLine, normScoutOdds]);

  const filteredDict = useMemo(() => {
    const kw = searchOdds.trim().toLowerCase();
    return dictionary.filter((d) => {
      if (preset === 'strong' && !d.is_strong) return false;
      if (preset === 'multi' && d.ab_pass_total < 2) return false;
      if (lineTab === 'OTHER') {
        if (CORE_LINE_SET.has(d.line)) return false;
      } else if (lineTab !== 'ALL' && d.line !== lineTab) {
        return false;
      }
      if (kw && !d.key.toLowerCase().includes(kw)) return false;
      return true;
    });
  }, [dictionary, preset, lineTab, searchOdds]);

  const aRows = useMemo(
    () =>
      filteredDict
        .filter((d) => d.dict_side === 'A' || (preset === 'all' && d.a_pass > d.b_pass))
        .sort((x, y) => y.a_pass - x.a_pass || y.a_pass_share_pct - x.a_pass_share_pct),
    [filteredDict, preset]
  );

  const bRows = useMemo(
    () =>
      filteredDict
        .filter((d) => d.dict_side === 'B' || (preset === 'all' && d.b_pass > d.a_pass))
        .sort((x, y) => y.b_pass - x.b_pass || y.b_pass_share_pct - x.b_pass_share_pct),
    [filteredDict, preset]
  );

  const activeLocks = Object.entries(leagueCodeLocks);

  const handleLockAndGo = (league: string, code: 'A' | 'B') => {
    if (!league) return;
    onLockLeagueCode(league, code);
    onGoToAsk?.();
  };

  const renderDictCard = (d: AbPassDictEntry, side: 'A' | 'B') => {
    const isA = side === 'A';
    const isOpen = expandedKey === `${side}_${d.key}`;
    const mainCount = isA ? d.a_pass : d.b_pass;
    const otherCount = isA ? d.b_pass : d.a_pass;
    const sharePct = isA ? d.a_pass_share_pct : d.b_pass_share_pct;

    return (
      <div
        key={`${side}_${d.key}`}
        className={`rounded-xl border transition ${
          isA
            ? 'bg-[#0a0e17] border-amber-500/25 hover:border-amber-500/50'
            : 'bg-[#0a0e17] border-violet-500/25 hover:border-violet-500/50'
        }`}
      >
        <button
          type="button"
          onClick={() => setExpandedKey(isOpen ? null : `${side}_${d.key}`)}
          className="w-full p-3 text-left space-y-2 cursor-pointer touch-manipulation"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span
                className={`px-2 py-0.5 rounded-lg num font-black text-sm ${
                  isA ? 'bg-amber-500/15 text-amber-200' : 'bg-violet-500/15 text-violet-200'
                }`}
              >
                [{d.line}] @{d.odds_str}
              </span>
              <span
                className={`px-1.5 py-0.5 rounded-md num font-black text-[11px] ${
                  sharePct >= 90
                    ? isA
                      ? 'bg-amber-400/25 text-amber-200 border border-amber-400/50'
                      : 'bg-violet-400/25 text-violet-200 border border-violet-400/50'
                    : 'bg-slate-800 text-slate-300'
                }`}
              >
                {sharePct}% {side}
              </span>
            </div>

            <div className="flex items-center gap-1.5 shrink-0 num text-xs">
              <span className={`font-black ${isA ? 'text-amber-300' : 'text-violet-300'}`}>
                過關 {side} {mainCount}次
              </span>
              <span className="text-slate-500 text-[11px]">
                / {isA ? 'B' : 'A'} {otherCount}次
              </span>
              {isOpen ? (
                <ChevronUp className="w-4 h-4 text-slate-400" />
              ) : (
                <ChevronDown className="w-4 h-4 text-slate-500" />
              )}
            </div>
          </div>

          {/* Visual Purity Bar */}
          <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden flex">
            <div
              className={isA ? 'h-full bg-amber-400' : 'h-full bg-violet-400'}
              style={{ width: `${sharePct}%` }}
            />
          </div>

          {/* Full 4-Column A/B Pass vs Fail Breakdown (Step 1 Definition!) */}
          <div className="grid grid-cols-2 gap-1.5 text-[11px] num">
            <div
              className={`px-2 py-1 rounded-lg border ${
                isA
                  ? 'bg-amber-500/10 border-amber-500/30 text-amber-100'
                  : 'bg-[#121826] border-slate-800 text-slate-300'
              }`}
            >
              <span className="text-[10px] text-amber-300 font-black mr-1">A盤</span>
              <strong className="text-emerald-300">{d.a_pass}過</strong>
              <span className="text-slate-500"> / </span>
              <strong className="text-rose-300">{d.a_fail ?? Math.max(0, d.a_total - d.a_pass)}唔過</strong>
              {d.a_win_pct !== null && (
                <span className="text-[10px] text-slate-400 ml-1">({d.a_win_pct}%)</span>
              )}
            </div>
            <div
              className={`px-2 py-1 rounded-lg border ${
                !isA
                  ? 'bg-violet-500/10 border-violet-500/30 text-violet-100'
                  : 'bg-[#121826] border-slate-800 text-slate-300'
              }`}
            >
              <span className="text-[10px] text-violet-300 font-black mr-1">B盤</span>
              <strong className="text-emerald-300">{d.b_pass}過</strong>
              <span className="text-slate-500"> / </span>
              <strong className="text-rose-300">{d.b_fail ?? Math.max(0, d.b_total - d.b_pass)}唔過</strong>
              {d.b_win_pct !== null && (
                <span className="text-[10px] text-slate-400 ml-1">({d.b_win_pct}%)</span>
              )}
            </div>
          </div>

          {d.opp_action && (
            <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] pt-0.5">
              <span
                className={`px-1.5 py-0.5 rounded font-bold ${
                  isA ? 'bg-amber-500/15 text-amber-200' : 'bg-violet-500/15 text-violet-200'
                }`}
              >
                {d.self_action}
              </span>
              <span
                className={`px-1.5 py-0.5 rounded font-bold ${
                  d.is_universal_side
                    ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                    : 'bg-sky-500/12 text-sky-300 border border-sky-500/25'
                }`}
              >
                {d.opp_action}
              </span>
            </div>
          )}
        </button>

        {isOpen && (
          <div className="px-3 pb-3 pt-2 border-t border-slate-800/80 space-y-2 text-[11px]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-400 font-semibold">
                成功過關原場紀錄（共 {d.win_matches.length} 場）
              </span>
              <button
                type="button"
                onClick={() => {
                  setScoutLine(d.line);
                  setScoutOdds(d.odds_str);
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                className="px-2 py-0.5 rounded-md bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/35 text-sky-300 font-bold text-[10px] cursor-pointer"
              >
                用呢組去早場探路 ↑
              </button>
            </div>
            <div className="space-y-1 max-h-52 overflow-y-auto">
              {d.win_matches.map((m) => {
                const effCode = m.id in dictCodeOverrides ? dictCodeOverrides[m.id] : m.zheng_fan;
                return (
                <div
                  key={`dm_${m.id}_${m.date}`}
                  className="flex flex-wrap items-center justify-between gap-1.5 bg-[#121826] border border-slate-800/70 rounded-lg px-2.5 py-1.5"
                >
                  <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                    <span className="inline-flex items-center gap-0.5 bg-[#0a0e17] p-0.5 rounded-md border border-slate-800">
                      {(['A', 'B'] as const).map((tag) => {
                        const active = effCode === tag;
                        return (
                          <button
                            key={tag}
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleSetDictMatchCode(m.id, m.result, active ? 'CLEAR' : tag);
                            }}
                            title={active ? `目前係 ${tag} 盤（再撳清除；撳另一邊改盤）` : `改為 ${tag} 盤`}
                            className={`px-1.5 py-0.5 rounded font-black text-[10px] cursor-pointer touch-manipulation ${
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
                </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {/* ==================== STEP 1: EARLY-MATCH SCOUT (早場探路神器) ==================== */}
      <div className="bg-gradient-to-br from-[#162033] via-[#121826] to-[#0c111d] border border-sky-500/35 rounded-2xl p-4 space-y-3.5">
        <div>
          <h3 className="text-sm sm:text-base font-black text-sky-300 inline-flex items-center gap-2">
            <Compass className="w-4 h-4" /> 早場探路：睇完早場過關盤口 → 1 秒鎖定聯賽今期 A / B
          </h3>
          <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">
            例：星期六早場「英超」開出 <span className="num text-slate-200 font-bold">[0/-0.5]@1.88</span> 過關 → 查出屬 A 盤，即一鍵鎖定整批英超尾場只睇 A 盤！
          </p>
        </div>

        {/* Clean 3-Input Bar */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">① 早場過關讓球盤</label>
            <select
              value={scoutLine}
              onChange={(e) => setScoutLine(e.target.value)}
              className="w-full bg-[#0a0e17] border border-slate-700 rounded-xl px-3 py-2 text-xs num font-bold text-slate-100"
            >
              {SCOUT_LINES.map((ln) => (
                <option key={ln} value={ln}>
                  [{ln}]
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] text-slate-400 mb-1">② 過關嗰邊賠率</label>
            <input
              type="text"
              inputMode="decimal"
              value={scoutOdds}
              onChange={(e) => setScoutOdds(e.target.value)}
              placeholder="例如 1.88"
              className="w-full bg-[#0a0e17] border border-slate-700 rounded-xl px-3 py-2 text-xs num font-bold text-slate-100 placeholder:text-slate-500"
            />
          </div>

          <div>
            <label className="block text-[11px] text-slate-400 mb-1">③ 邊個聯賽（一鍵鎖尾場）</label>
            <select
              value={scoutLeague}
              onChange={(e) => setScoutLeague(e.target.value)}
              className="w-full bg-[#0a0e17] border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-100"
            >
              <option value="">不指定聯賽（只查密碼）</option>
              {availableLeagues.map((lg) => (
                <option key={lg} value={lg}>
                  {lg}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* 1-Tap Popular Odds Chips */}
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className="text-slate-500 text-[10px]">常用水位快選：</span>
          {QUICK_ODDS.map((od) => (
            <button
              key={od}
              type="button"
              onClick={() => setScoutOdds(od)}
              className={`px-2 py-0.5 rounded-md num font-bold border cursor-pointer touch-manipulation transition ${
                normScoutOdds === od
                  ? 'bg-sky-500/20 text-sky-300 border-sky-400/50'
                  : 'bg-[#0a0e17] text-slate-400 border-slate-800 hover:text-slate-200'
              }`}
            >
              @{od}
            </button>
          ))}
        </div>

        {/* Live Scout Diagnosis Result */}
        {normScoutOdds && (
          <div
            className={`rounded-xl p-3.5 border space-y-2.5 ${
              scoutHit?.dict_side === 'A'
                ? 'bg-amber-500/10 border-amber-500/45'
                : scoutHit?.dict_side === 'B'
                ? 'bg-violet-500/10 border-violet-500/45'
                : 'bg-[#0a0e17] border-slate-800'
            }`}
          >
            {scoutHit ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="num text-sm font-black text-slate-100">
                      [{scoutHit.line}]@{scoutHit.odds_str} 過關
                    </span>
                    {scoutHit.dict_side === 'A' ? (
                      <span className="px-2.5 py-0.5 rounded-lg bg-amber-500/25 text-amber-200 border border-amber-400/60 text-xs font-black">
                        🅰️ 判定：開緊 A 盤（純度 {scoutHit.a_pass_share_pct}%）
                      </span>
                    ) : scoutHit.dict_side === 'B' ? (
                      <span className="px-2.5 py-0.5 rounded-lg bg-violet-500/25 text-violet-200 border border-violet-400/60 text-xs font-black">
                        🅱️ 判定：開緊 B 盤（純度 {scoutHit.b_pass_share_pct}%）
                      </span>
                    ) : (
                      <span className="px-2.5 py-0.5 rounded-lg bg-slate-800 text-slate-300 border border-slate-700 text-xs font-bold">
                        ⚖️ A / B 接近（未能單獨分清）
                      </span>
                    )}
                  </div>
                </div>

                <div className="text-xs text-slate-300 num leading-relaxed">
                  歷史過關寫 <strong className="text-amber-300">A（正）{scoutHit.a_pass} 次</strong> vs 寫{' '}
                  <strong className="text-violet-300">B（反）{scoutHit.b_pass} 次</strong>
                  <span className="mx-2 text-slate-600">|</span>
                  鎖 A 勝率 {scoutHit.a_total > 0 ? `${scoutHit.a_pass}/${scoutHit.a_total} (${scoutHit.a_win_pct}%)` : '—'} · 鎖 B 勝率{' '}
                  {scoutHit.b_total > 0 ? `${scoutHit.b_pass}/${scoutHit.b_total} (${scoutHit.b_win_pct}%)` : '—'}
                </div>

                {scoutLeague && (scoutHit.dict_side === 'A' || scoutHit.dict_side === 'B') && (
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => handleLockAndGo(scoutLeague, scoutHit.dict_side as 'A' | 'B')}
                      className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl font-black text-xs cursor-pointer touch-manipulation transition shadow-md ${
                        scoutHit.dict_side === 'A'
                          ? 'bg-amber-400 hover:bg-amber-300 text-slate-950'
                          : 'bg-violet-400 hover:bg-violet-300 text-slate-950'
                      }`}
                    >
                      <Lock className="w-3.5 h-3.5" />
                      鎖定「{scoutLeague}」今期只睇 {scoutHit.dict_side} 盤 → 去問圖分析
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </>
            ) : (
              <div className="text-xs text-slate-400">
                資料庫暫未有 <span className="num text-slate-200 font-bold">[{scoutLine}]@{normScoutOdds}</span> 標記咗 A/B 嘅過關紀錄，可喺下面密碼表睇全部已有倍率。
              </div>
            )}
          </div>
        )}

        {/* Active Locked Leagues Strip */}
        {activeLocks.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/80">
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="text-[11px] text-slate-400 font-semibold">已鎖定今期盤路：</span>
              {activeLocks.map(([lg, cd]) => (
                <button
                  key={lg}
                  type="button"
                  onClick={() => onLockLeagueCode(lg, null)}
                  title="撳一下解除鎖定"
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-black border cursor-pointer touch-manipulation ${
                    cd === 'A'
                      ? 'bg-amber-500/20 text-amber-200 border-amber-400/60'
                      : 'bg-violet-500/20 text-violet-200 border-violet-400/60'
                  }`}
                >
                  <Lock className="w-3 h-3" /> {lg} → {cd} 盤
                  <Unlock className="w-3 h-3 ml-0.5 opacity-70" />
                </button>
              ))}
            </div>
            {onGoToAsk && (
              <button
                type="button"
                onClick={onGoToAsk}
                className="inline-flex items-center gap-1 text-xs font-black text-emerald-400 hover:text-emerald-300 cursor-pointer"
              >
                去問圖分析尾場 <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        )}
      </div>

      {/* ==================== STEP 1B: PROVEN DOUBLE-SIDED A <-> B SWITCH PAIRS ==================== */}
      {flipPairs.length > 0 && (
        <div className="bg-[#0a0e17] border border-sky-500/30 rounded-2xl overflow-hidden">
          <button
            type="button"
            onClick={() => setShowFlipTable((v) => !v)}
            className="w-full px-4 py-3 flex items-center justify-between text-left hover:bg-slate-800/30 cursor-pointer touch-manipulation transition"
          >
            <div className="flex items-center gap-2 min-w-0">
              <ArrowLeftRight className="w-4 h-4 text-sky-400 shrink-0" />
              <div className="min-w-0">
                <div className="text-xs sm:text-sm font-black text-sky-300">
                  🔄 A / B 開關反轉對照表（{flipPairs.length} 組實證兩盤買對面）
                </div>
                <div className="text-[10.5px] text-slate-400 mt-0.5">
                  見到呢幾組盤口，先鎖定聯賽開 A 定 B，直接買對應嗰邊（特別留意 @1.88 vs @1.88）
                </div>
              </div>
            </div>
            <span className="text-xs font-bold text-sky-400 shrink-0 inline-flex items-center gap-0.5 ml-2">
              {showFlipTable ? (
                <>
                  收起 <ChevronUp className="w-4 h-4" />
                </>
              ) : (
                <>
                  展開 <ChevronDown className="w-4 h-4" />
                </>
              )}
            </span>
          </button>

          {showFlipTable && (
            <div className="px-3 pb-3 pt-1 border-t border-slate-800/80">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {flipPairs.slice(0, 12).map((fp) => (
                  <div
                    key={fp.pair_id}
                    className="p-2.5 rounded-xl bg-[#121826] border border-slate-800/90 space-y-1.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2 num">
                      <span className="font-bold text-slate-200">
                        {fp.side1} <span className="text-slate-500">vs</span> {fp.side2}
                      </span>
                      <span className="text-[10px] text-slate-500 shrink-0">{fp.total} 場</span>
                    </div>
                    <div className="grid grid-cols-2 gap-1.5 text-[11px] num">
                      <div className="px-2 py-1 rounded-lg bg-amber-500/12 border border-amber-500/30 text-amber-200">
                        <span className="text-[10px] text-amber-300/80 block">開 A 盤買</span>
                        <span className="font-black">{fp.a_buy}</span>{' '}
                        <span className="text-[10px] opacity-80">({fp.a_stat})</span>
                      </div>
                      <div className="px-2 py-1 rounded-lg bg-violet-500/12 border border-violet-500/30 text-violet-200">
                        <span className="text-[10px] text-violet-300/80 block">開 B 盤買</span>
                        <span className="font-black">{fp.b_buy}</span>{' '}
                        <span className="text-[10px] opacity-80">({fp.b_stat})</span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ==================== STEP 2: SIDE-BY-SIDE A vs B WINNING-ODDS PASSWORD TABLE ==================== */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-black text-slate-100 inline-flex items-center gap-1.5">
            <BookOpen className="w-4 h-4 text-amber-300" /> A 盤 vs B 盤 成功過關讓球倍率總表
          </h3>
          <div className="flex flex-wrap gap-1.5">
            {[
              { id: 'strong', label: '★ 精選高純度 (≥3次·≥70%)' },
              { id: 'multi', label: '重複出現 (≥2次)' },
              { id: 'all', label: '全部過關紀錄' },
            ].map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setPreset(p.id as DictPreset)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border cursor-pointer touch-manipulation transition ${
                  preset === p.id
                    ? 'bg-amber-500/20 text-amber-200 border-amber-500/50'
                    : 'bg-[#0a0e17] text-slate-400 border-slate-800 hover:text-slate-200'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        {/* Search + Handicap Line Pills */}
        <div className="space-y-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchOdds}
              onChange={(e) => setSearchOdds(e.target.value)}
              placeholder="搜尋賠率或盤口（例如打 1.88 即睇全部 1.88 屬於 A 定 B）"
              className="w-full bg-[#0a0e17] border border-slate-700 rounded-xl pl-8 pr-3 py-2 text-xs num text-slate-100 placeholder:text-slate-500"
            />
          </div>

          <div className="flex flex-wrap gap-1.5">
            {LINE_FILTER_TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setLineTab(t.id)}
                className={`px-2.5 py-1 rounded-lg text-[11px] num font-bold border cursor-pointer touch-manipulation transition ${
                  lineTab === t.id
                    ? 'bg-sky-500/20 text-sky-300 border-sky-400/50'
                    : 'bg-[#0a0e17] text-slate-400 border-slate-800 hover:text-slate-200'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {/* Mobile Side Switcher */}
          <div className="grid grid-cols-3 gap-1.5 lg:hidden bg-[#0a0e17] p-1 rounded-xl border border-slate-800 text-[11px] font-black">
            {[
              { id: 'BOTH', label: `全部 (${aRows.length + bRows.length})` },
              { id: 'A', label: `🅰️ A 盤 (${aRows.length})` },
              { id: 'B', label: `🅱️ B 盤 (${bRows.length})` },
            ].map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setMobileSide(m.id as MobileSideFilter)}
                className={`py-1.5 rounded-lg cursor-pointer touch-manipulation transition ${
                  mobileSide === m.id
                    ? m.id === 'A'
                      ? 'bg-amber-500/25 text-amber-200'
                      : m.id === 'B'
                      ? 'bg-violet-500/25 text-violet-200'
                      : 'bg-slate-800 text-slate-100'
                    : 'text-slate-400'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        {/* Clean 2-Column Side-by-Side A vs B Password Tables */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Left Column: A (正) Pass Table */}
          {(mobileSide === 'BOTH' || mobileSide === 'A') && (
            <div className="bg-[#121826] border border-amber-500/35 rounded-2xl p-3.5 space-y-2.5">
              <div className="flex items-center justify-between pb-2 border-b border-amber-500/25">
                <div>
                  <div className="text-sm font-black text-amber-300">
                    🅰️ A 盤（正）專屬過關倍率
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5">
                    見到呢啲倍率成功過關 → 多數代表開緊 A 盤
                  </div>
                </div>
                <span className="px-2 py-0.5 rounded-lg bg-amber-500/20 text-amber-200 num font-black text-xs">
                  {aRows.length} 組
                </span>
              </div>

              {aRows.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-500">
                  此篩選下暫無 A 盤過關倍率，可改選「重複出現 (≥2次)」或「全部盤口」。
                </div>
              ) : (
                <div className="space-y-2">{aRows.slice(0, 80).map((d) => renderDictCard(d, 'A'))}</div>
              )}
            </div>
          )}

          {/* Right Column: B (反) Pass Table */}
          {(mobileSide === 'BOTH' || mobileSide === 'B') && (
            <div className="bg-[#121826] border border-violet-500/35 rounded-2xl p-3.5 space-y-2.5">
              <div className="flex items-center justify-between pb-2 border-b border-violet-500/25">
                <div>
                  <div className="text-sm font-black text-violet-300">
                    🅱️ B 盤（反）專屬過關倍率
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5">
                    見到呢啲倍率成功過關 → 多數代表開緊 B 盤
                  </div>
                </div>
                <span className="px-2 py-0.5 rounded-lg bg-violet-500/20 text-violet-200 num font-black text-xs">
                  {bRows.length} 組
                </span>
              </div>

              {bRows.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-500">
                  此篩選下暫無 B 盤過關倍率，可改選「重複出現 (≥2次)」或「全部盤口」。
                </div>
              ) : (
                <div className="space-y-2">{bRows.slice(0, 80).map((d) => renderDictCard(d, 'B'))}</div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* ==================== STEP 3: COLLAPSIBLE LEAGUE RECENT A/B REGIME (QUICK LOCK!) ==================== */}
      {leagueRegimes.length > 0 && (
        <div className="bg-[#0a0e17] border border-slate-800 rounded-2xl overflow-hidden">
          <button
            type="button"
            onClick={() => setShowLeagueRegime((v) => !v)}
            className="w-full px-4 py-3 flex items-center justify-between text-left hover:bg-slate-800/30 cursor-pointer touch-manipulation transition"
          >
            <div>
              <div className="text-xs font-black text-slate-200">
                🔄 第 2/3 步：各聯賽自動循環狀態燈（{leagueRegimes.length} 個聯賽 · 自動追蹤上輪開盤＆剛轉盤提示）
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                完場免人手標記，系統按 4 欄定性自動判定維持原盤定轉盤；一撳「鎖A/鎖B」即套用到問圖＆待補錄
              </div>
            </div>
            <span className="text-xs font-bold text-sky-400 inline-flex items-center gap-0.5">
              {showLeagueRegime ? (
                <>
                  收起 <ChevronUp className="w-4 h-4" />
                </>
              ) : (
                <>
                  展開 <ChevronDown className="w-4 h-4" />
                </>
              )}
            </span>
          </button>

          {showLeagueRegime && (
            <div className="px-4 pb-4 pt-2 border-t border-slate-800/80 space-y-2.5">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={leagueSearch}
                  onChange={(e) => setLeagueSearch(e.target.value)}
                  placeholder="搜尋任何聯賽或盃賽（例如：西班牙盃、英超、荷蘭盃 · 含僅 1 場紀錄）"
                  className="w-full bg-[#121826] border border-slate-700 rounded-xl pl-8 pr-3 py-1.5 text-xs text-slate-100 placeholder:text-slate-500"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-80 overflow-y-auto">
              {leagueRegimes
                .filter((lg) =>
                  !leagueSearch.trim()
                    ? true
                    : lg.league.toLowerCase().includes(leagueSearch.trim().toLowerCase())
                )
                .map((lg) => {
                const locked = leagueCodeLocks[lg.league];
                return (
                  <div
                    key={lg.league}
                    className="p-2.5 rounded-xl bg-[#121826] border border-slate-800 flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-bold text-slate-100 truncate">{lg.league}</span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-black border ${
                            lg.latest_code === 'A'
                              ? 'bg-amber-500/20 text-amber-200 border-amber-400/50'
                              : 'bg-violet-500/20 text-violet-200 border-violet-400/50'
                          }`}
                        >
                          目前 {lg.latest_code} 盤{lg.streak && lg.streak >= 2 ? ` · 連${lg.streak}` : ''}
                        </span>
                        {lg.just_switched && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-black bg-rose-500/20 text-rose-200 border border-rose-400/45">
                            🔄 剛轉盤
                          </span>
                        )}
                      </div>
                      {lg.last_match && (
                        <div className="text-[10px] text-slate-400 num truncate mt-0.5">
                          上輪 {lg.last_match.date}：{lg.last_match.win_team} [{lg.last_match.win_line}]@{lg.last_match.win_odds} 過關
                        </div>
                      )}
                      <div className="flex flex-wrap items-center gap-1.5 mt-1 text-[10px] num">
                        <span className="text-slate-500">
                          A{lg.a_count}:B{lg.b_count}
                        </span>
                        <span className="inline-flex items-center gap-0.5">
                          {lg.recent_codes.map((c, idx) => (
                            <span
                              key={idx}
                              className={`px-1 rounded font-black text-[9px] ${
                                c === 'A'
                                  ? 'bg-amber-500/20 text-amber-300'
                                  : 'bg-violet-500/20 text-violet-300'
                              }`}
                            >
                              {c}
                            </span>
                          ))}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {(['A', 'B'] as const).map((cd) => (
                        <button
                          key={cd}
                          type="button"
                          onClick={() =>
                            onLockLeagueCode(lg.league, locked === cd ? null : cd)
                          }
                          className={`px-2 py-1 rounded-lg text-[10px] font-black border cursor-pointer touch-manipulation ${
                            locked === cd
                              ? cd === 'A'
                                ? 'bg-amber-400 text-slate-950 border-amber-400'
                                : 'bg-violet-400 text-slate-950 border-violet-400'
                              : 'bg-slate-900 text-slate-400 border-slate-700 hover:text-slate-200'
                          }`}
                        >
                          {locked === cd ? `🔒${cd}` : `鎖${cd}`}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
