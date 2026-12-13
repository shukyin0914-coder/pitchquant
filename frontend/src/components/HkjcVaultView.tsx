import React, { useCallback, useEffect, useState } from 'react';
import {
  Archive,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  Flame,
  Plus,
  Trash2,
} from 'lucide-react';
import { api } from '../api';
import { zhTeam } from '../teamZh';
import type { HkjcVaultFixture, HkjcVaultResponse, MetaResponse, OverviewResponse } from '../types';
import { KpiCard } from './FormBadges';

interface Props {
  meta: MetaResponse | null;
  overview: OverviewResponse | null;
  onRefreshOverview: () => void;
}

const HDC_LINES: { value: string; label: string }[] = [
  { value: '-2', label: '-2 (讓兩球)' },
  { value: '-1.75', label: '-1.5/-2 (-1.75)' },
  { value: '-1.5', label: '-1.5 (讓球半)' },
  { value: '-1.25', label: '-1/-1.5 (-1.25)' },
  { value: '-1', label: '-1 (讓一球)' },
  { value: '-0.75', label: '-0.5/-1 (-0.75)' },
  { value: '-0.5', label: '-0.5 (讓半球)' },
  { value: '-0.25', label: '0/-0.5 (-0.25)' },
  { value: '0', label: '0 (平手)' },
  { value: '0.25', label: '0/+0.5 (+0.25)' },
  { value: '0.5', label: '+0.5 (受讓半球)' },
  { value: '0.75', label: '+0.5/+1 (+0.75)' },
  { value: '1', label: '+1 (受讓一球)' },
  { value: '1.25', label: '+1/+1.5 (+1.25)' },
  { value: '1.5', label: '+1.5 (受讓球半)' },
  { value: '1.75', label: '+1.5/+2 (+1.75)' },
  { value: '2', label: '+2 (受讓兩球)' },
];

const formatHdcLine = (line: number | null) => {
  if (line === null || line === undefined) return '—';
  const match = HDC_LINES.find((x) => Math.abs(parseFloat(x.value) - line) < 0.01);
  if (match) return match.label.split(' ')[0];
  return line > 0 ? `+${line}` : `${line}`;
};

export const HkjcVaultView: React.FC<Props> = ({ meta, overview, onRefreshOverview }) => {
  const [vault, setVault] = useState<HkjcVaultResponse | null>(null);
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'UPCOMING' | 'FINISHED'>('ALL');

  // Form state for quick snapshot logging
  const [leagueCode, setLeagueCode] = useState('E0');
  const [matchDate, setMatchDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [matchCode, setMatchCode] = useState('');
  const [stage, setStage] = useState('OPENING');
  const [homeTeam, setHomeTeam] = useState('');
  const [awayTeam, setAwayTeam] = useState('');
  const [hdcLine, setHdcLine] = useState('-0.5');
  const [hdcH, setHdcH] = useState('');
  const [hdcA, setHdcA] = useState('');
  const [hadH, setHadH] = useState('');
  const [hadD, setHadD] = useState('');
  const [hadA, setHadA] = useState('');
  const [hilOver, setHilOver] = useState('');
  const [hilUnder, setHilUnder] = useState('');
  const [bttsY, setBttsY] = useState('');
  const [bttsN, setBttsN] = useState('');
  const [note, setNote] = useState('');
  const [showExtraOdds, setShowExtraOdds] = useState(false);

  const [teams, setTeams] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [settleInputs, setSettleInputs] = useState<Record<number, { h: string; a: string }>>({});

  const loadVault = useCallback(() => {
    api
      .getHkjcVault(statusFilter, 'ALL')
      .then(setVault)
      .catch(console.error);
  }, [statusFilter]);

  useEffect(() => {
    loadVault();
  }, [loadVault]);

  useEffect(() => {
    api
      .getLeagueTeams(leagueCode)
      .then((res) => setTeams(res.active_teams.length ? res.active_teams : res.all_teams))
      .catch(() => setTeams([]));
  }, [leagueCode]);

  const toNum = (s: string) => {
    const v = parseFloat(s);
    return Number.isFinite(v) && v > 1.0 ? v : null;
  };

  const handleSaveSnapshot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!homeTeam.trim() || !awayTeam.trim()) {
      setMsg('請輸入主隊及客隊名稱');
      return;
    }
    setSaving(true);
    setMsg(null);
    try {
      const res = await api.addHkjcSnapshot({
        league_code: leagueCode,
        match_date: matchDate,
        match_code: matchCode.trim() || null,
        stage,
        home_team: homeTeam.trim(),
        away_team: awayTeam.trim(),
        hdc_line: hdcLine !== '' ? parseFloat(hdcLine) : null,
        hdc_h: toNum(hdcH),
        hdc_a: toNum(hdcA),
        had_h: toNum(hadH),
        had_d: toNum(hadD),
        had_a: toNum(hadA),
        hil_line: 2.5,
        hil_over: toNum(hilOver),
        hil_under: toNum(hilUnder),
        btts_y: toNum(bttsY),
        btts_n: toNum(bttsN),
        note: note.trim() || null,
      });
      setMsg(`已儲存 ${homeTeam} vs ${awayTeam} 馬會快照（${res.stage}）！`);
      setHdcH('');
      setHdcA('');
      setNote('');
      loadVault();
    } catch (err: unknown) {
      setMsg(`儲存失敗：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const prefillForUpdate = (fx: HkjcVaultFixture) => {
    setLeagueCode(fx.league_code);
    setMatchDate(fx.match_date);
    setMatchCode(fx.match_code || '');
    setHomeTeam(fx.home_team);
    setAwayTeam(fx.away_team);
    setStage(fx.snapshot_count >= 2 ? 'CLOSING' : 'MID');
    if (fx.latest?.hdc_line !== null && fx.latest?.hdc_line !== undefined) {
      setHdcLine(String(fx.latest.hdc_line));
    }
    setHdcH(fx.latest?.hdc_h ? String(fx.latest.hdc_h) : '');
    setHdcA(fx.latest?.hdc_a ? String(fx.latest.hdc_a) : '');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSettle = async (fixtureId: number) => {
    const inp = settleInputs[fixtureId];
    const h = parseInt(inp?.h ?? '', 10);
    const a = parseInt(inp?.a ?? '', 10);
    if (Number.isNaN(h) || Number.isNaN(a) || h < 0 || a < 0) return;
    await api.settleHkjcFixture(fixtureId, h, a, true);
    loadVault();
    onRefreshOverview();
  };

  const handleDelete = async (fixtureId: number) => {
    await api.deleteHkjcFixture(fixtureId);
    loadVault();
  };

  const leaguesList = meta?.leagues || overview?.leagues || [];

  return (
    <div className="space-y-5">
      {/* Top KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <KpiCard
          label="已儲馬會賽事"
          value={String(vault?.summary.total_fixtures ?? 0)}
          sub={`進行中 ${vault?.summary.upcoming ?? 0} · 已完場 ${vault?.summary.finished ?? 0}`}
          tone="accent"
        />
        <KpiCard
          label="累計水位快照"
          value={String(vault?.summary.total_snapshots ?? 0)}
          sub="記錄初盤 → 中段 → 臨場變動"
          tone="positive"
        />
        <KpiCard
          label="已沉澱入回測庫"
          value={String(vault?.summary.synced_to_backtest_db ?? 0)}
          sub="完場自動寫入歷史回測資料庫"
        />
        <div className="bg-[#0f172a] border border-slate-800/90 rounded-xl p-4 flex flex-col justify-between">
          <div className="text-xs text-slate-400 font-medium">數據備份 & API</div>
          <a
            href="/api/hkjc/vault/export"
            download="pitchquant_hkjc_vault.csv"
            className="mt-2 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-emerald-300 border border-slate-700 transition"
          >
            <Download className="w-3.5 h-3.5" /> 匯出馬會歷史 CSV
          </a>
        </div>
      </div>

      {/* Quick Mobile-Friendly HKJC Odds Logger */}
      <form
        onSubmit={handleSaveSnapshot}
        className="bg-[#0f172a] border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-100 inline-flex items-center gap-2">
              <Archive className="w-5 h-5 text-emerald-400" />
              馬會讓球儲盤庫 — 快速記錄水位快照
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              同一場賽事重複儲存會自動串連成「初盤 → 臨場」水位時間軸，自動偵測升盤／降盤／狂跌水
            </p>
          </div>
        </div>

        {/* Row 1: League, Date, Code, Stage */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">聯賽</label>
            <select
              value={leagueCode}
              onChange={(e) => setLeagueCode(e.target.value)}
              className="w-full bg-[#0b1120] border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-slate-100"
            >
              {leaguesList.map((lg) => (
                <option key={lg.code} value={lg.code}>
                  {lg.flag} {lg.short_zh} ({lg.code})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">比賽日期</label>
            <input
              type="date"
              value={matchDate}
              onChange={(e) => setMatchDate(e.target.value)}
              className="w-full bg-[#0b1120] border border-slate-700 rounded-lg px-2.5 py-2 text-xs num text-slate-100"
              required
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">球賽編號 (選填)</label>
            <input
              type="text"
              placeholder="例如 SAT 1"
              value={matchCode}
              onChange={(e) => setMatchCode(e.target.value)}
              className="w-full bg-[#0b1120] border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-slate-100"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">記錄階段</label>
            <select
              value={stage}
              onChange={(e) => setStage(e.target.value)}
              className="w-full bg-[#0b1120] border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-slate-100"
            >
              <option value="OPENING">初盤 (Opening)</option>
              <option value="MID">中段 (Mid)</option>
              <option value="CLOSING">臨場 (Closing)</option>
              <option value="LIVE">即場 (Live)</option>
            </select>
          </div>
        </div>

        {/* Row 2: Teams */}
        <datalist id="hkjc-teams-list">
          {teams.map((t) => (
            <option key={t} value={zhTeam(t)} />
          ))}
        </datalist>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">主隊 (建議選英文隊名以配合模型)</label>
            <input
              list="hkjc-teams-list"
              value={homeTeam}
              onChange={(e) => setHomeTeam(e.target.value)}
              placeholder="例如 Arsenal"
              className="w-full bg-[#0b1120] border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100"
              required
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">客隊</label>
            <input
              list="hkjc-teams-list"
              value={awayTeam}
              onChange={(e) => setAwayTeam(e.target.value)}
              placeholder="例如 Liverpool"
              className="w-full bg-[#0b1120] border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100"
              required
            />
          </div>
        </div>

        {/* Row 3: Highlighted HKJC Asian Handicap (HDC) */}
        <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-xl p-3.5 space-y-2.5">
          <div className="text-xs font-bold text-emerald-300">馬會讓球盤 (HDC) — 核心記錄</div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div>
              <label className="block text-[11px] text-slate-300 mb-1">主隊讓球盤口</label>
              <select
                value={hdcLine}
                onChange={(e) => setHdcLine(e.target.value)}
                className="w-full bg-[#0b1120] border border-slate-700 rounded-lg px-2.5 py-2 text-xs num text-slate-100"
              >
                {HDC_LINES.map((l) => (
                  <option key={l.value} value={l.value}>
                    {l.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-slate-300 mb-1">主隊讓球賠率</label>
              <input
                type="number"
                step="0.01"
                placeholder="例如 1.85"
                value={hdcH}
                onChange={(e) => setHdcH(e.target.value)}
                className="w-full bg-[#0b1120] border border-slate-700 rounded-lg px-3 py-2 text-xs num text-slate-100"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-300 mb-1">客隊受讓/讓球賠率</label>
              <input
                type="number"
                step="0.01"
                placeholder="例如 1.83"
                value={hdcA}
                onChange={(e) => setHdcA(e.target.value)}
                className="w-full bg-[#0b1120] border border-slate-700 rounded-lg px-3 py-2 text-xs num text-slate-100"
              />
            </div>
          </div>
        </div>

        {/* Optional Extra Markets Toggle */}
        <div>
          <button
            type="button"
            onClick={() => setShowExtraOdds(!showExtraOdds)}
            className="text-xs text-sky-400 hover:text-sky-300 inline-flex items-center gap-1 cursor-pointer"
          >
            {showExtraOdds ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            {showExtraOdds ? '收起其他盤口' : '同時記錄主客和 (HAD) / 大小球 2.5 / BTTS 賠率（選填）'}
          </button>

          {showExtraOdds && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mt-3">
              <div className="bg-[#0b1120] border border-slate-800 rounded-xl p-3">
                <div className="text-[11px] text-slate-400 mb-1.5">主客和 (HAD)</div>
                <div className="grid grid-cols-3 gap-1.5">
                  <input placeholder="主" value={hadH} onChange={(e) => setHadH(e.target.value)} className="bg-slate-900 border border-slate-700 rounded px-2 py-1.5 text-xs num" />
                  <input placeholder="和" value={hadD} onChange={(e) => setHadD(e.target.value)} className="bg-slate-900 border border-slate-700 rounded px-2 py-1.5 text-xs num" />
                  <input placeholder="客" value={hadA} onChange={(e) => setHadA(e.target.value)} className="bg-slate-900 border border-slate-700 rounded px-2 py-1.5 text-xs num" />
                </div>
              </div>
              <div className="bg-[#0b1120] border border-slate-800 rounded-xl p-3">
                <div className="text-[11px] text-slate-400 mb-1.5">入球大細 (2.5)</div>
                <div className="grid grid-cols-2 gap-1.5">
                  <input placeholder="大" value={hilOver} onChange={(e) => setHilOver(e.target.value)} className="bg-slate-900 border border-slate-700 rounded px-2 py-1.5 text-xs num" />
                  <input placeholder="細" value={hilUnder} onChange={(e) => setHilUnder(e.target.value)} className="bg-slate-900 border border-slate-700 rounded px-2 py-1.5 text-xs num" />
                </div>
              </div>
              <div className="bg-[#0b1120] border border-slate-800 rounded-xl p-3">
                <div className="text-[11px] text-slate-400 mb-1.5">雙方入球 (BTTS)</div>
                <div className="grid grid-cols-2 gap-1.5">
                  <input placeholder="是" value={bttsY} onChange={(e) => setBttsY(e.target.value)} className="bg-slate-900 border border-slate-700 rounded px-2 py-1.5 text-xs num" />
                  <input placeholder="否" value={bttsN} onChange={(e) => setBttsN(e.target.value)} className="bg-slate-900 border border-slate-700 rounded px-2 py-1.5 text-xs num" />
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-800">
          <input
            type="text"
            placeholder="備註（例如：主力傷停 / 臨場跌水）"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className="flex-1 min-w-48 bg-[#0b1120] border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100"
          />
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-bold text-xs transition cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            {saving ? '儲存中...' : '儲存馬會盤口快照'}
          </button>
        </div>

        {msg && (
          <div className="p-2.5 rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-emerald-200 text-xs flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" /> {msg}
          </div>
        )}
      </form>

      {/* Vault Fixtures List */}
      <div className="bg-[#0f172a] border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-slate-100">已儲存馬會賽事 & 水位變動監察</h3>
          <div className="flex gap-1.5">
            {(['ALL', 'UPCOMING', 'FINISHED'] as const).map((st) => (
              <button
                key={st}
                onClick={() => setStatusFilter(st)}
                className={`px-3 py-1 rounded-lg text-xs font-semibold cursor-pointer border ${
                  statusFilter === st
                    ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                    : 'bg-slate-900 text-slate-400 border-slate-800'
                }`}
              >
                {st === 'ALL' ? '全部' : st === 'UPCOMING' ? '進行中 / 未開波' : '已完場'}
              </button>
            ))}
          </div>
        </div>

        {!vault || vault.fixtures.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500 bg-[#0b1120] border border-slate-800 rounded-xl">
            仲未有儲盤紀錄。用上面嘅快速入盤表儲低你第一場馬會讓球初盤，臨場再補錄一次就會自動計算跌水幅同 EV%！
          </div>
        ) : (
          <div className="space-y-3">
            {vault.fixtures.map((fx) => {
              const isOpen = expandedId === fx.id;
              const settleVal = settleInputs[fx.id] || { h: '', a: '' };
              return (
                <div
                  key={fx.id}
                  className="bg-[#0b1120] border border-slate-800 rounded-xl p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                        <span>{fx.flag} {fx.league_name}</span>
                        <span className="num">{fx.match_date}</span>
                        {fx.match_code && (
                          <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-200 font-semibold">
                            {fx.match_code}
                          </span>
                        )}
                        <span className="inline-flex items-center gap-1 text-sky-300">
                          <Clock className="w-3 h-3" /> {fx.snapshot_count} 次快照
                        </span>
                        {fx.hdc_overround_pct !== null && (
                          <span className="num text-slate-500">馬會抽水 {fx.hdc_overround_pct}%</span>
                        )}
                      </div>
                      <div className="text-sm font-bold text-slate-100 mt-1">
                        {fx.home_team}{' '}
                        {fx.status === 'FINISHED' ? (
                          <span className="num text-amber-300 mx-1.5">
                            {fx.fthg} - {fx.ftag}
                          </span>
                        ) : (
                          <span className="text-slate-500 mx-1">vs</span>
                        )}{' '}
                        {fx.away_team}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {fx.steam_signal && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-500/20 border border-amber-500/40 text-amber-300 text-[11px] font-bold">
                          <Flame className="w-3 h-3" /> {fx.steam_signal}
                        </span>
                      )}
                      {fx.model_hdc_best && (
                        <span
                          className={`px-2 py-0.5 rounded-md text-[11px] num font-bold border ${
                            fx.model_hdc_best.ev_pct > 0
                              ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                              : 'bg-slate-800 text-slate-400 border-slate-700'
                          }`}
                        >
                          模型 {fx.model_hdc_best.label}: EV {fx.model_hdc_best.ev_pct >= 0 ? '+' : ''}
                          {fx.model_hdc_best.ev_pct}%
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Opening vs Latest HDC Odds Strip */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                    <div className="bg-slate-900/70 border border-slate-800 rounded-lg px-3 py-2 flex items-center justify-between">
                      <span className="text-slate-400">初盤讓球</span>
                      <span className="num text-slate-200 font-semibold">
                        [{formatHdcLine(fx.opening?.hdc_line ?? null)}] 主 {fx.opening?.hdc_h?.toFixed(2) ?? '—'} / 客 {fx.opening?.hdc_a?.toFixed(2) ?? '—'}
                      </span>
                    </div>
                    <div className="bg-slate-900/70 border border-slate-800 rounded-lg px-3 py-2 flex items-center justify-between">
                      <span className="text-emerald-400 font-medium">最新讓球</span>
                      <span className="num text-slate-100 font-bold">
                        [{formatHdcLine(fx.latest?.hdc_line ?? null)}] 主 {fx.latest?.hdc_h?.toFixed(2) ?? '—'}
                        {fx.hdc_h_delta !== null && fx.hdc_h_delta !== 0 && (
                          <span className={fx.hdc_h_delta < 0 ? 'text-emerald-400 ml-1' : 'text-rose-400 ml-1'}>
                            ({fx.hdc_h_delta > 0 ? '+' : ''}{fx.hdc_h_delta.toFixed(2)})
                          </span>
                        )}
                        {' / '}客 {fx.latest?.hdc_a?.toFixed(2) ?? '—'}
                      </span>
                    </div>
                  </div>

                  {/* Actions Row */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {fx.status !== 'FINISHED' && (
                        <button
                          onClick={() => prefillForUpdate(fx)}
                          className="px-2.5 py-1 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 text-sky-300 border border-sky-500/40 text-xs font-semibold cursor-pointer"
                        >
                          + 補錄最新水位
                        </button>
                      )}
                      <button
                        onClick={() => setExpandedId(isOpen ? null : fx.id)}
                        className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs cursor-pointer"
                      >
                        {isOpen ? '收起時間軸' : `展開時間軸 (${fx.snapshot_count})`}
                      </button>
                    </div>

                    <div className="flex items-center gap-1.5">
                      {fx.status !== 'FINISHED' ? (
                        <>
                          <input
                            type="number"
                            min="0"
                            placeholder="主"
                            value={settleVal.h}
                            onChange={(e) =>
                              setSettleInputs((p) => ({
                                ...p,
                                [fx.id]: { ...settleVal, h: e.target.value },
                              }))
                            }
                            className="w-12 bg-slate-900 border border-slate-700 rounded px-1.5 py-1 text-xs num text-center"
                          />
                          <span className="text-slate-500">-</span>
                          <input
                            type="number"
                            min="0"
                            placeholder="客"
                            value={settleVal.a}
                            onChange={(e) =>
                              setSettleInputs((p) => ({
                                ...p,
                                [fx.id]: { ...settleVal, a: e.target.value },
                              }))
                            }
                            className="w-12 bg-slate-900 border border-slate-700 rounded px-1.5 py-1 text-xs num text-center"
                          />
                          <button
                            onClick={() => handleSettle(fx.id)}
                            className="px-2.5 py-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/40 text-xs font-semibold cursor-pointer"
                          >
                            完場入庫
                          </button>
                        </>
                      ) : (
                        <span className="text-[11px] text-emerald-400 font-semibold">
                          ✓ 已沉澱入回測庫
                        </span>
                      )}
                      <button
                        onClick={() => handleDelete(fx.id)}
                        className="p-1 text-slate-500 hover:text-rose-400 cursor-pointer"
                        title="刪除"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Expanded Snapshot Timeline */}
                  {isOpen && (
                    <div className="pt-2 border-t border-slate-800 overflow-x-auto">
                      <table className="w-full text-[11px]">
                        <thead>
                          <tr className="text-slate-500 border-b border-slate-800">
                            <th className="py-1.5 text-left">時間 (UTC)</th>
                            <th className="py-1.5 text-left">階段</th>
                            <th className="py-1.5 text-right">讓球線</th>
                            <th className="py-1.5 text-right">主盤 / 客盤</th>
                            <th className="py-1.5 text-right">主客和 HAD</th>
                            <th className="py-1.5 text-left pl-3">備註</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/50">
                          {fx.snapshots.map((s) => (
                            <tr key={s.id}>
                              <td className="py-1.5 num text-slate-400 whitespace-nowrap">{s.captured_at}</td>
                              <td className="py-1.5 text-sky-300 font-semibold">{s.stage}</td>
                              <td className="py-1.5 text-right num text-slate-200">{formatHdcLine(s.hdc_line)}</td>
                              <td className="py-1.5 text-right num text-slate-100">
                                {s.hdc_h?.toFixed(2) ?? '—'} / {s.hdc_a?.toFixed(2) ?? '—'}
                              </td>
                              <td className="py-1.5 text-right num text-slate-400">
                                {s.had_h ? `${s.had_h}/${s.had_d}/${s.had_a}` : '—'}
                              </td>
                              <td className="py-1.5 text-slate-400 pl-3">{s.note || '—'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
