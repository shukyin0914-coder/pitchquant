import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Database,
  RefreshCw,
  Trash2,
  Upload,
  Wallet,
} from 'lucide-react';
import { api } from '../api';
import { zhTeam } from '../teamZh';
import type { MetaResponse, OverviewResponse, SavedBet } from '../types';
import { KpiCard, OutcomeBadge } from './FormBadges';

interface Props {
  meta: MetaResponse | null;
  overview: OverviewResponse | null;
  onRefreshOverview: () => void;
}

export const DataLedgerView: React.FC<Props> = ({ meta, overview, onRefreshOverview }) => {
  const [syncLeagues, setSyncLeagues] = useState<string[]>([
    'E0', 'SP1', 'I1', 'D1', 'F1',
    'E1', 'N1', 'P1', 'B1', 'SC0', 'T1',
    'JPN', 'USA', 'BRA', 'ARG', 'MEX',
  ]);
  const [syncSeasons, setSyncSeasons] = useState<string[]>([
    '2122',
    '2223',
    '2324',
    '2425',
    '2526',
    '2627',
  ]);
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);

  // CSV upload
  const [uploadLeague, setUploadLeague] = useState('E0');
  const [uploadSeason, setUploadSeason] = useState('2526');
  const [uploading, setUploading] = useState(false);
  const [uploadMsg, setUploadMsg] = useState<string | null>(null);

  // Personal bet ledger
  const [bets, setBets] = useState<SavedBet[]>([]);
  const [betSummary, setBetSummary] = useState<{
    total_bets: number;
    pending: number;
    settled: number;
    win_rate_pct: number;
    total_staked: number;
    net_pnl: number;
    roi_pct: number;
  } | null>(null);

  const loadBets = () => {
    api.getBets().then((res) => {
      setBets(res.bets);
      setBetSummary(res.summary);
    });
  };

  useEffect(() => {
    loadBets();
  }, []);

  const toggle = (arr: string[], item: string, set: (v: string[]) => void) => {
    set(arr.includes(item) ? arr.filter((x) => x !== item) : [...arr, item]);
  };

  const handleSync = async () => {
    setSyncing(true);
    setSyncMsg(null);
    let totalRows = 0;
    let okFiles = 0;
    let totalFiles = 0;
    const failedChunks: string[] = [];

    // Automatically chunk into 3-league batches so syncing all 30 leagues NEVER hits Vercel 60s 504 timeout!
    const chunkSize = 3;
    const totalBatches = Math.ceil(syncLeagues.length / chunkSize);
    try {
      for (let i = 0; i < syncLeagues.length; i += chunkSize) {
        const chunk = syncLeagues.slice(i, i + chunkSize);
        const batchNum = Math.floor(i / chunkSize) + 1;
        setSyncMsg(
          `正在分批同步 (${batchNum}/${totalBatches})：${chunk.join(', ')} · 已處理 ${totalRows.toLocaleString()} 場...`
        );
        try {
          const res = await api.syncData(chunk, syncSeasons);
          totalRows += res.total_rows_processed;
          okFiles += res.files_ok;
          totalFiles += res.files_total;
        } catch (err: unknown) {
          failedChunks.push(`${chunk.join('/')}: ${err instanceof Error ? err.message : '超時'}`);
        }
      }
      setSyncMsg(
        `同步完成：成功下載 ${okFiles}/${totalFiles} 個檔案，共寫入 ${totalRows.toLocaleString()} 場賽事！${
          failedChunks.length > 0 ? `（部分批次重試提示：${failedChunks.join('；')}）` : ''
        }`
      );
      onRefreshOverview();
    } finally {
      setSyncing(false);
    }
  };

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setUploadMsg(null);
    try {
      const res = await api.uploadCsv(file, uploadLeague, uploadSeason);
      setUploadMsg(`成功匯入 ${res.rows_imported} 場賽事至 ${res.league} (${res.season})！`);
      onRefreshOverview();
    } catch (err: unknown) {
      setUploadMsg(`匯入失敗：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  };

  const handleSettle = async (id: number, status: string) => {
    await api.updateBetStatus(id, status);
    loadBets();
  };

  const handleDelete = async (id: number) => {
    await api.deleteBet(id);
    loadBets();
  };

  return (
    <div className="space-y-6">
      {/* Historical Data Sync */}
      <div className="bg-[#0f172a] border border-slate-800 rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-100 inline-flex items-center gap-2">
              <Database className="w-5 h-5 text-emerald-400" />
              歷史數據同步中心 (football-data.co.uk)
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              自動下載多季賽果、射門/角球統計及 Bet365 / Pinnacle / 市場平均賠率（1X2、大小球 2.5、讓球盤）
            </p>
          </div>
          <button
            onClick={handleSync}
            disabled={syncing || syncLeagues.length === 0 || syncSeasons.length === 0}
            className="inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-bold text-xs transition cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${syncing ? 'animate-spin' : ''}`} />
            {syncing ? '下載及入庫中...' : '立即同步所選數據'}
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="bg-[#0b1120] border border-slate-800 rounded-xl p-3.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-300">
                選擇聯賽（共 {meta?.leagues.length ?? 30} 個全球聯賽 · 已選 {syncLeagues.length}）
              </span>
              <div className="flex flex-wrap gap-1 text-[10px]">
                <button
                  type="button"
                  onClick={() => setSyncLeagues((meta?.leagues || []).map((l) => l.code))}
                  className="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 cursor-pointer"
                >
                  全選 30 聯賽
                </button>
                <button
                  type="button"
                  onClick={() => setSyncLeagues(['E0', 'SP1', 'I1', 'D1', 'F1'])}
                  className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 cursor-pointer"
                >
                  五大聯賽
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setSyncLeagues(
                      (meta?.leagues || []).filter((l) => l.tier === 'world').map((l) => l.code)
                    )
                  }
                  className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 cursor-pointer"
                >
                  日美南美全球
                </button>
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(meta?.leagues || []).map((lg) => (
                <button
                  key={lg.code}
                  onClick={() => toggle(syncLeagues, lg.code, setSyncLeagues)}
                  className={`px-2.5 py-1 rounded-lg text-xs border cursor-pointer ${
                    syncLeagues.includes(lg.code)
                      ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50'
                      : 'bg-slate-900 text-slate-400 border-slate-800'
                  }`}
                >
                  {lg.flag} {lg.short_zh} ({lg.code})
                </button>
              ))}
            </div>
          </div>

          <div className="bg-[#0b1120] border border-slate-800 rounded-xl p-3.5">
            <div className="text-xs font-semibold text-slate-300 mb-2">選擇球季 (過去 8 季)</div>
            <div className="flex flex-wrap gap-1.5">
              {(meta?.seasons || []).map((sn) => (
                <button
                  key={sn.code}
                  onClick={() => toggle(syncSeasons, sn.code, setSyncSeasons)}
                  className={`px-2.5 py-1 rounded-lg text-xs num border cursor-pointer ${
                    syncSeasons.includes(sn.code)
                      ? 'bg-sky-500/20 text-sky-300 border-sky-500/50'
                      : 'bg-slate-900 text-slate-400 border-slate-800'
                  }`}
                >
                  {sn.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {syncMsg && (
          <div className="p-3 rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-emerald-200 text-xs flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" /> {syncMsg}
          </div>
        )}

        {/* Coverage Matrix */}
        {overview && overview.leagues.length > 0 && (
          <div className="overflow-x-auto pt-2">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-slate-400 border-b border-slate-800">
                  <th className="py-2 text-left">已存聯賽</th>
                  {overview.seasons_available.map((sn) => (
                    <th key={sn} className="py-2 text-right num">
                      {meta?.seasons.find((s) => s.code === sn)?.label || sn}
                    </th>
                  ))}
                  <th className="py-2 text-right">合計</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {overview.leagues.map((lg) => (
                  <tr key={lg.league_code}>
                    <td className="py-2 font-semibold text-slate-200">
                      {lg.flag} {lg.short_zh} ({lg.league_code})
                    </td>
                    {overview.seasons_available.map((sn) => {
                      const cnt = overview.coverage_matrix[lg.league_code]?.[sn] || 0;
                      return (
                        <td
                          key={sn}
                          className={`py-2 text-right num ${
                            cnt > 0 ? 'text-emerald-300' : 'text-slate-600'
                          }`}
                        >
                          {cnt > 0 ? cnt : '—'}
                        </td>
                      );
                    })}
                    <td className="py-2 text-right num font-bold text-slate-100">{lg.matches}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Custom CSV Upload */}
      <div className="bg-[#0f172a] border border-slate-800 rounded-2xl p-5 space-y-3">
        <h3 className="text-sm font-bold text-slate-100 inline-flex items-center gap-2">
          <Upload className="w-4 h-4 text-sky-400" />
          匯入自訂 CSV（如香港馬會足智彩 / 含 BTTS 賠率數據）
        </h3>
        <p className="text-xs text-slate-400">
          支援標準欄位：<code className="text-sky-300">Date, HomeTeam, AwayTeam, FTHG, FTAG</code>，選填賠率欄位：
          <code className="text-sky-300">AvgH, AvgD, AvgA, Avg&gt;2.5, Avg&lt;2.5, AHh, AvgAHH, AvgAHA, btts_yes, btts_no</code>
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <select
            value={uploadLeague}
            onChange={(e) => setUploadLeague(e.target.value)}
            className="bg-[#0b1120] border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100"
          >
            {(meta?.leagues || []).map((lg) => (
              <option key={lg.code} value={lg.code}>
                {lg.short_zh} ({lg.code})
              </option>
            ))}
          </select>
          <select
            value={uploadSeason}
            onChange={(e) => setUploadSeason(e.target.value)}
            className="bg-[#0b1120] border border-slate-700 rounded-lg px-3 py-2 text-xs num text-slate-100"
          >
            {(meta?.seasons || []).map((sn) => (
              <option key={sn.code} value={sn.code}>
                {sn.label}
              </option>
            ))}
          </select>
          <label className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-100 border border-slate-700 cursor-pointer">
            <Upload className="w-3.5 h-3.5" />
            {uploading ? '匯入中...' : '選擇 CSV 檔案'}
            <input type="file" accept=".csv" onChange={handleUpload} className="hidden" />
          </label>
          {uploadMsg && <span className="text-xs text-emerald-300">{uploadMsg}</span>}
        </div>
      </div>

      {/* Personal Bet Ledger */}
      <div className="bg-[#0f172a] border border-slate-800 rounded-2xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-bold text-slate-100 inline-flex items-center gap-2">
            <Wallet className="w-5 h-5 text-amber-400" />
            個人實戰注單紀錄簿 (Bet Tracker)
          </h3>
          <span className="text-xs text-slate-400">可從「賽事分析 & 推介」一鍵加入追蹤</span>
        </div>

        {betSummary && (
          <div className="grid grid-cols-2 gap-3">
            <KpiCard label="總記錄 / 進行中" value={`${betSummary.total_bets} / ${betSummary.pending}`} />
            <KpiCard label="已結算過關率" value={`${betSummary.win_rate_pct}%`} tone="accent" />
          </div>
        )}

        {bets.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500 bg-[#0b1120] rounded-xl border border-slate-800">
            暫時未有記錄注單。喺「賽事分析 & 推介」搵到 EV+ 盤口後可按「記錄注單」。
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-slate-400 border-b border-slate-800">
                  <th className="py-2 text-left">日期</th>
                  <th className="py-2 text-left">對賽</th>
                  <th className="py-2 text-left">盤口</th>
                  <th className="py-2 text-right">賠率</th>
                  <th className="py-2 text-right">EV%</th>
                  <th className="py-2 text-right">注碼</th>
                  <th className="py-2 text-center">狀態</th>
                  <th className="py-2 text-right">盈虧</th>
                  <th className="py-2 text-right">快速結算</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {bets.map((b) => (
                  <tr key={b.id} className="hover:bg-slate-800/35">
                    <td className="py-2 num text-slate-400">{b.match_date}</td>
                    <td className="py-2 text-slate-100 font-medium">
                      {zhTeam(b.home_team)} vs {zhTeam(b.away_team)}
                    </td>
                    <td className="py-2 text-sky-300">{b.selection}</td>
                    <td className="py-2 text-right num text-slate-200">{b.odds.toFixed(2)}</td>
                    <td className="py-2 text-right num text-emerald-400">
                      {b.ev_pct !== null ? `+${b.ev_pct.toFixed(1)}%` : '—'}
                    </td>
                    <td className="py-2 text-right num text-slate-200">${b.stake}</td>
                    <td className="py-2 text-center">
                      <OutcomeBadge outcome={b.status} />
                    </td>
                    <td
                      className={`py-2 text-right num font-semibold ${
                        b.pnl > 0 ? 'text-emerald-400' : b.pnl < 0 ? 'text-rose-400' : 'text-slate-400'
                      }`}
                    >
                      {b.pnl >= 0 ? '+' : ''}${b.pnl.toFixed(1)}
                    </td>
                    <td className="py-2 text-right whitespace-nowrap space-x-1">
                      {(['WIN', 'HALF_WIN', 'PUSH', 'LOSS'] as const).map((st) => (
                        <button
                          key={st}
                          onClick={() => handleSettle(b.id, st)}
                          className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[10px] text-slate-300 cursor-pointer"
                        >
                          {st === 'WIN' ? '贏' : st === 'HALF_WIN' ? '半贏' : st === 'PUSH' ? '走' : '輸'}
                        </button>
                      ))}
                      <button
                        onClick={() => handleDelete(b.id)}
                        className="p-1 text-slate-500 hover:text-rose-400 cursor-pointer align-middle"
                        title="刪除"
                      >
                        <Trash2 className="w-3.5 h-3.5 inline" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
