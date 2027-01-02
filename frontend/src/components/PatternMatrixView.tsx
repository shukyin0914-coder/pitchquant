import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import {
  BarChart3,
  Camera,
  CheckCircle2,
  Clock,
  Download,
  Filter,
  Grid3X3,
  History,
  ImagePlus,
  Search,
  Sparkles,
  Target,
  Trash2,
  Trophy,
} from 'lucide-react';
import { api } from '../api';
import { extractOcrAndColorGridInBrowser } from '../browserOcr';
import { computeUnifiedSignal, unifiedSortRank } from '../unifiedSignal';
import type {
  LeagueCycleState,
  LeagueOddsEntry,
  LeagueSideLineGroup,
  CycleFeedback,
  PatternLookupResponse,
  PatternMatchRef,
  PatternMatrixResponse,
  TeamPrevOpeningMatch,
  UpcomingAnalysisResponse,
} from '../types';
import { KpiCard } from './FormBadges';
import { RawEvidenceDrawer } from './RawEvidenceDrawer';
import { AutoHealthBanner } from './AutoHealthBanner';

const AbBreakdownPanel = lazy(() =>
  import('./AbBreakdownPanel').then((m) => ({ default: m.AbBreakdownPanel }))
);
const GoldenPairsView = lazy(() =>
  import('./GoldenPairsView').then((m) => ({ default: m.GoldenPairsView }))
);
const PredictionScoreboardView = lazy(() =>
  import('./PredictionScoreboardView').then((m) => ({ default: m.PredictionScoreboardView }))
);
const ParlayPickerView = lazy(() =>
  import('./ParlayPickerView').then((m) => ({ default: m.ParlayPickerView }))
);

const ALL_LINES_OPTIONS = [
  '0', '0/-0.5', '0/+0.5', '-0.5', '+0.5', '-0.5/-1', '+0.5/+1',
  '-1', '+1', '-1/-1.5', '+1/+1.5', '-1.5', '+1.5', '-1.5/-2', '+1.5/+2',
  '-2', '+2', '-2/-2.5', '+2/+2.5', '-2.5', '+2.5', '-2.5/-3', '+2.5/+3', '-3', '+3',
];

const GEMINI_KEY_STORAGE = 'pq_gemini_api_key';

type ModeTab = 'ask' | 'parlay5' | 'golden' | 'pending' | 'scoreboard' | 'matrix' | 'upload';

const AbCodeBadge: React.FC<{ code: string | null | undefined; size?: 'sm' | 'md' }> = ({
  code,
  size = 'sm',
}) => {
  if (code !== 'A' && code !== 'B') return null;
  const cls =
    code === 'A'
      ? 'bg-amber-500/20 text-amber-300 border-amber-500/50'
      : 'bg-violet-500/20 text-violet-300 border-violet-500/50';
  const sz = size === 'md' ? 'px-2 py-0.5 text-xs' : 'px-1.5 py-0.5 text-[10px]';
  return <span className={`inline-flex items-center rounded-md border font-black num ${cls} ${sz}`}>{code}</span>;
};

const LeagueTrailStrip: React.FC<{
  cs: LeagueCycleState;
  league: string;
  compact?: boolean;
  activeLockMode?: 'AUTO' | 'A' | 'B';
  onQuickLockCode?: (code: 'A' | 'B') => void;
}> = ({ cs, league, compact = false, activeLockMode, onQuickLockCode }) => {
  const trail =
    cs.trail_codes_chrono && cs.trail_codes_chrono.length > 0
      ? cs.trail_codes_chrono
      : [...(cs.recent_codes || [])].reverse();
  const domCode = cs.dominant_code;
  const domPct = Math.round(cs.dominant_pct);
  const isFixed = cs.total_matches >= 6 && cs.dominant_pct >= 75;
  const isBias = cs.total_matches >= 5 && cs.dominant_pct >= 62;
  const stayRate = cs.stay_rate_pct;

  return (
    <div
      className={
        compact
          ? 'mt-1.5 px-2.5 py-1.5 rounded-xl bg-[#121826]/90 border border-slate-800/90 space-y-1.5 text-[10.5px]'
          : 'px-3 py-2 rounded-xl bg-[#0a0e17] border border-slate-800/90 space-y-1.5 text-[11px]'
      }
    >
      {/* Row 1: League personality + last match basis */}
      <div className="flex flex-wrap items-center gap-1.5 text-slate-300 num">
        {!compact && <span className="font-black text-slate-100">🔄 {league}</span>}
        {cs.total_matches >= 3 && (
          <span
            className={`px-1.5 py-0.5 rounded-md font-black text-[10px] border ${
              isFixed
                ? domCode === 'A'
                  ? 'bg-amber-500/20 text-amber-200 border-amber-400/50'
                  : 'bg-violet-500/20 text-violet-200 border-violet-400/50'
                : isBias
                ? 'bg-slate-800 text-slate-200 border-slate-700'
                : 'bg-slate-900 text-slate-400 border-slate-800'
            }`}
          >
            {isFixed
              ? `📌 長期定死 ${domCode} ${domPct}%`
              : isBias
              ? `偏 ${domCode} ${domPct}%`
              : '波段交替'}{' '}
            ({cs.a_count}A/{cs.b_count}B)
          </span>
        )}
        {stayRate !== null && stayRate !== undefined && (
          <span
            className={`px-1.5 py-0.5 rounded-md font-bold text-[10px] border ${
              stayRate >= 75
                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                : stayRate <= 55
                ? 'bg-rose-500/15 text-rose-300 border-rose-500/35'
                : 'bg-slate-900 text-slate-400 border-slate-800'
            }`}
          >
            連莊率 {Math.round(stayRate)}%
          </span>
        )}
        {cs.last_match && (
          <span className="text-slate-400">
            上輪 ({cs.last_match.date}) {cs.last_match.win_team} [{cs.last_match.win_line}]@{cs.last_match.win_odds} 過關 →{' '}
            <strong className={cs.current_code === 'A' ? 'text-amber-300' : 'text-violet-300'}>
              行緊 {cs.current_code} 盤
            </strong>
            {cs.streak >= 2 ? `（連 ${cs.streak} 場）` : ''}
            {cs.just_switched ? ' · 🔄剛轉' : ''}
          </span>
        )}
      </div>

      {/* Row 2: Actual Chronological A/B Trail (oldest -> newest) + Last-3 Majority + Single-Glitch Warning */}
      {trail.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 num">
          <span className="text-[10px] text-slate-500 shrink-0">近{trail.length}場軌跡：</span>
          <div className="inline-flex flex-wrap items-center gap-0.5">
            {trail.map((c, i) => {
              const isLatest = i === trail.length - 1;
              const base =
                c === 'A'
                  ? 'bg-amber-500/20 text-amber-300 border-amber-500/45'
                  : 'bg-violet-500/20 text-violet-300 border-violet-500/45';
              return (
                <span
                  key={i}
                  title={isLatest ? `最新一場：${c} 盤` : `前第 ${trail.length - i} 場：${c} 盤`}
                  className={`inline-flex items-center justify-center w-[18px] h-[18px] rounded text-[10px] font-black border ${base} ${
                    isLatest ? 'ring-1 ring-white/80 brightness-125' : 'opacity-85'
                  }`}
                >
                  {c}
                </span>
              );
            })}
            <span className="text-[9.5px] text-slate-500 ml-0.5">←最新</span>
          </div>

          {cs.recent_3_summary && cs.recent_3_code && (
            <span className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-800 text-[10px] text-slate-300 font-bold">
              近3場多數：
              <strong className={cs.recent_3_code === 'A' ? 'text-amber-300' : 'text-violet-300'}>
                {cs.recent_3_code}
              </strong>{' '}
              ({cs.recent_3_summary})
            </span>
          )}

          {cs.is_single_glitch && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-amber-500/15 border border-amber-400/50 text-amber-200 text-[10px] font-black">
              ⚠️ 疑單場反閃（長期 {domPct}% 屬 {domCode}）
              {onQuickLockCode && activeLockMode !== domCode && (
                <button
                  type="button"
                  onClick={() => onQuickLockCode(domCode)}
                  className="ml-1 px-1.5 py-0.5 rounded bg-amber-400/25 hover:bg-amber-400/40 text-amber-100 underline cursor-pointer touch-manipulation"
                >
                  改試算 {domCode} 盤
                </button>
              )}
            </span>
          )}
        </div>
      )}
    </div>
  );
};

export const PatternMatrixView: React.FC = () => {
  const [mode, setModeState] = useState<ModeTab>(() => {
    try {
      const saved = sessionStorage.getItem('pq_pattern_mode') as ModeTab | null;
      const valid: ModeTab[] = ['ask', 'parlay5', 'golden', 'pending', 'scoreboard', 'matrix', 'upload'];
      return saved && valid.includes(saved) ? saved : 'ask';
    } catch {
      return 'ask';
    }
  });
  const setMode = useCallback((next: ModeTab) => {
    setModeState(next);
    try {
      sessionStorage.setItem('pq_pattern_mode', next);
    } catch {
      // ignore
    }
  }, []);
  const [data, setData] = useState<PatternMatrixResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [boardRefreshTick, setBoardRefreshTick] = useState(0);
  const matrixReqIdRef = useRef(0);

  // Filters for Matrix
  const [matrixViewMode, setMatrixViewMode] = useState<'by_league' | 'ab_deep' | 'by_line'>('by_league');
  const [leagueSearch, setLeagueSearch] = useState('');
  const [onlyPassedOdds, setOnlyPassedOdds] = useState(true);
  const [expandedLeagues, setExpandedLeagues] = useState<Record<string, boolean>>({});
  const [selectedOddsPill, setSelectedOddsPill] = useState<string | null>(null);
  const [leagueFilter, setLeagueFilter] = useState('ALL');
  const [abFilter, setAbFilter] = useState('ALL');
  const [lineFilter, setLineFilter] = useState('ALL');
  const [sideFilter, setSideFilter] = useState('ALL');
  const [minCount, setMinCount] = useState(1);
  const [expandedCells, setExpandedCells] = useState<Record<string, boolean>>({});
  const [showMobileFilters, setShowMobileFilters] = useState(false);

  // Strict 0.00-error Quick Lookup
  const [lookupLine, setLookupLine] = useState('-0.5/-1');
  const [lookupOdds, setLookupOdds] = useState('1.91');
  const [lookupOppOdds, setLookupOppOdds] = useState('');
  const [lookupLeague, setLookupLeague] = useState('ALL');
  const [lookupSide, setLookupSide] = useState('ALL');
  const [lookupCode, setLookupCode] = useState('ALL');
  const [lookupRes, setLookupRes] = useState<PatternLookupResponse | null>(null);

  // Shared Optional Gemini API Key
  const [apiKey, setApiKey] = useState(() => {
    try {
      return localStorage.getItem(GEMINI_KEY_STORAGE) || '';
    } catch {
      return '';
    }
  });
  const [showApiKeyBox, setShowApiKeyBox] = useState(false);
  const [serverHasOcr, setServerHasOcr] = useState<boolean>(true);
  const [ocrStatus, setOcrStatus] = useState<string>('');

  // Mode 1: Ask Upcoming Screenshot (persisted in sessionStorage so switching to HKJC app never wipes results!)
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);
  const [askResult, setAskResultState] = useState<UpcomingAnalysisResponse | null>(() => {
    try {
      const raw = sessionStorage.getItem('pq_ask_result');
      if (!raw) return null;
      const parsed = JSON.parse(raw) as UpcomingAnalysisResponse;
      return parsed && Array.isArray(parsed.results) ? parsed : null;
    } catch {
      return null;
    }
  });
  const setAskResult = useCallback((next: UpcomingAnalysisResponse | null) => {
    setAskResultState(next);
    try {
      if (next) {
        sessionStorage.setItem('pq_ask_result', JSON.stringify(next));
      } else {
        sessionStorage.removeItem('pq_ask_result');
      }
    } catch {
      // ignore quota errors on huge batches
    }
  }, []);
  const [askFilter, setAskFilter] = useState<'all' | 'recommended' | 'trifecta' | 'a_tier'>('all');
  const [askCodeLocks, setAskCodeLocks] = useState<Record<number, 'AUTO' | 'A' | 'B'>>({});
  const [openAbDrawer, setOpenAbDrawer] = useState<Record<number, boolean>>({});
  const [saveAsPending, setSaveAsPending] = useState(true);
  const [goldenSubTab, setGoldenSubTab] = useState<'pairs' | 'dict'>('pairs');
  const [autoCycleMode, setAutoCycleMode] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('pq_auto_cycle_mode');
      return saved === null ? true : saved === '1';
    } catch {
      return true;
    }
  });
  const toggleAutoCycleMode = (next: boolean) => {
    setAutoCycleMode(next);
    setAskCodeLocks({});
    try {
      localStorage.setItem('pq_auto_cycle_mode', next ? '1' : '0');
    } catch {
      // ignore
    }
  };
  const [oddsViewMode, setOddsViewMode] = useState<'unified' | 'strict_dir' | 'legacy'>(() => {
    try {
      const saved = localStorage.getItem('pq_signal_view_mode_v2');
      if (saved === 'unified' || saved === 'strict_dir' || saved === 'legacy') return saved;
      return 'unified';
    } catch {
      return 'unified';
    }
  });
  const [showLegacyViewSwitcher, setShowLegacyViewSwitcher] = useState(false);
  const [excludeAwayFav, setExcludeAwayFav] = useState(false);
  const toggleOddsViewMode = (next: 'unified' | 'strict_dir' | 'legacy') => {
    setOddsViewMode(next);
    try {
      localStorage.setItem('pq_signal_view_mode_v2', next);
    } catch {
      // ignore
    }
  };
  const [leagueCodeLocks, setLeagueCodeLocks] = useState<Record<string, 'A' | 'B'>>(() => {
    try {
      const raw = localStorage.getItem('pq_league_ab_locks');
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  });

  const handleLockLeagueCode = (league: string, code: 'A' | 'B' | null) => {
    setLeagueCodeLocks((prev) => {
      const next = { ...prev };
      if (!code) {
        delete next[league];
      } else {
        next[league] = code;
      }
      try {
        localStorage.setItem('pq_league_ab_locks', JSON.stringify(next));
      } catch {
        // ignore storage quota
      }
      return next;
    });
  };

  // Mode 2: Pending Settle A/B selection + filter + league filter + time sort + Step-3 auto-cycle feedback
  const [pendingCode, setPendingCode] = useState<Record<number, string>>({});
  const [pendingFilter, setPendingFilter] = useState<'all' | 'recommended' | 'trifecta' | 'a_tier'>('all');
  const [pendingLeagueFilter, setPendingLeagueFilter] = useState<string>('ALL');
  const [pendingSortOrder, setPendingSortOrder] = useState<'asc' | 'desc'>('asc');
  const [cycleFeedback, setCycleFeedback] = useState<CycleFeedback | null>(null);

  // Mode 4: Batch Upload Annotated Screenshots
  const [uploading, setUploading] = useState(false);
  const [showAllUploaded, setShowAllUploaded] = useState(false);
  const [cleaningZh, setCleaningZh] = useState(false);
  const [cleanZhMsg, setCleanZhMsg] = useState<string | null>(null);
  const [progress, setProgress] = useState<{
    done: number;
    total: number;
    inserted: number;
    updated: number;
    errors: number;
    lastMsg: string;
  } | null>(null);

  const renderLeagueOptions = () => {
    const leagues = data?.available_leagues || [];
    const counts = data?.available_league_counts || {};
    const popular = leagues
      .filter((lg) => (counts[lg] ?? 0) >= 5)
      .sort((a, b) => (counts[b] ?? 0) - (counts[a] ?? 0) || a.localeCompare(b, 'zh-Hant'));
    const others = leagues
      .filter((lg) => (counts[lg] ?? 0) < 5)
      .sort((a, b) => a.localeCompare(b, 'zh-Hant'));

    if (popular.length === 0) {
      return leagues.map((lg) => (
        <option key={lg} value={lg}>
          {lg}
          {counts[lg] ? ` (${counts[lg]}場)` : ''}
        </option>
      ));
    }
    return (
      <>
        <optgroup label={`熱門聯賽 · ≥5場 (${popular.length})`}>
          {popular.map((lg) => (
            <option key={lg} value={lg}>
              {lg} ({counts[lg]}場)
            </option>
          ))}
        </optgroup>
        {others.length > 0 && (
          <optgroup label={`其他聯賽 / 盃賽 (${others.length})`}>
            {others.map((lg) => (
              <option key={lg} value={lg}>
                {lg}
                {counts[lg] ? ` (${counts[lg]}場)` : ''}
              </option>
            ))}
          </optgroup>
        )}
      </>
    );
  };

  const loadMatrix = useCallback(() => {
    const reqId = ++matrixReqIdRef.current;
    setLoading(true);
    api
      .getPatternMatrix({
        league: leagueFilter,
        zheng_fan: abFilter,
        line: lineFilter,
        side: sideFilter,
        min_count: minCount,
      })
      .then((res) => {
        if (reqId === matrixReqIdRef.current) setData(res);
      })
      .catch(console.error)
      .finally(() => {
        if (reqId === matrixReqIdRef.current) setLoading(false);
      });
    setBoardRefreshTick((t) => t + 1);
  }, [leagueFilter, abFilter, lineFilter, sideFilter, minCount]);

  useEffect(() => {
    loadMatrix();
  }, [loadMatrix]);

  useEffect(() => {
    api
      .getHealth()
      .then((h) => setServerHasOcr(Boolean(h.has_local_ocr || h.has_gemini_key)))
      .catch(() => setServerHasOcr(false));
  }, []);

  const handleApiKeyChange = (v: string) => {
    setApiKey(v);
    try {
      localStorage.setItem(GEMINI_KEY_STORAGE, v);
    } catch {
      // ignore
    }
  };

  const handleAskScreenshot = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []).slice(0, 12);
    if (files.length === 0) return;
    setAsking(true);
    setAskError(null);
    setOcrStatus('');
    try {
      const useBrowserOcr = !serverHasOcr && !apiKey.trim();
      let res: UpcomingAnalysisResponse;

      if (files.length === 1) {
        const file = files[0];
        if (useBrowserOcr) {
          const payload = await extractOcrAndColorGridInBrowser(file, setOcrStatus);
          setOcrStatus('正在運算 A/B 代碼、上輪原始盤對比及勝率排行...');
          res = await api.analyzeOcrPayload({ ...payload, save_as_pending: saveAsPending });
        } else {
          res = await api.analyzeUpcomingScreenshot(file, apiKey, saveAsPending);
        }
        res = { ...res, images_processed: 1 };
      } else if (useBrowserOcr) {
        const payloads: Record<string, unknown>[] = [];
        for (let i = 0; i < files.length; i++) {
          const f = files[i];
          setOcrStatus(`正在辨識第 ${i + 1}/${files.length} 張截圖（${f.name}）...`);
          const p = await extractOcrAndColorGridInBrowser(f, (msg) =>
            setOcrStatus(`第 ${i + 1}/${files.length} 張：${msg}`)
          );
          payloads.push({ ...p, save_as_pending: saveAsPending });
        }
        setOcrStatus(`已讀完 ${files.length} 張截圖，正在合併去重並產生 ✨ 統一 S/A 級總排行...`);
        res = await api.analyzeOcrBatch(payloads, saveAsPending);
      } else {
        // Server OCR / Gemini batch: analyze each image sequentially, deduplicate overlapping matches, merge into 1 ranked batch
        const mergedFixtures: Array<{
          match_date: string;
          kickoff_time?: string | null;
          league: string;
          home_team: string;
          away_team: string;
          home_line: string;
          home_odds: number;
          away_line: string;
          away_odds: number;
        }> = [];
        const seenIdx = new Map<string, number>();
        let totalSaved = 0;
        for (let i = 0; i < files.length; i++) {
          const f = files[i];
          setOcrStatus(`正在分析第 ${i + 1}/${files.length} 張截圖（${f.name}）...`);
          const part = await api.analyzeUpcomingScreenshot(f, apiKey, saveAsPending);
          totalSaved += part.saved_pending || 0;
          for (const m of part.results || []) {
            // Deduplicate by matchup regardless of handicap line shift or ±1 day midnight drift
            const k = `${m.home_team}|${m.away_team}`;
            const existingIdx = seenIdx.get(k);
            if (existingIdx !== undefined) {
              const prevM = mergedFixtures[existingIdx];
              const dDiff = Math.abs(
                new Date(m.match_date).getTime() - new Date(prevM.match_date).getTime()
              );
              if (Number.isFinite(dDiff) && dDiff <= 86400000 * 1.5) {
                if (!prevM.kickoff_time && m.kickoff_time) {
                  prevM.kickoff_time = m.kickoff_time;
                  prevM.match_date = m.match_date;
                }
                continue;
              }
            }
            seenIdx.set(k, mergedFixtures.length);
            mergedFixtures.push({
              match_date: m.match_date,
              kickoff_time: m.kickoff_time,
              league: m.league,
              home_team: m.home_team,
              away_team: m.away_team,
              home_line: m.home_line,
              home_odds: m.home_odds,
              away_line: m.away_line,
              away_odds: m.away_odds,
            });
          }
        }
        if (mergedFixtures.length === 0) {
          res = {
            db_settled_matches: data?.summary.total_matches || 0,
            fixtures_analyzed: 0,
            saved_pending: 0,
            images_processed: files.length,
            results: [],
          };
        } else {
          setOcrStatus(`已合併 ${files.length} 張共 ${mergedFixtures.length} 場，正在統一排行...`);
          const combined = await api.analyzeFixtures(mergedFixtures, false);
          res = { ...combined, saved_pending: totalSaved, images_processed: files.length };
        }
      }

      setAskResult(res);
      setAskFilter('all');
      setAskCodeLocks({});
      setOpenAbDrawer({});
      loadMatrix();
    } catch (err: unknown) {
      setAskError(err instanceof Error ? err.message : '分析截圖失敗');
    } finally {
      setAsking(false);
      setOcrStatus('');
      e.target.value = '';
    }
  };

  const handleRefreshAfterRawCodeEdit = async () => {
    loadMatrix();
    if (askResult && askResult.results.length > 0) {
      try {
        const refreshed = await api.analyzeFixtures(
          askResult.results.map((m) => ({
            match_date: m.match_date,
            kickoff_time: m.kickoff_time,
            league: m.league,
            home_team: m.home_team,
            away_team: m.away_team,
            home_line: m.home_line,
            home_odds: m.home_odds,
            away_line: m.away_line,
            away_odds: m.away_odds,
          })),
          false
        );
        setAskResult(refreshed);
      } catch (err) {
        console.error(err);
      }
    }
  };

  const handleSettlePending = async (recordId: number, result: 'HOME_WIN' | 'AWAY_WIN') => {
    const codeVal = pendingCode[recordId] || null;
    setData((prev) => {
      if (!prev) return prev;
      const nextPending = prev.pending_records.filter((r) => r.id !== recordId);
      return {
        ...prev,
        pending_records: nextPending,
        summary: { ...prev.summary, pending_count: nextPending.length },
      };
    });
    try {
      const res = await api.settlePatternRecord(recordId, result, codeVal);
      const fb = (res as { cycle_feedback?: CycleFeedback })?.cycle_feedback;
      if (fb) {
        setCycleFeedback(fb);
        // Step 3 Auto-Close Loop: if league was locked and system detected a regime switch, auto-flip lock!
        if (
          fb.cycle_status === 'SWITCHED' &&
          fb.new_league_code &&
          leagueCodeLocks[fb.league]
        ) {
          handleLockLeagueCode(fb.league, fb.new_league_code);
        }
      }
    } finally {
      loadMatrix();
    }
  };

  const handleBatchFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    setUploading(true);
    let done = 0;
    let inserted = 0;
    let updated = 0;
    let errors = 0;
    setProgress({
      done: 0,
      total: files.length,
      inserted: 0,
      updated: 0,
      errors: 0,
      lastMsg: '開始批次讀取截圖...',
    });

    const useBrowserOcr = !serverHasOcr && !apiKey.trim();
    const concurrency = useBrowserOcr ? 1 : 3;
    let cursor = 0;
    const worker = async () => {
      while (cursor < files.length) {
        const idx = cursor++;
        const f = files[idx];
        try {
          const res = useBrowserOcr
            ? await api.uploadOcrPayload(
                (await extractOcrAndColorGridInBrowser(f, (msg) =>
                  setProgress({
                    done,
                    total: files.length,
                    inserted,
                    updated,
                    errors,
                    lastMsg: `${f.name}：${msg}`,
                  })
                )) as unknown as Record<string, unknown>
              )
            : await api.uploadPatternScreenshot(f, apiKey);
          inserted += res.inserted;
          updated += res.updated;
          done += 1;
          setProgress({
            done,
            total: files.length,
            inserted,
            updated,
            errors,
            lastMsg: `${f.name}：讀取 ${res.matches_extracted} 場 (+${res.inserted} 新場)`,
          });
        } catch (err: unknown) {
          errors += 1;
          done += 1;
          setProgress({
            done,
            total: files.length,
            inserted,
            updated,
            errors,
            lastMsg: `失敗 (${f.name})：${err instanceof Error ? err.message : String(err)}`,
          });
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, worker));
    setUploading(false);
    e.target.value = '';
    loadMatrix();
  };

  const handleLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    const o = parseFloat(lookupOdds);
    if (!Number.isFinite(o) || o <= 1.0) return;
    const opp = lookupOppOdds.trim() ? parseFloat(lookupOppOdds) : null;
    const res = await api.lookupPattern(lookupLine, o, {
      league: lookupLeague,
      side: lookupSide,
      code: lookupCode,
      oppOdds: opp && Number.isFinite(opp) ? opp : null,
    });
    setLookupRes(res);
  };

  const handleDeleteRaw = async (id: number) => {
    setData((prev) => {
      if (!prev) return prev;
      const nextPending = prev.pending_records.filter((r) => r.id !== id);
      const nextRaw = prev.raw_records.filter((r) => r.id !== id);
      const nextUnlabeled = (prev.unlabeled_records || []).filter((r) => r.id !== id);
      return {
        ...prev,
        pending_records: nextPending,
        unlabeled_records: nextUnlabeled,
        raw_records: nextRaw,
        summary: {
          ...prev.summary,
          pending_count: nextPending.length,
          unlabeled_count: nextUnlabeled.length,
        },
      };
    });
    try {
      await api.deletePatternRecord(id);
    } catch {
      // ignore duplicate tap
    } finally {
      loadMatrix();
    }
  };

  const handleCleanChinese = async () => {
    setCleaningZh(true);
    setCleanZhMsg(null);
    try {
      const res = await api.cleanChinesePatterns();
      setCleanZhMsg(
        `中文校對完成：修正 ${res.fixed} 筆錯字、移除 ${res.deleted} 筆亂碼、合併 ${res.merged} 筆重複！`
      );
      loadMatrix();
    } catch (err: unknown) {
      setCleanZhMsg(`校對失敗：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setCleaningZh(false);
    }
  };

  const handleQuickAssignCode = async (id: number, currentResult: string, code: 'A' | 'B') => {
    // Optimistically remove from unlabeled list instantly (0ms) once A or B is chosen!
    setData((prev) => {
      if (!prev) return prev;
      const nextUnlabeled = (prev.unlabeled_records || []).filter((r) => r.id !== id);
      return {
        ...prev,
        unlabeled_records: nextUnlabeled,
        raw_records: prev.raw_records.map((r) => (r.id === id ? { ...r, zheng_fan: code } : r)),
        summary: { ...prev.summary, unlabeled_count: nextUnlabeled.length },
      };
    });
    try {
      await api.settlePatternRecord(id, currentResult, code);
    } finally {
      loadMatrix();
    }
  };

  const handleToggleRawCode = async (id: number, currentResult: string, currentCode: string | null) => {
    const nextCode = currentCode === 'A' ? 'B' : currentCode === 'B' ? 'CLEAR' : 'A';
    const nextDisplay = nextCode === 'CLEAR' ? null : nextCode;
    setData((prev) => {
      if (!prev) return prev;
      const nextUnlabeled =
        nextDisplay === null
          ? prev.unlabeled_records
          : (prev.unlabeled_records || []).filter((r) => r.id !== id);
      return {
        ...prev,
        unlabeled_records: nextUnlabeled,
        raw_records: prev.raw_records.map((r) =>
          r.id === id ? { ...r, zheng_fan: nextDisplay } : r
        ),
      };
    });
    try {
      await api.settlePatternRecord(id, currentResult, nextCode);
    } finally {
      loadMatrix();
    }
  };

  const handleFlipMatchCode = async (m: PatternMatchRef) => {
    if (!m.id || !m.result) return;
    const nextCode: 'A' | 'B' = m.zheng_fan === 'A' ? 'B' : 'A';
    // Optimistically update lookup results if visible
    setLookupRes((prev) => {
      if (!prev || !prev.exact) return prev;
      const patchList = (list: PatternMatchRef[]) =>
        list.map((x) => (x.id === m.id ? { ...x, zheng_fan: nextCode } : x));
      return {
        ...prev,
        exact: {
          ...prev.exact,
          pass_matches: patchList(prev.exact.pass_matches),
          fail_matches: patchList(prev.exact.fail_matches),
        },
      };
    });
    try {
      await api.settlePatternRecord(m.id, m.result, nextCode);
      loadMatrix();
      // Re-run active lookup silently so exact A/B win rates update immediately
      if (lookupRes) {
        const o = parseFloat(lookupOdds);
        if (Number.isFinite(o) && o > 1.0) {
          const opp = lookupOppOdds.trim() ? parseFloat(lookupOppOdds) : null;
          const refreshed = await api.lookupPattern(lookupLine, o, {
            league: lookupLeague,
            side: lookupSide,
            code: lookupCode,
            oppOdds: opp && Number.isFinite(opp) ? opp : null,
          });
          setLookupRes(refreshed);
        }
      }
    } catch (err) {
      console.error(err);
    }
  };

  const renderEditableAbPill = (m: PatternMatchRef) => {
    if (!m.id || !m.result) return <AbCodeBadge code={m.zheng_fan} />;
    const isA = m.zheng_fan === 'A';
    const isB = m.zheng_fan === 'B';
    const cls = isA
      ? 'bg-amber-500/20 text-amber-300 border-amber-500/50 hover:bg-amber-500/35'
      : isB
      ? 'bg-violet-500/20 text-violet-300 border-violet-500/50 hover:bg-violet-500/35'
      : 'bg-slate-800 text-slate-400 border-slate-700 hover:text-amber-300 hover:border-amber-500/40';
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          handleFlipMatchCode(m);
        }}
        title="一鍵修正此場代碼 A ↔ B"
        className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md border font-black num text-[10px] cursor-pointer touch-manipulation active:scale-90 transition ${cls}`}
      >
        {isA || isB ? `${m.zheng_fan} ⇄` : '+標A'}
      </button>
    );
  };

  const renderDetailCell = (
    cellKey: string,
    leagues: { league: string; count: number }[],
    matches: PatternMatchRef[],
    tone: 'pass' | 'fail'
  ) => {
    if (!matches || matches.length === 0) return <span className="text-slate-600">—</span>;
    const isExpanded = !!expandedCells[cellKey];
    const visible = isExpanded ? matches : matches.slice(0, 4);
    const teamCls = tone === 'pass' ? 'text-emerald-200' : 'text-rose-200';
    const sideCls =
      tone === 'pass' ? 'bg-emerald-500/20 text-emerald-300' : 'bg-rose-500/20 text-rose-300';

    return (
      <div className="space-y-1.5">
        <div className="flex flex-wrap gap-1">
          {leagues.map((x) => (
            <span
              key={x.league}
              className="inline-flex items-center px-1.5 py-0.5 rounded bg-slate-800/90 border border-slate-700/80 text-[10px] text-slate-300"
            >
              {x.league}
              <span className="num text-sky-300 font-bold ml-1">×{x.count}</span>
            </span>
          ))}
        </div>
        <div className="space-y-1">
          {visible.map((m, idx) => (
            <div key={idx} className="text-[11px] leading-snug flex flex-wrap items-center gap-1">
              <span className={`px-1 rounded text-[10px] font-bold ${sideCls}`}>{m.side}</span>
              <span className={`font-semibold ${teamCls}`}>{m.team}</span>
              <span className="text-slate-500">vs {m.opponent}</span>
              <span className="text-[10px] text-slate-500">({m.league})</span>
              {renderEditableAbPill(m)}
            </div>
          ))}
          {matches.length > 4 && (
            <button
              type="button"
              onClick={() =>
                setExpandedCells((prev) => ({ ...prev, [cellKey]: !prev[cellKey] }))
              }
              className="text-[10px] text-sky-400 hover:underline cursor-pointer"
            >
              {isExpanded ? '收起部分球隊' : `+ 展開其餘 ${matches.length - 4} 場...`}
            </button>
          )}
        </div>
      </div>
    );
  };

  const renderPrevMatchBox = (label: string, prev: TeamPrevOpeningMatch | null | undefined) => (
    <div className="bg-[#0a0e17] border border-slate-800/90 rounded-xl p-2.5 space-y-1.5">
      <div className="flex items-center justify-between gap-1.5">
        <span className="text-[11px] font-bold text-slate-300 inline-flex items-center gap-1">
          <History className="w-3 h-3 text-sky-400" /> {label}
        </span>
        {prev ? (
          <div className="flex items-center gap-1">
            {prev.prev_code ? (
              <span
                className={`px-1.5 py-0.5 rounded text-[10px] font-black border ${
                  prev.prev_code === 'A'
                    ? 'bg-amber-500/20 text-amber-300 border-amber-500/45'
                    : 'bg-violet-500/20 text-violet-300 border-violet-500/45'
                }`}
              >
                上輪代碼 {prev.prev_code}
              </span>
            ) : (
              <span className="text-[10px] text-slate-500">上輪未標</span>
            )}
            <span
              className={`px-1.5 py-0.5 rounded text-[10px] font-black ${
                prev.prev_won ? 'bg-emerald-500/20 text-emerald-300' : 'bg-rose-500/15 text-rose-300'
              }`}
            >
              {prev.prev_won ? '✓勝出' : '✗未過'}
            </span>
          </div>
        ) : (
          <span className="text-[10px] text-slate-500">暫無上輪紀錄</span>
        )}
      </div>

      {prev ? (
        <>
          <div className="text-[11px] text-slate-200 leading-snug">
            <span className="num text-slate-400">{prev.prev_date}</span> · {prev.prev_side}{' '}
            <span className="num font-black text-sky-300">
              [{prev.prev_line}]@{prev.prev_odds.toFixed(2)}
            </span>{' '}
            <span className="text-slate-400">vs {prev.prev_opponent}</span>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-1 text-[10px]">
            <span className="text-amber-300/90 font-semibold">
              對比今場：{prev.line_shift}（水位 {prev.odds_diff_label}）
            </span>
            {prev.recent_codes.length > 0 && (
              <span className="inline-flex items-center gap-1 text-slate-400">
                近期：
                {prev.recent_codes.slice(0, 4).map((c, i) => (
                  <AbCodeBadge key={i} code={c} />
                ))}
              </span>
            )}
          </div>
        </>
      ) : (
        <div className="text-[10px] text-slate-500">
          資料庫暫未有呢隊波嘅過往馬會截圖原始盤。
        </div>
      )}
    </div>
  );

  const renderLeagueSideBlock = (
    leagueName: string,
    sideKey: 'HOME' | 'AWAY',
    lines: LeagueSideLineGroup[]
  ) => {
    const isHome = sideKey === 'HOME';
    const filteredLines = lines
      .map((ln) => ({
        ...ln,
        entries: onlyPassedOdds ? ln.entries.filter((e) => e.pass_count > 0) : ln.entries,
      }))
      .filter((ln) => ln.entries.length > 0);

    return (
      <div className="bg-[#0a0e17] border border-slate-800/90 rounded-xl p-3 space-y-2.5">
        <div className="flex items-center justify-between border-b border-slate-800/80 pb-2">
          <span
            className={`inline-flex items-center gap-1.5 text-xs font-black ${
              isHome ? 'text-emerald-300' : 'text-sky-300'
            }`}
          >
            <span
              className={`px-1.5 py-0.5 rounded text-[10px] ${
                isHome
                  ? 'bg-emerald-500/20 border border-emerald-500/40'
                  : 'bg-sky-500/20 border border-sky-500/40'
              }`}
            >
              {isHome ? '主' : '客'}
            </span>
            {isHome ? '主場原始盤路' : '作客原始盤路'}
          </span>
          <span className="text-[11px] text-slate-400 num">{filteredLines.length} 條盤口</span>
        </div>

        {filteredLines.length === 0 ? (
          <div className="text-[11px] text-slate-500 py-3 text-center">
            {onlyPassedOdds ? '此篩選下未有勝出倍率（可切換「顯示全部倍率」）' : '暫無紀錄'}
          </div>
        ) : (
          <div className="space-y-2.5">
            {filteredLines.map((ln) => {
              const selectedEntry: LeagueOddsEntry | undefined = ln.entries.find(
                (e) => selectedOddsPill === `${leagueName}|${sideKey}|${ln.line}|${e.odds_str}`
              );
              return (
                <div
                  key={`${leagueName}_${sideKey}_${ln.line}`}
                  className="bg-[#121826]/90 border border-slate-800/80 rounded-lg p-2.5 space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-100 num font-black text-xs">
                      [{ln.line}]
                    </span>
                    <div className="flex items-center gap-2 text-[11px] num">
                      <span className="text-emerald-400 font-bold">剔勝 {ln.pass_total}</span>
                      <span className="text-rose-400">冇 {ln.fail_total}</span>
                      <span
                        className={`font-bold ${
                          ln.pass_rate_pct >= 60
                            ? 'text-emerald-300'
                            : ln.pass_rate_pct >= 45
                            ? 'text-sky-300'
                            : 'text-rose-300'
                        }`}
                      >
                        {ln.pass_rate_pct}%
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {ln.entries.map((e) => {
                      const pillKey = `${leagueName}|${sideKey}|${ln.line}|${e.odds_str}`;
                      const isSelected = selectedOddsPill === pillKey;
                      const dec = e.pass_count + e.fail_count;
                      const toneCls =
                        e.pass_count === 0
                          ? 'bg-slate-900/90 border-slate-700/80 text-slate-400'
                          : e.pass_rate_pct >= 65
                          ? 'bg-emerald-500/15 border-emerald-500/45 text-emerald-200'
                          : e.pass_rate_pct >= 45
                          ? 'bg-sky-500/15 border-sky-500/40 text-sky-200'
                          : 'bg-rose-500/10 border-rose-500/35 text-rose-200';
                      return (
                        <button
                          key={pillKey}
                          type="button"
                          onClick={() => setSelectedOddsPill(isSelected ? null : pillKey)}
                          className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[11px] num cursor-pointer touch-manipulation transition ${toneCls} ${
                            isSelected ? 'ring-2 ring-amber-400/80' : ''
                          }`}
                        >
                          <span className="font-black">@{e.odds_str}</span>
                          <span className="text-[10px] opacity-90">
                            ✓{e.pass_count}/{dec}
                          </span>
                          <span className="text-[10px] font-bold">({e.pass_rate_pct}%)</span>
                        </button>
                      );
                    })}
                  </div>

                  {selectedEntry && (
                    <div className="mt-1.5 pt-2 border-t border-slate-800 space-y-1.5 text-[11px]">
                      <div className="flex flex-wrap items-center justify-between gap-1 text-slate-300">
                        <span className="font-bold num">
                          {leagueName} · {isHome ? '主' : '客'} [{ln.line}]@{selectedEntry.odds_str}
                        </span>
                        <span className="num text-[10px] text-slate-400">
                          A {selectedEntry.zheng_pass}/{selectedEntry.zheng_pass + selectedEntry.zheng_fail} · B{' '}
                          {selectedEntry.fan_pass}/{selectedEntry.fan_pass + selectedEntry.fan_fail}
                        </span>
                      </div>
                      {selectedEntry.pass_matches.map((m, idx) => (
                        <div key={`p_${idx}`} className="flex flex-wrap items-center gap-1.5 text-emerald-200">
                          <span className="px-1 rounded bg-emerald-500/20 text-emerald-300 font-bold text-[10px]">
                            ✓勝出
                          </span>
                          <span className="font-semibold">{m.team}</span>
                          <span className="text-slate-500">vs {m.opponent}</span>
                          <span className="num text-[10px] text-slate-500">{m.date}</span>
                          {renderEditableAbPill(m)}
                        </div>
                      ))}
                      {selectedEntry.fail_matches.map((m, idx) => (
                        <div key={`f_${idx}`} className="flex flex-wrap items-center gap-1.5 text-rose-200/85">
                          <span className="px-1 rounded bg-rose-500/20 text-rose-300 font-bold text-[10px]">
                            ✗未過
                          </span>
                          <span>{m.team}</span>
                          <span className="text-slate-500">vs {m.opponent}</span>
                          <span className="num text-[10px] text-slate-500">{m.date}</span>
                          {renderEditableAbPill(m)}
                        </div>
                      ))}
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

  const pendingCount = data?.summary.pending_count ?? 0;

  return (
    <div className="space-y-4">
      {/* Top 7-Mode Switcher (4+3 clean grid on mobile, 7-col on desktop; daily drivers on Row 1!) */}
      <div className="grid grid-cols-4 sm:grid-cols-7 gap-1 bg-[#121826] p-1.5 rounded-2xl border border-slate-800">
        {[
          { id: 'ask', label: '問圖分析', icon: Camera },
          { id: 'parlay5', label: '精選推薦', icon: Target },
          { id: 'pending', label: pendingCount > 0 ? `待補(${pendingCount})` : '待補錄', icon: Clock },
          { id: 'scoreboard', label: '實戰戰績', icon: BarChart3 },
          { id: 'golden', label: '黃金密碼', icon: Trophy },
          { id: 'matrix', label: '盤路大表', icon: Grid3X3 },
          { id: 'upload', label: '上傳入庫', icon: ImagePlus },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = mode === tab.id;
          const activeCls =
            tab.id === 'parlay5'
              ? 'bg-emerald-500/25 text-emerald-200 border-emerald-400/60'
              : tab.id === 'golden'
              ? 'bg-amber-500/20 text-amber-300 border-amber-500/50'
              : tab.id === 'scoreboard'
              ? 'bg-sky-500/20 text-sky-300 border-sky-400/50'
              : 'bg-[#00d084]/20 text-emerald-300 border-emerald-500/50';
          return (
            <button
              key={tab.id}
              onClick={() => setMode(tab.id as ModeTab)}
              className={`flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-1.5 py-2 px-1 rounded-xl text-[10px] sm:text-xs font-bold transition cursor-pointer border touch-manipulation ${
                active
                  ? activeCls
                  : 'text-slate-400 border-transparent hover:text-slate-200'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span className="truncate">{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Automated Periodic Duplicate & Chinese OCR Watchdog Bar */}
      <AutoHealthBanner
        refreshSignal={boardRefreshTick}
        onDataFixed={loadMatrix}
      />

      {/* ================= MODE: 5-LEG TOP PICKS & CASH-OUT LADDER (UNSTARTED PENDING ONLY) ================= */}
      {mode === 'parlay5' && (
        <Suspense fallback={<div className="py-12 text-center text-xs text-slate-400">正在計算最佳 5 關精選組合...</div>}>
          <ParlayPickerView
            refreshSignal={boardRefreshTick}
            onGoToPending={() => setMode('pending')}
            onGoToAsk={() => setMode('ask')}
          />
        </Suspense>
      )}

      {/* ================= MODE: DAILY LIVE PREDICTION SCOREBOARD ================= */}
      {mode === 'scoreboard' && (
        <Suspense fallback={<div className="py-12 text-center text-xs text-slate-400">載入實戰戰績中...</div>}>
          <PredictionScoreboardView
            refreshSignal={boardRefreshTick}
            onGoToPending={() => setMode('pending')}
            onGoToAsk={() => setMode('ask')}
          />
        </Suspense>
      )}

      {/* ================= MODE: LIVE 0.00 GOLDEN PAIRS & A/B PASSWORD DICTIONARY ================= */}
      {mode === 'golden' && (
        <Suspense fallback={<div className="py-12 text-center text-xs text-slate-400">載入黃金密碼表中...</div>}>
          <GoldenPairsView
            refreshSignal={boardRefreshTick}
            onDataMutated={loadMatrix}
            initialSubTab={goldenSubTab}
            leagueCodeLocks={leagueCodeLocks}
            onLockLeagueCode={handleLockLeagueCode}
            onGoToAsk={() => setMode('ask')}
          />
        </Suspense>
      )}

      {/* ================= MODE 1: ASK UPCOMING SCREENSHOT (100% PURE HKJC DB) ================= */}
      {mode === 'ask' && (
        <div className="space-y-4">
          <div className="bg-gradient-to-br from-[#132033] via-[#121826] to-[#0d1320] border border-emerald-500/35 rounded-2xl p-4 sm:p-5 space-y-3.5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="text-base font-black text-emerald-300 inline-flex items-center gap-2">
                  <Camera className="w-5 h-5" /> 截圖問盤（純馬會 0.00 精確對照）
                </h2>
                <p className="text-xs text-slate-400 mt-1">
                  {oddsViewMode === 'unified'
                    ? '✨ 統一訊號模式：每場只出 1 個結論 — 🔥 S 級（首選・1注）、⭐ A 級（次選・半注）、⏸️ 觀望（自動過濾 >2.00 高水盤）'
                    : oddsViewMode === 'strict_dir'
                    ? '舊版對照·新睇法：主客徹底分家・零誤差 0.00（絕不借用反方向鏡像）'
                    : '舊版對照·舊睇法：主客鏡像通用'}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {oddsViewMode !== 'unified' ? (
                  <button
                    type="button"
                    onClick={() => toggleOddsViewMode('unified')}
                    className="px-2.5 py-1.5 rounded-xl bg-emerald-500/25 hover:bg-emerald-500/35 border border-emerald-400/65 text-emerald-100 text-xs font-black cursor-pointer touch-manipulation"
                  >
                    ✨ 返去統一訊號 (S/A/觀望)
                  </button>
                ) : (
                  <span className="px-2.5 py-1.5 rounded-xl bg-emerald-500/15 border border-emerald-400/45 text-emerald-200 text-[11px] font-black">
                    ✨ 統一訊號：🔥S級 · ⭐A級 · ⏸️觀望
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => setShowLegacyViewSwitcher((v) => !v)}
                  className="px-2 py-1.5 rounded-xl bg-[#0a0e17] hover:bg-slate-800 border border-slate-800 text-slate-400 hover:text-slate-200 text-[11px] font-bold cursor-pointer touch-manipulation"
                >
                  {showLegacyViewSwitcher ? '收起舊版對照 ▲' : '舊版對照 ▾'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setGoldenSubTab('dict');
                    setMode('golden');
                  }}
                  className="px-2.5 py-1.5 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/40 text-sky-300 text-xs font-black cursor-pointer touch-manipulation"
                >
                  📖 早場探路 / A·B 密碼表 →
                </button>
              </div>
            </div>

            {showLegacyViewSwitcher && (
              <div className="flex flex-wrap items-center gap-1.5 px-3 py-2 rounded-xl bg-[#0a0e17] border border-slate-800 text-[11px]">
                <span className="text-slate-500 font-bold">切換視角：</span>
                <button
                  type="button"
                  onClick={() => toggleOddsViewMode('unified')}
                  className={`px-2 py-1 rounded-lg font-black cursor-pointer touch-manipulation ${
                    oddsViewMode === 'unified'
                      ? 'bg-emerald-500/25 text-emerald-200 border border-emerald-400/60'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  ✨ 統一訊號 (推薦)
                </button>
                <button
                  type="button"
                  onClick={() => toggleOddsViewMode('strict_dir')}
                  className={`px-2 py-1 rounded-lg font-bold cursor-pointer touch-manipulation ${
                    oddsViewMode === 'strict_dir'
                      ? 'bg-sky-500/25 text-sky-200 border border-sky-400/60'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  🎯 舊版·新睇法
                </button>
                <button
                  type="button"
                  onClick={() => toggleOddsViewMode('legacy')}
                  className={`px-2 py-1 rounded-lg font-bold cursor-pointer touch-manipulation ${
                    oddsViewMode === 'legacy'
                      ? 'bg-amber-500/25 text-amber-200 border border-amber-400/55'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  🔄 舊版·舊睇法
                </button>
              </div>
            )}

            {cycleFeedback && (
            <div
              className={`px-3.5 py-2.5 rounded-xl border text-xs font-bold flex items-center justify-between gap-2 ${
                cycleFeedback.cycle_status === 'SWITCHED'
                  ? 'bg-amber-500/15 border-amber-400/55 text-amber-100'
                  : cycleFeedback.cycle_status === 'STAY'
                  ? 'bg-emerald-500/15 border-emerald-400/50 text-emerald-100'
                  : 'bg-slate-800/80 border-slate-700 text-slate-200'
              }`}
            >
              <span className="leading-relaxed">{cycleFeedback.message}</span>
              <button
                type="button"
                onClick={() => setCycleFeedback(null)}
                className="shrink-0 px-2 py-0.5 rounded-lg bg-slate-900/60 text-slate-300 hover:text-white text-[11px] cursor-pointer"
              >
                ×
              </button>
            </div>
          )}

          {Object.keys(leagueCodeLocks).length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 px-3 py-2 rounded-xl bg-[#0a0e17] border border-amber-500/35 text-xs">
                <span className="text-[11px] text-amber-200 font-bold">早場探路已鎖定：</span>
                {Object.entries(leagueCodeLocks).map(([lg, cd]) => (
                  <button
                    key={lg}
                    type="button"
                    onClick={() => handleLockLeagueCode(lg, null)}
                    title="撳一下解除呢個聯賽鎖定"
                    className={`px-2 py-0.5 rounded-lg text-[11px] font-black border cursor-pointer touch-manipulation ${
                      cd === 'A'
                        ? 'bg-amber-500/25 text-amber-200 border-amber-400/60'
                        : 'bg-violet-500/25 text-violet-200 border-violet-400/60'
                    }`}
                  >
                    🔒 {lg} → 只睇 {cd} 盤 ×
                  </button>
                ))}
              </div>
            )}

            <div className="space-y-2.5">
              <label className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-[#00d084] hover:bg-emerald-400 text-slate-950 font-black text-sm cursor-pointer transition shadow-lg shadow-emerald-500/20 touch-manipulation">
                <Sparkles className="w-4 h-4 shrink-0" />
                {asking
                  ? ocrStatus || '正在運算 A/B 判定與勝率排行...'
                  : '📸 揀 1 張或多張馬會讓球截圖合併問盤（免 API Key）'}
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  disabled={asking}
                  onChange={handleAskScreenshot}
                  className="hidden"
                />
              </label>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <label className="inline-flex items-center gap-2 text-slate-300 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={saveAsPending}
                    onChange={(e) => setSaveAsPending(e.target.checked)}
                    className="accent-emerald-500 w-4 h-4"
                  />
                  分析後自動加入「待補錄賽果」清單
                </label>

                <button
                  type="button"
                  onClick={() => setShowApiKeyBox(!showApiKeyBox)}
                  className="text-[11px] text-slate-500 hover:text-slate-300 underline cursor-pointer"
                >
                  {showApiKeyBox ? '收起進階 API Key' : '進階：自選 Gemini API Key（可留空）'}
                </button>
              </div>

              {showApiKeyBox && (
                <input
                  type="password"
                  value={apiKey}
                  onChange={(e) => handleApiKeyChange(e.target.value)}
                  placeholder="留空即免費離線辨識（雙欄中文+盤口引擎）"
                  className="w-full bg-[#0a0e17] border border-slate-700 rounded-lg px-3 py-2 text-xs num text-slate-100"
                />
              )}
            </div>

            {askError && (
              <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-200 text-xs">
                ⚠️ {askError}
              </div>
            )}
          </div>

          {askResult && askResult.fixtures_analyzed === 0 && (
            <div className="p-4 rounded-2xl bg-amber-500/15 border border-amber-500/40 text-amber-100 text-xs space-y-1.5">
              <div className="font-bold text-amber-300 text-sm">
                ⚠️ 未能喺呢張圖入面識別到完整嘅馬會「讓球」賽事
              </div>
              <p className="text-amber-200/90 leading-relaxed">
                請確認截圖包含「聯賽名稱 + 主/客隊名 + 讓球盤口 [例如 0/-0.5] + 雙邊賠率」，而且冇被裁切走其中一邊賠率。
              </p>
            </div>
          )}

          {askResult && askResult.fixtures_analyzed > 0 && (() => {
            const isUnifiedView = oddsViewMode === 'unified';
            const indexedAsk = askResult.results.map((m, idx) => {
              const lgLock = leagueCodeLocks[m.league];
              const autoCycleCode = autoCycleMode ? m.league_cycle_state?.current_code : undefined;
              const lockMode: 'AUTO' | 'A' | 'B' =
                askCodeLocks[idx] !== undefined ? askCodeLocks[idx] : lgLock || autoCycleCode || 'AUTO';
              const isStrict = oddsViewMode === 'strict_dir' && !!m.strict_dir_view;
              const sd = m.strict_dir_view;
              const aiV = m.ai_hmm_view;
              const uSig = computeUnifiedSignal({
                aiSide: aiV?.recommendation,
                aiProb: aiV?.win_prob_pct,
                isTrifecta: aiV?.is_trifecta,
                homeOdds: m.home_odds,
                awayOdds: m.away_odds,
                homeLine: m.home_line,
                awayLine: m.away_line,
                excludeAwayFav,
              });
              const activeAbCondMap = isStrict ? sd?.ab_conditional : m.ab_conditional;
              const activeLoopTiersMap = isStrict ? sd?.loop_tiers : m.loop_tiers;
              const lockedCond = lockMode !== 'AUTO' ? activeAbCondMap?.[lockMode] : null;
              const activeTier = lockMode !== 'AUTO' ? activeLoopTiersMap?.[lockMode] : null;
              const hasTierPick = !!(
                !isUnifiedView &&
                activeTier &&
                activeTier.tier !== 'NONE' &&
                (activeTier.side === 'HOME' || activeTier.side === 'AWAY')
              );
              const effRec = isUnifiedView
                ? uSig.side
                : hasTierPick
                ? activeTier!.side!
                : lockedCond
                ? lockedCond.recommendation
                : isStrict
                ? sd!.recommendation
                : m.recommendation;
              const isRec = isUnifiedView
                ? uSig.tier === 'S' || uSig.tier === 'A'
                : effRec === 'HOME' ||
                  effRec === 'AWAY' ||
                  (!isStrict && !!m.league_polarity_signal?.triggered);
              const isSTier = isUnifiedView ? uSig.tier === 'S' : !!aiV?.is_trifecta;
              const isATier = isUnifiedView ? uSig.tier === 'A' : false;
              return { m, idx, uSig, isRec, isSTier, isATier };
            });
            const orderedAsk = isUnifiedView
              ? [...indexedAsk].sort(
                  (a, b) =>
                    unifiedSortRank(b.uSig) - unifiedSortRank(a.uSig) ||
                    b.uSig.prob - a.uSig.prob ||
                    a.idx - b.idx
                )
              : indexedAsk;
            const askRecCount = orderedAsk.filter((x) => x.isRec).length;
            const askSCount = orderedAsk.filter((x) => x.isSTier).length;
            const askACount = orderedAsk.filter((x) => x.isATier).length;
            const filteredAsk =
              askFilter === 'trifecta'
                ? orderedAsk.filter((x) => x.isSTier)
                : askFilter === 'a_tier'
                ? orderedAsk.filter((x) => x.isATier)
                : askFilter === 'recommended'
                ? orderedAsk.filter((x) => x.isRec)
                : orderedAsk;

            return (
            <div className="space-y-4">
              {/* Top Ranked Summary Card ("全日／今批篩選排行") */}
              <div className="bg-[#121826] border border-amber-500/35 rounded-2xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-black text-amber-300 inline-flex flex-wrap items-center gap-1.5">
                      <Trophy className="w-4 h-4" />
                      <span>
                        {askResult.images_processed && askResult.images_processed > 1
                          ? `已合併 ${askResult.images_processed} 張截圖 · 共 ${askResult.fixtures_analyzed} 場總排行`
                          : `今批 ${askResult.fixtures_analyzed} 場篩選排行`}
                      </span>
                    </h3>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      資料庫 {askResult.db_settled_matches.toLocaleString()} 場 ·{' '}
                      {isUnifiedView
                        ? `✨ 統一訊號（🔥 S級 ${askSCount} 場 · ⭐ A級 ${askACount} 場 · 自動擋 >2.00）`
                        : oddsViewMode === 'strict_dir'
                        ? '🎯 舊版·新睇法（嚴格分主客 0.00）'
                        : '🔄 舊版·舊睇法（主客鏡像）'}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="inline-flex flex-wrap items-center gap-1 bg-[#0a0e17] p-0.5 rounded-xl border border-slate-800 text-[11px] font-black">
                      <button
                        type="button"
                        onClick={() => setAskFilter('all')}
                        className={`px-2 py-1 rounded-lg cursor-pointer touch-manipulation transition ${
                          askFilter === 'all'
                            ? 'bg-slate-800 text-slate-100'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        全部 ({askResult.fixtures_analyzed})
                      </button>
                      <button
                        type="button"
                        onClick={() => setAskFilter('recommended')}
                        className={`px-2 py-1 rounded-lg cursor-pointer touch-manipulation transition ${
                          askFilter === 'recommended'
                            ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/45'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {isUnifiedView ? `🔥+⭐ 有建議 (${askRecCount})` : `★ 有建議 (${askRecCount})`}
                      </button>
                      <button
                        type="button"
                        onClick={() => setAskFilter('trifecta')}
                        className={`px-2 py-1 rounded-lg cursor-pointer touch-manipulation transition ${
                          askFilter === 'trifecta'
                            ? 'bg-orange-500/25 text-orange-100 border border-orange-400/60'
                            : 'text-orange-300/85 hover:text-orange-200'
                        }`}
                      >
                        {isUnifiedView ? `🔥 S 級 (${askSCount})` : `🔥 三合一 (${askSCount})`}
                      </button>
                      {isUnifiedView && (
                        <button
                          type="button"
                          onClick={() => setAskFilter('a_tier')}
                          className={`px-2 py-1 rounded-lg cursor-pointer touch-manipulation transition ${
                            askFilter === 'a_tier'
                              ? 'bg-fuchsia-500/25 text-fuchsia-100 border border-fuchsia-400/60'
                              : 'text-fuchsia-300/85 hover:text-fuchsia-200'
                          }`}
                        >
                          ⭐ A 級 ({askACount})
                        </button>
                      )}
                    </div>
                    {isUnifiedView ? (
                      <button
                        type="button"
                        onClick={() => setExcludeAwayFav((v) => !v)}
                        title="開啟後自動將「客隊讓球（客 -）」視為觀望"
                        className={`px-2 py-1 rounded-xl border text-[11px] font-black cursor-pointer touch-manipulation transition ${
                          excludeAwayFav
                            ? 'bg-amber-500/25 border-amber-400/65 text-amber-100'
                            : 'bg-[#0a0e17] border-slate-800 text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        🛡️ 擋客讓 {excludeAwayFav ? 'ON' : 'OFF'}
                      </button>
                    ) : (
                      <div className="inline-flex items-center gap-1 bg-[#0a0e17] p-0.5 rounded-xl border border-slate-800 text-[11px] font-black">
                        <button
                          type="button"
                          onClick={() => toggleAutoCycleMode(true)}
                          className={`px-2 py-1 rounded-lg cursor-pointer touch-manipulation transition ${
                            autoCycleMode
                              ? 'bg-amber-500/25 text-amber-200 border border-amber-400/50'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          🔄 聯賽自動循環
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleAutoCycleMode(false)}
                          className={`px-2 py-1 rounded-lg cursor-pointer touch-manipulation transition ${
                            !autoCycleMode
                              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/45'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          🎯 純直球
                        </button>
                      </div>
                    )}
                    {askResult.saved_pending > 0 && (
                      <button
                        onClick={() => setMode('pending')}
                        className="text-xs font-bold text-emerald-400 underline cursor-pointer"
                      >
                        已入待補錄 ({askResult.saved_pending}) →
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setAskResult(null);
                        setAskFilter('all');
                      }}
                      title="清除今批分析暫存結果"
                      className="px-2 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] text-slate-400 hover:text-rose-300 font-bold cursor-pointer touch-manipulation"
                    >
                      清除
                    </button>
                  </div>
                </div>

                {filteredAsk.length === 0 ? (
                  <div className="py-5 text-center text-xs text-slate-400 bg-[#0a0e17] border border-slate-800 rounded-xl">
                    今批賽事未有符合此篩選條件嘅場次，可撳返「全部 ({askResult.fixtures_analyzed})」查看。
                  </div>
                ) : (
                <div className="space-y-1.5">
                  {filteredAsk.map(({ m, idx, uSig }, displayIdx) => {
                    const lgLock = leagueCodeLocks[m.league];
                    const autoCycleCode = autoCycleMode ? m.league_cycle_state?.current_code : undefined;
                    const lockMode: 'AUTO' | 'A' | 'B' =
                      askCodeLocks[idx] !== undefined
                        ? askCodeLocks[idx]
                        : lgLock || autoCycleCode || 'AUTO';
                    const lockSource: 'MANUAL' | 'LEAGUE_LOCK' | 'AUTO_CYCLE' | 'NONE' =
                      askCodeLocks[idx] !== undefined
                        ? askCodeLocks[idx] === 'AUTO'
                          ? 'NONE'
                          : 'MANUAL'
                        : lgLock
                        ? 'LEAGUE_LOCK'
                        : autoCycleCode
                        ? 'AUTO_CYCLE'
                        : 'NONE';
                    const isStrict = oddsViewMode === 'strict_dir' && !!m.strict_dir_view;
                    const sd = m.strict_dir_view;
                    const aiV = m.ai_hmm_view;
                    const activeAbCondMap = isStrict ? sd?.ab_conditional : m.ab_conditional;
                    const activeLoopTiersMap = isStrict ? sd?.loop_tiers : m.loop_tiers;
                    const lockedCond = lockMode !== 'AUTO' ? activeAbCondMap?.[lockMode] : null;
                    const activeTier = lockMode !== 'AUTO' ? activeLoopTiersMap?.[lockMode] : null;
                    const hasTierPick = !!(
                      !isUnifiedView &&
                      activeTier &&
                      activeTier.tier !== 'NONE' &&
                      (activeTier.side === 'HOME' || activeTier.side === 'AWAY')
                    );
                    const effHome = isUnifiedView
                      ? aiV?.home_prob_pct ?? m.home_prob_pct
                      : lockedCond
                      ? lockedCond.home_prob_pct
                      : isStrict
                      ? sd!.home_prob_pct
                      : m.home_prob_pct;
                    const effAway = isUnifiedView
                      ? aiV?.away_prob_pct ?? m.away_prob_pct
                      : lockedCond
                      ? lockedCond.away_prob_pct
                      : isStrict
                      ? sd!.away_prob_pct
                      : m.away_prob_pct;
                    const effWin = Math.max(effHome, effAway);
                    const effRec = isUnifiedView
                      ? uSig.side
                      : hasTierPick
                      ? activeTier!.side!
                      : lockedCond
                      ? lockedCond.recommendation
                      : isStrict
                      ? sd!.recommendation
                      : m.recommendation;
                    const legTier = lockMode !== 'AUTO' ? m.loop_tiers?.[lockMode] : null;
                    const legCond = lockMode !== 'AUTO' ? m.ab_conditional[lockMode] : null;
                    const legRec =
                      legTier && legTier.tier !== 'NONE' && (legTier.side === 'HOME' || legTier.side === 'AWAY')
                        ? legTier.side
                        : legCond
                        ? legCond.recommendation
                        : m.recommendation;
                    const sdTier = lockMode !== 'AUTO' ? sd?.loop_tiers?.[lockMode] : null;
                    const sdRec =
                      sdTier && sdTier.tier !== 'NONE' && (sdTier.side === 'HOME' || sdTier.side === 'AWAY')
                        ? sdTier.side
                        : lockMode !== 'AUTO'
                        ? 'NEUTRAL'
                        : sd?.recommendation || 'NEUTRAL';
                    const dos = m.direct_odds_summary;
                    return (
                      <div
                        key={`rank_${idx}`}
                        className={`p-2.5 rounded-xl border flex flex-wrap items-center justify-between gap-2 text-xs ${
                          isUnifiedView
                            ? uSig.tier === 'S'
                              ? 'bg-gradient-to-r from-orange-500/15 via-amber-500/12 to-emerald-500/15 border-orange-400/65'
                              : uSig.tier === 'A'
                              ? 'bg-fuchsia-500/10 border-fuchsia-400/50'
                              : 'bg-[#0a0e17] border-slate-800'
                            : aiV?.is_trifecta
                            ? 'bg-gradient-to-r from-orange-500/15 via-amber-500/12 to-emerald-500/15 border-orange-400/65'
                            : lockMode !== 'AUTO'
                            ? lockMode === 'A'
                              ? 'bg-amber-500/10 border-amber-400/45'
                              : 'bg-violet-500/10 border-violet-400/45'
                            : dos?.is_golden_pair
                            ? 'bg-emerald-500/15 border-emerald-500/50'
                            : idx === 0
                            ? 'bg-sky-500/10 border-sky-500/35'
                            : 'bg-[#0a0e17] border-slate-800'
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={`w-6 h-6 rounded-lg inline-flex items-center justify-center num font-black text-xs shrink-0 ${
                              displayIdx === 0 && (isUnifiedView ? uSig.tier !== 'PASS' : true)
                                ? 'bg-amber-400 text-slate-950'
                                : displayIdx === 1 && (isUnifiedView ? uSig.tier !== 'PASS' : true)
                                ? 'bg-slate-700 text-slate-100'
                                : 'bg-slate-800 text-slate-400'
                            }`}
                          >
                            {displayIdx + 1}
                          </span>
                          <div className="min-w-0">
                            <div className="font-bold text-slate-100 truncate">
                              {m.home_team} <span className="text-slate-500 font-normal">vs</span> {m.away_team}
                            </div>
                            <div className="text-[10px] text-slate-400 truncate">
                              {m.league} · 主[{m.home_line}]@{m.home_odds.toFixed(2)} / 客[{m.away_line}]@{m.away_odds.toFixed(2)}
                            </div>
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          {isUnifiedView ? (
                            <>
                              <span
                                className={`px-2 py-0.5 rounded-md font-black text-[10.5px] border ${
                                  uSig.tier === 'S'
                                    ? 'bg-orange-500/25 text-orange-100 border-orange-400/70'
                                    : uSig.tier === 'A'
                                    ? 'bg-fuchsia-500/20 text-fuchsia-100 border-fuchsia-400/60'
                                    : 'bg-slate-800/90 text-slate-400 border-slate-700'
                                }`}
                              >
                                {uSig.fullBadge}
                              </span>
                              {uSig.isAwayFavWarn && (
                                <span className="px-1.5 py-0.5 rounded-md bg-amber-500/20 text-amber-200 border border-amber-400/55 font-black text-[10px]">
                                  ⚠️ 客讓慎買
                                </span>
                              )}
                              {uSig.side !== 'NEUTRAL' && (
                                <span
                                  className={`px-2 py-0.5 rounded-md font-black num text-[11px] ${
                                    uSig.side === 'HOME'
                                      ? 'bg-emerald-500/20 text-emerald-300'
                                      : 'bg-sky-500/20 text-sky-300'
                                  }`}
                                >
                                  買{uSig.side === 'HOME' ? '主' : '客'} @{uSig.odds?.toFixed(2)} ({uSig.prob}%)
                                </span>
                              )}
                            </>
                          ) : (
                            <>
                          {aiV?.is_trifecta && (
                            <span className="px-1.5 py-0.5 rounded-md bg-orange-500/25 text-orange-100 border border-orange-400/70 font-black text-[10px]">
                              🔥 三合一鐵膽
                            </span>
                          )}
                          {!aiV?.is_trifecta && aiV?.ai_blocked_pair && (
                            <span className="px-1.5 py-0.5 rounded-md bg-rose-500/15 text-rose-200 border border-rose-400/45 font-bold text-[10px]">
                              🛡️ AI擋雷
                            </span>
                          )}
                          {!aiV?.is_trifecta && aiV && aiV.recommendation !== 'NEUTRAL' && (
                            <span className="px-1.5 py-0.5 rounded-md bg-fuchsia-500/20 text-fuchsia-200 border border-fuchsia-400/50 font-black text-[10px] num">
                              🧠 AI買{aiV.recommendation === 'HOME' ? '主' : '客'} {aiV.win_prob_pct}%
                            </span>
                          )}
                          {lockMode !== 'AUTO' ? (
                            <span
                              className={`px-1.5 py-0.5 rounded-md font-black text-[10px] border ${
                                lockMode === 'A'
                                  ? 'bg-amber-500/20 text-amber-200 border-amber-400/55'
                                  : 'bg-violet-500/20 text-violet-200 border-violet-400/55'
                              }`}
                            >
                              {lockSource === 'AUTO_CYCLE'
                                ? `🔄 循環 ${lockMode}`
                                : lockSource === 'LEAGUE_LOCK'
                                ? `🔒 探路鎖 ${lockMode}`
                                : `🔒 試算 ${lockMode}`}
                              {hasTierPick && activeTier?.tier === 'P1'
                                ? ' · ①優先'
                                : hasTierPick && activeTier?.tier === 'P2'
                                ? ' · ②次選'
                                : ''}
                            </span>
                          ) : m.league_polarity_signal?.is_dual_core ? (
                            <span className="px-1.5 py-0.5 rounded-md bg-emerald-400/25 text-emerald-200 border border-emerald-400/60 font-black text-[10px]">
                              💎 雙核共振
                            </span>
                          ) : dos?.is_super_golden ? (
                            <span className="px-1.5 py-0.5 rounded-md bg-amber-400/25 text-amber-200 border border-amber-400/60 font-black text-[10px]">
                              ★★ 超級黃金
                            </span>
                          ) : dos?.is_golden_pair ? (
                            <span className="px-1.5 py-0.5 rounded-md bg-amber-500/20 text-amber-300 border border-amber-500/45 font-black text-[10px]">
                              ★ 黃金配對
                            </span>
                          ) : m.league_polarity_signal?.triggered ? (
                            <span className="px-1.5 py-0.5 rounded-md bg-sky-500/20 text-sky-300 border border-sky-400/50 font-black text-[10px]">
                              ⚡ 聯賽×極性
                            </span>
                          ) : null}
                          {isStrict && sdRec === 'NEUTRAL' && legRec !== 'NEUTRAL' && (
                            <span className="px-1.5 py-0.5 rounded-md bg-amber-500/15 text-amber-300 border border-amber-500/40 font-bold text-[10px]">
                              🛡️ 已避鏡像
                            </span>
                          )}
                          {!isStrict && legRec !== 'NEUTRAL' && sdRec === legRec && (
                            <span className="px-1.5 py-0.5 rounded-md bg-emerald-500/20 text-emerald-300 border border-emerald-400/50 font-black text-[10px]">
                              🎯 分主客確認
                            </span>
                          )}
                          {!isStrict && legRec !== 'NEUTRAL' && sdRec === 'NEUTRAL' && (
                            <span className="px-1.5 py-0.5 rounded-md bg-amber-500/15 text-amber-300 border border-amber-500/40 font-bold text-[10px]">
                              ⚠️ 僅鏡像
                            </span>
                          )}
                          <span
                            className={`px-2 py-0.5 rounded-md font-black num text-[11px] ${
                              effRec === 'HOME'
                                ? 'bg-emerald-500/20 text-emerald-300'
                                : effRec === 'AWAY'
                                ? 'bg-sky-500/20 text-sky-300'
                                : !isStrict && m.league_polarity_signal?.triggered
                                ? 'bg-sky-500/15 text-sky-200'
                                : 'bg-slate-800 text-slate-400'
                            }`}
                          >
                            {effRec === 'HOME'
                              ? `買主 ${effHome}%`
                              : effRec === 'AWAY'
                              ? `買客 ${effAway}%`
                              : !isStrict && m.league_polarity_signal?.triggered
                              ? `⚡買${m.league_polarity_signal.side === 'HOME' ? '主' : '客'}`
                              : `觀望 ${effWin}%`}
                          </span>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
                )}
              </div>

              {/* Clean Match Cards: Unified S/A/PASS OR Legacy Mode */}
              {filteredAsk.map(({ m, idx, uSig }, displayIdx) => {
                const lgLock = leagueCodeLocks[m.league];
                const autoCycleCode = autoCycleMode ? m.league_cycle_state?.current_code : undefined;
                const lockMode: 'AUTO' | 'A' | 'B' =
                  askCodeLocks[idx] !== undefined
                    ? askCodeLocks[idx]
                    : lgLock || autoCycleCode || 'AUTO';
                const lockSource: 'MANUAL' | 'LEAGUE_LOCK' | 'AUTO_CYCLE' | 'NONE' =
                  askCodeLocks[idx] !== undefined
                    ? askCodeLocks[idx] === 'AUTO'
                      ? 'NONE'
                      : 'MANUAL'
                    : lgLock
                    ? 'LEAGUE_LOCK'
                    : autoCycleCode
                    ? 'AUTO_CYCLE'
                    : 'NONE';
                const isStrict = oddsViewMode === 'strict_dir' && !!m.strict_dir_view;
                const sd = m.strict_dir_view;
                const aiV = m.ai_hmm_view;
                const activeAbCondMap = isStrict ? sd?.ab_conditional : m.ab_conditional;
                const activeLoopTiersMap = isStrict ? sd?.loop_tiers : m.loop_tiers;
                const activeRawEvidence = isStrict || isUnifiedView ? sd?.raw_evidence || m.raw_evidence : m.raw_evidence;
                const activePairNature = isStrict ? sd?.pair_ab_nature : m.pair_ab_nature;
                const lockedCond = lockMode !== 'AUTO' ? activeAbCondMap?.[lockMode] : null;
                const activeTier = lockMode !== 'AUTO' ? activeLoopTiersMap?.[lockMode] : null;
                const hasTierPick = !!(
                  !isUnifiedView &&
                  activeTier &&
                  activeTier.tier !== 'NONE' &&
                  (activeTier.side === 'HOME' || activeTier.side === 'AWAY')
                );
                const effHome = isUnifiedView
                  ? aiV?.home_prob_pct ?? m.home_prob_pct
                  : lockedCond
                  ? lockedCond.home_prob_pct
                  : isStrict
                  ? sd!.home_prob_pct
                  : m.home_prob_pct;
                const effAway = isUnifiedView
                  ? aiV?.away_prob_pct ?? m.away_prob_pct
                  : lockedCond
                  ? lockedCond.away_prob_pct
                  : isStrict
                  ? sd!.away_prob_pct
                  : m.away_prob_pct;
                const effWin = Math.max(effHome, effAway);
                const effRec = isUnifiedView
                  ? uSig.side
                  : hasTierPick
                  ? activeTier!.side!
                  : lockedCond
                  ? lockedCond.recommendation
                  : isStrict
                  ? sd!.recommendation
                  : m.recommendation;
                const effRecLabel = isUnifiedView
                  ? uSig.side === 'HOME'
                    ? `買主：${m.home_team} [${m.home_line}]`
                    : uSig.side === 'AWAY'
                    ? `買客：${m.away_team} [${m.away_line}]`
                    : uSig.filterReason || '觀望（唔買）'
                  : hasTierPick
                  ? activeTier!.side_label || (effRec === 'HOME' ? `買主：${m.home_team}` : `買客：${m.away_team}`)
                  : lockedCond
                  ? effRec === 'HOME'
                    ? `買主：${m.home_team} [${m.home_line}]`
                    : effRec === 'AWAY'
                    ? `買客：${m.away_team} [${m.away_line}]`
                    : lockedCond.rec_label
                  : isStrict
                  ? sd!.rec_label
                  : m.rec_label;
                // Compute cross-comparison between New View (strict_dir) & Old View (legacy)
                const legTier = lockMode !== 'AUTO' ? m.loop_tiers?.[lockMode] : null;
                const legCond = lockMode !== 'AUTO' ? m.ab_conditional[lockMode] : null;
                const legRec =
                  legTier && legTier.tier !== 'NONE' && (legTier.side === 'HOME' || legTier.side === 'AWAY')
                    ? legTier.side
                    : legCond
                    ? legCond.recommendation
                    : m.recommendation;
                const legWinPct = legCond
                  ? Math.max(legCond.home_prob_pct, legCond.away_prob_pct)
                  : m.win_prob_pct;
                const sdTier = lockMode !== 'AUTO' ? sd?.loop_tiers?.[lockMode] : null;
                const sdRec =
                  sdTier && sdTier.tier !== 'NONE' && (sdTier.side === 'HOME' || sdTier.side === 'AWAY')
                    ? sdTier.side
                    : lockMode !== 'AUTO'
                    ? 'NEUTRAL'
                    : sd?.recommendation || 'NEUTRAL';
                const crossNote: { tone: 'emerald' | 'amber' | 'rose' | 'sky'; text: string } | null = (() => {
                  if (isUnifiedView || !sd) return null;
                  if (isStrict) {
                    if (sdRec !== 'NEUTRAL' && legRec === sdRec) {
                      return { tone: 'emerald', text: '✅ 與舊睇法一致（主客分家＋鏡像雙重確認 · 過關核心）' };
                    }
                    if (sdRec === 'NEUTRAL' && legRec !== 'NEUTRAL') {
                      return {
                        tone: 'amber',
                        text: `🛡️ 新睇法已避雷：舊睇法推買${legRec === 'HOME' ? '主' : '客'} (${legWinPct}%)，但同主客方向 0.00 數據不足 → 建議跳過`,
                      };
                    }
                    if (sdRec !== 'NEUTRAL' && legRec !== 'NEUTRAL' && sdRec !== legRec) {
                      return {
                        tone: 'rose',
                        text: `⚡ 新舊睇法反方向：舊睇法（鏡像）推買${legRec === 'HOME' ? '主' : '客'}，此場主客位置方向相反`,
                      };
                    }
                    if (sdRec !== 'NEUTRAL' && legRec === 'NEUTRAL') {
                      return { tone: 'sky', text: '🎯 新睇法獨門訊號（同主客方向已達標，舊睇法因鏡像互相抵消判觀望）' };
                    }
                    return null;
                  } else {
                    if (legRec !== 'NEUTRAL' && sdRec === legRec) {
                      return { tone: 'emerald', text: '🎯 新睇法（主客分家 0.00）亦同向確認 → 高勝率核心' };
                    }
                    if (legRec !== 'NEUTRAL' && sdRec === 'NEUTRAL') {
                      return { tone: 'amber', text: '⚠️ 新睇法（主客分家 0.00）判觀望：此場靠鏡像補出，建議慎入過關' };
                    }
                    if (legRec !== 'NEUTRAL' && sdRec !== 'NEUTRAL' && sdRec !== legRec) {
                      return {
                        tone: 'rose',
                        text: `⚡ 新睇法（主客分家 0.00）指向相反：買${sdRec === 'HOME' ? '主' : '客'}`,
                      };
                    }
                    if (legRec === 'NEUTRAL' && sdRec !== 'NEUTRAL') {
                      return { tone: 'sky', text: `🎯 新睇法（主客分家 0.00）建議買${sdRec === 'HOME' ? '主' : '客'}` };
                    }
                    return null;
                  }
                })();
                const dos = m.direct_odds_summary;
                const abOpen = !!openAbDrawer[idx];
                const cs = m.league_cycle_state;

                return (
                <div
                  key={idx}
                  className={`bg-[#121826] border rounded-2xl p-4 space-y-3.5 ${
                    isUnifiedView
                      ? uSig.tier === 'S'
                        ? 'border-orange-400/65 ring-1 ring-orange-400/25'
                        : uSig.tier === 'A'
                        ? 'border-fuchsia-400/50'
                        : 'border-slate-800'
                      : aiV?.is_trifecta
                      ? 'border-orange-400/65 ring-1 ring-orange-400/25'
                      : 'border-slate-800'
                  }`}
                >
                  {/* 1. Clean Header — Single Direct Recommendation */}
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                        <span className="px-1.5 py-0.5 rounded bg-slate-800 text-amber-300 num font-black">
                          #{isUnifiedView ? displayIdx + 1 : m.rank_in_batch || idx + 1}
                        </span>
                        <span className="font-semibold text-slate-300">{m.league}</span>
                        {!isUnifiedView && cs && lockMode === 'AUTO' && (
                          <button
                            type="button"
                            onClick={() =>
                              setAskCodeLocks((prev) => ({
                                ...prev,
                                [idx]: cs.current_code,
                              }))
                            }
                            title="撳一下即時跟呢個聯賽最新循環盤口（①優先同盤過關 → ②次選異盤唔過）"
                            className={`px-1.5 py-0.5 rounded text-[10px] font-black border cursor-pointer touch-manipulation ${
                              cs.current_code === 'A'
                                ? 'bg-amber-500/12 text-amber-300 border-amber-500/35 hover:bg-amber-500/25'
                                : 'bg-violet-500/12 text-violet-300 border-violet-500/35 hover:bg-violet-500/25'
                            }`}
                          >
                            上輪 {cs.current_code} 盤
                            {cs.just_switched ? ' 🔄剛轉' : ''} · 套用
                          </button>
                        )}
                        <span className="num">
                          · {m.match_date} {m.kickoff_time || ''}
                        </span>
                      </div>
                      <div className="text-base font-black text-slate-100 mt-1">
                        {m.home_team} <span className="text-slate-500 font-normal text-xs">vs</span> {m.away_team}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {isUnifiedView ? (
                        <>
                          <span
                            className={`px-2.5 py-1 rounded-xl text-xs font-black border ${
                              uSig.tier === 'S'
                                ? 'bg-gradient-to-r from-orange-500/30 via-amber-500/25 to-emerald-500/25 text-orange-100 border-orange-400/70'
                                : uSig.tier === 'A'
                                ? 'bg-fuchsia-500/25 text-fuchsia-100 border-fuchsia-400/60'
                                : 'bg-slate-800 text-slate-400 border-slate-700'
                            }`}
                          >
                            {uSig.fullBadge}
                          </span>
                          {uSig.isAwayFavWarn && (
                            <span className="px-2 py-1 rounded-xl text-xs font-black bg-amber-500/20 text-amber-200 border border-amber-400/55">
                              ⚠️ 客讓慎買
                            </span>
                          )}
                          {uSig.side !== 'NEUTRAL' && (
                            <span
                              className={`px-2.5 py-1 rounded-xl text-xs font-black border num ${
                                uSig.side === 'HOME'
                                  ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50'
                                  : 'bg-sky-500/20 text-sky-300 border-sky-500/50'
                              }`}
                            >
                              {effRecLabel} @{uSig.odds?.toFixed(2)} ({uSig.prob}%)
                            </span>
                          )}
                        </>
                      ) : (
                        <>
                      {aiV?.is_trifecta && (
                        <span className="px-2 py-1 rounded-xl text-xs font-black bg-gradient-to-r from-orange-500/30 via-amber-500/25 to-emerald-500/25 text-orange-100 border border-orange-400/70">
                          🔥 三合一鐵膽
                        </span>
                      )}
                      {m.league_polarity_signal?.is_dual_core ? (
                        <span className="px-2 py-1 rounded-xl text-xs font-black bg-emerald-400/25 text-emerald-200 border border-emerald-400/60">
                          💎 雙核共振
                        </span>
                      ) : dos?.is_super_golden ? (
                        <span className="px-2 py-1 rounded-xl text-xs font-black bg-amber-400/25 text-amber-200 border border-amber-400/65">
                          ★★ 超級黃金
                        </span>
                      ) : dos?.is_golden_pair ? (
                        <span className="px-2 py-1 rounded-xl text-xs font-black bg-amber-500/20 text-amber-300 border border-amber-500/50">
                          ★ 黃金配對
                        </span>
                      ) : m.league_polarity_signal?.triggered ? (
                        <span className="px-2 py-1 rounded-xl text-xs font-black bg-sky-500/20 text-sky-300 border border-sky-400/50">
                          ⚡ 聯賽×極性
                        </span>
                      ) : null}
                      {lockMode !== 'AUTO' && (
                        <button
                          type="button"
                          onClick={() => setAskCodeLocks((prev) => ({ ...prev, [idx]: 'AUTO' }))}
                          title="撳一下切返純直球盤口"
                          className={`px-2 py-1 rounded-xl text-xs font-black border cursor-pointer ${
                            lockMode === 'A'
                              ? 'bg-amber-500/20 text-amber-200 border-amber-400/55'
                              : 'bg-violet-500/20 text-violet-200 border-violet-400/55'
                          }`}
                        >
                          {lockSource === 'AUTO_CYCLE'
                            ? `🔄 自動跟上輪 ${lockMode} 盤 ×`
                            : lockSource === 'LEAGUE_LOCK'
                            ? `🔒 探路鎖 ${lockMode} 盤 ×`
                            : `🔒 試算 ${lockMode} 盤 ×`}
                        </button>
                      )}
                      <span
                        className={`px-2.5 py-1 rounded-xl text-xs font-black border ${
                          effRec === 'HOME'
                            ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50'
                            : effRec === 'AWAY'
                            ? 'bg-sky-500/20 text-sky-300 border-sky-500/50'
                            : 'bg-slate-800 text-slate-300 border-slate-700'
                        }`}
                      >
                        {effRecLabel}{' '}
                        {hasTierPick ? '' : `(${effWin}%)`}
                      </span>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Historical League Cycle & Actual A/B Trail Strip */}
                  {cs?.last_match ? (
                    <LeagueTrailStrip
                      cs={cs}
                      league={m.league}
                      activeLockMode={lockMode}
                      onQuickLockCode={(c) =>
                        setAskCodeLocks((prev) => ({ ...prev, [idx]: c }))
                      }
                    />
                  ) : autoCycleMode ? (
                    <div className="px-3 py-1.5 rounded-xl bg-sky-500/8 border border-sky-500/25 text-[11px] text-sky-200/90">
                      🆕 資料庫未見過「<strong>{m.league}</strong>」：完場去「待補錄」一撳主/客勝，系統即自動界定佢呢期開 A 定 B 盤！
                    </div>
                  ) : null}

                  {/* 2. Single Clean Win Probability Boxes */}
                  <div className="grid grid-cols-2 gap-2.5">
                    <div
                      className={`p-3 rounded-xl border ${
                        effRec === 'HOME'
                          ? 'bg-emerald-500/12 border-emerald-500/50'
                          : 'bg-[#0a0e17] border-slate-800'
                      }`}
                    >
                      <div className="text-[11px] text-slate-400 truncate">主：{m.home_team}</div>
                      <div className="num text-base font-black text-slate-100 mt-0.5">
                        [{m.home_line}] @{m.home_odds.toFixed(2)}
                      </div>
                      <div className="num text-sm font-black text-emerald-400 mt-1">
                        {isUnifiedView ? '綜合勝率 ' : lockMode !== 'AUTO' ? `${lockMode}盤試算 ` : '盤口勝率 '}
                        {effHome}%
                      </div>
                    </div>
                    <div
                      className={`p-3 rounded-xl border ${
                        effRec === 'AWAY'
                          ? 'bg-sky-500/12 border-sky-500/50'
                          : 'bg-[#0a0e17] border-slate-800'
                      }`}
                    >
                      <div className="text-[11px] text-slate-400 truncate">客：{m.away_team}</div>
                      <div className="num text-base font-black text-slate-100 mt-0.5">
                        [{m.away_line}] @{m.away_odds.toFixed(2)}
                      </div>
                      <div className="num text-sm font-black text-sky-400 mt-1">
                        {isUnifiedView ? '綜合勝率 ' : lockMode !== 'AUTO' ? `${lockMode}盤試算 ` : '盤口勝率 '}
                        {effAway}%
                      </div>
                    </div>
                  </div>

                  {/* Probability Split Bar */}
                  <div className="h-2 rounded-full bg-slate-800 overflow-hidden flex">
                    <div
                      className="h-full bg-[#00d084] transition-all"
                      style={{ width: `${effHome}%` }}
                    />
                    <div
                      className="h-full bg-sky-400 transition-all"
                      style={{ width: `${effAway}%` }}
                    />
                  </div>

                  {/* Unified Mode: Single Clean Muted Reference Line (no 4 fighting banners!) */}
                  {isUnifiedView ? (
                    <div className="space-y-1.5">
                      {uSig.filterReason && (
                        <div className="px-3 py-1.5 rounded-xl bg-amber-500/10 border border-amber-400/35 text-[11px] text-amber-200 font-semibold num">
                          ⏸️ {uSig.filterReason}
                        </div>
                      )}
                      {aiV && (
                        <div className="px-3 py-1.5 rounded-xl bg-[#0a0e17] border border-slate-800/80 text-[10.5px] text-slate-400 num flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
                          <span>
                            底層參考：AI {aiV.recommendation === 'HOME' ? `主 ${aiV.home_prob_pct}%` : aiV.recommendation === 'AWAY' ? `客 ${aiV.away_prob_pct}%` : `觀望 ${aiV.win_prob_pct}%`}
                            {' · '}新 {sdRec === 'HOME' ? '主' : sdRec === 'AWAY' ? '客' : '觀望'}
                            {' · '}舊 {legRec === 'HOME' ? '主' : legRec === 'AWAY' ? '客' : '觀望'}
                          </span>
                          <span className="text-slate-500">
                            HMM A盤 {aiV.hmm_prob_a_pct}% / B盤 {aiV.hmm_prob_b_pct}%
                          </span>
                        </div>
                      )}
                    </div>
                  ) : (
                    <>
                  {/* Step 2 Two-Tier Priority Banner (① 優先同盤成功 → ② 次選異盤唔過) when locked to A/B */}
                  {lockMode !== 'AUTO' && activeTier && activeTier.tier !== 'NONE' && (
                    <div
                      className={`px-3 py-2 rounded-xl border text-[11px] font-semibold leading-relaxed ${
                        activeTier.tier === 'P1'
                          ? 'bg-emerald-500/12 border-emerald-500/40 text-emerald-200'
                          : activeTier.tier === 'P2'
                          ? 'bg-sky-500/12 border-sky-500/40 text-sky-200'
                          : 'bg-amber-500/12 border-amber-500/40 text-amber-200'
                      }`}
                    >
                      <span className="font-black mr-1.5">
                        {activeTier.tier_label} → {activeTier.side_label}
                      </span>
                      {activeTier.reason && (
                        <span className="opacity-85 num">（{activeTier.reason}）</span>
                      )}
                    </div>
                  )}

                  {/* AI Self-Learning HMM + 3-Way Trifecta Signal Strip */}
                  {aiV && (
                    <div
                      className={`px-3 py-2 rounded-xl border text-[11px] flex flex-wrap items-center justify-between gap-2 num ${
                        aiV.is_trifecta
                          ? 'bg-gradient-to-r from-orange-500/15 via-amber-500/12 to-emerald-500/15 border-orange-400/60 text-orange-100'
                          : aiV.ai_blocked_pair
                          ? 'bg-rose-500/10 border-rose-400/45 text-rose-200'
                          : aiV.recommendation !== 'NEUTRAL'
                          ? 'bg-fuchsia-500/12 border-fuchsia-400/45 text-fuchsia-100'
                          : 'bg-[#0a0e17] border-slate-800 text-slate-300'
                      }`}
                    >
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="font-black">
                          {aiV.is_trifecta
                            ? `🔥 三合一鐵膽（新＋舊＋AI 一致買${aiV.trifecta_side === 'HOME' ? '主' : '客'}）`
                            : aiV.ai_blocked_pair
                            ? `🛡️ AI擋雷：新+舊雖一致，但 HMM 僅 ${aiV.win_prob_pct}%（未達 60%）`
                            : `🧠 AI自學習 HMM：${
                                aiV.recommendation === 'HOME'
                                  ? `買主 ${aiV.home_prob_pct}%`
                                  : aiV.recommendation === 'AWAY'
                                  ? `買客 ${aiV.away_prob_pct}%`
                                  : `觀望 (${aiV.win_prob_pct}%)`
                              }`}
                        </span>
                        <span className="text-[10.5px] opacity-85">
                          · HMM 估 A盤 {aiV.hmm_prob_a_pct}% / B盤 {aiV.hmm_prob_b_pct}% · 自學權重 新{aiV.w_strict_pct}%/舊{aiV.w_legacy_pct}%
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => toggleOddsViewMode('unified')}
                        className="text-[10.5px] underline opacity-85 hover:opacity-100 cursor-pointer shrink-0 font-bold"
                      >
                        返去統一訊號 →
                      </button>
                    </div>
                  )}

                  {/* Dual-View Cross-Check Strip (New Strict Home/Away vs Old Legacy Mirror) */}
                  {crossNote && (
                    <div
                      className={`px-3 py-1.5 rounded-xl border text-[11px] font-bold flex flex-wrap items-center justify-between gap-2 ${
                        crossNote.tone === 'emerald'
                          ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-200'
                          : crossNote.tone === 'amber'
                          ? 'bg-amber-500/10 border-amber-500/35 text-amber-200'
                          : crossNote.tone === 'rose'
                          ? 'bg-rose-500/10 border-rose-500/35 text-rose-200'
                          : 'bg-sky-500/10 border-sky-500/35 text-sky-200'
                      }`}
                    >
                      <span>{crossNote.text}</span>
                      <button
                        type="button"
                        onClick={() => toggleOddsViewMode(isStrict ? 'legacy' : 'strict_dir')}
                        className="text-[10.5px] underline opacity-85 hover:opacity-100 cursor-pointer shrink-0"
                      >
                        切換睇{isStrict ? '舊睇法' : '新睇法'} →
                      </button>
                    </div>
                  )}

                  {/* Opposite-Code Flip Note, Pair-First Conflict/No-Pair Guard OR Universal Safety Guard (only when locked to A/B!) */}
                  {lockMode !== 'AUTO' && lockedCond?.flip_note && (
                    <div className="px-3 py-2 rounded-xl bg-amber-500/12 border border-amber-500/35 text-[11px] text-amber-200 font-semibold leading-relaxed">
                      {lockedCond.flip_note}
                    </div>
                  )}
                  {lockMode !== 'AUTO' && lockedCond?.ab_guard_note && (
                    <div
                      className={`px-3 py-2 rounded-xl border text-[11px] font-semibold leading-relaxed ${
                        lockedCond.single_side_conflict
                          ? 'bg-amber-500/10 border-amber-500/35 text-amber-200'
                          : 'bg-slate-800/80 border-slate-700 text-slate-300'
                      }`}
                    >
                      {lockedCond.ab_guard_note}
                    </div>
                  )}
                  {lockMode !== 'AUTO' && activePairNature === 'UNIVERSAL' && (
                    <div className="px-3 py-2 rounded-xl bg-emerald-500/12 border border-emerald-500/35 text-[11px] text-emerald-200 font-semibold">
                      ★ 黃金通殺盤：此組 A / B 兩盤皆過同一邊，已自動維持正買方向（切勿反買）
                    </div>
                  )}

                  {/* Silent Dual-Core League×Polarity Alert (ONLY renders when triggered & not already locked!) */}
                  {!isStrict && lockMode === 'AUTO' && m.league_polarity_signal?.triggered && m.league_polarity_signal.summary && (
                    <div className="px-3 py-2 rounded-xl bg-sky-500/10 border border-sky-500/35 text-[11px] text-sky-200 flex items-center justify-between gap-2">
                      <span className="font-bold">⚡ 聯賽×極性共振：{m.league_polarity_signal.summary}</span>
                    </div>
                  )}
                    </>
                  )}

                  {/* Expandable Raw Data Evidence Supporting This % */}
                  <RawEvidenceDrawer
                    evidence={activeRawEvidence}
                    homeLine={m.home_line}
                    homeOdds={m.home_odds}
                    awayLine={m.away_line}
                    awayOdds={m.away_odds}
                    onCodeUpdated={handleRefreshAfterRawCodeEdit}
                  />

                  {/* Quiet Optional A/B Drawer (Zero clutter unless explicitly expanded) */}
                  <div className="pt-0.5">
                    <button
                      type="button"
                      onClick={() =>
                        setOpenAbDrawer((prev) => ({ ...prev, [idx]: !prev[idx] }))
                      }
                      className="w-full px-1 py-1 flex items-center justify-between text-left text-[11px] text-slate-500 hover:text-slate-300 cursor-pointer touch-manipulation transition"
                    >
                      <span>進階：手動 A / B 試算與上輪盤口</span>
                      <span className="font-semibold">
                        {abOpen ? '收起 ▲' : '展開 ▾'}
                      </span>
                    </button>

                    {abOpen && (
                      <div className="mt-2 p-3 bg-[#0a0e17] rounded-xl border border-slate-800/80 space-y-3">
                        {/* Mode Switcher */}
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                          <span className="text-slate-400">
                            預設只睇上方「直球盤口勝率」；想套用 A/B 試算可手動切換：
                          </span>
                          <div className="inline-flex items-center gap-1 bg-[#121826] p-0.5 rounded-lg border border-slate-800 text-[11px] font-black">
                            <button
                              type="button"
                              onClick={() => setAskCodeLocks((prev) => ({ ...prev, [idx]: 'AUTO' }))}
                              className={`px-2 py-1 rounded-md cursor-pointer touch-manipulation transition ${
                                lockMode === 'AUTO'
                                  ? 'bg-emerald-500/25 text-emerald-300 border border-emerald-500/50'
                                  : 'text-slate-400 hover:text-slate-200'
                              }`}
                            >
                              直球盤口
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setAskCodeLocks((prev) => ({
                                  ...prev,
                                  [idx]: prev[idx] === 'A' ? 'AUTO' : 'A',
                                }))
                              }
                              className={`px-2.5 py-1 rounded-md cursor-pointer touch-manipulation transition ${
                                lockMode === 'A'
                                  ? 'bg-amber-500/30 text-amber-200 border border-amber-400/70'
                                  : 'text-amber-300/75 hover:text-amber-200'
                              }`}
                            >
                              🔒 試算 A 盤
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setAskCodeLocks((prev) => ({
                                  ...prev,
                                  [idx]: prev[idx] === 'B' ? 'AUTO' : 'B',
                                }))
                              }
                              className={`px-2.5 py-1 rounded-md cursor-pointer touch-manipulation transition ${
                                lockMode === 'B'
                                  ? 'bg-violet-500/30 text-violet-200 border border-violet-400/70'
                                  : 'text-violet-300/75 hover:text-violet-200'
                              }`}
                            >
                              🔒 試算 B 盤
                            </button>
                          </div>
                        </div>

                        {m.odds_polarity?.summary && (
                          <div className="text-[11px] text-amber-200/90 bg-amber-500/10 border border-amber-500/25 rounded-lg px-2.5 py-1.5 num">
                            ⚡ 盤口極性：{m.odds_polarity.summary}
                          </div>
                        )}

                        {/* A vs B Conditional Cards */}
                        <div className="grid grid-cols-2 gap-2">
                          {(['A', 'B'] as const).map((codeTag) => {
                            const z = activeAbCondMap?.[codeTag];
                            if (!z) return null;
                            const isLocked = lockMode === codeTag;
                            const isHome = z.recommendation === 'HOME';
                            const isAway = z.recommendation === 'AWAY';
                            return (
                              <button
                                key={codeTag}
                                type="button"
                                onClick={() =>
                                  setAskCodeLocks((prev) => ({
                                    ...prev,
                                    [idx]: prev[idx] === codeTag ? 'AUTO' : codeTag,
                                  }))
                                }
                                className={`text-left p-2.5 rounded-xl border cursor-pointer touch-manipulation transition ${
                                  isLocked
                                    ? codeTag === 'A'
                                      ? 'bg-amber-500/22 border-amber-400 ring-2 ring-amber-400/60'
                                      : 'bg-violet-500/22 border-violet-400 ring-2 ring-violet-400/60'
                                    : 'bg-[#121826] border-slate-800 hover:border-slate-700'
                                }`}
                              >
                                <div className="flex items-center justify-between gap-1">
                                  <span className="text-[11px] font-black text-slate-100">
                                    {isLocked ? '🔒 ' : ''}若屬 {codeTag} 盤
                                  </span>
                                  <span
                                    className={`text-[11px] font-bold ${
                                      isHome
                                        ? 'text-emerald-300'
                                        : isAway
                                        ? 'text-sky-300'
                                        : 'text-slate-400'
                                    }`}
                                  >
                                    {z.rec_label}
                                  </span>
                                </div>
                                <div className="num text-[11px] text-slate-200 font-semibold mt-1">
                                  主 {z.home_prob_pct}% vs 客 {z.away_prob_pct}%
                                </div>
                                <div className="num text-[10px] text-slate-500 mt-0.5">
                                  精確配對 主{z.exact_pair_home}:客{z.exact_pair_away} · 同水位 主
                                  {z.exact_home_wins}:客{z.exact_away_wins}
                                </div>
                                {z.single_side_conflict && (
                                  <div className="text-[10px] text-amber-300/90 font-semibold mt-0.5">
                                    ⚠️ 已屏蔽單邊衝突
                                  </div>
                                )}
                              </button>
                            );
                          })}
                        </div>

                        {/* Previous Match Opening Odds Comparison */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {renderPrevMatchBox(`主隊「${m.home_team}」上輪原始盤`, m.home_prev_match)}
                          {renderPrevMatchBox(`客隊「${m.away_team}」上輪原始盤`, m.away_prev_match)}
                        </div>

                        {/* Independent A/B Signals */}
                        <div className="space-y-1 text-[11px] text-slate-400 pt-1 border-t border-slate-800/70">
                          <div className="font-bold text-amber-300/90">
                            近期潮汐參考（僅供參考：{m.ab_prediction.predicted_code} 盤傾向{' '}
                            {m.ab_prediction.confidence_pct}% · {m.ab_prediction.confidence_tier}）
                          </div>
                          {m.ab_prediction.signals.map((sg, i) => (
                            <div key={`ab_${i}`} className="text-slate-300/90 leading-relaxed">
                              ◆ {sg}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
                );
              })}
            </div>
            );
          })()}
        </div>
      )}

      {/* ================= MODE 2: PENDING RESULTS SETTLE QUEUE (LIVE SUGGESTIONS + SCOUT LOCK SYNC!) ================= */}
      {mode === 'pending' && (() => {
        const toSortKey = (r: { match_date?: string | null; kickoff_time?: string | null }) => {
          const d = r.match_date || '9999-99-99';
          const rawT = (r.kickoff_time || '').trim();
          const m = rawT.match(/^(\d{1,2}):(\d{2})$/);
          const t = m ? `${m[1].padStart(2, '0')}:${m[2]}` : '99:99';
          return `${d} ${t}`;
        };
        const allPending = [...(data?.pending_records || [])].sort((a, b) => {
          const cmp = toSortKey(a).localeCompare(toSortKey(b));
          if (cmp !== 0) return pendingSortOrder === 'asc' ? cmp : -cmp;
          return pendingSortOrder === 'asc' ? a.id - b.id : b.id - a.id;
        });
        const pendingLeagueCountMap: Record<string, number> = {};
        for (const r of allPending) {
          const lg = (r.league || '未分類').trim();
          pendingLeagueCountMap[lg] = (pendingLeagueCountMap[lg] || 0) + 1;
        }
        const pendingLeagueOptions = Object.entries(pendingLeagueCountMap).sort(
          (a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-Hant')
        );
        const effectivePendingLeague =
          pendingLeagueFilter !== 'ALL' && pendingLeagueCountMap[pendingLeagueFilter]
            ? pendingLeagueFilter
            : 'ALL';
        const leagueScopedPending =
          effectivePendingLeague === 'ALL'
            ? allPending
            : allPending.filter((r) => (r.league || '未分類').trim() === effectivePendingLeague);
        const isUnifiedPending = oddsViewMode === 'unified';
        const getPendingUnified = (r: (typeof leagueScopedPending)[number]) => {
          const aiV = r.suggestion?.ai_hmm_view;
          return computeUnifiedSignal({
            aiSide: aiV?.recommendation,
            aiProb: aiV?.win_prob_pct,
            isTrifecta: aiV?.is_trifecta,
            homeOdds: r.home_odds,
            awayOdds: r.away_odds,
            homeLine: r.home_line,
            awayLine: r.away_line,
            excludeAwayFav,
          });
        };
        const triPending = leagueScopedPending.filter((r) =>
          isUnifiedPending ? getPendingUnified(r).tier === 'S' : !!r.suggestion?.ai_hmm_view?.is_trifecta
        );
        const aTierPending = leagueScopedPending.filter((r) =>
          isUnifiedPending ? getPendingUnified(r).tier === 'A' : false
        );
        const recPending = leagueScopedPending.filter((r) => {
          const s = r.suggestion;
          if (!s) return false;
          if (isUnifiedPending) {
            const u = getPendingUnified(r);
            return u.tier === 'S' || u.tier === 'A';
          }
          const isStrict = oddsViewMode === 'strict_dir' && !!s.strict_dir_view;
          const sd = s.strict_dir_view;
          const lgLk = leagueCodeLocks[r.league];
          const effCode = lgLk || (autoCycleMode ? s.league_cycle_state?.current_code : undefined);
          const lt = effCode ? (isStrict ? sd?.loop_tiers?.[effCode] : s.loop_tiers?.[effCode]) : null;
          if (lt && lt.tier !== 'NONE' && (lt.side === 'HOME' || lt.side === 'AWAY')) return true;
          if (isStrict) {
            if (effCode) return false;
            return sd?.recommendation === 'HOME' || sd?.recommendation === 'AWAY';
          }
          const cond = effCode && s.ab_conditional ? s.ab_conditional[effCode] : null;
          const effR = cond ? cond.recommendation : s.recommendation;
          return effR === 'HOME' || effR === 'AWAY' || s.league_polarity_signal?.triggered;
        });
        const visiblePending =
          pendingFilter === 'trifecta'
            ? triPending
            : pendingFilter === 'a_tier'
            ? aTierPending
            : pendingFilter === 'recommended'
            ? recPending
            : leagueScopedPending;

        return (
        <div className="bg-[#121826] border border-slate-800 rounded-2xl p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-black text-slate-100 inline-flex items-center gap-2">
                <Clock className="w-5 h-5 text-amber-400" /> 待補錄 ({pendingCount})
                {pendingCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setMode('parlay5')}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/50 text-emerald-200 text-[11px] font-black cursor-pointer touch-manipulation"
                  >
                    <Target className="w-3.5 h-3.5" /> 單場／5關精選 →
                  </button>
                )}
                {effectivePendingLeague !== 'ALL' && (
                  <span className="px-2 py-0.5 rounded-lg bg-amber-500/20 border border-amber-400/50 text-amber-200 text-xs font-bold num">
                    {effectivePendingLeague} · {leagueScopedPending.length}場
                  </span>
                )}
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                {isUnifiedPending
                  ? '✨ 統一訊號：🔥 S 級（1注）· ⭐ A 級（半注）· ⏸️ 觀望（自動過濾 >2.00）· 完場一撳主/客勝即自動入庫重訓'
                  : oddsViewMode === 'strict_dir'
                  ? '舊版對照·新睇法（主客分家 0.00）· 完場直接撳「主/客勝出」自動判盤'
                  : autoCycleMode
                  ? '舊版對照·舊睇法（主客鏡像 · 聯賽循環）· 完場直接撳「主/客勝出」自動判盤'
                  : '舊版對照·舊睇法（純直球盤口）'}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {!isUnifiedPending && (
                <button
                  type="button"
                  onClick={() => toggleOddsViewMode('unified')}
                  className="px-2.5 py-1.5 rounded-xl bg-emerald-500/25 border border-emerald-400/60 text-emerald-100 text-[11px] font-black cursor-pointer touch-manipulation"
                >
                  ✨ 返去統一訊號
                </button>
              )}
              {isUnifiedPending && (
                <button
                  type="button"
                  onClick={() => setExcludeAwayFav((v) => !v)}
                  title="開啟後自動將「客隊讓球（客 -）」視為觀望"
                  className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-black cursor-pointer touch-manipulation transition ${
                    excludeAwayFav
                      ? 'bg-amber-500/25 border-amber-400/65 text-amber-100'
                      : 'bg-[#0a0e17] border-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  🛡️ 擋客讓 {excludeAwayFav ? 'ON' : 'OFF'}
                </button>
              )}
              {allPending.length > 0 && (
                <div className="inline-flex flex-wrap items-center gap-1 bg-[#0a0e17] p-1 rounded-xl border border-slate-800 text-[11px] font-bold">
                  <button
                    type="button"
                    onClick={() => setPendingFilter('all')}
                    className={`px-2.5 py-1 rounded-lg cursor-pointer touch-manipulation transition ${
                      pendingFilter === 'all'
                        ? 'bg-slate-800 text-slate-100'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    全部 ({leagueScopedPending.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setPendingFilter('recommended')}
                    className={`px-2.5 py-1 rounded-lg cursor-pointer touch-manipulation transition ${
                      pendingFilter === 'recommended'
                        ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {isUnifiedPending ? `🔥+⭐ 有建議 (${recPending.length})` : `★ 只睇有建議 (${recPending.length})`}
                  </button>
                  <button
                    type="button"
                    onClick={() => setPendingFilter('trifecta')}
                    className={`px-2.5 py-1 rounded-lg cursor-pointer touch-manipulation transition ${
                      pendingFilter === 'trifecta'
                        ? 'bg-orange-500/25 text-orange-200 border border-orange-400/55'
                        : 'text-orange-300/80 hover:text-orange-200'
                    }`}
                  >
                    {isUnifiedPending ? `🔥 S 級 (${triPending.length})` : `🔥 三合一 (${triPending.length})`}
                  </button>
                  {isUnifiedPending && (
                    <button
                      type="button"
                      onClick={() => setPendingFilter('a_tier')}
                      className={`px-2.5 py-1 rounded-lg cursor-pointer touch-manipulation transition ${
                        pendingFilter === 'a_tier'
                          ? 'bg-fuchsia-500/25 text-fuchsia-200 border border-fuchsia-400/55'
                          : 'text-fuchsia-300/80 hover:text-fuchsia-200'
                      }`}
                    >
                      ⭐ A 級 ({aTierPending.length})
                    </button>
                  )}
                </div>
              )}
              {pendingLeagueOptions.length > 1 && (
                <div className="inline-flex items-center gap-1.5 bg-[#0a0e17] px-2.5 py-1.5 rounded-xl border border-slate-700 text-[11px]">
                  <Filter className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <select
                    value={effectivePendingLeague}
                    onChange={(e) => setPendingLeagueFilter(e.target.value)}
                    aria-label="篩選待補錄聯賽"
                    className="bg-transparent text-slate-100 font-bold outline-none cursor-pointer max-w-[175px]"
                  >
                    <option value="ALL" className="bg-[#0a0e17]">
                      全部聯賽 ({allPending.length}場)
                    </option>
                    {pendingLeagueOptions.map(([lg, cnt]) => (
                      <option key={lg} value={lg} className="bg-[#0a0e17]">
                        {lg} ({cnt}場)
                      </option>
                    ))}
                  </select>
                  {effectivePendingLeague !== 'ALL' && (
                    <button
                      type="button"
                      onClick={() => setPendingLeagueFilter('ALL')}
                      title="清除聯賽篩選"
                      className="text-slate-400 hover:text-white font-black px-0.5 cursor-pointer"
                    >
                      ×
                    </button>
                  )}
                </div>
              )}
              {allPending.length > 1 && (
                <button
                  type="button"
                  onClick={() => setPendingSortOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'))}
                  title="切換比賽時間排序（由近到遠 / 由遠到近）"
                  className="px-2.5 py-1.5 rounded-xl bg-[#0a0e17] hover:bg-slate-800 border border-slate-700 text-sky-300 text-[11px] font-black cursor-pointer touch-manipulation transition"
                >
                  {pendingSortOrder === 'asc' ? '⏱️ 時間：近 → 遠' : '⏱️ 時間：遠 → 近'}
                </button>
              )}
            </div>
          </div>

          {/* Mobile-friendly 1-tap quick league filter pills */}
          {pendingLeagueOptions.length > 1 && (
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
              <button
                type="button"
                onClick={() => setPendingLeagueFilter('ALL')}
                className={`px-2.5 py-1 rounded-xl text-[11px] font-black border whitespace-nowrap shrink-0 cursor-pointer touch-manipulation transition ${
                  effectivePendingLeague === 'ALL'
                    ? 'bg-amber-500/20 text-amber-200 border-amber-400/55'
                    : 'bg-[#0a0e17] text-slate-400 border-slate-800 hover:text-slate-200'
                }`}
              >
                全部聯賽 ({allPending.length})
              </button>
              {pendingLeagueOptions.map(([lg, cnt]) => {
                const active = effectivePendingLeague === lg;
                return (
                  <button
                    key={lg}
                    type="button"
                    onClick={() => setPendingLeagueFilter(active ? 'ALL' : lg)}
                    className={`px-2.5 py-1 rounded-xl text-[11px] font-bold border whitespace-nowrap shrink-0 cursor-pointer touch-manipulation transition ${
                      active
                        ? 'bg-amber-500/25 text-amber-200 border-amber-400/60'
                        : 'bg-[#0a0e17] text-slate-300 border-slate-800 hover:border-slate-700'
                    }`}
                  >
                    {lg} <span className="num opacity-75">({cnt})</span>
                  </button>
                );
              })}
            </div>
          )}

          {cycleFeedback && (
            <div
              className={`px-3.5 py-2.5 rounded-xl border text-xs font-bold flex items-center justify-between gap-2 ${
                cycleFeedback.cycle_status === 'SWITCHED'
                  ? 'bg-amber-500/15 border-amber-400/55 text-amber-100'
                  : cycleFeedback.cycle_status === 'STAY'
                  ? 'bg-emerald-500/15 border-emerald-400/50 text-emerald-100'
                  : 'bg-slate-800/80 border-slate-700 text-slate-200'
              }`}
            >
              <span className="leading-relaxed">{cycleFeedback.message}</span>
              <button
                type="button"
                onClick={() => setCycleFeedback(null)}
                className="shrink-0 px-2 py-0.5 rounded-lg bg-slate-900/60 text-slate-300 hover:text-white text-[11px] cursor-pointer"
              >
                ×
              </button>
            </div>
          )}

          {Object.keys(leagueCodeLocks).length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 px-3 py-2 rounded-xl bg-[#0a0e17] border border-amber-500/35 text-xs">
              <span className="text-[11px] text-amber-200 font-bold">早場探路已同步鎖定：</span>
              {Object.entries(leagueCodeLocks).map(([lg, cd]) => (
                <button
                  key={lg}
                  type="button"
                  onClick={() => handleLockLeagueCode(lg, null)}
                  title="撳一下解除鎖定"
                  className={`px-2 py-0.5 rounded-lg text-[11px] font-black border cursor-pointer touch-manipulation ${
                    cd === 'A'
                      ? 'bg-amber-500/25 text-amber-200 border-amber-400/60'
                      : 'bg-violet-500/25 text-violet-200 border-violet-400/60'
                  }`}
                >
                  🔒 {lg} → 只睇 {cd} 盤 ×
                </button>
              ))}
            </div>
          )}

          {!data || visiblePending.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500 bg-[#0a0e17] border border-slate-800 rounded-xl">
              {allPending.length === 0
                ? '目前冇待補錄賽事。喺「問圖分析」上傳截圖後，場次會自動出現喺呢度，即時睇建議兼完場記數。'
                : '暫時未有達建議門檻嘅待補場次，可切返「全部」睇所有場次。'}
            </div>
          ) : (
            <div className="space-y-3">
              {visiblePending.map((r) => {
                const codeVal = pendingCode[r.id] || '';
                const sug = r.suggestion;
                const isStrict = oddsViewMode === 'strict_dir' && !!sug?.strict_dir_view;
                const sd = sug?.strict_dir_view;
                const aiV = sug?.ai_hmm_view;
                const uSig = getPendingUnified(r);
                const cs = sug?.league_cycle_state;
                const lgLk = leagueCodeLocks[r.league];
                const effCode = lgLk || (autoCycleMode ? cs?.current_code : undefined);
                const cond = effCode ? (isStrict ? sd?.ab_conditional?.[effCode] : sug?.ab_conditional?.[effCode]) : null;
                const activeTier = effCode ? (isStrict ? sd?.loop_tiers?.[effCode] : sug?.loop_tiers?.[effCode]) : null;
                const hasTierPick = !!(
                  !isUnifiedPending &&
                  activeTier &&
                  activeTier.tier !== 'NONE' &&
                  (activeTier.side === 'HOME' || activeTier.side === 'AWAY')
                );
                const effHome = isUnifiedPending
                  ? aiV?.home_prob_pct ?? sug?.home_prob_pct
                  : cond
                  ? cond.home_prob_pct
                  : isStrict
                  ? sd?.home_prob_pct
                  : sug?.home_prob_pct;
                const effAway = isUnifiedPending
                  ? aiV?.away_prob_pct ?? sug?.away_prob_pct
                  : cond
                  ? cond.away_prob_pct
                  : isStrict
                  ? sd?.away_prob_pct
                  : sug?.away_prob_pct;
                const effWin = isUnifiedPending
                  ? uSig.prob
                  : cond
                  ? Math.max(cond.home_prob_pct, cond.away_prob_pct)
                  : isStrict
                  ? sd?.win_prob_pct
                  : sug?.win_prob_pct;
                const effRec = isUnifiedPending
                  ? uSig.side
                  : hasTierPick
                  ? activeTier!.side!
                  : cond
                  ? cond.recommendation
                  : isStrict
                  ? sd?.recommendation
                  : sug?.recommendation;
                const legTier = effCode ? sug?.loop_tiers?.[effCode] : null;
                const legCond = effCode ? sug?.ab_conditional?.[effCode] : null;
                const legRec =
                  legTier && legTier.tier !== 'NONE' && (legTier.side === 'HOME' || legTier.side === 'AWAY')
                    ? legTier.side
                    : legCond
                    ? legCond.recommendation
                    : sug?.recommendation || 'NEUTRAL';
                const sdTier = effCode ? sd?.loop_tiers?.[effCode] : null;
                const sdRec =
                  sdTier && sdTier.tier !== 'NONE' && (sdTier.side === 'HOME' || sdTier.side === 'AWAY')
                    ? sdTier.side
                    : effCode
                    ? 'NEUTRAL'
                    : sd?.recommendation || 'NEUTRAL';
                const activeRawEv = isStrict || isUnifiedPending ? sd?.raw_evidence || sug?.raw_evidence : sug?.raw_evidence;
                const isHomeRec = effRec === 'HOME';
                const isAwayRec = effRec === 'AWAY';

                return (
                  <div
                    key={r.id}
                    className={`bg-[#0a0e17] border rounded-xl p-3.5 space-y-3 ${
                      isUnifiedPending
                        ? uSig.tier === 'S'
                          ? 'border-orange-400/70 ring-1 ring-orange-400/25'
                          : uSig.tier === 'A'
                          ? 'border-fuchsia-400/50'
                          : 'border-slate-800'
                        : aiV?.is_trifecta
                        ? 'border-orange-400/70 ring-1 ring-orange-400/25'
                        : effCode
                        ? effCode === 'A'
                          ? 'border-amber-400/45'
                          : 'border-violet-400/45'
                        : sug?.is_super_golden || sug?.is_same_dir_golden
                        ? 'border-amber-400/50'
                        : sug?.is_golden_pair
                        ? 'border-amber-500/35'
                        : 'border-slate-800'
                    }`}
                  >
                    {/* Header + Live System Suggestion Badge */}
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                          <span className="font-semibold text-slate-300">{r.league}</span>
                          {!isUnifiedPending && cs && !effCode && (
                            <button
                              type="button"
                              onClick={() => handleLockLeagueCode(r.league, cs.current_code)}
                              title="撳一下鎖定呢個聯賽按最新循環盤口篩選"
                              className={`px-1.5 py-0.5 rounded text-[10px] font-black border cursor-pointer touch-manipulation ${
                                cs.current_code === 'A'
                                  ? 'bg-amber-500/12 text-amber-300 border-amber-500/35 hover:bg-amber-500/25'
                                  : 'bg-violet-500/12 text-violet-300 border-violet-500/35 hover:bg-violet-500/25'
                              }`}
                            >
                              目前 {cs.current_code} 盤
                              {cs.just_switched ? ' 🔄剛轉' : ''} · 鎖定
                            </button>
                          )}
                          <span className="num">
                            · {r.match_date} {r.kickoff_time || ''}
                          </span>
                        </div>
                        <div className="text-sm font-black text-slate-100 mt-0.5">
                          {r.home_team} <span className="text-slate-500 font-normal text-xs">vs</span> {r.away_team}
                        </div>
                        {cs?.last_match ? (
                          <LeagueTrailStrip
                            cs={cs}
                            league={r.league}
                            compact
                            activeLockMode={effCode || 'AUTO'}
                            onQuickLockCode={(c) =>
                              setLeagueCodeLocks((prev) => ({ ...prev, [r.league]: c }))
                            }
                          />
                        ) : autoCycleMode ? (
                          <div className="text-[10.5px] text-sky-300/85 mt-0.5">
                            🆕 新聯賽：完場一撳主/客勝即自動界定 A/B 盤
                          </div>
                        ) : null}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {isUnifiedPending ? (
                          <>
                            <span
                              className={`px-2 py-0.5 rounded-lg text-[10.5px] font-black border ${
                                uSig.tier === 'S'
                                  ? 'bg-gradient-to-r from-orange-500/30 via-amber-500/25 to-emerald-500/25 text-orange-100 border-orange-400/70'
                                  : uSig.tier === 'A'
                                  ? 'bg-fuchsia-500/20 text-fuchsia-100 border-fuchsia-400/55'
                                  : 'bg-slate-800/90 text-slate-400 border-slate-700'
                              }`}
                            >
                              {uSig.fullBadge}
                            </span>
                            {uSig.isAwayFavWarn && (
                              <span className="px-2 py-0.5 rounded-lg bg-amber-500/20 text-amber-200 border border-amber-400/55 text-[10px] font-black">
                                ⚠️ 客讓慎買
                              </span>
                            )}
                            {uSig.side !== 'NEUTRAL' && (
                              <span
                                className={`px-2.5 py-0.5 rounded-lg text-xs font-black num border ${
                                  uSig.side === 'HOME'
                                    ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50'
                                    : 'bg-sky-500/20 text-sky-300 border-sky-500/50'
                                }`}
                              >
                                買{uSig.side === 'HOME' ? '主' : '客'} @{uSig.odds?.toFixed(2)} ({uSig.prob}%)
                              </span>
                            )}
                          </>
                        ) : (
                          <>
                        {aiV?.is_trifecta && (
                          <span className="px-2 py-0.5 rounded-lg bg-gradient-to-r from-orange-500/30 via-amber-500/25 to-emerald-500/25 text-orange-100 border border-orange-400/70 text-[10px] font-black">
                            🔥 三合一鐵膽
                          </span>
                        )}
                        {effCode ? (
                          <span
                            className={`px-2 py-0.5 rounded-lg text-[10px] font-black border ${
                              effCode === 'A'
                                ? 'bg-amber-500/20 text-amber-200 border-amber-400/55'
                                : 'bg-violet-500/20 text-violet-200 border-violet-400/55'
                            }`}
                          >
                            {lgLk ? `🔒 探路鎖 ${effCode} 盤` : `🔄 自動循環 ${effCode} 盤`}
                          </span>
                        ) : sug?.league_polarity_signal?.is_dual_core ? (
                          <span className="px-2 py-0.5 rounded-lg bg-emerald-400/25 text-emerald-200 border border-emerald-400/60 text-[10px] font-black">
                            💎 雙核共振
                          </span>
                        ) : sug?.is_super_golden ? (
                          <span className="px-2 py-0.5 rounded-lg bg-amber-400/25 text-amber-200 border border-amber-400/60 text-[10px] font-black">
                            ★★ 超級黃金
                          </span>
                        ) : sug?.is_golden_pair ? (
                          <span className="px-2 py-0.5 rounded-lg bg-amber-500/20 text-amber-300 border border-amber-500/45 text-[10px] font-black">
                            ★ 黃金配對
                          </span>
                        ) : sug?.league_polarity_signal?.triggered ? (
                          <span className="px-2 py-0.5 rounded-lg bg-sky-500/20 text-sky-300 border border-sky-400/50 text-[10px] font-black">
                            ⚡ 聯賽×極性
                          </span>
                        ) : null}

                        {isStrict && sdRec === 'NEUTRAL' && legRec !== 'NEUTRAL' && (
                          <span className="px-2 py-0.5 rounded-lg bg-amber-500/15 text-amber-300 border border-amber-500/40 text-[10px] font-bold">
                            🛡️ 已避鏡像（舊推{legRec === 'HOME' ? '主' : '客'}）
                          </span>
                        )}
                        {!isStrict && legRec !== 'NEUTRAL' && sdRec === legRec && (
                          <span className="px-2 py-0.5 rounded-lg bg-emerald-500/20 text-emerald-300 border border-emerald-400/50 text-[10px] font-black">
                            🎯 新睇法同向
                          </span>
                        )}
                        {!isStrict && legRec !== 'NEUTRAL' && sdRec === 'NEUTRAL' && (
                          <span className="px-2 py-0.5 rounded-lg bg-amber-500/15 text-amber-300 border border-amber-500/40 text-[10px] font-bold">
                            ⚠️ 僅鏡像（慎入串關）
                          </span>
                        )}

                        {sug && (
                          <span
                            className={`px-2.5 py-1 rounded-lg text-xs font-black num border ${
                              isHomeRec
                                ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50'
                                : isAwayRec
                                ? 'bg-sky-500/20 text-sky-300 border-sky-500/50'
                                : !isStrict && !lgLk && sug.league_polarity_signal?.triggered
                                ? 'bg-sky-500/15 text-sky-200 border-sky-400/45'
                                : 'bg-slate-800/90 text-slate-300 border-slate-700'
                            }`}
                          >
                            {isHomeRec
                              ? `買主 (${effHome}%)`
                              : isAwayRec
                              ? `買客 (${effAway}%)`
                              : !isStrict && !lgLk && sug.league_polarity_signal?.triggered
                              ? `⚡ 買${sug.league_polarity_signal.side === 'HOME' ? '主' : '客'}`
                              : cond
                              ? `${cond.rec_label} (${effWin}%)`
                              : sug.unique_match_count < 2
                              ? sug.rec_label
                              : `觀望 (${effWin}%)`}
                          </span>
                        )}
                          </>
                        )}

                        <button
                          type="button"
                          onClick={() => handleDeleteRaw(r.id)}
                          className="shrink-0 min-w-[34px] min-h-[34px] inline-flex items-center justify-center rounded-xl bg-slate-900/90 border border-slate-800 text-slate-400 hover:text-rose-400 hover:border-rose-500/40 active:scale-90 cursor-pointer touch-manipulation transition"
                          title="移除"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {isUnifiedPending ? (
                      <div className="space-y-1">
                        {uSig.filterReason && (
                          <div className="px-2.5 py-1 rounded-lg bg-amber-500/10 border border-amber-400/35 text-[10.5px] text-amber-200 font-semibold num">
                            ⏸️ {uSig.filterReason}
                          </div>
                        )}
                        {aiV && (
                          <div className="text-[10px] text-slate-500 num flex flex-wrap items-center justify-between gap-1">
                            <span>
                              底層參考：AI {aiV.recommendation === 'HOME' ? `主 ${aiV.home_prob_pct}%` : aiV.recommendation === 'AWAY' ? `客 ${aiV.away_prob_pct}%` : `觀望 ${aiV.win_prob_pct}%`}
                              {' · '}新 {sdRec === 'HOME' ? '主' : sdRec === 'AWAY' ? '客' : '觀望'}
                              {' · '}舊 {legRec === 'HOME' ? '主' : legRec === 'AWAY' ? '客' : '觀望'}
                            </span>
                            <span>
                              HMM A {aiV.hmm_prob_a_pct}% / B {aiV.hmm_prob_b_pct}%
                            </span>
                          </div>
                        )}
                      </div>
                    ) : (
                      <>
                    {aiV && (
                      <div
                        className={`px-2.5 py-1.5 rounded-lg border text-[11px] flex flex-wrap items-center justify-between gap-1.5 num ${
                          aiV.is_trifecta
                            ? 'bg-gradient-to-r from-orange-500/15 via-amber-500/12 to-emerald-500/15 border-orange-400/55 text-orange-100 font-bold'
                            : aiV.ai_blocked_pair
                            ? 'bg-rose-500/10 border-rose-400/40 text-rose-200 font-semibold'
                            : aiV.recommendation !== 'NEUTRAL'
                            ? 'bg-fuchsia-500/12 border-fuchsia-400/40 text-fuchsia-100 font-semibold'
                            : 'bg-[#121826] border-slate-800 text-slate-400'
                        }`}
                      >
                        <span>
                          {aiV.is_trifecta
                            ? `🔥 三合一鐵膽（新＋舊＋AI 一致買${aiV.trifecta_side === 'HOME' ? '主' : '客'} ${aiV.win_prob_pct}%）`
                            : aiV.ai_blocked_pair
                            ? `🛡️ AI擋雷：新+舊雖一致，HMM 僅 ${aiV.win_prob_pct}%`
                            : `🧠 AI自學習 HMM：${
                                aiV.recommendation === 'HOME'
                                  ? `買主 ${aiV.home_prob_pct}%`
                                  : aiV.recommendation === 'AWAY'
                                  ? `買客 ${aiV.away_prob_pct}%`
                                  : `觀望 (${aiV.win_prob_pct}%)`
                              }`}
                        </span>
                        <span className="text-[10px] opacity-80">
                          A {aiV.hmm_prob_a_pct}% / B {aiV.hmm_prob_b_pct}% · 新{aiV.w_strict_pct}%
                        </span>
                      </div>
                    )}
                    {effCode && activeTier && activeTier.tier !== 'NONE' && (
                      <div
                        className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold ${
                          activeTier.tier === 'P1'
                            ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-200'
                            : activeTier.tier === 'P2'
                            ? 'bg-sky-500/12 border-sky-500/35 text-sky-200'
                            : 'bg-amber-500/12 border-amber-500/35 text-amber-200'
                        }`}
                      >
                        <span className="font-black mr-1">
                          {activeTier.tier_label} → {activeTier.side_label}
                        </span>
                        {activeTier.reason && (
                          <span className="opacity-85 num">（{activeTier.reason}）</span>
                        )}
                      </div>
                    )}
                    {cond?.flip_note && (
                      <div className="px-2.5 py-1.5 rounded-lg bg-amber-500/12 border border-amber-500/35 text-[11px] text-amber-200 font-semibold">
                        {cond.flip_note}
                      </div>
                    )}
                    {cond?.ab_guard_note && (
                      <div
                        className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold ${
                          cond.single_side_conflict
                            ? 'bg-amber-500/10 border-amber-500/35 text-amber-200'
                            : 'bg-slate-800/80 border-slate-700 text-slate-300'
                        }`}
                      >
                        {cond.ab_guard_note}
                      </div>
                    )}
                    {effCode && sug?.pair_ab_nature === 'UNIVERSAL' && (
                      <div className="px-2.5 py-1.5 rounded-lg bg-emerald-500/12 border border-emerald-500/35 text-[11px] text-emerald-200 font-semibold">
                        ★ 黃金通殺盤：A / B 兩盤皆過同一邊（切勿反買）
                      </div>
                    )}
                    {!effCode && sug?.league_polarity_signal?.triggered && sug.league_polarity_signal.summary && (
                      <div className="px-2.5 py-1.5 rounded-lg bg-sky-500/10 border border-sky-500/30 text-[11px] text-sky-200 font-semibold">
                        ⚡ {sug.league_polarity_signal.summary}
                      </div>
                    )}
                      </>
                    )}

                    {/* Home vs Away Compact Odds & Win% Boxes */}
                    <div className="grid grid-cols-2 gap-2 text-xs">
                      <div
                        className={`p-2.5 rounded-xl border ${
                          isHomeRec
                            ? 'bg-emerald-500/12 border-emerald-500/50'
                            : 'bg-[#121826] border-slate-800'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-[11px] text-slate-300 font-bold truncate">主 {r.home_team}</span>
                          {effHome !== undefined && (
                            <span
                              className={`num text-[11px] font-black shrink-0 ${
                                isHomeRec ? 'text-emerald-300' : 'text-slate-400'
                              }`}
                            >
                              {effHome}%
                            </span>
                          )}
                        </div>
                        <div className="num text-slate-100 font-black mt-0.5">
                          [{r.home_line}] @{r.home_odds.toFixed(2)}
                        </div>
                      </div>

                      <div
                        className={`p-2.5 rounded-xl border ${
                          isAwayRec
                            ? 'bg-sky-500/12 border-sky-500/50'
                            : 'bg-[#121826] border-slate-800'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-[11px] text-slate-300 font-bold truncate">客 {r.away_team}</span>
                          {effAway !== undefined && (
                            <span
                              className={`num text-[11px] font-black shrink-0 ${
                                isAwayRec ? 'text-sky-300' : 'text-slate-400'
                              }`}
                            >
                              {effAway}%
                            </span>
                          )}
                        </div>
                        <div className="num text-slate-100 font-black mt-0.5">
                          [{r.away_line}] @{r.away_odds.toFixed(2)}
                        </div>
                      </div>
                    </div>

                    {/* Expandable Raw Data Supporting This Suggestion */}
                    {activeRawEv && (
                      <RawEvidenceDrawer
                        evidence={activeRawEv}
                        homeLine={r.home_line}
                        homeOdds={r.home_odds}
                        awayLine={r.away_line}
                        awayOdds={r.away_odds}
                        onCodeUpdated={loadMatrix}
                      />
                    )}

                    {/* 1-Tap Settle Controls (A/B neatly optional) */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-slate-800/80">
                      <div className="inline-flex items-center gap-1 text-xs">
                        {(['A', 'B'] as const).map((tag) => (
                          <button
                            key={tag}
                            type="button"
                            onClick={() =>
                              setPendingCode((p) => ({ ...p, [r.id]: p[r.id] === tag ? '' : tag }))
                            }
                            title={`可選手動覆蓋標記 ${tag}`}
                            className={`px-2 py-0.5 rounded-md text-[10px] font-bold border cursor-pointer touch-manipulation ${
                              codeVal === tag
                                ? tag === 'A'
                                  ? 'bg-amber-500/25 text-amber-200 border-amber-400/60'
                                  : 'bg-violet-500/25 text-violet-200 border-violet-400/60'
                                : 'bg-transparent text-slate-600 border-slate-800/80 hover:text-slate-400'
                            }`}
                          >
                            {tag}
                          </button>
                        ))}
                        <span className="text-[10px] text-slate-500 ml-1">
                          {codeVal ? `手動 ${codeVal} 盤` : '免標 · 自動判盤'}
                        </span>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleSettlePending(r.id, 'HOME_WIN')}
                          className="px-3.5 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/45 text-emerald-300 font-bold text-xs cursor-pointer touch-manipulation"
                        >
                          主勝出 ✓
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSettlePending(r.id, 'AWAY_WIN')}
                          className="px-3.5 py-1.5 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-500/45 text-sky-300 font-bold text-xs cursor-pointer touch-manipulation"
                        >
                          客勝出 ✓
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
        );
      })()}

      {/* ================= MODE 3: PATTERN MATRIX + STRICT 0.00-ERROR QUICK LOOKUP ================= */}
      {mode === 'matrix' && (
        <div className="space-y-4">
          {/* Strict 0.00-Error Quick Verification Bar (Req #10!) */}
          <form
            onSubmit={handleLookup}
            className="bg-[#121826] border border-sky-500/35 rounded-2xl p-3.5 sm:p-4 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-black text-sky-300 inline-flex items-center gap-1.5">
                <Search className="w-4 h-4" /> 快速查盤 — 嚴格 0.00 誤差精確核查（不設容差 · 不含打和）
              </div>
              <span className="text-[10px] px-2 py-0.5 rounded-full bg-sky-500/15 border border-sky-500/35 text-sky-300 font-bold">
                零誤差核對
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-7 gap-2">
              <select
                value={lookupLine}
                onChange={(e) => setLookupLine(e.target.value)}
                className="bg-[#0a0e17] border border-slate-700 rounded-lg px-2.5 py-2 text-xs num text-slate-100"
              >
                {ALL_LINES_OPTIONS.map((l) => (
                  <option key={l} value={l}>
                    讓球 [{l}]
                  </option>
                ))}
              </select>
              <input
                type="number"
                step="0.01"
                value={lookupOdds}
                onChange={(e) => setLookupOdds(e.target.value)}
                placeholder="精確賠率 如 1.91"
                required
                className="bg-[#0a0e17] border border-slate-700 rounded-lg px-2.5 py-2 text-xs num text-slate-100"
              />
              <input
                type="number"
                step="0.01"
                value={lookupOppOdds}
                onChange={(e) => setLookupOppOdds(e.target.value)}
                placeholder="對家賠率(選填 如 1.85)"
                className="bg-[#0a0e17] border border-slate-700 rounded-lg px-2.5 py-2 text-xs num text-slate-100 placeholder:text-slate-500"
              />
              <select
                value={lookupLeague}
                onChange={(e) => setLookupLeague(e.target.value)}
                className="bg-[#0a0e17] border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-slate-100"
              >
                <option value="ALL">全部聯賽 ({data?.summary?.leagues_count ?? 0}個)</option>
                {renderLeagueOptions()}
              </select>
              <select
                value={lookupSide}
                onChange={(e) => setLookupSide(e.target.value)}
                className="bg-[#0a0e17] border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-slate-100"
              >
                <option value="ALL">主客兩邊</option>
                <option value="HOME">只查主場</option>
                <option value="AWAY">只查作客</option>
              </select>
              <select
                value={lookupCode}
                onChange={(e) => setLookupCode(e.target.value)}
                className="bg-[#0a0e17] border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-slate-100"
              >
                <option value="ALL">代碼 A+B</option>
                <option value="A">只查代碼 A</option>
                <option value="B">只查代碼 B</option>
              </select>
              <button
                type="submit"
                className="col-span-2 sm:col-span-1 px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-black text-xs cursor-pointer touch-manipulation"
              >
                精確核查
              </button>
            </div>

            {lookupRes && (
              <div className="bg-[#0a0e17] border border-slate-800 rounded-xl p-3.5 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2">
                  <div className="text-slate-300 font-bold num">
                    核查條件：[{lookupRes.query.line}]@{lookupRes.query.odds_str}
                    {lookupRes.query.opp_odds_str ? ` vs 對家 @${lookupRes.query.opp_odds_str}` : ''}
                    {' · '}
                    {lookupRes.query.league === 'ALL' ? '全部聯賽' : lookupRes.query.league}
                    {lookupRes.query.side !== 'ALL' ? ` · ${lookupRes.query.side === 'HOME' ? '主' : '客'}` : ''}
                    {lookupRes.query.code !== 'ALL' ? ` · 代碼 ${lookupRes.query.code}` : ''}
                  </div>
                  <span className="text-[10px] text-emerald-400 font-bold">誤差：0.00</span>
                </div>

                {lookupRes.exact ? (
                  <div className="space-y-3">
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
                      <div className="bg-[#121826] rounded-lg p-2 border border-slate-800">
                        <div className="text-[10px] text-slate-400">精確勝率</div>
                        <div className="num text-base font-black text-emerald-400">
                          {lookupRes.exact.pass_rate_pct}%
                        </div>
                      </div>
                      <div className="bg-[#121826] rounded-lg p-2 border border-slate-800">
                        <div className="text-[10px] text-slate-400">剔勝出 / 冇剔未過</div>
                        <div className="num text-base font-black">
                          <span className="text-emerald-400">{lookupRes.exact.pass_count}</span>
                          <span className="text-slate-600 mx-1">/</span>
                          <span className="text-rose-400">{lookupRes.exact.fail_count}</span>
                        </div>
                      </div>
                      <div className="bg-[#121826] rounded-lg p-2 border border-amber-500/30">
                        <div className="text-[10px] text-amber-300">代碼 A 勝率</div>
                        <div className="num text-base font-black text-amber-300">
                          {lookupRes.exact.code_a_rate_pct !== null
                            ? `${lookupRes.exact.code_a_rate_pct}%`
                            : '—'}
                        </div>
                        <div className="num text-[10px] text-slate-500">
                          勝{lookupRes.exact.zheng_pass} / 負{lookupRes.exact.zheng_fail}
                        </div>
                      </div>
                      <div className="bg-[#121826] rounded-lg p-2 border border-violet-500/30">
                        <div className="text-[10px] text-violet-300">代碼 B 勝率</div>
                        <div className="num text-base font-black text-violet-300">
                          {lookupRes.exact.code_b_rate_pct !== null
                            ? `${lookupRes.exact.code_b_rate_pct}%`
                            : '—'}
                        </div>
                        <div className="num text-[10px] text-slate-500">
                          勝{lookupRes.exact.fan_pass} / 負{lookupRes.exact.fan_fail}
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div>
                        <div className="text-[11px] font-bold text-emerald-400 mb-1">
                          ✓ 剔（勝出 {lookupRes.exact.pass_count} 場）
                        </div>
                        {renderDetailCell(
                          'lookup_pass_exact',
                          lookupRes.exact.pass_leagues,
                          lookupRes.exact.pass_matches,
                          'pass'
                        )}
                      </div>
                      <div>
                        <div className="text-[11px] font-bold text-rose-400 mb-1">
                          ✗ 冇剔（未過 {lookupRes.exact.fail_count} 場）
                        </div>
                        {renderDetailCell(
                          'lookup_fail_exact',
                          lookupRes.exact.fail_leagues,
                          lookupRes.exact.fail_matches,
                          'fail'
                        )}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="py-3 text-center text-slate-400">
                    資料庫內暫時搵唔到完全 0.00 誤差吻合嘅歷史紀錄。
                  </div>
                )}
              </div>
            )}
          </form>

          {/* Compact KPIs (A / B codes, ZERO Draw/Push, ZERO ROI/Net Profit!) */}
          {data && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
              <KpiCard
                label="已入庫勝負場數"
                value={data.summary.total_matches.toLocaleString()}
                sub={`${data.summary.total_images} 張截圖 · ${data.summary.leagues_count} 個聯賽`}
                tone="accent"
              />
              <KpiCard
                label="盤口 × 精確水位格"
                value={data.summary.unique_line_odds.toLocaleString()}
                sub={`覆蓋 ${data.line_groups.length} 條讓球線`}
              />
              <KpiCard
                label="代碼「A」場次"
                value={String(data.zheng_fan_summary.find((x) => x.label === 'A')?.matches ?? 0)}
                sub={`主勝 ${data.zheng_fan_summary.find((x) => x.label === 'A')?.home_win ?? 0} · 客勝 ${data.zheng_fan_summary.find((x) => x.label === 'A')?.away_win ?? 0}`}
                tone="positive"
              />
              <KpiCard
                label="代碼「B」場次"
                value={String(data.zheng_fan_summary.find((x) => x.label === 'B')?.matches ?? 0)}
                sub={`主勝 ${data.zheng_fan_summary.find((x) => x.label === 'B')?.home_win ?? 0} · 客勝 ${data.zheng_fan_summary.find((x) => x.label === 'B')?.away_win ?? 0}`}
              />
            </div>
          )}

          {/* Filters + Exact-Odds Grouped Breakdown */}
          <div className="bg-[#121826] border border-slate-800 rounded-2xl p-3 sm:p-4 space-y-3.5">
            <div className="grid grid-cols-3 gap-1.5 bg-[#0a0e17] p-1 rounded-xl border border-slate-800">
              <button
                type="button"
                onClick={() => setMatrixViewMode('by_league')}
                className={`py-2 px-2 rounded-lg text-[11px] sm:text-xs font-bold transition cursor-pointer touch-manipulation ${
                  matrixViewMode === 'by_league'
                    ? 'bg-[#00d084]/20 text-emerald-300 border border-emerald-500/50'
                    : 'text-slate-400 border border-transparent hover:text-slate-200'
                }`}
              >
                按聯賽分類
              </button>
              <button
                type="button"
                onClick={() => setMatrixViewMode('ab_deep')}
                className={`py-2 px-2 rounded-lg text-[11px] sm:text-xs font-bold transition cursor-pointer touch-manipulation ${
                  matrixViewMode === 'ab_deep'
                    ? 'bg-amber-500/20 text-amber-300 border border-amber-500/50'
                    : 'text-slate-400 border border-transparent hover:text-slate-200'
                }`}
              >
                A/B 深度細分
              </button>
              <button
                type="button"
                onClick={() => setMatrixViewMode('by_line')}
                className={`py-2 px-2 rounded-lg text-[11px] sm:text-xs font-bold transition cursor-pointer touch-manipulation ${
                  matrixViewMode === 'by_line'
                    ? 'bg-sky-500/20 text-sky-300 border border-sky-500/50'
                    : 'text-slate-400 border border-transparent hover:text-slate-200'
                }`}
              >
                按盤口總表
              </button>
            </div>

            {matrixViewMode !== 'ab_deep' && (
            <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2 border-b border-slate-800 pb-3">
              <button
                type="button"
                onClick={() => setShowMobileFilters(!showMobileFilters)}
                className="md:hidden w-full flex items-center justify-between px-3 py-2 rounded-xl bg-[#0a0e17] border border-slate-800 text-xs text-slate-200 font-semibold"
              >
                <span className="inline-flex items-center gap-1.5">
                  <Filter className="w-3.5 h-3.5 text-sky-400" />
                  篩選（聯賽 / 盤口 / A·B / 次數）
                </span>
                <span className="text-[11px] text-sky-400">
                  {showMobileFilters ? '收起 ▲' : '展開 ▼'}
                </span>
              </button>

              <div
                className={`${
                  showMobileFilters ? 'grid' : 'hidden'
                } md:flex grid-cols-2 md:flex-wrap items-center gap-2 text-xs flex-1`}
              >
                <Filter className="hidden md:block w-3.5 h-3.5 text-slate-500" />
                <select
                  value={leagueFilter}
                  onChange={(e) => setLeagueFilter(e.target.value)}
                  className="col-span-2 md:col-span-1 bg-[#0a0e17] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-100"
                >
                  <option value="ALL">全部聯賽 ({data?.summary?.leagues_count ?? 0}個)</option>
                  {renderLeagueOptions()}
                </select>
                <select
                  value={lineFilter}
                  onChange={(e) => setLineFilter(e.target.value)}
                  className="bg-[#0a0e17] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs num text-slate-100"
                >
                  <option value="ALL">全部盤口</option>
                  {(data?.available_lines || []).map((ln) => (
                    <option key={ln} value={ln}>
                      [{ln}]
                    </option>
                  ))}
                </select>
                <select
                  value={abFilter}
                  onChange={(e) => setAbFilter(e.target.value)}
                  className="bg-[#0a0e17] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-100"
                >
                  <option value="ALL">代碼 A + B</option>
                  <option value="A">只睇代碼「A」</option>
                  <option value="B">只睇代碼「B」</option>
                </select>
                <select
                  value={sideFilter}
                  onChange={(e) => setSideFilter(e.target.value)}
                  className="bg-[#0a0e17] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-100"
                >
                  <option value="ALL">主客兩邊</option>
                  <option value="HOME">只睇主隊</option>
                  <option value="AWAY">只睇客隊</option>
                </select>
                <select
                  value={minCount}
                  onChange={(e) => setMinCount(parseInt(e.target.value, 10))}
                  className="bg-[#0a0e17] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs num text-slate-100"
                >
                  <option value={1}>最少 1 次</option>
                  <option value={3}>最少 3 次</option>
                  <option value={5}>最少 5 次</option>
                  <option value={10}>最少 10 次</option>
                </select>
              </div>

              <a
                href="/api/patterns/export"
                download="pitchquant_pattern_matrix.csv"
                className="hidden md:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-semibold shrink-0"
              >
                <Download className="w-3.5 h-3.5" /> 匯出 CSV
              </a>
            </div>
            )}

            {matrixViewMode === 'ab_deep' ? (
              <Suspense fallback={<div className="py-12 text-center text-xs text-slate-400">載入 A/B 深度細分中...</div>}>
                <AbBreakdownPanel />
              </Suspense>
            ) : loading || !data ? (
              <div className="py-12 text-center text-slate-400 text-xs">載入盤路大表中...</div>
            ) : matrixViewMode === 'by_league' ? (
              <div className="space-y-3">
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                  <div className="relative flex-1">
                    <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={leagueSearch}
                      onChange={(e) => setLeagueSearch(e.target.value)}
                      placeholder="搜尋聯賽（如 英格蘭、西班牙、意大利、德國、日本...）"
                      className="w-full bg-[#0a0e17] border border-slate-700 rounded-xl pl-8 pr-3 py-2 text-xs text-slate-100 placeholder:text-slate-500"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => setOnlyPassedOdds((v) => !v)}
                    className={`px-3 py-2 rounded-xl text-xs font-bold border cursor-pointer touch-manipulation transition shrink-0 ${
                      onlyPassedOdds
                        ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50'
                        : 'bg-[#0a0e17] text-slate-300 border-slate-700'
                    }`}
                  >
                    {onlyPassedOdds ? '✓ 只睇曾勝出倍率' : '顯示全部倍率（含 0 勝出）'}
                  </button>
                </div>

                {(() => {
                  const kw = leagueSearch.trim().toLowerCase();
                  const filteredLeagues = (data.league_breakdowns || []).filter((lg) =>
                    kw ? lg.league.toLowerCase().includes(kw) : true
                  );
                  if (filteredLeagues.length === 0) {
                    return (
                      <div className="py-10 text-center text-slate-500 text-xs">
                        搵唔到符合條件嘅聯賽紀錄。
                      </div>
                    );
                  }
                  return (
                    <div className="space-y-3">
                      <div className="text-[11px] text-slate-400 px-1">
                        共 <span className="num text-slate-200 font-bold">{filteredLeagues.length}</span> 個聯賽 · 點擊任何「@賠率」標籤查看過去勝出球隊及 A/B 代碼
                      </div>
                      {filteredLeagues.map((lg, idx) => {
                        const isOpen =
                          expandedLeagues[lg.league] !== undefined
                            ? expandedLeagues[lg.league]
                            : idx < 3 || !!kw || leagueFilter !== 'ALL';
                        const showHome = sideFilter === 'ALL' || sideFilter === 'HOME';
                        const showAway = sideFilter === 'ALL' || sideFilter === 'AWAY';
                        return (
                          <div
                            key={lg.league}
                            className="bg-[#0a0e17] border border-slate-800/90 rounded-xl overflow-hidden"
                          >
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedLeagues((prev) => ({
                                  ...prev,
                                  [lg.league]: !isOpen,
                                }))
                              }
                              className="block w-full px-3.5 py-3 bg-[#151d2e] border-b border-slate-800/80 text-left cursor-pointer touch-manipulation hover:bg-[#192338]"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-2 min-w-0">
                                  <span className="text-sm font-black text-slate-100 truncate">
                                    {lg.league}
                                  </span>
                                  <span className="px-2 py-0.5 rounded-full bg-slate-800 text-sky-300 num text-[11px] font-bold shrink-0">
                                    {lg.matches} 場
                                  </span>
                                </div>
                                <div className="flex items-center gap-2.5 text-[11px] num shrink-0">
                                  <span className="text-emerald-400 font-semibold">主勝 {lg.home_win}</span>
                                  <span className="text-sky-400 font-semibold">客勝 {lg.away_win}</span>
                                  <span className="text-slate-400 font-sans ml-1">
                                    {isOpen ? '▲' : '▼'}
                                  </span>
                                </div>
                              </div>
                            </button>

                            {isOpen && (
                              <div
                                className={`p-3 grid grid-cols-1 ${
                                  showHome && showAway ? 'lg:grid-cols-2' : ''
                                } gap-3`}
                              >
                                {showHome && renderLeagueSideBlock(lg.league, 'HOME', lg.home_lines)}
                                {showAway && renderLeagueSideBlock(lg.league, 'AWAY', lg.away_lines)}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  );
                })()}
              </div>
            ) : data.line_groups.length === 0 ? (
              <div className="py-10 text-center text-slate-500 text-xs">呢個篩選條件下未有紀錄。</div>
            ) : (
              <div className="space-y-4">
                {data.line_groups.map((grp) => (
                  <div
                    key={grp.line}
                    className="bg-[#0a0e17] border border-slate-800/90 rounded-xl overflow-hidden"
                  >
                    <div className="px-3.5 py-2.5 bg-[#151d2e] border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="px-2.5 py-0.5 rounded-md bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 num font-black text-xs">
                          讓球 [{grp.line}]
                        </span>
                        <span className="text-[11px] text-slate-400">{grp.odds_count} 個賠率</span>
                      </div>
                      <div className="flex items-center gap-2.5 text-xs num">
                        <span className="text-emerald-400 font-semibold">剔勝 {grp.pass_total}</span>
                        <span className="text-rose-400 font-semibold">冇 {grp.fail_total}</span>
                        <span className="text-sky-300 font-bold">勝率 {grp.pass_rate_pct}%</span>
                      </div>
                    </div>

                    {/* Mobile Zero-Scroll Cards */}
                    <div className="md:hidden divide-y divide-slate-800/70">
                      {grp.entries.map((e) => (
                        <div
                          key={`m_${e.line}_${e.odds_str}`}
                          className={`p-3.5 space-y-2.5 ${e.significant ? 'bg-emerald-500/5' : ''}`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5">
                              <span className="num text-base font-black text-slate-100">
                                {e.line}@{e.odds_str}
                              </span>
                              {e.significant && (
                                <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[10px] font-bold">
                                  ★ 顯著
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5 num text-xs">
                              <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 font-bold">
                                剔 {e.pass_count}
                              </span>
                              <span className="px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-300 font-bold">
                                冇 {e.fail_count}
                              </span>
                              <span className="text-sky-300 font-black">{e.pass_rate_pct}%</span>
                            </div>
                          </div>

                          <div className="text-[11px] num text-slate-400 flex items-center gap-3">
                            <span>
                              A：{e.zheng_pass}/{e.zheng_pass + e.zheng_fail}
                            </span>
                            <span>
                              B：{e.fan_pass}/{e.fan_pass + e.fan_fail}
                            </span>
                          </div>

                          {e.pass_matches.length > 0 && (
                            <div className="space-y-1">
                              <div className="text-[10px] font-bold text-emerald-400">✓ 剔（勝出）</div>
                              {renderDetailCell(`mp_${e.line}_${e.odds_str}`, e.pass_leagues, e.pass_matches, 'pass')}
                            </div>
                          )}
                          {e.fail_matches.length > 0 && (
                            <div className="space-y-1">
                              <div className="text-[10px] font-bold text-rose-400">✗ 冇剔（未過）</div>
                              {renderDetailCell(`mf_${e.line}_${e.odds_str}`, e.fail_leagues, e.fail_matches, 'fail')}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>

                    {/* Desktop Table View (NO Draw/Push!) */}
                    <div className="hidden md:block overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="text-[11px] text-slate-400 border-b border-slate-800 bg-slate-900/40">
                            <th className="py-2 px-3 text-left w-28">盤口 @ 賠率</th>
                            <th className="py-2 px-2 text-center w-20">剔 / 冇剔</th>
                            <th className="py-2 px-2 text-right w-16">勝率</th>
                            <th className="py-2 px-3 text-left">✓ 剔（勝出）聯賽 & 球隊</th>
                            <th className="py-2 px-3 text-left">✗ 冇剔（未過）聯賽 & 球隊</th>
                            <th className="py-2 px-2 text-right w-28">代碼 A / B</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/60">
                          {grp.entries.map((e) => (
                            <tr
                              key={`${e.line}_${e.odds_str}`}
                              className={`align-top hover:bg-slate-800/35 ${e.significant ? 'bg-emerald-500/5' : ''}`}
                            >
                              <td className="py-2.5 px-3 num font-bold text-slate-100 whitespace-nowrap">
                                {e.line}@{e.odds_str}
                                {e.significant && (
                                  <span className="ml-1 text-[10px] text-amber-300">★</span>
                                )}
                              </td>
                              <td className="py-2.5 px-2 text-center num whitespace-nowrap">
                                <span className="text-emerald-400 font-bold">{e.pass_count}</span>
                                <span className="text-slate-600"> / </span>
                                <span className="text-rose-400 font-bold">{e.fail_count}</span>
                              </td>
                              <td className="py-2.5 px-2 text-right num font-bold text-sky-300 whitespace-nowrap">
                                {e.pass_rate_pct}%
                              </td>
                              <td className="py-2.5 px-3 min-w-[230px]">
                                {renderDetailCell(`dp_${e.line}_${e.odds_str}`, e.pass_leagues, e.pass_matches, 'pass')}
                              </td>
                              <td className="py-2.5 px-3 min-w-[230px]">
                                {renderDetailCell(`df_${e.line}_${e.odds_str}`, e.fail_leagues, e.fail_matches, 'fail')}
                              </td>
                              <td className="py-2.5 px-2 text-right num text-[11px] text-slate-400 whitespace-nowrap">
                                A {e.zheng_pass}/{e.zheng_pass + e.zheng_fail} · B {e.fan_pass}/
                                {e.fan_pass + e.fan_fail}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ================= MODE 4: BATCH UPLOAD ANNOTATED SCREENSHOTS ================= */}
      {mode === 'upload' && (
        <div className="space-y-4">
          <div className="bg-gradient-to-br from-emerald-500/12 via-[#121826] to-[#121826] border border-emerald-500/35 rounded-2xl p-4 sm:p-5 space-y-3.5">
            <div>
              <h2 className="text-base font-black text-emerald-300 inline-flex items-center gap-2">
                <ImagePlus className="w-5 h-5" /> 持續上傳已標記馬會截圖（擴充 A/B 資料庫）
              </h2>
              <p className="text-xs text-slate-300 mt-1 leading-relaxed">
                一次過揀幾張至幾百張已剔好勝出結果嘅舊圖，系統自動辨識聯賽、球隊、原始盤口、剔勝出及代碼 A/B（自動略過打和及無法識別場次）。
              </p>
            </div>

            <div className="space-y-2.5">
              <label className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-[#00d084] hover:bg-emerald-400 text-slate-950 font-black text-sm cursor-pointer transition touch-manipulation">
                <CheckCircle2 className="w-4 h-4" />
                {uploading ? '正在批次離線辨識入庫...' : '📤 選擇多張已標記截圖批次入庫（免 API Key）'}
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  disabled={uploading}
                  onChange={handleBatchFiles}
                  className="hidden"
                />
              </label>
            </div>

            {progress && (
              <div className="bg-[#0a0e17] border border-slate-800 rounded-xl p-3 space-y-2 text-xs">
                <div className="flex justify-between">
                  <span className="text-slate-200 font-semibold">
                    進度：{progress.done} / {progress.total} 張
                  </span>
                  <span className="num text-emerald-400">
                    新增 {progress.inserted} 場 · 更新 {progress.updated} 場 · 錯 {progress.errors}
                  </span>
                </div>
                <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
                  <div
                    className="h-full bg-emerald-400 transition-all"
                    style={{ width: `${(progress.done / Math.max(progress.total, 1)) * 100}%` }}
                  />
                </div>
                <div className="text-[11px] text-slate-400 truncate">{progress.lastMsg}</div>
              </div>
            )}
          </div>

          {/* Unlabeled A/B Queue (Default hides already-labeled A/B rows!) + Export */}
          <div className="bg-[#121826] border border-slate-800 rounded-2xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-black text-slate-100">
                  {showAllUploaded
                    ? `全部已入庫場次明細 (${data?.raw_records.length ?? 0})`
                    : `待補標 A / B 場次 (${data?.summary.unlabeled_count ?? (data?.unlabeled_records || []).length})`}
                </h3>
                <button
                  type="button"
                  onClick={() => setShowAllUploaded((v) => !v)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border cursor-pointer touch-manipulation transition ${
                    !showAllUploaded
                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                      : 'bg-slate-800 text-slate-300 border-slate-700'
                  }`}
                >
                  {showAllUploaded ? '只睇未選 A/B' : '顯示埋已標 A/B'}
                </button>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleCleanChinese}
                  disabled={cleaningZh}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/40 text-xs font-bold cursor-pointer touch-manipulation"
                >
                  {cleaningZh ? '校對中...' : '🧹 一鍵校對中文錯字'}
                </button>
                <a
                  href="/api/patterns/export"
                  download="pitchquant_pattern_matrix.csv"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 text-emerald-300 border border-slate-700 text-xs font-semibold"
                >
                  <Download className="w-3.5 h-3.5" /> 匯出 CSV
                </a>
              </div>
            </div>
            {cleanZhMsg && (
              <div className="p-2.5 rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-emerald-200 text-xs font-semibold">
                {cleanZhMsg}
              </div>
            )}

            {(() => {
              const displayList = showAllUploaded
                ? data?.raw_records || []
                : data?.unlabeled_records || (data?.raw_records || []).filter((r) => !r.zheng_fan);
              if (displayList.length === 0) {
                return (
                  <div className="py-8 text-center text-xs text-emerald-300/90 bg-[#0a0e17] border border-slate-800 rounded-xl">
                    🎉 全部已入庫場次都已經標記好 A / B 喇！（如需修改可按上方「顯示埋已標 A/B」）
                  </div>
                );
              }
              return (
                <div className="space-y-2 max-h-[460px] overflow-y-auto">
                  {displayList.map((r) => (
                    <div
                      key={r.id}
                      className="bg-[#0a0e17] border border-slate-800 rounded-xl p-3 flex flex-wrap items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="text-[11px] text-slate-400 flex flex-wrap items-center gap-1.5">
                          <span>
                            {r.league} · <span className="num">{r.match_date}{r.kickoff_time ? ` ${r.kickoff_time}` : ''}</span>
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-2">
                          <span
                            className={
                              r.result === 'HOME_WIN' ? 'text-emerald-300 font-bold' : 'text-slate-400'
                            }
                          >
                            主 {r.home_team} [{r.home_line}]@{r.home_odds.toFixed(2)}{' '}
                            {r.result === 'HOME_WIN' ? '✓' : ''}
                          </span>
                          <span className="text-slate-600">vs</span>
                          <span
                            className={
                              r.result === 'AWAY_WIN' ? 'text-emerald-300 font-bold' : 'text-slate-400'
                            }
                          >
                            客 {r.away_team} [{r.away_line}]@{r.away_odds.toFixed(2)}{' '}
                            {r.result === 'AWAY_WIN' ? '✓' : ''}
                          </span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <div className="inline-flex items-center gap-1 bg-[#121826] p-1 rounded-xl border border-slate-800">
                          {(['A', 'B'] as const).map((tag) => {
                            const active = r.zheng_fan === tag;
                            return (
                              <button
                                key={tag}
                                type="button"
                                onClick={() =>
                                  active
                                    ? handleToggleRawCode(r.id, r.result, 'B')
                                    : handleQuickAssignCode(r.id, r.result, tag)
                                }
                                title={active ? `目前係 ${tag} 盤（再撳清除；撳另一邊即改盤）` : `改為 ${tag} 盤`}
                                className={`min-w-[36px] min-h-[32px] px-2.5 rounded-lg font-black text-xs border cursor-pointer touch-manipulation active:scale-90 transition ${
                                  active
                                    ? tag === 'A'
                                      ? 'bg-amber-500/30 text-amber-200 border-amber-400/65'
                                      : 'bg-violet-500/30 text-violet-200 border-violet-400/65'
                                    : 'bg-transparent text-slate-400 border-transparent hover:text-slate-200 hover:bg-slate-800/70'
                                }`}
                              >
                                {tag}盤
                              </button>
                            );
                          })}
                        </div>
                        <button
                          type="button"
                          onClick={() => handleDeleteRaw(r.id)}
                          className="shrink-0 min-w-[38px] min-h-[38px] inline-flex items-center justify-center rounded-xl bg-slate-900/90 border border-slate-800 text-slate-400 hover:text-rose-400 hover:border-rose-500/40 active:scale-90 active:bg-rose-500/20 active:text-rose-300 cursor-pointer touch-manipulation transition"
                          title="刪除"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              );
            })()}
          </div>
        </div>
      )}
    </div>
  );
};
