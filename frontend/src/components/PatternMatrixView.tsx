import React, { useCallback, useEffect, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  Clock,
  Download,
  Filter,
  Grid3X3,
  ImagePlus,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { api } from '../api';
import { extractOcrAndColorGridInBrowser } from '../browserOcr';
import type {
  LeagueOddsEntry,
  LeagueSideLineGroup,
  PatternLookupResponse,
  PatternMatchRef,
  PatternMatrixResponse,
  UpcomingAnalysisResponse,
} from '../types';
import { KpiCard } from './FormBadges';

const ALL_LINES_OPTIONS = [
  '0',
  '0/-0.5',
  '0/+0.5',
  '-0.5',
  '+0.5',
  '-0.5/-1',
  '+0.5/+1',
  '-1',
  '+1',
  '-1/-1.5',
  '+1/+1.5',
  '-1.5',
  '+1.5',
  '-1.5/-2',
  '+1.5/+2',
  '-2',
  '+2',
  '-2/-2.5',
  '+2/+2.5',
  '-2.5',
  '+2.5',
  '-2.5/-3',
  '+2.5/+3',
  '-3',
  '+3',
];

const GEMINI_KEY_STORAGE = 'pq_gemini_api_key';

type ModeTab = 'ask' | 'pending' | 'matrix' | 'upload';

export const PatternMatrixView: React.FC = () => {
  const [mode, setMode] = useState<ModeTab>('matrix');
  const [data, setData] = useState<PatternMatrixResponse | null>(null);
  const [loading, setLoading] = useState(false);

  // Filters for Matrix
  const [matrixViewMode, setMatrixViewMode] = useState<'by_league' | 'by_line'>('by_league');
  const [leagueSearch, setLeagueSearch] = useState('');
  const [onlyPassedOdds, setOnlyPassedOdds] = useState(true);
  const [expandedLeagues, setExpandedLeagues] = useState<Record<string, boolean>>({});
  const [selectedOddsPill, setSelectedOddsPill] = useState<string | null>(null);
  const [leagueFilter, setLeagueFilter] = useState('ALL');
  const [zfFilter, setZfFilter] = useState('ALL');
  const [lineFilter, setLineFilter] = useState('ALL');
  const [sideFilter, setSideFilter] = useState('ALL');
  const [minCount, setMinCount] = useState(1);
  const [expandedCells, setExpandedCells] = useState<Record<string, boolean>>({});
  const [showMobileFilters, setShowMobileFilters] = useState(false);

  // Quick 3-second lookup
  const [lookupLine, setLookupLine] = useState('0/+0.5');
  const [lookupOdds, setLookupOdds] = useState('1.77');
  const [lookupLeague, setLookupLeague] = useState('ALL');
  const [lookupRes, setLookupRes] = useState<PatternLookupResponse | null>(null);

  // Shared Gemini API Key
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

  // Mode 1: Ask Upcoming Screenshot
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);
  const [askResult, setAskResult] = useState<UpcomingAnalysisResponse | null>(null);
  const [saveAsPending, setSaveAsPending] = useState(true);

  // Mode 2: Pending Settle ZF selection
  const [pendingZf, setPendingZf] = useState<Record<number, string>>({});

  // Mode 4: Batch Upload Annotated Screenshots
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState<{
    done: number;
    total: number;
    inserted: number;
    updated: number;
    errors: number;
    lastMsg: string;
  } | null>(null);

  const loadMatrix = useCallback(() => {
    setLoading(true);
    api
      .getPatternMatrix({
        league: leagueFilter,
        zheng_fan: zfFilter,
        line: lineFilter,
        side: sideFilter,
        min_count: minCount,
      })
      .then(setData)
      .catch(console.error)
      .finally(() => setLoading(false));
  }, [leagueFilter, zfFilter, lineFilter, sideFilter, minCount]);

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
    const file = e.target.files?.[0];
    if (!file) return;
    setAsking(true);
    setAskError(null);
    setOcrStatus('');
    try {
      const useBrowserOcr = !serverHasOcr && !apiKey.trim();
      let res: UpcomingAnalysisResponse;
      if (useBrowserOcr) {
        const payload = await extractOcrAndColorGridInBrowser(file, setOcrStatus);
        setOcrStatus('正在對比雲端盤路資料庫...');
        res = await api.analyzeOcrPayload({ ...payload, save_as_pending: saveAsPending });
      } else {
        res = await api.analyzeUpcomingScreenshot(file, apiKey, saveAsPending);
      }
      setAskResult(res);
      loadMatrix();
    } catch (err: unknown) {
      setAskError(err instanceof Error ? err.message : '分析截圖失敗');
    } finally {
      setAsking(false);
      setOcrStatus('');
      e.target.value = '';
    }
  };

  const handleSettlePending = async (recordId: number, result: 'HOME_WIN' | 'AWAY_WIN' | 'PUSH') => {
    const zf = pendingZf[recordId] || null;
    // Optimistic instant UI removal so mobile tap feels immediate (0ms)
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
      await api.settlePatternRecord(recordId, result, zf);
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
    const res = await api.lookupPattern(lookupLine, o, lookupLeague);
    setLookupRes(res);
  };

  const handleDeleteRaw = async (id: number) => {
    // Optimistic instant removal so mobile delete responds on the VERY first tap (0ms)
    setData((prev) => {
      if (!prev) return prev;
      const nextPending = prev.pending_records.filter((r) => r.id !== id);
      const nextRaw = prev.raw_records.filter((r) => r.id !== id);
      return {
        ...prev,
        pending_records: nextPending,
        raw_records: nextRaw,
        summary: { ...prev.summary, pending_count: nextPending.length },
      };
    });
    try {
      await api.deletePatternRecord(id);
    } catch {
      // ignore if already deleted by double-tap
    } finally {
      loadMatrix();
    }
  };

  const handleToggleRawZf = async (id: number, currentResult: string, currentZf: string | null) => {
    const nextZf = currentZf === '正' ? '反' : currentZf === '反' ? 'CLEAR' : '正';
    const nextDisplay = nextZf === 'CLEAR' ? null : nextZf;
    setData((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        raw_records: prev.raw_records.map((r) =>
          r.id === id ? { ...r, zheng_fan: nextDisplay } : r
        ),
      };
    });
    try {
      await api.settlePatternRecord(id, currentResult, nextZf);
    } finally {
      loadMatrix();
    }
  };

  const renderDetailCell = (
    cellKey: string,
    leagues: { league: string; count: number }[],
    matches: PatternMatchRef[],
    tone: 'pass' | 'fail' | 'push'
  ) => {
    if (!matches || matches.length === 0) return <span className="text-slate-600">—</span>;
    const isExpanded = !!expandedCells[cellKey];
    const visible = isExpanded ? matches : matches.slice(0, 4);
    const teamCls =
      tone === 'pass'
        ? 'text-emerald-200'
        : tone === 'push'
        ? 'text-amber-200'
        : 'text-rose-200';
    const sideCls =
      tone === 'pass'
        ? 'bg-emerald-500/20 text-emerald-300'
        : tone === 'push'
        ? 'bg-amber-500/20 text-amber-300'
        : 'bg-rose-500/20 text-rose-300';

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
              {m.zheng_fan && (
                <span className="text-[10px] px-1 rounded bg-slate-800 text-slate-300">
                  {m.zheng_fan}
                </span>
              )}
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
              {isExpanded ? '收起部分球隊' : `+ 展開其餘 ${matches.length - 4} 隊...`}
            </button>
          )}
        </div>
      </div>
    );
  };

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
      <div className="bg-[#090f1d] border border-slate-800/90 rounded-xl p-3 space-y-2.5">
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
            {isHome ? '主場讓球盤路' : '作客讓球盤路'}
          </span>
          <span className="text-[11px] text-slate-400 num">{filteredLines.length} 條盤口</span>
        </div>

        {filteredLines.length === 0 ? (
          <div className="text-[11px] text-slate-500 py-3 text-center">
            {onlyPassedOdds ? '此篩選下未有過關倍率紀錄（可切換「顯示全部倍率」）' : '暫無紀錄'}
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
                  className="bg-[#0f172a]/70 border border-slate-800/80 rounded-lg p-2.5 space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-100 num font-black text-xs">
                      [{ln.line}]
                    </span>
                    <div className="flex items-center gap-2 text-[11px] num">
                      <span className="text-emerald-400 font-bold">剔 {ln.pass_total}</span>
                      <span className="text-rose-400">冇 {ln.fail_total}</span>
                      {ln.push_total > 0 && (
                        <span className="text-amber-300">走 {ln.push_total}</span>
                      )}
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

                  {/* Exact Odds Pills */}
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

                  {/* Expanded Match Details for Selected Odds Pill */}
                  {selectedEntry && (
                    <div className="mt-1.5 pt-2 border-t border-slate-800 space-y-1.5 text-[11px]">
                      <div className="flex flex-wrap items-center justify-between gap-1 text-slate-300">
                        <span className="font-bold num">
                          {leagueName} · {isHome ? '主' : '客'} [{ln.line}]@{selectedEntry.odds_str}
                        </span>
                        <span className="num text-[10px] text-slate-400">
                          正 {selectedEntry.zheng_pass}/{selectedEntry.zheng_pass + selectedEntry.zheng_fail} · 反{' '}
                          {selectedEntry.fan_pass}/{selectedEntry.fan_pass + selectedEntry.fan_fail}
                        </span>
                      </div>
                      {selectedEntry.pass_matches.map((m, idx) => (
                        <div key={`p_${idx}`} className="flex flex-wrap items-center gap-1.5 text-emerald-200">
                          <span className="px-1 rounded bg-emerald-500/20 text-emerald-300 font-bold text-[10px]">
                            ✓過關
                          </span>
                          <span className="font-semibold">{m.team}</span>
                          <span className="text-slate-500">vs {m.opponent}</span>
                          <span className="num text-[10px] text-slate-500">{m.date}</span>
                          {m.zheng_fan && (
                            <span className="px-1 rounded bg-slate-800 text-amber-300 text-[10px] font-bold">
                              {m.zheng_fan}
                            </span>
                          )}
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
                          {m.zheng_fan && (
                            <span className="px-1 rounded bg-slate-800 text-amber-300 text-[10px] font-bold">
                              {m.zheng_fan}
                            </span>
                          )}
                        </div>
                      ))}
                      {selectedEntry.push_matches.map((m, idx) => (
                        <div key={`u_${idx}`} className="flex flex-wrap items-center gap-1.5 text-amber-200/90">
                          <span className="px-1 rounded bg-amber-500/20 text-amber-300 font-bold text-[10px]">
                            —走盤
                          </span>
                          <span>{m.team}</span>
                          <span className="text-slate-500">vs {m.opponent}</span>
                          <span className="num text-[10px] text-slate-500">{m.date}</span>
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
      {/* Top 4-Mode Switcher (Designed for Mobile Thumb + Desktop) */}
      <div className="grid grid-cols-4 gap-1.5 bg-[#0f172a] p-1.5 rounded-2xl border border-slate-800">
        {[
          { id: 'ask', label: '問圖分析', icon: Camera },
          { id: 'pending', label: pendingCount > 0 ? `待補錄(${pendingCount})` : '待補錄', icon: Clock },
          { id: 'matrix', label: '盤路大表', icon: Grid3X3 },
          { id: 'upload', label: '上傳入庫', icon: ImagePlus },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = mode === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => setMode(tab.id as ModeTab)}
              className={`flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-1.5 py-2 px-1 rounded-xl text-[11px] sm:text-xs font-bold transition cursor-pointer border ${
                active
                  ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50'
                  : 'text-slate-400 border-transparent hover:text-slate-200'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span className="truncate">{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* ================= MODE 1: ASK UPCOMING SCREENSHOT ================= */}
      {mode === 'ask' && (
        <div className="space-y-4">
          <div className="bg-gradient-to-br from-sky-500/10 to-[#0f172a] border border-sky-500/35 rounded-2xl p-4 sm:p-5 space-y-3.5">
            <div>
              <h2 className="text-base font-bold text-sky-300 inline-flex items-center gap-2">
                <Camera className="w-5 h-5" /> 上傳未開波馬會截圖 → 自動對比資料庫睇買主定客
              </h2>
              <p className="text-xs text-slate-300 mt-1 leading-relaxed">
                直接喺手機揀一張剛截嘅馬會讓球圖，系統會逐場比對你嘅「馬會截圖盤路庫」同「五大聯賽 8 季資料庫」，計出買主定買客機率高，並自動放入「待補錄」等你完場後一鍵記錄結果！
              </p>
            </div>

            <div className="space-y-2.5">
              <label className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 font-bold text-sm cursor-pointer transition shadow-lg shadow-sky-500/20">
                <Sparkles className="w-4 h-4" />
                {asking
                  ? ocrStatus || '正在離線讀圖並對比資料庫中...'
                  : '📸 揀一張馬會讓球截圖即時分析（免 API Key）'}
                <input
                  type="file"
                  accept="image/*"
                  disabled={asking}
                  onChange={handleAskScreenshot}
                  className="hidden"
                />
              </label>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={saveAsPending}
                    onChange={(e) => setSaveAsPending(e.target.checked)}
                    className="rounded accent-emerald-500"
                  />
                  分析後自動加入「待補錄賽果」清單
                </label>
                <button
                  type="button"
                  onClick={() => setShowApiKeyBox(!showApiKeyBox)}
                  className="text-[11px] text-slate-400 hover:text-sky-300 underline cursor-pointer"
                >
                  {showApiKeyBox ? '收起進階 API 設定' : '進階：自選 Gemini API Key（可留空）'}
                </button>
              </div>

              {showApiKeyBox && (
                <input
                  type="password"
                  value={apiKey}
                  onChange={(e) => handleApiKeyChange(e.target.value)}
                  placeholder="留空即自動使用本機免費 Apple Vision 離線引擎"
                  className="w-full bg-[#0b1120] border border-slate-700 rounded-lg px-3 py-2 text-xs num text-slate-100"
                />
              )}
            </div>

            {askError && (
              <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-200 text-xs">
                {askError}
              </div>
            )}
          </div>

          {/* Analysis Results Cards */}
          {askResult && (
            <div className="space-y-3">
              {askResult.fixtures_analyzed === 0 ? (
                <div className="p-4 rounded-2xl bg-amber-500/15 border border-amber-500/40 text-amber-200 text-xs space-y-1.5">
                  <div className="font-bold text-sm">⚠️ 呢張截圖未能偵測到完整嘅「讓球」賽事行</div>
                  <div>
                    請確認你截嘅係馬會 App「所有賽事 → 讓球」清單頁，而且圖片入面完整顯示咗**聯賽、主客隊、讓球線 `[...]` 同主客賠率**（唔好揀「主客和」或單場詳細頁）。
                  </div>
                </div>
              ) : (
                <div className="p-3 rounded-xl bg-emerald-500/12 border border-emerald-500/35 flex flex-wrap items-center justify-between gap-2 text-xs text-emerald-200">
                  <span className="font-semibold">
                    ✅ 已分析 <strong>{askResult.fixtures_analyzed} 場</strong>（對比資料庫 {askResult.db_settled_matches.toLocaleString()} 場歷史截圖）
                  </span>
                  {askResult.saved_pending > 0 && (
                    <button
                      onClick={() => setMode('pending')}
                      className="text-emerald-300 font-bold underline cursor-pointer"
                    >
                      已加入 {askResult.saved_pending} 場到待補錄 →
                    </button>
                  )}
                </div>
              )}

              {askResult.results.map((m, idx) => (
                <div
                  key={idx}
                  className="bg-[#0f172a] border border-slate-800 rounded-2xl p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-[11px] text-slate-400">
                        {m.league} · <span className="num">{m.match_date} {m.kickoff_time || ''}</span>
                      </div>
                      <div className="text-base font-bold text-slate-100 mt-0.5">
                        {m.home_team} <span className="text-slate-500 text-xs">vs</span> {m.away_team}
                      </div>
                    </div>
                    <span
                      className={`px-2.5 py-1 rounded-lg text-xs font-bold border ${
                        m.recommendation === 'HOME'
                          ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50'
                          : m.recommendation === 'AWAY'
                          ? 'bg-sky-500/20 text-sky-300 border-sky-500/50'
                          : 'bg-slate-800 text-slate-300 border-slate-700'
                      }`}
                    >
                      {m.rec_label}
                    </span>
                  </div>

                  {/* Odds Box */}
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div
                      className={`p-2.5 rounded-xl border ${
                        m.recommendation === 'HOME'
                          ? 'bg-emerald-500/12 border-emerald-500/40'
                          : 'bg-[#0b1120] border-slate-800'
                      }`}
                    >
                      <div className="text-slate-400 text-[11px]">主：{m.home_team}</div>
                      <div className="num font-bold text-slate-100 mt-0.5">
                        [{m.home_line}] @{m.home_odds.toFixed(2)}
                      </div>
                      <div className="num text-emerald-400 font-bold text-sm mt-1">
                        過關機率 {m.home_prob_pct}%
                      </div>
                    </div>
                    <div
                      className={`p-2.5 rounded-xl border ${
                        m.recommendation === 'AWAY'
                          ? 'bg-sky-500/12 border-sky-500/40'
                          : 'bg-[#0b1120] border-slate-800'
                      }`}
                    >
                      <div className="text-slate-400 text-[11px]">客：{m.away_team}</div>
                      <div className="num font-bold text-slate-100 mt-0.5">
                        [{m.away_line}] @{m.away_odds.toFixed(2)}
                      </div>
                      <div className="num text-sky-400 font-bold text-sm mt-1">
                        過關機率 {m.away_prob_pct}%
                      </div>
                    </div>
                  </div>

                  {/* Probability Bar */}
                  <div className="h-2.5 rounded-full overflow-hidden flex bg-slate-800">
                    <div style={{ width: `${m.home_prob_pct}%` }} className="bg-emerald-500" />
                    <div style={{ width: `${m.away_prob_pct}%` }} className="bg-sky-500" />
                  </div>

                  {/* 正 vs 反 Conditional Split Analysis */}
                  {m.zf_analysis && (
                    <div className="grid grid-cols-2 gap-2 text-xs">
                      {(['正', '反'] as const).map((tag) => {
                        const z = m.zf_analysis![tag];
                        const isHome = z.recommendation === 'HOME';
                        const isAway = z.recommendation === 'AWAY';
                        return (
                          <div
                            key={tag}
                            className={`rounded-xl p-2.5 border ${
                              m.zf_flip_alert
                                ? 'bg-amber-500/8 border-amber-500/40'
                                : 'bg-[#0b1120] border-slate-800'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-1">
                              <span className="font-bold text-amber-300">若為「{tag}」</span>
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
                            <div className="num text-[11px] text-slate-300 mt-1">
                              主 {z.home_prob_pct}% vs 客 {z.away_prob_pct}%
                            </div>
                            <div className="num text-[10px] text-slate-500 mt-0.5">
                              同水位 主{z.exact_home_wins}:客{z.exact_away_wins} · 相近 主{z.near_home_wins}:客{z.near_away_wins}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Reasons & Evidence */}
                  <div className="bg-[#0b1120] border border-slate-800/80 rounded-xl p-3 space-y-1 text-xs">
                    <div className="text-[11px] text-slate-400 font-semibold mb-1">
                      資料庫比對依據（參考強度：{m.sample_strength}）
                    </div>
                    {m.reasons.map((rs, i) => (
                      <div key={i} className="text-slate-200 leading-relaxed">
                        • {rs}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ================= MODE 2: PENDING RESULTS SETTLE QUEUE ================= */}
      {mode === 'pending' && (
        <div className="bg-[#0f172a] border border-slate-800 rounded-2xl p-4 space-y-4">
          <div>
            <h2 className="text-base font-bold text-slate-100 inline-flex items-center gap-2">
              <Clock className="w-5 h-5 text-amber-400" /> 待補錄賽果清單 ({pendingCount})
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              踢完波後喺下面揀「正／反」（可選）再一按「主過關 ✓ / 客過關 ✓ / 走盤 —」，即刻寫入資料庫供日後問圖參考！
            </p>
          </div>

          {!data || data.pending_records.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500 bg-[#0b1120] border border-slate-800 rounded-xl">
              目前冇待補錄賽事。喺「問圖分析」上傳未開波截圖後，場次會自動出現喺呢度等你完場記數。
            </div>
          ) : (
            <div className="space-y-3">
              {data.pending_records.map((r) => {
                const zfVal = pendingZf[r.id] || '';
                return (
                  <div
                    key={r.id}
                    className="bg-[#0b1120] border border-slate-800 rounded-xl p-3.5 space-y-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-[11px] text-slate-400">
                          {r.league} · <span className="num">{r.match_date} {r.kickoff_time || ''}</span>
                        </div>
                        <div className="text-sm font-bold text-slate-100 mt-0.5">
                          {r.home_team} <span className="num text-slate-400">[{r.home_line}]@{r.home_odds.toFixed(2)}</span>
                          {' '}vs{' '}
                          {r.away_team} <span className="num text-slate-400">[{r.away_line}]@{r.away_odds.toFixed(2)}</span>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleDeleteRaw(r.id)}
                        className="shrink-0 min-w-[40px] min-h-[40px] inline-flex items-center justify-center rounded-xl bg-slate-900/90 border border-slate-800 text-slate-400 hover:text-rose-400 hover:border-rose-500/40 active:scale-90 active:bg-rose-500/20 active:text-rose-300 cursor-pointer touch-manipulation transition"
                        title="移除"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-800/80">
                      {/* Optional 正/反 toggle */}
                      <div className="inline-flex items-center gap-1 text-xs">
                        <span className="text-slate-500 text-[11px] mr-1">標記：</span>
                        {['正', '反'].map((tag) => (
                          <button
                            key={tag}
                            type="button"
                            onClick={() =>
                              setPendingZf((p) => ({ ...p, [r.id]: p[r.id] === tag ? '' : tag }))
                            }
                            className={`px-2.5 py-1 rounded-lg font-bold border cursor-pointer ${
                              zfVal === tag
                                ? 'bg-amber-500/25 text-amber-200 border-amber-400/60'
                                : 'bg-slate-900 text-slate-400 border-slate-800'
                            }`}
                          >
                            {tag}
                          </button>
                        ))}
                      </div>

                      {/* 1-Tap Outcome Buttons */}
                      <div className="flex items-center gap-1.5">
                        <button
                          onClick={() => handleSettlePending(r.id, 'HOME_WIN')}
                          className="px-3 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/50 text-xs font-bold cursor-pointer"
                        >
                          主過關 ✓
                        </button>
                        <button
                          onClick={() => handleSettlePending(r.id, 'AWAY_WIN')}
                          className="px-3 py-1.5 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 text-sky-300 border border-sky-500/50 text-xs font-bold cursor-pointer"
                        >
                          客過關 ✓
                        </button>
                        <button
                          onClick={() => handleSettlePending(r.id, 'PUSH')}
                          className="px-2.5 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/40 text-xs font-bold cursor-pointer"
                        >
                          走盤 —
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ================= MODE 3: EXACT ODDS PATTERN MATRIX ================= */}
      {mode === 'matrix' && (
        <div className="space-y-4">
          {/* Quick 3-Second Lookup */}
          <form
            onSubmit={handleLookup}
            className="bg-[#0f172a] border border-slate-800 rounded-2xl p-3.5 sm:p-4 space-y-2.5"
          >
            <div className="text-xs font-bold text-sky-300 inline-flex items-center gap-1.5">
              <Search className="w-4 h-4" /> 快速查盤（指定盤口 @ 水位歷史過關紀錄）
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <select
                value={lookupLine}
                onChange={(e) => setLookupLine(e.target.value)}
                className="bg-[#0b1120] border border-slate-700 rounded-lg px-2.5 py-2 text-xs num text-slate-100"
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
                placeholder="賠率 如 1.77"
                className="bg-[#0b1120] border border-slate-700 rounded-lg px-2.5 py-2 text-xs num text-slate-100"
              />
              <select
                value={lookupLeague}
                onChange={(e) => setLookupLeague(e.target.value)}
                className="bg-[#0b1120] border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-slate-100"
              >
                <option value="ALL">全部聯賽</option>
                {(data?.available_leagues || []).map((lg) => (
                  <option key={lg} value={lg}>
                    {lg}
                  </option>
                ))}
              </select>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-bold text-xs cursor-pointer"
              >
                查詢
              </button>
            </div>

            {lookupRes && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 pt-1 text-xs">
                <div className="bg-[#0b1120] border border-slate-800 rounded-xl p-3">
                  <div className="text-slate-400 mb-1">
                    精確水位：<span className="num text-slate-100 font-bold">{lookupRes.query.line}@{lookupRes.query.odds.toFixed(2)}</span>
                  </div>
                  {lookupRes.exact ? (
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap gap-3 num">
                        <span className="text-emerald-400 font-bold">剔 {lookupRes.exact.pass_count} 次</span>
                        <span className="text-rose-400 font-bold">冇剔 {lookupRes.exact.fail_count} 次</span>
                        {lookupRes.exact.push_count > 0 && (
                          <span className="text-amber-300">走盤 {lookupRes.exact.push_count} 次</span>
                        )}
                        <span className="text-sky-300 font-bold">過關率 {lookupRes.exact.pass_rate_pct}%</span>
                      </div>
                      {renderDetailCell(
                        'lookup_pass',
                        lookupRes.exact.pass_leagues,
                        lookupRes.exact.pass_matches || [],
                        'pass'
                      )}
                    </div>
                  ) : (
                    <div className="text-slate-500">資料庫暫未有完全相同水位。</div>
                  )}
                </div>

                <div className="bg-[#0b1120] border border-slate-800 rounded-xl p-3">
                  <div className="text-slate-400 mb-1">
                    相近水位 (±0.03：{Math.max(1.01, lookupRes.query.odds - 0.03).toFixed(2)}–{(lookupRes.query.odds + 0.03).toFixed(2)})
                  </div>
                  <div className="flex flex-wrap gap-3 num">
                    <span className="text-emerald-400 font-bold">剔 {lookupRes.nearby_summary.pass_count} 次</span>
                    <span className="text-rose-400 font-bold">冇剔 {lookupRes.nearby_summary.fail_count} 次</span>
                    <span className="text-sky-300 font-bold">過關率 {lookupRes.nearby_summary.pass_rate_pct}%</span>
                  </div>
                  <div className="text-[11px] text-slate-500 mt-1">
                    共 {lookupRes.nearby_summary.total_count} 場相近樣本
                  </div>
                </div>
              </div>
            )}
          </form>

          {/* Compact KPIs (No ROI / Net Profit!) */}
          {data && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
              <KpiCard
                label="已入庫總場數"
                value={data.summary.total_matches.toLocaleString()}
                sub={`${data.summary.total_images} 張截圖 · ${data.summary.leagues_count} 個聯賽`}
                tone="accent"
              />
              <KpiCard
                label="盤口 × 水位格數"
                value={data.summary.unique_line_odds.toLocaleString()}
                sub={`覆蓋 ${data.line_groups.length} 條讓球線`}
              />
              <KpiCard
                label="標記「正」"
                value={String(data.zheng_fan_summary.find((x) => x.label === '正')?.matches ?? 0)}
                sub={`主過 ${data.zheng_fan_summary.find((x) => x.label === '正')?.home_win ?? 0} · 客過 ${data.zheng_fan_summary.find((x) => x.label === '正')?.away_win ?? 0}`}
                tone="positive"
              />
              <KpiCard
                label="標記「反」"
                value={String(data.zheng_fan_summary.find((x) => x.label === '反')?.matches ?? 0)}
                sub={`主過 ${data.zheng_fan_summary.find((x) => x.label === '反')?.home_win ?? 0} · 客過 ${data.zheng_fan_summary.find((x) => x.label === '反')?.away_win ?? 0}`}
              />
            </div>
          )}

          {/* Filters + Exact-Odds Grouped Breakdown */}
          <div className="bg-[#0f172a] border border-slate-800 rounded-2xl p-3 sm:p-4 space-y-3.5">
            {/* View Mode Toggle: By League (League -> Home/Away -> Line -> Odds) vs By Line */}
            <div className="grid grid-cols-2 gap-1.5 bg-[#0b1120] p-1 rounded-xl border border-slate-800">
              <button
                type="button"
                onClick={() => setMatrixViewMode('by_league')}
                className={`py-2 px-2.5 rounded-lg text-xs font-bold transition cursor-pointer touch-manipulation ${
                  matrixViewMode === 'by_league'
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/50'
                    : 'text-slate-400 border border-transparent hover:text-slate-200'
                }`}
              >
                按聯賽分類（主客 × 盤口 × 倍率）
              </button>
              <button
                type="button"
                onClick={() => setMatrixViewMode('by_line')}
                className={`py-2 px-2.5 rounded-lg text-xs font-bold transition cursor-pointer touch-manipulation ${
                  matrixViewMode === 'by_line'
                    ? 'bg-sky-500/20 text-sky-300 border border-sky-500/50'
                    : 'text-slate-400 border border-transparent hover:text-slate-200'
                }`}
              >
                按讓球盤口總表
              </button>
            </div>

            <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2 border-b border-slate-800 pb-3">
              <button
                type="button"
                onClick={() => setShowMobileFilters(!showMobileFilters)}
                className="md:hidden w-full flex items-center justify-between px-3 py-2 rounded-xl bg-[#0b1120] border border-slate-800 text-xs text-slate-200 font-semibold"
              >
                <span className="inline-flex items-center gap-1.5">
                  <Filter className="w-3.5 h-3.5 text-sky-400" />
                  篩選（聯賽 / 盤口 / 正反 / 次數）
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
                  className="col-span-2 md:col-span-1 bg-[#0b1120] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-100"
                >
                  <option value="ALL">全部聯賽</option>
                  {(data?.available_leagues || []).map((lg) => (
                    <option key={lg} value={lg}>
                      {lg}
                    </option>
                  ))}
                </select>
                <select
                  value={lineFilter}
                  onChange={(e) => setLineFilter(e.target.value)}
                  className="bg-[#0b1120] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs num text-slate-100"
                >
                  <option value="ALL">全部盤口</option>
                  {(data?.available_lines || []).map((ln) => (
                    <option key={ln} value={ln}>
                      [{ln}]
                    </option>
                  ))}
                </select>
                <select
                  value={zfFilter}
                  onChange={(e) => setZfFilter(e.target.value)}
                  className="bg-[#0b1120] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-100"
                >
                  <option value="ALL">正 + 反</option>
                  <option value="正">只睇「正」</option>
                  <option value="反">只睇「反」</option>
                </select>
                <select
                  value={sideFilter}
                  onChange={(e) => setSideFilter(e.target.value)}
                  className="bg-[#0b1120] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-100"
                >
                  <option value="ALL">主客兩邊</option>
                  <option value="HOME">只睇主隊</option>
                  <option value="AWAY">只睇客隊</option>
                </select>
                <select
                  value={minCount}
                  onChange={(e) => setMinCount(parseInt(e.target.value, 10))}
                  className="bg-[#0b1120] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs num text-slate-100"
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

            {loading || !data ? (
              <div className="py-12 text-center text-slate-400 text-xs">載入盤路大表中...</div>
            ) : matrixViewMode === 'by_league' ? (
              <div className="space-y-3">
                {/* League search + Pass-only toggle */}
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                  <div className="relative flex-1">
                    <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={leagueSearch}
                      onChange={(e) => setLeagueSearch(e.target.value)}
                      placeholder="搜尋聯賽（如 英格蘭、西班牙、意大利、德國、日本...）"
                      className="w-full bg-[#0b1120] border border-slate-700 rounded-xl pl-8 pr-3 py-2 text-xs text-slate-100 placeholder:text-slate-500"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => setOnlyPassedOdds((v) => !v)}
                    className={`px-3 py-2 rounded-xl text-xs font-bold border cursor-pointer touch-manipulation transition shrink-0 ${
                      onlyPassedOdds
                        ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50'
                        : 'bg-[#0b1120] text-slate-300 border-slate-700'
                    }`}
                  >
                    {onlyPassedOdds ? '✓ 只睇曾成功過關倍率' : '顯示全部倍率（含 0 過關）'}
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
                      <div className="text-[11px] text-slate-400 flex items-center justify-between px-1">
                        <span>
                          共 <span className="num text-slate-200 font-bold">{filteredLeagues.length}</span> 個聯賽 · 點擊任何「@賠率」標籤可查看過去球隊明細
                        </span>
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
                            className="bg-[#0b1120] border border-slate-800/90 rounded-xl overflow-hidden"
                          >
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedLeagues((prev) => ({
                                  ...prev,
                                  [lg.league]: !isOpen,
                                }))
                              }
                              className="w-full px-3.5 py-3 bg-slate-900/95 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-left cursor-pointer touch-manipulation hover:bg-slate-900"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <span className="text-sm font-black text-slate-100 truncate">
                                  {lg.league}
                                </span>
                                <span className="px-2 py-0.5 rounded-full bg-slate-800 text-sky-300 num text-[11px] font-bold shrink-0">
                                  {lg.matches} 場
                                </span>
                              </div>
                              <div className="flex items-center gap-2.5 text-[11px] num shrink-0">
                                <span className="text-emerald-400 font-semibold">
                                  主過 {lg.home_win}
                                </span>
                                <span className="text-sky-400 font-semibold">
                                  客過 {lg.away_win}
                                </span>
                                {lg.push > 0 && (
                                  <span className="text-amber-300">走 {lg.push}</span>
                                )}
                                <span className="text-slate-400 font-sans ml-1">
                                  {isOpen ? '▲' : '▼'}
                                </span>
                              </div>
                            </button>

                            {isOpen && (
                              <div
                                className={`p-3 grid grid-cols-1 ${
                                  showHome && showAway ? 'lg:grid-cols-2' : ''
                                } gap-3`}
                              >
                                {showHome &&
                                  renderLeagueSideBlock(lg.league, 'HOME', lg.home_lines)}
                                {showAway &&
                                  renderLeagueSideBlock(lg.league, 'AWAY', lg.away_lines)}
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
              <div className="py-10 text-center text-slate-500 text-xs">
                呢個篩選條件下未有紀錄。
              </div>
            ) : (
              <div className="space-y-4">
                {data.line_groups.map((grp) => (
                  <div
                    key={grp.line}
                    className="bg-[#0b1120] border border-slate-800/90 rounded-xl overflow-hidden"
                  >
                    <div className="px-3.5 py-2.5 bg-slate-900/95 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="px-2.5 py-0.5 rounded-md bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 num font-black text-xs">
                          讓球 [{grp.line}]
                        </span>
                        <span className="text-[11px] text-slate-400">{grp.odds_count} 個賠率</span>
                      </div>
                      <div className="flex items-center gap-2.5 text-xs num">
                        <span className="text-emerald-400 font-semibold">剔{grp.pass_total}</span>
                        <span className="text-rose-400 font-semibold">冇{grp.fail_total}</span>
                        {grp.push_total > 0 && (
                          <span className="text-amber-300">走{grp.push_total}</span>
                        )}
                        <span className="text-sky-300 font-bold">過關率 {grp.pass_rate_pct}%</span>
                      </div>
                    </div>

                    {/* Mobile Zero-Scroll Card View */}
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
                              {e.push_count > 0 && (
                                <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 font-bold">
                                  走 {e.push_count}
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center justify-between text-[11px] num text-slate-400 bg-slate-900/70 rounded-lg px-2.5 py-1.5">
                            <span>
                              過關率 <strong className="text-sky-300">{e.pass_rate_pct.toFixed(0)}%</strong>
                            </span>
                            <span>
                              正 {e.zheng_pass}/{e.zheng_fail} · 反 {e.fan_pass}/{e.fan_fail}
                            </span>
                          </div>

                          <div className="space-y-2">
                            {e.pass_count > 0 && (
                              <div className="rounded-lg bg-emerald-500/8 border border-emerald-500/25 p-2.5">
                                <div className="text-[10px] font-bold text-emerald-400 mb-1.5">
                                  ✓ 剔（能過關）
                                </div>
                                {renderDetailCell(
                                  `m_${e.line}_${e.odds_str}_pass`,
                                  e.pass_leagues,
                                  e.pass_matches || [],
                                  'pass'
                                )}
                              </div>
                            )}
                            {e.fail_count > 0 && (
                              <div className="rounded-lg bg-rose-500/8 border border-rose-500/25 p-2.5">
                                <div className="text-[10px] font-bold text-rose-400 mb-1.5">
                                  ✗ 冇剔／劃走（不能過關）
                                </div>
                                {renderDetailCell(
                                  `m_${e.line}_${e.odds_str}_fail`,
                                  e.fail_leagues,
                                  e.fail_matches || [],
                                  'fail'
                                )}
                              </div>
                            )}
                            {e.push_count > 0 && (
                              <div className="rounded-lg bg-amber-500/8 border border-amber-500/25 p-2.5">
                                <div className="text-[10px] font-bold text-amber-400 mb-1.5">
                                  — 紅橫線（走盤）
                                </div>
                                {renderDetailCell(
                                  `m_${e.line}_${e.odds_str}_push`,
                                  e.push_leagues,
                                  e.push_matches || [],
                                  'push'
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>

                    {/* Desktop Table (No ROI% column!) */}
                    <div className="hidden md:block overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="text-slate-400 border-b border-slate-800/80">
                            <th className="py-2 px-3 text-left whitespace-nowrap">盤口 @ 賠率</th>
                            <th className="py-2 px-2 text-center whitespace-nowrap">剔 / 冇剔 / 走</th>
                            <th className="py-2 px-2 text-right whitespace-nowrap">過關率</th>
                            <th className="py-2 px-3 text-left min-w-[240px]">✓ 剔（能過關）聯賽 & 球隊</th>
                            <th className="py-2 px-3 text-left min-w-[240px]">✗ 冇剔／劃走（不能過關）聯賽 & 球隊</th>
                            <th className="py-2 px-2 text-right whitespace-nowrap">正 / 反</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/50">
                          {grp.entries.map((e) => (
                            <tr
                              key={`${e.line}_${e.odds_str}`}
                              className={`hover:bg-slate-800/35 align-top ${e.significant ? 'bg-emerald-500/5' : ''}`}
                            >
                              <td className="py-2.5 px-3 num font-bold text-slate-100 whitespace-nowrap">
                                {e.line}@{e.odds_str}
                                {e.significant && (
                                  <span
                                    title={`統計顯著 p=${e.p_value}`}
                                    className="ml-1.5 px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[10px]"
                                  >
                                    ★ 顯著
                                  </span>
                                )}
                              </td>
                              <td className="py-2.5 px-2 text-center num whitespace-nowrap">
                                <span className="text-emerald-400 font-bold">{e.pass_count}</span>
                                <span className="text-slate-600 mx-1">/</span>
                                <span className="text-rose-400 font-bold">{e.fail_count}</span>
                                {e.push_count > 0 && (
                                  <>
                                    <span className="text-slate-600 mx-1">/</span>
                                    <span className="text-amber-300">{e.push_count}</span>
                                  </>
                                )}
                              </td>
                              <td className="py-2.5 px-2 text-right num font-semibold text-sky-300">
                                {e.pass_rate_pct.toFixed(0)}%
                              </td>
                              <td className="py-2.5 px-3">
                                {renderDetailCell(
                                  `${e.line}_${e.odds_str}_pass`,
                                  e.pass_leagues,
                                  e.pass_matches || [],
                                  'pass'
                                )}
                                {e.push_count > 0 && (
                                  <div className="mt-2 pt-1.5 border-t border-slate-800/80">
                                    <div className="text-[10px] text-amber-400 font-semibold mb-1">
                                      — 紅橫線（走盤）
                                    </div>
                                    {renderDetailCell(
                                      `${e.line}_${e.odds_str}_push`,
                                      e.push_leagues,
                                      e.push_matches || [],
                                      'push'
                                    )}
                                  </div>
                                )}
                              </td>
                              <td className="py-2.5 px-3">
                                {renderDetailCell(
                                  `${e.line}_${e.odds_str}_fail`,
                                  e.fail_leagues,
                                  e.fail_matches || [],
                                  'fail'
                                )}
                              </td>
                              <td className="py-2.5 px-2 text-right num text-[11px] text-slate-400 whitespace-nowrap">
                                正 {e.zheng_pass}/{e.zheng_fail} · 反 {e.fan_pass}/{e.fan_fail}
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

      {/* ================= MODE 4: CONTINUOUS UPLOAD & RAW DB ================= */}
      {mode === 'upload' && (
        <div className="space-y-4">
          <div className="bg-gradient-to-br from-emerald-500/10 to-[#0f172a] border border-emerald-500/35 rounded-2xl p-4 sm:p-5 space-y-3.5">
            <div>
              <h2 className="text-base font-bold text-emerald-300 inline-flex items-center gap-2">
                <ImagePlus className="w-5 h-5" /> 持續上傳新舊已標記截圖（批次入庫）
              </h2>
              <p className="text-xs text-slate-300 mt-1">
                一次過可全選 1–300+ 張已經畫咗紅剔／綠剔／紅橫線／正反嘅馬會截圖，自動讀圖去重寫入資料庫，並即時更新盤路大表。
              </p>
            </div>

            <div className="space-y-2.5">
              <label className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-sm cursor-pointer transition shadow-lg shadow-emerald-500/20">
                <ImagePlus className="w-4 h-4" />
                {uploading ? '正在本機離線批次解析截圖中...' : '📤 選擇多張已標記截圖入庫（免 API Key，支援 300+ 張）'}
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  disabled={uploading}
                  onChange={handleBatchFiles}
                  className="hidden"
                />
              </label>

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => setShowApiKeyBox(!showApiKeyBox)}
                  className="text-[11px] text-slate-400 hover:text-emerald-300 underline cursor-pointer"
                >
                  {showApiKeyBox ? '收起進階設定' : '進階：填 Gemini API Key（可額外識別手寫「正／反」）'}
                </button>
              </div>

              {showApiKeyBox && (
                <input
                  type="password"
                  value={apiKey}
                  onChange={(e) => handleApiKeyChange(e.target.value)}
                  placeholder="留空即用本機免費 Apple Vision（自動認晒紅剔／綠剔／劃走／紅橫線走盤）"
                  className="w-full bg-[#0b1120] border border-slate-700 rounded-lg px-3 py-2 text-xs num text-slate-100"
                />
              )}
            </div>

            {progress && (
              <div className="bg-[#0b1120] border border-slate-800 rounded-xl p-3 space-y-2 text-xs">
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

          {/* Raw Settled Records + Export */}
          <div className="bg-[#0f172a] border border-slate-800 rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-100">
                已入庫場次明細 ({data?.raw_records.length ?? 0})
              </h3>
              <a
                href="/api/patterns/export"
                download="pitchquant_pattern_matrix.csv"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 text-emerald-300 border border-slate-700 text-xs font-semibold"
              >
                <Download className="w-3.5 h-3.5" /> 匯出 CSV
              </a>
            </div>

            <div className="space-y-2 max-h-[420px] overflow-y-auto">
              {(data?.raw_records || []).map((r) => (
                <div
                  key={r.id}
                  className="bg-[#0b1120] border border-slate-800 rounded-xl p-3 flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <div>
                    <div className="text-[11px] text-slate-400">
                      {r.league} · <span className="num">{r.match_date}</span>
                      <button
                        type="button"
                        onClick={() => handleToggleRawZf(r.id, r.result, r.zheng_fan)}
                        title="按此切換 正 / 反"
                        className="ml-1.5 px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-amber-300 font-bold border border-slate-700 cursor-pointer"
                      >
                        {r.zheng_fan || '補標正/反'}
                      </button>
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
                      {r.result === 'PUSH' && (
                        <span className="text-amber-300 font-bold">（走盤）</span>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDeleteRaw(r.id)}
                    className="shrink-0 min-w-[40px] min-h-[40px] inline-flex items-center justify-center rounded-xl bg-slate-900/90 border border-slate-800 text-slate-400 hover:text-rose-400 hover:border-rose-500/40 active:scale-90 active:bg-rose-500/20 active:text-rose-300 cursor-pointer touch-manipulation transition"
                    title="刪除"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
