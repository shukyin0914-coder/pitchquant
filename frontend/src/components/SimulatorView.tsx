import React, { useCallback, useEffect, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  FlaskConical,
  Plus,
  Sparkles,
  Target,
  Trash2,
  XCircle,
} from 'lucide-react';
import { api } from '../api';
import { extractOcrAndColorGridInBrowser } from '../browserOcr';
import type { HistoricalValidationResponse, SimulatorOverviewResponse } from '../types';
import { KpiCard } from './FormBadges';
import { RawEvidenceDrawer } from './RawEvidenceDrawer';

const ALL_LINES = [
  '0', '0/-0.5', '0/+0.5', '-0.5', '+0.5', '-0.5/-1', '+0.5/+1',
  '-1', '+1', '-1/-1.5', '+1/+1.5', '-1.5', '+1.5', '-1.5/-2', '+1.5/+2',
  '-2', '+2', '-2/-2.5', '+2/+2.5', '-2.5', '+2.5', '-2.5/-3', '+2.5/+3', '-3', '+3',
];

const GEMINI_KEY_STORAGE = 'pq_gemini_api_key';

function getTomorrowStr(): string {
  const d = new Date(Date.now() + 86400_000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export const SimulatorView: React.FC = () => {
  const [overview, setOverview] = useState<SimulatorOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [serverHasOcr, setServerHasOcr] = useState(true);

  // Upload future-day screenshot state
  const [targetDate, setTargetDate] = useState(getTomorrowStr);
  const [batchTitle, setBatchTitle] = useState('');
  const [uploading, setUploading] = useState(false);
  const [ocrStatus, setOcrStatus] = useState('');
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadSuccess, setUploadSuccess] = useState<string | null>(null);

  // Manual single-match add drawer
  const [showManual, setShowManual] = useState(false);
  const [mLeague, setMLeague] = useState('英格蘭超級聯賽');
  const [mHome, setMHome] = useState('');
  const [mAway, setMAway] = useState('');
  const [mHomeLine, setMHomeLine] = useState('-0.5/-1');
  const [mHomeOdds, setMHomeOdds] = useState('1.91');
  const [mAwayLine, setMAwayLine] = useState('+0.5/+1');
  const [mAwayOdds, setMAwayOdds] = useState('1.85');

  // Verify pick selected actual code per pick
  const [pickCodeChoice, setPickCodeChoice] = useState<Record<number, 'A' | 'B' | ''>>({});
  const [syncToPatterns, setSyncToPatterns] = useState(true);

  // Instant chronological DB correlation validation
  const [validatingHist, setValidatingHist] = useState(false);
  const [histVal, setHistVal] = useState<HistoricalValidationResponse | null>(null);

  const loadOverview = useCallback(() => {
    setLoading(true);
    api
      .getSimulatorOverview()
      .then(setOverview)
      .catch(console.error)
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    loadOverview();
    api
      .getHealth()
      .then((h) => setServerHasOcr(Boolean(h.has_local_ocr || h.has_gemini_key)))
      .catch(() => setServerHasOcr(false));
  }, [loadOverview]);

  const handleUploadSlate = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    setUploading(true);
    setUploadError(null);
    setUploadSuccess(null);
    setOcrStatus('');

    const apiKey = (() => {
      try {
        return localStorage.getItem(GEMINI_KEY_STORAGE) || '';
      } catch {
        return '';
      }
    })();

    let totalCreated = 0;
    const errors: string[] = [];
    const useBrowserOcr = !serverHasOcr && !apiKey.trim();

    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      const titleToUse =
        batchTitle.trim() ||
        (files.length > 1
          ? `${targetDate} 未來一日模擬 (#${i + 1})`
          : `${targetDate} 未來一日關聯模擬`);
      try {
        if (useBrowserOcr) {
          setOcrStatus(`讀圖中 (${i + 1}/${files.length})：${f.name}`);
          const payload = await extractOcrAndColorGridInBrowser(f, (msg) =>
            setOcrStatus(`(${i + 1}/${files.length}) ${msg}`)
          );
          setOcrStatus(`正在鎖定盤前 A/B 判定與勝率...`);
          const res = await api.createSimFromOcr({
            ...payload,
            title: titleToUse,
            target_date: targetDate,
          });
          totalCreated += res.picks_created;
        } else {
          setOcrStatus(`分析截圖 (${i + 1}/${files.length})...`);
          const res = await api.createSimFromScreenshot(f, titleToUse, targetDate, apiKey);
          totalCreated += res.picks_created;
        }
      } catch (err: unknown) {
        errors.push(`${f.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    setUploading(false);
    setOcrStatus('');
    e.target.value = '';
    if (totalCreated > 0) {
      setUploadSuccess(`已鎖定 ${totalCreated} 場未來賽事盤前 A/B 判定與勝率！踢完波返嚟一鍵核對。`);
      setBatchTitle('');
      loadOverview();
    }
    if (errors.length > 0) {
      setUploadError(errors.join('；'));
    }
  };

  const handleAddManual = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!mHome.trim() || !mAway.trim()) return;
    const ho = parseFloat(mHomeOdds);
    const ao = parseFloat(mAwayOdds);
    if (!Number.isFinite(ho) || !Number.isFinite(ao)) return;
    setUploadError(null);
    try {
      const res = await api.createSimManual({
        title: batchTitle.trim() || `${targetDate} 手動模擬驗證`,
        target_date: targetDate,
        fixtures: [
          {
            match_date: targetDate,
            league: mLeague.trim() || '未知聯賽',
            home_team: mHome.trim(),
            away_team: mAway.trim(),
            home_line: mHomeLine,
            home_odds: ho,
            away_line: mAwayLine,
            away_odds: ao,
          },
        ],
      });
      setUploadSuccess(`已新增並鎖定盤前預測 (${res.picks_created} 場)！`);
      setMHome('');
      setMAway('');
      setShowManual(false);
      loadOverview();
    } catch (err: unknown) {
      setUploadError(err instanceof Error ? err.message : '新增失敗');
    }
  };

  const handleVerify = async (pickId: number, actualResult: 'HOME_WIN' | 'AWAY_WIN') => {
    const chosenCode = pickCodeChoice[pickId] || null;
    // Optimistic update for instant 0ms response on mobile
    setOverview((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        batches: prev.batches.map((b) => ({
          ...b,
          picks: b.picks.map((p) => {
            if (p.id !== pickId) return p;
            const winHit =
              p.predicted_side === 'HOME'
                ? actualResult === 'HOME_WIN'
                  ? 1
                  : 0
                : p.predicted_side === 'AWAY'
                ? actualResult === 'AWAY_WIN'
                  ? 1
                  : 0
                : null;
            const codeHit = chosenCode ? (p.predicted_code === chosenCode ? 1 : 0) : p.is_code_hit;
            return {
              ...p,
              actual_result: actualResult,
              actual_code: chosenCode || p.actual_code,
              is_winner_hit: winHit,
              is_code_hit: codeHit,
            };
          }),
        })),
      };
    });
    try {
      await api.verifySimPick(pickId, actualResult, chosenCode || null, syncToPatterns);
    } finally {
      loadOverview();
    }
  };

  const handleDeleteBatch = async (batchId: number) => {
    setOverview((prev) =>
      prev ? { ...prev, batches: prev.batches.filter((b) => b.id !== batchId) } : prev
    );
    try {
      await api.deleteSimBatch(batchId);
    } finally {
      loadOverview();
    }
  };

  const handleDeletePick = async (pickId: number) => {
    setOverview((prev) =>
      prev
        ? {
            ...prev,
            batches: prev.batches.map((b) => ({
              ...b,
              picks: b.picks.filter((p) => p.id !== pickId),
            })),
          }
        : prev
    );
    try {
      await api.deleteSimPick(pickId);
    } finally {
      loadOverview();
    }
  };

  const handleRunHistValidation = async () => {
    setValidatingHist(true);
    try {
      const res = await api.runHistoricalValidation();
      setHistVal(res);
    } catch (err) {
      console.error(err);
    } finally {
      setValidatingHist(false);
    }
  };

  const sum = overview?.summary;

  return (
    <div className="space-y-5">
      {/* Live Scorecard KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <KpiCard
          label="實戰模擬勝出命中率"
          value={sum?.win_hit_rate_pct !== null && sum?.win_hit_rate_pct !== undefined ? `${sum.win_hit_rate_pct}%` : '待核對'}
          sub={sum ? `命中 ${sum.win_hits} / 已驗 ${sum.verified_picks} 場` : '上傳未來賽事開始驗證'}
          tone="positive"
        />
        <KpiCard
          label="A / B 代碼判定準確率"
          value={sum?.code_accuracy_pct !== null && sum?.code_accuracy_pct !== undefined ? `${sum.code_accuracy_pct}%` : '待標記'}
          sub={sum ? `估中 ${sum.code_hits} / ${sum.code_verified} 場` : '核對時可標記實際 A/B'}
          tone="accent"
        />
        <KpiCard
          label="待核對未來場次"
          value={String(sum?.pending_picks ?? 0)}
          sub={`共 ${sum?.total_batches ?? 0} 個模擬日 · 總 ${sum?.total_picks ?? 0} 場`}
        />
        <KpiCard
          label="代碼 A vs B 實戰勝率"
          value={
            overview
              ? `A:${overview.ab_performance.A.hit_rate_pct}% / B:${overview.ab_performance.B.hit_rate_pct}%`
              : '—'
          }
          sub={
            overview
              ? `A(${overview.ab_performance.A.hits}/${overview.ab_performance.A.verified}) · B(${overview.ab_performance.B.hits}/${overview.ab_performance.B.verified})`
              : '驗證 A/B 關聯強弱'
          }
        />
      </div>

      {/* Upload Future-Day Slate Card (AiScore Card Style) */}
      <div className="bg-gradient-to-br from-[#131d31] via-[#111827] to-[#0d1320] border border-emerald-500/30 rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-black text-emerald-300 inline-flex items-center gap-2">
              <FlaskConical className="w-5 h-5" /> 未來一日原始盤關聯驗證模擬器
            </h2>
            <p className="text-xs text-slate-300 mt-1 leading-relaxed">
              上傳未來一日嘅馬會讓球截圖（支援一次揀多張），系統會即刻用最高規格模型**鎖定盤前 A/B 代碼判定、勝率% 及上輪原始盤對比**；完場後一鍵核對真實賽果，實證原始盤賠率關聯！
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowManual((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800/90 hover:bg-slate-700 border border-slate-700 text-xs font-bold text-slate-200 cursor-pointer touch-manipulation"
          >
            <Plus className="w-3.5 h-3.5" /> 手動加入單場
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">目標賽日</label>
            <input
              type="date"
              value={targetDate}
              onChange={(e) => setTargetDate(e.target.value)}
              className="w-full bg-[#0a0e17] border border-slate-700 rounded-xl px-3 py-2 text-xs num text-slate-100"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-[11px] text-slate-400 mb-1">模擬批次名稱（可留空自動命名）</label>
            <input
              type="text"
              value={batchTitle}
              onChange={(e) => setBatchTitle(e.target.value)}
              placeholder={`例如：${targetDate} 歐聯 + 英超全日驗證`}
              className="w-full bg-[#0a0e17] border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500"
            />
          </div>
        </div>

        <label className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-[#00d084] hover:bg-emerald-400 text-slate-950 font-black text-sm cursor-pointer transition shadow-lg shadow-emerald-500/20 touch-manipulation">
          <Camera className="w-4 h-4" />
          {uploading ? ocrStatus || '正在讀圖並鎖定盤前預測...' : '📸 上傳未來一日截圖 → 鎖定盤前 A/B 判定及勝率'}
          <input
            type="file"
            accept="image/*"
            multiple
            disabled={uploading}
            onChange={handleUploadSlate}
            className="hidden"
          />
        </label>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <label className="inline-flex items-center gap-2 text-slate-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={syncToPatterns}
              onChange={(e) => setSyncToPatterns(e.target.checked)}
              className="accent-emerald-500 w-4 h-4"
            />
            核對賽果時自動同步寫入正式「盤路資料庫」
          </label>
          <button
            type="button"
            onClick={handleRunHistValidation}
            disabled={validatingHist}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-300 font-bold text-xs cursor-pointer touch-manipulation"
          >
            <Sparkles className="w-3.5 h-3.5" />
            {validatingHist ? '正在對 1,100+ 場歷史做時間軸驗證...' : '⚡ 即時驗證現有資料庫關聯強度'}
          </button>
        </div>

        {uploadSuccess && (
          <div className="p-3 rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-emerald-200 text-xs font-semibold">
            ✅ {uploadSuccess}
          </div>
        )}
        {uploadError && (
          <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-200 text-xs">
            ⚠️ {uploadError}
          </div>
        )}

        {/* Manual Quick-Add Form */}
        {showManual && (
          <form onSubmit={handleAddManual} className="bg-[#0a0e17] border border-slate-800 rounded-xl p-3.5 space-y-2.5">
            <div className="text-xs font-bold text-sky-300">手動輸入單場未來賽事（測試指定盤口與隊伍）</div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                type="text"
                value={mLeague}
                onChange={(e) => setMLeague(e.target.value)}
                placeholder="聯賽（如 英格蘭超級聯賽）"
                className="bg-[#121826] border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-slate-100"
              />
              <input
                type="text"
                value={mHome}
                onChange={(e) => setMHome(e.target.value)}
                placeholder="主隊（如 曼城）"
                required
                className="bg-[#121826] border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-slate-100"
              />
              <input
                type="text"
                value={mAway}
                onChange={(e) => setMAway(e.target.value)}
                placeholder="客隊（如 阿仙奴）"
                required
                className="bg-[#121826] border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-slate-100"
              />
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              <select
                value={mHomeLine}
                onChange={(e) => setMHomeLine(e.target.value)}
                className="bg-[#121826] border border-slate-700 rounded-lg px-2 py-2 text-xs num text-slate-100"
              >
                {ALL_LINES.map((l) => (
                  <option key={l} value={l}>主 [{l}]</option>
                ))}
              </select>
              <input
                type="number"
                step="0.01"
                value={mHomeOdds}
                onChange={(e) => setMHomeOdds(e.target.value)}
                placeholder="主賠率"
                className="bg-[#121826] border border-slate-700 rounded-lg px-2.5 py-2 text-xs num text-slate-100"
              />
              <select
                value={mAwayLine}
                onChange={(e) => setMAwayLine(e.target.value)}
                className="bg-[#121826] border border-slate-700 rounded-lg px-2 py-2 text-xs num text-slate-100"
              >
                {ALL_LINES.map((l) => (
                  <option key={l} value={l}>客 [{l}]</option>
                ))}
              </select>
              <input
                type="number"
                step="0.01"
                value={mAwayOdds}
                onChange={(e) => setMAwayOdds(e.target.value)}
                placeholder="客賠率"
                className="bg-[#121826] border border-slate-700 rounded-lg px-2.5 py-2 text-xs num text-slate-100"
              />
              <button
                type="submit"
                className="col-span-2 sm:col-span-1 px-3 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-black text-xs cursor-pointer"
              >
                鎖定預測
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Instant Chronological DB Correlation Proof Card */}
      {histVal && !histVal.error && (
        <div className="bg-[#121826] border border-amber-500/35 rounded-2xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-black text-amber-300 inline-flex items-center gap-1.5">
                <Target className="w-4 h-4" /> 現有資料庫嚴格時間軸關聯驗證報告（防洩漏回測）
              </h3>
              <p className="text-[11px] text-slate-400 mt-0.5">
                嚴格只用「過去已踢完場次」預測下一場，共檢驗 {histVal.total_evaluated} 場（樣本庫 {histVal.total_db_matches} 場）
              </p>
            </div>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-center">
            <div className="bg-[#0a0e17] border border-slate-800 rounded-xl p-2.5">
              <div className="text-[10px] text-slate-400">總體勝出命中</div>
              <div className="num text-lg font-black text-emerald-400">{histVal.overall_win_hit_rate_pct}%</div>
              <div className="num text-[10px] text-slate-500">{histVal.overall_win_hits}/{histVal.total_evaluated}</div>
            </div>
            <div className="bg-[#0a0e17] border border-slate-800 rounded-xl p-2.5">
              <div className="text-[10px] text-slate-400">判定為 A 勝率</div>
              <div className="num text-lg font-black text-amber-300">{histVal.pred_a_hit_rate_pct}%</div>
              <div className="num text-[10px] text-slate-500">{histVal.pred_a_matches} 場</div>
            </div>
            <div className="bg-[#0a0e17] border border-slate-800 rounded-xl p-2.5">
              <div className="text-[10px] text-slate-400">判定為 B 勝率</div>
              <div className="num text-lg font-black text-sky-300">{histVal.pred_b_hit_rate_pct}%</div>
              <div className="num text-[10px] text-slate-500">{histVal.pred_b_matches} 場</div>
            </div>
            <div className="bg-[#0a0e17] border border-slate-800 rounded-xl p-2.5">
              <div className="text-[10px] text-slate-400">A/B 高信心準確率</div>
              <div className="num text-lg font-black text-violet-300">{histVal.ab_high_conf_accuracy_pct}%</div>
              <div className="num text-[10px] text-slate-500">{histVal.ab_high_conf_hits}/{histVal.ab_high_conf_matches}</div>
            </div>
            <div className="bg-[#0a0e17] border border-slate-800 rounded-xl p-2.5">
              <div className="text-[10px] text-slate-400">同隊上輪 B → 今輪 B</div>
              <div className="num text-lg font-black text-emerald-300">{histVal.markov_bb_pct}%</div>
              <div className="num text-[10px] text-slate-500">連續性實證</div>
            </div>
            <div className="bg-[#0a0e17] border border-slate-800 rounded-xl p-2.5">
              <div className="text-[10px] text-slate-400">同隊整體代碼延續</div>
              <div className="num text-lg font-black text-sky-400">{histVal.markov_stay_rate_pct}%</div>
              <div className="num text-[10px] text-slate-500">{histVal.markov_samples} 次轉移</div>
            </div>
          </div>
        </div>
      )}

      {/* Calibration Tier Breakdown (when verified picks exist) */}
      {overview && overview.summary.verified_picks > 0 && (
        <div className="bg-[#121826] border border-slate-800 rounded-2xl p-4 space-y-2.5">
          <div className="text-xs font-bold text-slate-200">模擬器信心度分層校準（驗證高關聯係咪真係更易勝出）</div>
          <div className="grid grid-cols-3 gap-2.5">
            {overview.confidence_tiers.map((t) => (
              <div key={t.tier} className="bg-[#0a0e17] border border-slate-800 rounded-xl p-3 text-center">
                <div className="text-[11px] text-slate-400">信心度：{t.tier}</div>
                <div className="num text-lg font-black text-emerald-400 mt-0.5">{t.hit_rate_pct}%</div>
                <div className="num text-[10px] text-slate-500">
                  命中 {t.hits} / {t.verified} 場
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Simulation Batches List (AiScore Match Card Format) */}
      {loading ? (
        <div className="py-12 text-center text-slate-400 text-xs">載入模擬驗證紀錄中...</div>
      ) : !overview || overview.batches.length === 0 ? (
        <div className="bg-[#121826] border border-slate-800 rounded-2xl p-8 text-center space-y-2">
          <div className="text-sm font-bold text-slate-200">仲未有模擬驗證批次</div>
          <div className="text-xs text-slate-400">
            喺上面揀一張未來賽事截圖（或者手動加 1 場），鎖定盤前 A/B 代碼及勝率，踢完波返嚟核對即睇關聯命中率！
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {overview.batches.map((b) => (
            <div key={b.id} className="bg-[#121826] border border-slate-800 rounded-2xl overflow-hidden">
              <div className="px-4 py-3 bg-[#161f32] border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-black text-slate-100">{b.title}</div>
                  <div className="text-[11px] text-slate-400 num mt-0.5">
                    賽日 {b.target_date} · 共 {b.total_picks} 場 · 已驗 {b.verified_count} · 待核對 {b.pending_count}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {b.win_hit_rate_pct !== null && (
                    <span className="px-2.5 py-1 rounded-lg bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 num text-xs font-black">
                      命中 {b.win_hits}/{b.verified_count} ({b.win_hit_rate_pct}%)
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => handleDeleteBatch(b.id)}
                    className="min-w-[36px] min-h-[36px] inline-flex items-center justify-center rounded-xl bg-slate-900 border border-slate-800 text-slate-400 hover:text-rose-400 cursor-pointer touch-manipulation"
                    title="刪除批次"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="divide-y divide-slate-800/80">
                {b.picks.map((p, idx) => {
                  const chosenCode = pickCodeChoice[p.id] || '';
                  const isVerified = p.actual_result !== 'PENDING';
                  return (
                    <div key={p.id} className="p-3.5 space-y-2.5">
                      {/* Top Strip: Rank + League + Predicted A/B + Predicted Winner */}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                          <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 num font-black">
                            #{idx + 1}
                          </span>
                          <span className="text-slate-300 font-semibold">{p.league}</span>
                          <span className="num text-slate-500">
                            {p.match_date} {p.kickoff_time || ''}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          {p.live_recalc?.is_super_golden ? (
                            <span className="px-1.5 py-0.5 rounded-md bg-amber-400/25 text-amber-200 border border-amber-400/60 text-[10px] font-black">
                              ★★ 超級黃金 ≥70%
                            </span>
                          ) : p.live_recalc?.is_same_dir_golden ? (
                            <span className="px-1.5 py-0.5 rounded-md bg-amber-500/25 text-amber-200 border border-amber-400/55 text-[10px] font-black">
                              ★★ 黃金+同主客全勝
                            </span>
                          ) : p.live_recalc?.is_golden_pair ? (
                            <span className="px-1.5 py-0.5 rounded-md bg-amber-500/20 text-amber-300 border border-amber-500/45 text-[10px] font-black">
                              ★ 黃金配對
                            </span>
                          ) : null}
                          {p.live_recalc?.is_sparse_sample && (
                            <span className="px-1.5 py-0.5 rounded-md bg-amber-500/15 text-amber-300 border border-amber-500/40 text-[10px] font-bold num">
                              ⚠️ 僅 {p.live_recalc.unique_match_count} 場
                            </span>
                          )}
                          <span
                            className={`px-2.5 py-0.5 rounded-lg text-xs font-black num border ${
                              p.predicted_side === 'HOME'
                                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                                : p.predicted_side === 'AWAY'
                                ? 'bg-sky-500/15 text-sky-300 border-sky-500/40'
                                : 'bg-slate-800 text-slate-400 border-slate-700'
                            }`}
                          >
                            {p.predicted_side === 'HOME'
                              ? `鎖定買主 (${p.predicted_win_prob}%)`
                              : p.predicted_side === 'AWAY'
                              ? `鎖定買客 (${p.predicted_win_prob}%)`
                              : `五五波 (${p.predicted_win_prob}%)`}
                          </span>
                          {p.live_recalc &&
                            Math.abs(p.predicted_win_prob - p.live_recalc.win_prob_pct) >= 2.0 && (
                              <span
                                className="px-2 py-0.5 rounded-lg text-[10px] font-black num bg-amber-500/15 text-amber-200 border border-amber-500/40"
                                title="舊版鎖定數值曾重複計算同一場；此為去重後最新計算"
                              >
                                去重後 {p.live_recalc.win_prob_pct}%
                              </span>
                            )}
                          <button
                            type="button"
                            onClick={() => handleDeletePick(p.id)}
                            className="p-1.5 rounded-lg text-slate-500 hover:text-rose-400 cursor-pointer touch-manipulation"
                            title="移除場次"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      {/* Match Teams & Odds */}
                      <div className="grid grid-cols-2 gap-2 text-xs">
                        <div
                          className={`p-2 rounded-xl border ${
                            p.actual_result === 'HOME_WIN'
                              ? 'bg-emerald-500/15 border-emerald-500/50'
                              : 'bg-[#0a0e17] border-slate-800'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="font-bold text-slate-100 truncate">主 {p.home_team}</span>
                            {p.actual_result === 'HOME_WIN' && (
                              <span className="text-emerald-400 font-black">✓勝出</span>
                            )}
                          </div>
                          <div className="num text-slate-300 font-bold mt-0.5">
                            [{p.home_line}] @{p.home_odds.toFixed(2)}
                          </div>
                          {p.prev_home_summary && (
                            <div className="text-[10px] text-slate-400 mt-1 leading-snug">
                              {p.prev_home_summary}
                            </div>
                          )}
                        </div>
                        <div
                          className={`p-2 rounded-xl border ${
                            p.actual_result === 'AWAY_WIN'
                              ? 'bg-emerald-500/15 border-emerald-500/50'
                              : 'bg-[#0a0e17] border-slate-800'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="font-bold text-slate-100 truncate">客 {p.away_team}</span>
                            {p.actual_result === 'AWAY_WIN' && (
                              <span className="text-emerald-400 font-black">✓勝出</span>
                            )}
                          </div>
                          <div className="num text-slate-300 font-bold mt-0.5">
                            [{p.away_line}] @{p.away_odds.toFixed(2)}
                          </div>
                          {p.prev_away_summary && (
                            <div className="text-[10px] text-slate-400 mt-1 leading-snug">
                              {p.prev_away_summary}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Expandable Raw Data Evidence Supporting This % */}
                      <RawEvidenceDrawer
                        evidence={p.raw_evidence}
                        homeLine={p.home_line}
                        homeOdds={p.home_odds}
                        awayLine={p.away_line}
                        awayOdds={p.away_odds}
                        lockedProb={p.predicted_win_prob}
                        lockedSide={p.predicted_side}
                        liveRecalc={p.live_recalc}
                      />

                      {/* Verification Controls or Result Banner */}
                      {isVerified ? (
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
                          <div className="flex items-center gap-2">
                            {p.is_winner_hit === 1 ? (
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/20 text-emerald-300 font-black">
                                <CheckCircle2 className="w-3.5 h-3.5" /> 預測命中 ✓
                              </span>
                            ) : p.is_winner_hit === 0 ? (
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-500/20 text-rose-300 font-black">
                                <XCircle className="w-3.5 h-3.5" /> 未命中 ✗
                              </span>
                            ) : (
                              <span className="px-2 py-1 rounded-lg bg-slate-800 text-slate-400">
                                觀望場次（已記果）
                              </span>
                            )}
                            {p.actual_code && (
                              <span
                                className={`px-2 py-1 rounded-lg font-bold ${
                                  p.is_code_hit === 1
                                    ? 'bg-amber-500/20 text-amber-300'
                                    : 'bg-slate-800 text-slate-400'
                                }`}
                              >
                                實際代碼 {p.actual_code} {p.is_code_hit === 1 ? '✓中' : '✗'}
                              </span>
                            )}
                          </div>
                          <span className="text-[10px] text-slate-500">
                            {p.synced_to_patterns ? '已同步入盤路庫' : ''}
                          </span>
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-slate-800/70">
                          <div className="inline-flex items-center gap-1 text-xs">
                            <span className="text-[10px] text-slate-500 mr-0.5">代碼(可選)：</span>
                            {(['A', 'B'] as const).map((cd) => (
                              <button
                                key={cd}
                                type="button"
                                onClick={() =>
                                  setPickCodeChoice((prev) => ({
                                    ...prev,
                                    [p.id]: prev[p.id] === cd ? '' : cd,
                                  }))
                                }
                                className={`px-2 py-0.5 rounded-md text-[11px] font-bold border cursor-pointer touch-manipulation ${
                                  chosenCode === cd
                                    ? cd === 'A'
                                      ? 'bg-amber-500/25 text-amber-200 border-amber-400'
                                      : 'bg-violet-500/25 text-violet-200 border-violet-400'
                                    : 'bg-slate-900/80 text-slate-500 border-slate-800'
                                }`}
                              >
                                {cd}
                              </button>
                            ))}
                          </div>

                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleVerify(p.id, 'HOME_WIN')}
                              className="px-3 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/45 text-emerald-300 font-bold text-xs cursor-pointer touch-manipulation"
                            >
                              主勝出 ✓
                            </button>
                            <button
                              type="button"
                              onClick={() => handleVerify(p.id, 'AWAY_WIN')}
                              className="px-3 py-1.5 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-500/45 text-sky-300 font-bold text-xs cursor-pointer touch-manipulation"
                            >
                              客勝出 ✓
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
