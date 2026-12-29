import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Download,
  Filter,
  GitCompareArrows,
  HardDriveDownload,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Table2,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { api } from '../api';
import type {
  PatternDuplicatesAuditResponse,
  PatternRawRecord,
  PatternRecordCompareResponse,
  PatternRecordsListResponse,
} from '../types';
import { RawEvidenceDrawer } from './RawEvidenceDrawer';

const COMMON_LINES = [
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
];

function flipHandicapLine(line: string): string {
  const s = line.trim();
  if (!s || s === '0') return '0';
  return s
    .split('/')
    .map((p) => {
      if (p === '0') return '0';
      if (p.startsWith('+')) return `-${p.slice(1)}`;
      if (p.startsWith('-')) return `+${p.slice(1)}`;
      return `-${p}`;
    })
    .join('/');
}

interface EditDraft {
  match_date: string;
  kickoff_time: string;
  league: string;
  home_team: string;
  away_team: string;
  home_line: string;
  home_odds: string;
  away_line: string;
  away_odds: string;
  result: 'HOME_WIN' | 'AWAY_WIN' | 'PENDING';
  zheng_fan: '' | 'A' | 'B';
}

const emptyDraft = (): EditDraft => ({
  match_date: new Date().toISOString().slice(0, 10),
  kickoff_time: '',
  league: '',
  home_team: '',
  away_team: '',
  home_line: '0/-0.5',
  home_odds: '1.88',
  away_line: '0/+0.5',
  away_odds: '1.88',
  result: 'PENDING',
  zheng_fan: '',
});

export const MatchDataManagerView: React.FC = () => {
  // Filter state
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [league, setLeague] = useState('ALL');
  const [codeFilter, setCodeFilter] = useState('ALL');
  const [resultFilter, setResultFilter] = useState('ALL');
  const [lineFilter, setLineFilter] = useState('ALL');
  const [oddsInput, setOddsInput] = useState('');
  const [oddsFilter, setOddsFilter] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [sortBy, setSortBy] = useState('date_desc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);

  // Data state
  const [data, setData] = useState<PatternRecordsListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<{ tone: 'ok' | 'err'; msg: string } | null>(null);

  // Selection / Batch state
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [batchBusy, setBatchBusy] = useState(false);
  const [confirmBatchDel, setConfirmBatchDel] = useState(false);

  // Row edit / delete / create state
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState<EditDraft | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [confirmDelId, setConfirmDelId] = useState<number | null>(null);

  const [showCreate, setShowCreate] = useState(false);
  const [createDraft, setCreateDraft] = useState<EditDraft>(emptyDraft);
  const [creating, setCreating] = useState(false);
  const [cleaningZh, setCleaningZh] = useState(false);
  const [backingUp, setBackingUp] = useState(false);
  const [restoring, setRestoring] = useState(false);

  // Duplicate audit & safe 1-click merge cleanup state
  const [dupAudit, setDupAudit] = useState<PatternDuplicatesAuditResponse | null>(null);
  const [showDupPanel, setShowDupPanel] = useState(false);
  const [scanningDups, setScanningDups] = useState(false);
  const [cleaningDups, setCleaningDups] = useState(false);
  const [confirmCleanDups, setConfirmCleanDups] = useState(false);

  const loadDupAudit = useCallback(async (openPanel = false) => {
    setScanningDups(true);
    try {
      const res = await api.auditPatternDuplicates();
      setDupAudit(res);
      if (openPanel) {
        setShowDupPanel(true);
        setConfirmCleanDups(false);
        if (res.total_cleanable === 0) {
          showMsg('ok', '✅ 全面掃描完成：賽事庫同實戰戰績目前零重複紀錄！');
        }
      }
    } catch (err) {
      if (openPanel) {
        showMsg('err', err instanceof Error ? err.message : '重複掃描失敗');
      }
    } finally {
      setScanningDups(false);
    }
  }, []);

  useEffect(() => {
    loadDupAudit(false);
  }, [loadDupAudit]);

  const handleCleanupDuplicates = async () => {
    if (!confirmCleanDups) {
      setConfirmCleanDups(true);
      return;
    }
    setCleaningDups(true);
    try {
      const res = await api.cleanupPatternDuplicates();
      setConfirmCleanDups(false);
      showMsg(
        'ok',
        `🧹 健檢清理完成：合併 ${res.record_groups_merged} 組重複賽事（刪 ${res.records_removed} 筆）、清理 ${res.logs_removed} 筆重複戰績 ＋ ${res.orphan_logs_removed} 筆鬼影待補戰績${res.logs_synced_settled ? `、補齊 ${res.logs_synced_settled} 筆已完場戰績` : ''}${res.logs_relinked ? `、修復 ${res.logs_relinked} 筆連結` : ''}`
      );
      await Promise.all([loadRecords(), loadDupAudit(false)]);
      setShowDupPanel(false);
    } catch (err) {
      showMsg('err', err instanceof Error ? err.message : '合併清理失敗');
    } finally {
      setCleaningDups(false);
    }
  };

  const handleDownloadBackup = async () => {
    setBackingUp(true);
    try {
      const res = await api.downloadFullBackup();
      showMsg('ok', `💾 雲端完整備份已下載：${res.filename} (${res.sizeKb} KB · 全程零鎖庫零影響)`);
    } catch (err) {
      showMsg('err', err instanceof Error ? err.message : '備份失敗');
    } finally {
      setBackingUp(false);
    }
  };

  const handleRestoreFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setRestoring(true);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Record<string, unknown>;
      const res = await api.restoreFullBackup(parsed, 'merge');
      showMsg(
        'ok',
        `♻️ 已安全合併還原備份（新增補回 ${res.inserted} 場 · 還原更新 ${res.updated} 場，不刪新資料）`
      );
      loadRecords();
    } catch (err) {
      showMsg('err', err instanceof Error ? err.message : '還原備份失敗，請確認揀咗 PitchQuant 備份 JSON 檔');
    } finally {
      setRestoring(false);
    }
  };

  // Same-odds historical comparison drawer state
  const [compareId, setCompareId] = useState<number | null>(null);
  const [compareBeforeOnly, setCompareBeforeOnly] = useState(false);
  const [compareData, setCompareData] = useState<PatternRecordCompareResponse | null>(null);
  const [compareLoading, setCompareLoading] = useState(false);

  const fetchCompare = useCallback(async (id: number, beforeOnly: boolean) => {
    setCompareLoading(true);
    try {
      const res = await api.comparePatternRecord(id, beforeOnly);
      setCompareData(res);
    } catch (err) {
      showMsg('err', err instanceof Error ? err.message : '載入同盤對比失敗');
    } finally {
      setCompareLoading(false);
    }
  }, []);

  const handleToggleCompare = (id: number) => {
    if (compareId === id) {
      setCompareId(null);
      setCompareData(null);
      return;
    }
    setCompareId(id);
    setCompareData(null);
    fetchCompare(id, compareBeforeOnly);
  };

  const handleSwitchCompareScope = (beforeOnly: boolean) => {
    setCompareBeforeOnly(beforeOnly);
    if (compareId !== null) {
      fetchCompare(compareId, beforeOnly);
    }
  };

  // Debounce text inputs
  useEffect(() => {
    const t = setTimeout(() => {
      setSearchQuery(searchInput);
      setPage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [searchInput]);

  useEffect(() => {
    const t = setTimeout(() => {
      setOddsFilter(oddsInput);
      setPage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [oddsInput]);

  const showMsg = (tone: 'ok' | 'err', msg: string) => {
    setToast({ tone, msg });
  };

  const loadRecords = useCallback(() => {
    setLoading(true);
    api
      .listPatternRecords({
        search: searchQuery,
        league,
        code: codeFilter,
        result_filter: resultFilter,
        line: lineFilter,
        odds: oddsFilter,
        date_from: dateFrom,
        date_to: dateTo,
        sort_by: sortBy,
        page,
        page_size: pageSize,
      })
      .then((res) => {
        setData(res);
        setSelectedIds([]);
        setConfirmBatchDel(false);
      })
      .catch((err) => {
        showMsg('err', err instanceof Error ? err.message : '載入資料失敗');
      })
      .finally(() => setLoading(false));
  }, [searchQuery, league, codeFilter, resultFilter, lineFilter, oddsFilter, dateFrom, dateTo, sortBy, page, pageSize]);

  useEffect(() => {
    loadRecords();
  }, [loadRecords]);

  const activeFilterCount = useMemo(() => {
    let n = 0;
    if (searchQuery.trim()) n++;
    if (league !== 'ALL') n++;
    if (codeFilter !== 'ALL') n++;
    if (resultFilter !== 'ALL') n++;
    if (lineFilter !== 'ALL') n++;
    if (oddsFilter.trim()) n++;
    if (dateFrom) n++;
    if (dateTo) n++;
    return n;
  }, [searchQuery, league, codeFilter, resultFilter, lineFilter, oddsFilter, dateFrom, dateTo]);

  const resetFilters = () => {
    setSearchInput('');
    setSearchQuery('');
    setLeague('ALL');
    setCodeFilter('ALL');
    setResultFilter('ALL');
    setLineFilter('ALL');
    setOddsInput('');
    setOddsFilter('');
    setDateFrom('');
    setDateTo('');
    setSortBy('date_desc');
    setPage(1);
  };

  const records = data?.records || [];
  const allVisibleSelected =
    records.length > 0 && records.every((r) => selectedIds.includes(r.id));

  const toggleSelectAll = () => {
    if (allVisibleSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(records.map((r) => r.id));
    }
    setConfirmBatchDel(false);
  };

  const toggleSelectOne = (id: number) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
    setConfirmBatchDel(false);
  };

  const handleQuickCode = async (r: PatternRawRecord, tag: 'A' | 'B') => {
    const nextCode = r.zheng_fan === tag ? 'CLEAR' : tag;
    const optimistic = nextCode === 'CLEAR' ? null : nextCode;
    setData((prev) =>
      prev
        ? {
            ...prev,
            records: prev.records.map((x) =>
              x.id === r.id ? { ...x, zheng_fan: optimistic } : x
            ),
          }
        : prev
    );
    try {
      await api.settlePatternRecord(r.id, r.result, nextCode);
      loadRecords();
    } catch (err) {
      showMsg('err', err instanceof Error ? err.message : '修改 A/B 失敗');
      loadRecords();
    }
  };

  const handleQuickResult = async (
    r: PatternRawRecord,
    nextResult: 'HOME_WIN' | 'AWAY_WIN' | 'PENDING'
  ) => {
    if (r.result === nextResult) return;
    setData((prev) =>
      prev
        ? {
            ...prev,
            records: prev.records.map((x) =>
              x.id === r.id ? { ...x, result: nextResult } : x
            ),
          }
        : prev
    );
    try {
      const res = await api.settlePatternRecord(r.id, nextResult, r.zheng_fan || null);
      const fb = (res as { cycle_feedback?: { message?: string } })?.cycle_feedback;
      if (fb?.message) {
        showMsg('ok', fb.message);
      }
      loadRecords();
    } catch (err) {
      showMsg('err', err instanceof Error ? err.message : '修改賽果失敗');
      loadRecords();
    }
  };

  const startEdit = (r: PatternRawRecord) => {
    setEditingId(r.id);
    setConfirmDelId(null);
    setEditDraft({
      match_date: r.match_date || '',
      kickoff_time: r.kickoff_time || '',
      league: r.league || '',
      home_team: r.home_team || '',
      away_team: r.away_team || '',
      home_line: r.home_line || '',
      home_odds: Number(r.home_odds).toFixed(2),
      away_line: r.away_line || '',
      away_odds: Number(r.away_odds).toFixed(2),
      result: (r.result === 'HOME_WIN' || r.result === 'AWAY_WIN' ? r.result : 'PENDING'),
      zheng_fan: r.zheng_fan === 'A' ? 'A' : r.zheng_fan === 'B' ? 'B' : '',
    });
  };

  const saveEdit = async () => {
    if (!editingId || !editDraft) return;
    const ho = parseFloat(editDraft.home_odds);
    const ao = parseFloat(editDraft.away_odds);
    if (!Number.isFinite(ho) || !Number.isFinite(ao)) {
      showMsg('err', '請輸入有效主客賠率數字');
      return;
    }
    setSavingEdit(true);
    try {
      await api.updatePatternRecord(editingId, {
        match_date: editDraft.match_date.trim(),
        kickoff_time: editDraft.kickoff_time.trim() || null,
        league: editDraft.league.trim(),
        home_team: editDraft.home_team.trim(),
        away_team: editDraft.away_team.trim(),
        home_line: editDraft.home_line.trim(),
        home_odds: ho,
        away_line: editDraft.away_line.trim(),
        away_odds: ao,
        result: editDraft.result,
        zheng_fan: editDraft.zheng_fan || 'CLEAR',
      });
      setEditingId(null);
      setEditDraft(null);
      showMsg('ok', '✓ 賽事資料已更新並即時生效');
      loadRecords();
    } catch (err) {
      showMsg('err', err instanceof Error ? err.message : '儲存失敗');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDeleteOne = async (id: number) => {
    if (confirmDelId !== id) {
      setConfirmDelId(id);
      return;
    }
    setConfirmDelId(null);
    setData((prev) =>
      prev ? { ...prev, records: prev.records.filter((r) => r.id !== id) } : prev
    );
    try {
      await api.deletePatternRecord(id);
      showMsg('ok', '已刪除該場賽事紀錄');
      loadRecords();
    } catch (err) {
      showMsg('err', err instanceof Error ? err.message : '刪除失敗');
      loadRecords();
    }
  };

  const handleBatchAction = async (action: 'SET_A' | 'SET_B' | 'CLEAR_CODE' | 'DELETE') => {
    if (selectedIds.length === 0) return;
    if (action === 'DELETE' && !confirmBatchDel) {
      setConfirmBatchDel(true);
      return;
    }
    setBatchBusy(true);
    try {
      const res = await api.batchPatternRecords(selectedIds, action);
      const label =
        action === 'SET_A'
          ? '改為 A 盤'
          : action === 'SET_B'
          ? '改為 B 盤'
          : action === 'CLEAR_CODE'
          ? '清除 A/B 標記'
          : '刪除';
      showMsg('ok', `✓ 已批量${label} ${res.affected} 場賽事`);
      setSelectedIds([]);
      setConfirmBatchDel(false);
      loadRecords();
    } catch (err) {
      showMsg('err', err instanceof Error ? err.message : '批量操作失敗');
    } finally {
      setBatchBusy(false);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const ho = parseFloat(createDraft.home_odds);
    const ao = parseFloat(createDraft.away_odds);
    if (!Number.isFinite(ho) || !Number.isFinite(ao)) {
      showMsg('err', '請輸入有效主客賠率');
      return;
    }
    setCreating(true);
    try {
      await api.createPatternRecord({
        match_date: createDraft.match_date.trim(),
        kickoff_time: createDraft.kickoff_time.trim() || null,
        league: createDraft.league.trim(),
        home_team: createDraft.home_team.trim(),
        away_team: createDraft.away_team.trim(),
        home_line: createDraft.home_line.trim(),
        home_odds: ho,
        away_line: createDraft.away_line.trim(),
        away_odds: ao,
        result: createDraft.result,
        zheng_fan: createDraft.zheng_fan || null,
      });
      setShowCreate(false);
      setCreateDraft(emptyDraft());
      showMsg('ok', '✓ 已新增賽事到資料庫');
      setPage(1);
      loadRecords();
    } catch (err) {
      showMsg('err', err instanceof Error ? err.message : '新增失敗');
    } finally {
      setCreating(false);
    }
  };

  const handleCleanChinese = async () => {
    setCleaningZh(true);
    try {
      const res = await api.cleanChinesePatterns();
      showMsg(
        'ok',
        `🧹 中文校對完成：修正 ${res.fixed} 筆錯字、移除 ${res.deleted} 筆亂碼、合併 ${res.merged} 筆重複`
      );
      loadRecords();
    } catch (err) {
      showMsg('err', err instanceof Error ? err.message : '校對失敗');
    } finally {
      setCleaningZh(false);
    }
  };

  const renderLeagueOptions = () => {
    const leagues = data?.available_leagues || [];
    const counts = data?.available_league_counts || {};
    const popular = leagues.filter((lg) => (counts[lg] ?? 0) >= 5);
    const others = leagues.filter((lg) => (counts[lg] ?? 0) < 5);
    return (
      <>
        <option value="ALL">全部聯賽 ({leagues.length})</option>
        {popular.length > 0 && (
          <optgroup label={`熱門聯賽 · ≥5場 (${popular.length})`}>
            {popular.map((lg) => (
              <option key={lg} value={lg}>
                {lg} ({counts[lg]}場)
              </option>
            ))}
          </optgroup>
        )}
        {others.length > 0 && (
          <optgroup label={`其他聯賽 / 盃賽 (${others.length})`}>
            {others.map((lg) => (
              <option key={lg} value={lg}>
                {lg} ({counts[lg] ?? 0}場)
              </option>
            ))}
          </optgroup>
        )}
      </>
    );
  };

  return (
    <div className="space-y-4">
      {/* Header & Top Actions */}
      <div className="bg-gradient-to-br from-[#142033] via-[#121826] to-[#0d1320] border border-slate-800 rounded-2xl p-4 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base sm:text-lg font-black text-slate-100 inline-flex items-center gap-2">
              <Table2 className="w-5 h-5 text-emerald-400" /> 賽事資料庫管理
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              全方位篩選、1 撳修改 A/B 盤與勝負、修正 OCR 錯字／賠率、手動新增或批量整理
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setShowCreate((v) => !v)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs cursor-pointer touch-manipulation transition"
            >
              <Plus className="w-3.5 h-3.5" /> 新增賽事
            </button>
            <button
              type="button"
              onClick={handleCleanChinese}
              disabled={cleaningZh}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-300 font-bold text-xs cursor-pointer touch-manipulation transition"
            >
              <Sparkles className="w-3.5 h-3.5" /> {cleaningZh ? '校對中...' : '校對中文'}
            </button>
            <button
              type="button"
              onClick={() => (showDupPanel ? setShowDupPanel(false) : loadDupAudit(true))}
              disabled={scanningDups}
              title="全面掃描變盤重複、跨午夜差1日、OCR錯字重複及重複實戰戰績"
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border font-bold text-xs cursor-pointer touch-manipulation transition ${
                (dupAudit?.total_cleanable ?? 0) > 0
                  ? 'bg-rose-500/20 hover:bg-rose-500/30 border-rose-400/60 text-rose-200'
                  : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200'
              }`}
            >
              <GitCompareArrows className="w-3.5 h-3.5" />
              {scanningDups
                ? '掃描中...'
                : (dupAudit?.total_cleanable ?? 0) > 0
                  ? `查重複 (${dupAudit?.total_cleanable})`
                  : '查重複'}
            </button>
            <button
              type="button"
              onClick={handleDownloadBackup}
              disabled={backingUp}
              title="唯讀即時快照下載雲端完整資料庫（唔影響你改資料同正常運行）"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/50 text-sky-200 font-black text-xs cursor-pointer touch-manipulation transition"
            >
              <HardDriveDownload className="w-3.5 h-3.5" /> {backingUp ? '備份中...' : '備份資料庫'}
            </button>
            <label
              title="揀返之前下載嘅 JSON 備份檔，安全合併補回資料"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-bold text-xs cursor-pointer touch-manipulation transition"
            >
              <Upload className="w-3.5 h-3.5" /> {restoring ? '還原中...' : '還原'}
              <input
                type="file"
                accept=".json,application/json"
                onChange={handleRestoreFile}
                disabled={restoring}
                className="hidden"
              />
            </label>
            <a
              href="/api/patterns/export"
              download="pitchquant_pattern_matrix.csv"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-bold text-xs"
            >
              <Download className="w-3.5 h-3.5" /> CSV
            </a>
            <button
              type="button"
              onClick={loadRecords}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-bold text-xs cursor-pointer touch-manipulation"
              title="重新整理"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* Live Filtered KPI Strip */}
        {data && (
          <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 text-center num">
            <div className="bg-[#0a0e17] border border-slate-800 rounded-xl p-2">
              <div className="text-[10px] text-slate-400">符合篩選 / 總數</div>
              <div className="text-sm font-black text-slate-100 mt-0.5">
                {data.filtered_total.toLocaleString()}
                <span className="text-slate-500 text-[11px] font-semibold">
                  /{data.total.toLocaleString()}
                </span>
              </div>
            </div>
            <div className="bg-[#0a0e17] border border-emerald-500/25 rounded-xl p-2">
              <div className="text-[10px] text-emerald-400">主勝 ✓</div>
              <div className="text-sm font-black text-emerald-300 mt-0.5">{data.summary.home_win}</div>
            </div>
            <div className="bg-[#0a0e17] border border-sky-500/25 rounded-xl p-2">
              <div className="text-[10px] text-sky-400">客勝 ✓</div>
              <div className="text-sm font-black text-sky-300 mt-0.5">{data.summary.away_win}</div>
            </div>
            <div className="bg-[#0a0e17] border border-amber-500/30 rounded-xl p-2">
              <div className="text-[10px] text-amber-300">🅰️ A 盤</div>
              <div className="text-sm font-black text-amber-200 mt-0.5">{data.summary.code_a}</div>
            </div>
            <div className="bg-[#0a0e17] border border-violet-500/30 rounded-xl p-2">
              <div className="text-[10px] text-violet-300">🅱️ B 盤</div>
              <div className="text-sm font-black text-violet-200 mt-0.5">{data.summary.code_b}</div>
            </div>
            <div className="bg-[#0a0e17] border border-slate-800 rounded-xl p-2">
              <div className="text-[10px] text-slate-400">未標 / 待補</div>
              <div className="text-sm font-black text-slate-300 mt-0.5">
                {data.summary.unlabeled}
                <span className="text-slate-500 text-[11px]"> · {data.summary.pending}</span>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Toast Feedback */}
      {toast && (
        <div
          className={`px-3.5 py-2.5 rounded-xl border text-xs font-bold flex items-center justify-between gap-2 ${
            toast.tone === 'ok'
              ? 'bg-emerald-500/15 border-emerald-500/45 text-emerald-100'
              : 'bg-rose-500/15 border-rose-500/45 text-rose-100'
          }`}
        >
          <span>{toast.msg}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="p-1 rounded hover:bg-white/10 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Duplicate Audit & One-Click Safe Merge Drawer */}
      {showDupPanel && dupAudit && (
        <div className="bg-[#121826] border border-rose-500/40 rounded-2xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-black text-rose-200 inline-flex items-center gap-1.5">
                <GitCompareArrows className="w-4 h-4 text-rose-400" />
                重複賽事全面審查（賽事庫 ＋ 實戰戰績）
              </h3>
              <p className="text-[11px] text-slate-400 mt-0.5">
                自動偵測變盤重複、跨午夜差 1 日、OCR 隊名錯字及重複戰績；合併時優先保留已完場賽果、A/B 標記、開波時間與原凍結預測。
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {dupAudit.total_cleanable > 0 && (
                <>
                  <button
                    type="button"
                    onClick={handleCleanupDuplicates}
                    disabled={cleaningDups}
                    className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-xl font-black text-xs cursor-pointer touch-manipulation transition ${
                      confirmCleanDups
                        ? 'bg-rose-500 hover:bg-rose-400 text-slate-950'
                        : 'bg-amber-500 hover:bg-amber-400 text-slate-950'
                    }`}
                  >
                    {cleaningDups
                      ? '合併清理中...'
                      : confirmCleanDups
                        ? `再撳確認清理（移除 ${dupAudit.total_cleanable} 筆重複）`
                        : `一鍵合併清理 (${dupAudit.total_cleanable} 筆)`}
                  </button>
                  {confirmCleanDups && (
                    <button
                      type="button"
                      onClick={() => setConfirmCleanDups(false)}
                      className="px-2 py-1.5 rounded-xl bg-slate-800 text-slate-300 text-xs font-bold cursor-pointer"
                    >
                      取消
                    </button>
                  )}
                </>
              )}
              <button
                type="button"
                onClick={() => setShowDupPanel(false)}
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center num text-xs">
            <div className="bg-[#0a0e17] border border-slate-800 rounded-xl p-2">
              <div className="text-[10px] text-slate-400">重複賽事組數</div>
              <div className="font-black text-rose-300 mt-0.5">{dupAudit.record_duplicate_groups} 組</div>
            </div>
            <div className="bg-[#0a0e17] border border-slate-800 rounded-xl p-2">
              <div className="text-[10px] text-slate-400">多出賽事紀錄</div>
              <div className="font-black text-amber-300 mt-0.5">
                {dupAudit.extra_records} 筆
                {dupAudit.pending_extra_records > 0 && (
                  <span className="text-[10px] text-rose-400">（含 {dupAudit.pending_extra_records} 待補）</span>
                )}
              </div>
            </div>
            <div className="bg-[#0a0e17] border border-slate-800 rounded-xl p-2">
              <div className="text-[10px] text-slate-400">重複／殘留戰績</div>
              <div className="font-black text-sky-300 mt-0.5">{dupAudit.extra_logs} 筆</div>
            </div>
            <div className="bg-[#0a0e17] border border-slate-800 rounded-xl p-2">
              <div className="text-[10px] text-slate-400">可一次清理總計</div>
              <div className="font-black text-emerald-300 mt-0.5">{dupAudit.total_cleanable} 筆</div>
            </div>
          </div>

          {dupAudit.total_cleanable === 0 ? (
            <div className="py-5 text-center text-xs text-emerald-300 bg-[#0a0e17] border border-emerald-500/30 rounded-xl">
              ✅ 資料庫好乾淨！目前搵唔到任何重複賽事或重複實戰戰績。
            </div>
          ) : (
            <div className="space-y-2 max-h-[380px] overflow-y-auto pr-1">
              {dupAudit.record_groups.map((grp, gi) => (
                <div
                  key={`${grp.keep.id}-${gi}`}
                  className="bg-[#0a0e17] border border-slate-800 rounded-xl p-3 space-y-1.5 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="font-bold text-slate-200">
                      {grp.merged_preview.league} ·{' '}
                      <span className="num text-slate-300">
                        {grp.merged_preview.match_date} {grp.merged_preview.kickoff_time || ''}
                      </span>
                    </span>
                    <div className="flex flex-wrap gap-1">
                      {grp.reason_labels.map((lbl) => (
                        <span
                          key={lbl}
                          className="px-1.5 py-0.5 rounded-md bg-rose-500/15 border border-rose-500/40 text-rose-200 text-[10px] font-bold"
                        >
                          {lbl}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className="px-2 py-1.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-200 flex flex-wrap items-center justify-between gap-1">
                    <span>
                      <span className="font-black mr-1.5">✓ 保留 #{grp.keep.id}</span>
                      {grp.merged_preview.home_team} vs {grp.merged_preview.away_team}
                      <span className="num text-emerald-300/90 ml-1.5">
                        [{grp.keep.home_line}]@{grp.keep.home_odds.toFixed(2)}/{grp.keep.away_odds.toFixed(2)}
                      </span>
                    </span>
                    <span className="text-[10px] font-bold">
                      {grp.keep.result === 'PENDING' ? '待補錄' : grp.keep.result === 'HOME_WIN' ? '主勝' : '客勝'}
                      {grp.merged_preview.zheng_fan ? ` · ${grp.merged_preview.zheng_fan}盤` : ''}
                    </span>
                  </div>
                  {grp.drops.map((d) => (
                    <div
                      key={d.id}
                      className="px-2 py-1 rounded-lg bg-rose-500/10 border border-rose-500/25 text-rose-200/90 flex flex-wrap items-center justify-between gap-1 text-[11px]"
                    >
                      <span>
                        <span className="font-bold mr-1.5">✕ 合併移除 #{d.id}</span>
                        <span className="num text-slate-400 mr-1.5">
                          {d.match_date} {d.kickoff_time || ''}
                        </span>
                        {d.home_team} vs {d.away_team}
                        <span className="num ml-1.5">
                          [{d.home_line}]@{d.home_odds.toFixed(2)}/{d.away_odds.toFixed(2)}
                        </span>
                      </span>
                      <span className="text-[10px] text-slate-400">
                        {d.result === 'PENDING' ? '待補錄' : d.result === 'HOME_WIN' ? '主勝' : '客勝'}
                        {d.zheng_fan ? ` · ${d.zheng_fan}盤` : ''}
                      </span>
                    </div>
                  ))}
                </div>
              ))}
              {dupAudit.log_groups.length > 0 && (
                <div className="bg-[#0a0e17] border border-sky-500/30 rounded-xl p-3 space-y-1 text-xs">
                  <div className="font-bold text-sky-300">
                    實戰戰績重複組（{dupAudit.log_groups.length} 組，將保留最早原凍結預測）
                  </div>
                  {dupAudit.log_groups.map((lg) => (
                    <div key={lg.keep_id} className="text-[11px] text-slate-300">
                      <span className="num text-slate-400 mr-1.5">{lg.match_date}</span>
                      {lg.home_team} vs {lg.away_team}（保留 Log #{lg.keep_id}，移除 #{lg.drop_ids.join(', #')}）
                    </div>
                  ))}
                </div>
              )}
              {(dupAudit.ghost_pending_logs?.length ?? 0) > 0 && (
                <div className="bg-[#0a0e17] border border-amber-500/35 rounded-xl p-3 space-y-1 text-xs">
                  <div className="font-bold text-amber-300">
                    👻 殘留「待補錄賽果」鬼影戰績（{dupAudit.ghost_pending_logs?.length} 筆 · 賽事庫已刪除或走盤，將自動清除）
                  </div>
                  {dupAudit.ghost_pending_logs?.map((gl) => (
                    <div key={gl.id} className="text-[11px] text-slate-300 flex flex-wrap items-center justify-between gap-1">
                      <span>
                        <span className="num text-slate-400 mr-1.5">
                          {gl.match_date} {gl.kickoff_time || ''}
                        </span>
                        {gl.league} · {gl.home_team} vs {gl.away_team} [{gl.home_line}]
                      </span>
                      <span className="text-[10px] text-amber-300/90">{gl.reason}</span>
                    </div>
                  ))}
                </div>
              )}
              {(dupAudit.desync_settled_logs?.length ?? 0) > 0 && (
                <div className="bg-[#0a0e17] border border-emerald-500/35 rounded-xl p-3 space-y-1 text-xs">
                  <div className="font-bold text-emerald-300">
                    🔄 已完場但戰績漏同步（{dupAudit.desync_settled_logs?.length} 筆 · 將自動補錄賽果計分）
                  </div>
                  {dupAudit.desync_settled_logs?.map((dl) => (
                    <div key={dl.id} className="text-[11px] text-slate-300">
                      <span className="num text-slate-400 mr-1.5">{dl.match_date}</span>
                      {dl.home_team} vs {dl.away_team} → {dl.actual_result === 'HOME_WIN' ? '主勝' : '客勝'}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Manual Create Form */}
      {showCreate && (
        <form
          onSubmit={handleCreate}
          className="bg-[#121826] border border-emerald-500/40 rounded-2xl p-4 space-y-3"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-black text-emerald-300 inline-flex items-center gap-1.5">
              <Plus className="w-4 h-4" /> 手動新增 1 場馬會讓球賽事
            </h3>
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="text-slate-400 hover:text-slate-200 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
            <input
              type="date"
              required
              value={createDraft.match_date}
              onChange={(e) => setCreateDraft({ ...createDraft, match_date: e.target.value })}
              className="bg-[#0a0e17] border border-slate-700 rounded-lg px-2.5 py-2 text-slate-100 num"
            />
            <input
              type="text"
              placeholder="開波時間 (如 22:00)"
              value={createDraft.kickoff_time}
              onChange={(e) => setCreateDraft({ ...createDraft, kickoff_time: e.target.value })}
              className="bg-[#0a0e17] border border-slate-700 rounded-lg px-2.5 py-2 text-slate-100 num"
            />
            <input
              type="text"
              required
              list="pq_league_datalist"
              placeholder="聯賽名稱 (如 西班牙盃)"
              value={createDraft.league}
              onChange={(e) => setCreateDraft({ ...createDraft, league: e.target.value })}
              className="col-span-2 bg-[#0a0e17] border border-slate-700 rounded-lg px-2.5 py-2 text-slate-100"
            />
            <datalist id="pq_league_datalist">
              {(data?.available_leagues || []).map((lg) => (
                <option key={lg} value={lg} />
              ))}
            </datalist>
            <input
              type="text"
              required
              placeholder="主隊名稱"
              value={createDraft.home_team}
              onChange={(e) => setCreateDraft({ ...createDraft, home_team: e.target.value })}
              className="bg-[#0a0e17] border border-slate-700 rounded-lg px-2.5 py-2 text-slate-100"
            />
            <input
              type="text"
              required
              placeholder="客隊名稱"
              value={createDraft.away_team}
              onChange={(e) => setCreateDraft({ ...createDraft, away_team: e.target.value })}
              className="bg-[#0a0e17] border border-slate-700 rounded-lg px-2.5 py-2 text-slate-100"
            />
            <div className="flex gap-1.5">
              <select
                value={createDraft.home_line}
                onChange={(e) =>
                  setCreateDraft({
                    ...createDraft,
                    home_line: e.target.value,
                    away_line: flipHandicapLine(e.target.value),
                  })
                }
                className="w-1/2 bg-[#0a0e17] border border-slate-700 rounded-lg px-2 py-2 text-slate-100 num"
              >
                {COMMON_LINES.map((ln) => (
                  <option key={ln} value={ln}>
                    主[{ln}]
                  </option>
                ))}
              </select>
              <input
                type="number"
                step="0.01"
                required
                placeholder="主賠率"
                value={createDraft.home_odds}
                onChange={(e) => setCreateDraft({ ...createDraft, home_odds: e.target.value })}
                className="w-1/2 bg-[#0a0e17] border border-slate-700 rounded-lg px-2 py-2 text-slate-100 num"
              />
            </div>
            <div className="flex gap-1.5">
              <input
                type="text"
                required
                placeholder="客盤口"
                value={createDraft.away_line}
                onChange={(e) => setCreateDraft({ ...createDraft, away_line: e.target.value })}
                className="w-1/2 bg-[#0a0e17] border border-slate-700 rounded-lg px-2 py-2 text-slate-100 num"
              />
              <input
                type="number"
                step="0.01"
                required
                placeholder="客賠率"
                value={createDraft.away_odds}
                onChange={(e) => setCreateDraft({ ...createDraft, away_odds: e.target.value })}
                className="w-1/2 bg-[#0a0e17] border border-slate-700 rounded-lg px-2 py-2 text-slate-100 num"
              />
            </div>
            <select
              value={createDraft.result}
              onChange={(e) =>
                setCreateDraft({
                  ...createDraft,
                  result: e.target.value as 'HOME_WIN' | 'AWAY_WIN' | 'PENDING',
                })
              }
              className="bg-[#0a0e17] border border-slate-700 rounded-lg px-2.5 py-2 text-slate-100"
            >
              <option value="PENDING">待補錄 (未開波)</option>
              <option value="HOME_WIN">主勝出 ✓</option>
              <option value="AWAY_WIN">客勝出 ✓</option>
            </select>
            <select
              value={createDraft.zheng_fan}
              onChange={(e) =>
                setCreateDraft({
                  ...createDraft,
                  zheng_fan: e.target.value as '' | 'A' | 'B',
                })
              }
              className="bg-[#0a0e17] border border-slate-700 rounded-lg px-2.5 py-2 text-slate-100"
            >
              <option value="">A/B 未標記</option>
              <option value="A">🅰️ A 盤</option>
              <option value="B">🅱️ B 盤</option>
            </select>
            <button
              type="submit"
              disabled={creating}
              className="col-span-2 px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-black cursor-pointer"
            >
              {creating ? '儲存中...' : '確認新增入庫'}
            </button>
          </div>
        </form>
      )}

      {/* Comprehensive Multi-Filter Bar */}
      <div className="bg-[#121826] border border-slate-800 rounded-2xl p-3.5 sm:p-4 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex items-center gap-1.5 text-xs font-black text-slate-200">
            <Filter className="w-3.5 h-3.5 text-sky-400" />
            篩選條件
            {activeFilterCount > 0 && (
              <span className="px-1.5 py-0.5 rounded-full bg-sky-500/20 text-sky-300 text-[10px] num">
                {activeFilterCount} 項啟用中
              </span>
            )}
          </div>
          {activeFilterCount > 0 && (
            <button
              type="button"
              onClick={resetFilters}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] font-bold cursor-pointer touch-manipulation"
            >
              <RotateCcw className="w-3 h-3" /> 重設全部篩選
            </button>
          )}
        </div>

        {/* Filter Row 1: Search, League, Odds */}
        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
          <div className="relative sm:col-span-5">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="搜尋球隊、聯賽、日期或盤口（如 西班牙盃、曼城、1.88...）"
              className="w-full bg-[#0a0e17] border border-slate-700 rounded-xl pl-8 pr-3 py-2 text-xs text-slate-100 placeholder:text-slate-500"
            />
          </div>
          <select
            value={league}
            onChange={(e) => {
              setLeague(e.target.value);
              setPage(1);
            }}
            className="sm:col-span-4 bg-[#0a0e17] border border-slate-700 rounded-xl px-2.5 py-2 text-xs text-slate-100"
          >
            {renderLeagueOptions()}
          </select>
          <input
            type="text"
            inputMode="decimal"
            value={oddsInput}
            onChange={(e) => setOddsInput(e.target.value)}
            placeholder="指定賠率 (如 1.88)"
            className="sm:col-span-3 bg-[#0a0e17] border border-slate-700 rounded-xl px-3 py-2 text-xs num text-slate-100 placeholder:text-slate-500"
          />
        </div>

        {/* Filter Row 2: Line, A/B, Result, Date Range, Sort */}
        <div className="grid grid-cols-2 sm:grid-cols-6 gap-2">
          <select
            value={lineFilter}
            onChange={(e) => {
              setLineFilter(e.target.value);
              setPage(1);
            }}
            className="bg-[#0a0e17] border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs num text-slate-100"
          >
            <option value="ALL">全部讓球盤口</option>
            {(data?.available_lines || []).map((ln) => (
              <option key={ln} value={ln}>
                [{ln}]
              </option>
            ))}
          </select>

          <select
            value={codeFilter}
            onChange={(e) => {
              setCodeFilter(e.target.value);
              setPage(1);
            }}
            className="bg-[#0a0e17] border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-slate-100"
          >
            <option value="ALL">全部 A / B</option>
            <option value="A">🅰️ 只睇 A 盤</option>
            <option value="B">🅱️ 只睇 B 盤</option>
            <option value="UNLABELED">⏳ 只睇未標記</option>
          </select>

          <select
            value={resultFilter}
            onChange={(e) => {
              setResultFilter(e.target.value);
              setPage(1);
            }}
            className="bg-[#0a0e17] border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-slate-100"
          >
            <option value="ALL">全部賽果狀態</option>
            <option value="DECIDED">已完場（主勝+客勝）</option>
            <option value="HOME_WIN">只睇主勝 ✓</option>
            <option value="AWAY_WIN">只睇客勝 ✓</option>
            <option value="PENDING">待補錄 (PENDING)</option>
          </select>

          <input
            type="date"
            value={dateFrom}
            onChange={(e) => {
              setDateFrom(e.target.value);
              setPage(1);
            }}
            title="開始日期"
            className="bg-[#0a0e17] border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs num text-slate-200"
          />

          <input
            type="date"
            value={dateTo}
            onChange={(e) => {
              setDateTo(e.target.value);
              setPage(1);
            }}
            title="結束日期"
            className="bg-[#0a0e17] border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs num text-slate-200"
          />

          <select
            value={sortBy}
            onChange={(e) => {
              setSortBy(e.target.value);
              setPage(1);
            }}
            className="bg-[#0a0e17] border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-slate-100"
          >
            <option value="date_desc">排序：日期新 → 舊</option>
            <option value="date_asc">排序：日期舊 → 新</option>
            <option value="league">排序：按聯賽名稱</option>
            <option value="odds_desc">排序：高賠率優先</option>
          </select>
        </div>
      </div>

      {/* Batch Action Bar (appears when rows are checked) */}
      {selectedIds.length > 0 && (
        <div className="bg-sky-500/12 border border-sky-500/40 rounded-2xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs sticky top-16 z-10 backdrop-blur">
          <div className="font-black text-sky-200 num">
            已勾選 {selectedIds.length} 場賽事
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={batchBusy}
              onClick={() => handleBatchAction('SET_A')}
              className="px-2.5 py-1.5 rounded-lg bg-amber-500/25 hover:bg-amber-500/35 border border-amber-400/50 text-amber-200 font-black cursor-pointer touch-manipulation"
            >
              批量標 A 盤
            </button>
            <button
              type="button"
              disabled={batchBusy}
              onClick={() => handleBatchAction('SET_B')}
              className="px-2.5 py-1.5 rounded-lg bg-violet-500/25 hover:bg-violet-500/35 border border-violet-400/50 text-violet-200 font-black cursor-pointer touch-manipulation"
            >
              批量標 B 盤
            </button>
            <button
              type="button"
              disabled={batchBusy}
              onClick={() => handleBatchAction('CLEAR_CODE')}
              className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-bold cursor-pointer touch-manipulation"
            >
              清除 A/B
            </button>
            <button
              type="button"
              disabled={batchBusy}
              onClick={() => handleBatchAction('DELETE')}
              className={`px-2.5 py-1.5 rounded-lg border font-black cursor-pointer touch-manipulation ${
                confirmBatchDel
                  ? 'bg-rose-500 text-white border-rose-400'
                  : 'bg-rose-500/20 hover:bg-rose-500/30 border-rose-500/45 text-rose-200'
              }`}
            >
              {confirmBatchDel ? `確認刪除 ${selectedIds.length} 場？` : '批量刪除'}
            </button>
            <button
              type="button"
              onClick={() => {
                setSelectedIds([]);
                setConfirmBatchDel(false);
              }}
              className="px-2 py-1.5 rounded-lg text-slate-400 hover:text-slate-200 cursor-pointer"
            >
              取消
            </button>
          </div>
        </div>
      )}

      {/* Records List Card */}
      <div className="bg-[#121826] border border-slate-800 rounded-2xl overflow-hidden">
        {/* Select-All Header Strip */}
        <div className="px-3.5 py-2.5 bg-[#151d2e] border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
          <label className="inline-flex items-center gap-2 text-slate-300 font-bold cursor-pointer select-none">
            <input
              type="checkbox"
              checked={allVisibleSelected}
              onChange={toggleSelectAll}
              className="w-4 h-4 rounded accent-emerald-500 cursor-pointer"
            />
            全選本頁 ({records.length} 場)
          </label>
          <div className="flex items-center gap-2 text-[11px] text-slate-400 num">
            <span>每頁顯示</span>
            <select
              value={pageSize}
              onChange={(e) => {
                setPageSize(parseInt(e.target.value, 10));
                setPage(1);
              }}
              className="bg-[#0a0e17] border border-slate-700 rounded-lg px-2 py-1 text-slate-200"
            >
              <option value={25}>25 場</option>
              <option value={50}>50 場</option>
              <option value={100}>100 場</option>
            </select>
          </div>
        </div>

        {loading && !data ? (
          <div className="py-16 text-center text-xs text-slate-400">載入賽事資料庫中...</div>
        ) : records.length === 0 ? (
          <div className="py-16 text-center text-xs text-slate-500 space-y-2">
            <div>搵唔到符合篩選條件嘅比賽紀錄。</div>
            {activeFilterCount > 0 && (
              <button
                type="button"
                onClick={resetFilters}
                className="px-3 py-1.5 rounded-lg bg-slate-800 text-sky-300 font-bold cursor-pointer"
              >
                重設篩選睇返全部
              </button>
            )}
          </div>
        ) : (
          <div className="divide-y divide-slate-800/75">
            {records.map((r) => {
              const checked = selectedIds.includes(r.id);
              const isEditing = editingId === r.id && editDraft !== null;
              const isHomeWin = r.result === 'HOME_WIN';
              const isAwayWin = r.result === 'AWAY_WIN';
              const isPending = r.result === 'PENDING';

              return (
                <div
                  key={r.id}
                  className={`p-3 sm:px-4 transition ${
                    checked ? 'bg-sky-500/8' : 'hover:bg-slate-800/25'
                  }`}
                >
                  {isEditing ? (
                    /* Inline Full Record Editor */
                    <div className="space-y-2.5 bg-[#0a0e17] border border-sky-500/45 rounded-xl p-3">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-black text-sky-300 num">
                          ✏️ 編輯場次 #{r.id}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={savingEdit}
                            onClick={saveEdit}
                            className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black cursor-pointer"
                          >
                            <Check className="w-3.5 h-3.5" /> {savingEdit ? '儲存中...' : '儲存'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingId(null);
                              setEditDraft(null);
                            }}
                            className="px-2.5 py-1 rounded-lg bg-slate-800 text-slate-300 font-bold cursor-pointer"
                          >
                            取消
                          </button>
                        </div>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                        <input
                          type="date"
                          value={editDraft.match_date}
                          onChange={(e) => setEditDraft({ ...editDraft, match_date: e.target.value })}
                          className="bg-[#121826] border border-slate-700 rounded-lg px-2 py-1.5 text-slate-100 num"
                        />
                        <input
                          type="text"
                          placeholder="時間"
                          value={editDraft.kickoff_time}
                          onChange={(e) => setEditDraft({ ...editDraft, kickoff_time: e.target.value })}
                          className="bg-[#121826] border border-slate-700 rounded-lg px-2 py-1.5 text-slate-100 num"
                        />
                        <input
                          type="text"
                          placeholder="聯賽"
                          value={editDraft.league}
                          onChange={(e) => setEditDraft({ ...editDraft, league: e.target.value })}
                          className="col-span-2 bg-[#121826] border border-slate-700 rounded-lg px-2 py-1.5 text-slate-100"
                        />
                        <input
                          type="text"
                          placeholder="主隊"
                          value={editDraft.home_team}
                          onChange={(e) => setEditDraft({ ...editDraft, home_team: e.target.value })}
                          className="bg-[#121826] border border-slate-700 rounded-lg px-2 py-1.5 text-slate-100"
                        />
                        <input
                          type="text"
                          placeholder="客隊"
                          value={editDraft.away_team}
                          onChange={(e) => setEditDraft({ ...editDraft, away_team: e.target.value })}
                          className="bg-[#121826] border border-slate-700 rounded-lg px-2 py-1.5 text-slate-100"
                        />
                        <div className="flex gap-1">
                          <input
                            type="text"
                            placeholder="主盤口"
                            value={editDraft.home_line}
                            onChange={(e) => setEditDraft({ ...editDraft, home_line: e.target.value })}
                            className="w-1/2 bg-[#121826] border border-slate-700 rounded-lg px-2 py-1.5 text-slate-100 num"
                          />
                          <input
                            type="number"
                            step="0.01"
                            placeholder="主水"
                            value={editDraft.home_odds}
                            onChange={(e) => setEditDraft({ ...editDraft, home_odds: e.target.value })}
                            className="w-1/2 bg-[#121826] border border-slate-700 rounded-lg px-2 py-1.5 text-slate-100 num"
                          />
                        </div>
                        <div className="flex gap-1">
                          <input
                            type="text"
                            placeholder="客盤口"
                            value={editDraft.away_line}
                            onChange={(e) => setEditDraft({ ...editDraft, away_line: e.target.value })}
                            className="w-1/2 bg-[#121826] border border-slate-700 rounded-lg px-2 py-1.5 text-slate-100 num"
                          />
                          <input
                            type="number"
                            step="0.01"
                            placeholder="客水"
                            value={editDraft.away_odds}
                            onChange={(e) => setEditDraft({ ...editDraft, away_odds: e.target.value })}
                            className="w-1/2 bg-[#121826] border border-slate-700 rounded-lg px-2 py-1.5 text-slate-100 num"
                          />
                        </div>
                        <select
                          value={editDraft.result}
                          onChange={(e) =>
                            setEditDraft({
                              ...editDraft,
                              result: e.target.value as 'HOME_WIN' | 'AWAY_WIN' | 'PENDING',
                            })
                          }
                          className="col-span-1 sm:col-span-2 bg-[#121826] border border-slate-700 rounded-lg px-2 py-1.5 text-slate-100"
                        >
                          <option value="HOME_WIN">主勝出 ✓</option>
                          <option value="AWAY_WIN">客勝出 ✓</option>
                          <option value="PENDING">待補錄 (PENDING)</option>
                        </select>
                        <select
                          value={editDraft.zheng_fan}
                          onChange={(e) =>
                            setEditDraft({
                              ...editDraft,
                              zheng_fan: e.target.value as '' | 'A' | 'B',
                            })
                          }
                          className="col-span-1 sm:col-span-2 bg-[#121826] border border-slate-700 rounded-lg px-2 py-1.5 text-slate-100"
                        >
                          <option value="">A/B 未標記</option>
                          <option value="A">🅰️ A 盤</option>
                          <option value="B">🅱️ B 盤</option>
                        </select>
                      </div>
                    </div>
                  ) : (
                    /* Clean Single-Row / Responsive Card Display */
                    <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-2.5">
                      {/* Left: Checkbox + Meta + Teams & Odds */}
                      <div className="flex items-start gap-2.5 min-w-0">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleSelectOne(r.id)}
                          className="w-4 h-4 mt-1 rounded accent-emerald-500 cursor-pointer shrink-0"
                        />
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                            <span className="num text-slate-500">#{r.id}</span>
                            <span className="num font-semibold text-slate-300">
                              {r.match_date} {r.kickoff_time || ''}
                            </span>
                            <span className="px-1.5 py-0.5 rounded bg-slate-800/90 text-sky-300 font-bold text-[10.5px]">
                              {r.league}
                            </span>
                            {isPending && (
                              <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 font-black text-[10px]">
                                待補錄
                              </span>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                            <span
                              className={
                                isHomeWin
                                  ? 'text-emerald-300 font-black'
                                  : 'text-slate-300 font-semibold'
                              }
                            >
                              主 {r.home_team}{' '}
                              <span className="num">
                                [{r.home_line}]@{Number(r.home_odds).toFixed(2)}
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
                              客 {r.away_team}{' '}
                              <span className="num">
                                [{r.away_line}]@{Number(r.away_odds).toFixed(2)}
                              </span>
                              {isAwayWin ? ' ✓' : ''}
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* Right: 1-Tap Result + 1-Tap A/B + Edit + Delete */}
                      <div className="flex flex-wrap items-center gap-1.5 pl-6 lg:pl-0 shrink-0">
                        {/* 1-Tap Result Toggle */}
                        <div className="inline-flex items-center gap-0.5 bg-[#0a0e17] p-0.5 rounded-lg border border-slate-800 text-[10.5px] font-black">
                          <button
                            type="button"
                            onClick={() => handleQuickResult(r, 'HOME_WIN')}
                            className={`px-2 py-1 rounded-md cursor-pointer touch-manipulation transition ${
                              isHomeWin
                                ? 'bg-emerald-500/25 text-emerald-300 border border-emerald-500/50'
                                : 'text-slate-500 hover:text-slate-200 border border-transparent'
                            }`}
                          >
                            主勝
                          </button>
                          <button
                            type="button"
                            onClick={() => handleQuickResult(r, 'AWAY_WIN')}
                            className={`px-2 py-1 rounded-md cursor-pointer touch-manipulation transition ${
                              isAwayWin
                                ? 'bg-sky-500/25 text-sky-300 border border-sky-500/50'
                                : 'text-slate-500 hover:text-slate-200 border border-transparent'
                            }`}
                          >
                            客勝
                          </button>
                          <button
                            type="button"
                            onClick={() => handleQuickResult(r, 'PENDING')}
                            className={`px-2 py-1 rounded-md cursor-pointer touch-manipulation transition ${
                              isPending
                                ? 'bg-amber-500/20 text-amber-300 border border-amber-500/45'
                                : 'text-slate-600 hover:text-slate-300 border border-transparent'
                            }`}
                          >
                            待補
                          </button>
                        </div>

                        {/* 1-Tap A / B Toggle */}
                        <div className="inline-flex items-center gap-0.5 bg-[#0a0e17] p-0.5 rounded-lg border border-slate-800 text-[10.5px] font-black">
                          {(['A', 'B'] as const).map((tag) => {
                            const active = r.zheng_fan === tag;
                            return (
                              <button
                                key={tag}
                                type="button"
                                onClick={() => handleQuickCode(r, tag)}
                                title={active ? `目前 ${tag} 盤（再撳清除）` : `改為 ${tag} 盤`}
                                className={`px-2 py-1 rounded-md cursor-pointer touch-manipulation transition ${
                                  active
                                    ? tag === 'A'
                                      ? 'bg-amber-500/30 text-amber-200 border border-amber-400/60'
                                      : 'bg-violet-500/30 text-violet-200 border border-violet-400/60'
                                    : 'text-slate-500 hover:text-slate-200 border border-transparent'
                                }`}
                              >
                                {tag}盤
                              </button>
                            );
                          })}
                        </div>

                        {/* Same-Odds Historical Compare Toggle */}
                        <button
                          type="button"
                          onClick={() => handleToggleCompare(r.id)}
                          title="展開對比之前同樣讓球倍率嘅歷史球賽"
                          className={`px-2 py-1.5 rounded-lg border text-[10.5px] font-black inline-flex items-center gap-1 cursor-pointer touch-manipulation transition num ${
                            compareId === r.id
                              ? 'bg-sky-500/25 text-sky-200 border-sky-400/60'
                              : (r.same_pair_count ?? 0) > 0
                              ? 'bg-[#0a0e17] border-sky-500/35 text-sky-300 hover:bg-sky-500/15'
                              : 'bg-[#0a0e17] border-slate-800 text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          <GitCompareArrows className="w-3.5 h-3.5" />
                          <span>同盤{(r.same_pair_count ?? 0) > 0 ? ` (${r.same_pair_count})` : ''}</span>
                          {compareId === r.id ? (
                            <ChevronUp className="w-3 h-3" />
                          ) : (
                            <ChevronDown className="w-3 h-3" />
                          )}
                        </button>

                        {/* Edit & Delete */}
                        <button
                          type="button"
                          onClick={() => startEdit(r)}
                          title="編輯聯賽、隊名、盤口或賠率"
                          className="p-1.5 rounded-lg bg-[#0a0e17] border border-slate-800 text-slate-400 hover:text-sky-300 hover:border-sky-500/45 cursor-pointer touch-manipulation transition"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteOne(r.id)}
                          title="刪除賽事"
                          className={`px-2 py-1.5 rounded-lg border text-[10.5px] font-black inline-flex items-center gap-1 cursor-pointer touch-manipulation transition ${
                            confirmDelId === r.id
                              ? 'bg-rose-500 text-white border-rose-400'
                              : 'bg-[#0a0e17] border-slate-800 text-slate-400 hover:text-rose-400 hover:border-rose-500/45'
                          }`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          {confirmDelId === r.id && <span>確認？</span>}
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Embedded Same-Odds Historical Comparison Panel (Identical to 問圖分析!) */}
                  {!isEditing && compareId === r.id && (
                    <div className="mt-3 pt-3 border-t border-slate-800/80 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                          <span className="font-black text-sky-300 inline-flex items-center gap-1">
                            <GitCompareArrows className="w-3.5 h-3.5" /> 同讓球倍率對比（已排除今場）
                          </span>
                          {compareData?.pair_ab_nature_label && (
                            <span
                              className={`px-2 py-0.5 rounded-md text-[10px] font-black border ${
                                compareData.pair_ab_nature === 'UNIVERSAL'
                                  ? 'bg-emerald-500/15 text-emerald-200 border-emerald-500/40'
                                  : compareData.pair_ab_nature === 'FLIP'
                                  ? 'bg-amber-500/15 text-amber-200 border-amber-500/40'
                                  : 'bg-slate-800 text-slate-300 border-slate-700'
                              }`}
                            >
                              {compareData.pair_ab_nature_label}
                            </span>
                          )}
                        </div>

                        {/* Scope Switcher: All Other Matches vs Strictly Prior Only */}
                        <div className="inline-flex items-center gap-0.5 bg-[#0a0e17] p-0.5 rounded-lg border border-slate-800 text-[10.5px] font-black">
                          <button
                            type="button"
                            onClick={() => handleSwitchCompareScope(false)}
                            className={`px-2 py-1 rounded-md cursor-pointer touch-manipulation transition ${
                              !compareBeforeOnly
                                ? 'bg-sky-500/25 text-sky-200 border border-sky-400/50'
                                : 'text-slate-400 hover:text-slate-200 border border-transparent'
                            }`}
                          >
                            全部同盤
                          </button>
                          <button
                            type="button"
                            onClick={() => handleSwitchCompareScope(true)}
                            className={`px-2 py-1 rounded-md cursor-pointer touch-manipulation transition ${
                              compareBeforeOnly
                                ? 'bg-amber-500/25 text-amber-200 border border-amber-400/50'
                                : 'text-slate-400 hover:text-slate-200 border border-transparent'
                            }`}
                          >
                            只睇此場之前
                          </button>
                        </div>
                      </div>

                      {compareLoading || !compareData ? (
                        <div className="py-6 text-center text-xs text-slate-400 bg-[#0a0e17] rounded-xl border border-slate-800">
                          載入同盤口歷史對比中...
                        </div>
                      ) : (
                        <div className="space-y-2.5">
                          {/* Compact A vs B Summary Cards (with 4-col side proof!) */}
                          {compareData.ab_conditional && (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                              {(['A', 'B'] as const).map((cd) => {
                                const br = compareData.ab_conditional![cd];
                                const lt = compareData.loop_tiers?.[cd];
                                const isA = cd === 'A';
                                return (
                                  <div
                                    key={cd}
                                    className={`p-2.5 rounded-xl border bg-[#0a0e17] space-y-1 ${
                                      isA ? 'border-amber-500/35' : 'border-violet-500/35'
                                    }`}
                                  >
                                    <div className="flex items-center justify-between gap-1">
                                      <span
                                        className={`font-black ${
                                          isA ? 'text-amber-300' : 'text-violet-300'
                                        }`}
                                      >
                                        {isA ? '🅰️ 若屬 A 盤' : '🅱️ 若屬 B 盤'}
                                      </span>
                                      <span className="num text-slate-200 font-black">
                                        主 {br.home_prob_pct}% vs 客 {br.away_prob_pct}%
                                      </span>
                                    </div>
                                    <div className="num text-[10.5px] text-slate-400 flex flex-wrap items-center justify-between gap-1">
                                      <span>
                                        0.00配對：主{br.exact_pair_home}勝 / 客{br.exact_pair_away}勝
                                      </span>
                                      {lt && lt.tier !== 'NONE' && (
                                        <span className="text-emerald-300 font-bold">
                                          {lt.tier_label} → {lt.side === 'HOME' ? '買主' : '買客'}
                                        </span>
                                      )}
                                    </div>
                                    {lt && (
                                      <div className="num text-[10px] text-slate-500">
                                        主[{r.home_line}]@{Number(r.home_odds).toFixed(2)}：
                                        {isA
                                          ? `${lt.home_4col.a_pass}過/${lt.home_4col.a_fail}唔過`
                                          : `${lt.home_4col.b_pass}過/${lt.home_4col.b_fail}唔過`}
                                        <span className="mx-1.5">·</span>
                                        客[{r.away_line}]@{Number(r.away_odds).toFixed(2)}：
                                        {isA
                                          ? `${lt.away_4col.a_pass}過/${lt.away_4col.a_fail}唔過`
                                          : `${lt.away_4col.b_pass}過/${lt.away_4col.b_fail}唔過`}
                                      </div>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          )}

                          {/* Exact Same RawEvidenceDrawer Used in 問圖分析 (Default Open + 1-Tap A/B Edit!) */}
                          <RawEvidenceDrawer
                            key={`cmp_${r.id}_${compareBeforeOnly ? 'before' : 'all'}`}
                            evidence={compareData.raw_evidence}
                            homeLine={r.home_line}
                            homeOdds={Number(r.home_odds)}
                            awayLine={r.away_line}
                            awayOdds={Number(r.away_odds)}
                            defaultOpen={true}
                            onCodeUpdated={() => {
                              fetchCompare(r.id, compareBeforeOnly);
                              loadRecords();
                            }}
                          />
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* Pagination Footer */}
        {data && data.total_pages > 1 && (
          <div className="px-4 py-3 bg-[#151d2e] border-t border-slate-800 flex items-center justify-between gap-2 text-xs">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => {
                setPage((p) => Math.max(1, p - 1));
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#0a0e17] border border-slate-700 text-slate-200 disabled:opacity-35 font-bold cursor-pointer touch-manipulation"
            >
              <ChevronLeft className="w-4 h-4" /> 上一頁
            </button>
            <div className="num text-slate-300 font-bold">
              第 <span className="text-emerald-300">{data.page}</span> / {data.total_pages} 頁
              <span className="text-slate-500 ml-1.5">（共 {data.filtered_total} 場）</span>
            </div>
            <button
              type="button"
              disabled={page >= data.total_pages}
              onClick={() => {
                setPage((p) => Math.min(data.total_pages, p + 1));
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#0a0e17] border border-slate-700 text-slate-200 disabled:opacity-35 font-bold cursor-pointer touch-manipulation"
            >
              下一頁 <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
