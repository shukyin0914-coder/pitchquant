import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Download,
  Filter,
  ImagePlus,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { api } from '../api';
import type { PatternLookupResponse, PatternMatchRef, PatternMatrixResponse } from '../types';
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

interface Props {
  onSwitchToVault?: () => void;
}

export const PatternMatrixView: React.FC<Props> = ({ onSwitchToVault }) => {
  const [data, setData] = useState<PatternMatrixResponse | null>(null);
  const [loading, setLoading] = useState(false);

  // Filters
  const [leagueFilter, setLeagueFilter] = useState('ALL');
  const [zfFilter, setZfFilter] = useState('ALL');
  const [lineFilter, setLineFilter] = useState('ALL');
  const [sideFilter, setSideFilter] = useState('ALL');
  const [minCount, setMinCount] = useState(1);
  const [subTab, setSubTab] = useState<'matrix' | 'leagues' | 'raw'>('matrix');
  const [expandedCells, setExpandedCells] = useState<Record<string, boolean>>({});
  const [showMobileFilters, setShowMobileFilters] = useState(false);

  // Quick Mobile Lookup
  const [lookupLine, setLookupLine] = useState('0/+0.5');
  const [lookupOdds, setLookupOdds] = useState('1.77');
  const [lookupLeague, setLookupLeague] = useState('ALL');
  const [lookupRes, setLookupRes] = useState<PatternLookupResponse | null>(null);

  // Batch Screenshot Upload (300+ images)
  const [apiKey, setApiKey] = useState(() => {
    try {
      return localStorage.getItem(GEMINI_KEY_STORAGE) || '';
    } catch {
      return '';
    }
  });
  const [showUploader, setShowUploader] = useState(false);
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

  const handleLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    const o = parseFloat(lookupOdds);
    if (!Number.isFinite(o) || o <= 1.0) return;
    const res = await api.lookupPattern(lookupLine, o, lookupLeague);
    setLookupRes(res);
  };

  const handleApiKeyChange = (v: string) => {
    setApiKey(v);
    try {
      localStorage.setItem(GEMINI_KEY_STORAGE, v);
    } catch {
      // ignore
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
    setProgress({ done: 0, total: files.length, inserted: 0, updated: 0, errors: 0, lastMsg: '開始掃描...' });

    // Process 3 images in parallel for fast 300+ screenshot ingestion
    const concurrency = 3;
    let cursor = 0;

    const worker = async () => {
      while (cursor < files.length) {
        const idx = cursor++;
        const f = files[idx];
        try {
          const res = await api.uploadPatternScreenshot(f, apiKey);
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

  const handleDeleteRaw = async (id: number) => {
    await api.deletePatternRecord(id);
    loadMatrix();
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

  return (
    <div className="space-y-5">
      {/* Top Action Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-bold text-slate-100">
            馬會截圖盤路密碼庫 (讓球盤口 × 精確賠率 × 剔/冇剔 × 聯賽)
          </h2>
          <p className="text-xs text-slate-400">
            逐個讓球線同每一個賠率分開顯示，支援批次匯入 300+ 張截圖自動去重入庫
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {onSwitchToVault && (
            <button
              onClick={onSwitchToVault}
              className="lg:hidden px-3 py-1.5 rounded-lg bg-slate-800 text-xs text-sky-300 border border-slate-700"
            >
              切換至即時儲盤 →
            </button>
          )}
          <button
            onClick={() => setShowUploader(!showUploader)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs cursor-pointer transition"
          >
            <ImagePlus className="w-4 h-4" />
            批次上傳截圖 (300+張)
          </button>
          <a
            href="/api/patterns/export"
            download="pitchquant_pattern_matrix.csv"
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-semibold"
          >
            <Download className="w-3.5 h-3.5" /> 匯出大表 CSV
          </a>
        </div>
      </div>

      {/* Batch Screenshot Uploader Drawer */}
      {showUploader && (
        <div className="bg-gradient-to-br from-emerald-500/10 to-[#0f172a] border border-emerald-500/35 rounded-2xl p-4 sm:p-5 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-emerald-300 inline-flex items-center gap-1.5">
                <Sparkles className="w-4 h-4" /> AI 視覺批次讀圖入庫（支援一次揀晒 300+ 張截圖）
              </h3>
              <p className="text-xs text-slate-300 mt-0.5">
                自動識別每張馬會截圖入面嘅日期、聯賽、隊名、讓球線、賠率、紅剔／綠剔／劃走／紅橫線走盤、同「正／反」，自動去重寫入資料庫。
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
            <div className="md:col-span-7">
              <label className="block text-[11px] text-slate-300 mb-1">
                Gemini API Key（可於 aistudio.google.com 免費領取；如後端已設 GEMINI_API_KEY 可留空）
              </label>
              <input
                type="password"
                value={apiKey}
                onChange={(e) => handleApiKeyChange(e.target.value)}
                placeholder="AIzaSy..."
                className="w-full bg-[#0b1120] border border-slate-700 rounded-lg px-3 py-2 text-xs num text-slate-100"
              />
            </div>
            <div className="md:col-span-5">
              <label className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs cursor-pointer transition">
                <ImagePlus className="w-4 h-4" />
                {uploading ? '正在批次解析截圖中...' : '選擇多張截圖（可全選 300+ 張）'}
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
          </div>

          {progress && (
            <div className="bg-[#0b1120] border border-slate-800 rounded-xl p-3 space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-200 font-semibold">
                  進度：{progress.done} / {progress.total} 張
                </span>
                <span className="num text-emerald-400">
                  新增 {progress.inserted} 場 · 更新/去重 {progress.updated} 場 · 錯誤 {progress.errors}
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
      )}

      {/* Quick 3-Second Mobile Pre-Match Lookup */}
      <form
        onSubmit={handleLookup}
        className="bg-[#0f172a] border border-slate-800 rounded-2xl p-4 space-y-3"
      >
        <div className="text-xs font-bold text-sky-300 inline-flex items-center gap-1.5">
          <Search className="w-4 h-4" /> 開波前 3 秒查盤（查指定盤口 @ 精確水位歷史過關戰績）
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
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
            即時查詢
          </button>
        </div>

        {lookupRes && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1 text-xs">
            <div className="bg-[#0b1120] border border-slate-800 rounded-xl p-3">
              <div className="text-slate-400 mb-1">
                精確匹配：<span className="num text-slate-100 font-bold">{lookupRes.query.line} @ {lookupRes.query.odds.toFixed(2)}</span>
              </div>
              {lookupRes.exact ? (
                <div className="space-y-1">
                  <div className="flex flex-wrap gap-3 num">
                    <span className="text-emerald-400 font-bold">剔 {lookupRes.exact.pass_count} 次</span>
                    <span className="text-rose-400 font-bold">冇剔 {lookupRes.exact.fail_count} 次</span>
                    <span className="text-slate-400">走盤 {lookupRes.exact.push_count} 次</span>
                    <span className="text-sky-300 font-bold">過關率 {lookupRes.exact.pass_rate_pct}%</span>
                    <span className={lookupRes.exact.roi_pct >= 0 ? 'text-emerald-300 font-bold' : 'text-rose-300 font-bold'}>
                      ROI {lookupRes.exact.roi_pct >= 0 ? '+' : ''}{lookupRes.exact.roi_pct}%
                    </span>
                  </div>
                  <div className="pt-1.5">
                    {renderDetailCell(
                      'lookup_pass',
                      lookupRes.exact.pass_leagues,
                      lookupRes.exact.pass_matches || [],
                      'pass'
                    )}
                  </div>
                </div>
              ) : (
                <div className="text-slate-500">資料庫暫時未有完全相同水位紀錄。</div>
              )}
            </div>

            <div className="bg-[#0b1120] border border-slate-800 rounded-xl p-3">
              <div className="text-slate-400 mb-1">
                相近水位區間 (±0.03：{Math.max(1.01, lookupRes.query.odds - 0.03).toFixed(2)} – {(lookupRes.query.odds + 0.03).toFixed(2)})
              </div>
              <div className="flex flex-wrap gap-3 num">
                <span className="text-emerald-400 font-bold">剔 {lookupRes.nearby_summary.pass_count} 次</span>
                <span className="text-rose-400 font-bold">冇剔 {lookupRes.nearby_summary.fail_count} 次</span>
                <span className="text-sky-300 font-bold">過關率 {lookupRes.nearby_summary.pass_rate_pct}%</span>
                <span className={lookupRes.nearby_summary.roi_pct >= 0 ? 'text-emerald-300 font-bold' : 'text-rose-300 font-bold'}>
                  ROI {lookupRes.nearby_summary.roi_pct >= 0 ? '+' : ''}{lookupRes.nearby_summary.roi_pct}%
                </span>
              </div>
              <div className="text-[11px] text-slate-500 mt-1">
                共 {lookupRes.nearby_summary.total_count} 場相近樣本（樣本越多參考價值越高）
              </div>
            </div>
          </div>
        )}
      </form>

      {/* Summary KPIs */}
      {data && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <KpiCard
            label="已入庫賽事總數"
            value={data.summary.total_matches.toLocaleString()}
            sub={`來自 ${data.summary.total_images} 張截圖 · 覆蓋 ${data.summary.leagues_count} 個聯賽`}
            tone="accent"
          />
          <KpiCard
            label="獨立「盤口×賠率」格數"
            value={data.summary.unique_line_odds.toLocaleString()}
            sub={`涵蓋 ${data.line_groups.length} 條讓球線`}
          />
          <KpiCard
            label="標記「正」場數"
            value={String(data.zheng_fan_summary.find((x) => x.label === '正')?.matches ?? 0)}
            sub={`主過 ${data.zheng_fan_summary.find((x) => x.label === '正')?.home_win ?? 0} · 客過 ${data.zheng_fan_summary.find((x) => x.label === '正')?.away_win ?? 0} · 走 ${data.zheng_fan_summary.find((x) => x.label === '正')?.push ?? 0}`}
            tone="positive"
          />
          <KpiCard
            label="標記「反」場數"
            value={String(data.zheng_fan_summary.find((x) => x.label === '反')?.matches ?? 0)}
            sub={`主過 ${data.zheng_fan_summary.find((x) => x.label === '反')?.home_win ?? 0} · 客過 ${data.zheng_fan_summary.find((x) => x.label === '反')?.away_win ?? 0} · 走 ${data.zheng_fan_summary.find((x) => x.label === '反')?.push ?? 0}`}
          />
        </div>
      )}

      {/* Filter Bar + Sub-view Tabs */}
      <div className="bg-[#0f172a] border border-slate-800 rounded-2xl p-3 sm:p-4 space-y-3.5">
        {/* Clean 1-row Segmented Tabs + Mobile Filter Toggle */}
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2.5 border-b border-slate-800 pb-3">
          <div className="grid grid-cols-3 md:flex gap-1 bg-[#0b1120] p-1 rounded-xl border border-slate-800">
            {[
              { id: 'matrix', label: '賠率大表' },
              { id: 'leagues', label: '聯賽 / 正反' },
              { id: 'raw', label: `場次 (${data?.raw_records.length ?? 0})` },
            ].map((t) => (
              <button
                key={t.id}
                onClick={() => setSubTab(t.id as 'matrix' | 'leagues' | 'raw')}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition text-center ${
                  subTab === t.id
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                    : 'text-slate-400 border border-transparent'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {/* Mobile Collapsible Filter Trigger */}
          <button
            type="button"
            onClick={() => setShowMobileFilters(!showMobileFilters)}
            className="md:hidden w-full flex items-center justify-between px-3 py-2 rounded-xl bg-[#0b1120] border border-slate-800 text-xs text-slate-200 font-semibold"
          >
            <span className="inline-flex items-center gap-1.5">
              <Filter className="w-3.5 h-3.5 text-sky-400" />
              篩選條件（聯賽 / 盤口 / 正反 / 次數）
            </span>
            <span className="text-[11px] text-sky-400">
              {showMobileFilters ? '收起 ▲' : '展開 ▼'}
            </span>
          </button>

          {/* Filters: Always visible on Desktop, collapsible 2-col grid on Mobile */}
          <div
            className={`${
              showMobileFilters ? 'grid' : 'hidden'
            } md:flex grid-cols-2 md:flex-wrap items-center gap-2 text-xs`}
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
        </div>

        {loading || !data ? (
          <div className="py-12 text-center text-slate-400 text-xs">載入統計大表中...</div>
        ) : subTab === 'matrix' ? (
          <div className="space-y-4">
            {data.line_groups.length === 0 ? (
              <div className="py-10 text-center text-slate-500 text-xs">
                呢個篩選條件下未有紀錄，請放寬篩選或批次上傳更多截圖。
              </div>
            ) : (
              data.line_groups.map((grp) => (
                <div
                  key={grp.line}
                  className="bg-[#0b1120] border border-slate-800/90 rounded-xl overflow-hidden"
                >
                  {/* Group Header */}
                  <div className="px-3.5 py-2.5 bg-slate-900/95 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="px-2.5 py-0.5 rounded-md bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 num font-black text-xs">
                        讓球 [{grp.line}]
                      </span>
                      <span className="text-[11px] text-slate-400">
                        {grp.odds_count} 個賠率
                      </span>
                    </div>
                    <div className="flex items-center gap-2.5 text-xs num">
                      <span className="text-emerald-400 font-semibold">剔{grp.pass_total}</span>
                      <span className="text-rose-400 font-semibold">冇{grp.fail_total}</span>
                      {grp.push_total > 0 && (
                        <span className="text-amber-300">走{grp.push_total}</span>
                      )}
                      <span className="text-sky-300 font-bold">{grp.pass_rate_pct}%</span>
                    </div>
                  </div>

                  {/* Mobile Native Card Layout (< md): Zero horizontal scrolling! */}
                  <div className="md:hidden divide-y divide-slate-800/70">
                    {grp.entries.map((e) => (
                      <div
                        key={`m_${e.line}_${e.odds_str}`}
                        className={`p-3.5 space-y-2.5 ${e.significant ? 'bg-emerald-500/5' : ''}`}
                      >
                        {/* Top KPI Strip */}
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

                        {/* Secondary Stats Bar */}
                        <div className="flex items-center justify-between text-[11px] num text-slate-400 bg-slate-900/70 rounded-lg px-2.5 py-1.5">
                          <span>
                            過關率 <strong className="text-sky-300">{e.pass_rate_pct.toFixed(0)}%</strong>
                          </span>
                          <span>
                            ROI{' '}
                            <strong
                              className={
                                e.roi_pct > 0
                                  ? 'text-emerald-400'
                                  : e.roi_pct < 0
                                  ? 'text-rose-400'
                                  : 'text-slate-300'
                              }
                            >
                              {e.roi_pct >= 0 ? '+' : ''}
                              {e.roi_pct.toFixed(1)}%
                            </strong>
                          </span>
                          <span>
                            正 {e.zheng_pass}/{e.zheng_fail} · 反 {e.fan_pass}/{e.fan_fail}
                          </span>
                        </div>

                        {/* Full-width Pass / Fail / Push Teams */}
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

                  {/* Desktop Wide Table (>= md) */}
                  <div className="hidden md:block overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="text-slate-400 border-b border-slate-800/80">
                          <th className="py-2 px-3 text-left whitespace-nowrap">盤口 @ 賠率</th>
                          <th className="py-2 px-2 text-center whitespace-nowrap">剔 / 冇剔 / 走</th>
                          <th className="py-2 px-2 text-right whitespace-nowrap">過關率</th>
                          <th className="py-2 px-2 text-right whitespace-nowrap">ROI%</th>
                          <th className="py-2 px-3 text-left min-w-[230px]">✓ 剔（能過關）聯賽 & 球隊</th>
                          <th className="py-2 px-3 text-left min-w-[230px]">✗ 冇剔／劃走（不能過關）聯賽 & 球隊</th>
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
                            <td
                              className={`py-2.5 px-2 text-right num font-bold ${
                                e.roi_pct > 0
                                  ? 'text-emerald-400'
                                  : e.roi_pct < 0
                                  ? 'text-rose-400'
                                  : 'text-slate-400'
                              }`}
                            >
                              {e.roi_pct >= 0 ? '+' : ''}
                              {e.roi_pct.toFixed(1)}%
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
              ))
            )}
          </div>
        ) : subTab === 'leagues' ? (
          <>
            {/* Mobile League Cards */}
            <div className="md:hidden space-y-2">
              {data.league_summary.map((lg) => (
                <div
                  key={lg.league}
                  className="bg-[#0b1120] border border-slate-800 rounded-xl p-3 flex items-center justify-between gap-2 text-xs"
                >
                  <div>
                    <div className="font-bold text-slate-100">{lg.league}</div>
                    <div className="text-[11px] text-slate-400 num mt-0.5">
                      共 {lg.matches} 場 · 主過 {lg.home_win} · 客過 {lg.away_win}
                      {lg.push > 0 ? ` · 走 ${lg.push}` : ''}
                    </div>
                  </div>
                  <div className="text-right num text-xs shrink-0">
                    <div className="text-emerald-300 font-semibold">正 {lg.zheng}</div>
                    <div className="text-rose-300 font-semibold">反 {lg.fan}</div>
                  </div>
                </div>
              ))}
            </div>
            {/* Desktop League Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-slate-400 border-b border-slate-800">
                    <th className="py-2 text-left">聯賽</th>
                    <th className="py-2 text-right">總場數</th>
                    <th className="py-2 text-right">主過關</th>
                    <th className="py-2 text-right">客過關</th>
                    <th className="py-2 text-right">走盤</th>
                    <th className="py-2 text-right">標記「正」</th>
                    <th className="py-2 text-right">標記「反」</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {data.league_summary.map((lg) => (
                    <tr key={lg.league} className="hover:bg-slate-800/35">
                      <td className="py-2 font-semibold text-slate-100">{lg.league}</td>
                      <td className="py-2 text-right num text-slate-200">{lg.matches}</td>
                      <td className="py-2 text-right num text-emerald-400">{lg.home_win}</td>
                      <td className="py-2 text-right num text-sky-400">{lg.away_win}</td>
                      <td className="py-2 text-right num text-amber-300">{lg.push}</td>
                      <td className="py-2 text-right num text-emerald-300">{lg.zheng}</td>
                      <td className="py-2 text-right num text-rose-300">{lg.fan}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          <>
            {/* Mobile Raw Match Cards */}
            <div className="md:hidden space-y-2.5">
              {data.raw_records.map((r) => (
                <div
                  key={r.id}
                  className="bg-[#0b1120] border border-slate-800 rounded-xl p-3 space-y-2 text-xs"
                >
                  <div className="flex items-center justify-between text-[11px] text-slate-400">
                    <span>
                      {r.league} · <span className="num">{r.match_date}</span>
                    </span>
                    <div className="flex items-center gap-2">
                      {r.zheng_fan && (
                        <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-200 font-bold">
                          {r.zheng_fan}
                        </span>
                      )}
                      <button
                        onClick={() => handleDeleteRaw(r.id)}
                        className="text-slate-500 active:text-rose-400"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div
                      className={`p-2 rounded-lg border ${
                        r.result === 'HOME_WIN'
                          ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-200'
                          : r.result === 'PUSH'
                          ? 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                          : 'bg-slate-900/70 border-slate-800 text-slate-400'
                      }`}
                    >
                      <div className="font-bold truncate">主：{r.home_team}</div>
                      <div className="num text-[11px] mt-0.5">
                        [{r.home_line}] @{r.home_odds.toFixed(2)}{' '}
                        {r.result === 'HOME_WIN' ? '✓' : r.result === 'PUSH' ? '走' : ''}
                      </div>
                    </div>
                    <div
                      className={`p-2 rounded-lg border ${
                        r.result === 'AWAY_WIN'
                          ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-200'
                          : r.result === 'PUSH'
                          ? 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                          : 'bg-slate-900/70 border-slate-800 text-slate-400'
                      }`}
                    >
                      <div className="font-bold truncate">客：{r.away_team}</div>
                      <div className="num text-[11px] mt-0.5">
                        [{r.away_line}] @{r.away_odds.toFixed(2)}{' '}
                        {r.result === 'AWAY_WIN' ? '✓' : r.result === 'PUSH' ? '走' : ''}
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
            {/* Desktop Raw Match Table */}
            <div className="hidden md:block overflow-x-auto max-h-[500px] overflow-y-auto">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-[#0f172a]">
                  <tr className="text-slate-400 border-b border-slate-800">
                    <th className="py-2 text-left">日期</th>
                    <th className="py-2 text-left">聯賽</th>
                    <th className="py-2 text-left">對賽</th>
                    <th className="py-2 text-center">主盤口@賠</th>
                    <th className="py-2 text-center">客盤口@賠</th>
                    <th className="py-2 text-center">結果</th>
                    <th className="py-2 text-center">正/反</th>
                    <th className="py-2 text-right">刪除</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/50">
                  {data.raw_records.map((r) => (
                    <tr key={r.id} className="hover:bg-slate-800/35">
                      <td className="py-2 num text-slate-400 whitespace-nowrap">{r.match_date}</td>
                      <td className="py-2 text-slate-300 whitespace-nowrap">{r.league}</td>
                      <td className="py-2 text-slate-100 font-medium whitespace-nowrap">
                        {r.home_team} vs {r.away_team}
                      </td>
                      <td
                        className={`py-2 text-center num whitespace-nowrap ${
                          r.result === 'HOME_WIN' ? 'text-emerald-400 font-bold' : 'text-slate-400'
                        }`}
                      >
                        [{r.home_line}] @{r.home_odds.toFixed(2)} {r.result === 'HOME_WIN' ? '✓' : ''}
                      </td>
                      <td
                        className={`py-2 text-center num whitespace-nowrap ${
                          r.result === 'AWAY_WIN' ? 'text-emerald-400 font-bold' : 'text-slate-400'
                        }`}
                      >
                        [{r.away_line}] @{r.away_odds.toFixed(2)} {r.result === 'AWAY_WIN' ? '✓' : ''}
                      </td>
                      <td className="py-2 text-center">
                        {r.result === 'PUSH' ? (
                          <span className="text-amber-300 font-semibold">走盤</span>
                        ) : r.result === 'HOME_WIN' ? (
                          <span className="text-emerald-400 font-semibold">主過</span>
                        ) : (
                          <span className="text-sky-400 font-semibold">客過</span>
                        )}
                      </td>
                      <td className="py-2 text-center font-bold text-slate-200">{r.zheng_fan || '—'}</td>
                      <td className="py-2 text-right">
                        <button
                          onClick={() => handleDeleteRaw(r.id)}
                          className="p-1 text-slate-500 hover:text-rose-400 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5 inline" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
